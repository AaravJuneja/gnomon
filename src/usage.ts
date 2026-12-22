import type { Analytics, DurableAnalytics, DurableNamespace, Row } from "./cloudflare";
import type { DurableRelay, Project } from "./config";
import type { DurableHistory } from "./durable-history";

export const dayMs = 86_400_000;
const historyDays = 7;

export function utcMidnight(now: Date) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export function utcWindow(now: Date) {
  const midnight = utcMidnight(now);
  const dates = Array.from({ length: historyDays }, (_, i) =>
    new Date(midnight - (historyDays - i - 1) * dayMs).toISOString().slice(0, 10),
  );
  return { dates, today: dates[historyDays - 1], resetAt: new Date(midnight + dayMs).toISOString() };
}

function sum(rows: Row[] | null, field: string, keep: (row: Row) => boolean = () => true, { precise = false } = {}): number | null {
  if (rows === null) return null;
  let total = 0;
  for (const row of rows) {
    if (!keep(row)) continue;
    const value = field === "count" ? row.count : row.sum?.[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    total += value;
  }
  return precise ? total : Math.round(total);
}

function add(first: number | null, second: number | null) {
  return first === null || second === null ? null : first + second;
}

export interface Snapshot {
  mode: "demo" | "live";
  accountName: string;
  projects: Project[];
  analytics: Analytics;
  workerNames?: string[] | null;
  durableNamespaces: DurableNamespace[] | null;
  durableRelays: DurableRelay[];
  durableHistory: DurableHistory | null;
  now: Date;
}

export function durableNamespaceIds(namespaces: DurableNamespace[] | null, { worker, className }: DurableRelay) {
  if (namespaces === null) return null;
  return new Set(namespaces.filter(ns => ns.worker === worker && ns.className === className).map(ns => ns.id));
}

export function durableTotals(analytics: DurableAnalytics, ids?: Set<string>, day?: string) {
  if (ids?.size === 0) return { requests: 0, duration: 0, activeSeconds: 0, outbound: 0 };
  const keep = (row: Row) => (!ids || ids.has(row.dimensions?.namespaceId ?? "")) && (!day || row.dimensions?.date === day);
  const activeTime = sum(analytics.durablePeriodic, "activeTime", keep);
  return {
    // Non-hibernating WebSocket messages are reported separately from invocations.
    requests: add(sum(analytics.durableInvocations, "requests", keep), sum(analytics.durablePeriodic, "inboundWebsocketMsgCount", keep)),
    duration: sum(analytics.durablePeriodic, "duration", keep, { precise: true }),
    activeSeconds: activeTime === null ? null : activeTime / 1_000_000,
    outbound: sum(analytics.durablePeriodic, "subrequests", keep),
  };
}

function availableProjects({ projects, analytics, workerNames }: Snapshot): Project[] {
  const assigned = new Set(projects.flatMap(project => project.workers ?? []));
  const names = new Set(workerNames);
  for (const row of [...(analytics.workers ?? []), ...(analytics.history ?? [])]) {
    const name = row.dimensions?.scriptName;
    if (name) names.add(name);
  }
  return [...projects, ...Array.from(names).filter(name => !assigned.has(name))
    .map(name => ({ id: `worker:${name}`, name, workers: [name] }))];
}

interface Metric {
  id: string;
  label: string;
  limit: number;
  unit: string;
  used: number | null;
  accountUsed: number | null;
  scope: "project" | "account" | "unavailable";
}

export function usage(snapshot: Snapshot, projectId: string | null) {
  const { mode, accountName, analytics, now, durableNamespaces } = snapshot;
  const { dates, today, resetAt } = utcWindow(now);
  const available = availableProjects(snapshot);
  const project = available.find(candidate => candidate.id === projectId);
  if (projectId !== null && !project) return null;

  const accountRequests = sum(analytics.today, "requests") ?? sum(analytics.workers, "requests");
  const matchesWorkers = (names: string[] = []) => {
    const known = new Set(names);
    return (row: Row) => known.has(row.dimensions?.scriptName ?? "");
  };
  const projects = available.map(({ id, name, workers }) => {
    const matches = matchesWorkers(workers);
    if (!workers?.length) return { id, name, requests: 0, errors: 0 };
    return { id, name, requests: sum(analytics.workers, "requests", matches), errors: sum(analytics.workers, "errors", matches) };
  }).sort((a, b) => (b.requests ?? -1) - (a.requests ?? -1) || a.name.localeCompare(b.name));

  function makeMetric(id: string, label: string, limit: number, unit: string, accountUsed: number | null, projectUsed?: number | null): Metric {
    const used = project && projectUsed !== undefined ? projectUsed : accountUsed;
    const scope = used === null ? "unavailable" : project && projectUsed !== undefined ? "project" : "account";
    return { id, label, limit, unit, used, accountUsed, scope };
  }

  function resourceMetric(id: string, label: string, limit: number, unit: string, rows: Row[] | null,
    field: string, dimension: string, names?: string[], action?: string) {
    const forAction = (row: Row) => !action || row.dimensions?.actionType === action;
    const accountUsed = sum(rows, field, forAction);
    if (names === undefined) return makeMetric(id, label, limit, unit, accountUsed);
    const resources = new Set(names);
    const projectUsed = resources.size === 0 ? 0 : sum(rows, field, row =>
      forAction(row) && resources.has(row.dimensions?.[dimension] ?? ""),
    );
    return makeMetric(id, label, limit, unit, accountUsed, projectUsed);
  }

  const starts = sum(analytics.workflowStarts, "count");
  const projectRequests = projects.find(candidate => candidate.id === projectId)?.requests ?? null;
  const workflowNames = project?.workflows;
  const projectStarts = workflowNames?.length === 0 || starts === 0 ? 0 : workflowNames
    ? sum(analytics.workflowStarts, "count", row => workflowNames.includes(row.dimensions?.workflowName ?? ""))
    : undefined;
  const compute = makeMetric(
    "workers", starts === null ? "Worker requests" : "Workers + Workflows", 100_000, "requests",
    add(accountRequests, starts ?? 0),
    !project ? undefined : starts === null ? projectRequests : projectStarts === undefined ? undefined : add(projectRequests, projectStarts),
  );
  const durableAccount = durableTotals(analytics);
  const projectWorkers = new Set(project?.workers);
  const projectNamespaces = durableNamespaces?.filter(namespace => projectWorkers.has(namespace.worker));
  const durableProject = project && projectNamespaces ? durableTotals(analytics, new Set(projectNamespaces.map(namespace => namespace.id))) : undefined;
  const durableRelays = snapshot.durableRelays.filter(relay => !project || projectWorkers.has(relay.worker)).map(relay => {
    const ids = durableNamespaceIds(durableNamespaces, relay);
    const state = ids === null ? "unknown" : ids.size ? "deployed" : "not-deployed";
    const totals = ids?.size
      ? durableTotals(analytics, ids)
      : { requests: null, duration: null, activeSeconds: null, outbound: null };
    return { ...relay, state, ...totals };
  });
  const durableHistory = snapshot.durableHistory && {
    account: snapshot.durableHistory.account,
    relays: snapshot.durableHistory.relays.filter(relay => !project || projectWorkers.has(relay.worker)),
  };
  const metrics = [
    compute,
    resourceMetric("workflows-steps", "Workflow steps", 3_000, "steps", analytics.workflowSteps, "count", "workflowName", project?.workflows),
    resourceMetric("d1-reads", "D1 rows read", 5_000_000, "rows", analytics.d1, "rowsRead", "databaseId", project?.d1),
    resourceMetric("d1-writes", "D1 rows written", 100_000, "rows", analytics.d1, "rowsWritten", "databaseId", project?.d1),
    ...([["reads", "read", 100_000], ["writes", "write", 1_000], ["deletes", "delete", 1_000], ["lists", "list", 1_000]] as const)
      .map(([suffix, action, limit]) => resourceMetric(`kv-${suffix}`, `KV ${suffix}`, limit, "operations",
        analytics.kv, "requests", "namespaceId", project?.kv, action)),
    resourceMetric("queues", "Queue operations", 10_000, "operations", analytics.queues, "billableOperations", "queueId", project?.queues),
    makeMetric("ai", "Workers AI", 10_000, "neurons", sum(analytics.ai, "totalNeurons")),
    makeMetric("do-requests", "Observed requests", 100_000, "requests", durableAccount.requests, durableProject?.requests),
    makeMetric("do-duration", "Metered duration", 13_000, "GB-s", durableAccount.duration, durableProject?.duration),
  ];

  const matches = project ? matchesWorkers(project.workers) : () => true;
  const daily = dates.map(date => ({
    date,
    requests: (date === today ? (project ? projectRequests : accountRequests) : null) ??
      sum(analytics.history, "requests", row => row.dimensions?.date === date && matches(row)),
  }));
  const history = daily.every(day => day.requests !== null) ? daily as { date: string; requests: number }[] : null;
  const workers = analytics.workers?.filter(matches).flatMap(row => {
    const requests = row.sum?.requests;
    const errors = row.sum?.errors;
    return requests === undefined || errors === undefined ? [] : [{
      name: row.dimensions?.scriptName || "Unnamed Worker",
      requests: Math.round(requests), errors: Math.round(errors),
    }];
  }).sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name)) ?? null;

  const warnings = [
    starts === null && "Workflow starts are unavailable. The request gauge only reflects Workers.",
    workers === null && "Worker-by-Worker usage is unavailable.",
    history === null && "The seven-day request history is unavailable.",
    analytics.workflowSteps === null && "Workflow step usage is unavailable.",
    analytics.d1 === null && "D1 usage is unavailable.",
    analytics.kv === null && "KV usage is unavailable.",
    analytics.queues === null && "Queues usage is unavailable.",
    analytics.ai === null && "Workers AI usage is unavailable.",
    durableAccount.requests === null && "Durable Object request totals are unavailable.",
    durableAccount.duration === null && "Durable Object duration is unavailable.",
  ].filter((warning): warning is string => Boolean(warning));

  return { mode, generatedAt: now.toISOString(), resetAt, accountName, project: project?.id ?? null,
    projects, accountRequests, metrics, history, workers, durableRelays, durableHistory, warnings };
}
