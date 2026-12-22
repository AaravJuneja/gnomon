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

type DatasetQuery = Dataset & { start: string };

function queryRows(queries: [string, DatasetQuery][], accountId: string, token: string, end: string) {
  const query = `query Usage($account: string!, $end: Time!) {
    viewer { accounts(filter: {accountTag: $account}) {
      ${queries.map(([key, { node, fields, aggregate, start }]) =>
        `${key}: ${node}(limit: ${aggregate ? 1 : rowLimit}, filter: {datetime_geq: "${start}", datetime_lt: $end}) { ${fields} }`).join("\n      ")}
    } }
  }`;
  return queryAccount<Record<string, Row[]>>(query, token, { account: accountId, end });
}

async function collectRows(queries: Record<string, DatasetQuery>, accountId: string, token: string, end: string): Promise<Record<string, Row[] | null>> {
  const entries = Object.entries(queries);
  // One failing dataset fails the whole query, so ask for each separately to keep the rest.
  const account = await queryRows(entries, accountId, token, end) ??
    Object.assign({}, ...await Promise.all(entries.map(entry => queryRows([entry], accountId, token, end)))) as Record<string, Row[]>;
  return Object.fromEntries(entries.map(([key]) => {
    const rows = account[key];
    return [key, Array.isArray(rows) && rows.length < rowLimit ? rows : null];
  }));
}

async function queryAccount<T>(query: string, token: string, variables: Record<string, string>): Promise<T | null> {
  try {
    const response = await fetch(`${api}/graphql`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const result = await response.json() as {
      errors?: unknown[] | null;
      data?: { viewer?: { accounts?: T[] } };
    };
    return result.errors?.length ? null : result.data?.viewer?.accounts?.[0] ?? null;
  } catch {
    return null;
  }
}

export async function collectAnalytics(accountId: string, token: string, now: Date, today: string, historyStart: string): Promise<Analytics> {
  const queries = Object.fromEntries(Object.entries(datasets).map(([key, dataset]) =>
    [key, { ...dataset, start: `${"history" in dataset ? historyStart : today}T00:00:00.000Z` }]));
  const { workflowEvents, ...analytics } = await collectRows(queries, accountId, token, now.toISOString()) as RawAnalytics;
  return {
    ...analytics,
    workflowStarts: workflowEvents?.filter(row => row.dimensions?.eventType === "WORKFLOW_START") ?? null,
    workflowSteps: workflowEvents?.filter(row => row.dimensions?.eventType === "STEP_START") ?? null,
  };
}

export async function collectDurableDays(accountId: string, token: string, start: string, end: string): Promise<DurableAnalytics> {
  const queries = Object.fromEntries(Object.entries(durableDatasets).map(([key, dataset]) => [key, { ...dataset, start }]));
  const results = await collectRows(queries, accountId, token, end);
  return Object.fromEntries(Object.entries(results).map(([key, rows]) =>
    [key, rows?.every(row => row.dimensions?.namespaceId && row.dimensions.date) ? rows : null])) as DurableAnalytics;
}

export async function durableHistoryLimits(accountId: string, token: string) {
  const nodes = Object.values(durableDatasets).map(dataset => dataset.node);
  const query = `query DurableHistoryLimits($account: string!) {
    viewer { accounts(filter: {accountTag: $account}) {
      settings { ${nodes.map(node => `${node} { enabled notOlderThan maxDuration }`).join(" ")} }
    } }
  }`;
  type Limit = { enabled: boolean; notOlderThan: number; maxDuration: number };
  const account = await queryAccount<{ settings?: Record<string, Limit> }>(query, token, { account: accountId });
  const limits = nodes.map(node => {
    const limit = account?.settings?.[node];
    if (!limit?.enabled || !Number.isFinite(limit.notOlderThan) || !Number.isFinite(limit.maxDuration)) {
      throw new Error("Could not determine Cloudflare's Durable Object history limits.");
    }
    return limit;
  });
  return {
    retentionMs: 1000 * Math.min(...limits.map(limit => limit.notOlderThan)),
    querySpanMs: 1000 * Math.min(...limits.map(limit => limit.maxDuration)),
  };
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

export async function collectWorkerNames(accountId: string, token: string): Promise<string[] | null> {
  const workers = await collectInventory<{ name?: string }>(accountId, token, "workers/workers", 100);
  return workers?.flatMap(worker => worker.name ? [worker.name] : []) ?? null;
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
