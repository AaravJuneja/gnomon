import { h, s } from './dom.js';
import { full, isNum, percent } from './format.js';

const byRequests = (a, b) => (b.requests ?? -1) - (a.requests ?? -1) || a.name.localeCompare(b.name);

function count(n, { tone } = {}) {
  if (!isNum(n)) return h('span', { class: 'null' }, 'No data');
  return h('span', { class: `num${tone ? ` ${tone}` : ''}` }, full(n));
}

function failures(errors) {
  if (!isNum(errors)) return h('span', { class: 'null' }, 'No data');
  return h('span', { class: errors > 0 ? 'num fail' : 'num quiet' }, full(errors));
}

function shareBar(ratio) {
  const w = isNum(ratio) ? Math.max(ratio > 0 ? 1.5 : 0, Math.min(1, ratio) * 48) : 0;
  return s('svg', { class: 'share-bar', viewBox: '0 0 48 4', 'aria-hidden': 'true', focusable: 'false' },
    s('rect', { class: 'share-bar__track', x: 0, y: 0, width: 48, height: 4, rx: 2 }),
    w > 0 ? s('rect', { class: 'share-bar__fill', x: 0, y: 0, width: w, height: 4, rx: 2 }) : null,
  );
}

/** Project attribution rows. Names are buttons that switch the whole view. */
export function projectsTable(data, { onSelect }) {
  const rows = [...data.projects].sort(byRequests);
  const knownSum = rows.reduce((a, p) => a + (p.requests ?? 0), 0);
  const denom = data.accountRequests ?? (knownSum > 0 ? knownSum : null);
  const unattributed = isNum(data.accountRequests) && data.accountRequests > knownSum
    ? data.accountRequests - knownSum
    : null;

  const body = rows.map((p) => {
    const selected = p.id === data.project;
    const ratio = isNum(p.requests) && denom ? p.requests / denom : null;
    const rate = isNum(p.errors) && isNum(p.requests) && p.requests > 0 ? p.errors / p.requests : null;
    return h('tr', { class: selected ? 'is-selected' : null, 'aria-current': selected ? 'true' : null },
      h('th', { scope: 'row' },
        h('button', {
          type: 'button',
          class: 'row-link',
          'data-key': `project:${p.id}`,
          'aria-pressed': selected ? 'true' : 'false',
          title: selected ? 'Showing this project' : `Show usage for ${p.name}`,
          onclick: () => onSelect(selected ? null : p.id),
        }, p.name),
      ),
      h('td', { class: 'n' }, count(p.requests)),
      h('td', { class: 'n' },
        failures(p.errors),
        rate !== null && rate > 0 ? h('span', { class: 'rate num' }, percent(rate)) : null,
      ),
      h('td', { class: 'n share' },
        shareBar(ratio),
        ratio === null ? h('span', { class: 'null' }, 'No data') : h('span', { class: 'num' }, percent(ratio)),
      ),
    );
  });

  if (unattributed) {
    body.push(h('tr', { class: 'is-aside' },
      h('th', { scope: 'row' }, h('span', { class: 'quiet' }, 'Not in a project')),
      h('td', { class: 'n' }, count(unattributed, { tone: 'quiet' })),
      h('td', { class: 'n' }, h('span', { class: 'quiet' }, 'n/a')),
      h('td', { class: 'n share' },
        shareBar(unattributed / denom),
        h('span', { class: 'num quiet' }, percent(unattributed / denom)),
      ),
    ));
  }

  return h('table', { class: 'table' },
    h('caption', { class: 'sr-only' }, 'Worker requests, failures and share of account requests by project'),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, 'Project'),
      h('th', { scope: 'col', class: 'n' }, 'Requests'),
      h('th', { scope: 'col', class: 'n' }, 'Failures'),
      h('th', { scope: 'col', class: 'n' }, 'Share'),
    )),
    h('tbody', null, body),
    isNum(data.accountRequests)
      ? h('tfoot', null, h('tr', null,
          h('th', { scope: 'row' }, 'Account'),
          h('td', { class: 'n' }, count(data.accountRequests)),
          h('td', { class: 'n' }),
          h('td', { class: 'n' }),
        ))
      : null,
  );
}

export function workersTable(workers) {
  const rows = [...workers].sort(byRequests);
  return h('table', { class: 'table' },
    h('caption', { class: 'sr-only' }, 'Worker requests and failures'),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, 'Worker'),
      h('th', { scope: 'col', class: 'n' }, 'Requests'),
      h('th', { scope: 'col', class: 'n' }, 'Failures'),
      h('th', { scope: 'col', class: 'n' }, 'Failure rate'),
    )),
    h('tbody', null, rows.map((w) => {
      const rate = isNum(w.errors) && isNum(w.requests) && w.requests > 0 ? w.errors / w.requests : null;
      return h('tr', null,
        h('th', { scope: 'row' }, h('span', { class: 'mono-name' }, w.name)),
        h('td', { class: 'n' }, count(w.requests)),
        h('td', { class: 'n' }, failures(w.errors)),
        h('td', { class: 'n' }, rate === null
          ? h('span', { class: 'quiet' }, isNum(w.requests) && w.requests === 0 ? 'n/a' : 'No data')
          : h('span', { class: rate > 0 ? 'num fail' : 'num quiet' }, percent(rate))),
      );
    })),
  );
}
