// Bank sync with SimpleFIN: claim once, encrypted storage, posted-only import, labels without numbers, CSV overlap. Made-up data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runSync, seal, open, cleanLabel, readAccountSet, keyFromToken } from "../scripts/sync.mjs";
import { ensureSetup, importTxns, syncStatus, renameSyncAccount } from "../worker/budget.js";
import { makeEnv } from "./helpers.js";

const KEY = Buffer.alloc(32, 7).toString("base64");   // for the seal/open test
const qOf = env => async (sql, params = []) => (await env.DB.prepare(sql).bind(...params).all()).results;
const unix = d => Math.floor(Date.parse(d + "T17:00:00Z") / 1000);
const SET = { errlist: [], connections: [{ conn_id: "c1", name: "Example Bank", org_id: "o1", sfin_url: "x" }],
  accounts: [{ id: "ACT-1", name: "Everyday Checking 123456", conn_id: "c1", currency: "USD", balance: "100.00", "balance-date": 0,
    transactions: [
      { id: "T1", posted: unix("2026-12-20"), amount: "-54.21", description: "SAMPLE GROCER" },
      { id: "T2", posted: unix("2026-12-21"), amount: "-500.00", description: "CHASE CREDIT CRD AUTOPAY" },
      { id: "T3", posted: 0, amount: "-9.99", description: "PENDING THING", pending: true },
      { id: "T4", posted: unix("2026-12-22"), amount: "-12.00", description: "SAMPLE CAFE" }] }] };

let extra = [];
function fakeBank() {
  const calls = [];
  const fetcher = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url === "https://bridge.example/claim/abc") return opt.method === "POST" && calls.filter(c => c.url === url).length === 1
      ? new Response("https://user:pa%24s@bridge.example/simplefin") : new Response("", { status: 403 });
    if (url.startsWith("https://bridge.example/simplefin/accounts?version=2&start-date=")) {
      assert.equal(opt.headers.authorization, "Basic " + Buffer.from("user:pa$s").toString("base64"));
      const only = [...new URL(url).searchParams.getAll("account")];
      const set = { ...SET, errlist: [{ code: "x", msg: "Requested date range exceeds limit of 90 days and was capped." }],
        accounts: SET.accounts.concat(extra).filter(a => !only.length || only.includes(a.id)) };
      return new Response(JSON.stringify(set), { headers: { "content-type": "application/json" } });
    }
    return new Response("", { status: 404 });
  };
  return { fetcher, calls };
}

test("seal/open round trip; labels drop account numbers", async () => {
  const s = await seal("https://u:p@h/x", KEY);
  assert.ok(!s.includes("u:p")); assert.equal(await open(s, KEY), "https://u:p@h/x");
  await assert.rejects(() => open(s, Buffer.alloc(32, 1).toString("base64")));
  assert.equal(cleanLabel("USAA", "Checking ...1234"), "USAA Checking");
  assert.equal(cleanLabel("Chase", "Sapphire (x5678)"), "Chase Sapphire");
  const r = readAccountSet(SET);
  assert.equal(r.txns.length, 3, "pending skipped"); assert.equal(r.txns[0].amount_cents, -5421); assert.equal(r.txns[0].date, "2026-12-20");
});

test("runSync: claims once, stores only the sealed URL, imports posted transactions, categorizes, skips CSV overlap, is repeatable", async () => {
  const env = makeEnv(), q = qOf(env);
  await ensureSetup(env);
  const token = Buffer.from("https://bridge.example/claim/abc").toString("base64");
  // Something already uploaded by CSV under the label sync will use: should not be doubled.
  await importTxns(env, { account: "Example Bank Everyday Checking", txns: [{ date: "2026-12-22", description: "Sample Cafe (csv)", amount_cents: -1200 }] }, true);

  const bank = fakeBank(), logs = [];
  const s1 = await runSync({ q, setupToken: token, fetcher: bank.fetcher, log: m => logs.push(m), now: Date.parse("2026-12-28T11:00:00Z") });
  assert.equal(s1.last_status, "ok"); assert.equal(s1.added, 2); assert.equal(s1.skipped_uploaded, 1);
  assert.ok(bank.calls.some(c => c.url.includes("start-date=" + Math.floor((Date.parse("2026-12-28T11:00:00Z") - 89 * 86400e3) / 1000))), "first pull: 89 days");
  const raw = JSON.stringify(env.DB.raw.prepare("SELECT data FROM sync_state").get());
  assert.ok(!raw.includes("pa%24s") && !raw.includes("bridge.example/simplefin"), "access URL is stored sealed");
  assert.ok(!logs.join(" ").includes("pa%24s"));
  const rows = env.DB.raw.prepare("SELECT account_label, description, amount_cents, category_id, source FROM transactions WHERE source = 'sync' ORDER BY date").all();
  assert.equal(rows.length, 2); assert.equal(rows[0].account_label, "Example Bank Everyday Checking");
  const ccId = env.DB.raw.prepare("SELECT id FROM budget_categories WHERE name = 'Credit card payments'").get().id;
  assert.equal(rows[1].category_id, ccId, "default card-payment rule applies to synced rows");

  // Second run: same token isn't claimed again (the fake bank would 403), nothing duplicated.
  const s2 = await runSync({ q, setupToken: token, fetcher: bank.fetcher, now: Date.parse("2026-12-29T11:00:00Z") });
  assert.equal(s2.last_status, "ok"); assert.equal(s2.added, 0);
  assert.equal(bank.calls.filter(c => c.url.includes("/claim/")).length, 1);
  // A card added in SimpleFIN later: next run pulls its full history (account-only request), not just the last week.
  extra = [{ id: "ACT-2", name: "Rewards Card", conn_id: "c1", currency: "USD", balance: "0", "balance-date": 0,
    transactions: [{ id: "N1", posted: unix("2026-10-15"), amount: "-20.00", description: "OLD PURCHASE" }, { id: "N2", posted: unix("2026-12-28"), amount: "-5.00", description: "NEW PURCHASE" }] }];
  const s4 = await runSync({ q, setupToken: token, fetcher: bank.fetcher, log: () => {}, now: Date.parse("2026-12-30T11:00:00Z") });
  assert.equal(s4.last_status, "ok", "the 90-day cap notice isn't treated as a problem"); assert.equal(s4.added, 2);
  assert.ok(bank.calls.some(c => c.url.includes("&account=ACT-2")));
  assert.equal(env.DB.raw.prepare("SELECT account_label FROM transactions WHERE description = 'OLD PURCHASE'").get().account_label, "Example Bank Rewards Card");
  extra = [];
  // Without the GitHub secret the saved connection can't be opened, and it says so.
  const s3 = await runSync({ q, setupToken: "", fetcher: bank.fetcher, log: () => {} });
  assert.equal(s3.last_status, "error"); assert.match(s3.errors[0], /missing/);

  // A CSV of older history that overlaps synced days: synced rows are skipped, older ones added.
  const csv = await importTxns(env, { account: "Example Bank Everyday Checking", txns: [
    { date: "2026-12-20", description: "SAMPLE GROCER #12", amount_cents: -5421 }, { date: "2026-12-21", description: "Chase credit crd autopay", amount_cents: -50000 },
    { date: "2026-09-02", description: "OLDER PURCHASE", amount_cents: -3300 }] }, true);
  assert.equal(csv.already_synced, 2); assert.equal(csv.saved, 1);

  // Status, rename (labels follow), and no numbers in names.
  const st = await syncStatus(env);
  assert.equal(st.connected, true); assert.equal(st.accounts.length, 2); assert.equal(st.accounts.find(a => a.id === "ACT-1").txns, 2);
  assert.ok((await renameSyncAccount(env, "ACT-1", { label: "Card 9999" })).error);
  assert.ok((await renameSyncAccount(env, "ACT-1", { label: "USAA checking" })).ok);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM transactions WHERE account_label = 'USAA checking'").get().n, 4, "synced and CSV rows both follow the rename");
  assert.equal((await renameSyncAccount(env, "nope", { label: "X" })).status, 404);
});

test("runSync: a used token reports a clear error; no key or connection means not connected", async () => {
  const env = makeEnv(), q = qOf(env);
  const bad = async () => new Response("", { status: 403 });
  const s = await runSync({ q, setupToken: Buffer.from("https://bridge.example/claim/zzz").toString("base64"), fetcher: bad, log: () => {} });
  assert.equal(s.last_status, "error"); assert.match(s.errors[0], /already used/);
  const n = await runSync({ q: qOf(makeEnv()), setupToken: "", fetcher: bad, log: () => {} });
  assert.equal(n.last_status, "not_connected");
  assert.equal((await keyFromToken("abc")).length, 44, "32-byte key");
});
