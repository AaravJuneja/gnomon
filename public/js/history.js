import { h, s } from './dom.js';
import { compact, full, longDay, percent, shortDay, todayUtc } from './format.js';

const SLOT = 10;
const BAR = 6;
const HEIGHT = 100;

/**
 * Daily Worker request bars. Keyboard: focus the chart, then arrows, Home, End.
 * `limit` draws the shared allowance line when bars come close enough to read it.
 */
export function historyChart(history, { limit, now = Date.now(), key }) {
  const days = history;
  const n = days.length;
  const values = days.map((d) => d.requests);
  const known = values.filter((v) => v !== null);
  const peak = known.length ? Math.max(...known) : 0;
  const showLimit = limit !== null && peak >= limit * 0.25;
  const top = Math.max(peak, showLimit ? limit : 0, 1) * 1.08;
  const today = todayUtc(now);
  const width = n * SLOT;

  const bars = days.map((d, i) => {
    const x = i * SLOT + (SLOT - BAR) / 2;
    if (d.requests === null) {
      return s('rect', { class: 'bar bar--null', x, y: HEIGHT - 3, width: BAR, height: 3, 'data-i': i });
    }
    const hgt = d.requests === 0 ? 0 : Math.max(1.5, (d.requests / top) * HEIGHT);
    const over = limit !== null && d.requests >= limit;
    const cls = ['bar', over ? 'bar--over' : '', d.date === today ? 'bar--today' : ''].join(' ').trim();
    return s('rect', { class: cls, x, y: HEIGHT - hgt, width: BAR, height: hgt, 'data-i': i });
  });

  const hits = days.map((_, i) =>
    s('rect', { class: 'hit', x: i * SLOT, y: 0, width: SLOT, height: HEIGHT, 'data-i': i }),
  );

  const svg = s('svg', {
    class: 'history__svg',
    viewBox: `0 0 ${width} ${HEIGHT}`,
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
    focusable: 'false',
  },
    s('line', { class: 'baseline', x1: 0, x2: width, y1: HEIGHT - 0.5, y2: HEIGHT - 0.5, 'vector-effect': 'non-scaling-stroke' }),
    showLimit
      ? s('line', {
          class: 'limit-line',
          x1: 0,
          x2: width,
          y1: HEIGHT - (limit / top) * HEIGHT,
          y2: HEIGHT - (limit / top) * HEIGHT,
          'vector-effect': 'non-scaling-stroke',
        })
      : null,
    s('g', null, bars),
    s('g', null, hits),
  );

  const readout = h('p', { class: 'history__readout', 'aria-live': 'polite' });
  const describe = (i) => {
    const d = days[i];
    const label = d.date === today ? `${longDay(d.date)}, today so far` : longDay(d.date);
    readout.replaceChildren(
      h('span', { class: 'history__day' }, label),
      d.requests === null
        ? h('span', { class: 'null' }, 'No data')
        : h('span', { class: 'num' }, `${full(d.requests)} ${d.requests === 1 ? 'request' : 'requests'}`),
      d.requests !== null && limit !== null
        ? h('span', { class: 'quiet num' }, `${percent(d.requests / limit)} of allowance`)
        : null,
    );
  };

  let active = n - 1;
  const setActive = (i) => {
    active = Math.max(0, Math.min(n - 1, i));
    for (const b of bars) b.classList.toggle('is-active', Number(b.dataset.i) === active);
    describe(active);
  };

  const plot = h('div', {
    class: 'history__plot',
    tabindex: 0,
    role: 'group',
    'aria-roledescription': 'bar chart',
    'aria-label': `Daily Worker requests, ${n} ${n === 1 ? 'day' : 'days'}. Use the arrow keys to read each day.`,
    'data-key': key,
  },
    showLimit ? h('span', { class: 'history__limit-label num' }, `Allowance ${compact(limit)}`) : null,
    svg,
  );

  const indexAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return active;
    return Math.floor(((clientX - rect.left) / rect.width) * n);
  };
  // Announce only keyboard moves; pointer sweeps would flood screen readers.
  const fromPointer = (i) => {
    readout.setAttribute('aria-live', 'off');
    setActive(i);
  };
  plot.addEventListener('pointermove', (e) => fromPointer(indexAt(e.clientX)));
  plot.addEventListener('pointerdown', (e) => fromPointer(indexAt(e.clientX)));
  plot.addEventListener('pointerleave', () => fromPointer(n - 1));
  plot.addEventListener('keydown', (e) => {
    const map = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: n - 1 };
    if (!(e.key in map)) return;
    e.preventDefault();
    readout.setAttribute('aria-live', 'polite');
    setActive(map[e.key]);
  });

  setActive(n - 1);

  const totals = known.reduce((a, b) => a + b, 0);
  const avg = known.length ? totals / known.length : null;

  return h('div', { class: 'history' },
    h('div', { class: 'history__meta' },
      readout,
      h('p', { class: 'history__stats' },
        h('span', null, 'Peak ', h('span', { class: 'num' }, known.length ? compact(peak) : 'none')),
        h('span', null, 'Daily average ', h('span', { class: 'num' }, avg !== null ? compact(Math.round(avg)) : 'none')),
      ),
    ),
    plot,
    h('div', { class: 'history__axis', 'aria-hidden': 'true' },
      h('span', null, n ? shortDay(days[0].date) : ''),
      n > 2 ? h('span', null, shortDay(days[Math.floor((n - 1) / 2)].date)) : null,
      h('span', null, n ? (days[n - 1].date === today ? 'Today' : shortDay(days[n - 1].date)) : ''),
    ),
    !showLimit && limit !== null && known.length
      ? h('p', { class: 'history__note' }, `Busiest day used ${percent(peak / limit)} of the ${compact(limit)} daily allowance, so the limit line is off the scale.`)
      : null,
  );
}
