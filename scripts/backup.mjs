// Quarterly backup (run by .github/workflows/backup.yml, production only): write one .xlsx of the app's data to the
// owner's Dropbox app folder. Needs env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, DROPBOX_APP_KEY, DROPBOX_APP_SECRET.
// Leaves out credentials (sync/backup state), sign-in emails and data the app can rebuild (prices, performance cache).
import { d1Http, dbIds } from "./nightly.mjs";
import { writeXlsx } from "./xlsx-write.mjs";
import { unseal } from "../worker/backup.js";

const TABLES = [
  ["Accounts", "SELECT * FROM accounts ORDER BY label"],
  ["Uploads", "SELECT a.label AS account, s.* FROM snapshots s JOIN accounts a ON a.id = s.account_id ORDER BY s.as_of, a.label"],
  ["Holdings", `SELECT a.label AS account, sn.as_of, se.name AS fund, se.ticker, h.* FROM holdings h JOIN snapshots sn ON sn.id = h.snapshot_id
    JOIN accounts a ON a.id = sn.account_id JOIN securities se ON se.id = h.security_id ORDER BY sn.as_of, a.label`],
  ["Funds", "SELECT * FROM securities ORDER BY name"],
  ["Contributions", "SELECT a.label AS account, f.* FROM cash_flows f JOIN accounts a ON a.id = f.account_id ORDER BY f.date"],
  ["Payday schedules", "SELECT a.label AS account, p.* FROM payday_schedules p JOIN accounts a ON a.id = p.account_id"],
  ["Daily values", "SELECT a.label AS account, d.* FROM daily_values d JOIN accounts a ON a.id = d.account_id ORDER BY d.date, a.label"],
  ["Transactions", "SELECT t.date, t.account_label, t.description, t.amount_cents, c.name AS category, c.kind, t.note, t.source, t.bank_category FROM transactions t LEFT JOIN budget_categories c ON c.id = t.category_id ORDER BY t.date, t.id"],
  ["Budget categories", "SELECT * FROM budget_categories ORDER BY sort"],
  ["Budget rules", "SELECT r.pattern, c.name AS category FROM budget_rules r JOIN budget_categories c ON c.id = r.category_id ORDER BY r.pattern"],
  ["Budget plan", "SELECT * FROM budget_settings"],
  ["Plan settings", "SELECT * FROM plan_settings"],
  ["Scenarios", "SELECT id, name, data, created_at FROM scenarios"],
  ["Targets", "SELECT * FROM targets"],
];
/** Rows → sheet rows: header first; *_cents columns become dollars. */
export function toSheet(rows) {
  if (!rows.length) return [["(none)"]];
  const cols = Object.keys(rows[0]);
  return [cols.map(c => c.replace(/_cents$/, " ($)")), ...rows.map(r => cols.map(c => (c.endsWith("_cents") && typeof r[c] === "number" ? r[c] / 100 : r[c])))];
}
export function fileName(now) {
  const d = new Date(now), day = d.toISOString().slice(0, 10), prev = new Date(d.getTime() - 86400e3);
  return `Family Financial Plan ${prev.getUTCFullYear()}-Q${Math.floor(prev.getUTCMonth() / 3) + 1} backup ${day}.xlsx`;
}

export async function runBackup({ q, appKey, appSecret, fetcher = fetch, log = console.log, now = Date.now() }) {
  const rows = await q("SELECT data FROM backup_state WHERE key = 'dropbox'");
  const state = rows.length ? JSON.parse(rows[0].data) : {};
  const save = async extra => { const s = { ...state, ...extra, last_run: new Date(now).toISOString() }; await q("INSERT INTO backup_state (key, data) VALUES ('dropbox', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data", [JSON.stringify(s)]); return s; };
  if (!state.refresh) { log("backup: Dropbox not connected; skipping"); return save({ last_status: "not_connected", error: "Connect Dropbox under More → Backups." }); }
  const basic = "Basic " + Buffer.from(appKey + ":" + appSecret).toString("base64");
  const tr = await fetcher("https://api.dropboxapi.com/oauth2/token", { method: "POST", headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: await unseal(state.refresh, appSecret) }).toString() });
  const tj = await tr.json().catch(() => ({}));
  if (!tr.ok || !tj.access_token) return save({ last_status: "error", error: "Dropbox refused the saved connection; connect again under More → Backups." });
  const sheets = [];
  for (const [name, sql] of TABLES) sheets.push([name, toSheet(await q(sql))]);
  sheets.unshift(["Read me", [["Family Financial Plan backup"], [`Made ${new Date(now).toISOString()}`],
    ["One sheet per part of the app. Amounts marked ($) are dollars. Leaves out sign-in data, bank connection details and anything the app can rebuild (prices, performance)."]]]);
  const file = writeXlsx(sheets), name = fileName(now);
  const ur = await fetcher("https://content.dropboxapi.com/2/files/upload", { method: "POST", headers: { authorization: "Bearer " + tj.access_token,
    "content-type": "application/octet-stream", "dropbox-api-arg": JSON.stringify({ path: "/" + name, mode: "add", autorename: true, mute: true }) }, body: file });
  if (!ur.ok) return save({ last_status: "error", error: `Dropbox upload failed (${ur.status}).` });
  log(`backup ok: ${name}, ${sheets.length} sheets, ${Math.round(file.length / 1024)} KB`);
  return save({ last_status: "ok", last_file: name, error: null });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf("--env"), env = i > 0 ? process.argv[i + 1] : null;
  if (env !== "production") { console.error("Backups run on production only."); process.exit(2); }
  if (!process.env.DROPBOX_APP_KEY || !process.env.DROPBOX_APP_SECRET) { console.log("backup: Dropbox secrets not set; skipping"); process.exit(0); }
  const q = d1Http({ token: process.env.CLOUDFLARE_API_TOKEN, account: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: dbIds()[env] });
  runBackup({ q, appKey: process.env.DROPBOX_APP_KEY, appSecret: process.env.DROPBOX_APP_SECRET })
    .then(s => process.exit(s.last_status === "error" ? 1 : 0)).catch(e => { console.error("backup failed: " + e.message); process.exit(1); });
}
