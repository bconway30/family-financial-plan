// Payday schedules, estimated contributions and the Contributions screen's API.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../worker/index.js";
import { resetKeyCache } from "../worker/access.js";
import { dueDates, generateEstimates, easternToday } from "../worker/schedules.js";
import { validate, commit } from "../worker/importer.js";
import { samplePayload } from "../worker/sample.js";
import { run } from "../scripts/nightly.mjs";
import { makeAccess, makeEnv, ADMIN } from "./helpers.js";

const SITE = "https://family-financial-plan-preview.example.workers.dev";
beforeEach(() => resetKeyCache());

test("due dates: every 2 weeks, monthly and twice a month, weekends moved to Friday", () => {
  assert.deepEqual(dueDates({ frequency: "Every 2 weeks", first_date: "2026-11-06" }, "2026-11-30", "2026-12-31"), ["2026-12-04", "2026-12-18"]);
  assert.deepEqual(dueDates({ frequency: "Weekly", first_date: "2026-12-04" }, "2026-12-03", "2026-12-18"), ["2026-12-04", "2026-12-11", "2026-12-18"]);
  assert.deepEqual(dueDates({ frequency: "Monthly", first_date: "2026-01-31" }, "2026-01-31", "2026-04-30"), ["2026-02-27", "2026-03-31", "2026-04-30"]);
  assert.deepEqual(dueDates({ frequency: "Twice a month (15th and last day)", first_date: "2026-11-01" }, "2026-10-31", "2026-11-30"), ["2026-11-13", "2026-11-30"]);
  assert.deepEqual(dueDates({ frequency: "Every 2 weeks", first_date: "2027-01-01" }, "2026-01-01", "2026-12-31"), []);
});

async function setup() {
  const access = await makeAccess(), env = makeEnv();
  await env.DB.prepare("INSERT INTO users (email, role) VALUES ('viewer@example.com', 'viewer')").run();
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });   // latest uploads: 2026-11-30
  const call = async (path, { as = ADMIN, method = "GET", body } = {}) => {
    const h = { "cf-access-jwt-assertion": await access.sign({ email: as }) };
    if (method !== "GET") { h["content-type"] = "application/json"; h.origin = SITE; }
    const res = await handle(new Request(SITE + path, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), env, { fetcher: access.fetcher });
    return { status: res.status, data: await res.json() };
  };
  const acct = label => env.DB.raw.prepare("SELECT id FROM accounts WHERE label = ?").get(label).id;
  return { env, call, acct };
}

test("a schedule turns paydays after the latest upload into estimates; confirm, edit and dismiss work and dismissed ones stay gone", async () => {
  const { env, call, acct } = await setup();
  const rowe = acct("Brendan T. Rowe Price 401(k)");
  const bad = await call("/api/schedules", { method: "POST", body: { account_id: rowe, frequency: "Every 2 weeks", first_date: "2026-11-06" } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.message, /at least one amount/);
  assert.equal((await call("/api/schedules", { method: "POST", body: { account_id: rowe, frequency: "Every 2 weeks", first_date: "2022-10-07", employee: "900", employer: "450.50" } })).status, 200);

  const expected = dueDates({ frequency: "Every 2 weeks", first_date: "2022-10-07" }, "2026-11-30", easternToday());
  const v = (await call("/api/contributions")).data;
  assert.equal(v.pending.length, expected.length * 2, "employee + employer for each payday after Nov 30 only");
  assert.ok(v.pending.every(p => p.date > "2026-11-30"));
  assert.equal((await call("/api/accounts")).data.pending_contributions, expected.length * 2);
  if (!expected.length) return;

  const [mine, employer] = v.pending.filter(p => p.date === expected[0]).sort((a, b) => a.type.localeCompare(b.type)).reverse();
  assert.equal((await call("/api/contributions/" + mine.id, { method: "PUT", body: { amount: "925.00" } })).status, 200);
  assert.equal((await call("/api/contributions/" + employer.id, { method: "DELETE" })).status, 200);
  const after = (await call("/api/contributions")).data;
  assert.equal(after.pending.length, expected.length * 2 - 2, "dismissed estimate is not regenerated");
  assert.ok(after.recent.some(r => r.id === mine.id && r.amount_cents === 92500));
  const row = env.DB.raw.prepare("SELECT status FROM cash_flows WHERE id = ?").get(mine.id);
  assert.equal(row.status, "confirmed");
});

test("adding a one-time contribution; future dates and viewers are refused", async () => {
  const { call, acct } = await setup();
  const ny = acct("BC NY 529");
  assert.equal((await call("/api/contributions", { method: "POST", body: { account_id: ny, date: "2026-12-01", type: "One-time deposit", amount: "$250", notes: "Birthday" } })).status, 200);
  assert.ok((await call("/api/contributions")).data.recent.some(r => r.label === "BC NY 529" && r.amount_cents === 25000 && r.notes === "Birthday"));
  const future = await call("/api/contributions", { method: "POST", body: { account_id: ny, date: "2099-01-01", type: "One-time deposit", amount: 1 } });
  assert.equal(future.status, 400);
  assert.equal((await call("/api/contributions", { as: "viewer@example.com", method: "POST", body: { account_id: ny, date: "2026-12-01", type: "One-time deposit", amount: 1 } })).status, 403);
  assert.equal((await call("/api/schedules", { as: "viewer@example.com", method: "POST", body: {} })).status, 403);
  assert.equal((await call("/api/contributions", { as: "viewer@example.com" })).status, 200);
});

test("estimated contributions count in the daily values after the latest upload", async () => {
  const { env, acct } = await setup();
  const q = async (sql, params = []) => env.DB.raw.prepare(sql).all(...params);
  const flat = { tiingo: async () => [], tsp: async () => ({}), nyFunds: async () => [], ny: async () => [], va: async () => [] };
  const rowe = acct("Brendan T. Rowe Price 401(k)"), today = "2026-12-18";
  await run({ q, sources: flat, today, from: "2026-11-30", log: () => {} });
  const before = (await q("SELECT value_cents FROM daily_values WHERE account_id = ? AND date = ?", [rowe, today]))[0].value_cents;
  await q(`INSERT INTO payday_schedules (account_id, frequency, first_date, employee_cents, employer_cents) VALUES (?, 'Every 2 weeks', '2026-11-06', 90000, 45000)`, [rowe]);
  const made = await generateEstimates(q, today);
  assert.equal(made, 4);                                                                          // Dec 4 and Dec 18, two rows each
  await run({ q, sources: flat, today, from: "2026-11-30", log: () => {} });
  const after = (await q("SELECT value_cents, estimated FROM daily_values WHERE account_id = ? AND date = ?", [rowe, today]))[0];
  assert.equal(after.value_cents - before, 2 * (90000 + 45000));
  assert.equal(after.estimated, 1);
});
