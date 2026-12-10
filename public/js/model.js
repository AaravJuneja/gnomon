import { DAY, HOUR, isNum } from './format.js';

const num = (v) => (isNum(v) ? v : null);
const str = (v, fallback = '') => (typeof v === 'string' ? v : fallback);
const SCOPES = new Set(['project', 'account', 'unavailable']);

export const COMPUTE_ID = 'workers';

/** Coerce an API payload into a shape the renderer can trust. */
export function normalize(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('The usage API returned an unreadable response.');

  const generatedAt = Date.parse(raw.generatedAt);
  const now = Date.now();
  const fallbackReset = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate() + 1,
  );
  const resetAt = Date.parse(raw.resetAt);

  const projects = Array.isArray(raw.projects)
    ? raw.projects
        .filter((p) => p && typeof p.id === 'string')
        .map((p) => ({
          id: p.id,
          name: str(p.name) || p.id,
          requests: num(p.requests),
          errors: num(p.errors),
        }))
    : [];

  const metrics = Array.isArray(raw.metrics)
    ? raw.metrics
        .filter((m) => m && typeof m.id === 'string')
        .map((m) => ({
          id: m.id,
          label: str(m.label) || m.id,
          used: num(m.used),
          accountUsed: num(m.accountUsed),
          limit: num(m.limit),
          unit: str(m.unit),
          scope: SCOPES.has(m.scope) ? m.scope : 'unavailable',
        }))
    : [];

  const history = Array.isArray(raw.history)
    ? raw.history
        .filter((d) => d && typeof d.date === 'string')
        .map((d) => ({ date: d.date, requests: num(d.requests) }))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    : null;

  const workers = Array.isArray(raw.workers)
    ? raw.workers
        .filter((w) => w && typeof w.name === 'string')
        .map((w) => ({ name: w.name, requests: num(w.requests), errors: num(w.errors) }))
    : null;

  const durableRelays = Array.isArray(raw.durableRelays)
    ? raw.durableRelays.filter((relay) => relay && typeof relay.className === 'string').map((relay) => ({
        worker: str(relay.worker),
        className: relay.className,
        upstream: str(relay.upstream),
        state: str(relay.state),
        requests: num(relay.requests),
        duration: num(relay.duration),
        activeSeconds: num(relay.activeSeconds),
        outbound: num(relay.outbound),
      }))
    : [];

  const rawHistory = raw.durableHistory && typeof raw.durableHistory === 'object' ? raw.durableHistory : null;
  const durableHistory = rawHistory
    ? {
        account: durableDays(rawHistory.account),
        relays: Array.isArray(rawHistory.relays)
          ? rawHistory.relays.filter((relay) => relay && typeof relay.className === 'string').map((relay) => ({
              worker: str(relay.worker),
              className: relay.className,
              upstream: str(relay.upstream),
              days: durableDays(relay.days),
            }))
          : [],
      }
    : null;

  return {
    mode: raw.mode === 'live' ? 'live' : 'demo',
    generatedAt: Number.isFinite(generatedAt) ? generatedAt : now,
    resetAt: Number.isFinite(resetAt) ? resetAt : fallbackReset,
    accountName: str(raw.accountName),
    project: typeof raw.project === 'string' && raw.project ? raw.project : null,
    projects,
    accountRequests: num(raw.accountRequests),
    metrics,
    history,
    workers,
    durableRelays,
    durableHistory,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((w) => typeof w === 'string' && w.trim()) : [],
  };
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Stored completed UTC days, newest first. Missing values stay null. */
function durableDays(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((d) => d && typeof d.day === 'string' && DAY_KEY.test(d.day))
    .map((d) => ({
      day: d.day,
      requests: num(d.requests),
      duration: num(d.duration),
      activeSeconds: num(d.activeSeconds),
      outbound: num(d.outbound),
    }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/**
 * What a gauge should draw for a metric in the current view.
 * `primary` is the number the view is about, `account` the shared total.
 */
export function readMetric(metric, projectSelected) {
  const limit = isNum(metric.limit) && metric.limit > 0 ? metric.limit : null;
  const account = metric.accountUsed ?? (metric.scope === 'account' ? metric.used : null);
  let primary = null;
  let kind;

  if (!projectSelected) {
    kind = 'account';
    primary = metric.used ?? account;
  } else if (metric.scope === 'project') {
    kind = 'project';
    primary = metric.used;
  } else if (metric.scope === 'account') {
    kind = 'account-only';
    primary = metric.used ?? account;
  } else {
    kind = 'unavailable';
    primary = null;
  }

  const ratio = (v) => (limit !== null && isNum(v) ? v / limit : null);
  const accountRatio = ratio(account);
  return {
    kind,
    limit,
    primary,
    primaryRatio: ratio(primary),
    account,
    accountRatio,
    level: levelFor(accountRatio),
  };
}

/** Quota pressure is always judged on the shared account total. */
export function levelFor(ratio) {
  if (!isNum(ratio)) return 'none';
  if (ratio >= 1) return 'over';
  if (ratio >= 0.9) return 'critical';
  if (ratio >= 0.75) return 'warn';
  return 'ok';
}

export function dayProgress(resetAt, now = Date.now()) {
  const start = resetAt - DAY;
  return Math.min(1, Math.max(0, (now - start) / DAY));
}

/** Linear projection of the shared total to the next reset. */
export function pace(accountUsed, limit, resetAt, now = Date.now()) {
  if (!isNum(accountUsed) || !isNum(limit) || limit <= 0) return null;
  const start = resetAt - DAY;
  const elapsed = now - start;
  if (elapsed < HOUR || elapsed > DAY) return null;
  if (accountUsed >= limit) return { reached: true, ratio: accountUsed / limit, runoutAt: null };
  const rate = accountUsed / elapsed;
  if (rate <= 0) return { reached: false, ratio: 0, runoutAt: null };
  const runoutAt = start + limit / rate;
  return {
    reached: false,
    ratio: (rate * DAY) / limit,
    runoutAt: runoutAt < resetAt ? runoutAt : null,
  };
}
