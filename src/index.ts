import { collectAnalytics, collectWorkerNames, type Analytics } from "./cloudflare";
import { readProjects, type Env } from "./config";
import { demoSnapshot } from "./demo";
import { usage, utcWindow, type Snapshot } from "./usage";

const securityHeaders = {
  "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "private, no-store",
};

function error(status: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ error: message }, { status, headers: { ...securityHeaders, ...headers } });
}

async function authenticated(request: Request, password: string) {
  const header = request.headers.get("Authorization");
  if (!header || !/^Basic /i.test(header)) return false;
  const encode = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest("SHA-256", encode.encode(header.slice(6))),
    crypto.subtle.digest("SHA-256", encode.encode(btoa(`tracker:${password}`))),
  ]);
  const expectedBytes = new Uint8Array(expected);
  return new Uint8Array(actual).reduce((difference, byte, i) => difference | (byte ^ expectedBytes[i]), 0) === 0;
}

let last: { accountId: string; now: Date; analytics: Analytics; workerNames: string[]; expiresAt: number } | undefined;

async function snapshot(env: Env & { CF_ACCOUNT_ID: string; CF_API_TOKEN: string }): Promise<Snapshot | null> {
  const projects = readProjects(env.PROJECTS);
  const accountName = env.ACCOUNT_NAME?.trim() || "Cloudflare";
  const now = new Date();
  if (last?.accountId === env.CF_ACCOUNT_ID && now.getTime() < last.expiresAt) {
    return { mode: "live", accountName, projects, analytics: last.analytics, workerNames: last.workerNames, now: last.now };
  }
  const { dates, today, resetAt } = utcWindow(now);
  const [analytics, workerNames] = await Promise.all([
    collectAnalytics(env.CF_ACCOUNT_ID, env.CF_API_TOKEN, now, today, dates[0]),
    collectWorkerNames(env.CF_ACCOUNT_ID, env.CF_API_TOKEN),
  ]);
  if (Object.values(analytics).every(rows => rows === null)) return null;
  if (!last || now.getTime() >= last.now.getTime()) {
    last = { accountId: env.CF_ACCOUNT_ID, now, analytics, workerNames, expiresAt: Math.min(Date.parse(resetAt), now.getTime() + 30_000) };
  }
  return { mode: "live", accountName, projects, analytics, workerNames, now };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url, 308);
    }
    const demo = env.DEMO_MODE === "true";
    if (!demo) {
      if (!env.DASHBOARD_PASSWORD || !/^[!-~]{24,}$/.test(env.DASHBOARD_PASSWORD)) {
        return error(503, "Set a random DASHBOARD_PASSWORD of at least 24 printable characters.");
      }
      if (!await authenticated(request, env.DASHBOARD_PASSWORD)) {
        return error(401, "Sign in with username tracker and your dashboard password.", {
          "WWW-Authenticate": 'Basic realm="Cloudflare Free usage", charset="UTF-8"',
        });
      }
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
    }

    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
    return new Response(request.method === "HEAD" ? null : response.body, { status: response.status, headers });
  },
};
