import { FactoryBoard } from "@/components/FactoryBoard";
import { getBacklog } from "@/lib/backlog";
import { readLimits } from "@/lib/limits";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [backlog, limits] = await Promise.all([getBacklog(), Promise.resolve(readLimits())]);
  return (
    <main className="page">
      <FactoryBoard backlog={backlog} limits={limits} />
    </main>
  );
}
