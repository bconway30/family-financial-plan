// Performance math checked against hand-worked examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { xirr, computePerf, combine, periodStart } from "../worker/perf.js";
import * as F from "../worker/perf.js";
import { weekdays } from "../worker/pricing.js";

const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol, `${a} ≈ ${b}`);

test("XIRR: $1,000 growing to $1,100 in a year is 10%; a mid-year deposit is weighted by time", () => {
  near(xirr([{ date: "2025-01-01", amount: -1000 }, { date: "2026-01-01", amount: 1100 }]), 0.10);
  // $1,000 at start, $1,000 added after half a year, $2,150 at the end: about 10% a year (1100 + 1000×1.0488 ≈ 2149)
  near(xirr([{ date: "2025-01-01", amount: -1000 }, { date: "2025-07-02", amount: -1000 }, { date: "2026-01-01", amount: 2150 }]), 0.1003, 1e-3);
  assert.equal(xirr([{ date: "2025-01-01", amount: -1000 }]), null);
});

test("periods", () => {
  assert.equal(periodStart("1M", "2026-12-18", "2026-01-01"), "2026-11-18");
  assert.equal(periodStart("YTD", "2026-12-18", "2026-01-01"), "2025-12-31");
  assert.equal(periodStart("1Y", "2026-12-18", "2023-01-01"), "2025-12-18");
  assert.equal(periodStart("ALL", "2026-12-18", "2023-01-01"), "2023-01-01");
});

test("contributions are separated from market gain; time-weighted return ignores the deposit; benchmark over the same dates", () => {
  // $10,000 → markets +10% → $1,000 deposit on day 3 → flat
  const values = [
    { date: "2026-12-01", value_cents: 1000000 }, { date: "2026-12-02", value_cents: 1100000 },
    { date: "2026-12-03", value_cents: 1200000 }, { date: "2026-12-04", value_cents: 1200000, estimated: 1 }];
  const flows = [{ date: "2026-12-03", cents: 100000, estimated: 1 }];
  const bench = d => ({ "2026-12-01": 100, "2026-12-04": 105 })[d] ?? null;
  const p = computePerf({ values, flows, period: "ALL", bench });
  assert.equal(p.added_cents, 100000);
  assert.equal(p.gain_cents, 100000);
  assert.equal(p.added_estimated_cents, 100000);
  assert.equal(p.end_estimated, true);
  near(p.twr, 0.10);
  near(p.benchmark.return, 0.05);
  assert.equal(p.annualized, false);
  assert.ok(p.personal_return > 0.09 && p.personal_return < 0.10, `money-weighted ${p.personal_return}`);
  assert.deepEqual(p.series[p.series.length - 1], ["2026-12-04", 1200000, 1100000]);
});

test("periods longer than a year are annualized", () => {
  const ds = weekdays("2024-12-31", "2026-12-31");
  const values = ds.map((d, i) => ({ date: d, value_cents: Math.round(1000000 * Math.pow(1.21, i / (ds.length - 1))) }));
  const p = computePerf({ values, flows: [], period: "ALL", bench: null });
  assert.equal(p.annualized, true);
  near(p.twr, 0.10, 2e-3);
  near(p.personal_return, 0.10, 2e-3);
  const y = computePerf({ values, flows: [], period: "1Y", bench: null });
  near(y.twr, 0.10, 2e-3);
});

test("combining accounts: one that starts later counts as money brought in, not market gain", () => {
  const a = { values: [{ date: "2026-12-01", value_cents: 1000 }, { date: "2026-12-02", value_cents: 1100 }, { date: "2026-12-03", value_cents: 1100 }], flows: [] };
  const b = { values: [{ date: "2026-12-02", value_cents: 5000 }, { date: "2026-12-03", value_cents: 5000 }], flows: [{ date: "2026-12-03", cents: 0 }] };
  const c = combine([a, b]);
  assert.deepEqual(c.values.map(v => v.value_cents), [1000, 6100, 6100]);
  const p = computePerf({ ...c, period: "ALL", bench: null });
  assert.equal(p.added_cents, 5000);
  assert.equal(p.gain_cents, 100);
  near(p.twr, 0.10);
});

test("data start: a first upload isn't read as money added; later new accounts still are", () => {
  const P = F;
  const v = (pairs) => pairs.map(([date, value_cents]) => ({ date, value_cents, estimated: 0 }));
  const early = { values: v([["2026-03-01", 40000], ["2026-12-10", 30000], ["2026-12-20", 30000]]), flows: [] };
  const big = { values: v([["2026-12-10", 700000], ["2026-12-20", 714000]]), flows: [] };
  const later = { values: v([["2026-12-15", 10000], ["2026-12-20", 10000]]), flows: [] };
  const start = P.dataStart([early, big, later]);
  assert.equal(start, "2026-12-10");
  const s = P.combine([early, big, later]);
  const r = P.computePerf({ values: s.values, flows: s.flows, period: "YTD", bench: null, floor: start });
  assert.equal(r.start, "2026-12-10"); assert.equal(r.limited, true);
  assert.equal(r.start_cents, 730000);
  assert.equal(r.added_cents, 10000, "only the account that started after the data start counts as money added");
  assert.equal(r.gain_cents, 14000);
  assert.ok(Math.abs(r.twr - (754000 / 740000 - 1)) < 1e-9);
  const all = P.computePerf({ values: s.values, flows: s.flows, period: "ALL", bench: null, floor: start });
  assert.equal(all.start, "2026-12-10"); assert.equal(all.limited, false);
});
