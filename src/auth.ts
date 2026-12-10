import type { Env } from "./config";

const sessionSeconds = 7 * 24 * 60 * 60;
const text = new TextEncoder();
const iconPath = "/favicon.svg";
const iconUrl = `${iconPath}?v=2`;
const signInAssets = new Set(["/styles.css", iconPath, "/fonts/atkinson-hyperlegible-next-latin.woff2"]);

function projectQuery(url: URL) {
  const project = url.searchParams.get("project");
  return project ? `?project=${encodeURIComponent(project)}` : "";
}

function signInPage(url: URL, status = 200, message?: string) {
  return new Response(`<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in | Gnomon</title>
  <link rel="icon" href="${iconUrl}" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
  <main class="signin">
    <img src="${iconUrl}" alt="" width="40" height="40">
    <h1>Gnomon</h1>
    <p>Sign in to view Cloudflare usage.</p>
    <form method="post" action="/login${projectQuery(url)}">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" maxlength="128" required>
      ${message ? `<p class="signin__error" role="alert">${message}</p>` : ""}
      <button type="submit" class="btn">Sign in</button>
    </form>
  </main>
</html>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...(status === 429 ? { "Retry-After": "60" } : {}) },
  });
}

async function signingKey(secret: string) {
  return crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function credential(name: string, request: Request) {
  return request.headers.get("Cookie")?.split(";").find(part => part.trimStart().startsWith(`${name}=`))?.trim().slice(name.length + 1);
}

export async function gate(request: Request, url: URL, env: Env): Promise<Response | null> {
  const read = request.method === "GET" || request.method === "HEAD";
  if (read && signInAssets.has(url.pathname)) return null;

  const { DASHBOARD_PASSWORD: password, DASHBOARD_SESSION_KEY: secret } = env;
  if (!password || password.length > 128 || !secret || !/^[0-9a-f]{64}$/i.test(secret)) {
    return Response.json({ error: "Set DASHBOARD_PASSWORD and a DASHBOARD_SESSION_KEY generated with openssl rand -hex 32." }, { status: 503 });
  }
  const secure = url.protocol === "https:";
  const cookieName = secure ? "__Host-gnomon" : "gnomon";
  const now = Math.floor(Date.now() / 1000);

  if (url.pathname === "/login" && request.method === "POST") {
    if (request.headers.get("Origin") !== url.origin) return signInPage(url, 403, "Open Gnomon directly and try again.");
    const length = Number(request.headers.get("Content-Length"));
    const type = request.headers.get("Content-Type")?.split(";", 1)[0];
    if (length < 1 || length > 2048 || type !== "application/x-www-form-urlencoded") {
      return signInPage(url, 400, "Enter your password and try again.");
    }
    const { success } = await env.LOGIN_ATTEMPTS.limit({ key: `gnomon:${request.headers.get("CF-Connecting-IP") ?? "local"}` });
    if (!success) return signInPage(url, 429, "Too many attempts. Wait a minute and try again.");

    const input = new URLSearchParams(await request.text()).get("password") ?? "";
    const key = await signingKey(secret);
    const expected = await crypto.subtle.sign("HMAC", key, text.encode(`password:${password}`));
    if (!await crypto.subtle.verify("HMAC", key, expected, text.encode(`password:${input}`))) {
      return signInPage(url, 401, "Incorrect password. Try again.");
    }
    const expires = now + sessionSeconds;
    const signature = await crypto.subtle.sign("HMAC", key, text.encode(`session:${expires}:${password}`));
    const value = `${expires}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
    const cookie = `${cookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionSeconds}${secure ? "; Secure" : ""}`;
    return new Response(null, { status: 303, headers: { Location: `/${projectQuery(url)}`, "Set-Cookie": cookie } });
  }

  const session = credential(cookieName, request)?.match(/^(\d{10})\.([A-Za-z0-9+/]{43}=)$/);
  if (session && Number(session[1]) > now && Number(session[1]) <= now + sessionSeconds) {
    const signature = Uint8Array.from(atob(session[2]), char => char.charCodeAt(0));
    const key = await signingKey(secret);
    if (await crypto.subtle.verify("HMAC", key, signature, text.encode(`session:${session[1]}:${password}`))) {
      return url.pathname === "/login" && read
        ? new Response(null, { status: 303, headers: { Location: `/${projectQuery(url)}` } })
        : null;
    }
  }

  if (read && (url.pathname === "/" || url.pathname === "/login")) return signInPage(url);
  return Response.json({ error: "Open the dashboard to sign in." }, { status: 401 });
}
