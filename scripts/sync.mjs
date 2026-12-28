// Bank sync (run by .github/workflows/nightly.yml for production only): read-only transactions from SimpleFIN Bridge.
//   node scripts/sync.mjs --env production
// Needs env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and SIMPLEFIN_SETUP_TOKEN (a GitHub secret). The setup token is
// claimed once for an access URL, stored in D1 encrypted with a key derived from the setup token, so the database copy is
// useless without the GitHub secret. Only posted transactions' date, description and amount are kept, under your label.
import { d1Http, dbIds } from "./nightly.mjs";
import { categorize } from "../worker/budget.js";
import { cleanDescription } from "../public/budget-math.js";

const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => Buffer.from(buf).toString("base64"), unb64 = s => new Uint8Array(Buffer.from(s, "base64"));
async function aesKey(keyB64) {
  const raw = unb64(keyB64 || "");
  if (raw.length !== 32) throw new Error("Encryption key must be 32 bytes.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function seal(text, keyB64) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return "v1:" + b64(iv) + ":" + b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(keyB64), enc.encode(text)));
}
export async function open(sealed, keyB64) {
  const [v, iv, ct] = String(sealed).split(":");
  if (v !== "v1") throw new Error("Unknown sealed format.");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(keyB64), unb64(ct)));
}
const sha256 = async s => b64(await crypto.subtle.digest("SHA-256", enc.encode(s)));
/** AES key for the stored access URL: SHA-256 of a fixed label and the setup token (kept only in GitHub secrets). */
export const keyFromToken = async token => b64(await crypto.subtle.digest("SHA-256", enc.encode("ffp-simplefin-access-v1|" + token.trim())));

/** Default label from the bank and account names, without long digit runs (no account numbers). */
export function cleanLabel(bank, name) {
  const s = `${bank || ""} ${name || ""}`.replace(/[#*xX.]*\d{3,}/g, "").replace(/[()\[\]]/g, " ").replace(/\s+/g, " ").trim();
  return (s || "Bank account").slice(0, 40);
}
const etDate = unix => new Date(unix * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

/** SimpleFIN account set → { accounts: [{id, bank, name}], txns: [{sfin_id, id, date, description, amount_cents}] } (posted only). */
export function readAccountSet(set) {
  const conns = new Map((set.connections || []).map(c => [c.conn_id, c.name]));
  const accounts = [], txns = [];
  for (const a of set.accounts || []) {
    const bank = conns.get(a.conn_id) || a.org?.name || a.org_name || "";
    accounts.push({ id: String(a.id), bank, name: a.name || "" });
    for (const t of a.transactions || []) {
      if (t.pending || !t.posted) continue;
      const amt = Math.round(parseFloat(t.amount) * 100);
      if (!isFinite(amt)) continue;
      txns.push({ sfin_id: String(a.id), id: String(t.id), date: etDate(t.transacted_at || t.posted), description: cleanDescription(t.description || t.payee || "") || "(no description)", amount_cents: amt });
    }
  }
  const errors = [...(set.errlist || []).map(e => e.msg || e.message || e.code || JSON.stringify(e)), ...(set.errors || [])].map(String).slice(0, 10);
  return { accounts, txns, errors };
}

export async function runSync({ q, setupToken, fetcher = fetch, log = console.log, now = Date.now() }) {
  if (!setupToken || !setupToken.trim()) {
    const rows0 = await q("SELECT data FROM sync_state WHERE key = 'simplefin'");
    const st = rows0.length ? JSON.parse(rows0[0].data) : {};
    const s = { ...st, last_run: new Date(now).toISOString(), last_status: st.access ? "error" : "not_connected",
      errors: st.access ? ["The SIMPLEFIN_SETUP_TOKEN GitHub secret is missing; it's needed to unlock the saved connection."] : [] };
    await q("INSERT INTO sync_state (key, data) VALUES ('simplefin', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data", [JSON.stringify(s)]);
    log("bank sync: " + s.last_status); return s;
  }
  const key = await keyFromToken(setupToken);
  const rows = await q("SELECT data FROM sync_state WHERE key = 'simplefin'");
  const state = rows.length ? JSON.parse(rows[0].data) : {};
  const save = s => q("INSERT INTO sync_state (key, data) VALUES ('simplefin', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data", [JSON.stringify(s)]);
  const finish = async (status, extra = {}) => { const s = { ...state, ...extra, last_run: new Date(now).toISOString(), last_status: status }; await save(s); log(`bank sync ${status}: ${JSON.stringify({ ...extra, access: undefined })}`); return s; };

  // 1. Claim a new setup token once.
  if (setupToken && (await sha256(setupToken.trim())) !== state.token_fp) {
    let claimUrl;
    try { claimUrl = Buffer.from(setupToken.trim(), "base64").toString("utf8"); new URL(claimUrl); } catch { return finish("error", { errors: ["The setup token isn't valid. Copy it again from SimpleFIN Bridge."] }); }
    const r = await fetcher(claimUrl, { method: "POST", headers: { "content-length": "0" } });
    if (!r.ok) return finish("error", { errors: [r.status === 403 ? "This setup token was already used or is invalid. Make a new one in SimpleFIN Bridge and replace the GitHub secret." : `Claim failed (${r.status}).`] });
    state.access = await seal((await r.text()).trim(), key);
    state.token_fp = await sha256(setupToken.trim());
    log("bank sync: connected a new SimpleFIN setup token");
  }
  if (!state.access) return finish("not_connected", { errors: [] });

  // 2. Fetch posted transactions since the last run (with a week's overlap), or the last 90 days the first time.
  const u = new URL(await open(state.access, key));
  const auth = "Basic " + Buffer.from(decodeURIComponent(u.username) + ":" + decodeURIComponent(u.password)).toString("base64");
  u.username = ""; u.password = "";
  const base = u.toString().replace(/\/$/, ""), full = Math.floor((now - 89 * 86400e3) / 1000);   // SimpleFIN caps history at 90 days
  const since = state.last_ok ? Math.floor((Date.parse(state.last_ok) - 7 * 86400e3) / 1000) : full;
  const get = async (start, ids = []) => {
    const r = await fetcher(`${base}/accounts?version=2&start-date=${start}${ids.map(id => "&account=" + encodeURIComponent(id)).join("")}`, { headers: { authorization: auth } });
    if (r.status === 403) throw Object.assign(new Error("SimpleFIN refused the connection. It may have been revoked; make a new setup token."), { user: true });
    if (!r.ok) throw Object.assign(new Error(`SimpleFIN returned ${r.status}.`), { user: true });
    return readAccountSet(await r.json());
  };
  let set;
  const known = new Map((await q("SELECT sfin_id, label FROM sync_accounts")).map(x => [x.sfin_id, x.label]));
  try {
    set = await get(since);
    // An account seen for the first time (added in SimpleFIN later) gets its full history, not just the last week.
    const fresh = set.accounts.filter(a => !known.has(a.id)).map(a => a.id);
    if (state.last_ok && fresh.length) {
      const more = await get(full, fresh);
      set.txns = set.txns.filter(t => !fresh.includes(t.sfin_id)).concat(more.txns.filter(t => fresh.includes(t.sfin_id)));
      set.errors.push(...more.errors);
    }
  } catch (e) { if (e.user) return finish("error", { errors: [e.message] }); throw e; }
  set.errors = set.errors.filter(m => !/date range exceeds limit|was capped/i.test(m));   // expected on a full-history pull

  // 3. Labels: keep yours; new accounts get "Bank + account name" without numbers.
  const today = new Date(now).toISOString().slice(0, 10);
  for (const a of set.accounts) {
    if (!known.has(a.id)) known.set(a.id, cleanLabel(a.bank, a.name));
    await q(`INSERT INTO sync_accounts (sfin_id, label, bank, last_seen) VALUES (?, ?, ?, ?)
      ON CONFLICT(sfin_id) DO UPDATE SET bank = excluded.bank, last_seen = excluded.last_seen`, [a.id, known.get(a.id), (a.bank || "").slice(0, 60), today]);
  }

  // Tidy earlier rows saved before descriptions were cleaned of masked account numbers (one-time, cheap).
  for (const r of await q("SELECT id, description FROM transactions WHERE description GLOB '*[*Xx#][*Xx#]*[0-9][0-9]*' OR description GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*'")) {
    const c = cleanDescription(r.description) || "(no description)";
    if (c !== r.description) await q("UPDATE transactions SET description = ? WHERE id = ?", [c, r.id]);
  }

  // 4. New transactions only; skip ones you already uploaded by CSV (same account label, date and amount).
  const cats = await q("SELECT id, name, kind, active FROM budget_categories");
  const rules = await q("SELECT pattern, category_id FROM budget_rules ORDER BY length(pattern) DESC");
  const fresh = [];
  for (let i = 0; i < set.txns.length; i += 80) {
    const part = set.txns.slice(i, i + 80).map(t => ({ ...t, label: known.get(t.sfin_id), dedupe_key: `sync|${t.sfin_id}|${t.id}` }));
    const have = new Set((await q(`SELECT dedupe_key FROM transactions WHERE dedupe_key IN (${part.map(() => "?").join(",")})`, part.map(t => t.dedupe_key))).map(x => x.dedupe_key));
    for (const t of part) if (!have.has(t.dedupe_key)) fresh.push(t);
  }
  const csvDupes = new Set();
  if (fresh.length) {
    const lo = fresh.reduce((m, t) => (t.date < m ? t.date : m), "9999"), hi = fresh.reduce((m, t) => (t.date > m ? t.date : m), "0000");
    const other = await q("SELECT account_label, date, amount_cents FROM transactions WHERE source != 'sync' AND date BETWEEN ? AND ?", [lo, hi]);
    const counts = new Map();
    for (const o of other) { const k = `${o.account_label.toLowerCase()}|${o.date}|${o.amount_cents}`; counts.set(k, (counts.get(k) || 0) + 1); }
    for (const t of fresh) { const k = `${t.label.toLowerCase()}|${t.date}|${t.amount_cents}`; if (counts.get(k)) { counts.set(k, counts.get(k) - 1); csvDupes.add(t.dedupe_key); } }
  }
  const insert = fresh.filter(t => !csvDupes.has(t.dedupe_key)).map(t => ({ ...t, category_id: cats.length ? categorize(t, rules, cats) : null }));
  for (let i = 0; i < insert.length; i += 200) {
    await q(`INSERT OR IGNORE INTO transactions (account_label, source, dedupe_key, date, description, amount_cents, category_id, pending)
      SELECT json_extract(j.value,'$.label'), 'sync', json_extract(j.value,'$.dedupe_key'), json_extract(j.value,'$.date'), json_extract(j.value,'$.description'),
             json_extract(j.value,'$.amount_cents'), json_extract(j.value,'$.category_id'), 0 FROM json_each(?) j WHERE true`, [JSON.stringify(insert.slice(i, i + 200))]);
  }
  return finish(set.errors.length ? "partial" : "ok", { last_ok: new Date(now).toISOString(), errors: set.errors, added: insert.length,
    skipped_uploaded: csvDupes.size, accounts: set.accounts.length });
}

// ---------- command line ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf("--env"), env = i > 0 ? process.argv[i + 1] : null;
  if (env !== "production") { console.error("Bank sync runs on production only (real data never goes to the preview)."); process.exit(2); }
  const q = d1Http({ token: process.env.CLOUDFLARE_API_TOKEN, account: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: dbIds()[env] });
  runSync({ q, setupToken: process.env.SIMPLEFIN_SETUP_TOKEN || "" })
    .then(s => process.exit(s.last_status === "error" ? 1 : 0))
    .catch(e => { console.error("bank sync failed: " + e.message); process.exit(1); });
}
