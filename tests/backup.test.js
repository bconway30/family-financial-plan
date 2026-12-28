// Dropbox backup: xlsx writer round trip, connect flow, quarterly upload. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeXlsx } from "../scripts/xlsx-write.mjs";
import { runBackup, toSheet, fileName } from "../scripts/backup.mjs";
import * as BK from "../worker/backup.js";
import { readXlsx } from "../public/sheet-read.js";
import { validate, commit } from "../worker/importer.js";
import { samplePayload } from "../worker/sample.js";
import { makeEnv } from "./helpers.js";

const qOf = env => async (sql, params = []) => (await env.DB.prepare(sql).bind(...params).all()).results;

test("xlsx writer: the app's own reader gets the same sheets and values back", async () => {
  const buf = writeXlsx([["First", [["Name", "Amount ($)"], ["Café & <tea>", 12.5], ["", -3]]], ["Second/Sheet", [["x"], [1]]]]);
  const wb = await readXlsx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  assert.deepEqual(Object.keys(wb), ["First", "Second Sheet"]);
  assert.equal(wb.First[1][0], "Café & <tea>"); assert.equal(wb.First[1][1], 12.5); assert.equal(wb.First[2][1], -3);
  assert.deepEqual(toSheet([{ a: 1, amount_cents: 1234 }]), [["a", "amount ($)"], [1, 12.34]]);
  assert.equal(fileName(Date.parse("2027-01-01T11:15:00Z")), "Family Financial Plan 2026-Q4 backup 2027-01-01.xlsx");
  assert.equal(fileName(Date.parse("2027-04-01T11:15:00Z")), "Family Financial Plan 2027-Q1 backup 2027-04-01.xlsx");
});

test("connect: state must match, the refresh token is stored sealed, errors show in status", async () => {
  const env = makeEnv(); env.DROPBOX_APP_KEY = "appkey"; env.DROPBOX_APP_SECRET = "appsecret";
  assert.equal((await BK.backupStatus(env)).configured, true);
  const s = await BK.startConnect(env, "https://site.example");
  const u = new URL(s.location), state = u.searchParams.get("state");
  assert.equal(u.searchParams.get("token_access_type"), "offline"); assert.equal(u.searchParams.get("redirect_uri"), "https://site.example/api/backup/dropbox/callback");
  const bad = await BK.finishConnect(env, "https://site.example", "c", "wrong");
  assert.ok(bad.error); assert.ok((await BK.backupStatus(env)).error);
  const s2 = new URL((await BK.startConnect(env, "https://site.example")).location).searchParams.get("state");
  const fake = async (url, opt) => { assert.equal(opt.headers.authorization, "Basic " + btoa("appkey:appsecret")); return new Response(JSON.stringify({ refresh_token: "REFRESH-SECRET", access_token: "x" })); };
  assert.ok((await BK.finishConnect(env, "https://site.example", "code123", s2, fake)).ok);
  const raw = env.DB.raw.prepare("SELECT data FROM backup_state WHERE key = 'dropbox'").get().data;
  assert.ok(!raw.includes("REFRESH-SECRET")); const st = await BK.backupStatus(env);
  assert.equal(st.connected, true); assert.equal(st.error, null);
  assert.equal(await BK.unseal(JSON.parse(raw).refresh, "appsecret"), "REFRESH-SECRET");
  const again = await BK.finishConnect(env, "https://site.example", "code123", s2, fake);
  assert.ok(again.error, "a state works once");
  assert.equal((await BK.backupStatus({ DB: env.DB })).configured, false);
});

test("runBackup: refreshes, uploads one workbook with the app's data but no credentials, records status", async () => {
  const env = makeEnv(); env.DROPBOX_APP_KEY = "k"; env.DROPBOX_APP_SECRET = "s";
  await commit(env, validate(samplePayload(), [], "2026-12-31"), { source: "sample", by: "test" });
  await env.DB.prepare("INSERT INTO sync_state (key, data) VALUES ('simplefin', '{\"access\":\"SEALED-SIMPLEFIN\"}')").run();
  const q = qOf(env);
  const nc = await runBackup({ q, appKey: "k", appSecret: "s", fetcher: async () => new Response(""), log: () => {} });
  assert.equal(nc.last_status, "not_connected");
  await env.DB.prepare("INSERT INTO backup_state (key, data) VALUES ('dropbox', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data")
    .bind(JSON.stringify({ refresh: await BK.seal("REFRESH-XYZ", "s") })).run();
  let uploaded = null, arg = null;
  const fetcher = async (url, opt) => {
    if (url.includes("oauth2/token")) { assert.match(opt.body, /refresh_token=REFRESH-XYZ/); return new Response(JSON.stringify({ access_token: "A1" })); }
    if (url.includes("files/upload")) { assert.equal(opt.headers.authorization, "Bearer A1"); arg = JSON.parse(opt.headers["dropbox-api-arg"]); uploaded = opt.body; return new Response("{}"); }
    return new Response("", { status: 404 });
  };
  const s = await runBackup({ q, appKey: "k", appSecret: "s", fetcher, log: () => {}, now: Date.parse("2027-01-01T11:15:00Z") });
  assert.equal(s.last_status, "ok"); assert.equal(arg.path, "/Family Financial Plan 2026-Q4 backup 2027-01-01.xlsx"); assert.equal(arg.mode, "add");
  const wb = await readXlsx(uploaded.buffer.slice(uploaded.byteOffset, uploaded.byteOffset + uploaded.byteLength));
  assert.ok(wb.Accounts.length > 10 && wb.Holdings.length > 10 && wb.Transactions, JSON.stringify(Object.fromEntries(Object.entries(wb).map(([k, v]) => [k, v.length]))));
  const all = JSON.stringify(wb);
  assert.ok(!all.includes("SEALED-SIMPLEFIN") && !all.includes("REFRESH-XYZ"), "no credentials in the backup");
  assert.ok(!Object.keys(wb).some(n => /user|sync|backup/i.test(n)));
  const fail = await runBackup({ q, appKey: "k", appSecret: "s", fetcher: async () => new Response("{}", { status: 400 }), log: () => {} });
  assert.equal(fail.last_status, "error");
});
