// Budget: math, bank-file parsing, and the API. Made-up data only.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as B from "../public/budget-math.js";
import * as BG from "../worker/budget.js";
import { handle } from "../worker/index.js";
import { resetKeyCache } from "../worker/access.js";
import { sampleBudgetTxns } from "../worker/sample.js";
import { makeAccess, makeEnv, ADMIN } from "./helpers.js";
beforeEach(() => resetKeyCache());

test("weeks run Sunday to Saturday; ranges and prorated plans", () => {
  assert.equal(B.weekStart("2026-12-27"), "2026-12-27");   // Sunday starts its own week
  assert.equal(B.weekStart("2026-12-28"), "2026-12-27");   // Monday → the Sunday before
  assert.equal(B.weekStart("2027-01-02"), "2026-12-27");   // Saturday ends it
  assert.deepEqual(B.range("week", "2026-12-30"), { start: "2026-12-27", end: "2027-01-02" });
  assert.deepEqual(B.range("month", "2026-02-10"), { start: "2026-02-01", end: "2026-02-28" });
  const cats = [{ id: 1, kind: "income", monthly_cents: 300000, active: 1 }, { id: 2, kind: "fixed", monthly_cents: 31000, active: 1 }, { id: 3, kind: "fixed", monthly_cents: 999, active: 0 }];
  const m = B.planFor(cats, 70000, "2026-01-01", "2026-01-31");
  assert.equal(m.income, 300000); assert.equal(m.fixed, 31000); assert.equal(m.flexible, Math.round(70000 * 31 / 7));
  const w = B.planFor(cats, 70000, "2026-01-04", "2026-01-10");
  assert.equal(w.flexible, 70000); assert.equal(w.fixed, Math.round(31000 * 7 / 31));
  assert.equal(B.planFor(cats, 0, "2026-01-01", "2026-12-31").income, 3600000);
});

test("annual kind: planned by the month share, counted outside flexible", () => {
  const cats = [{ id: 1, kind: "annual", monthly_cents: 50000, active: 1 }, { id: 2, kind: "flexible" }];
  assert.equal(B.planFor(cats, 0, "2026-01-01", "2026-12-31").annual, 600000);
  const a = B.actualFor([{ amount_cents: -42000, category_id: 1 }, { amount_cents: -1000, category_id: 2 }], cats);
  assert.equal(a.annual, 42000); assert.equal(a.flexible, 1000); assert.equal(a.net, -43000);
});

test("actuals: transfers and not-counted are left out; uncategorized out counts as flexible; pending skipped", () => {
  const cats = [{ id: 1, kind: "flexible" }, { id: 2, kind: "transfer" }, { id: 3, kind: "income" }, { id: 4, kind: "savings" }, { id: 5, kind: "ignore" }];
  const a = B.actualFor([{ amount_cents: -5000, category_id: 1 }, { amount_cents: 1000, category_id: 1 }, { amount_cents: -90000, category_id: 2 },
    { amount_cents: 400000, category_id: 3 }, { amount_cents: -50000, category_id: 4 }, { amount_cents: -2000, category_id: null },
    { amount_cents: -7000, category_id: 5 }, { amount_cents: -100, category_id: 1, pending: 1 }], cats);
  assert.equal(a.flexible, 5000 - 1000 + 2000); assert.equal(a.income, 400000); assert.equal(a.savings, 50000); assert.equal(a.uncategorized, 1);
  assert.equal(a.net, 400000 - 6000 - 50000);
  const ws = B.weekStatus([{ date: "2026-12-22", amount_cents: -20000, category_id: 1 }], cats, 70000, "2026-12-24");
  assert.deepEqual([ws.spent, ws.left, ws.days_left, ws.per_day], [20000, 50000, 3, Math.round(50000 / 3)]);
});

test("bank files: Chase-style Amount, USAA-style Status, Debit/Credit columns, flip, dedupe of repeats", () => {
  const chase = B.parseBankRows([["Transaction Date", "Post Date", "Description", "Category", "Type", "Amount", "Memo"],
    ["12/20/2026", "12/21/2026", "SAMPLE GROCER", "Groceries", "Sale", "-54.21", ""], ["12/22/2026", "12/22/2026", "Payment Thank You", "", "Payment", "500.00", ""]]);
  assert.equal(chase.txns.length, 2); assert.equal(chase.txns[0].amount_cents, -5421); assert.equal(chase.txns[0].date, "2026-12-20");
  assert.equal(chase.txns[0].bank_category, "Groceries");
  const usaa = B.parseBankRows([["Date", "Description", "Original Description", "Category", "Amount", "Status"],
    ["2026-12-19", "Sample Payroll", "SAMPLE PAYROLL", "Paychecks", "4,550.00", "Posted"], ["2026-12-23", "Sample Store", "X", "Shopping", "-$12.00", "Pending"]]);
  assert.equal(usaa.txns[0].amount_cents, 455000); assert.equal(usaa.txns[1].pending, 1);
  const dc = B.parseBankRows([["Posted Date", "Payee", "Debit", "Credit"], ["12/01/26", "A", "10.00", ""], ["12/02/26", "B", "", "25.50"]]);
  assert.deepEqual(dc.txns.map(t => t.amount_cents), [-1000, 2550]);
  assert.equal(B.parseBankRows([["Date", "Description", "Amount"], ["12/01/2026", "C", "9.99"]], { flip: true }).txns[0].amount_cents, -999);
  assert.ok(B.parseBankRows([["Foo"], ["bar"]]).errors.length);
  const k = B.dedupeKeys("Card", [{ date: "2026-12-01", amount_cents: -500, description: "Coffee" }, { date: "2026-12-01", amount_cents: -500, description: "coffee" }]);
  assert.notEqual(k[0].dedupe_key, k[1].dedupe_key);
});

test("API: import is idempotent, rules and bank categories categorize, plan and categories save, viewers read only", async () => {
  const access = await makeAccess(), env = makeEnv();
  await env.DB.prepare("INSERT INTO users (email, role) VALUES ('viewer@example.com', 'viewer')").run();
  const SITE = "https://x.example.workers.dev";
  const call = async (path, { as = ADMIN, method = "GET", body } = {}) => {
    const h = { "cf-access-jwt-assertion": await access.sign({ email: as }) };
    if (method !== "GET") { h["content-type"] = "application/json"; h.origin = SITE; }
    const r = await handle(new Request(SITE + path, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }), env, { fetcher: access.fetcher });
    return { status: r.status, data: await r.json() };
  };
  const s0 = (await call("/api/budget/summary?date=2026-12-24")).data;
  assert.ok(s0.categories.length > 20); assert.equal(s0.count, 0);
  const [[acct, txns]] = sampleBudgetTxns();
  const dry = (await call("/api/budget/import?dry=1", { method: "POST", body: { account: acct, txns } })).data;
  assert.equal(dry.saved, 0); assert.equal(dry.new, txns.length);
  assert.equal((await call("/api/budget/import", { method: "POST", as: "viewer@example.com", body: { account: acct, txns } })).status, 403);
  const first = (await call("/api/budget/import", { method: "POST", body: { account: acct, txns } })).data;
  assert.equal(first.saved, txns.length);
  const again = (await call("/api/budget/import", { method: "POST", body: { account: acct, txns } })).data;
  assert.equal(again.new, 0); assert.equal(again.duplicates, txns.length);
  const cats = s0.categories, id = n => cats.find(c => c.name === n).id;
  const autopay = env.DB.raw.prepare("SELECT category_id FROM transactions WHERE description LIKE '%AUTOPAY%' LIMIT 1").get();
  assert.equal(autopay.category_id, id("Credit card payments"), "default rule");

  const [, [cAcct, cTxns]] = sampleBudgetTxns();
  await call("/api/budget/import", { method: "POST", body: { account: cAcct, txns: cTxns } });
  const groc = env.DB.raw.prepare("SELECT category_id FROM transactions WHERE description = 'SAMPLE GROCERY MARKET' LIMIT 1").get();
  assert.equal(groc.category_id, id("Groceries"), "bank category mapping");

  const payroll = env.DB.raw.prepare("SELECT id FROM transactions WHERE description = 'SAMPLE EMPLOYER PAYROLL' LIMIT 1").get();
  const up = (await call("/api/budget/transactions/" + payroll.id, { method: "PUT", body: { category_id: id("Paychecks"), rule: "sample employer payroll" } })).data;
  assert.ok(up.applied >= 5, JSON.stringify(up));
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM transactions WHERE description = 'SAMPLE EMPLOYER PAYROLL' AND category_id IS NULL").get().n, 0);

  assert.equal((await call("/api/budget/plan", { method: "PUT", body: { allowance_cents: -5 } })).status, 400);
  assert.equal((await call("/api/budget/plan", { method: "PUT", body: { allowance_cents: 70000 } })).status, 200);
  const list = cats.map(c => c.name === "Paychecks" ? { ...c, monthly_cents: 910000 } : c.name === "Gifts" ? { ...c, monthly_cents: 50000 } : c);
  assert.equal((await call("/api/budget/categories", { method: "PUT", body: { categories: [...list, { name: "Mortgage", kind: "fixed" }] } })).status, 400, "duplicate name");
  assert.equal((await call("/api/budget/categories", { method: "PUT", body: { categories: [...list, { name: "Boat", kind: "yacht" }] } })).status, 400, "unknown kind");
  assert.equal((await call("/api/budget/categories", { method: "PUT", body: { categories: list } })).status, 200);

  const sum = (await call("/api/budget/summary?date=2026-12-24")).data;
  assert.equal(sum.allowance_cents, 70000); assert.equal(sum.week.start, "2026-12-20"); assert.equal(sum.trend.length, 12);
  assert.equal(sum.month.plan.income, 910000); assert.ok(sum.month.actual.income >= 910000);
  assert.equal(sum.month.plan.annual, 50000);
  assert.equal(sum.week.spent, B.actualFor(env.DB.raw.prepare("SELECT * FROM transactions WHERE date BETWEEN '2026-12-20' AND '2026-12-26'").all().map(r => ({ ...r })),
    sum.categories).flexible, "annual purchases don't use the weekly allowance");
  const gifts = env.DB.raw.prepare("SELECT category_id FROM transactions WHERE description = 'SAMPLE TOY STORE GIFTS'").get();
  assert.equal(gifts.category_id, id("Gifts"));
  const yr = (await call("/api/budget/period?period=year&date=2026-12-24")).data;
  assert.equal(yr.months.length, 12); assert.equal(yr.transactions.length, 0);
  const mo = (await call("/api/budget/period?period=month&date=2026-11-10")).data;
  assert.ok(mo.weeks.length >= 4 && mo.transactions.length > 10);
  assert.equal((await call("/api/budget/period?period=decade")).status, 400);

  assert.equal((await call("/api/budget/transactions", { method: "POST", body: { date: "2026-12-24", description: "Farmers market", amount_cents: -2500, account: "Cash" } })).status, 200);
  const man = env.DB.raw.prepare("SELECT id FROM transactions WHERE source = 'manual'").get();
  assert.equal((await call("/api/budget/transactions/" + man.id, { method: "DELETE", as: "viewer@example.com" })).status, 403);
  assert.equal((await call("/api/budget/transactions/" + man.id, { method: "DELETE" })).status, 200);
  assert.ok((await call("/api/budget/transactions?uncategorized=1", { as: "viewer@example.com" })).status === 200);
});

test("descriptions lose masked account numbers but keep store numbers", () => {
  assert.equal(B.cleanDescription("EXAMPLE CO PAYROLL ***********5020"), "EXAMPLE CO PAYROLL");
  assert.equal(B.cleanDescription("ONLINE TRANSFER XXXXXX1234 TO SAVINGS"), "ONLINE TRANSFER TO SAVINGS");
  assert.equal(B.cleanDescription("ACH 123456789012 EXAMPLE"), "ACH EXAMPLE");
  assert.equal(B.cleanDescription("SAMPLE GROCER #092"), "SAMPLE GROCER #092");
  assert.equal(B.parseBankRows([["Date", "Description", "Amount"], ["12/01/2026", "PAY ****9876", "1.00"]]).txns[0].description, "PAY");
});

test("API: search (contains, any case) with totals, and sort by amount", async () => {
  const access = await makeAccess(), env = makeEnv();
  const SITE = "https://x.example.workers.dev";
  const get = async path => { const r = await handle(new Request(SITE + path, { headers: { "cf-access-jwt-assertion": await access.sign({ email: ADMIN }) } }), env, { fetcher: access.fetcher }); return r.json(); };
  const { importTxns } = await import("../worker/budget.js");
  await importTxns(env, { account: "Card", txns: [{ date: "2026-12-01", description: "SAMSCLUB #1", amount_cents: -1083 }, { date: "2026-12-02", description: "Samsclub fuel", amount_cents: -4500 },
    { date: "2026-12-03", description: "SAMPLE 50%_OFF", amount_cents: -999 }, { date: "2026-12-04", description: "GROCER", amount_cents: -20000 }, { date: "2026-12-05", description: "REFUND SAMS", amount_cents: 500 }] }, true);
  const sam = await get("/api/budget/transactions?q=sam");
  assert.equal(sam.total, 4); assert.equal(sam.out_cents, 1083 + 4500 + 999); assert.equal(sam.in_cents, 500);
  assert.equal((await get("/api/budget/transactions?q=" + encodeURIComponent("%_"))).total, 1, "wildcards are literal");
  const big = await get("/api/budget/transactions?sort=largest");
  assert.deepEqual(big.transactions.map(t => t.amount_cents).slice(0, 2), [-20000, -4500]);
  const small = await get("/api/budget/transactions?sort=smallest&q=sams");
  assert.equal(small.transactions[0].amount_cents, 500);
  assert.equal((await get("/api/budget/transactions?sort=oldest")).transactions[0].date, "2026-12-01");
});

test("month view: weeks are whole Sunday-Saturday weeks and stop at today", async () => {
  const env = makeEnv(); await BG.ensureSetup(env); await BG.savePlan(env, { allowance_cents: 60000 });
  const t = (date, amount_cents) => ({ date, description: "Sample shop " + date, amount_cents });
  await BG.importTxns(env, { account: "Sample", txns: [t("2026-11-30", -5000), t("2026-12-02", -2000), t("2026-12-31", -700), t("2027-01-02", -300)] }, true);
  const v = await BG.periodView(env, "month", "2026-12-15", "2027-01-05");
  assert.deepEqual([v.weeks[0].start, v.weeks[0].spent], ["2026-11-29", 7000], "includes Nov 30");
  assert.deepEqual([v.weeks.at(-1).end, v.weeks.at(-1).spent], ["2027-01-02", 1000], "includes Jan 2");
  assert.equal(v.actual.flexible, 2700, "month totals still cover only the month"); assert.equal(v.transactions.length, 2);
  const now = await BG.periodView(env, "month", "2026-12-15", "2026-12-09");
  assert.equal(now.weeks.length, 2); assert.deepEqual(now.weeks.map(w => w.open), [false, true]);
});
