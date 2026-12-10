import { h, s } from './dom.js';
import { compact, decimal, duration, full, percent, utcClock } from './format.js';
import { dayProgress, pace, readMetric } from './model.js';

const C = 120;
const USAGE_R = 88;
const DAY_R = 106;

function visible(ratio) {
  if (ratio === null || ratio <= 0) return 0;
  return Math.min(100, Math.max(0.8, ratio * 100));
}

function arc({ cx, r, ratio, className }) {
  const p = visible(ratio);
  return s('circle', {
    class: p === 0 ? `${className} is-zero` : className,
    cx,
    cy: cx,
    r,
    pathLength: 100,
    'stroke-dasharray': `${p} 100`,
    transform: `rotate(-90 ${cx} ${cx})`,
  });
}

function dayDot(day) {
  const a = day * Math.PI * 2;
  return { cx: (C + DAY_R * Math.sin(a)).toFixed(2), cy: (C - DAY_R * Math.cos(a)).toFixed(2) };
}

/** Move the UTC day hand without re-rendering the dial. */
export function updateDayHand(root, resetAt, now = Date.now()) {
  const day = dayProgress(resetAt, now);
  for (const el of root.querySelectorAll('[data-day-arc]')) {
    el.setAttribute('stroke-dasharray', `${day * 100} 100`);
  }
  for (const el of root.querySelectorAll('[data-day-dot]')) {
    const { cx, cy } = dayDot(day);
    el.setAttribute('cx', cx);
    el.setAttribute('cy', cy);
  }
  for (const el of root.querySelectorAll('[data-day-pct]')) {
    el.textContent = percent(day);
  }
}

function dialSvg(view, day) {
  const ticks = [];
  for (let i = 0; i < 24; i++) {
    const major = i % 6 === 0;
    ticks.push(
      s('line', {
        class: major ? 'dial__tick dial__tick--major' : 'dial__tick',
        x1: C,
        x2: C,
        y1: C - 119,
        y2: C - (major ? 111 : 114),
        transform: `rotate(${i * 15} ${C} ${C})`,
      }),
    );
  }
  const noData = view.primary === null && view.account === null;
  const dot = dayDot(day);
  return s(
    'svg',
    { class: 'dial__svg', viewBox: '0 0 240 240', 'aria-hidden': 'true', focusable: 'false' },
    s('g', null, ticks),
    s('circle', { class: 'dial__day-track', cx: C, cy: C, r: DAY_R }),
    s('circle', {
      class: 'dial__day-arc',
      cx: C,
      cy: C,
      r: DAY_R,
      pathLength: 100,
      'stroke-dasharray': `${day * 100} 100`,
      transform: `rotate(-90 ${C} ${C})`,
      'data-day-arc': true,
    }),
    s('circle', { class: noData ? 'track track--null' : 'track', cx: C, cy: C, r: USAGE_R }),
    view.kind === 'project' ? arc({ cx: C, r: USAGE_R, ratio: view.accountRatio, className: 'arc arc--account' }) : null,
    view.kind === 'unavailable' ? arc({ cx: C, r: USAGE_R, ratio: view.accountRatio, className: 'arc arc--account' }) : null,
    view.kind !== 'unavailable' ? arc({ cx: C, r: USAGE_R, ratio: view.primaryRatio, className: 'arc arc--used' }) : null,
    s('circle', { class: 'dial__day-dot', r: 4.5, cx: dot.cx, cy: dot.cy, 'data-day-dot': true }),
  );
}

function centerText(view) {
  if (view.kind === 'unavailable' || view.primary === null) {
    return h('div', { class: 'dial__center' },
      h('span', { class: 'dial__value dial__value--null' }, 'No data'),
      h('span', { class: 'dial__caption' }, view.kind === 'unavailable' ? 'for this project' : 'usage unavailable'),
    );
  }
  if (view.limit === null) {
    return h('div', { class: 'dial__center' },
      h('span', { class: 'dial__value' }, compact(view.primary)),
      h('span', { class: 'dial__caption' }, 'no limit reported'),
    );
  }
  return h('div', { class: 'dial__center' },
    h('span', { class: 'dial__value' }, percent(view.primaryRatio)),
    h('span', { class: 'dial__caption' }, view.kind === 'project' ? 'of shared allowance' : 'of daily allowance'),
  );
}

function paceLine(view, resetAt, now) {
  if (view.account === null) return { text: 'Not available without an account total.', tone: 'muted' };
  const p = pace(view.account, view.limit, resetAt, now);
  if (!p) return { text: 'Projection starts one hour into the UTC day.', tone: 'muted' };
  if (p.reached) return { text: 'Allowance used up until reset.', tone: 'over' };
  if (p.runoutAt) return { text: `Runs out about ${utcClock(p.runoutAt)} at this pace.`, tone: 'critical' };
  return { text: `About ${percent(p.ratio)} by reset at this pace.`, tone: p.ratio >= 0.75 ? 'warn' : 'plain' };
}

function statusWord(level) {
  if (level === 'over') return 'Limit reached';
  if (level === 'critical') return 'Almost at limit';
  if (level === 'warn') return 'Near limit';
  return null;
}

function scopeChip(kind) {
  if (kind === 'account-only') return h('span', { class: 'chip chip--account' }, 'Account total');
  if (kind === 'unavailable') return h('span', { class: 'chip chip--null' }, 'No project data');
  if (kind === 'project') return h('span', { class: 'chip chip--project' }, 'This project');
  return null;
}

/** The hero: shared compute allowance with a UTC day hand around it. */
export function computeDial(metric, { projectSelected, projectName, resetAt, now = Date.now() }) {
  const view = readMetric(metric, projectSelected);
  const day = dayProgress(resetAt, now);
  const unit = metric.unit || '';
  const status = statusWord(view.level);
  const paceInfo = paceLine(view, resetAt, now);

  const rows = [];
  if (view.kind === 'project') {
    rows.push(['This project', [
      h('span', { class: 'num' }, full(view.primary)),
      ' ', unit,
      view.primaryRatio !== null ? h('span', { class: 'quiet' }, ` (${percent(view.primaryRatio)})`) : null,
    ]]);
  }
  rows.push([view.kind === 'project' || view.kind === 'unavailable' ? 'Whole account' : 'Used', view.account === null
    ? h('span', { class: 'null' }, 'No data')
    : [
        h('span', { class: 'num' }, full(view.account)),
        view.limit !== null ? [' of ', h('span', { class: 'num' }, full(view.limit))] : null,
        ' ', unit,
        view.kind !== 'account' && view.accountRatio !== null ? h('span', { class: 'quiet' }, ` (${percent(view.accountRatio)})`) : null,
      ]]);
  rows.push(['Resets', [
    '00:00 UTC, in ',
    h('span', { class: 'num', 'data-countdown': true }, duration(resetAt - now)),
  ]]);
  rows.push(['Pace', h('span', { class: `tone-${paceInfo.tone}` }, paceInfo.text)]);

  const notes = [];
  if (view.kind === 'account-only') {
    notes.push(`Cloudflare does not split this metric by project, so the dial shows the account total for ${projectName}.`);
  } else if (view.kind === 'unavailable') {
    notes.push(view.account === null
      ? 'No usage data is available for this metric right now.'
      : `No per project data for this metric. The faint arc is the whole account.`);
  }
  if (view.level === 'over' && metric.id === 'workers') {
    notes.push('Past the limit, Worker requests fail with error 1027 until reset, unless a route is set to fail open.');
  }

  const legend = h('ul', { class: 'legend' },
    view.kind !== 'unavailable'
      ? h('li', null, h('span', { class: 'swatch swatch--used' }), view.kind === 'project' ? 'This project' : 'Used')
      : null,
    view.kind === 'project' || view.kind === 'unavailable'
      ? h('li', null, h('span', { class: 'swatch swatch--account' }), view.kind === 'project' ? 'Rest of account' : 'Whole account')
      : null,
    h('li', null, h('span', { class: 'swatch swatch--day' }), 'UTC day ', h('span', { class: 'num', 'data-day-pct': true }, percent(day)), ' elapsed'),
  );

  return h('section', { class: `compute level-${view.level} kind-${view.kind}`, 'aria-labelledby': 'compute-title' },
    h('div', { class: 'dial' }, dialSvg(view, day), centerText(view)),
    h('div', { class: 'compute__body' },
      h('div', { class: 'compute__head' },
        h('h2', { id: 'compute-title', class: 'compute__title' }, metric.label),
        scopeChip(view.kind),
        status ? h('span', { class: `status status--${view.level}` }, status) : null,
      ),
      h('p', { class: 'compute__sub' }, 'One daily allowance shared by every project on the account.'),
      h('dl', { class: 'facts' }, rows.map(([k, v]) => h('div', { class: 'facts__row' }, h('dt', null, k), h('dd', null, v)))),
      notes.length ? h('div', { class: 'compute__notes' }, notes.map((n) => h('p', null, n))) : null,
      legend,
    ),
  );
}

function ringSvg(view) {
  const cx = 22;
  const r = 18;
  const noData = view.primary === null && view.account === null;
  return s('svg', { class: 'ring', viewBox: '0 0 44 44', 'aria-hidden': 'true', focusable: 'false' },
    s('circle', { class: noData ? 'track track--null' : 'track', cx, cy: cx, r }),
    view.kind === 'project' || view.kind === 'unavailable'
      ? arc({ cx, r, ratio: view.accountRatio, className: 'arc arc--account' })
      : null,
    view.kind !== 'unavailable' ? arc({ cx, r, ratio: view.primaryRatio, className: 'arc arc--used' }) : null,
  );
}

/** Compact row for every other allowance. */
export function metricRow(metric, { projectSelected, resetAt, now = Date.now() }) {
  const view = readMetric(metric, projectSelected);
  const unit = metric.unit || '';
  const amount = unit === 'GB-s' ? decimal : compact;
  const referenceOnly = metric.id === 'do-requests';
  const level = referenceOnly ? 'none' : view.level;
  const notes = [];

  const chip = scopeChip(view.kind === 'project' ? null : view.kind);
  if (chip) notes.push(chip);
  const status = statusWord(level);
  const p = referenceOnly ? null : pace(view.account, view.limit, resetAt, now);
  if (level === 'over') notes.push(h('span', { class: 'status status--over' }, status));
  else if (p && p.runoutAt) {
    notes.push(h('span', { class: `status status--${level === 'ok' ? 'warn' : level}` }, `Runs out about ${utcClock(p.runoutAt)}`));
  } else if (status) notes.push(h('span', { class: `status status--${level}` }, status));
  if (metric.id === 'workflows') notes.push(h('span', { class: 'quiet' }, 'Counts toward Workers + Workflows'));

  let value;
  let detail;
  const limitText = view.limit !== null ? amount(view.limit) : null;
  const accountText = view.accountRatio !== null ? percent(view.accountRatio) : amount(view.account);
  if (view.kind === 'unavailable' || view.primary === null) {
    value = h('span', { class: 'metric__pct null' }, 'No data');
    detail = view.account !== null
      ? `Account ${accountText}`
      : limitText ? `Limit ${limitText} ${unit}` : null;
  } else {
    value = h('span', { class: 'metric__pct num' }, view.primaryRatio !== null ? percent(view.primaryRatio) : amount(view.primary));
    detail = limitText
      ? `${amount(view.primary)} of ${limitText} ${unit}`
      : `${amount(view.primary)} ${unit}`;
    if (view.kind === 'project' && view.account !== null) {
      notes.unshift(h('span', { class: 'quiet' }, `Account ${accountText}`));
    }
  }

  return h('li', { class: `metric level-${level} kind-${view.kind}` },
    ringSvg(view),
    h('div', { class: 'metric__main' },
      h('div', { class: 'metric__top' },
        h('span', { class: 'metric__label' }, metric.label),
        value,
      ),
      h('div', { class: 'metric__bottom' },
        detail ? h('span', { class: 'metric__detail num' }, detail.trim()) : null,
        notes,
      ),
    ),
  );
}
