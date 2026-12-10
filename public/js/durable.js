import { h, icon } from './dom.js';
import { activeTime, full, gbSeconds, longDay } from './format.js';

const COLLAPSED_ROWS = 7;
const expanded = new Set();

function cell(value) {
  return value === null ? h('span', { class: 'null' }, 'No data') : h('span', { class: 'num' }, value);
}

/** Completed UTC days, newest first. Long lists start at one week and expand in place. */
function daysTable(days, { key, label, outboundLabel }) {
  const open = expanded.has(key);
  const bodyId = `days-${key}`;
  const extra = days.length - COLLAPSED_ROWS;

  const rows = days.map((d, i) => h('tr', { hidden: !open && i >= COLLAPSED_ROWS },
    h('th', { scope: 'row' }, h('time', { datetime: d.day }, longDay(d.day))),
    h('td', { class: 'n' }, cell(full(d.requests))),
    h('td', { class: 'n' }, cell(full(d.outbound))),
    h('td', { class: 'n' }, cell(activeTime(d.activeSeconds))),
    h('td', { class: 'n' }, cell(gbSeconds(d.duration))),
  ));
  const body = h('tbody', { id: bodyId }, rows);

  const toggle = extra > 0
    ? h('button', {
        type: 'button',
        class: `btn btn--quiet days__toggle${open ? ' is-open' : ''}`,
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': bodyId,
        'data-key': `days:${key}`,
        onclick: (e) => {
          const next = !expanded.has(key);
          if (next) expanded.add(key);
          else expanded.delete(key);
          rows.forEach((row, i) => { row.hidden = !next && i >= COLLAPSED_ROWS; });
          const btn = e.currentTarget;
          btn.setAttribute('aria-expanded', next ? 'true' : 'false');
          btn.classList.toggle('is-open', next);
          btn.lastChild.textContent = next ? `Show last ${COLLAPSED_ROWS} days` : `Show all ${days.length} days`;
        },
      }, icon('chevronDown', 'days__chevron'), h('span', null, open ? `Show last ${COLLAPSED_ROWS} days` : `Show all ${days.length} days`))
    : null;

  return h('div', { class: 'days' },
    h('div', { class: 'days__scroll', tabindex: 0, role: 'region', 'aria-label': label },
      h('table', { class: 'table days__table' },
        h('caption', { class: 'sr-only' }, label),
        h('thead', null, h('tr', null,
          h('th', { scope: 'col' }, 'UTC day'),
          h('th', { scope: 'col', class: 'n' }, 'Inbound requests'),
          h('th', { scope: 'col', class: 'n' }, outboundLabel),
          h('th', { scope: 'col', class: 'n' }, 'Active time'),
          h('th', { scope: 'col', class: 'n' }, 'Metered GB-s'),
        )),
        body,
      ),
    ),
    toggle,
  );
}

function pastDays(days, { key, title, label, outboundLabel, note, illustrative, level }) {
  const heading = h(level, { class: 'days__title' }, title);
  const count = days.length;
  return h('div', { class: 'days-block' },
    h('div', { class: 'days__head' },
      heading,
      illustrative ? h('span', { class: 'chip chip--sample' }, 'Illustrative') : null,
      h('p', { class: 'block__sub' },
        count
          ? `${count} completed ${count === 1 ? 'day' : 'days'}, newest first. ${note}`
          : note),
    ),
    count
      ? daysTable(days, { key, label, outboundLabel })
      : h('p', { class: 'days__empty' }, 'No completed days stored yet.'),
  );
}

export function historyUnavailable() {
  return h('div', { class: 'empty days__off' },
    h('p', null, 'Daily history is unavailable. See the README for Turso setup, or check the server logs if Turso is already connected.'),
  );
}

export function accountHistory(days, { illustrative }) {
  return pastDays(days, {
    key: 'account',
    level: 'h3',
    title: 'Account, past days',
    label: 'Durable Object usage for the account by completed UTC day',
    outboundLabel: 'Outbound subrequests',
    note: 'Outbound counts every Durable Object subrequest on the account.',
    illustrative,
  });
}

const relayKey = (r) => encodeURIComponent(JSON.stringify([r.worker, r.className]));

/** Relay cards: today's counters plus stored days. */
export function relayCards(relays, history, { illustrative }) {
  const stored = new Map((history?.relays ?? []).map((r) => [relayKey(r), r]));
  return relays.map((relay) => relayCard(relay, stored.get(relayKey(relay))?.days ?? [], {
    showHistory: history !== null,
    illustrative,
  }));
}

function relayCard(relay, days, { showHistory, illustrative }) {
  const outboundLabel = `Outbound to ${relay.upstream}`;
  const stateMessage = relay.state === 'not-deployed'
    ? 'Waiting for the Durable Object namespace to be deployed.'
    : relay.state !== 'deployed' ? 'Cloudflare namespace inventory is unavailable.' : null;
  const stats = [
    ['Inbound requests', full(relay.requests)],
    [outboundLabel, full(relay.outbound)],
    ['Active time', activeTime(relay.activeSeconds)],
    ['Metered duration', relay.duration === null ? null : `${gbSeconds(relay.duration)} GB-s`],
  ];

  return h('article', { class: 'relay' },
    h('div', { class: 'relay__head' },
      h('h3', { class: 'block__title' }, relay.className),
      h('span', { class: 'block__sub' }, relay.worker),
    ),
    stateMessage ? h('p', { class: 'block__sub' }, stateMessage) : h('div', { class: 'relay__today' },
      h('h4', { class: 'days__title' }, 'Today since 00:00 UTC'),
      h('dl', { class: 'relay__stats' },
        stats.map(([label, value]) => h('div', null,
          h('dt', { class: 'block__sub' }, label),
          h('dd', { class: value === null ? 'null' : 'num' }, value ?? 'No data'),
        )),
      ),
    ),
    showHistory ? pastDays(days, {
      key: `relay-${relayKey(relay)}`,
      level: 'h4',
      title: 'Past days',
      label: `${relay.className} usage by completed UTC day`,
      outboundLabel,
      note: 'Outbound counts every subrequest from this namespace.',
      illustrative,
    }) : null,
  );
}
