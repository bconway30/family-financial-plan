// Cloudflare Access token check. Access sits in front of the site and adds a signed JWT to every request in the
// Cf-Access-Jwt-Assertion header. We verify it ourselves (signature, audience, issuer, expiry) so a request that
// reaches the worker by any other route is still refused. Fails closed when settings are missing.

const enc = new TextEncoder(), dec = new TextDecoder();
const SKEW_S = 60, KEYS_TTL_MS = 60 * 60 * 1000, MAX_TOKEN = 8192;
let keyCache = { origin: null, keys: [], at: 0 };

export function resetKeyCache() { keyCache = { origin: null, keys: [], at: 0 }; }

function b64urlBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
const part = p => JSON.parse(dec.decode(b64urlBytes(p)));

// "myteam.cloudflareaccess.com" or "https://myteam.cloudflareaccess.com" -> "https://myteam.cloudflareaccess.com"
export function teamOrigin(env) {
  let t = String(env.ACCESS_TEAM_DOMAIN || "").trim();
  if (!t) return null;
  if (!/^https:\/\//i.test(t)) t = "https://" + t;
  try {
    const u = new URL(t);
    return u.hostname.endsWith(".cloudflareaccess.com") && u.pathname.replace(/\/+$/, "") === "" ? u.origin : null;
  } catch { return null; }
}

async function keysFor(origin, fetcher, now, force) {
  if (!force && keyCache.origin === origin && now - keyCache.at < KEYS_TTL_MS) return keyCache.keys;
  const r = await fetcher(origin + "/cdn-cgi/access/certs");
  if (!r.ok) throw new Error("Access certs fetch failed: " + r.status);
  const j = await r.json();
  keyCache = { origin, keys: Array.isArray(j.keys) ? j.keys : [], at: now };
  return keyCache.keys;
}

export function tokenFrom(req) { return req.headers.get("cf-access-jwt-assertion"); }

export async function verifyAccessJwt(token, env, { fetcher = fetch, now = Date.now() } = {}) {
  const origin = teamOrigin(env), aud = String(env.ACCESS_AUD || "").trim();
  if (!origin || !aud) return { ok: false, reason: "not_configured" };
  if (typeof token !== "string" || !token || token.length > MAX_TOKEN) return { ok: false, reason: "missing" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  let header, payload;
  try { header = part(parts[0]); payload = part(parts[1]); } catch { return { ok: false, reason: "malformed" }; }
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "alg" };

  let jwk = (await keysFor(origin, fetcher, now, false)).find(k => k.kid === header.kid);
  if (!jwk) jwk = (await keysFor(origin, fetcher, now, true)).find(k => k.kid === header.kid);   // keys rotate
  if (!jwk || jwk.kty !== "RSA") return { ok: false, reason: "unknown_key" };

  let valid = false;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), enc.encode(parts[0] + "." + parts[1]));
  } catch { valid = false; }
  if (!valid) return { ok: false, reason: "signature" };

  const sec = Math.floor(now / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return { ok: false, reason: "audience" };
  if (payload.iss !== origin) return { ok: false, reason: "issuer" };
  if (typeof payload.exp !== "number" || payload.exp + SKEW_S < sec) return { ok: false, reason: "expired" };
  if (typeof payload.nbf === "number" && payload.nbf - SKEW_S > sec) return { ok: false, reason: "not_yet_valid" };
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!email) return { ok: false, reason: "no_email" };   // service tokens carry no email; not allowed
  return { ok: true, email };
}
