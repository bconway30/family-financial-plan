// Upload/import: the template file read as the browser would, validation messages, saving, replacing, roles.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handle } from "../worker/index.js";
import { resetKeyCache } from "../worker/access.js";
import { readXlsx, readCsv, toPayload, toDate } from "../public/sheet-read.js";
import { validate } from "../worker/importer.js";
import { samplePayload } from "../worker/sample.js";
import { makeAccess, makeEnv, ADMIN } from "./helpers.js";

const SITE = "https://family-financial-plan-preview.example.workers.dev";
const TODAY = "2026-12-31";
beforeEach(() => resetKeyCache());

async function templatePayload() {
  const b = readFileSync(new URL("../public/templates/upload-template.xlsx", import.meta.url));
  return toPayload(await readXlsx(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
}

async function setup(envExtra) {
  const access = await makeAccess(), env = makeEnv(envExtra);
  await env.DB.prepare("INSERT INTO users (email, role) VALUES ('viewer@example.com', 'viewer'), ('editor@example.com', 'editor')").run();
  const call = async (path, { as = ADMIN, method = "GET", body } = {}) => {
    const h = { "cf-access-jwt-assertion": await access.sign({ email: as }) };
    if (method !== "GET") { h["content-type"] = "application/json"; h.origin = SITE; }
    const res = await handle(new Request(SITE + path, { method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }),
      env, { fetcher: access.fetcher });
    return { status: res.status, data: await res.json() };
  };
  return { env, call };
}

test("the template reads as the browser sees it: 18 accounts, 28 holdings, 9 contributions, no errors", async () => {
  const p = await templatePayload();
  assert.equal(p.accounts.length, 18);
  assert.equal(p.holdings.length, 28);
  assert.equal(p.contributions.length, 9);
  const cd = p.holdings.find(h => h.account === "Brendan Capital One CD");
  assert.deepEqual([cd.as_of, cd.interest_rate, cd.maturity], ["2026-11-30", 0.041, "2027-06-15"]);
  const v = validate(p, [], TODAY);
  assert.deepEqual(v.errors, []);
  assert.equal(v.snapshots.length, 18);
  const rsu = v.snapshots.find(s => s.account === "Brendan Fidelity RSUs");
  assert.equal(rsu.value_cents, 120 * 85 * 100);          // vested only
  assert.equal(rsu.unvested_cents, 200 * 85 * 100);
});

test("dates: Excel serials, ISO and US text dates", () => {
  assert.equal(toDate(46356), "2026-11-30");
  assert.equal(toDate("2026-1-5"), "2026-01-05");
  assert.equal(toDate("11/30/2026"), "2026-11-30");
  assert.equal(toDate("11/30/26"), "2026-11-30");
});

test("a CSV with the Holdings headings is read as holdings", () => {
  const csv = 'Account label,As-of date,Fund or security name,Ticker,Units / shares,Price or unit value ($)\r\n' +
    'Brendan Schwab Roth IRA,2026-11-30,"Schwab S&P 500 Index, Inv",SWPPX,10,"$1,010.50"\r\n';
  const p = toPayload({ holdings: readCsv(csv) });
  assert.equal(p.holdings[0].name, "Schwab S&P 500 Index, Inv");
  const v = validate(p, [{ label: "Brendan Schwab Roth IRA", provider: "Schwab", account_type: "Roth IRA" }], TODAY);
  assert.deepEqual(v.errors, []);
  assert.equal(v.holdings[0].market_value_cents, 1010500);
});

test("clear messages for bad rows", () => {
  const v = validate({
    accounts: [{ _row: 2, label: "X", owner: "Someone", provider: "P", account_type: "401(k)", tax_treatment: "Roth", goal: "Retirement" }],
    holdings: [
      { _row: 2, account: "Nope", as_of: "2026-11-30", name: "F", units: 1, unit_value: 1 },
      { _row: 3, account: "X", as_of: "2027-05-01", name: "F", units: "abc", unit_value: 1 },
      { _row: 4, account: "X", as_of: "2026-11-30", name: "F", ticker: "not a ticker!", units: 1, unit_value: 1 }],
    contributions: [{ _row: 2, account: "X", date: "2026-11-01", type: "Gift", amount: -5 }],
  }, [], TODAY);
  const msgs = v.errors.map(e => `${e.sheet}:${e.row}:${e.msg}`).join("\n");
  assert.match(msgs, /Accounts:2:.*"Someone" isn't a valid owner/);
  assert.match(msgs, /Holdings:2:Unknown account "Nope"/);
  assert.match(msgs, /Holdings:3:As-of date 2027-05-01 is in the future/);
  assert.match(msgs, /Holdings:3:Units \/ shares must be a number/);
  assert.match(msgs, /Holdings:4:Ticker/);
  assert.match(msgs, /Contributions:2:"Gift" isn't a valid type/);
  assert.match(msgs, /Contributions:2:Amount must be a positive number/);
});

test("preview, save, list, detail; re-uploading the same date replaces and skips stored contributions", async () => {
  const { call } = await setup();
  const p = await templatePayload();
  const dry = await call("/api/import?dry=1", { method: "POST", body: p });
  assert.equal(dry.status, 200);
  assert.equal(dry.data.summary.accounts.new.length, 18);
  assert.equal((await call("/api/accounts")).data.accounts.length, 0);      // dry run saved nothing

  assert.equal((await call("/api/import", { method: "POST", body: p })).status, 200);
  const list = (await call("/api/accounts")).data;
  assert.equal(list.accounts.length, 18);
  assert.equal(list.unvested_cents, 1700000);
  const expected = p.holdings.filter(h => h.vested !== "No").reduce((t, h) => t + Math.round(h.units * h.unit_value * 100), 0);
  assert.equal(list.total_cents, expected);

  const again = await call("/api/import?dry=1", { method: "POST", body: p });
  assert.equal(again.data.summary.snapshots.filter(s => s.replaces).length, 18);
  assert.equal(again.data.summary.contributions.new, 0);
  assert.equal(again.data.summary.contributions.alreadyStored, 9);
  await call("/api/import", { method: "POST", body: p });
  const after = (await call("/api/accounts")).data;
  assert.equal(after.total_cents, expected);                                // replaced, not doubled

  const rowe = after.accounts.find(a => a.label === "Brendan T. Rowe Price 401(k)");
  const d = (await call("/api/accounts/" + rowe.id)).data;
  assert.equal(d.history.length, 1);
  assert.equal(d.holdings.length, 2);
  assert.equal(d.net_contributions_cents, 135000);
});

test("errors return 422 and save nothing", async () => {
  const { call } = await setup();
  const r = await call("/api/import", { method: "POST", body: { holdings: [{ _row: 2, account: "Ghost", as_of: "2026-11-30", name: "F", units: 1, unit_value: 1 }] } });
  assert.equal(r.status, 422);
  assert.match(r.data.errors[0].msg, /Unknown account/);
  assert.equal((await call("/api/accounts")).data.accounts.length, 0);
});

test("viewers can read but not upload or delete; editors can", async () => {
  const { call } = await setup();
  const p = await templatePayload();
  assert.equal((await call("/api/import", { as: "viewer@example.com", method: "POST", body: p })).status, 403);
  assert.equal((await call("/api/import", { as: "editor@example.com", method: "POST", body: p })).status, 200);
  const acct = (await call("/api/accounts", { as: "viewer@example.com" })).data.accounts[0];
  const snap = (await call("/api/accounts/" + acct.id, { as: "viewer@example.com" })).data.history[0];
  assert.equal((await call("/api/snapshots/" + snap.id, { as: "viewer@example.com", method: "DELETE" })).status, 403);
  assert.equal((await call("/api/snapshots/" + snap.id, { as: "editor@example.com", method: "DELETE" })).status, 200);
  assert.equal((await call("/api/accounts/" + acct.id)).data.history.length, 0);
});

test("sample data loads on preview for the admin only, and never on production", async () => {
  const { call } = await setup();
  assert.equal((await call("/api/sample", { as: "editor@example.com", method: "POST" })).status, 403);
  const r = await call("/api/sample", { method: "POST" });
  assert.equal(r.status, 200);
  assert.equal(r.data.accounts, 18);
  assert.equal(r.data.snapshots, 18 * 3);
  const d = (await call("/api/accounts")).data;
  assert.equal(d.as_of.newest, "2026-11-30");
  const prod = await setup({ ENV_NAME: "production" });
  assert.equal((await prod.call("/api/sample", { method: "POST" })).status, 403);
});

test("the sample generator is valid and repeatable", () => {
  const a = samplePayload(), b = samplePayload();
  assert.deepEqual(a, b);
  assert.deepEqual(validate(a, [], TODAY).errors, []);
});

test("deleting a person from the People screen works (empty JSON body)", async () => {
  const { call } = await setup();
  assert.equal((await call("/api/users/viewer%40example.com", { method: "DELETE" })).status, 200);
});

test("rows with only an account, a dropdown choice or a note are skipped with a notice", () => {
  const p = toPayload({
    Holdings: [["Account label", "As-of date", "Fund or security name", "Ticker", "Units / shares", "Vested", "Notes"],
      ["Demo 401k", "2026-11-30", "Demo Fund", "", 10, "", ""],
      ["", "", "", "", "", "Yes", ""],
      ["", "", "", "", "", "", "leftover note"]],
    Contributions: [["Account label", "Date", "Type", "Amount", "Notes"],
      ["Demo 401k", "", "", "", ""],
      ["Demo 401k", "2026-11-15", "Employee", 100, ""]],
  });
  assert.equal(p.holdings.length, 1);
  assert.equal(p.contributions.length, 1);
  assert.deepEqual(p.skipped.map(s => s.sheet + " " + s.row), ["Holdings 3", "Holdings 4", "Contributions 2"]);
  assert.ok(!JSON.stringify(p).includes("skipped"));     // never sent to the server
});

test("a Profiles sheet is read with its % headings", () => {
  const p = toPayload({ Profiles: [["Fund or security name", "Ticker", "Stocks %", "Bonds %", "Cash %", "US %", "Europe %", "Developed Asia-Pacific %",
    "Emerging Asia %", "Other %", "…of which China %", "Employer stock", "Source", "As of"],
    ["Demo Fund", "DEMO", 60, 40, 0, 100, 0, 0, 0, 0, 0, "No", "Demo fact sheet", "2026-11-30"], ["", "", "", "", "", "", "", "", "", "", "", "No", "", ""]] });
  assert.equal(p.profiles.length, 1);
  assert.equal(p.profiles[0].china_pct, 0); assert.equal(p.profiles[0].region_dev_apac, 0); assert.equal(p.profiles[0].profile_as_of, "2026-11-30");
  assert.equal(p.skipped.length, 1);
});
