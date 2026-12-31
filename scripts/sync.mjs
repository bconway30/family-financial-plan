// Bank sync (run by .github/workflows/nightly.yml for production only): read-only transactions from SimpleFIN Bridge.
//   node scripts/sync.mjs --env production
// Needs env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and SIMPLEFIN_SETUP_TOKEN (a GitHub secret). The setup token is
// claimed once for an access URL, stored in D1 encrypted with a key derived from the setup token, so the database copy is
// useless without the GitHub secret. Only posted transactions' date, description and amount are kept, under your label.
import { d1Http, dbIds } from "./nightly.mjs";
import { categorize } from "../worker/budget.js";
import { cleanDescription, alreadySaved, addDays } from "../public/budget-math.js";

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

/** SimpleFIN's advice about long date ranges ("exceeds limit…capped", "exceeds recommended range of 45 days"): not a failure. */
const isCap = m => /requested date range exceeds/i.test(m);

/** SimpleFIN account set → { accounts: [{id, bank, name}], txns: [{sfin_id, id, date, description, amount_cents}] } (posted only). */
export function readAccountSet(set) {
  const conns = new Map((set.connections || []).map(c => [c.conn_id, c.name]));
  const accounts = [], txns = [];
  for (const a of set.accounts || []) {
    const bank = conns.get(a.conn_id) || a.org?.name || a.org_name || "";
    accounts.push({ id: String(a.id), bank, name: a.name || "", conn: a.conn_id, updated: +a["balance-date"] || 0 });
    for (const t of a.transactions || []) {
      if (t.pending || !t.posted) continue;
      const amt = Math.round(parseFloat(t.amount) * 100);
      if (!isFinite(amt)) continue;
      txns.push({ sfin_id: String(a.id), id: String(t.id), date: etDate(t.transacted_at || t.posted), description: cleanDescription(t.description || t.payee || "") || "(no description)", amount_cents: amt });
    }
  }
  const errors = [...(set.errlist || []).map(e => e.msg || e.message || e.code || JSON.stringify(e)), ...(set.errors || [])].map(String).slice(0, 10);
  // Which accounts an error is about: named by account or connection; an error naming neither could be any of them.
  const real = (set.errlist || []).filter(e => !isCap(String(e.msg || e.message || e.code || "")));
  const loose = (set.errors || []).some(m => !isCap(String(m))) && !real.length;
  const failed = new Set(accounts.filter(a => loose || real.some(e => e.account_id ? String(e.account_id) === a.id : e.conn_id ? e.conn_id === a.conn : true)).map(a => a.id));
  return { accounts, txns, errors, failed };
}

// While SimpleFIN is still collecting from the banks it redirects back to the same address ("not ready yet"): wait and ask again.
// Six tries a run over about five minutes; two scheduled runs stay well inside its limit of about 24 requests a day.
const WAITS = [10, 20, 40, 80, 150];
const pause = s => new Promise(r => setTimeout(r, s * 1000));
const fail = msg => Object.assign(new Error(msg), { user: true });

/** One sync. Whatever goes wrong, the failure is saved so the app can show it. */
export async function runSync(o) {
  try { return await syncOnce(o); }
  catch (e) {
    const { q, log = console.log, now = Date.now() } = o;
    // Only messages written here reach the app and the log; anything else could repeat an address or a query.
    const msg = e.user ? e.message : "The sync stopped unexpectedly. The next scheduled run will try again.";
    log(`bank sync error: ${msg}${e.user ? "" : ` (${e.name})`}`);
    const rows = await q("SELECT data FROM sync_state WHERE key = 'simplefin'");
    const s = { ...(rows.length ? JSON.parse(rows[0].data) : {}), last_run: new Date(now).toISOString(), last_status: "error", errors: [msg], added: 0, skipped_uploaded: 0 };
    await q("INSERT INTO sync_state (key, data) VALUES ('simplefin', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data", [JSON.stringify(s)]);
    return s;
  }
}

async function syncOnce({ q, setupToken, fetcher = fetch, log = console.log, now = Date.now(), wait = pause }) {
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
    await save(state);                                   // a setup token works once, so keep the connection before anything else can fail
    log("bank sync: connected a new SimpleFIN setup token");
  }
  if (!state.access) return finish("not_connected", { errors: [] });

  // 2. Fetch posted transactions from a week before the date every account is known to be complete through (so nothing is
  //    lost while a bank connection is down), or as far back as SimpleFIN goes the first time.
  const u = new URL(await open(state.access, key));
  const auth = "Basic " + Buffer.from(decodeURIComponent(u.username) + ":" + decodeURIComponent(u.password)).toString("base64");
  u.username = ""; u.password = "";
  const base = u.toString().replace(/\/$/, ""), full = Math.floor((now - 89 * 86400e3) / 1000);   // SimpleFIN caps history at 90 days
  const prior = await q("SELECT sfin_id, label, good_through, last_seen FROM sync_accounts");
  // Accounts gone from SimpleFIN for over 90 days no longer hold the start date back.
  const live = prior.filter(a => !a.last_seen || Date.parse(a.last_seen) > now - 90 * 86400e3);
  const oldest = live.length && live.every(a => a.good_through) ? live.map(a => a.good_through).sort()[0] : null;
  const since = oldest ? Math.max(full, Math.floor((Date.parse(oldest) - 7 * 86400e3) / 1000)) : full;
  let tries = 0;                                         // shared by every request in this run
  const get = async (start, ids = []) => {
    const url = `${base}/accounts?version=2&start-date=${start}${ids.map(id => "&account=" + encodeURIComponent(id)).join("")}`;
    for (;;) {
      let r = null, why = "couldn't be reached";
      try { r = await fetcher(url, { headers: { authorization: auth }, redirect: "manual", signal: AbortSignal.timeout(90000) });
        if (r.ok) return readAccountSet(await r.json());
      } catch { r = null; }                              // no connection, timed out, or the answer was cut off
      if (r) {
        if (r.status === 402) throw fail("SimpleFIN says the subscription needs payment. Sign in to SimpleFIN Bridge to renew it.");
        if (r.status === 403) throw fail("SimpleFIN refused the connection. It may have been revoked; make a new setup token.");
        if (r.status === 429) throw fail("SimpleFIN's daily request limit was reached. The next scheduled run will try again.");
        if (r.status >= 300 && r.status < 400) {
          const to = r.headers.get("location");
          // Never followed: the credential only ever goes to the saved address.
          if (to && new URL(to, url).origin !== new URL(url).origin) throw fail("SimpleFIN pointed to a different address, so the sync stopped.");
          why = "was still collecting data from your banks";
        } else if (r.status >= 500) why = "had a problem on its side";
        else throw fail(`SimpleFIN returned ${r.status}.`);
      }
      if (tries >= WAITS.length) throw fail(`SimpleFIN ${why}. The next scheduled run will try again.`);
      log(`bank sync: SimpleFIN ${why}; waiting ${WAITS[tries]} seconds`);
      await wait(WAITS[tries++]);
    }
  };
  let set;
  const known = new Map(prior.map(x => [x.sfin_id, x.label]));
  try {
    set = await get(since);
    // An account seen for the first time (added in SimpleFIN later) gets its full history, not just the last week.
    const fresh = set.accounts.filter(a => !known.has(a.id)).map(a => a.id);
    if (since > full && fresh.length) {
      const more = await get(full, fresh);
      set.txns = set.txns.filter(t => !fresh.includes(t.sfin_id)).concat(more.txns.filter(t => fresh.includes(t.sfin_id)));
      set.errors.push(...more.errors); for (const id of more.failed) set.failed.add(id);
    }
  } catch (e) { if (e.user) return finish("error", { errors: [e.message] }); throw e; }
  set.errors = set.errors.filter(m => !isCap(m));   // expected on a full-history pull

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
    const other = await q("SELECT account_label, date, amount_cents, description FROM transactions WHERE source != 'sync' AND date BETWEEN ? AND ?", [addDays(lo, -4), addDays(hi, 4)]);
    for (const label of new Set(fresh.map(t => t.label.toLowerCase()))) {
      const mine = fresh.filter(t => t.label.toLowerCase() === label);
      for (const i of alreadySaved(mine, other.filter(o => o.account_label.toLowerCase() === label))) csvDupes.add(mine[i].dedupe_key);
    }
  }
  const insert = fresh.filter(t => !csvDupes.has(t.dedupe_key)).map(t => ({ ...t, category_id: cats.length ? categorize(t, rules, cats) : null }));
  for (let i = 0; i < insert.length; i += 200) {
    await q(`INSERT OR IGNORE INTO transactions (account_label, source, dedupe_key, date, description, amount_cents, category_id, pending)
      SELECT json_extract(j.value,'$.label'), 'sync', json_extract(j.value,'$.dedupe_key'), json_extract(j.value,'$.date'), json_extract(j.value,'$.description'),
             json_extract(j.value,'$.amount_cents'), json_extract(j.value,'$.category_id'), 0 FROM json_each(?) j WHERE true`, [JSON.stringify(insert.slice(i, i + 200))]);
  }
  // 5. Only now that rows are saved: move each healthy account's "complete through" date up to the bank's own update time.
  const before = new Map(prior.map(a => [a.sfin_id, a.good_through])), stale = [];
  for (const a of set.accounts) {
    const upd = a.updated ? Math.min(now, a.updated * 1000) : now, was = before.get(a.id);
    let good = was || null;
    if (!set.failed.has(a.id)) {
      const iso = new Date(upd).toISOString();
      if (!was || iso > was) { good = iso; await q("UPDATE sync_accounts SET good_through = ? WHERE sfin_id = ?", [iso, a.id]); }
      if (was && Date.parse(was) < now - 89 * 86400e3 && iso > was) set.errors.push(`${known.get(a.id)} was disconnected for over 89 days, further back than SimpleFIN keeps. Upload a CSV from ${was.slice(0, 10)} to fill the gap.`);
    }
    if (good && Date.parse(good) < now - 4 * 86400e3) stale.push([known.get(a.id), good]);
  }
  const listed = new Set(set.accounts.map(a => a.id));
  for (const a of prior) if (!listed.has(a.sfin_id) && a.last_seen && Date.parse(a.last_seen) > now - 30 * 86400e3) stale.push([a.label, a.good_through]);
  for (const [label, d] of stale) set.errors.push(`${label} hasn't updated since ${d ? d.slice(0, 10) : "it was added"}. Check it in SimpleFIN Bridge; missed transactions are picked up once it reconnects.`);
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
