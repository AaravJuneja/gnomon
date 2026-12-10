import { createClient, type InStatement } from "@libsql/client/web";
import { collectDurableDays, collectDurableNamespaces, durableHistoryLimits, type DurableAnalytics, type DurableNamespace } from "./cloudflare";
import { readDurableRelays, type DurableRelay, type Env } from "./config";
import { dayMs, durableNamespaceIds, durableTotals, utcMidnight } from "./usage";

type HistoryEnv = Pick<Env, "CF_ACCOUNT_ID" | "CF_API_TOKEN" | "DURABLE_RELAYS" | "TURSO_DATABASE_URL" | "TURSO_AUTH_TOKEN">;

type DurableDay = { day: string } & ReturnType<typeof durableTotals>;
type DailyRow = DurableDay & { scope: string };
export type DurableHistory = {
  account: DurableDay[];
  relays: (DurableRelay & { days: DurableDay[] })[];
};

const accountScope = "account";
const backfillDays = 7;
const visibleDays = 90;

function relayScope({ worker, className }: DurableRelay) {
  return JSON.stringify([worker, className]);
}

function dateAt(timestamp: number) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function database(env: HistoryEnv) {
  if (!env.TURSO_DATABASE_URL || !env.TURSO_AUTH_TOKEN) return null;
  return createClient({
    url: env.TURSO_DATABASE_URL,
    authToken: env.TURSO_AUTH_TOKEN,
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, { ...init, redirect: "manual", signal: AbortSignal.timeout(6500) }),
  });
}

export function durableDailyRows(analytics: DurableAnalytics, namespaces: DurableNamespace[] | null,
  relays: DurableRelay[], start: number, end: number): DailyRow[] {
  if (analytics.durableInvocations === null && analytics.durablePeriodic === null) {
    throw new Error("Cloudflare Durable Object history is temporarily unavailable.");
  }

  const series = relays.flatMap(relay => {
    const ids = durableNamespaceIds(namespaces, relay);
    return ids?.size ? [{ scope: relayScope(relay), ids }] : [];
  });

  return Array.from({ length: (end - start) / dayMs }, (_, index) => {
    const day = dateAt(start + index * dayMs);
    return [
      { scope: accountScope, day, ...durableTotals(analytics, undefined, day) },
      ...series.map(({ scope, ids }) => ({ scope, day, ...durableTotals(analytics, ids, day) })),
    ];
  }).flat();
}

export async function saveDailyDurableUsage(env: HistoryEnv, now: Date, { all = false } = {}) {
  const { CF_ACCOUNT_ID: accountId, CF_API_TOKEN: token } = env;
  if (!accountId || !/^[0-9a-f]{32}$/i.test(accountId) || !token) {
    throw new Error("Set Cloudflare and Turso credentials to record daily Durable Object usage.");
  }
  const client = database(env);
  if (!client) throw new Error("Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN to store daily Durable Object usage.");
  try {
    const relays = readDurableRelays(env.DURABLE_RELAYS);
    const end = utcMidnight(now);
    const collectedAt = new Date().toISOString();
    const [limits, namespaces] = await Promise.all([
      all ? durableHistoryLimits(accountId, token) : null,
      relays.length ? collectDurableNamespaces(accountId, token) : null,
    ]);
    // The UTC day containing the retention cutoff may have an incomplete total.
    const start = limits ? Math.ceil((Date.now() - limits.retentionMs) / dayMs) * dayMs : end - backfillDays * dayMs;
    const span = limits ? Math.min(backfillDays, Math.floor(limits.querySpanMs / dayMs)) * dayMs : backfillDays * dayMs;
    if (span < dayMs || start >= end) throw new Error("Cloudflare does not provide a full UTC day of Durable Object history.");
    const sql = `INSERT INTO durable_daily
      (account_id, scope, day, requests, active_seconds, duration_gb_seconds, outbound_requests, collected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, scope, day) DO UPDATE SET
        requests = COALESCE(excluded.requests, durable_daily.requests),
        active_seconds = COALESCE(excluded.active_seconds, durable_daily.active_seconds),
        duration_gb_seconds = COALESCE(excluded.duration_gb_seconds, durable_daily.duration_gb_seconds),
        outbound_requests = COALESCE(excluded.outbound_requests, durable_daily.outbound_requests),
        collected_at = excluded.collected_at
      WHERE excluded.collected_at >= durable_daily.collected_at`;
    let count = 0;
    let partial = relays.length > 0 && namespaces === null;
    for (let from = start; from < end; from += span) {
      const to = Math.min(from + span, end);
      const analytics = await collectDurableDays(accountId, token, new Date(from).toISOString(), new Date(to).toISOString());
      const rows = durableDailyRows(analytics, namespaces, relays, from, to);
      const statements: InStatement[] = rows.map(row => ({ sql, args: [
        accountId, row.scope, row.day, row.requests, row.activeSeconds, row.duration, row.outbound, collectedAt,
      ] }));
      await client.batch(statements, "write");
      count += rows.length;
      partial ||= rows.some(row => Object.values(row).includes(null));
    }
    if (partial) {
      throw new Error("Saved partial Durable Object history. Some Cloudflare metrics or relay inventory were unavailable.");
    }
    return count;
  } finally {
    client.close();
  }
}

export async function readDurableHistory(env: HistoryEnv, relays: DurableRelay[], now: Date): Promise<DurableHistory | null> {
  const client = database(env);
  if (!client) return null;
  try {
    const end = utcMidnight(now);
    const scopes = [accountScope, ...relays.map(relayScope)];
    const result = await client.execute({
      sql: `SELECT scope, day, requests, active_seconds, duration_gb_seconds, outbound_requests
        FROM durable_daily
        WHERE account_id = ? AND scope IN (${scopes.map(() => "?").join(", ")}) AND day >= ? AND day < ?
        ORDER BY day DESC`,
      args: [env.CF_ACCOUNT_ID ?? "", ...scopes, dateAt(end - visibleDays * dayMs), dateAt(end)],
    });
    const series = new Map<string, DurableDay[]>();
    for (const row of result.rows) {
      const scope = String(row.scope);
      const days = series.get(scope) ?? [];
      days.push({ day: String(row.day), requests: row.requests as number | null, activeSeconds: row.active_seconds as number | null,
        duration: row.duration_gb_seconds as number | null, outbound: row.outbound_requests as number | null });
      series.set(scope, days);
    }
    return { account: series.get(accountScope) ?? [], relays: relays.map(relay => ({ ...relay, days: series.get(relayScope(relay)) ?? [] })) };
  } finally {
    client.close();
  }
}
