import Link from "next/link";
import { FactoryBoard } from "@/components/FactoryBoard";
import { getBacklog } from "@/lib/backlog";
import { readLimits } from "@/lib/limits";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [backlog, limits] = await Promise.all([getBacklog(), Promise.resolve(readLimits())]);
  return (
    <main className="shell">
      <header className="top">
        <div>
          <p className="eyebrow">LOAR · Greenwood Outlaws</p>
          <h1>3D Art Factory</h1>
          <p className="lede">
            The backlog is the Greenwood cast from LOAR. A job queue runs at most {limits.maxConcurrency} at once,
            Tripo calls are throttled apart from that, and Ship waits on a Blender fit check.
          </p>
        </div>
        <nav className="nav">
          <Link href="/gallery">Gallery</Link>
          <Link href="/characters/wren-ashby">Wren</Link>
        </nav>
      </header>
      <FactoryBoard backlog={backlog} limits={limits} />
    </main>
  );
}
