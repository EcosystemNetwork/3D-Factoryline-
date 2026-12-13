export async function startBacklogWorkstream(title: string, brief: string): Promise<{ started: boolean; sessionId?: string; reason?: string }> {
  const apiKey = process.env.FACTORY_API_KEY;
  if (!apiKey) return { started: false, reason: "FACTORY_API_KEY is not set. Factory Router model id is auto." };
  const environmentId = process.env.FACTORY_ENVIRONMENT_ID;
  const computerId = process.env.FACTORY_COMPUTER_ID;
  const target = environmentId
    ? { kind: "environment" as const, environmentId }
    : computerId
      ? { kind: "computer" as const, computerId }
      : null;
  if (!target) {
    return {
      started: false,
      reason: "Factory key is set. Add FACTORY_ENVIRONMENT_ID or FACTORY_COMPUTER_ID before a workstream can start. Model id stays auto (Factory Router).",
    };
  }
  const factoryApi = await import("@factory/droid-sdk/api");
  const client = factoryApi.createFactoryClient({ apiKey });
  const started = await factoryApi.createWorkstream({
    client,
    body: {
      target,
      title: title.slice(0, 120),
      brief,
    },
  });
  if (started.error !== undefined) {
    const detail = typeof started.error === "object" && started.error && "detail" in started.error
      ? String((started.error as { detail?: unknown }).detail ?? "Factory refused the workstream")
      : "Factory refused the workstream";
    return { started: false, reason: detail.slice(0, 240) };
  }
  return { started: true, sessionId: started.data.sessionId };
}
