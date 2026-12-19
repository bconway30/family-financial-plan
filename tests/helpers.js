// Test helpers: a D1-like database on node:sqlite with the real migrations, and a fake Cloudflare Access
// (its own RSA keys) that signs tokens the worker must accept or reject. Everything here is made up.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

export const TEAM = "https://example-team.cloudflareaccess.com";
export const AUD = "test-audience-tag";
export const ADMIN = "owner@example.com";

export function makeDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
  return {
    raw: db,
    // D1's batch runs its statements as one transaction.
    async batch(stmts) {
      db.exec("BEGIN");
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec("COMMIT"); return out; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    prepare(sql) {
      let args = [];
      const stmt = db.prepare(sql);
      const s = {
        bind(...a) { args = a; return s; },
        async first() { return stmt.get(...args) ?? null; },
        async all() { return { results: stmt.all(...args) }; },
        async run() { const r = stmt.run(...args); return { meta: { changes: Number(r.changes) } }; },
      };
      return s;
    },
  };
}

const b64url = bytes => Buffer.from(bytes).toString("base64url");
const b64urlJson = o => b64url(Buffer.from(JSON.stringify(o)));

export async function makeAccess(kid = "key-1") {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]);
  const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  let fetches = 0;
  const fetcher = async url => {
    fetches++;
    if (url !== TEAM + "/cdn-cgi/access/certs") return new Response("no", { status: 404 });
    return Response.json({ keys: [{ kty: "RSA", n: pub.n, e: pub.e, kid, alg: "RS256", use: "sig" }] });
  };
  async function sign(claims = {}, header = {}) {
    const now = Math.floor(Date.now() / 1000);
    const h = b64urlJson({ alg: "RS256", kid, typ: "JWT", ...header });
    const p = b64urlJson({ aud: [AUD], iss: TEAM, email: ADMIN, iat: now, nbf: now, exp: now + 3600, ...claims });
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(h + "." + p));
    return h + "." + p + "." + b64url(new Uint8Array(sig));
  }
  return { sign, fetcher, fetchCount: () => fetches };
}

export function makeEnv(extra = {}) {
  return {
    DB: makeDb(),
    ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com",
    ACCESS_AUD: AUD,
    ADMIN_EMAIL: ADMIN,
    ENV_NAME: "preview",
    ASSETS: { fetch: async () => new Response("<!doctype html><title>app</title>", { headers: { "content-type": "text/html" } }) },
    ...extra,
  };
}
