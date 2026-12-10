export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const fullFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const decimalFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const compactFmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDayFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const clockFmt = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
const stampFmt = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'UTC',
});

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function full(n) {
  return isNum(n) ? fullFmt.format(n) : null;
}

export function decimal(n) {
  if (!isNum(n)) return null;
  return n > 0 && n < 0.001 ? `<${decimalFmt.format(0.001)}` : decimalFmt.format(n);
}

/** Full digits below 10,000 so small counts stay exact, compact above. */
export function compact(n) {
  if (!isNum(n)) return null;
  return Math.abs(n) < 10_000 ? fullFmt.format(n) : compactFmt.format(n);
}

/** Percent from a 0..1+ ratio with precision that keeps small usage visible. */
export function percent(ratio) {
  if (!isNum(ratio)) return null;
  const p = ratio * 100;
  if (p === 0) return '0%';
  if (p < 0.1) return '<0.1%';
  if (p < 10) return `${(Math.floor(p * 10) / 10).toString()}%`;
  if (p < 100) return `${Math.floor(p)}%`;
  return `${Math.round(p)}%`;
}

const gbsFmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** GB-s with fixed decimals so table columns line up. */
export function gbSeconds(n) {
  if (!isNum(n)) return null;
  return n > 0 && n < 0.01 ? `<${gbsFmt.format(0.01)}` : gbsFmt.format(n);
}

/** Cumulative Durable Object active time, which can exceed a day. */
export function activeTime(seconds) {
  if (!isNum(seconds)) return null;
  if (seconds < 60) return `${decimal(seconds)} s`;
  const remainder = Math.floor(seconds) % 60;
  return `${duration(seconds * 1000)}${remainder ? ` ${remainder}s` : ''}`;
}

export function utcClock(ms) {
  return `${clockFmt.format(new Date(ms))} UTC`;
}

export function utcStamp(ms) {
  return `${stampFmt.format(new Date(ms))} UTC`;
}

function parseDay(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d);
}

export function shortDay(iso) {
  const t = parseDay(iso);
  return t === null ? String(iso) : dayFmt.format(new Date(t));
}

export function longDay(iso) {
  const t = parseDay(iso);
  return t === null ? String(iso) : longDayFmt.format(new Date(t));
}

export function todayUtc(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function duration(ms) {
  if (!isNum(ms) || ms <= 0) return 'now';
  if (ms < MINUTE) return 'under a minute';
  const totalMin = Math.floor(ms / MINUTE);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours === 0) return `${mins}m`;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

export function ago(ms) {
  if (!isNum(ms)) return null;
  if (ms < 45_000) return 'just now';
  if (ms < HOUR) return `${Math.round(ms / MINUTE)} min ago`;
  if (ms < DAY) return `${Math.round(ms / HOUR)} h ago`;
  return `${Math.round(ms / DAY)} d ago`;
}

export function plural(n, one, many) {
  return n === 1 ? one : many;
}
