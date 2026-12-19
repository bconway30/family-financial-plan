import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { verifyAccessJwt, teamOrigin, resetKeyCache } from "../worker/access.js";
import { makeAccess, makeEnv, TEAM } from "./helpers.js";

beforeEach(() => resetKeyCache());
const check = async (access, token, env = makeEnv(), opts = {}) => verifyAccessJwt(token, env, { fetcher: access.fetcher, ...opts });

test("a valid token is accepted and the email is lower-cased", async () => {
  const a = await makeAccess();
  const r = await check(a, await a.sign({ email: "Owner@Example.com" }));
  assert.deepEqual(r, { ok: true, email: "owner@example.com" });
});

test("missing settings fail closed", async () => {
  const a = await makeAccess();
  const t = await a.sign();
  assert.equal((await check(a, t, makeEnv({ ACCESS_AUD: "" }))).reason, "not_configured");
  assert.equal((await check(a, t, makeEnv({ ACCESS_TEAM_DOMAIN: "" }))).reason, "not_configured");
  assert.equal((await check(a, t, makeEnv({ ACCESS_TEAM_DOMAIN: "evil.example.com" }))).reason, "not_configured");
});

test("missing, malformed and oversize tokens are refused", async () => {
  const a = await makeAccess();
  assert.equal((await check(a, null)).reason, "missing");
  assert.equal((await check(a, "abc")).reason, "malformed");
  assert.equal((await check(a, "a.b.c")).reason, "malformed");
  assert.equal((await check(a, "x".repeat(9000))).reason, "missing");
});

test("wrong audience, issuer, expired, not-yet-valid and no-email tokens are refused", async () => {
  const a = await makeAccess();
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await check(a, await a.sign({ aud: ["other-app"] }))).reason, "audience");
  assert.equal((await check(a, await a.sign({ iss: "https://other.cloudflareaccess.com" }))).reason, "issuer");
  assert.equal((await check(a, await a.sign({ exp: now - 600 }))).reason, "expired");
  assert.equal((await check(a, await a.sign({ exp: undefined }))).reason, "expired");
  assert.equal((await check(a, await a.sign({ nbf: now + 600 }))).reason, "not_yet_valid");
  assert.equal((await check(a, await a.sign({ email: "" }))).reason, "no_email");
});

test("tampered payloads, other keys, unknown kids and alg=none are refused", async () => {
  const a = await makeAccess(), other = await makeAccess();
  const [h, p, s] = (await a.sign()).split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url")), email: "intruder@example.com" })).toString("base64url");
  assert.equal((await check(a, [h, forged, s].join("."))).reason, "signature");
  assert.equal((await check(a, await other.sign())).reason, "signature");          // same kid, different key
  assert.equal((await check(a, await a.sign({}, { kid: "nope" }))).reason, "unknown_key");
  assert.equal((await check(a, await a.sign({}, { alg: "none" }))).reason, "alg");
  assert.equal((await check(a, await a.sign({}, { alg: "HS256" }))).reason, "alg");
});

test("signing keys are cached and refetched once for an unknown kid", async () => {
  const a = await makeAccess();
  await check(a, await a.sign()); await check(a, await a.sign());
  assert.equal(a.fetchCount(), 1);
  await check(a, await a.sign({}, { kid: "rotated" }));
  assert.equal(a.fetchCount(), 2);
});

test("team domain is normalised and must be a cloudflareaccess.com host", () => {
  assert.equal(teamOrigin({ ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com" }), TEAM);
  assert.equal(teamOrigin({ ACCESS_TEAM_DOMAIN: "https://example-team.cloudflareaccess.com/" }), TEAM);
  assert.equal(teamOrigin({ ACCESS_TEAM_DOMAIN: "https://example-team.cloudflareaccess.com.evil.com" }), null);
  assert.equal(teamOrigin({ ACCESS_TEAM_DOMAIN: "https://example-team.cloudflareaccess.com/path" }), null);
});
