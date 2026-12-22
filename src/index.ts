import { gate } from "./auth";
import { collectAnalytics, collectDurableNamespaces, collectWorkerNames } from "./cloudflare";
import { readDurableRelays, readProjects, type Env } from "./config";
import { demoSnapshot } from "./demo";
import { readDurableHistory, saveDailyDurableUsage } from "./durable-history";
import { usage, utcWindow, type Snapshot } from "./usage";

const securityHeaders = {
  "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "private, no-store",
};

function error(status: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ error: message }, { status, headers: { ...securityHeaders, ...headers } });
}

function secured(response: Response, method: string, cacheControl = securityHeaders["Cache-Control"]) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
  headers.set("Cache-Control", cacheControl);
  return new Response(method === "HEAD" ? null : response.body, { status: response.status, headers });
}

function assetCacheControl(pathname: string, status: number) {
  if (status !== 200 && status !== 304) return undefined;
  // Rename the font or bump the favicon's ?v= when its content changes.
  return pathname.startsWith("/fonts/") || pathname === "/favicon.svg"
    ? "private, max-age=31536000, immutable"
    : "private, no-cache";
}

const reused = new Map<string, { value: unknown; expiresAt: number }>();

/** Keep slow lookups that rarely change. A null result is a failure, so it is tried again. */
async function reuse<T>(key: string, now: number, expiresAt: number, load: () => Promise<T | null>): Promise<T | null> {
  const saved = reused.get(key);
  if (saved && now < saved.expiresAt) return saved.value as T;
  const value = await load();
  if (value !== null) reused.set(key, { value, expiresAt });
  return value;
}

let last: { accountId: string; data: Snapshot; expiresAt: number } | undefined;

async function snapshot(env: Env & { CF_ACCOUNT_ID: string; CF_API_TOKEN: string }): Promise<Snapshot | null> {
  const now = new Date();
  if (last?.accountId === env.CF_ACCOUNT_ID && now.getTime() < last.expiresAt) return last.data;

  const projects = readProjects(env.PROJECTS);
  const durableRelays = readDurableRelays(env.DURABLE_RELAYS);
  const accountName = env.ACCOUNT_NAME?.trim() || "Cloudflare";
  const { dates, today, resetAt } = utcWindow(now);
  const reuseUntil = Math.min(Date.parse(resetAt), now.getTime() + 10 * 60_000);
  const lookup = <T>(name: string, load: () => Promise<T | null>) =>
    reuse(`${name}:${env.CF_ACCOUNT_ID}`, now.getTime(), reuseUntil, load);
  const [analytics, workerNames, durableNamespaces, durableHistory] = await Promise.all([
    collectAnalytics(env.CF_ACCOUNT_ID, env.CF_API_TOKEN, now, today, dates[0]),
    lookup("workers", () => collectWorkerNames(env.CF_ACCOUNT_ID, env.CF_API_TOKEN)),
    lookup("namespaces", () => collectDurableNamespaces(env.CF_ACCOUNT_ID, env.CF_API_TOKEN)),
    lookup("history", () => readDurableHistory(env, durableRelays, now)).catch(() => {
      console.warn("Could not read Durable Object history from Turso.");
      return null;
    }),
  ]);
  if (Object.values(analytics).every(rows => rows === null)) return null;
  const data: Snapshot = { mode: "live", accountName, projects, analytics, workerNames, durableNamespaces, durableRelays, durableHistory, now };
  if (!last || now.getTime() >= last.data.now.getTime()) {
    last = { accountId: env.CF_ACCOUNT_ID, data, expiresAt: Math.min(Date.parse(resetAt), now.getTime() + 30_000) };
  }
  return data;
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Env): Promise<void> {
    if (env.DEMO_MODE === "true" || (!env.TURSO_DATABASE_URL && !env.TURSO_AUTH_TOKEN)) return;
    await saveDailyDurableUsage(env, new Date(event.scheduledTime));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url, 308);
    }
    const demo = env.DEMO_MODE === "true";
    if (!demo) {
      const signIn = await gate(request, url, env);
      if (signIn) return secured(signIn, request.method);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return error(405, "Method not allowed.", { Allow: "GET, HEAD" });
    }

    let response: Response;
    if (url.pathname === "/api/usage") {
      let data: Snapshot | null;
      if (demo) {
        data = demoSnapshot(new Date());
      } else {
        const { CF_ACCOUNT_ID, CF_API_TOKEN } = env;
        if (!CF_ACCOUNT_ID || !/^[0-9a-f]{32}$/i.test(CF_ACCOUNT_ID) || !CF_API_TOKEN) {
          return error(503, "Set CF_ACCOUNT_ID and CF_API_TOKEN to connect your Cloudflare account.");
        }
        try {
          data = await snapshot({ ...env, CF_ACCOUNT_ID, CF_API_TOKEN });
        } catch (cause) {
          return error(500, cause instanceof Error ? cause.message : "Check the project configuration.");
        }
      }
      if (!data) return error(502, "Cloudflare analytics is unavailable. Check the account ID and token's Account Analytics read permission.");
      const result = usage(data, url.searchParams.get("project") || null);
      if (!result) return error(404, "Project not found. Switch back to all projects.");
      response = Response.json(result);
    } else if (url.pathname.startsWith("/api/")) {
      return error(404, "Endpoint not found.");
    } else {
      response = await env.ASSETS.fetch(request);
      return secured(response, request.method, assetCacheControl(url.pathname, response.status));
    }

    return secured(response, request.method);
  },
};
