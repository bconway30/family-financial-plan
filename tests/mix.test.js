// Mix vs target, regions and concentration.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { computeMix, summarize, targetFor, profileOf } from "../worker/mix.js";
import { handle } from "../worker/index.js";
import { resetKeyCache } from "../worker/access.js";
import { validate, commit } from "../worker/importer.js";
import { samplePayload } from "../worker/sample.js";
import { makeAccess, makeEnv, ADMIN } from "./helpers.js";

const near = (a, b, t = 0.01) => assert.ok(Math.abs(a - b) < t, `${a} ≈ ${b}`);
beforeEach(() => resetKeyCache());

test("glide path: 70% stocks in 2026 to 45% in 2051, about one point a year", () => {
  const t = { start_year: 2026, stocks_start: 70, end_year: 2051, stocks_end: 45, us_share: 65, band: 5 };
  near(targetFor(t, 2026).stocks, 70); near(targetFor(t, 2036).stocks, 60); near(targetFor(t, 2051).stocks, 45); near(targetFor(t, 2060).stocks, 45);
  near(targetFor(t, 2026).us, 45.5); near(targetFor(t, 2026).bonds_cash, 30);
});

test("profiles: entered numbers win; cash and stable value are assumed; anything else is unknown, not guessed", () => {
  assert.equal(profileOf({ name: "Schwab Value Advantage Money Fund" }).cash, 1);
  for (const name of ["Cash", "cash", "Cash balance", "Bank sweep", "Cash & Cash Investments"]) assert.equal(profileOf({ name }).cash, 1, name);
  assert.equal(profileOf({ name: "Cashmere Growth Fund" }).unknown, 1);
  assert.equal(profileOf({ name: "Stable Value Fund (CIT)" }).bonds, 1);
  assert.equal(profileOf({ name: "TIAA Traditional" }).bonds, 1);
  assert.equal(profileOf({ name: "G Fund" }).bonds, 1);
  assert.equal(profileOf({ name: "12-month CD", price_source: "cash" }).cash, 1);
  assert.equal(profileOf({ name: "Mystery Fund" }).unknown, 1);
  const p = profileOf({ name: "X", stocks_pct: 90, bonds_pct: 9, cash_pct: 1, region_us: 60, region_europe: 20, region_dev_apac: 10, region_em_asia: 8, region_other: 2, china_pct: 3 });
  near(p.stocks, 0.9); near(p.regions.europe, 0.2); near(p.china, 0.03);
});

test("mix scales each account to its current value; regions are shares of stocks; flags fire past the limits", () => {
  const us = { stocks_pct: 100, bonds_pct: 0, cash_pct: 0, region_us: 100, region_europe: 0, region_dev_apac: 0, region_em_asia: 0, region_other: 0, china_pct: 0 };
  const intl = { stocks_pct: 100, bonds_pct: 0, cash_pct: 0, region_us: 0, region_europe: 60, region_dev_apac: 25, region_em_asia: 15, region_other: 0, china_pct: 12 };
  const h = [
    { account_id: 1, security_id: 1, name: "US index", market_value_cents: 60000, ...us },
    { account_id: 1, security_id: 2, name: "Intl index", market_value_cents: 20000, ...intl },
    { account_id: 1, security_id: 3, name: "Stable Value Fund", market_value_cents: 20000 },
    { account_id: 2, security_id: 4, name: "Employer", market_value_cents: 50000, employer_stock: 1, stocks_pct: 100, bonds_pct: 0, cash_pct: 0 },
  ];
  const m = computeMix(h, new Map([[1, 200000], [2, 50000]]));                       // account 1 doubled since upload
  const t = targetFor({ start_year: 2026, stocks_start: 70, end_year: 2051, stocks_end: 45, us_share: 65, band: 5 }, 2026);
  const s = summarize(m, t);
  assert.equal(s.total_cents, 250000);
  near(s.mix.stocks, 84); near(s.mix.bonds, 16);
  near(s.regions.find(r => r.key === "us").pct, 120000 / 210000 * 100);
  near(s.region_unknown_pct, 50000 / 210000 * 100);                                  // employer stock has no regions yet
  near(s.employer_pct, 20);
  near(s.us_pct_of_stocks, 75);
  assert.ok(s.flags.some(f => f.startsWith("Stocks are 84%, target 70% (over by 14")));
  assert.ok(s.flags.some(f => f.startsWith("US is 75% of stocks")));
  assert.ok(s.flags.some(f => f.startsWith("Employer stock is 20%")));
});

test("API: Retirement mix comes with its target; profile edits are validated; viewers can't edit", async () => {
  const access = await makeAccess(), env = makeEnv();
  await env.DB.prepare("INSERT INTO users (email, role) VALUES ('viewer@example.com', 'viewer')").run();
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  const SITE = "https://x.example.workers.dev";
  const call = async (path, { as = ADMIN, method = "GET", body } = {}) => {
    const h = { "cf-access-jwt-assertion": await access.sign({ email: as }) };
    if (method !== "GET") { h["content-type"] = "application/json"; h.origin = SITE; }
    const r = await handle(new Request(SITE + path, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), env, { fetcher: access.fetcher });
    return { status: r.status, data: await r.json() };
  };
  const ret = (await call("/api/mix?scope=" + encodeURIComponent("goal:Retirement"))).data;
  assert.equal(ret.target.stocks_start, 70);
  assert.ok(ret.mix.unknown > 50, "sample funds have no profiles yet");
  const all = (await call("/api/mix")).data;
  assert.ok(all.employer_pct > 0, "RSU account counts as employer stock");
  assert.ok(!all.unprofiled.includes("12-month CD"), "cash reserve is left out of 'all'");
  const id = env.DB.raw.prepare("SELECT id FROM securities WHERE ticker = 'SWPPX'").get().id;
  const bad = await call(`/api/securities/${id}/profile`, { method: "PUT", body: { stocks_pct: 90, bonds_pct: 5, cash_pct: 0 } });
  assert.equal(bad.status, 400); assert.match(bad.data.message, /add up to 95/);
  const ok = { stocks_pct: 100, bonds_pct: 0, cash_pct: 0, region_us: 100, region_europe: 0, region_dev_apac: 0, region_em_asia: 0, region_other: 0, china_pct: 0 };
  assert.equal((await call(`/api/securities/${id}/profile`, { as: "viewer@example.com", method: "PUT", body: ok })).status, 403);
  assert.equal((await call(`/api/securities/${id}/profile`, { method: "PUT", body: ok })).status, 200);
  const after = (await call("/api/mix?scope=" + encodeURIComponent("goal:Retirement"))).data;
  assert.ok(after.mix.stocks > ret.mix.stocks);
});

test("API: a Profiles sheet saves many profiles at once, matched by ticker or name; bad rows block the save", async () => {
  const access = await makeAccess(), env = makeEnv();
  await env.DB.prepare("INSERT INTO users (email, role) VALUES ('viewer@example.com', 'viewer')").run();
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  const SITE = "https://x.example.workers.dev";
  const call = async (path, { as = ADMIN, body } = {}) => {
    const h = { "cf-access-jwt-assertion": await access.sign({ email: as }), "content-type": "application/json", origin: SITE };
    const r = await handle(new Request(SITE + path, { method: "POST", headers: h, body: JSON.stringify(body) }), env, { fetcher: access.fetcher });
    return { status: r.status, data: await r.json() };
  };
  const good = { _row: 2, name: "Schwab S&P 500", ticker: "swppx", stocks_pct: 100, bonds_pct: 0, cash_pct: 0, region_us: 100, region_europe: 0,
    region_dev_apac: 0, region_em_asia: 0, region_other: 0, china_pct: 0, profile_source: "Fact sheet", profile_as_of: "2026-11-30", employer_stock: "No" };
  const stranger = { _row: 3, name: "Not held fund", stocks_pct: 100, bonds_pct: 0, cash_pct: 0 };
  const dry = await call("/api/profiles?dry=1", { body: { profiles: [good, stranger] } });
  assert.equal(dry.status, 200); assert.equal(dry.data.matched.length, 1); assert.equal(dry.data.unmatched.length, 1); assert.equal(dry.data.saved, 0);
  assert.equal(env.DB.raw.prepare("SELECT stocks_pct FROM securities WHERE ticker = 'SWPPX'").get().stocks_pct, null, "dry run saves nothing");
  const bad = await call("/api/profiles", { body: { profiles: [good, { ...good, _row: 4, bonds_pct: 10 }] } });
  assert.equal(bad.status, 422); assert.equal(bad.data.saved, 0);
  assert.equal((await call("/api/profiles", { as: "viewer@example.com", body: { profiles: [good] } })).status, 403);
  const ok = await call("/api/profiles", { body: { profiles: [good] } });
  assert.equal(ok.status, 200); assert.ok(ok.data.saved >= 1);
  const s = env.DB.raw.prepare("SELECT stocks_pct, region_us, employer_stock, profile_source, profile_as_of FROM securities WHERE ticker = 'SWPPX'").get();
  assert.deepEqual({ ...s }, { stocks_pct: 100, region_us: 100, employer_stock: 0, profile_source: "Fact sheet", profile_as_of: "2026-11-30" });
});

test("API: holdings view - funds across accounts, look-through buckets add up, category from profiles, gap to target", async () => {
  const access = await makeAccess(), env = makeEnv();
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  const SITE = "https://x.example.workers.dev";
  const call = async (path, { method = "GET", body } = {}) => {
    const h = { "cf-access-jwt-assertion": await access.sign({ email: ADMIN }) };
    if (method !== "GET") { h["content-type"] = "application/json"; h.origin = SITE; }
    const r = await handle(new Request(SITE + path, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body) }), env, { fetcher: access.fetcher });
    return { status: r.status, data: await r.json() };
  };
  const prof = { _row: 2, ticker: "SWPPX", name: "x", stocks_pct: 100, bonds_pct: 0, cash_pct: 0, region_us: 100, region_europe: 0, region_dev_apac: 0,
    region_em_asia: 0, region_other: 0, china_pct: 0, category: "us large cap" };
  assert.equal((await call("/api/profiles", { method: "POST", body: { profiles: [{ ...prof, category: "Crypto" }] } })).status, 422);
  assert.equal((await call("/api/profiles", { method: "POST", body: { profiles: [prof] } })).status, 200);
  assert.equal(env.DB.raw.prepare("SELECT category FROM securities WHERE ticker = 'SWPPX'").get().category, "US large cap");

  const all = (await call("/api/holdings?scope=all")).data;
  assert.ok(all.total_cents > 0 && all.funds.length > 3);
  const sum = all.buckets.reduce((t, b) => t + b.cents, 0);
  assert.ok(Math.abs(sum - all.total_cents) <= all.buckets.length, "buckets add up to the total");
  assert.ok(all.funds.every((f, i) => i === 0 || all.funds[i - 1].cents >= f.cents), "largest first");
  const sw = all.funds.find(f => f.ticker === "SWPPX");
  assert.equal(sw.category, "US large cap"); assert.equal(sw.stocks_pct, 100);
  assert.ok(all.buckets.find(b => b.key === "us_large").cents >= sw.cents - 1);
  assert.equal(all.target, null);

  const ret = (await call("/api/holdings?scope=" + encodeURIComponent("goal:Retirement"))).data;
  assert.ok(ret.target && ret.target.stocks_pct > 0);
  assert.equal(ret.target.gap_cents, ret.target.stocks_cents - ret.stocks_cents);
  assert.ok(ret.target.known_cents < ret.total_cents && ret.target.unknown_pct > 0, "gap measured on profiled funds only");
  assert.equal(ret.funds.find(f => f.name === "G Fund").category, "Stable value");
  assert.ok(ret.bonds_cash_by_account.every(w => w.tax_treatment && w.cents > 0));
  assert.equal((await call("/api/holdings?scope=" + encodeURIComponent("goal:x;drop"))).status, 400);
});
