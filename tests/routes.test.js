import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../worker/index.js";
import { resetKeyCache } from "../worker/access.js";
import { makeAccess, makeEnv, ADMIN } from "./helpers.js";

const SITE = "https://family-financial-plan-preview.example.workers.dev";
beforeEach(() => resetKeyCache());

async function setup() {
  const access = await makeAccess(), env = makeEnv();
  const call = async (path, { as, method = "GET", body, headers = {} } = {}) => {
    const h = { ...headers };
    if (as) h["cf-access-jwt-assertion"] = await access.sign({ email: as });
    if (body !== undefined) { h["content-type"] ??= "application/json"; h.origin ??= SITE; }
    const res = await handle(new Request(SITE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }),
      env, { fetcher: access.fetcher });
    const type = res.headers.get("content-type") || "";
    return { status: res.status, res, data: type.includes("json") ? await res.json() : await res.text() };
  };
  return { env, call };
}

test("no token: the app and the API are refused", async () => {
  const { call } = await setup();
  assert.equal((await call("/")).status, 403);
  assert.equal((await call("/api/me")).status, 403);
  assert.equal((await call("/icons/icon-192.png")).status, 403);
});

test("a valid token for someone not on the list is refused", async () => {
  const { call } = await setup();
  assert.equal((await call("/api/me", { as: "stranger@example.com" })).status, 403);
  assert.equal((await call("/", { as: "stranger@example.com" })).status, 403);
});

test("admin sees the app with security headers and their role", async () => {
  const { call } = await setup();
  const page = await call("/", { as: ADMIN });
  assert.equal(page.status, 200);
  assert.match(page.res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(page.res.headers.get("x-frame-options"), "DENY");
  const me = await call("/api/me", { as: ADMIN });
  assert.deepEqual(me.data, { email: ADMIN, role: "admin", canEdit: true, env: "preview" });
  assert.equal(me.res.headers.get("cache-control"), "no-store");
});

test("admin adds the spouse as viewer, switches to editor, then removes", async () => {
  const { call } = await setup();
  const spouse = "spouse@example.com";
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body: { email: "Spouse@Example.com", role: "viewer" } })).status, 200);
  assert.deepEqual((await call("/api/me", { as: spouse })).data, { email: spouse, role: "viewer", canEdit: false, env: "preview" });
  const list = (await call("/api/users", { as: ADMIN })).data.users;
  assert.deepEqual(list.map(u => [u.email, u.role]), [[ADMIN, "admin"], [spouse, "viewer"]]);

  assert.equal((await call("/api/users/" + encodeURIComponent(spouse), { as: ADMIN, method: "PUT", body: { role: "editor" } })).status, 200);
  assert.equal((await call("/api/me", { as: spouse })).data.role, "editor");

  assert.equal((await call("/api/users/" + encodeURIComponent(spouse), { as: ADMIN, method: "DELETE", body: {} })).status, 200);
  assert.equal((await call("/api/me", { as: spouse })).status, 403);
});

test("viewers and editors cannot manage people; nobody can make or change an admin", async () => {
  const { env, call } = await setup();
  await env.DB.prepare("INSERT INTO users (email, role) VALUES (?, ?)").bind("viewer@example.com", "viewer").run();
  await env.DB.prepare("INSERT INTO users (email, role) VALUES (?, ?)").bind("editor@example.com", "editor").run();
  for (const who of ["viewer@example.com", "editor@example.com"]) {
    assert.equal((await call("/api/users", { as: who })).status, 403);
    assert.equal((await call("/api/users", { as: who, method: "POST", body: { email: "x@example.com", role: "editor" } })).status, 403);
  }
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body: { email: "x@example.com", role: "admin" } })).data.error, "invalid_role");
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body: { email: ADMIN, role: "viewer" } })).data.error, "admin_is_fixed");
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body: { email: "not-an-email", role: "viewer" } })).data.error, "invalid_email");
  await assert.rejects(env.DB.prepare("INSERT INTO users (email, role) VALUES (?, ?)").bind("y@example.com", "admin").run());
});

test("writes must be same-origin JSON", async () => {
  const { call } = await setup();
  const body = { email: "x@example.com", role: "viewer" };
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body, headers: { origin: "https://evil.example.com" } })).status, 403);
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body, headers: { "content-type": "text/plain" } })).status, 403);
  assert.equal((await call("/api/users", { as: ADMIN, method: "POST", body, headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await call("/api/users", { as: ADMIN, method: "PATCH", body })).status, 405);
});

test("the local sign-in bypass works only for ENV_NAME=local on localhost", async () => {
  const access = await makeAccess();
  const req = url => new Request(url);
  const local = makeEnv({ ENV_NAME: "local", DEV_USER_EMAIL: ADMIN });
  assert.equal((await handle(req("http://localhost:8787/api/me"), local, { fetcher: access.fetcher })).status, 200);
  assert.equal((await handle(req(SITE + "/api/me"), local, { fetcher: access.fetcher })).status, 403);
  const prod = makeEnv({ ENV_NAME: "production", DEV_USER_EMAIL: ADMIN });
  assert.equal((await handle(req("http://localhost:8787/api/me"), prod, { fetcher: access.fetcher })).status, 403);
});

test("unknown API paths are 404 for signed-in users", async () => {
  const { call } = await setup();
  assert.equal((await call("/api/nope", { as: ADMIN })).status, 404);
});
