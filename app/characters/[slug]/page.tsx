import Link from "next/link";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import { CharacterStage } from "@/components/CharacterStage";

export const dynamic = "force-dynamic";

export default async function CharacterPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug !== "wren-ashby") notFound();
  const report = JSON.parse(await readFile(path.join(process.cwd(), "public", "fitcheck", "wren", "report.json"), "utf8")) as {
    pass: boolean;
    note: string;
  };
  return (
    <main className="shell">
      <p className="eyebrow">Wren Ashby · CC0 stand-in</p>
      <h1>{report.pass ? "Fit check passed" : "Not shipped"}</h1>
      <p className="lede">
        LOAR has no mesh for Wren yet. This viewer shows the Quaternius ranger used as the fit-check subject, with a bow
        parented by scripts/blender/equip.py. {report.note}
      </p>
      <p><Link href="/">Queue</Link> · <Link href="/gallery">Gallery</Link> · <a href="https://loar.fun/wiki/entity/ec577529-7ed8-4d9e-9b99-25891941639b">Wren on LOAR</a></p>
      <CharacterStage
        src="/models/wren-under-test.glb"
        label={report.pass ? "Passing stand-in, spinning." : "Mesh under test. Fit check did not pass, so this is not a shipped character."}
      />
    </main>
  );
}
