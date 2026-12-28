// Budget math shared by the browser and the tests. Weeks run Sunday to Saturday. Amounts are cents; negative = money out.
export const KINDS = ["income", "fixed", "flexible", "annual", "savings", "transfer", "ignore"];
export const KIND_LABEL = { income: "Income", fixed: "Fixed bills", flexible: "Flexible spending", annual: "Annual & lumpy", savings: "Savings",
  transfer: "Transfers (not counted)", ignore: "Not counted" };
export const PLANNED = ["income", "fixed", "annual", "savings"];   // kinds with their own plan amount; flexible uses the weekly allowance

const D = s => new Date(s + "T00:00:00Z");
export const iso = d => d.toISOString().slice(0, 10);
export function addDays(s, n) { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); }
export function weekStart(s) { const d = D(s); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return iso(d); }   // Sunday
export function monthStart(s) { return s.slice(0, 7) + "-01"; }
export function monthEnd(s) { const d = D(monthStart(s)); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return iso(d); }
export const daysBetween = (a, b) => Math.round((D(b) - D(a)) / 86400000);
export function range(period, date) {
  if (period === "week") { const s = weekStart(date); return { start: s, end: addDays(s, 6) }; }
  if (period === "month") return { start: monthStart(date), end: monthEnd(date) };
  return { start: date.slice(0, 4) + "-01-01", end: date.slice(0, 4) + "-12-31" };
}

/** Plan for a date range: income, fixed, annual and savings are prorated from their monthly amount by days; flexible is the weekly allowance by days. */
export function planFor(categories, allowanceCents, start, end) {
  const days = daysBetween(start, end) + 1;
  const monthsShare = (() => {               // exact share of calendar months covered
    let t = 0, d = start;
    while (d <= end) { const me = monthEnd(d), last = me < end ? me : end, dim = +me.slice(8);
      t += (daysBetween(d, last) + 1) / dim; d = addDays(last, 1); }
    return t;
  })();
  const out = { income: 0, fixed: 0, annual: 0, savings: 0, flexible: Math.round(allowanceCents * days / 7), byCategory: {} };
  for (const c of categories) {
    if (!c.active || !PLANNED.includes(c.kind) || !c.monthly_cents) continue;
    const v = Math.round(c.monthly_cents * monthsShare);
    out[c.kind] += v; out.byCategory[c.id] = v;
  }
  return out;
}

/** Actuals for transactions in a range. Uncategorized money out counts as flexible; uncategorized money in as income. */
export function actualFor(txns, categories) {
  const kind = new Map(categories.map(c => [c.id, c.kind]));
  const out = { income: 0, fixed: 0, annual: 0, savings: 0, flexible: 0, uncategorized: 0, byCategory: {} };
  for (const t of txns) {
    if (t.pending) continue;
    const k = t.category_id ? kind.get(t.category_id) : (t.amount_cents < 0 ? "flexible" : "income");
    if (!t.category_id) out.uncategorized++;
    if (k === "transfer" || k === "ignore" || !k) continue;
    const v = k === "income" ? t.amount_cents : -t.amount_cents;   // spending and savings shown as positive
    out[k] += v;
    const key = t.category_id || 0;
    out.byCategory[key] = (out.byCategory[key] || 0) + v;
  }
  out.net = out.income - out.fixed - out.annual - out.flexible - out.savings;
  return out;
}

/** This week's allowance status, as of `today`. */
export function weekStatus(txns, categories, allowanceCents, today) {
  const { start, end } = range("week", today);
  const a = actualFor(txns.filter(t => t.date >= start && t.date <= end), categories);
  const daysLeft = daysBetween(today, end) + 1;
  const left = allowanceCents - a.flexible;
  return { start, end, allowance: allowanceCents, spent: a.flexible, left, days_left: daysLeft, per_day: daysLeft > 0 ? Math.round(left / daysLeft) : left };
}

/** Flexible spending per week for the last n weeks ending with the week of `today`. */
export function weeklyTrend(txns, categories, today, n = 12) {
  const out = [];
  let s = addDays(weekStart(today), -7 * (n - 1));
  for (let i = 0; i < n; i++, s = addDays(s, 7)) {
    const e = addDays(s, 6);
    out.push({ start: s, flexible: actualFor(txns.filter(t => t.date >= s && t.date <= e), categories).flexible });
  }
  return out;
}

/** Remove account numbers from a description: masked runs (****5020, XXXX1234) and long digit runs. Store numbers are kept. */
export function cleanDescription(s) {
  return String(s ?? "").replace(/[*xX#•]{2,}\s?\d{2,}/g, "").replace(/\b\d{8,}\b/g, "").replace(/\s{2,}/g, " ").trim().slice(0, 120);
}

// ---------- reading bank files ----------
const norm = s => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const COLS = { date: ["transactiondate", "date", "posteddate", "postingdate", "postdate"], description: ["description", "payee", "merchant", "name"],
  amount: ["amount"], debit: ["debit", "withdrawal", "withdrawals"], credit: ["credit", "deposit", "deposits"], category: ["category"],
  status: ["status"], type: ["type", "transactiontype"] };

export function toCents(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Math.round(v * 100);
  let s = String(v).trim(), neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[$,\s]/g, "");
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100) * (neg ? -1 : 1);
}
export function toIsoDate(v) {
  if (v instanceof Date) return iso(v);
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`; }
  return null;
}

/**
 * Turn a bank or card CSV (rows: first row headings) into transactions. Handles one Amount column (negative = out) or
 * separate Debit/Credit columns. `flip` reverses signs for cards that export purchases as positive.
 */
export function parseBankRows(rows, { flip = false } = {}) {
  const errors = [], txns = [];
  const hi = rows.findIndex(r => r && r.some(c => COLS.date.includes(norm(c))) && r.some(c => COLS.description.includes(norm(c))));
  if (hi < 0) return { txns, errors: ["Couldn't find Date and Description columns."] };
  const head = rows[hi].map(norm), col = k => head.findIndex(h => COLS[k].includes(h));
  const c = Object.fromEntries(Object.keys(COLS).map(k => [k, col(k)]));
  if (c.amount < 0 && c.debit < 0 && c.credit < 0) return { txns, errors: ["Couldn't find an Amount (or Debit/Credit) column."] };
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r || r.every(x => x === null || x === "")) continue;
    const date = toIsoDate(r[c.date]); const desc = cleanDescription(r[c.description]);
    let amt = c.amount >= 0 ? toCents(r[c.amount]) : (toCents(r[c.credit]) || 0) - Math.abs(toCents(r[c.debit]) || 0);
    if (!date || !desc || amt === null) { errors.push(`Row ${i + 1}: missing date, description or amount.`); continue; }
    if (flip) amt = -amt;
    const status = c.status >= 0 ? String(r[c.status] ?? "").toLowerCase() : "";
    txns.push({ date, description: desc, amount_cents: amt, bank_category: c.category >= 0 ? (String(r[c.category] ?? "").trim() || null) : null,
      pending: status.includes("pending") ? 1 : 0 });
  }
  return { txns, errors };
}

const words = s => new Set(String(s || "").toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 3));
/**
 * Which of `rows` are already in `have` (same amount)? Banks and SimpleFIN can date one purchase a few days apart, so:
 * first pair rows with the same date, then rows up to `days` apart that share a word in the description. Each saved row
 * is used once, so two real purchases of the same amount both stay. rows/have: [{date, amount_cents, description}] of one
 * account. Returns a Set of indexes into rows.
 */
export function alreadySaved(rows, have, days = 4) {
  const hit = new Set(), used = new Set(), byAmt = new Map();
  have.forEach((h, i) => { if (!byAmt.has(h.amount_cents)) byAmt.set(h.amount_cents, []); byAmt.get(h.amount_cents).push(i); });
  const cands = r => (byAmt.get(r.amount_cents) || []).filter(i => !used.has(i));
  rows.forEach((r, k) => { const i = cands(r).find(i => have[i].date === r.date); if (i !== undefined) { used.add(i); hit.add(k); } });
  rows.forEach((r, k) => {
    if (hit.has(k)) return;
    const w = words(r.description);
    const near = cands(r).map(i => [Math.abs(daysBetween(have[i].date, r.date)), i]).filter(([d, i]) => d <= days && [...words(have[i].description)].some(x => w.has(x)))
      .sort((a, b) => a[0] - b[0])[0];
    if (near) { used.add(near[1]); hit.add(k); }
  });
  return hit;
}

/** Same day, amount and description can legitimately repeat; number the repeats so each gets its own key. */
export function dedupeKeys(account, txns) {
  const seen = new Map();
  return txns.map(t => { const base = [account.toLowerCase(), t.date, t.amount_cents, t.description.toLowerCase().replace(/\s+/g, " ")].join("|");
    const n = (seen.get(base) || 0) + 1; seen.set(base, n); return { ...t, dedupe_key: base + "|" + n }; });
}
