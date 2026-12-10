const api = "https://api.cloudflare.com/client/v4";
const rowLimit = 10000;

export interface Row {
  dimensions?: Record<string, string>;
  sum?: Record<string, number>;
  count?: number;
}

interface Dataset {
  node: string;
  fields: string;
  aggregate?: boolean;
  history?: boolean;
}

const datasets = {
  today: { node: "workersInvocationsAdaptive", fields: "sum { requests }", aggregate: true },
  workers: { node: "workersInvocationsAdaptive", fields: "dimensions { scriptName } sum { requests errors }" },
  history: { node: "workersInvocationsAdaptive", fields: "dimensions { date scriptName } sum { requests }", history: true },
  workflowEvents: { node: "workflowsAdaptiveGroups", fields: "dimensions { workflowName eventType } count" },
  d1: { node: "d1AnalyticsAdaptiveGroups", fields: "dimensions { databaseId } sum { rowsRead rowsWritten }" },
  kv: { node: "kvOperationsAdaptiveGroups", fields: "dimensions { namespaceId actionType } sum { requests }" },
  queues: { node: "queueMessageOperationsAdaptiveGroups", fields: "dimensions { queueId } sum { billableOperations }" },
  ai: { node: "aiInferenceAdaptiveGroups", fields: "sum { totalNeurons }", aggregate: true },
} satisfies Record<string, Dataset>;

type RawAnalytics = Record<keyof typeof datasets, Row[] | null>;
export type Analytics = Omit<RawAnalytics, "workflowEvents"> & Record<"workflowStarts" | "workflowSteps", Row[] | null>;

export async function collectAnalytics(accountId: string, token: string, now: Date, today: string, historyStart: string): Promise<Analytics> {
  const results = await Promise.all(Object.entries(datasets).map(async ([key, dataset]) => {
    const start = `${"history" in dataset ? historyStart : today}T00:00:00.000Z`;
    const limit = "aggregate" in dataset ? 1 : rowLimit;
    const query = `query Usage($account: string!, $start: Time!, $end: Time!) {
      viewer { accounts(filter: {accountTag: $account}) {
        rows: ${dataset.node}(limit: ${limit}, filter: {datetime_geq: $start, datetime_lt: $end}) {
          ${dataset.fields}
        }
      } }
    }`;

    try {
      const response = await fetch(`${api}/graphql`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables: { account: accountId, start, end: now.toISOString() } }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return [key, null];
      }
      const result = await response.json() as {
        errors?: unknown[] | null;
        data?: { viewer?: { accounts?: { rows?: Row[] }[] } };
      };
      const rows = result.data?.viewer?.accounts?.[0]?.rows;
      if (result.errors?.length || !Array.isArray(rows) || rows.length >= rowLimit) return [key, null];
      return [key, rows];
    } catch {
      return [key, null];
    }
  }));
  const { workflowEvents, ...analytics } = Object.fromEntries(results) as RawAnalytics;
  return {
    ...analytics,
    workflowStarts: workflowEvents?.filter(row => row.dimensions?.eventType === "WORKFLOW_START") ?? null,
    workflowSteps: workflowEvents?.filter(row => row.dimensions?.eventType === "STEP_START") ?? null,
  };
}

export async function collectWorkerNames(accountId: string, token: string): Promise<string[]> {
  // The Free plan allows at most 100 Workers. Analytics still works without script inventory access.
  try {
    const response = await fetch(`${api}/accounts/${accountId}/workers/workers?per_page=100`, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return [];
    }
    const data = await response.json() as { result?: { name?: string }[] };
    return data.result?.flatMap(worker => worker.name ? [worker.name] : []) ?? [];
  } catch {
    return [];
  }
}
