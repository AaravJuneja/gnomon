import { createClient, type InStatement } from "@libsql/client/web";
import { collectDurableDays, collectDurableNamespaces, type DurableAnalytics, type DurableNamespace } from "./cloudflare";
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
const visibleDays = 30;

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
  relays: DurableRelay[], now: Date): DailyRow[] {
  if (analytics.durableInvocations === null && analytics.durablePeriodic === null) {
    throw new Error("Cloudflare Durable Object history is temporarily unavailable.");
  }

  const end = utcMidnight(now);
  const series = relays.flatMap(relay => {
    const ids = durableNamespaceIds(namespaces, relay);
    return ids?.size ? [{ scope: relayScope(relay), ids }] : [];
  });

  return Array.from({ length: backfillDays }, (_, index) => {
    const day = dateAt(end - (backfillDays - index) * dayMs);
    return [
      { scope: accountScope, day, ...durableTotals(analytics, undefined, day) },
      ...series.map(({ scope, ids }) => ({ scope, day, ...durableTotals(analytics, ids, day) })),
    ];
  }).flat();
}

export async function saveDailyDurableUsage(env: HistoryEnv, now: Date) {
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
    const [analytics, namespaces] = await Promise.all([
      collectDurableDays(accountId, token, new Date(end - backfillDays * dayMs).toISOString(), new Date(end).toISOString()),
      relays.length ? collectDurableNamespaces(accountId, token) : null,
    ]);
    const rows = durableDailyRows(analytics, namespaces, relays, now);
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
    const statements: InStatement[] = rows.map(row => ({ sql, args: [
      accountId, row.scope, row.day, row.requests, row.activeSeconds, row.duration, row.outbound, collectedAt,
    ] }));
    await client.batch(statements, "write");
    if (rows.some(row => Object.values(row).includes(null)) || (relays.length && namespaces === null)) {
      throw new Error("Saved partial Durable Object history. Some Cloudflare metrics or relay inventory were unavailable.");
    }
    return rows.length;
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
