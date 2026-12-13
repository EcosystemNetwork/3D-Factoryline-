"""Parent a bow or sword onto a rigged GLB and optionally render a thumbnail.

Used locally to bake the demo-mode placeholders, and inside Vercel Sandbox
for a live Equip step:

  blender --background --python equip.py -- \\
    --character in.glb --out equipped.glb --gear bow
"""

from __future__ import annotations

import argparse
import math
import sys

import bpy
from mathutils import Euler, Matrix, Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--character", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--gear", choices=["bow", "sword"], required=True)
    parser.add_argument("--weapon", default="")
    parser.add_argument("--thumb", default="")
    parser.add_argument("--bone", default="")
    return parser.parse_args(argv)


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mesh_objects():
    return [obj for obj in bpy.data.objects if obj.type == "MESH"]


def world_bbox():
    low = Vector((1e9, 1e9, 1e9))
    high = Vector((-1e9, -1e9, -1e9))
    found = False
    for obj in mesh_objects():
        if obj.name.startswith("Greenwood"):
            continue
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            low.x, low.y, low.z = min(low.x, world.x), min(low.y, world.y), min(low.z, world.z)
            high.x = max(high.x, world.x)
            high.y = max(high.y, world.y)
            high.z = max(high.z, world.z)
            found = True
    if not found:
        return Vector((0, 0, 0)), Vector((0, 0, 1.8))
    return low, high


def find_armature():
    arms = [obj for obj in bpy.data.objects if obj.type == "ARMATURE"]
    if not arms:
        raise SystemExit("No armature in the character file. Rig step did not produce a skeleton.")
    return max(arms, key=lambda arm: len(arm.data.bones))


def pick_bone(armature, gear: str, requested: str) -> str:
    names = {bone.name for bone in armature.data.bones}
    if requested and requested in names:
        return requested
    candidates = ["hand_r", "Hand_R", "Palm.R", "mixamorig:RightHand", "RightHand", "R_Hand"]
    for name in candidates:
        if name in names:
            return name
    # Last resort: any right-hand bone, whatever the rig's naming style.
    for bone in armature.data.bones:
        key = bone.name.split(":")[-1].lower()
        right = key.startswith(("r_", "r.", "right")) or key.endswith(("_r", ".r", "right"))
        if right and ("hand" in key or "palm" in key) and "twist" not in key:
            return bone.name
    raise SystemExit(
        "No hand bone found. Expected hand_r or Palm.R. Bones: "
        + ", ".join(sorted(names)[:40])
    )


def assign_material(obj, name: str, color):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    principled = mat.node_tree.nodes.get("Principled BSDF")
    if principled:
        principled.inputs["Base Color"].default_value = (*color, 1)
        if "Roughness" in principled.inputs:
            principled.inputs["Roughness"].default_value = 0.45
    obj.data.materials.append(mat)


def make_bow() -> bpy.types.Object:
    mesh = bpy.data.meshes.new("GreenwoodBowMesh")
    obj = bpy.data.objects.new("GreenwoodBow", mesh)
    bpy.context.scene.collection.objects.link(obj)
    import bmesh

    bm = bmesh.new()
    segments = 18
    radius = 0.012
    ring = 6
    spine = []
    for i in range(segments + 1):
        t = i / segments
        angle = math.radians(-62 + 124 * t)
        # Bow stands in local +Z, curve in X.
        spine.append(Vector((math.sin(angle) * 0.16, 0, (t - 0.5) * 1.15)))
    for point in spine:
        for k in range(ring):
            theta = (k / ring) * math.tau
            offset = Vector((math.cos(theta) * radius, math.sin(theta) * radius, 0))
            bm.verts.new(point + offset)
    bm.verts.ensure_lookup_table()
    for i in range(segments):
        for k in range(ring):
            a = i * ring + k
            b = i * ring + (k + 1) % ring
            c = (i + 1) * ring + k
            d = (i + 1) * ring + (k + 1) % ring
            bm.faces.new((bm.verts[a], bm.verts[b], bm.verts[d], bm.verts[c]))
    # String: a thin quad from tip to tip, slightly in front.
    tip_a = spine[0] + Vector((0, -0.01, 0))
    tip_b = spine[-1] + Vector((0, -0.01, 0))
    s0 = bm.verts.new(tip_a + Vector((-0.003, 0, 0)))
    s1 = bm.verts.new(tip_a + Vector((0.003, 0, 0)))
    s2 = bm.verts.new(tip_b + Vector((0.003, 0, 0)))
    s3 = bm.verts.new(tip_b + Vector((-0.003, 0, 0)))
    bm.faces.new((s0, s1, s2, s3))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    assign_material(obj, "GreenwoodYew", (0.28, 0.16, 0.07))
    return obj


def import_sword(path: str) -> bpy.types.Object:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [obj for obj in bpy.data.objects if obj not in before and obj.type == "MESH"]
    if not imported:
        raise SystemExit(f"Sword file has no mesh: {path}")
    # Join if the weapon imported as several meshes.
    bpy.ops.object.select_all(action="DESELECT")
    for obj in imported:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = imported[0]
    if len(imported) > 1:
        bpy.ops.object.join()
    sword = bpy.context.view_layer.objects.active
    sword.name = "GreenwoodSword"
    # Normalize length to about 0.95m along the longest axis, then stand it on Z.
    low, high = Vector((1e9, 1e9, 1e9)), Vector((-1e9, -1e9, -1e9))
    for corner in sword.bound_box:
        world = sword.matrix_world @ Vector(corner)
        for i in range(3):
            low[i] = min(low[i], world[i])
            high[i] = max(high[i], world[i])
    size = high - low
    longest = max(size.x, size.y, size.z) or 1
    sword.scale = sword.scale * (0.95 / longest)
    bpy.context.view_layer.update()
    return sword


def bone_world(armature, bone_name: str) -> Matrix:
    pose = armature.pose.bones[bone_name]
    return armature.matrix_world @ pose.matrix


def place_on_bone(obj, armature, bone_name: str, gear: str) -> None:
    world = bone_world(armature, bone_name)
    # Keep the size set before placement; the bone matrix below carries no scale.
    size = Matrix.Diagonal((*obj.scale, 1.0))
    if gear == "bow":
        # Sit the grip in the palm and let the limbs run along the forearm.
        local = Matrix.Translation((0.02, 0.04, 0.02)) @ Euler((math.radians(80), math.radians(10), math.radians(90)), "XYZ").to_matrix().to_4x4()
    else:
        local = Matrix.Translation((0.0, 0.08, 0.02)) @ Euler((math.radians(90), 0, math.radians(20)), "XYZ").to_matrix().to_4x4()
    obj.matrix_world = world.normalized() @ local @ size
    bpy.context.view_layer.update()
    preserved = obj.matrix_world.copy()
    obj.parent = armature
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    obj.matrix_world = preserved
    bpy.context.view_layer.update()


def frame_camera(path: str) -> None:
    low, high = world_bbox()
    center = (low + high) * 0.5
    height = max(high.z - low.z, 0.5)
    cam_data = bpy.data.cameras.new("GreenwoodCam")
    cam_data.lens = 50
    cam = bpy.data.objects.new("GreenwoodCam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = center + Vector((height * 0.95, -height * 1.35, height * 0.28))
    direction = center + Vector((0, 0, height * 0.05)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = 900
    scene.render.resolution_y = 1100
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "MATERIAL"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def drop_helper_objects() -> None:
    """Remove importer helpers (bone display shapes such as "Icosphere") so they
    are not exported as real meshes and later mistaken for the body."""
    shapes = set()
    for arm in bpy.data.objects:
        if arm.type != "ARMATURE":
            continue
        for pose_bone in arm.pose.bones:
            if pose_bone.custom_shape:
                shapes.add(pose_bone.custom_shape)
                pose_bone.custom_shape = None
    hidden = bpy.data.collections.get("glTF_not_exported")
    if hidden:
        shapes.update(hidden.objects)
    for obj in shapes:
        bpy.data.objects.remove(obj, do_unlink=True)


def drop_existing_gear() -> None:
    """A character that was equipped before keeps one bow, not two."""
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and obj.name.startswith("Greenwood"):
            bpy.data.objects.remove(obj, do_unlink=True)


def export_glb(path: str) -> None:
    drop_helper_objects()
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_animations=True,
        export_skins=True,
        export_yup=True,
        use_selection=False,
    )


def main() -> None:
    args = parse_args()
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=args.character)
    drop_helper_objects()
    drop_existing_gear()
    armature = find_armature()
    bone = pick_bone(armature, args.gear, args.bone)
    print(f"GREENWOOD equip bone={bone} gear={args.gear}")
    if args.gear == "bow":
        prop = make_bow()
        # Size the bow to the character: about 0.62 x body height (1.15m on a 1.85m body).
        low, high = world_bbox()
        height = max(high.z - low.z, 0.5)
        scale = 0.62 * height / 1.15
        prop.scale = (scale, scale, scale)
        bpy.context.view_layer.update()
    else:
        if not args.weapon:
            raise SystemExit("--weapon is required when --gear sword")
        prop = import_sword(args.weapon)
    place_on_bone(prop, armature, bone, args.gear)
    export_glb(args.out)
    if args.thumb:
        frame_camera(args.thumb)
    print(f"GREENWOOD wrote {args.out}")


if __name__ == "__main__":
    main()
