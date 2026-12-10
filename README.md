# Gnomon

A small dashboard for Cloudflare Free limits. See today's usage and UTC reset, seven days of Worker requests, and which projects are using the shared allowance.

Runs on one Worker with static assets. No database, cron jobs, billing APIs, or paid services to enable.

## Try it

```sh
bun install
bun run dev
```

Open [localhost:8787](http://localhost:8787). Demo mode uses sample data and needs no Cloudflare credentials.

## Connect an account

1. Create a [custom API token](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/) scoped to your account. Grant **Account Analytics: Read**. Add **Workers Metadata Read-Only** for Worker and Durable Object inventory, including idle resources.
2. Copy `.dev.vars.example` to `.dev.vars`. Fill in your account ID, token, and dashboard password. Generate a separate `DASHBOARD_SESSION_KEY` with `openssl rand -hex 32`.
3. Run `bun run dev:live`. Sign in with the dashboard password.

To host it on Cloudflare, use the same secrets file with Wrangler. Only use a trusted local file, since Wrangler uploads its contents as secrets.

```sh
bunx wrangler login
bun run deploy --secrets-file .dev.vars
```

The dashboard and API require the password in live mode. Keep `.dev.vars` local. The analytics token stays on the server.

## Group Workers into projects

Each Worker appears as its own project by default. To group related Workers or attribute other resources, set `PROJECTS` in `wrangler.jsonc` under `vars`:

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

The tracker refreshes every five minutes while visible and on demand. The server reuses recent results for up to 30 seconds. If you host it on the account you monitor, its own requests also count toward the account allowance.

### Durable Object relays

Add `{ "worker": "my-worker", "className": "MyRelay", "upstream": "My origin" }` to `DURABLE_RELAYS` in `wrangler.jsonc` to track a relay class. Gnomon finds its namespace automatically. It shows today's inbound requests, outbound subrequests, cumulative active time, and metered duration. The upstream name labels the namespace's outbound total. Cloudflare does not split that total by hostname, so use this label for relays that call a single upstream. These totals are useful for comparing traffic during a controlled test; they do not measure concurrent viewers or time from an upstream update to the browser.

## Development

```sh
bun run check
bun test
```
