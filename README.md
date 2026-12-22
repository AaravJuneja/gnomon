<p align="center">
  <img src="docs/dashboard.webp" width="100%" alt="Gnomon's demo dashboard showing its daily allowance dial, reset time, and other quota meters" />
</p>

A small dashboard for Cloudflare Free limits. See today's usage and UTC reset, seven days of Worker requests, and which projects are using the shared allowance.

Runs on one Worker with static assets. The core tracker needs no database, billing APIs, or paid services. Connect Turso for [daily Durable Object history](#keep-daily-durable-object-history).

## Try it

Use the project-local `cf` 1.3.0 and Wrangler 4.176.2 tools installed from `bun.lock`.

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:8787](http://localhost:8787). Demo mode uses sample data and needs no Cloudflare credentials. Its Durable Object history is illustrative and labeled that way.

## Connect an account

1. Create a [custom API token](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/) scoped to your account. Grant **Account Analytics: Read**. Add **Workers Metadata Read-Only** for Worker and Durable Object inventory, including idle resources.
2. Copy `.dev.vars.example` to `.dev.vars`. Fill in your account ID, token, and dashboard password. Generate a separate `DASHBOARD_SESSION_KEY` with `openssl rand -hex 32`.
3. Run `bun run dev:live`. Sign in with the dashboard password.

To host it on Cloudflare, use the same secrets file with `cf`. Only use a trusted local file, since `cf` uploads its contents as secrets.

```sh
bun run cf auth login
bun run deploy --secrets-file .dev.vars
```

The dashboard and API require the password in live mode. Keep `.dev.vars` local. The analytics token stays on the server.

## Group Workers into projects

Each Worker appears as its own project by default. To group related Workers or attribute other resources, set `PROJECTS` in `cloudflare.config.ts` under `worker.env` as a `bindings.json()` value:

```jsonc
"PROJECTS": [
  {
    "id": "image-relay",
    "name": "Image relay",
    "workers": ["image-relay", "image-resize-jobs"],
    "workflows": ["resize"],
    "d1": ["your-d1-database-id"],
    "kv": ["your-kv-namespace-id"],
    "queues": ["your-queue-id"]
  }
]
```

Use Worker and Workflow names and D1, KV, and Queue IDs. CLI inventory: `cf workers list`, `wrangler workflows list`, `wrangler d1 list`, `wrangler kv namespace list`, and `wrangler queues list`. Leave shared resources unassigned; they count toward the account total. Omit a resource field to show the account total in that project, or use `[]` when the project has none of that resource.

## What it tracks

| Usage | Scope |
| --- | --- |
| [Worker requests](https://developers.cloudflare.com/workers/platform/limits/#account-plan-limits) and [Workflow starts](https://developers.cloudflare.com/workflows/reference/pricing/) | One shared 100,000 per day allowance. The chart, request failures, and project table show Worker invocations only. |
| [Durable Objects](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/) | 100,000 requests and 13,000 GB-s per day, separate from Worker requests. Project views attribute namespaces to the Worker that owns them. The dashboard compares observed requests against the limit; Cloudflare applies a 20:1 adjustment to incoming WebSocket messages when metering. |
| Workflow steps, [D1 rows](https://developers.cloudflare.com/d1/platform/pricing/), [KV operations](https://developers.cloudflare.com/kv/platform/pricing/), and [Queue operations](https://developers.cloudflare.com/queues/platform/pricing/) | Account-wide daily limits, with project usage where resources are mapped. |
| [Workers AI neurons](https://developers.cloudflare.com/workers-ai/platform/pricing/) | Account-wide daily limit. |

Cloudflare resets these limits at 00:00 UTC. A project uses a share of its account's allowance. Analytics may lag or be sampled, so these are estimates and can differ from enforcement counts. Unavailable metrics are flagged. Standard Worker invocation metrics do not require Workers Logs to be enabled.

The tracker refreshes every five minutes while visible and on demand. The server reuses recent results for up to 30 seconds, and Worker inventory, Durable Object namespaces, and stored history for up to 10 minutes. If you host it on the account you monitor, its own requests also count toward the account allowance.

### Durable Object relays

Add `{ "worker": "my-worker", "className": "MyRelay", "upstream": "My origin" }` to `durableRelays` in `src/config.ts` to track a relay class in the Worker and in manual backfills. Gnomon finds its namespace automatically. It shows today's inbound requests, outbound subrequests, cumulative active time, and metered duration. The upstream name labels the namespace's outbound total. Cloudflare does not split that total by hostname, so use this label for relays that call a single upstream. These totals are useful for comparing traffic during a controlled test; they do not measure concurrent viewers or time from an upstream update to the browser.

With history enabled, each relay card also lists its past days below today's counters.

## Keep daily Durable Object history

Gnomon can store one row per completed UTC day in a [Turso Cloud](https://docs.turso.tech/) database. The Durable Objects section shows up to 90 completed days for the account and for each relay: inbound requests, outbound subrequests, active time, and metered GB-s. A project view lists only that project's relays. Without a database, the dashboard shows today only and everything else works the same.

1. Install the [Turso CLI](https://docs.turso.tech/cli/installation) and sign in.

   ```sh
   turso auth login
   ```

2. Create the database and apply the schema. If your organization has more than one group, add `--group <group-name>` to the create command.

   ```sh
   turso db create gnomon-usage
   turso db shell gnomon-usage "$(cat schema.sql)"
   ```

3. Print the database URL, then create a token for this database that can only read, add, and update rows in the `durable_daily` table.

   ```sh
   turso db show gnomon-usage --url
   turso db tokens create gnomon-usage -p durable_daily:data_read,data_add,data_update
   ```

4. Add the URL as `TURSO_DATABASE_URL` and the token as `TURSO_AUTH_TOKEN` in `.dev.vars`. Deploying with `--secrets-file .dev.vars` uploads them as Worker secrets with the rest. To add them to a Worker that is already deployed, run `bun run cf workers secrets update TURSO_DATABASE_URL` and `bunx wrangler secret put TURSO_AUTH_TOKEN`.

A cron trigger runs at 02:15 UTC. Each run reads the last 7 completed UTC days from Cloudflare and upserts them, so a missed run catches up and late analytics are corrected. The dashboard shows seven rows by default; select **Show all** to see the rest of the 90-day view. Today stays in the live counters, and rows older than 90 days stay in the database.

To fill the table now, run a backfill locally. It reads `.dev.vars`. Pass `--all` to import every full UTC day still available in both Cloudflare Durable Object datasets for the account.

```sh
bun run history:backfill
bun run history:backfill --all
```

Stored values are observed analytics, not billing records. Account outbound counts every Durable Object subrequest on the account. A relay's outbound counts every subrequest from its namespace, so it matches the upstream label only when the relay calls that one upstream. A missing value appears as “No data”.

## Development

```sh
bun run check
bun test
```
