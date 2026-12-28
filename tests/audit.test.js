// The December 2026 audit: one test per problem found. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import * as B from "../public/budget-math.js";
import * as BG from "../worker/budget.js";
import * as V from "../worker/pricing.js";
import * as SC from "../worker/schedules.js";
import { goalsData } from "../worker/goals.js";
import { listAccounts } from "../worker/accounts.js";
import { validate, commit, describe } from "../worker/importer.js";
import { samplePayload } from "../worker/sample.js";
import { runSync } from "../scripts/sync.mjs";
import { makeEnv } from "./helpers.js";

const qOf = env => async (sql, p = []) => (await env.DB.prepare(sql).bind(...p).all()).results;
const DIR = new URL("../migrations/", import.meta.url);

test("1. autopay bills stay in the budget; card payments don't; saved rows are re-filed by the migration", async () => {
  const env = makeEnv(), q = qOf(env); await BG.ensureSetup(env);
  const cats = await BG.categories(env), rules = await q("SELECT pattern, category_id FROM budget_rules ORDER BY length(pattern) DESC");
  const name = d => cats.find(c => c.id === BG.categorize({ description: d }, rules, cats))?.name;
  assert.equal(name("SAMPLE MORTGAGE AUTOPAY"), undefined); assert.equal(name("GYM AUTOMATIC PAYMENT"), undefined);
  for (const d of ["CHASE CREDIT CRD AUTOPAY", "AUTOMATIC PAYMENT - THANK YOU", "Payment Thank You-Mobile"]) assert.equal(name(d), "Credit card payments", d);

  const db = new DatabaseSync(":memory:"), files = readdirSync(DIR).filter(f => f.endsWith(".sql")).sort();
  for (const f of files.filter(f => f < "0013")) db.exec(readFileSync(new URL(f, DIR), "utf8"));
  db.exec(`INSERT INTO budget_categories (id, name, kind) VALUES (1,'Credit card payments','transfer'), (2,'Mortgage','fixed'), (3,'Groceries','flexible');
    INSERT INTO budget_rules (pattern, category_id) VALUES ('autopay',1), ('automatic payment',1), ('chase credit crd',1), ('sample mortgage',2);
    INSERT INTO accounts (id, label, owner, provider, account_type, tax_treatment, goal) VALUES (1,'A','Joint','P','401(k)','Tax-deferred','Retirement');
    INSERT INTO payday_schedules (id, account_id, frequency, first_date, employee_cents) VALUES (7,1,'Monthly','2026-12-15',5000);`);
  const ins = db.prepare("INSERT INTO transactions (account_label, source, dedupe_key, date, description, amount_cents, category_id) VALUES ('X','sync',?,'2026-12-01',?,?,?)");
  [["SAMPLE MORTGAGE AUTOPAY", -1, 1], ["ELECTRIC AUTOPAY", -1, 1], ["CHASE CREDIT CRD AUTOPAY", -1, 1], ["AUTOMATIC PAYMENT - THANK YOU", 1, 1], ["MARKET AUTOPAY", -1, 3]].forEach((r, i) => ins.run("k" + i, ...r));
  for (const f of files.filter(f => f >= "0013")) db.exec(readFileSync(new URL(f, DIR), "utf8"));
  const got = db.prepare("SELECT category_id AS c FROM transactions ORDER BY id").all().map(r => r.c);
  assert.deepEqual(got, [2, null, 1, 1, 3], "mortgage re-filed, electric to categorize, card payments and your own choices kept");
  assert.equal(db.prepare("SELECT frequency FROM payday_schedules WHERE id = 7").get().frequency, "Monthly");
});

const TOKEN = Buffer.from("https://b.example/claim").toString("base64"), at = d => Date.parse(d + "T20:00:00Z"), unix = d => Date.parse(d + "T17:00:00Z") / 1000;
test("2. sync: nothing is lost while one bank is down, and it says which account is behind", async () => {
  const env = makeEnv(), q = qOf(env); await BG.ensureSetup(env);
  const days = ["2026-11-20", "2026-12-03", "2026-12-10", "2026-12-26"]; let now = "2026-11-21", mode = "ok";
  const tx = (p, d) => ({ id: p + d, posted: unix(d), amount: "-10", description: "BUY" });
  const fetcher = async (u, o) => {
    if (o.method === "POST") return new Response("https://u:p@b.example/s");
    const st = +new URL(u).searchParams.get("start-date"), pick = p => days.filter(d => unix(d) >= st && unix(d) <= at(now) / 1000).map(d => tx(p, d));
    const down = mode !== "ok";
    const accounts = [{ id: "A", conn_id: "c1", name: "Checking", "balance-date": down ? unix("2026-11-21") : at(now) / 1000, transactions: down ? [] : pick("a") },
      { id: "B", conn_id: "c2", name: "Card", "balance-date": at(now) / 1000, transactions: pick("b") }];
    return new Response(JSON.stringify({ errlist: mode === "error" ? [{ code: "con.auth", msg: "Reconnect", conn_id: "c1" }] : st < at(now) / 1000 - 45 * 86400 ? [{ code: "gen.", msg: "Requested date range exceeds recommended range of 45 days. In the future, this may be capped." }] : [], connections: [], accounts: mode === "missing" ? accounts.slice(1) : accounts }));
  };
  const run = d => { now = d; return runSync({ q, setupToken: TOKEN, fetcher, log() {}, now: at(d) }); };
  assert.equal((await run("2026-11-21")).last_status, "ok", "the date-range notice isn't a failure");
  assert.ok((await q("SELECT good_through g FROM sync_accounts")).every(r => r.g));
  for (const m of ["error", "silent", "missing"]) { mode = m; const s = await run({ error: "2026-12-05", silent: "2026-12-12", missing: "2026-12-20" }[m]);
    assert.equal(s.last_status, "partial", m); assert.ok(s.errors.some(e => /^Checking hasn't updated since 2026-11-21/.test(e)), m + ": " + s.errors); assert.ok(!s.errors.some(e => /^Card/.test(e))); }
  mode = "ok"; const s = await run("2026-12-27");
  assert.equal(s.last_status, "ok");
  assert.deepEqual((await q("SELECT date FROM transactions WHERE account_label = 'Checking' ORDER BY date")).map(r => r.date), days, "every transaction recovered");
  assert.equal((await q("SELECT COUNT(*) n FROM transactions WHERE account_label = 'Card'"))[0].n, days.length, "no duplicates");
});

const row = (as_of, units, price, extra = {}) => ({ _row: 2, account: "Demo 401k", as_of, name: "Demo Fund", units, unit_value: price, ...extra });
const acct = { _row: 2, label: "Demo 401k", owner: "Joint", provider: "Demo", account_type: "401(k)", tax_treatment: "Tax-deferred", goal: "Retirement" };
test("3. upload asks about unrecorded deposits, and not about market moves or recorded ones", async () => {
  const env = makeEnv(), TODAY = "2026-12-31";
  await commit(env, validate({ accounts: [acct], holdings: [row("2026-11-30", 1000, 100)] }, [], TODAY), { by: "t" });
  const ex = async () => (await env.DB.prepare("SELECT label, provider, account_type FROM accounts").all()).results;
  const ask = async (holdings, contributions = []) => (await describe(env, validate({ holdings, contributions }, await ex(), TODAY))).money_check;
  assert.deepEqual(await ask([row("2026-12-31", 1000, 130)]), [], "a 30% market gain isn't a deposit");
  const [m] = await ask([row("2026-12-31", 1050, 100)]);
  assert.equal(m.amount_cents, 500000); assert.equal(m.from, "2026-11-30");
  const dep = { _row: 2, account: "Demo 401k", date: "2026-12-15", type: "Employee payroll", amount: 5000 };
  assert.deepEqual(await ask([row("2026-12-31", 1050, 100)], [dep]), [], "already recorded");
  assert.equal((await ask([row("2026-12-31", 900, 100)]))[0].amount_cents, -1000000, "money out");
  assert.deepEqual(await ask([row("2026-12-31", 1050, 100, { vested: "No" }), row("2026-12-31", 1000, 100)]), [], "unvested ignored");
  assert.deepEqual(await ask([row("2026-12-31", 1000, 50), row("2026-12-31", 500, 100, { name: "Other" })]).then(x => x.map(y => y.amount_cents)), [5000000]);
  // answering it saves the deposit, and the question doesn't come back
  await commit(env, validate({ holdings: [row("2026-12-31", 1050, 100)], contributions: [{ ...dep, date: "2026-12-31" }] }, await ex(), TODAY), { by: "t" });
  assert.deepEqual(await ask([row("2026-12-31", 1050, 100)]), []);
});

test("4. the same purchase dated a few days apart is saved once; real repeats are kept", async () => {
  const t = (date, description, amount_cents = -1234) => ({ date, description, amount_cents });
  const n = (rows, have) => [...B.alreadySaved(rows, have)];
  assert.deepEqual(n([t("2026-12-11", "SAMPLE STORE #12")], [t("2026-12-10", "Sample Store")]), [0]);
  assert.deepEqual(n([t("2026-12-11", "OTHER SHOP")], [t("2026-12-10", "Sample Store")]), [], "different shop");
  assert.deepEqual(n([t("2026-12-20", "SAMPLE STORE")], [t("2026-12-10", "Sample Store")]), [], "too far apart");
  assert.deepEqual(n([t("2026-12-09", "SAMPLE STORE"), t("2026-12-10", "SAMPLE STORE")], [t("2026-12-10", "Sample Store")]), [1], "exact date wins; the other is a second purchase");
  const env = makeEnv(), q = qOf(env); await BG.ensureSetup(env);
  await q("INSERT INTO transactions (account_label, source, dedupe_key, date, description, amount_cents) VALUES ('Card','sync','sync|a|1','2026-12-10','SAMPLE STORE',-1234)");
  const r = await BG.importTxns(env, { account: "card", txns: [t("2026-12-12", "SAMPLE STORE 0092"), t("2026-08-01", "SAMPLE STORE")] }, true);
  assert.equal(r.already_synced, 1); assert.equal(r.saved, 1);
});

test("5. every payday frequency can be saved and is annualized correctly", async () => {
  const env = makeEnv(), q = qOf(env);
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "t" });
  const id = (await q("SELECT id FROM accounts WHERE goal = 'Retirement' ORDER BY id LIMIT 1"))[0].id, got = {};
  for (const f of SC.FREQUENCIES) {
    await q("DELETE FROM payday_schedules"); await q("DELETE FROM cash_flows");
    await q("INSERT INTO payday_schedules (account_id, frequency, first_date, employee_cents) VALUES (?,?,'2026-12-15',100000)", [id, f]);
    got[f] = (await goalsData(env)).retirement.contrib;
  }
  assert.deepEqual(got, { "Every 2 weeks": 26000, Weekly: 52000, "Twice a month (15th and last day)": 24000, Monthly: 12000 });
});

test("6. a stopped price feed holds its last price and is flagged on the dashboard", async () => {
  const P = (date, p) => ({ date, close: p, adj: p });
  const look = V.makeLookup(new Map([["X", [P("2026-12-01", 100), P("2026-12-10", 120)]], ["OLD", [P("2026-10-01", 50)]]]));
  const h = { market_value_cents: 1000000, units: 100, feed_symbol: "X" };
  assert.equal(V.holdingValue(h, "2026-12-01", "2026-12-10", look), 1200000);
  assert.equal(V.holdingValue(h, "2026-12-01", "2027-02-01", look), 1200000, "held, not dropped back to 10,000");
  assert.equal(V.holdingValue({ ...h, feed_symbol: "OLD" }, "2026-12-01", "2026-12-20", look), 1000000, "a price older than the upload is never used");
  const env = makeEnv(), q = qOf(env);
  await commit(env, validate({ accounts: [acct], holdings: [row("2026-11-30", 10, 100), row("2026-11-30", 10, 100, { name: "Fresh Fund" })] }, [], "2026-12-31"), { by: "t" });
  await q("UPDATE securities SET feed_symbol = CASE name WHEN 'Demo Fund' THEN 'DEAD' ELSE 'LIVE' END");
  await q("INSERT INTO prices (symbol, date, close, adj, source) VALUES ('DEAD','2026-12-01',1,1,'t'), ('LIVE','2026-12-28',1,1,'t')");
  const s = (await listAccounts(env)).stale_prices.map(x => ({ ...x }));
  assert.deepEqual(s, [{ name: "Demo Fund", last_date: "2026-12-01" }]);
});
