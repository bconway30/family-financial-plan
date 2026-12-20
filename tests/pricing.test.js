// Pricing: source parsing, feed matching, valuation rules, and a full nightly run against fake sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../worker/pricing.js";
import { run } from "../scripts/nightly.mjs";
import { validate, commit } from "../worker/importer.js";
import { listAccounts, accountDetail, pricing } from "../worker/accounts.js";
import { samplePayload } from "../worker/sample.js";
import { makeEnv } from "./helpers.js";

test("feeds are matched from ticker, TSP fund name, NY fund list and Virginia portfolio year", () => {
  assert.equal(P.autoFeed({ ticker: "FXAIX", name: "x" }, "Fidelity").feed, "FXAIX");
  assert.equal(P.autoFeed({ name: "C Fund" }, "Thrift Savings Plan").feed, "TSP:C Fund");
  assert.equal(P.autoFeed({ name: "L 2050 Fund" }, "Thrift Savings Plan").feed, "TSP:L 2050");
  assert.equal(P.autoFeed({ name: "L Income Fund" }, "Thrift Savings Plan").feed, "TSP:L Income");
  assert.equal(P.autoFeed({ name: "L 2050" }, "Thrift Savings Plan").feed, "TSP:L 2050");
  assert.equal(P.autoFeed({ name: "C Fund (Common Stock)" }, "Thrift Savings Plan").feed, "TSP:C Fund");
  assert.equal(P.autoFeed({ name: "Cash" }, "Thrift Savings Plan").feed, null);
  assert.equal(P.defaultProxy("TRP retirement 2050 TR-E"), "TRRMX");
  const ny = [{ fundId: 1003045, fundName: "Target Enrollment 2026 Portfolio" }, { fundId: 1003050, fundName: "Target Enrollment 2034/2035 Portfolio" }];
  assert.equal(P.autoFeed({ name: "Target Enrollment 2034/2035 Portfolio" }, "NY 529 (NYSaves)", ny).feed, "NY529:1003050");
  assert.equal(P.autoFeed({ name: "Target Enrollment 2036 Portfolio" }, "Virginia 529 (Invest529)").feed, "VA529:2036");
  assert.equal(P.autoFeed({ name: "Retirement 2050 Trust (CIT)" }, "T. Rowe Price").feed, null);
  assert.equal(P.defaultProxy("Retirement 2050 Trust (CIT)"), "TRRMX");
  assert.ok(P.validFeed("TSP:C Fund") && P.validFeed("NY529:1003045") && P.validFeed("VA529:2036") && P.validFeed("FXAIX"));
  assert.ok(!P.validFeed("https://evil.example") && !P.validFeed("VA529:../x"));
});

test("source parsers", () => {
  const csv = "Date,L Income,L 2050,G Fund,C Fund\n2026-12-18,30.8,44.56,20.48,118.11\n2026-12-17,30.7,44.21,20.48,116.41\n2022-09-30,22,25,17,50\n";
  const t = P.parseTspCsv(csv, ["TSP:C Fund", "TSP:L 2050", "TSP:Nope"], "2026-01-01");
  assert.deepEqual(t["TSP:C Fund"], [{ date: "2026-12-18", close: 118.11, adj: 118.11 }, { date: "2026-12-17", close: 116.41, adj: 116.41 }]);
  assert.equal(t["TSP:Nope"], undefined);
  const va = '<h3>Historical Prices</h3><table><tbody><tr> <td>12/17/2026</td> <td>&#36;83.41</td> </tr><tr> <td>12/16/2026</td> <td>&#36;1,080.94</td> </tr></tbody></table>';
  assert.deepEqual(P.parseVaPage(va).map(r => [r.date, r.close]), [["2026-12-17", 83.41], ["2026-12-16", 1080.94]]);
  assert.deepEqual(P.parseNy({ perf: { price: 15.62, priceDate: "2026-12-18T05:00:00.000Z" } }), [{ date: "2026-12-18", close: 15.62, adj: 15.62 }]);
  assert.deepEqual(P.parseNy({}), []);
  assert.deepEqual(P.parseTiingo([{ date: "2026-12-18T00:00:00.000Z", close: 253.47, adjClose: 250 }]), [{ date: "2026-12-18", close: 253.47, adj: 250 }]);
});

test("valuation: own feed, proxy, interest, flat, contributions after the upload, unvested left out", () => {
  const prices = new Map([
    ["FXAIX", [{ date: "2026-11-30", close: 200, adj: 100 }, { date: "2026-12-04", close: 210, adj: 110 }]],
    ["TRRMX", [{ date: "2026-11-27", close: 20, adj: 20 }, { date: "2026-12-04", close: 22, adj: 22 }]],
    ["NY529:1", [{ date: "2026-12-04", close: 16, adj: 16 }]],
  ]);
  const lookup = P.makeLookup(prices);
  const snaps = [{ as_of: "2026-11-30", holdings: [
    { units: 10, unit_value: 200, market_value_cents: 200000, vested: 1, feed_symbol: "FXAIX" },      // +10% (adj)
    { units: 100, unit_value: 10, market_value_cents: 100000, vested: 1, proxy: "TRRMX" },             // +10% via proxy (Nov 27 price within 7 days)
    { units: 50, unit_value: 15, market_value_cents: 75000, vested: 1, feed_symbol: "NY529:1" },       // feed starts later: units × price
    { units: 10000, unit_value: 1, market_value_cents: 1000000, vested: 1, interest_rate: 0.0365 },    // 0.0365 × 4/365
    { units: 5, unit_value: 10, market_value_cents: 5000, vested: 1 },                                  // flat
    { units: 9, unit_value: 100, market_value_cents: 90000, vested: 0, feed_symbol: "FXAIX" },         // unvested: ignored
  ] }];
  const flows = [{ date: "2026-11-30", type: "Employee payroll", amount_cents: 999 }, { date: "2026-12-02", type: "Employee payroll", amount_cents: 5000 },
    { date: "2026-12-03", type: "Withdrawal", amount_cents: 1000 }];
  const [d0, d1] = P.valueAccount(snaps, flows, ["2026-11-30", "2026-12-04"], lookup);
  assert.deepEqual(d0, { date: "2026-11-30", value_cents: 1380000, estimated: 0, snapshot_date: "2026-11-30" });
  assert.equal(d1.estimated, 1);
  assert.equal(d1.value_cents, Math.round(220000 + 110000 + 80000 + 1000000 * (1 + 0.0365 * 4 / 365) + 5000 + 5000 - 1000));
  assert.deepEqual(P.weekdays("2026-12-18", "2026-12-22"), ["2026-12-18", "2026-12-21", "2026-12-22"]);
  assert.equal(lookup("FXAIX", "2026-12-10").date, "2026-12-04");          // within 7 days
  assert.equal(lookup("FXAIX", "2026-12-30"), null);                       // too stale
});

// A D1-like query function on the test database (what the D1 HTTP API gives the job).
const qFor = env => async (sql, params = []) => env.DB.raw.prepare(sql).all(...params);

function fakeSources(today) {
  const calls = [];
  const series = (from, base, growth) => P.weekdays(from, today).map(d => {
    const i = P.daysBetween("2022-01-03", d), v = +(base * (1 + growth * i)).toFixed(4);   // depends on the date only
    return { date: d, close: v, adj: v };
  });
  return { calls, sources: {
    tiingo: async (t, from) => { calls.push("tiingo:" + t); return t === "SWISX" ? [] : series(from, 50, 0.0002); },
    tsp: async (syms, from) => { calls.push("tsp"); return Object.fromEntries(syms.map(s => [s, series(from, 20, 0.0001)])); },
    nyFunds: async () => { calls.push("nyFunds"); return [{ fundId: 1003050, fundName: "Target Enrollment 2034/2035 Portfolio" }, { fundId: 1003052, fundName: "Target Enrollment 2036/2037 Portfolio" }]; },
    ny: async id => { calls.push("ny:" + id); return [{ date: today, close: 16, adj: 16 }]; },
    va: async slug => { calls.push("va:" + slug); if (slug === "2036") throw new Error("404"); return [{ date: today, close: 22, adj: 22 }]; },
  } };
}

test("nightly run: maps feeds, stores prices, writes a value per account per weekday, logs problems, and is repeatable", async () => {
  const env = makeEnv(), q = qFor(env), today = "2026-12-18";
  const v = validate(samplePayload(), [], "2026-12-31");
  await commit(env, v, { source: "sample", by: "test" });
  const { sources, calls } = fakeSources(today);
  const r = await run({ q, sources, today, from: null, log: () => {} });
  assert.equal(r.status, "partial");                                           // SWISX empty, VA 2037 404, EXMPL placeholder
  assert.ok(r.summary.problems.some(p => p.startsWith("SWISX")) && r.summary.problems.some(p => p.startsWith("VA529:2036")) && r.summary.problems.some(p => p.startsWith("EXMPL")));
  assert.ok(calls.includes("tiingo:TRRMX"), "proxy for the 2050 Trust is priced");
  assert.equal(calls.filter(c => c === "tsp").length, 1, "one TSP download for all TSP funds");

  const feeds = Object.fromEntries((await q("SELECT name, feed_symbol, proxy_ticker FROM securities")).map(s => [s.name, [s.feed_symbol, s.proxy_ticker]]));
  assert.deepEqual(feeds["C Fund"], ["TSP:C Fund", null]);
  assert.deepEqual(feeds["L 2050 Fund"], ["TSP:L 2050", null]);
  assert.deepEqual(feeds["Target Enrollment 2034/2035 Portfolio"], ["NY529:1003050", null]);
  assert.deepEqual(feeds["Target Enrollment 2033 Portfolio"], ["VA529:2033", null]);
  assert.deepEqual(feeds["Retirement 2050 Trust (CIT)"], [null, "TRRMX"]);

  const days = P.weekdays("2026-09-30", today).length;                         // sample uploads: Sep 30, Oct 31 (Sat), Nov 30
  const n = (await q("SELECT COUNT(*) AS n FROM daily_values"))[0].n;
  assert.ok(n >= 18 * (days - 1) && n <= 18 * (days + 6), `daily values: ${n}`);
  const onSnap = (await q("SELECT estimated FROM daily_values dv JOIN accounts a ON a.id = dv.account_id WHERE a.label = 'Brendan Schwab Roth IRA' AND dv.date = '2026-11-30'"))[0];
  assert.equal(onSnap.estimated, 0);

  const list = await listAccounts(env);
  assert.ok(list.accounts.every(a => a.as_of === today && a.estimated), "accounts show the latest daily value, marked estimated");
  const d = await accountDetail(env, list.accounts[0].id);
  assert.ok(d.daily.length > 50 && d.daily.length < 70);
  const panel = await pricing(env);
  assert.equal(panel.runs[0].status, "partial");

  const before = (await q("SELECT SUM(value_cents) AS s FROM daily_values"))[0].s;
  await run({ q, sources: fakeSources(today).sources, today, from: null, log: () => {} });   // nightly: last 14 days only
  assert.equal((await q("SELECT SUM(value_cents) AS s FROM daily_values"))[0].s, before);
  assert.equal((await q("SELECT COUNT(*) AS n FROM job_runs"))[0].n, 2);
});

test("a new upload clears that account's later daily values until the next run", async () => {
  const env = makeEnv(), q = qFor(env), today = "2026-12-18";
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  await run({ q, sources: fakeSources(today).sources, today, from: "2026-11-01", log: () => {} });
  const acct = (await q("SELECT id FROM accounts WHERE label = 'Brendan Schwab Roth IRA'"))[0].id;
  const existing = (await q("SELECT label, provider, account_type FROM accounts"));
  const p = { holdings: [{ _row: 2, account: "Brendan Schwab Roth IRA", as_of: "2026-12-10", name: "Schwab S&P 500 Index", ticker: "SWPPX", units: 600, unit_value: 18 }] };
  await commit(env, validate(p, existing, "2026-12-31"), { by: "test" });
  assert.equal((await q("SELECT COUNT(*) AS n FROM daily_values WHERE account_id = ? AND date >= '2026-12-10'", [acct]))[0].n, 0);
  assert.ok((await q("SELECT COUNT(*) AS n FROM daily_values WHERE account_id = ? AND date < '2026-12-10'", [acct]))[0].n > 0);
  const a = (await listAccounts(env)).accounts.find(x => x.id === acct);
  assert.deepEqual([a.as_of, a.value_cents, a.estimated], ["2026-12-10", 1080000, false]);
});

test("without --from, the job goes back as far as the oldest upload that has no values yet", async () => {
  const env = makeEnv(), q = qFor(env), today = "2026-12-18";
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  await run({ q, sources: fakeSources(today).sources, today, from: null, log: () => {} });
  assert.equal((await q("SELECT MIN(date) AS d FROM daily_values"))[0].d, "2026-09-30");
});

test("write savings: re-uploading the same workbook writes nothing; one changed holding rewrites one snapshot; a repeat nightly run writes nothing", async () => {
  const env = makeEnv(), q = qFor(env), today = "2026-12-18";
  const payload = samplePayload();
  const first = await commit(env, validate(payload, [], "2026-12-31"), { source: "sample", by: "test" });
  assert.equal(first.snapshotsWritten, 54);
  const existing = await q("SELECT label, provider, account_type FROM accounts");
  const again = await commit(env, validate(payload, existing, "2026-12-31"), { by: "test" });
  assert.deepEqual(again, { snapshotsWritten: 0, holdingsWritten: 0, flowsWritten: 0, accountsWritten: 0 });

  const r1 = await run({ q, sources: fakeSources(today).sources, today, from: null, log: () => {} });
  assert.ok(r1.summary.values > 900 && r1.summary.values < 1300, `first run values: ${r1.summary.values}`);
  const r2 = await run({ q, sources: fakeSources(today).sources, today, from: null, log: () => {} });
  assert.equal(r2.summary.values, 0);
  assert.equal(r2.summary.prices, 0);
  assert.ok(r2.summary.pricesFetched > 0);

  const edited = structuredClone(payload);
  edited.holdings.find(h => h.account === "Brendan Schwab Roth IRA" && h.as_of === "2026-11-30" && h.ticker === "SWPPX").units = 530;
  const one = await commit(env, validate(edited, existing, "2026-12-31"), { by: "test" });
  assert.equal(one.snapshotsWritten, 1);
  assert.equal(one.holdingsWritten, 2);
  const r3 = await run({ q, sources: fakeSources(today).sources, today, from: null, log: () => {} });
  assert.ok(r3.summary.values > 0 && r3.summary.values <= 20, `values rewritten after one edit: ${r3.summary.values}`);
  const earliest = (await q("SELECT MIN(date) AS d FROM prices"))[0].d;
  assert.ok(earliest >= "2026-09-20", `prices start near the first upload, not 2022: ${earliest}`);
});

test("nightly stores performance for the household, each goal and each account; a repeat run writes none", async () => {
  const env = makeEnv(), q = qFor(env), today = "2026-12-18";
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  const { sources, calls } = fakeSources(today);
  const r = await run({ q, sources, today, from: null, log: () => {} });
  assert.ok(calls.includes("tiingo:SPY"), "benchmark priced");
  const n = (await q("SELECT COUNT(*) AS n FROM perf_cache"))[0].n;
  assert.equal(n, (1 + 6 + 18) * 5);
  assert.equal(r.summary.perf, n);
  const { performance } = await import("../worker/accounts.js");
  const ytd = await performance(env, "YTD");
  assert.equal(ytd.goals.length, 6);
  assert.ok(ytd.all.series.length > 10 && ytd.all.added_cents > 0);
  assert.equal(ytd.goals.find(g => g.goal === "Retirement").series, undefined);
  // Internal transfers (RSU sale -> brokerage) cancel out inside the household and the goal.
  const gi = ytd.goals.find(g => g.goal === "General investing");
  const flows = await q("SELECT type, amount_cents FROM cash_flows f JOIN accounts a ON a.id = f.account_id WHERE a.goal = 'General investing'");
  const external = flows.filter(f => !f.type.startsWith("Transfer")).reduce((t, f) => t + f.amount_cents, 0);
  assert.equal(gi.added_cents, external);
  const again = await run({ q, sources: fakeSources(today).sources, today, from: null, log: () => {} });
  assert.equal(again.summary.perf, 0);
});
