import Link from "next/link";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getBacklog } from "@/lib/backlog";

export const dynamic = "force-dynamic";

export default async function GalleryPage() {
  const backlog = await getBacklog();
  const report = JSON.parse(await readFile(path.join(process.cwd(), "public", "fitcheck", "wren", "report.json"), "utf8")) as { pass: boolean; needsHuman: boolean };
  const cast = backlog.jobs.filter((job) => job.gaps.includes("model"));
  return (
    <main className="shell">
      <p className="eyebrow">Gallery</p>
      <h1>Shipped only if the fit check passed</h1>
      <p className="lede">
        {report.pass
          ? "Wren’s recorded Blender run passed, so her stand-in can ship."
          : "Wren’s recorded Blender run still clips. She is flagged needs human and is not shipped. The mesh below is the one under test."}
      </p>
      <p><Link href="/">Back to the queue</Link> · <Link href="/characters/wren-ashby">Open the test mesh</Link></p>
      <div className="layout" style={{ marginTop: 18 }}>
        {cast.map((job) => (
          <article key={job.id} className="panel detail">
            <h2>{job.name}</h2>
            <p className="note">{job.description}</p>
            <p className="pill bad">{job.gaps.join(" · ")}</p>
            {job.wiki ? <p><a href={job.wiki}>LOAR wiki</a></p> : null}
          </article>
        ))}
      </div>
    </main>
  );
}
