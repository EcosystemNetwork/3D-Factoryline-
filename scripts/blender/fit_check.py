"""Fit Check — headless outfit and gear QA for Greenwood.

Run after Equip, before Ship:

  blender --background --python fit_check.py -- \\
    --character equipped.glb --out-dir ./fit-out --name "Wren Ashby"

Checks, in the character's rest pose and in two extra poses:
  1. BVH triangle overlap between gear and the body
  2. Gear bone, scale, and whether the bow's long axis is upright
  3. The same overlap after an arms-up pose and a walk frame

Also: the gear must touch the body or rest within a few centimetres of it,
a bow on a spine bone must sit behind the body, and gear length is judged
against body height (0.35x to 0.8x). Rigs without a walk clip get a
synthetic mid-stride pose.

On failure the script auto-fixes at most twice (move the bow to a back carry
on the spine, sized to the body, then nudge it out along the nearest body
normal) and re-checks.
A passing run writes equipped-pass.glb. A failing run writes needs-human and
does not emit a shippable GLB.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--character", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--name", default="Character")
    parser.add_argument("--gear", default="bow")
    parser.add_argument("--note", default="Headless Blender run of scripts/blender/fit_check.py.")
    return parser.parse_args(argv)


# Rigs name bones differently: hand_r (UE), Palm.R (Rigify), mixamorig:RightHand (Mixamo), R_Hand (LOAR).
def bone_key(name: str) -> str:
    return name.split(":")[-1].lower()


def bone_side(name: str) -> str | None:
    key = bone_key(name)
    if key.startswith(("r_", "r.", "right")) or key.endswith(("_r", ".r", "right")):
        return "r"
    if key.startswith(("l_", "l.", "left")) or key.endswith(("_l", ".l", "left")):
        return "l"
    return None


def is_hand_bone(name: str) -> bool:
    key = bone_key(name)
    return ("hand" in key or "palm" in key) and "twist" not in key and bone_side(name) is not None


def is_upperarm_bone(name: str) -> bool:
    key = bone_key(name).replace("_", "").replace(".", "")
    if "twist" in key or bone_side(name) is None:
        return False
    return "upperarm" in key or key in {"rightarm", "leftarm"}


BACK_BONES = ("spine_03", "spine_02", "Torso", "Spine02", "Spine2", "mixamorig:Spine2", "Spine01", "Spine1", "mixamorig:Spine1", "Spine")


def is_back_bone(name: str) -> bool:
    return name in BACK_BONES


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mesh_world_bvh(obj: bpy.types.Object) -> BVHTree:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    mesh.transform(evaluated.matrix_world)
    polygons = [tuple(poly.vertices) for poly in mesh.polygons]
    vertices = [vert.co.copy() for vert in mesh.vertices]
    tree = BVHTree.FromPolygons(vertices, polygons)
    evaluated.to_mesh_clear()
    return tree


def find_armature() -> bpy.types.Object:
    arms = [obj for obj in bpy.data.objects if obj.type == "ARMATURE"]
    if not arms:
        raise SystemExit("Fit check found no armature.")
    return max(arms, key=lambda arm: len(arm.data.bones))


def is_gear(obj: bpy.types.Object) -> bool:
    if obj.type != "MESH":
        return False
    name = obj.name.lower()
    if name.startswith("greenwood") or "bow" in name or "sword" in name:
        return True
    return obj.parent_type == "BONE" and not any(
        mod.type == "ARMATURE" for mod in obj.modifiers
    )


def helper_objects() -> set[str]:
    """Importer helpers that are not part of the character: bone display shapes
    (Blender's glTF importer adds a 2m "Icosphere") and anything it parks in
    glTF_not_exported. Counting them as body made every placement overlap."""
    names: set[str] = set()
    for arm in bpy.data.objects:
        if arm.type == "ARMATURE":
            names.update(b.custom_shape.name for b in arm.pose.bones if b.custom_shape)
    hidden = bpy.data.collections.get("glTF_not_exported")
    if hidden:
        names.update(obj.name for obj in hidden.objects)
    for obj in bpy.data.objects:
        # An older Equip wrote the shape out as a plain mesh; it has no rig link.
        if (
            obj.type == "MESH"
            and obj.name.lower().startswith("icosphere")
            and obj.parent is None
            and not any(mod.type == "ARMATURE" for mod in obj.modifiers)
        ):
            names.add(obj.name)
    return names


def drop_helper_objects() -> None:
    for arm in bpy.data.objects:
        if arm.type == "ARMATURE":
            for pose_bone in arm.pose.bones:
                pose_bone.custom_shape = None
    for name in helper_objects():
        obj = bpy.data.objects.get(name)
        if obj:
            bpy.data.objects.remove(obj, do_unlink=True)


def body_meshes(gear: set[str]) -> list[bpy.types.Object]:
    helpers = helper_objects()
    return [
        obj
        for obj in bpy.data.objects
        if obj.type == "MESH"
        and obj.name not in gear
        and obj.name not in helpers
        and "greenwood" not in obj.name.lower()
    ]


def overlap_count(gear_obj: bpy.types.Object, bodies: list[bpy.types.Object]) -> int:
    gear_tree = mesh_world_bvh(gear_obj)
    total = 0
    for body in bodies:
        if not body.data or not body.data.polygons:
            continue
        total += len(gear_tree.overlap(mesh_world_bvh(body)))
    return total


def combined_body_bvh(bodies: list[bpy.types.Object]) -> BVHTree:
    verts: list[Vector] = []
    polys: list[tuple] = []
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for body in bodies:
        evaluated = body.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.transform(evaluated.matrix_world)
        base = len(verts)
        verts.extend(vert.co.copy() for vert in mesh.vertices)
        polys.extend(tuple(base + index for index in poly.vertices) for poly in mesh.polygons)
        evaluated.to_mesh_clear()
    return BVHTree.FromPolygons(verts, polys)


def gear_metrics(obj: bpy.types.Object) -> dict:
    low = Vector((1e9, 1e9, 1e9))
    high = Vector((-1e9, -1e9, -1e9))
    for corner in obj.bound_box:
        world = obj.matrix_world @ Vector(corner)
        for axis in range(3):
            low[axis] = min(low[axis], world[axis])
            high[axis] = max(high[axis], world[axis])
    size = high - low
    longest = max(size.x, size.y, size.z)
    up = (obj.matrix_world.to_3x3() @ Vector((0, 0, 1))).normalized()
    return {
        "bone": obj.parent_bone if obj.parent_type == "BONE" else None,
        "longestM": round(longest, 3),
        "upDot": round(abs(up.z), 3),
        "center": [round((low[i] + high[i]) / 2, 3) for i in range(3)],
    }


def clear_pose(armature: bpy.types.Object) -> None:
    if armature.animation_data:
        armature.animation_data.action = None
    for bone in armature.pose.bones:
        bone.location = (0, 0, 0)
        bone.scale = (1, 1, 1)
        bone.rotation_mode = "QUATERNION"
        bone.rotation_quaternion = (1, 0, 0, 0)
    bpy.context.scene.frame_set(1)
    bpy.context.view_layer.update()


def rotate_bone_world(armature: bpy.types.Object, bone: bpy.types.PoseBone, rotation: Matrix) -> None:
    """Rotate a pose bone about its head by a world-space rotation. Children follow.
    Local Euler angles are not used: a bone's local Y is its own length axis, so
    "rotate Y" only twists the limb, and X/Z mean different things per rig."""
    to_arm = armature.matrix_world.to_3x3().normalized().inverted()
    local = (to_arm @ rotation.to_3x3() @ to_arm.inverted()).to_4x4()
    head = bone.matrix.to_translation()
    bone.matrix = Matrix.Translation(head) @ local @ Matrix.Translation(-head) @ bone.matrix
    bpy.context.view_layer.update()


def bone_direction_world(armature: bpy.types.Object, bone: bpy.types.PoseBone) -> Vector:
    world = armature.matrix_world.to_3x3()
    return (world @ (bone.tail - bone.head)).normalized()


def pose_arms_up(armature: bpy.types.Object) -> None:
    """Both upper arms pointing overhead, slightly outward."""
    clear_pose(armature)
    for bone in armature.pose.bones:
        if not is_upperarm_bone(bone.name):
            continue
        current = bone_direction_world(armature, bone)
        target = Vector((current.x * 0.3, current.y * 0.3, 1.0)).normalized()
        rotate_bone_world(armature, bone, current.rotation_difference(target).to_matrix())


def is_thigh_bone(name: str) -> bool:
    key = bone_key(name).replace("_", "").replace(".", "")
    if "twist" in key or bone_side(name) is None:
        return False
    return "thigh" in key or "upleg" in key or "upperleg" in key


def pose_stride(armature: bpy.types.Object) -> bool:
    """Mid-stride pose for rigs that ship without a walk clip (LOAR rigs):
    the right leg and left arm forward, the others back."""
    clear_pose(armature)
    facing = facing_direction(armature)
    axis = facing.cross(Vector((0, 0, 1)))
    if axis.length < 1e-6:
        axis = Vector((1, 0, 0))
    axis.normalize()
    moved = False
    for bone in armature.pose.bones:
        side = bone_side(bone.name)
        if is_thigh_bone(bone.name):
            forward = side == "r"
            angle = 0.55
        elif is_upperarm_bone(bone.name):
            forward = side == "l"
            angle = 0.45
        else:
            continue
        # Try both signs and keep the one that moves the limb toward the facing side.
        rest_tip = (armature.matrix_world @ bone.tail).dot(facing)
        best = None
        for sign in (1, -1):
            rotation = Matrix.Rotation(sign * angle, 4, axis)
            head_w = armature.matrix_world @ bone.head
            tip_w = head_w + rotation.to_3x3() @ (armature.matrix_world @ bone.tail - head_w)
            gain = tip_w.dot(facing) - rest_tip
            if best is None or (gain > best[0]) == forward:
                best = (gain, rotation)
        rotate_bone_world(armature, bone, best[1])
        moved = True
    return moved


def pose_walk(armature: bpy.types.Object) -> str:
    clear_pose(armature)
    action = None
    for candidate in bpy.data.actions:
        lowered = candidate.name.lower()
        if "walk" in lowered or "jog" in lowered:
            action = candidate
            break
    if action is None:
        if pose_stride(armature):
            return "synthetic stride, no walk clip on this rig"
        return "no walk clip or leg bones on this rig"
    if armature.animation_data is None:
        armature.animation_data_create()
    armature.animation_data.action = action
    start, end = action.frame_range
    bpy.context.scene.frame_set(int(start + (end - start) * 0.35))
    bpy.context.view_layer.update()
    return action.name


def facing_from_sides(armature: bpy.types.Object) -> Vector | None:
    """Facing from the rig's own left/right bones: (left - right) x up points forward.
    Works whatever axis the character was modelled along."""
    pairs: dict[str, dict[str, Vector]] = {}
    for bone in armature.pose.bones:
        side = bone_side(bone.name)
        if side is None:
            continue
        if is_hand_bone(bone.name):
            kind = "hand"
        elif is_upperarm_bone(bone.name):
            kind = "upperarm"
        elif is_thigh_bone(bone.name):
            kind = "thigh"
        else:
            continue
        pairs.setdefault(kind, {})[side] = armature.matrix_world @ bone.head
    lateral = Vector()
    for sides in pairs.values():
        if "l" in sides and "r" in sides:
            lateral += sides["l"] - sides["r"]
    lateral.z = 0
    if lateral.length < 0.02:
        return None
    return lateral.normalized().cross(Vector((0, 0, 1))).normalized()


def facing_direction(armature: bpy.types.Object) -> Vector:
    from_sides = facing_from_sides(armature)
    if from_sides is not None:
        return from_sides
    eyes = next(
        (obj for obj in bpy.data.objects if obj.type == "MESH" and "eye" in obj.name.lower()),
        None,
    )
    head = armature.pose.bones.get("Head") or armature.pose.bones.get("head")
    if eyes and head:
        head_world = armature.matrix_world @ head.matrix
        origin = head_world.to_translation()
        center = sum((eyes.matrix_world @ Vector(corner) for corner in eyes.bound_box), Vector()) / 8
        facing = center - origin
        facing.z = 0
        if facing.length > 0.02:
            return facing.normalized()
    # glTF imports usually face -Y in Blender.
    return Vector((0, -1, 0))


def body_center(bodies: list[bpy.types.Object]) -> Vector:
    low = Vector((1e9, 1e9, 1e9))
    high = Vector((-1e9, -1e9, -1e9))
    for obj in bodies:
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            for axis in range(3):
                low[axis] = min(low[axis], world[axis])
                high[axis] = max(high[axis], world[axis])
    return (low + high) / 2


def body_bounds(bodies: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    low = Vector((1e9, 1e9, 1e9))
    high = Vector((-1e9, -1e9, -1e9))
    for obj in bodies:
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            for axis in range(3):
                low[axis] = min(low[axis], world[axis])
                high[axis] = max(high[axis], world[axis])
    return low, high


def render_views(out_dir: Path, armature: bpy.types.Object, bodies: list[bpy.types.Object], tag: str) -> dict:
    clear_pose(armature)
    low, high = body_bounds(bodies)
    center = (low + high) / 2
    height = max(high.z - low.z, 1.0)
    facing = facing_direction(armature)
    side = Vector((-facing.y, facing.x, 0))
    distance = height * 2.15
    shots = {
        "front": center + facing * distance,
        "side": center + side * distance,
        "back": center - facing * distance,
    }
    look = Vector((center.x, center.y, low.z + height * 0.48))
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = 540
    scene.render.resolution_y = 720
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "TEXTURE"
    written = {}
    for name, location in shots.items():
        cam_data = bpy.data.cameras.new(f"FitCam{tag}{name}")
        cam_data.lens = 38
        cam = bpy.data.objects.new(f"FitCam{tag}{name}", cam_data)
        bpy.context.scene.collection.objects.link(cam)
        cam.location = location
        cam.rotation_euler = (look - location).to_track_quat("-Z", "Y").to_euler()
        scene.camera = cam
        path = out_dir / f"{tag}-{name}.png"
        scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        written[name] = path.name
    return written


def parent_keep_world(obj: bpy.types.Object, armature: bpy.types.Object, bone_name: str) -> None:
    world = obj.matrix_world.copy()
    obj.parent = armature
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    obj.matrix_world = world
    bpy.context.view_layer.update()


def push_out(gear: bpy.types.Object, bodies: list[bpy.types.Object], distance: float) -> str:
    center = Vector(gear_metrics(gear)["center"])
    tree = combined_body_bvh(bodies)
    location, normal, _index, _dist = tree.find_nearest(center)
    if normal is None or normal.length < 1e-6:
        normal = Vector((0, -1, 0))
    normal = normal.normalized()
    # Push away from the body, mostly horizontally so the bow stays at chest height.
    horizontal = Vector((normal.x, normal.y, 0))
    if horizontal.length < 0.2:
        horizontal = Vector((0, -1, 0))
    horizontal.normalize()
    gear.matrix_world = Matrix.Translation(horizontal * distance) @ gear.matrix_world
    bpy.context.view_layer.update()
    return f"offset gear {distance:.2f}m along the body normal ({horizontal.x:.2f}, {horizontal.y:.2f})"


def pose_score(gear: bpy.types.Object, bodies: list[bpy.types.Object], armature: bpy.types.Object) -> tuple[int, int, int]:
    clear_pose(armature)
    idle = overlap_count(gear, bodies)
    pose_arms_up(armature)
    arms = overlap_count(gear, bodies)
    pose_walk(armature)
    walk = overlap_count(gear, bodies)
    clear_pose(armature)
    return idle, arms, walk


def back_carry_matrix(facing: Vector, tilt: float, center: Vector, scale: Vector) -> Matrix:
    """Bow flat against the back: limbs up (tilted across the back), curve
    sideways, thickness along the facing direction."""
    up = Vector((0, 0, 1))
    lateral = facing.cross(up).normalized()
    basis = Matrix((lateral, facing, up)).transposed()
    basis = Matrix.Rotation(tilt, 3, facing) @ basis
    return Matrix.Translation(center) @ basis.to_4x4() @ Matrix.Diagonal((*scale, 1.0))


def reparent_upright(gear: bpy.types.Object, armature: bpy.types.Object, bodies: list[bpy.types.Object]) -> str:
    bone_name = next(
        (name for name in BACK_BONES if name in armature.data.bones),
        None,
    )
    if bone_name is None:
        return "no back bone to re-parent to"
    clear_pose(armature)
    facing = facing_direction(armature)
    back = -facing
    low, high = body_bounds(bodies)
    height = max(high.z - low.z, 0.5)
    # Resize the bow to the body as part of the move: 0.62 x body height.
    length = max(gear_metrics(gear)["longestM"], 1e-3)
    scale = gear.matrix_world.to_scale() * (0.62 * height / length)
    spine = (armature.matrix_world @ armature.pose.bones[bone_name].matrix).to_translation()
    tree = combined_body_bvh(bodies)
    # Find the back surface behind the spine bone: cast from outside toward the spine.
    probe = spine + back * height
    hit, _normal, _index, _dist = tree.ray_cast(probe, -back, height * 2)
    surface = hit if hit is not None else spine + back * 0.12 * height
    best_key = None
    best_matrix = None
    best_note = ""
    clearances = [height * k for k in (0.015, 0.03, 0.05, 0.075, 0.1)]
    tilts = [math.radians(d) for d in (20, -20, 0, 32, -32)]
    for clearance in clearances:
        for tilt in tilts:
            center = Vector((surface.x, surface.y, spine.z)) + back * clearance
            matrix = back_carry_matrix(facing, tilt, center, scale)
            # Score it attached to the back bone, so the bow follows the body in each pose.
            gear.parent = None
            gear.matrix_world = matrix
            bpy.context.view_layer.update()
            parent_keep_world(gear, armature, bone_name)
            idle, arms, walk = pose_score(gear, bodies, armature)
            key = max(idle, arms, walk)
            if best_key is None or key < best_key:
                best_key = key
                best_matrix = matrix.copy()
                best_note = (
                    f"{clearance:.2f}m off the back, tilt {math.degrees(tilt):.0f}°, "
                    f"idle {idle} / arms {arms} / walk {walk}"
                )
            if key == 0:
                break
        if best_key == 0:
            break
    gear.parent = None
    gear.matrix_world = best_matrix
    bpy.context.view_layer.update()
    parent_keep_world(gear, armature, bone_name)
    return f"moved the bow to a back carry on {bone_name} ({best_note})"


def body_gap(gear: bpy.types.Object, bodies: list[bpy.types.Object]) -> float:
    """Closest distance from the gear to the body, in metres (0 when touching)."""
    tree = combined_body_bvh(bodies)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = gear.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    best = 1e9
    for vert in mesh.vertices:
        found = tree.find_nearest(evaluated.matrix_world @ vert.co)
        if found[0] is not None:
            best = min(best, found[3])
    evaluated.to_mesh_clear()
    return best


def evaluate(gear: bpy.types.Object, bodies: list[bpy.types.Object], armature: bpy.types.Object) -> dict:
    issues: list[str] = []
    poses: dict[str, int] = {}
    clear_pose(armature)
    rest = overlap_count(gear, bodies)
    poses["idle"] = rest
    if rest:
        issues.append(f"Idle pose: bow intersects the body ({rest} triangle pairs, BVH overlap).")
    metrics = gear_metrics(gear)
    bone = metrics["bone"] or ""
    if not (is_hand_bone(bone) or is_back_bone(bone)):
        issues.append(
            f"Gear bone is {bone or 'unparented'}; a bow belongs on a hand or a spine bone."
        )
    low, high = body_bounds(bodies)
    height = max(high.z - low.z, 0.5)
    ratio = metrics["longestM"] / height
    metrics["bodyHeightM"] = round(height, 3)
    if not (0.35 <= ratio <= 0.8):
        issues.append(
            f"Gear length is {metrics['longestM']}m on a {height:.2f}m body ({ratio:.2f}x); "
            "expected a bow between 0.35x and 0.8x the body height."
        )
    gap = body_gap(gear, bodies)
    metrics["gapM"] = round(gap, 3)
    if gap > max(0.05, 0.035 * height):
        issues.append(f"Bow floats {gap:.2f}m away from the body; it should rest against the back or sit in the hand.")
    if is_back_bone(bone):
        facing = facing_direction(armature)
        center = Vector(metrics["center"])
        spine = (armature.matrix_world @ armature.pose.bones[bone].matrix).to_translation()
        if (center - spine).dot(facing) > 0:
            issues.append("Bow on a spine bone sits in front of the body, not on the back.")
    if metrics["upDot"] < 0.75 and is_back_bone(bone):
        issues.append(f"Bow on the back is not upright (vertical alignment {metrics['upDot']}).")
    if is_hand_bone(bone) and rest > 0:
        issues.append("Bow is parented to the hand but its mesh passes through the torso. Orientation is wrong.")

    pose_arms_up(armature)
    arms = overlap_count(gear, bodies)
    poses["armsUp"] = arms
    if arms:
        issues.append(f"Arms-up pose: overlap grows to {arms} triangle pairs.")

    walk_name = pose_walk(armature)
    walk = overlap_count(gear, bodies)
    poses["walk"] = walk
    if walk:
        clip = walk_name if isinstance(walk_name, str) else "walk"
        issues.append(f"Walk frame ({clip}): overlap is {walk} triangle pairs.")
    if isinstance(walk_name, str) and walk_name.startswith("no "):
        issues.append("Walk clip missing, so the movement check could not run.")

    clear_pose(armature)
    passed = not issues
    return {"pass": passed, "issues": issues, "poses": poses, "gear": metrics}


def export_glb(path: Path) -> None:
    drop_helper_objects()
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        export_animations=True,
        export_skins=True,
        export_yup=True,
    )


def main() -> None:
    args = parse_args()
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=args.character)
    armature = find_armature()
    gear_objects = [obj for obj in bpy.data.objects if is_gear(obj)]
    if not gear_objects:
        raise SystemExit("Fit check found no gear mesh. Equip a bow or sword first.")
    gear = gear_objects[0]
    bodies = body_meshes({obj.name for obj in gear_objects})
    attempts = []
    fixes: list[str] = []

    for attempt_index in range(3):
        report = evaluate(gear, bodies, armature)
        renders = render_views(out_dir, armature, bodies, f"try{attempt_index + 1}")
        attempts.append(
            {
                "try": attempt_index + 1,
                "pass": report["pass"],
                "issues": report["issues"],
                "poses": report["poses"],
                "gear": report["gear"],
                "fixesApplied": list(fixes),
                "renders": renders,
            }
        )
        print(f"FIT try {attempt_index + 1} pass={report['pass']} poses={report['poses']}")
        if report["pass"]:
            break
        if attempt_index >= 2:
            break
        clear_pose(armature)
        if attempt_index == 0:
            fixes.append(reparent_upright(gear, armature, bodies))
        else:
            low, high = body_bounds(bodies)
            fixes.append(push_out(gear, bodies, 0.03 * max(high.z - low.z, 0.5)))
            if gear.parent_type == "BONE":
                parent_keep_world(gear, armature, gear.parent_bone)

    passed = attempts[-1]["pass"]
    shipped = None
    if passed:
        shipped = "equipped-pass.glb"
        export_glb(out_dir / shipped)
    payload = {
        "character": args.name,
        "gear": args.gear,
        "source": "blender-fit-check",
        "script": "scripts/blender/fit_check.py",
        "pass": passed,
        "needsHuman": not passed,
        "ship": passed,
        "attempts": attempts,
        "glb": shipped,
        "note": args.note,
    }
    (out_dir / "report.json").write_text(json.dumps(payload, indent=2))
    print("FIT report", "PASS" if passed else "NEEDS HUMAN")


if __name__ == "__main__":
    main()
