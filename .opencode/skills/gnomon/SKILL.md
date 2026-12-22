---
name: gnomon
description: Use whenever Cloudflare comes up, including Workers, Durable Objects, D1, KV, Queues, Workflows, Workers AI, Wrangler, deploys, limits, quotas, usage, analytics, or costs. Gnomon (gnomon.squeakyfiddlepro.me) tracks the account's Free-plan usage and daily Durable Object history. Load it before answering usage questions or changing anything that adds Cloudflare traffic.
---

# Gnomon

Use [live Gnomon](https://gnomon.squeakyfiddlepro.me/) as the source for account usage. For routine checks, use the dashboard or its hosted API directly. Open this repository's source only to change Gnomon or diagnose a problem the hosted service cannot explain.

## Read usage

Daily limits reset at 00:00 UTC. Usage is observed analytics and can lag enforcement. For work that adds traffic, check the relevant account-wide metric and its limit. D1 has 5 million rows read and 100,000 rows written per day.

- **Dashboard:** use Browse with the existing signed-in browser. Select **All projects** for shared headroom, or choose a project to see its usage. Durable Object history is under **Account, past days** or the relay's **Past days**. **Show all** expands to 90 days.
- **Hosted API:** `GET /api/usage` returns `generatedAt`, `resetAt`, and `metrics[]` with `id`, `used`, `accountUsed`, `limit`, and `scope`. Use `accountUsed` to check shared headroom, even when viewing a project. For project data, use `/api/usage?project=<id>` with an ID from `projects[]`. Sign in once per session. Login is limited to 5 attempts per minute. Keep the dashboard password and session cookie out of output.

  Example: check D1 on the hosted API from the repository root. `.dev.vars` supplies only the login credential.

  ```sh
  bun --env-file=.dev.vars -e '
  const base = "https://gnomon.squeakyfiddlepro.me";
  const password = Bun.env.DASHBOARD_PASSWORD;
  if (!password) throw Error("Gnomon dashboard password is unavailable");
  const login = await fetch(base + "/login", {
    method: "POST", redirect: "manual", headers: { Origin: base },
    body: new URLSearchParams({ password }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  if (login.status !== 303 || !cookie) throw Error(`Gnomon login failed: ${login.status}`);
  const response = await fetch(base + "/api/usage", { headers: { Cookie: cookie } });
  if (!response.ok) throw Error(`Gnomon usage failed: ${response.status}`);
  const { generatedAt, resetAt, metrics } = await response.json();
  console.log(JSON.stringify({ generatedAt, resetAt, d1: metrics.filter(({ id }) => id.startsWith("d1-")) }, null, 2));'
  ```

  For Durable Object history, use `durableHistory.account` and `durableHistory.relays[].days`. Rows contain `{ day, requests, outbound, activeSeconds, duration }`, newest first.
- **Turso:** use this only for retained history outside the hosted API's 90-day window. Query `durable_daily` with `scope` set to `account` or a relay's `["<worker>","<RelayClass>"]`.

  ```sh
  turso db shell gnomon-usage "SELECT day, requests, outbound_requests, active_seconds, duration_gb_seconds FROM durable_daily WHERE scope = 'account' ORDER BY day DESC LIMIT 14;"
  ```

Null means no data. Zero means the query succeeded and saw no activity. Cloudflare doesn't split outbound requests by hostname, so a relay's outbound count matches its `upstream` label only if it calls that one upstream.

## Maintain

- **Secrets:** keep the ignored `.dev.vars` private. Use it only for the local credential or the authorized `cf` deploy.
- **History:** the cron runs at 02:15 UTC and upserts the last 7 complete days. To fill gaps, run `bun run history:backfill`. Add `--all` for every complete day Cloudflare still retains, which is about 90 days.
- **Changes:** run `bun run check` and `bun test` first. Commit, push or deploy only when the user explicitly authorizes that action. Authorization for one does not imply the others.
- **Git:** use Conventional Commits and push to `main` when authorized.
- **Deployment:** for an authorized deployment, run `bun run deploy --secrets-file .dev.vars`, then verify the live site.
- **Relays:** add tracked classes to `durableRelays` in `src/config.ts` as `{ worker, className, upstream }`. Namespaces are discovered automatically.
