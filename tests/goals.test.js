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

const inp = o => ({ balance: 0, pretax_share: 0, contrib: 0, now: 2026, target: null, ...o });
const flat = { contrib: 0, stock_real: 0, bond_real: 0, spread: 0, health_growth: 0 };
test("retirement: level costs need exactly cost / withdrawal rate; pre-tax money is grossed up", () => {
  const s = P.merged({ retirement: { ...flat, spend: 100000, retire_year: 2051, tax_rate: 20, withdrawal_rate: 4, health_pre65: 0, health_medicare: 0 },
    rental: { rent_monthly: 1000, mgmt_pct: 0, upkeep_pct: 0, pi_monthly: 500, escrow_monthly: 0, payoff: "2040-01" }, social_security: { you: 20000, you_start: 2051 } });
  const r = P.retirement(inp({ balance: 1000000, pretax_share: 0.5 }), s);
  near(r.rent_after_tax, 9600);                                     // mortgage paid off before retirement
  near(r.gap_after_tax, 100000 - 20000 * (1 - 0.85 * 0.2) - 9600); near(r.eff_tax, 0.1, 1e-9);
  near(r.need, r.gap_after_tax / 0.9 / 0.04); near(r.level_need, r.need); near(r.cases.base.projected, 1000000);
  for (const wr of [3, 4, 5.5]) { const i = P.impliedReturn(wr / 100); let v = 0; for (let k = 0; k < 30; k++) v += Math.pow(1 + i, -k); near(v, 100 / wr, 1e-6); }
  assert.equal(P.retirement(inp(), P.merged({ social_security: { you: 50000, include: false } })).ss_full, 0);
});

test("retirement: each complication adds its own cost, and the parts add up", () => {
  const base = { ...flat, spend: 50000, retire_year: 2030, tax_rate: 0, withdrawal_rate: 100 / 30, health_pre65: 0, health_medicare: 0 };   // 1/30: no discounting
  const run = (ret, rest = {}) => P.retirement(inp(), P.merged({ retirement: { ...base, ...ret }, ...rest }));
  near(run({}).need, 1500000);
  const h = run({ health_medicare: 5000, health_pre65: 15000, you_medicare: 2030, spouse_medicare: 2032 });
  near(h.health_bridge, 2 * 10000); near(h.need, 60000 * 30 + 20000);
  const g = run({ health_medicare: 5000, health_growth: 2 });       // keeps rising through retirement
  let want = 0; for (let y = 2030; y < 2060; y++) want += 50000 + 10000 * Math.pow(1.02, y - 2026);
  near(g.need, want); assert.ok(g.health_growth_adds > 0);
  near(run({}, { social_security: { you: 20000, you_start: 2033 } }).ss_bridge, 3 * 20000);
  const m = run({}, { rental: { rent_monthly: 1000, mgmt_pct: 0, upkeep_pct: 0, pi_monthly: 700, payoff: "2031-06" } });
  near(m.mortgage_adds, 700 * 18);                                  // all of 2030 and six months of 2031
  const all = run({ health_medicare: 5000, health_pre65: 15000, spouse_medicare: 2032, health_growth: 2 },
    { social_security: { you: 20000, you_start: 2033 }, rental: { rent_monthly: 1000, pi_monthly: 700, payoff: "2031-06" } });
  near(all.level_need + all.health_growth_adds + all.ss_bridge + all.health_bridge + all.mortgage_adds, all.need, 0.01);
  near(run({}, { social_security: { you: 90000, you_start: 2031 } }).need, 50000);   // surplus income never makes the need negative
});

test("retirement: matches a separately written Python model for an invented household; grows from the mix held", () => {
  const T = { start_year: 2026, stocks_start: 80, end_year: 2046, stocks_end: 40 };
  const s = P.merged({ retirement: { spend: 80000, retire_year: 2046, contrib: 15000, you_medicare: 2046, spouse_medicare: 2048 },
    rental: { rent_monthly: 2000, upkeep_pct: 10, pi_monthly: 900, escrow_monthly: 400, payoff: "2047-06" }, social_security: { you: 30000, you_start: 2049, spouse: 18000, spouse_start: 2051 } });
  const i = { balance: 300000, pretax_share: 0.6, contrib: 0, target: T }, r = P.retirement({ ...i, now: P.yearFrac("2026-07-01"), stocks_now: 0.55 }, s);
  near(r.need, 1670513, 2); near(r.cases.base.projected, 1006002, 2); near(r.projected_at_target, 1037996, 2);
  const over = P.retirement({ ...i, now: 2027, stocks_now: 0.95 }, s), at = P.retirement({ ...i, now: 2027, stocks_now: null }, s);
  near(over.cases.base.projected, at.cases.base.projected, 0.01);   // holding more stock than planned isn't rewarded
  const f = d => P.retirement({ ...i, now: P.yearFrac(d), stocks_now: 0.55 }, s).cases.base.funded;
  assert.ok(Math.abs(f("2026-12-31") - f("2027-01-01")) < 0.001, "no drop overnight on January 1");
});

test("college: need is the years of growing cost; scenarios line up; timed to the fall", () => {
  const c = { ...P.DEFAULTS.college, cost: 10000, growth_real: 0, years: 4, return_real: 0, spread: 0 }, y = 10 + P.FALL;
  const p = P.college({ balance: 10000, contrib: 1000, now: 2026 }, c, { code: "XX", start: 2036 }, 50);
  near(p.need, 40000); near(p.pace.projected, 10000 + 1000 * y); near(p.stop.projected, 10000); near(p.stop.kids_pay, 30000);
  near(p.full.contrib, 30000 / y, 0.01); near(p.partial.contrib, 10000 / y, 0.01); near(p.partial.kids_pay, 20000); assert.equal(p.years, 4);
  const e = P.college({ balance: 0, contrib: 0, now: 2026 }, { ...c, growth_real: 2 }, { start: 2036 });
  near(e.per_year[0], 10000 * Math.pow(1.02, y)); near(e.per_year[1] / e.per_year[0], 1.02, 1e-9);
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
  assert.equal(g.retirement.stocks_now, null, "sample funds have no profiles, so growth follows the target");
  assert.ok(g.now >= g.year && g.now < g.year + 1);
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
