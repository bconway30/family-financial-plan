// Family Financial Plan worker. Every request: Access token check -> role lookup -> API or static app.
// API (JSON):  GET /api/me                     any signed-in user
//              GET/POST /api/users             admin (list / add or change a person: editor or viewer)
//              PUT/DELETE /api/users/<email>   admin (change role / remove)
// Writes need same-origin JSON requests. Anything unauthenticated or unknown gets a bare 403/404.
import { verifyAccessJwt, tokenFrom } from "./access.js";
import * as U from "./users.js";

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; manifest-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; " +
    "form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "strict-transport-security": "max-age=31536000",
};
const MAX_BODY = 16 * 1024;

const json = (data, status = 200) => new Response(JSON.stringify(data), { status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });
const text = (body, status) => new Response(body, { status,
  headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });

export default {
  async fetch(req, env, ctx) {
    try { return await handle(req, env); }
    catch (e) { console.error(e && e.stack || e); return json({ error: "server_error" }, 500); }
  },
};

// deps.fetcher lets tests supply Access's signing keys.
export async function handle(req, env, deps = {}) {
  const url = new URL(req.url), path = url.pathname, method = req.method;
  const isApi = path.startsWith("/api/");
  const deny = (status, reason) => {
    console.log(JSON.stringify({ denied: status, reason, path }));
    return isApi ? json({ error: status === 404 ? "not_found" : "forbidden" }, status) : text(status === 404 ? "Not found" : "Not authorized", status);
  };

  if (!["GET", "HEAD", "POST", "PUT", "DELETE"].includes(method)) return deny(405, "method");
  if (!["GET", "HEAD"].includes(method)) {
    const origin = req.headers.get("origin");
    if (!origin || origin !== url.origin || req.headers.get("sec-fetch-site") === "cross-site") return deny(403, "cross_origin");
    if (!(req.headers.get("content-type") || "").startsWith("application/json")) return deny(403, "content_type");
  }

  const who = await identify(req, env, url, deps);
  if (!who.ok) return deny(403, who.reason);
  const role = await U.roleFor(who.email, env);
  if (!role) return deny(403, "no_role");
  const user = { email: who.email, role };

  if (isApi) return api(req, env, url, user);
  if (method !== "GET" && method !== "HEAD") return deny(405, "method");
  const res = await env.ASSETS.fetch(req);
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  out.headers.set("cache-control", /\.(png|svg|ico)$/.test(path) ? "private, max-age=86400" : "private, no-cache");
  return out;
}

async function identify(req, env, url, deps) {
  // Local development only: wrangler dev on localhost with ENV_NAME="local" in .dev.vars.
  if (env.ENV_NAME === "local" && ["localhost", "127.0.0.1"].includes(url.hostname) && env.DEV_USER_EMAIL) {
    return { ok: true, email: U.normEmail(env.DEV_USER_EMAIL) };
  }
  return verifyAccessJwt(tokenFrom(req), env, { fetcher: deps.fetcher || fetch });
}

async function readJson(req) {
  const raw = await req.text();
  if (raw.length > MAX_BODY) return null;
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

async function api(req, env, url, user) {
  const path = url.pathname, method = req.method;
  if (path === "/api/me" && method === "GET") {
    return json({ email: user.email, role: user.role, canEdit: U.canEdit(user.role), env: env.ENV_NAME || "production" });
  }

  if (path === "/api/users" || path.startsWith("/api/users/")) {
    if (user.role !== "admin") return json({ error: "forbidden" }, 403);
    if (path === "/api/users" && method === "GET") return json({ users: await U.list(env) });

    let email, body;
    if (path === "/api/users" && method === "POST") {
      body = await readJson(req);
      email = U.normEmail(body && body.email);
    } else if (path.startsWith("/api/users/") && (method === "PUT" || method === "DELETE")) {
      try { email = U.normEmail(decodeURIComponent(path.slice("/api/users/".length))); } catch { email = ""; }
      if (method === "PUT") body = await readJson(req);
    } else return json({ error: "not_found" }, 404);

    if (!U.validEmail(email)) return json({ error: "invalid_email" }, 400);
    if (email === U.adminEmail(env)) return json({ error: "admin_is_fixed" }, 400);
    if (method === "DELETE") return (await U.remove(env, email)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
    const role = body && body.role;
    if (!U.GRANTABLE.includes(role)) return json({ error: "invalid_role" }, 400);
    await U.upsert(env, email, role);
    return json({ ok: true, email, role });
  }
  return json({ error: "not_found" }, 404);
}
