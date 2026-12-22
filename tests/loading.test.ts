import { afterEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { collectAnalytics } from "../src/cloudflare";
import type { Env } from "../src/config";
import worker from "../src/index";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubGraphql(failing?: string) {
  const queries: string[][] = [];
  globalThis.fetch = (async (_input: unknown, init: RequestInit) => {
    const { query } = JSON.parse(String(init.body)) as { query: string };
    const keys = Array.from(query.matchAll(/(\w+): \w+\(limit/g), match => match[1]);
    queries.push(keys);
    if (failing && keys.includes(failing)) return Response.json({ data: null, errors: [{ message: "failed" }] });
    return Response.json({ data: { viewer: { accounts: [Object.fromEntries(keys.map(key => [key, [{ count: 1 }]]))] } } });
  }) as unknown as typeof fetch;
  return queries;
}

const collect = () => collectAnalytics("a".repeat(32), "token", new Date("2026-12-22T03:00:00Z"), "2026-12-22", "2026-12-16");

test("analytics load in one query, and one failing dataset does not hide the others", async () => {
  const combined = stubGraphql();
  expect((await collect()).d1).toEqual([{ count: 1 }]);
  expect(combined).toHaveLength(1);

  const separate = stubGraphql("kv");
  const partial = await collect();
  expect(separate).toHaveLength(1 + separate[0].length);
  expect(partial.kv).toBeNull();
  expect(partial.d1).toEqual([{ count: 1 }]);
});

test("browsers can reuse static files but never usage, sign-in pages, or missing files", async () => {
  const env: Env = {
    DEMO_MODE: "true",
    LOGIN_ATTEMPTS: { limit: async () => ({ success: true }) },
    ASSETS: { fetch: async request => new Response(null, { status: request.url.endsWith("/missing.js") ? 404 : 200 }) },
  };
  const cacheControl = async (path: string, settings = env) =>
    (await worker.fetch(new Request(`https://gnomon.example${path}`), settings)).headers.get("Cache-Control");
  expect(await cacheControl("/app.js")).toBe("private, no-cache");
  expect(await cacheControl("/fonts/font.woff2")).toBe("private, max-age=31536000, immutable");
  expect(await cacheControl("/missing.js")).toBe("private, no-store");
  expect(await cacheControl("/api/usage")).toBe("private, no-store");
  const live = { ...env, DEMO_MODE: undefined, DASHBOARD_PASSWORD: "test-password", DASHBOARD_SESSION_KEY: "f9".repeat(32) };
  expect(await cacheControl("/", live)).toBe("private, no-store");
});

test("the page preloads every script module", async () => {
  const root = `${import.meta.dir}/../public`;
  const html = await Bun.file(`${root}/index.html`).text();
  const preloaded = Array.from(html.matchAll(/rel="modulepreload" href="\/js\/([^"]+)"/g), match => match[1]);
  expect(preloaded.sort()).toEqual(readdirSync(`${root}/js`).sort());
});
