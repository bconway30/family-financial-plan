// Budget: categories, the weekly allowance, transactions (CSV now, bank sync later), rules, and plan vs actual views.
import * as B from "../public/budget-math.js";

export const DEFAULT_CATEGORIES = [
  ["Paychecks", "income"], ["Bonus", "income"], ["Other income", "income"],
  ["Mortgage", "fixed"], ["Electric", "fixed"], ["Natural gas", "fixed"], ["Water", "fixed"], ["Cable & internet", "fixed"], ["Phone", "fixed"],
  ["Life insurance", "fixed"], ["Car & boat insurance", "fixed"], ["Car payment", "fixed"], ["Loan payments", "fixed"], ["Memberships & dues", "fixed"],
  ["Education", "fixed"], ["Subscriptions", "fixed"],
  ["Groceries", "flexible"], ["Restaurants & entertainment", "flexible"], ["Gas", "flexible"], ["General & misc", "flexible"], ["Other", "flexible"],
  ["Gifts", "annual"], ["Home improvements", "annual"], ["Travel", "annual"], ["Medical", "annual"],
  ["Savings & investing", "savings"], ["529 contributions", "savings"],
  ["Credit card payments", "transfer"], ["Transfers", "transfer"], ["Not in budget", "ignore"],
];
// Bank categories (Chase, USAA and others) mapped to ours when no rule matches. Unclear ones (e.g. "Bills & Utilities") stay uncategorized.
const BANK_MAP = { groceries: "Groceries", "food & drink": "Restaurants & entertainment", restaurants: "Restaurants & entertainment",
  "restaurants/dining": "Restaurants & entertainment", entertainment: "Restaurants & entertainment", gas: "Gas", "gas/fuel": "Gas",
  shopping: "General & misc", "general merchandise": "General & misc", personal: "General & misc", automotive: "General & misc",
  travel: "Travel", "health & wellness": "Medical", healthcare: "Medical", home: "Home improvements", "home improvement": "Home improvements",
  "gifts & donations": "Gifts", "fees & adjustments": "Other", education: "Education", "credit card payments": "Credit card payments",
  transfer: "Transfers", transfers: "Transfers", paychecks: "Paychecks", "paychecks/salary": "Paychecks", subscriptions: "Subscriptions" };
// Only card issuers' own wording: a bare "autopay" also matches mortgages and utilities, which belong in the budget.
export const CARD_PATTERNS = ["payment thank you", "payment - thank you", "payment-thank you", "chase credit crd", "chase card", "epay chase", "amex epayment",
  "american express ach", "citi card online", "citi autopay", "capital one crcardpmt", "capital one mobile pmt", "discover e-payment", "barclaycard",
  "usaa credit card", "credit card payment", "credit card pmt"];
const DEFAULT_RULES = CARD_PATTERNS.map(p => [p, "Credit card payments"]);

export async function ensureSetup(env) {
  if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM budget_categories").first()).n) return;
  await env.DB.batch(DEFAULT_CATEGORIES.map(([name, kind], i) =>
    env.DB.prepare("INSERT OR IGNORE INTO budget_categories (name, kind, sort) VALUES (?, ?, ?)").bind(name, kind, i)));
  await env.DB.batch(DEFAULT_RULES.map(([p, c]) => env.DB.prepare(
    "INSERT OR IGNORE INTO budget_rules (pattern, category_id) SELECT ?, id FROM budget_categories WHERE name = ?").bind(p, c)));
}

export async function categories(env) {
  return (await env.DB.prepare("SELECT id, name, kind, monthly_cents, sort, active FROM budget_categories ORDER BY sort, name").all()).results;
}
export async function plan(env) {
  const r = await env.DB.prepare("SELECT data FROM budget_settings WHERE key = 'plan'").first();
  return { allowance_cents: 0, ...(r ? JSON.parse(r.data) : {}) };
}
async function rules(env) {
  return (await env.DB.prepare("SELECT id, pattern, category_id FROM budget_rules ORDER BY length(pattern) DESC").all()).results;
}
export function categorize(t, rulesList, cats) {
  const d = t.description.toLowerCase();
  const r = rulesList.find(x => d.includes(x.pattern.toLowerCase()));
  if (r) return r.category_id;
  const name = t.bank_category && BANK_MAP[t.bank_category.toLowerCase()];
  const c = name && cats.find(x => x.name === name && x.active);
  return c ? c.id : null;
}
const txnsIn = async (env, start, end) => (await env.DB.prepare(
  "SELECT id, account_label, source, date, description, amount_cents, category_id, bank_category, pending, note FROM transactions WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC")
  .bind(start, end).all()).results;

export async function summary(env, today) {
  await ensureSetup(env);
  const cats = await categories(env), p = await plan(env);
  const from = B.addDays(B.weekStart(today), -7 * 11), y0 = today.slice(0, 4) + "-01-01";
  const t = await txnsIn(env, from < y0 ? from : y0, B.addDays(today, 7));
  const m = B.range("month", today), yr = B.range("year", today);
  const yEnd = today;                                  // year to date, from the first transaction if that's later than Jan 1
  const first = (await env.DB.prepare("SELECT MIN(date) AS d FROM transactions").first()).d;
  const yStart = first && first > yr.start ? first : yr.start;
  const inR = (s, e) => t.filter(x => x.date >= s && x.date <= e);
  const uncat = (await env.DB.prepare("SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL").first()).n;
  const last = await env.DB.prepare("SELECT MAX(date) AS d, COUNT(*) AS n FROM transactions").first();
  return {
    today, allowance_cents: p.allowance_cents, categories: cats, uncategorized: uncat, last_date: last.d, count: last.n,
    week: B.weekStatus(t, cats, p.allowance_cents, today),
    month: { ...m, plan: B.planFor(cats, p.allowance_cents, m.start, m.end), plan_to_date: B.planFor(cats, p.allowance_cents, m.start, today),
      actual: B.actualFor(inR(m.start, m.end), cats) },
    year: { start: yStart, end: yEnd, plan: B.planFor(cats, p.allowance_cents, yStart, yEnd), actual: B.actualFor(inR(yStart, yEnd), cats) },
    trend: B.weeklyTrend(t, cats, today, 12),
  };
}

export async function periodView(env, period, date, today = null) {
  await ensureSetup(env);
  const cats = await categories(env), p = await plan(env), r = B.range(period, date);
  // The month's week list shows whole Sunday-Saturday weeks, so each compares fairly with the weekly allowance.
  const wide = period === "month" ? await txnsIn(env, B.weekStart(r.start), B.addDays(B.weekStart(r.end), 6)) : null;
  const t = wide ? wide.filter(x => x.date >= r.start && x.date <= r.end) : await txnsIn(env, r.start, r.end);
  const months = period === "year" ? Array.from({ length: 12 }, (_, i) => {
    const s = `${date.slice(0, 4)}-${String(i + 1).padStart(2, "0")}-01`, e = B.monthEnd(s);
    return { month: s.slice(0, 7), plan: B.planFor(cats, p.allowance_cents, s, e), actual: B.actualFor(t.filter(x => x.date >= s && x.date <= e), cats) };
  }) : null;
  const weeks = period === "month" ? (() => { const out = []; for (let s = B.weekStart(r.start); s <= r.end && !(today && s > today); s = B.addDays(s, 7)) {
    const e = B.addDays(s, 6); out.push({ start: s, end: e, spent: B.actualFor(wide.filter(x => x.date >= s && x.date <= e), cats).flexible, open: !!today && e >= today }); } return out; })() : null;
  return { period, ...r, allowance_cents: p.allowance_cents, categories: cats, plan: B.planFor(cats, p.allowance_cents, r.start, r.end),
    actual: B.actualFor(t, cats), transactions: period === "year" ? [] : t, months, weeks };
}

// ---------- changes ----------
const MAX = 3000;
export function checkTxn(t) {
  const date = B.toIsoDate(t.date), desc = B.cleanDescription(t.description), amt = Number.isInteger(t.amount_cents) ? t.amount_cents : null;
  if (!date || date < "2000-01-01" || date > "2100-01-01") return { error: "Bad date." };
  if (!desc) return { error: "Missing description." };
  if (amt === null || Math.abs(amt) > 1e10) return { error: "Bad amount." };
  return { t: { date, description: desc, amount_cents: amt, bank_category: t.bank_category ? String(t.bank_category).slice(0, 40) : null, pending: t.pending ? 1 : 0 } };
}
const checkAccount = a => { const s = String(a ?? "").trim(); return s.length >= 1 && s.length <= 40 ? s : null; };

export async function importTxns(env, body, commit) {
  await ensureSetup(env);
  const account = checkAccount(body.account);
  if (!account) return { error: "Choose or type an account name (up to 40 characters)." };
  if (!Array.isArray(body.txns) || !body.txns.length || body.txns.length > MAX) return { error: `Expected 1 to ${MAX} transactions.` };
  const clean = [], errors = [];
  body.txns.forEach((t, i) => { const c = checkTxn(t); c.error ? errors.push(`Row ${i + 1}: ${c.error}`) : clean.push(c.t); });
  if (errors.length) return { error: errors.slice(0, 5).join(" ") };
  const keyed = B.dedupeKeys(account, clean.filter(t => !t.pending));
  const existing = new Set();
  for (let i = 0; i < keyed.length; i += 90) {
    const part = keyed.slice(i, i + 90);
    for (const r of (await env.DB.prepare(`SELECT dedupe_key FROM transactions WHERE dedupe_key IN (${part.map(() => "?").join(",")})`).bind(...part.map(t => t.dedupe_key)).all()).results) existing.add(r.dedupe_key);
  }
  let fresh = keyed.filter(t => !existing.has(t.dedupe_key));
  // Skip rows the bank sync already brought in for this account (same amount, same or nearly the same date), so a CSV
  // for older history can overlap the synced months safely.
  let synced = 0;
  if (fresh.length) {
    const lo = fresh.reduce((m, t) => (t.date < m ? t.date : m), "9999"), hi = fresh.reduce((m, t) => (t.date > m ? t.date : m), "0000");
    const have = (await env.DB.prepare("SELECT date, amount_cents, description FROM transactions WHERE source = 'sync' AND lower(account_label) = lower(?) AND date BETWEEN ? AND ?")
      .bind(account, B.addDays(lo, -4), B.addDays(hi, 4)).all()).results;
    const dup = B.alreadySaved(fresh, have);
    synced = dup.size; fresh = fresh.filter((t, i) => !dup.has(i));
  }
  const cats = await categories(env), rl = await rules(env);
  for (const t of fresh) t.category_id = categorize(t, rl, cats);
  if (commit && fresh.length) {
    for (let i = 0; i < fresh.length; i += 50) await env.DB.batch(fresh.slice(i, i + 50).map(t => env.DB.prepare(
      `INSERT OR IGNORE INTO transactions (account_label, source, dedupe_key, date, description, amount_cents, category_id, bank_category, pending)
       VALUES (?, 'csv', ?, ?, ?, ?, ?, ?, 0)`).bind(account, t.dedupe_key, t.date, t.description, t.amount_cents, t.category_id, t.bank_category)));
  }
  const dates = fresh.map(t => t.date).sort();
  return { account, new: fresh.length, duplicates: keyed.length - fresh.length - synced, already_synced: synced, pending_skipped: clean.length - keyed.length,
    categorized: fresh.filter(t => t.category_id).length, first: dates[0] || null, last: dates[dates.length - 1] || null, saved: commit ? fresh.length : 0 };
}

export async function addManual(env, b) {
  await ensureSetup(env);
  const account = checkAccount(b.account) || "Cash";
  const c = checkTxn(b); if (c.error) return c;
  const cat = b.category_id ? Number(b.category_id) : null;
  const key = `manual|${crypto.randomUUID()}`;
  await env.DB.prepare(`INSERT INTO transactions (account_label, source, dedupe_key, date, description, amount_cents, category_id, note)
    VALUES (?, 'manual', ?, ?, ?, ?, ?, ?)`).bind(account, key, c.t.date, c.t.description, c.t.amount_cents, cat, b.note ? String(b.note).slice(0, 120) : null).run();
  return { ok: true };
}

export async function updateTxn(env, id, b) {
  const t = await env.DB.prepare("SELECT id, description FROM transactions WHERE id = ?").bind(id).first();
  if (!t) return { status: 404 };
  const cat = b.category_id === null || b.category_id === "" ? null : Number(b.category_id);
  if (cat !== null && !(await env.DB.prepare("SELECT 1 FROM budget_categories WHERE id = ?").bind(cat).first())) return { error: "Unknown category." };
  await env.DB.prepare("UPDATE transactions SET category_id = ?, note = ? WHERE id = ?").bind(cat, b.note ? String(b.note).slice(0, 120) : null, id).run();
  let applied = 0;
  if (b.rule && cat !== null) {
    const pattern = String(b.rule).trim().toLowerCase().slice(0, 60);
    if (pattern.length < 3) return { error: "A rule needs at least 3 characters." };
    await env.DB.prepare("INSERT INTO budget_rules (pattern, category_id) VALUES (?, ?) ON CONFLICT(pattern) DO UPDATE SET category_id = excluded.category_id").bind(pattern, cat).run();
    const r = await env.DB.prepare("UPDATE transactions SET category_id = ? WHERE category_id IS NULL AND instr(lower(description), ?) > 0").bind(cat, pattern).run();
    applied = (r.meta && r.meta.changes) || 0;
  }
  return { ok: true, applied };
}

export async function saveCategories(env, list) {
  if (!Array.isArray(list) || list.length > 80) return { error: "Expected up to 80 categories." };
  const stmts = [];
  for (const [i, c] of list.entries()) {
    const name = String(c.name ?? "").trim();
    if (!name || name.length > 40) return { error: "Each category needs a name (up to 40 characters)." };
    if (!B.KINDS.includes(c.kind)) return { error: `"${name}": unknown kind.` };
    const m = c.monthly_cents === null || c.monthly_cents === "" || c.monthly_cents === undefined ? null : Number(c.monthly_cents);
    if (m !== null && (!Number.isInteger(m) || m < 0 || m > 1e9)) return { error: `"${name}": bad monthly amount.` };
    const active = c.active === false ? 0 : 1;
    stmts.push(c.id ? env.DB.prepare("UPDATE budget_categories SET name = ?, kind = ?, monthly_cents = ?, sort = ?, active = ? WHERE id = ?").bind(name, c.kind, m, i, active, Number(c.id))
      : env.DB.prepare("INSERT INTO budget_categories (name, kind, monthly_cents, sort, active) VALUES (?, ?, ?, ?, ?)").bind(name, c.kind, m, i, active));
  }
  try { await env.DB.batch(stmts); } catch (e) { return { error: /UNIQUE/.test(String(e)) ? "Two categories have the same name." : "Couldn't save." }; }
  return { ok: true };
}

export async function savePlan(env, b) {
  const a = Number(b.allowance_cents);
  if (!Number.isInteger(a) || a < 0 || a > 1e8) return { error: "Weekly allowance must be a dollar amount." };
  await env.DB.prepare("INSERT INTO budget_settings (key, data) VALUES ('plan', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data")
    .bind(JSON.stringify({ allowance_cents: a })).run();
  return { ok: true };
}

const SORTS = { newest: "date DESC, id DESC", oldest: "date ASC, id ASC", largest: "abs(amount_cents) DESC, date DESC", smallest: "abs(amount_cents) ASC, date DESC" };
export async function listTxns(env, q) {
  const where = [], args = [];
  if (q.start) { where.push("date >= ?"); args.push(q.start); }
  if (q.end) { where.push("date <= ?"); args.push(q.end); }
  if (q.uncategorized) where.push("category_id IS NULL");
  if (q.category) { where.push("category_id = ?"); args.push(Number(q.category)); }
  const text = String(q.search || "").trim().toLowerCase().slice(0, 40);
  if (text) {   // "contains", case-insensitive, in the description, note or account name
    const like = "%" + text.replace(/[\\%_]/g, m => "\\" + m) + "%";
    where.push("(lower(description) LIKE ? ESCAPE '\\' OR lower(coalesce(note, '')) LIKE ? ESCAPE '\\' OR lower(account_label) LIKE ? ESCAPE '\\')"); args.push(like, like, like);
  }
  const w = where.length ? "WHERE " + where.join(" AND ") : "";
  const rows = (await env.DB.prepare(`SELECT id, account_label, source, date, description, amount_cents, category_id, bank_category, note
    FROM transactions ${w} ORDER BY ${SORTS[q.sort] || SORTS.newest} LIMIT 300`).bind(...args).all()).results;
  const tot = await env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents END), 0) AS out_cents,
    COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents END), 0) AS in_cents FROM transactions ${w}`).bind(...args).first();
  const accounts = (await env.DB.prepare("SELECT DISTINCT account_label FROM transactions ORDER BY account_label").all()).results.map(r => r.account_label);
  return { transactions: rows, total: tot.n, out_cents: tot.out_cents, in_cents: tot.in_cents, accounts };
}

export async function deleteTxn(env, id) {
  const r = await env.DB.prepare("DELETE FROM transactions WHERE id = ?").bind(id).run();
  return r.meta && r.meta.changes ? { ok: true } : { status: 404 };
}

// ---------- bank sync status (the sync itself runs in scripts/sync.mjs) ----------
export async function syncStatus(env) {
  const r = await env.DB.prepare("SELECT data FROM sync_state WHERE key = 'simplefin'").first();
  const s = r ? JSON.parse(r.data) : {};
  const accounts = (await env.DB.prepare(`SELECT sa.sfin_id AS id, sa.label, sa.bank, sa.last_seen, sa.good_through,
      (SELECT COUNT(*) FROM transactions t WHERE t.dedupe_key LIKE 'sync|' || sa.sfin_id || '|%') AS txns
    FROM sync_accounts sa ORDER BY sa.label`).all()).results;
  return { connected: !!s.access, last_run: s.last_run || null, last_ok: s.last_ok || null, status: s.last_status || "never", errors: s.errors || [],
    added: s.added ?? null, skipped_uploaded: s.skipped_uploaded ?? null, accounts };
}
export async function renameSyncAccount(env, id, b) {
  const label = String(b.label ?? "").trim();
  if (!label || label.length > 40) return { error: "A name needs 1 to 40 characters." };
  if (/\d{4,}/.test(label)) return { error: "Leave account numbers out of the name." };
  const a = await env.DB.prepare("SELECT label FROM sync_accounts WHERE sfin_id = ?").bind(id).first();
  if (!a) return { status: 404 };
  await env.DB.batch([env.DB.prepare("UPDATE sync_accounts SET label = ? WHERE sfin_id = ?").bind(label, id),
    env.DB.prepare("UPDATE transactions SET account_label = ? WHERE dedupe_key LIKE ? OR account_label = ?").bind(label, `sync|${id}|%`, a.label)]);   // CSV rows under the old name follow
  return { ok: true };
}
