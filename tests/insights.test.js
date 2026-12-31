import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Say from "../public/insights.js";
import * as P from "../public/plan.js";
import { summarize } from "../worker/mix.js";

const T = "2026-12-28", ok = { connected: true, status: "ok", last_run: "2026-12-28T11:30:00Z", last_ok: "2026-12-28T11:30:00Z", accounts: [{ label: "Card A", good_through: "2026-12-27" }] };
const good = { accounts: { stale_prices: [], pending_contributions: 0 }, budget: { allowance_cents: 50000, week: { left: 100 }, uncategorized: 0 }, sync: ok,
  mix: { total_cents: 1, flags: [] }, all: { total_cents: 1, flags: [], unprofiled: [] }, today: T };

test("attention: empty when all is well; ordered by importance; viewers don't get editing jobs", () => {
  assert.deepEqual(Say.attention(good), []);
  const bad = { ...good, accounts: { stale_prices: [{ name: "Fund X", last_date: "2026-12-10" }], pending_contributions: 2 },
    budget: { allowance_cents: 50000, week: { left: -4200 }, uncategorized: 1 }, sync: { ...ok, accounts: [{ label: "Card A", good_through: "2026-12-20" }] },
    mix: { total_cents: 1, flags: ["Stocks are 50%, target 70% (under by 20 points)"] }, all: { total_cents: 1, flags: ["12% has no fund profile yet, so the mix is incomplete"], unprofiled: ["A", "B"] } };
  const t = Say.attention(bad);
  assert.deepEqual(t.map(x => x.text), ["Card A hasn't updated since Dec 20", "Fund X has had no new price since Dec 10", "This week's spending is $42 over your allowance",
    "1 transaction to categorize", "2 estimated contributions to confirm", "Retirement: Stocks are 50%, target 70% (under by 20 points)", "2 funds need profiles (what they hold)"]);
  assert.ok(t.every(x => x.href.startsWith("#")));
  assert.equal(Say.attention({ ...bad, canEdit: false }).length, 4);
  assert.deepEqual(Say.attention({ today: T }), []);                                    // nothing loaded: no crash
  assert.match(Say.attention({ ...good, sync: { ...ok, last_run: "2026-12-25T11:30:00Z" } })[0].text, /hasn't run since Dec 25/);
  assert.match(Say.attention({ ...good, sync: { ...ok, status: "partial" } })[0].text, /had a problem/);
  const failed = { ...ok, status: "error", last_run: "2026-12-28T14:49:00Z", accounts: [{ label: "Card A", good_through: "2026-12-20" }] };
  assert.deepEqual(Say.attention({ ...good, sync: failed }).map(x => x.text), ["The last bank sync failed (Dec 28)"]);
  assert.match(Say.freshness({ ...failed, accounts: [] }, null, T, t => "Dec 28, 1:30 AM").text, /the last sync failed, so this is as of Dec 28, 1:30 AM/);
  assert.deepEqual(Say.attention({ ...good, sync: { connected: false, status: "never", accounts: [] } }), []);
});

const R = (f, low, x = {}) => ({ retire: 2051, years: 24, contrib: 20000, cases: { base: { funded: f, contrib_needed: 31234 }, low: { funded: low } }, ...x });
test("goal headlines match the numbers behind them", () => {
  assert.equal(Say.retirementHeadline(R(1.08, 0.84)).lead, "You're on track to retire in January 2051, with about 8% to spare.");
  assert.match(Say.retirementHeadline(R(1.08, 0.84)).more, /about 84% of what you need/);
  assert.match(Say.retirementHeadline(R(1.4, 1.1)).more, /holds even if/);
  const s = Say.retirementHeadline(R(0.88, 0.7));
  assert.equal(s.ok, false); assert.match(s.lead, /about 12% short/); assert.match(s.more, /\$12,000 more a year/);
  assert.match(Say.retirementHeadline(R(0.998, 0.8)).lead, /right at/); assert.equal(Say.retirementHeadline(R(0.998, 0.8)).ok, false);
  assert.match(Say.retirementHeadline(R(1.08, 0.84), true).lead, /^With these changes, you'd be/);
  // The suggested saving really closes the gap in the plan itself.
  const set = c => P.merged({ retirement: { retire_year: 2051, contrib: c } }), inp = { balance: 200000, pretax_share: 0.5, now: 2027, target: null };
  const r = P.retirement(inp, set(10000)), extra = +Say.retirementHeadline(r).more.match(/\$([\d,]+)/)[1].replace(/,/g, "");
  assert.ok(r.cases.base.funded < 1); assert.ok(P.retirement(inp, set(10000 + extra)).cases.base.funded >= 1);
  const c = P.college({ balance: 10000, contrib: 500, now: 2027 }, P.DEFAULTS.college, { code: "XX", start: 2037 });
  assert.match(Say.collegeHeadline(c).lead, new RegExp(`cover ${Math.round(c.pace.funded * 100)}% of in.state tuition`)); assert.match(Say.collegeHeadline(c).more, /instead of \$500/);
});

test("freshness: time of the last good sync, and a warning when an account or the sync is behind", () => {
  const w = t => "at " + t.slice(0, 10);
  assert.match(Say.freshness(ok, "2026-12-26", T, w).text, /^As of at 2026-12-28\. Pending purchases aren't counted/);
  const l = Say.freshness({ ...ok, accounts: [{ label: "Card A", good_through: "2026-12-20" }] }, null, T, w);
  assert.ok(l.warn); assert.match(l.text, /May be too high: Card A hasn't updated since Dec 20/);
  assert.ok(Say.freshness({ ...ok, last_ok: "2026-12-24T11:00:00Z" }, null, T, w).warn);
  assert.match(Say.freshness({ connected: false }, "2026-12-24", T, w).text, /Latest transaction Dec 24/);
});

test("mix: money without a fund profile isn't reported as missing stocks", () => {
  const m = (stocks, unknown) => summarize({ total: 100, stocks, bonds: 100 - stocks - unknown, cash: 0, unknown, regions: { us: 0, europe: 0, dev_apac: 0, em_asia: 0, other: 0 }, regionUnknown: 0,
    china: 0, employer: 0, bySecurity: new Map(), unprofiled: new Map() }, { stocks: 70, bonds_cash: 30, us_share: 65, band: 5 }).flags.filter(f => f.startsWith("Stocks"));
  assert.equal(m(0, 100).length, 0); assert.equal(m(50, 0).length, 1); assert.equal(m(40, 20).length, 1); assert.equal(m(80, 10).length, 1);
});

test("colors: status text and bars are readable on cards in light and dark", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8"), roots = [...css.matchAll(/:root\{([^}]+)\}/g)].map(m => Object.fromEntries([...m[1].matchAll(/--([\w]+):(#\w+)/g)].map(x => [x[1], x[2]])));
  const lum = h => { const x = h.length === 4 ? [...h.slice(1)].map(c => c + c) : h.slice(1).match(/../g); const [r, g, b] = x.map(v => { v = parseInt(v, 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  assert.equal(roots.length, 2);
  for (const c of roots) { for (const k of ["ink", "muted", "brand", "bad", "good", "warn"]) for (const bg of ["card", "bg"]) assert.ok(ratio(c[k], c[bg]) >= 4.5, `${k} on ${bg}: ${ratio(c[k], c[bg]).toFixed(2)}`);
    for (const k of ["accent", "warnfill"]) assert.ok(ratio(c[k], c.bg) >= 3, `${k} bar: ${ratio(c[k], c.bg).toFixed(2)}`); }
});

test("performance sentence and terms", async () => {
  const p = (twr, b, x = {}) => ({ twr, annualized: false, blend: { return: b, weights: { us: 45, intl: 5, bonds: 50, cash: 0 } }, ...x });
  assert.equal(Say.versusBlend(p(0.062, 0.05)), "Your investments did 1.2 points better than index funds in your current mix (45% US stocks, 5% international stocks and 50% bonds).");
  assert.match(Say.versusBlend(p(0.03, 0.05, { annualized: true })), /2\.0 points a year worse than/); assert.match(Say.versusBlend(p(0.051, 0.05)), /about the same as/);
  assert.equal(Say.versusBlend({ twr: 0.1 }), null);
  const { TERMS } = await import("../public/terms.js"), app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const used = [...app.matchAll(/term\("?[^()]*?, "(\w+)"\)/g)].map(m => m[1]);
  for (const k of used) assert.ok(TERMS[k], "explains " + k);
  for (const k of Object.keys(TERMS)) assert.ok(used.includes(k), k + " is used");
});
