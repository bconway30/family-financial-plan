// Phase 6: planning math and the Goals API. Made-up numbers only.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as P from "../public/plan.js";
import { handle } from "../worker/index.js";
import { resetKeyCache } from "../worker/access.js";
import { validate, commit } from "../worker/importer.js";
import { samplePayload } from "../worker/sample.js";
import { makeAccess, makeEnv, ADMIN } from "./helpers.js";

const near = (a, b, t = 1) => assert.ok(Math.abs(a - b) < t, `${a} ≈ ${b}`);
beforeEach(() => resetKeyCache());

test("grow and contribFor agree; zero return is plain addition", () => {
  near(P.grow(1000, 100, 2026, 2036, () => 0), 2000);
  near(P.grow(1000, 0, 2026, 2027, () => 0.05), 1050);
  const r = () => 0.04, c = P.contribFor(10000, 100000, 2026, 2046, r);
  near(P.grow(10000, c, 2026, 2046, r), 100000, 0.5);
  assert.equal(P.contribFor(200000, 100000, 2026, 2046, r), 0);
});

test("rental: management and upkeep come off rent; the mortgage only until payoff; equity is value minus balance", () => {
  const r = P.rental({ rent_monthly: 2000, mgmt_pct: 8, upkeep_pct: 5, pi_monthly: 1200, escrow_monthly: 300, payoff: "2040-01", balance: 100000, value: 300000 });
  near(r.now_year, (2000 - 260 - 300 - 1200) * 12); near(r.free_year, (2000 - 260 - 300) * 12); assert.equal(r.equity, 200000);
  assert.equal(P.rental({}).known, false);
});

test("retirement: income offsets spending, pre-tax money is grossed up, Social Security gaps are bridged", () => {
  const s = P.merged({ retirement: { spend: 100000, retire_year: 2051, tax_rate: 20, withdrawal_rate: 4, contrib: 0, stock_real: 0, bond_real: 0, spread: 0, health_pre65: 0, health_medicare: 0 },
    rental: { rent_monthly: 1000, mgmt_pct: 0, upkeep_pct: 0, pi_monthly: 500, escrow_monthly: 0, payoff: "2040-01" },
    social_security: { you: 20000, you_start: 2053, spouse: 0, spouse_start: 2051 } });
  const r = P.retirement({ balance: 1000000, pretax_share: 0.5, contrib: 0, year: 2026, target: null }, s);
  near(r.rent_year, 12000);                                        // paid off before retirement
  near(r.gap_after_tax, 100000 - 20000 * (1 - 0.85 * 0.2) - 12000 * 0.8);
  near(r.eff_tax, 0.1, 1e-9);
  near(r.draw, r.gap_after_tax / 0.9);
  near(r.bridge, 20000 * (1 - 0.17) / 0.9 * 2);
  near(r.need, r.draw / 0.04 + r.bridge);
  near(r.cases.base.projected, 1000000);
  const off = P.retirement({ balance: 0, pretax_share: 0, contrib: 0, year: 2026, target: null }, P.merged({ social_security: { you: 50000, include: false } }));
  assert.equal(off.ss_full, 0);
});

test("retirement: Medicare-era health costs add to spending; marketplace years before 65 are bridged", () => {
  const base = { spend: 50000, retire_year: 2030, tax_rate: 0, withdrawal_rate: 5, contrib: 0, stock_real: 0, bond_real: 0, spread: 0, health_growth: 0 };
  const r = P.retirement({ balance: 0, pretax_share: 0, contrib: 0, year: 2026, target: null },
    P.merged({ retirement: { ...base, health_pre65: 15000, health_medicare: 5000, you_medicare: 2030, spouse_medicare: 2032 } }));
  near(r.health_year, 10000); near(r.gap_after_tax, 60000); near(r.health_bridge, 2 * 10000); near(r.need, 60000 / 0.05 + 20000);
  const g = P.retirement({ balance: 0, pretax_share: 0, contrib: 0, year: 2026, target: null },
    P.merged({ retirement: { ...base, health_pre65: 0, health_medicare: 5000, health_growth: 10 } }));
  near(g.health_year, 2 * 5000 * Math.pow(1.1, 4));
});

test("college: need is four years of growing cost; scenarios line up", () => {
  const c = { ...P.DEFAULTS.college, cost: 10000, growth_real: 0, years: 4, return_real: 0, spread: 0 };
  const p = P.college({ balance: 10000, contrib: 1000, year: 2026 }, c, { code: "XX", start: 2036 }, 50);
  near(p.need, 40000); near(p.pace.projected, 20000); near(p.stop.projected, 10000); near(p.stop.kids_pay, 30000);
  near(p.full.contrib, 3000, 0.01); near(p.partial.contrib, 1000, 0.01); near(p.partial.kids_pay, 20000); near(p.rotc.leftover, 20000);
});

test("API: goals inputs, settings validation and saved scenarios; viewers can't change them", async () => {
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
  const g = (await call("/api/goals")).data;
  assert.ok(g.retirement.balance > 0); assert.ok(g.retirement.pretax_share > 0 && g.retirement.pretax_share < 1);
  assert.equal(g.college.length, 3); assert.ok(g.college.every(c => c.accounts === 2 && c.balance > 0));
  assert.equal(g.settings.retirement.spend, 100000); assert.equal(g.settings.rental.rent_monthly, null);

  assert.equal((await call("/api/goals/rental", { method: "PUT", body: { rent_monthly: "abc" } })).status, 400);
  assert.equal((await call("/api/goals/rental", { method: "PUT", body: { payoff: "2051-13" } })).status, 400);
  assert.equal((await call("/api/goals/rental", { as: "viewer@example.com", method: "PUT", body: { rent_monthly: 1000 } })).status, 403);
  assert.equal((await call("/api/goals/rental", { method: "PUT", body: { rent_monthly: 1000, payoff: "2045-06" } })).status, 200);
  assert.equal((await call("/api/goals/rental", { method: "PUT", body: { mgmt_pct: 9 } })).status, 200);
  const r2 = (await call("/api/goals")).data.settings.rental;
  assert.equal(r2.rent_monthly, 1000); assert.equal(r2.mgmt_pct, 9); assert.equal(r2.payoff, "2045-06");      // sections merge

  assert.equal((await call("/api/scenarios", { method: "POST", body: { name: "", data: {} } })).status, 400);
  assert.equal((await call("/api/scenarios", { method: "POST", body: { name: "Retire at 60", data: { retire_year: 2046, spend: 90000 } } })).status, 200);
  const sc = (await call("/api/goals")).data.scenarios;
  assert.equal(sc[0].name, "Retire at 60"); assert.equal(sc[0].data.retire_year, 2046);
  assert.equal((await call("/api/scenarios/" + sc[0].id, { as: "viewer@example.com", method: "DELETE" })).status, 403);
  assert.equal((await call("/api/scenarios/" + sc[0].id, { method: "DELETE" })).status, 200);
});
