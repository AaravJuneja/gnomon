import { expect, test } from "bun:test";
import type { Env } from "../src/config";
import worker from "../src/index";

const origin = "https://gnomon.example";
const env: Env = {
  DASHBOARD_PASSWORD: "test-password",
  DASHBOARD_SESSION_KEY: "f9".repeat(32),
  LOGIN_ATTEMPTS: { limit: async () => ({ success: true }) },
  ASSETS: { fetch: async () => new Response("Private dashboard") },
};

function login(password: string, originHeader = origin) {
  const body = new URLSearchParams({ password }).toString();
  return new Request(`${origin}/login?project=sample`, {
    method: "POST",
    body,
    headers: {
      Origin: originHeader,
      "Content-Length": String(body.length),
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
}

test("the password form protects the dashboard and preserves the selected project", async () => {
  const page = await worker.fetch(new Request(`${origin}/?project=sample`), env);
  const html = await page.text();
  expect(html).toContain('action="/login?project=sample"');
  expect(html).toContain('name="password"');
  expect(html).not.toContain('name="username"');
  expect(page.headers.get("WWW-Authenticate")).toBeNull();
  expect((await worker.fetch(new Request(`${origin}/api/usage`), env)).status).toBe(401);

  const result = await worker.fetch(login(env.DASHBOARD_PASSWORD!), env);
  expect(result.status).toBe(303);
  expect(result.headers.get("Location")).toBe("/?project=sample");
  const cookie = result.headers.get("Set-Cookie")!;
  expect(cookie).toMatch(/^__Host-gnomon=.*; HttpOnly; SameSite=Strict; Path=\/; Max-Age=604800; Secure$/);

  const signed = new Request(origin, { headers: { Cookie: cookie.split(";", 1)[0] } });
  expect(await (await worker.fetch(signed, env)).text()).toBe("Private dashboard");
  const afterRotation = await worker.fetch(signed, { ...env, DASHBOARD_PASSWORD: "new-password" });
  expect(await afterRotation.text()).toContain('name="password"');
});

test("wrong, cross-site, and rate-limited submissions cannot create a session", async () => {
  const rejected = [
    [login("wrong"), env, 401],
    [login(env.DASHBOARD_PASSWORD!, "https://other.example"), env, 403],
    [login(env.DASHBOARD_PASSWORD!), { ...env, LOGIN_ATTEMPTS: { limit: async () => ({ success: false }) } }, 429],
  ] as const;
  for (const [request, settings, status] of rejected) {
    const result = await worker.fetch(request, settings);
    expect(result.status).toBe(status);
    expect(result.headers.get("Set-Cookie")).toBeNull();
  }
});
