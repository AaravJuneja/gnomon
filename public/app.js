import { h, icon } from './js/dom.js';
import { MINUTE, ago, decimal, duration, full, utcClock, utcStamp } from './js/format.js';
import { COMPUTE_ID, normalize } from './js/model.js';
import { computeDial, metricRow, updateDayHand } from './js/gauges.js';
import { historyChart } from './js/history.js';
import { projectsTable, workersTable } from './js/tables.js';

const AUTO_REFRESH_MS = 5 * MINUTE;
const TICK_MS = 30_000;

const $ = (id) => document.getElementById(id);
const els = {
  app: $('app'),
  main: $('main'),
  status: $('status'),
  badge: $('mode-badge'),
  select: $('project-select'),
  refresh: $('refresh'),
};

const state = {
  project: readProjectFromUrl(),
  data: null,
  error: null,
  loading: false,
  controller: null,
  lastLoadedAt: 0,
  introPlayed: false,
};

function readProjectFromUrl() {
  const value = new URLSearchParams(location.search).get('project');
  return value ? value : null;
}

function writeProjectToUrl(project, { replace = false } = {}) {
  const url = new URL(location.href);
  if (project) url.searchParams.set('project', project);
  else url.searchParams.delete('project');
  if (url.href === location.href) return;
  history[replace ? 'replaceState' : 'pushState']({ project }, '', url);
}

function announce(message) {
  els.status.textContent = '';
  // A fresh text node makes repeated messages announce again.
  requestAnimationFrame(() => {
    els.status.textContent = message;
  });
}

class ApiError extends Error {}

async function fetchUsage(project, signal) {
  const url = project ? `/api/usage?project=${encodeURIComponent(project)}` : '/api/usage';
  let res;
  try {
    res = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store', signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Could not reach the usage API. Check your connection, then try again.');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const detail = body && typeof body.error === 'string' && body.error.trim() ? body.error.trim() : null;
    throw new ApiError(detail ?? `The usage API answered with status ${res.status}.`);
  }
  return normalize(body);
}

async function load({ reason = 'load' } = {}) {
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  state.loading = true;
  renderChrome();
  if (!state.data) render();

  try {
    const data = await fetchUsage(state.project, controller.signal);
    if (state.controller !== controller) return;
    if (state.project && data.project !== state.project) {
      // The API fell back to the account view; follow it so the URL stays honest.
      state.project = data.project;
      writeProjectToUrl(state.project, { replace: true });
    }
    state.data = data;
    state.error = null;
    state.lastLoadedAt = Date.now();
    announce(reason === 'refresh' ? 'Usage refreshed.' : 'Usage loaded.');
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (state.controller !== controller) return;
    state.error = err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong while loading usage.';
    announce(`Usage did not load. ${state.error}`);
  } finally {
    if (state.controller === controller) {
      state.loading = false;
      state.controller = null;
      render();
    }
  }
}

function selectProject(project) {
  if (project === state.project) return;
  state.project = project;
  writeProjectToUrl(project);
  load();
}

/* Header controls live outside #app so they keep focus across renders. */
function renderChrome() {
  const { data, loading } = state;

  els.refresh.disabled = false;
  els.refresh.classList.toggle('is-spinning', loading);
  els.refresh.setAttribute('aria-label', loading ? 'Refreshing usage' : 'Refresh usage');
  els.main.setAttribute('aria-busy', loading ? 'true' : 'false');
  els.app.classList.toggle('is-switching', Boolean(loading && data && data.project !== state.project));

  if (data) {
    els.badge.hidden = false;
    els.badge.className = `badge badge--${data.mode}`;
    els.badge.replaceChildren(
      data.mode === 'live' ? h('span', { class: 'badge__dot', 'aria-hidden': 'true' }) : icon('flask'),
      data.mode === 'live' ? 'Live' : 'Sample data',
    );
    els.badge.title = data.mode === 'live' ? 'Reading your Cloudflare account' : 'Generated numbers, not your account';
  }

  const select = els.select;
  const options = [h('option', { value: '' }, 'All projects')];
  if (data) {
    const projects = [...data.projects].sort((a, b) => a.name.localeCompare(b.name));
    for (const p of projects) options.push(h('option', { value: p.id }, p.name));
    if (state.project && !projects.some((p) => p.id === state.project)) {
      options.push(h('option', { value: state.project }, state.project));
    }
    select.disabled = loading && !data;
  } else {
    if (state.project) options.push(h('option', { value: state.project }, state.project));
    select.disabled = true;
  }
  select.replaceChildren(...options);
  select.value = state.project ?? '';
  tick();
}

function noticeSample() {
  return h('div', { class: 'notice notice--sample', role: 'note' },
    icon('flask'),
    h('p', null,
      h('strong', null, 'Sample data. '),
      'These numbers are generated for preview and do not come from a Cloudflare account. ',
      'Set the API credentials on the server to see live usage.',
    ),
  );
}

function noticeWarnings(warnings) {
  return h('div', { class: 'notice notice--warn', role: 'note' },
    icon('alert'),
    warnings.length === 1
      ? h('p', null, warnings[0])
      : h('ul', null, warnings.map((w) => h('li', null, w))),
  );
}

function noticeError(message, { stale }) {
  return h('div', { class: 'notice notice--error', role: 'alert' },
    icon('error'),
    h('div', { class: 'notice__body' },
      h('p', null,
        h('strong', null, stale ? 'Refresh failed. ' : 'Usage did not load. '),
        message,
        stale ? ` Showing data from ${utcClock(stale)}.` : '',
      ),
      h('div', { class: 'notice__actions' },
        h('button', { type: 'button', class: 'btn', 'data-key': 'retry', onclick: () => load({ reason: 'refresh' }) }, 'Try again'),
        state.project
          ? h('button', { type: 'button', class: 'btn btn--quiet', 'data-key': 'retry-all', onclick: () => selectProject(null) }, 'Show all projects')
          : null,
      ),
    ),
  );
}

function section(id, title, sub, ...content) {
  return h('section', { class: 'block', 'aria-labelledby': id },
    h('div', { class: 'block__head' },
      h('h2', { id, class: 'block__title' }, title),
      sub ? h('p', { class: 'block__sub' }, sub) : null,
    ),
    ...content,
  );
}

function empty(text, ...extra) {
  return h('div', { class: 'empty' }, h('p', null, text), ...extra);
}

function skeleton() {
  return h('div', { class: 'skeleton', 'aria-hidden': 'true' },
    h('div', { class: 'skeleton__dial' }),
    h('div', { class: 'skeleton__rows' }, Array.from({ length: 6 }, () => h('div', { class: 'skeleton__row' }))),
  );
}

function renderSummary(data) {
  const project = data.project ? data.projects.find((p) => p.id === data.project) : null;
  const projectName = project?.name ?? data.project;
  return h('div', { class: 'summary' },
    h('div', { class: 'summary__lead' },
      h('h1', { class: 'summary__title' }, data.accountName || 'Cloudflare account'),
      h('p', { class: 'summary__scope' },
        data.project
          ? [
              h('span', null, 'Showing project ', h('strong', null, projectName)),
              h('button', { type: 'button', class: 'link-btn', 'data-key': 'show-all', onclick: () => selectProject(null) }, 'Show all projects'),
            ]
          : h('span', null, `All projects on the account, Workers Free plan allowances`),
      ),
    ),
    h('p', { class: 'summary__time' },
      h('span', null, 'Resets in ', h('strong', { class: 'num', 'data-countdown': true }, duration(data.resetAt - Date.now()))),
      h('span', { class: 'quiet', title: utcStamp(data.generatedAt) },
        'Updated ', h('time', { datetime: new Date(data.generatedAt).toISOString(), 'data-updated': true }, ago(Date.now() - data.generatedAt)),
      ),
    ),
  );
}

function renderData(data) {
  const now = Date.now();
  const projectSelected = data.project !== null;
  const project = projectSelected ? data.projects.find((p) => p.id === data.project) : null;
  const projectName = project?.name ?? data.project ?? '';
  const ctx = { projectSelected, projectName, resetAt: data.resetAt, now };

  const compute = data.metrics.find((m) => m.id === COMPUTE_ID) ?? data.metrics[0] ?? null;
  const durable = data.metrics.filter((m) => m.id.startsWith('do-'));
  const others = data.metrics.filter((m) => m !== compute && !m.id.startsWith('do-'));
  const computeLimit = compute && compute.id === COMPUTE_ID ? compute.limit : null;

  const nodes = [renderSummary(data)];
  if (data.mode !== 'live') nodes.push(noticeSample());
  if (state.error) nodes.push(noticeError(state.error, { stale: data.generatedAt }));
  if (data.warnings.length) nodes.push(noticeWarnings(data.warnings));

  if (!compute) {
    nodes.push(section('allowances-title', 'Daily allowances', null,
      empty('The usage API returned no allowance metrics. Check the server logs for the Cloudflare API response.')));
  } else {
    nodes.push(h('div', { class: `overview${state.introPlayed ? '' : ' is-intro'}` },
      computeDial(compute, ctx),
      h('section', { class: 'allowances', 'aria-labelledby': 'allowances-title' },
        h('div', { class: 'allowances__head' },
          h('h2', { id: 'allowances-title', class: 'block__title' }, 'Other daily allowances'),
          h('p', { class: 'block__sub' }, projectSelected
            ? 'Project usage where attributed. All limits are shared.'
            : 'Shared by every project. All reset at 00:00 UTC.'),
        ),
        others.length
          ? h('ul', { class: 'metrics' }, others.map((m) => metricRow(m, ctx)))
          : empty('No other allowances were reported.'),
      ),
    ));
    state.introPlayed = true;
  }

  if (durable.length) {
    nodes.push(section('durable-title', 'Durable Objects', 'Daily Free limits shared by the account.',
      h('ul', { class: 'metrics durable-quotas' }, durable.map((metric) => metricRow(metric, ctx))),
      h('p', { class: 'block__sub durable-note' },
        'Duration is weighted by memory in GB-s. The observed request count includes WebSocket messages before Cloudflare’s metering adjustment.'),
      data.durableRelays.map(renderRelay),
    ));
  }

  const historyTitle = projectSelected ? `Daily Worker requests for ${projectName}` : 'Daily Worker requests';
  nodes.push(section('history-title', historyTitle, 'Workflow starts are not included. Days are UTC.',
    data.history === null
      ? empty('Daily history is not available for this view.')
      : data.history.length === 0
        ? empty('No daily history yet. Bars appear after the first full UTC day.')
        : historyChart(data.history, { limit: computeLimit, now, key: 'history' }),
  ));

  const projectsBlock = section('projects-title', 'Projects', 'Worker requests since 00:00 UTC. Select a project to filter the page.',
    data.projects.length
      ? projectsTable(data, { onSelect: selectProject })
      : empty('No projects found on this account. Deploy a Worker and it will appear here.'),
  );

  const workersBlock = section('workers-title', 'Workers', projectSelected ? `Recent invocations in ${projectName}.` : 'Invocations since 00:00 UTC.',
    data.workers === null
      ? empty('A per Worker breakdown is not available for this view.')
      : data.workers.length === 0
        ? empty('No Worker requests recorded yet today.')
        : workersTable(data.workers),
  );

  nodes.push(h('div', { class: 'split' }, projectsBlock, workersBlock));
  return nodes;
}

function renderRelay(relay) {
  const stateMessage = relay.state === 'not-deployed'
    ? 'Waiting for the Durable Object namespace to be deployed.'
    : relay.state !== 'deployed' ? 'Cloudflare namespace inventory is unavailable.' : null;
  const seconds = relay.activeSeconds;
  const remainder = seconds === null ? 0 : Math.floor(seconds) % 60;
  const active = seconds === null ? null : seconds < 60 ? `${decimal(seconds)} s` :
    `${duration(seconds * 1000)}${remainder ? ` ${remainder}s` : ''}`;
  const stats = [
    ['Inbound requests', full(relay.requests)],
    [`Outbound to ${relay.upstream}`, full(relay.outbound)],
    ['Active time', active],
    ['Metered duration', relay.duration === null ? null : `${decimal(relay.duration)} GB-s`],
  ];

  return h('article', { class: 'relay' },
    h('div', { class: 'relay__head' },
      h('h3', { class: 'block__title' }, relay.className),
      h('span', { class: 'block__sub' }, relay.worker),
    ),
    stateMessage ? h('p', { class: 'block__sub' }, stateMessage) : h('dl', { class: 'relay__stats' },
      stats.map(([label, value]) => h('div', null,
        h('dt', { class: 'block__sub' }, label),
        h('dd', { class: value === null ? 'null' : 'num' }, value ?? 'No data'),
      )),
    ),
  );
}

function render() {
  const active = document.activeElement;
  const focusKey = active && els.app.contains(active) ? active.dataset.key : null;

  renderChrome();
  let nodes;
  if (state.data) {
    nodes = renderData(state.data);
  } else if (state.error) {
    nodes = [h('div', { class: 'summary' }, h('div', { class: 'summary__lead' },
      h('h1', { class: 'summary__title' }, 'Cloudflare usage'))), noticeError(state.error, { stale: null })];
  } else {
    nodes = [h('p', { class: 'loading-line' }, 'Loading usage from the API'), skeleton()];
  }
  els.app.replaceChildren(...nodes);

  if (focusKey) {
    const next = els.app.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    if (next) next.focus({ preventScroll: true });
  }
}

/* Time-only updates that must not steal focus or redraw tables. */
function tick() {
  const data = state.data;
  if (!data) return;
  const now = Date.now();
  for (const el of document.querySelectorAll('[data-countdown]')) el.textContent = duration(data.resetAt - now);
  for (const el of document.querySelectorAll('[data-updated]')) el.textContent = ago(now - data.generatedAt);
  updateDayHand(els.app, data.resetAt, now);
  if (now >= data.resetAt && !state.loading && !state.error) load({ reason: 'refresh' });
}

els.select.addEventListener('change', () => selectProject(els.select.value || null));
els.refresh.addEventListener('click', () => load({ reason: 'refresh' }));

window.addEventListener('popstate', () => {
  const project = readProjectFromUrl();
  if (project === state.project) return;
  state.project = project;
  load();
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    load({ reason: 'refresh' });
  } else if (e.key === 'p' || e.key === 'P') {
    e.preventDefault();
    els.select.focus();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - state.lastLoadedAt > AUTO_REFRESH_MS && !state.loading) {
    load({ reason: 'refresh' });
  }
});

setInterval(tick, TICK_MS);
setInterval(() => {
  if (document.visibilityState === 'visible' && !state.loading) load({ reason: 'refresh' });
}, AUTO_REFRESH_MS);

render();
load();
