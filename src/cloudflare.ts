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

const durableDatasets = {
  durableInvocations: { node: "durableObjectsInvocationsAdaptiveGroups", fields: "dimensions { date namespaceId } sum { requests }" },
  durablePeriodic: { node: "durableObjectsPeriodicGroups", fields: "dimensions { date namespaceId } sum { duration activeTime subrequests inboundWebsocketMsgCount }" },
} satisfies Record<string, Dataset>;

const datasets = {
  today: { node: "workersInvocationsAdaptive", fields: "sum { requests }", aggregate: true },
  workers: { node: "workersInvocationsAdaptive", fields: "dimensions { scriptName } sum { requests errors }" },
  history: { node: "workersInvocationsAdaptive", fields: "dimensions { date scriptName } sum { requests }", history: true },
  workflowEvents: { node: "workflowsAdaptiveGroups", fields: "dimensions { workflowName eventType } count" },
  d1: { node: "d1AnalyticsAdaptiveGroups", fields: "dimensions { databaseId } sum { rowsRead rowsWritten }" },
  kv: { node: "kvOperationsAdaptiveGroups", fields: "dimensions { namespaceId actionType } sum { requests }" },
  queues: { node: "queueMessageOperationsAdaptiveGroups", fields: "dimensions { queueId } sum { billableOperations }" },
  ai: { node: "aiInferenceAdaptiveGroups", fields: "sum { totalNeurons }", aggregate: true },
  ...durableDatasets,
} satisfies Record<string, Dataset>;

type RawAnalytics = Record<keyof typeof datasets, Row[] | null>;
export type Analytics = Omit<RawAnalytics, "workflowEvents"> & Record<"workflowStarts" | "workflowSteps", Row[] | null>;
export type DurableAnalytics = Pick<Analytics, keyof typeof durableDatasets>;

async function collectRows(dataset: Dataset, accountId: string, token: string, start: string, end: string): Promise<Row[] | null> {
  const limit = dataset.aggregate ? 1 : rowLimit;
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
      body: JSON.stringify({ query, variables: { account: accountId, start, end } }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const result = await response.json() as {
      errors?: unknown[] | null;
      data?: { viewer?: { accounts?: { rows?: Row[] }[] } };
    };
    const rows = result.data?.viewer?.accounts?.[0]?.rows;
    return !result.errors?.length && Array.isArray(rows) && rows.length < rowLimit ? rows : null;
  } catch {
    return null;
  }
}

export async function collectAnalytics(accountId: string, token: string, now: Date, today: string, historyStart: string): Promise<Analytics> {
  const results = await Promise.all(Object.entries(datasets).map(async ([key, dataset]) => {
    const start = `${"history" in dataset ? historyStart : today}T00:00:00.000Z`;
    return [key, await collectRows(dataset, accountId, token, start, now.toISOString())];
  }));
  const { workflowEvents, ...analytics } = Object.fromEntries(results) as RawAnalytics;
  return {
    ...analytics,
    workflowStarts: workflowEvents?.filter(row => row.dimensions?.eventType === "WORKFLOW_START") ?? null,
    workflowSteps: workflowEvents?.filter(row => row.dimensions?.eventType === "STEP_START") ?? null,
  };
}

export async function collectDurableDays(accountId: string, token: string, start: string, end: string): Promise<DurableAnalytics> {
  const results = await Promise.all(Object.entries(durableDatasets).map(async ([key, dataset]) => {
    const rows = await collectRows(dataset, accountId, token, start, end);
    return [key, rows?.every(row => row.dimensions?.namespaceId && row.dimensions.date) ? rows : null];
  }));
  return Object.fromEntries(results) as DurableAnalytics;
}

async function collectInventory<T>(accountId: string, token: string, path: string, pageSize: number): Promise<T[] | null> {
  try {
    const response = await fetch(`${api}/accounts/${accountId}/${path}?per_page=${pageSize}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const data = await response.json() as { result?: T[]; result_info?: { total_count?: number } };
    if (!Array.isArray(data.result) || (data.result_info?.total_count ?? 0) > data.result.length) return null;
    return data.result;
  } catch {
    return null;
  }
}

export async function collectWorkerNames(accountId: string, token: string): Promise<string[]> {
  const workers = await collectInventory<{ name?: string }>(accountId, token, "workers/workers", 100);
  return workers?.flatMap(worker => worker.name ? [worker.name] : []) ?? [];
}

export interface DurableNamespace {
  id: string;
  worker: string;
  className: string;
}

export async function collectDurableNamespaces(accountId: string, token: string): Promise<DurableNamespace[] | null> {
  const namespaces = await collectInventory<{ id?: string; script?: string; class?: string }>(
    accountId, token, "workers/durable_objects/namespaces", 1000,
  );
  return namespaces?.flatMap(ns => ns.id && ns.script && ns.class
    ? [{ id: ns.id, worker: ns.script, className: ns.class }]
    : []) ?? null;
}
