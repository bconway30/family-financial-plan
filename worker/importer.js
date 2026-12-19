// Upload import: validate the three template sheets (sent as JSON by the browser), describe what would change,
// and commit it in one transaction. Rows carry `_row` (the spreadsheet row number) for error messages.
import { LISTS, CASH_TYPES, pick } from "./lists.js";

export const LIMITS = { accounts: 200, holdings: 10000, contributions: 10000 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/;

const str = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim()).slice(0, max);
export function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const s = str(v).replace(/[$,\s]/g, "");
  if (!s) return null;
  const pct = s.endsWith("%");
  const n = Number(pct ? s.slice(0, -1) : s);
  return Number.isFinite(n) ? (pct ? n / 100 : n) : NaN;
}
export function isDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
const cents = dollars => Math.round(dollars * 100);

/**
 * @param payload {accounts:[], holdings:[], contributions:[]}
 * @param existing accounts already in the database: [{label, provider, account_type}]
 * @param today "YYYY-MM-DD"
 */
export function validate(payload, existing, today) {
  const errors = [], warnings = [];
  const err = (sheet, row, msg) => { if (errors.length < 200) errors.push({ sheet, row, msg }); };
  const warn = (sheet, row, msg) => { if (warnings.length < 200) warnings.push({ sheet, row, msg }); };
  const P = payload && typeof payload === "object" ? payload : {};
  const rows = k => (Array.isArray(P[k]) ? P[k] : []);
  for (const k of Object.keys(LIMITS)) if (rows(k).length > LIMITS[k]) err(k, 0, `Too many rows (limit ${LIMITS[k]}).`);
  if (errors.length) return { errors, warnings };

  // ---- Accounts ----
  const byLabel = new Map(existing.map(a => [a.label.toLowerCase(), { ...a, isNew: false }]));
  const accounts = [], seen = new Set();
  for (const r of rows("accounts")) {
    const row = r._row, label = str(r.label, 80);
    if (!label) { err("Accounts", row, "Account label is empty."); continue; }
    if (seen.has(label.toLowerCase())) { err("Accounts", row, `"${label}" is listed twice.`); continue; }
    seen.add(label.toLowerCase());
    const a = { label, provider: str(r.provider, 60), notes: str(r.notes, 200) };
    for (const f of ["owner", "account_type", "tax_treatment", "goal", "contributes"]) {
      a[f] = pick(f, r[f]);
      if (!a[f] && !(f === "contributes" && !str(r[f]))) err("Accounts", row, `${label}: "${str(r[f])}" isn't a valid ${f.replace("_", " ")}.`);
    }
    a.contributes ||= "No";
    if (!a.provider) err("Accounts", row, `${label}: provider is empty.`);
    const prev = byLabel.get(label.toLowerCase());
    if (prev) a.label = prev.label;                       // keep the existing spelling
    accounts.push({ ...a, isNew: !prev });
    byLabel.set(label.toLowerCase(), { ...a, isNew: !prev });
  }
  const account = (sheet, row, v) => {
    const a = byLabel.get(str(v, 80).toLowerCase());
    if (!a) err(sheet, row, `Unknown account "${str(v, 80)}": add it to the Accounts sheet.`);
    return a;
  };

  // ---- Holdings ----
  const holdings = [], snaps = new Map();
  for (const r of rows("holdings")) {
    const row = r._row, a = account("Holdings", row, r.account);
    const as_of = str(r.as_of, 10), name = str(r.name, 100), ticker = str(r.ticker, 12).toUpperCase() || null;
    if (!isDate(as_of)) err("Holdings", row, `As-of date "${str(r.as_of)}" isn't a date (use YYYY-MM-DD).`);
    else if (as_of > today) err("Holdings", row, `As-of date ${as_of} is in the future.`);
    if (!name) err("Holdings", row, "Fund or security name is empty.");
    if (ticker && !TICKER_RE.test(ticker)) err("Holdings", row, `Ticker "${ticker}" doesn't look like a ticker.`);
    let units = num(r.units), unit_value = num(r.unit_value);
    const mv = num(r.market_value), basis = num(r.cost_basis), rate = num(r.interest_rate);
    if (units === null && unit_value === null && mv !== null && a && CASH_TYPES.includes(a.account_type)) { units = mv; unit_value = 1; }
    if (units === null || Number.isNaN(units) || units < 0) err("Holdings", row, "Units / shares must be a number of 0 or more.");
    if (unit_value === null || Number.isNaN(unit_value) || unit_value < 0) err("Holdings", row, "Price or unit value must be a number of 0 or more.");
    if (Number.isNaN(basis) || (basis !== null && basis < 0)) err("Holdings", row, "Cost basis must be a number (or blank).");
    let interest = rate;
    if (Number.isNaN(rate) || (rate !== null && rate < 0)) err("Holdings", row, "Interest rate must be a percentage (or blank).");
    else if (rate !== null && rate >= 1) interest = rate / 100;        // "4.1" means 4.1%
    const maturity = str(r.maturity, 10) || null;
    if (maturity && !isDate(maturity)) err("Holdings", row, `Maturity date "${maturity}" isn't a date.`);
    const vestedRaw = str(r.vested).toLowerCase();
    if (vestedRaw && !["yes", "no"].includes(vestedRaw)) err("Holdings", row, "Vested must be Yes or No.");
    if (!a || !isDate(as_of) || !name || typeof units !== "number" || typeof unit_value !== "number" || Number.isNaN(units) || Number.isNaN(unit_value)) continue;

    const value = units * unit_value;
    if (typeof mv === "number" && !Number.isNaN(mv) && Math.abs(mv - value) > Math.max(1, value * 0.01))
      warn("Holdings", row, `${name}: market value ${mv.toFixed(2)} differs from units × price ${value.toFixed(2)}; using units × price.`);
    const price_source = ticker ? "ticker" : CASH_TYPES.includes(a.account_type) ? "cash" : "manual";
    const key = ticker ? "T:" + ticker : "N:" + (a.provider + "|" + name).toLowerCase();
    const h = { account: a.label, as_of, key, name, ticker, price_source, units, unit_value, market_value_cents: cents(value),
      cost_basis_cents: typeof basis === "number" && !Number.isNaN(basis) ? cents(basis) : null, vested: vestedRaw === "no" ? 0 : 1,
      interest_rate: typeof interest === "number" && !Number.isNaN(interest) ? interest : null, maturity, notes: str(r.notes, 200) };
    holdings.push(h);
    const sk = a.label + "|" + as_of;
    const s = snaps.get(sk) || { account: a.label, as_of, rows: 0, value_cents: 0, unvested_cents: 0 };
    s.rows++; h.vested ? (s.value_cents += h.market_value_cents) : (s.unvested_cents += h.market_value_cents);
    snaps.set(sk, s);
  }

  // ---- Contributions ----
  const flows = [], flowKeys = new Set();
  for (const r of rows("contributions")) {
    const row = r._row, a = account("Contributions", row, r.account);
    const date = str(r.date, 10), type = pick("flow_type", r.type), amount = num(r.amount);
    if (!isDate(date)) err("Contributions", row, `Date "${str(r.date)}" isn't a date (use YYYY-MM-DD).`);
    else if (date > today) err("Contributions", row, `Date ${date} is in the future.`);
    if (!type) err("Contributions", row, `"${str(r.type)}" isn't a valid type.`);
    if (amount === null || Number.isNaN(amount) || amount <= 0) err("Contributions", row, "Amount must be a positive number.");
    if (!a || !isDate(date) || !type || !(amount > 0)) continue;
    const f = { account: a.label, date, type, amount_cents: cents(amount), notes: str(r.notes, 200) };
    const k = [f.account, f.date, f.type, f.amount_cents].join("|").toLowerCase();
    if (flowKeys.has(k)) { warn("Contributions", row, "Same account, date, type and amount as another row; counted once."); continue; }
    flowKeys.add(k); flows.push(f);
  }

  if (!accounts.length && !holdings.length && !flows.length) err("File", 0, "Nothing to import: no rows found on the Accounts, Holdings or Contributions sheets.");
  return { errors, warnings, accounts, holdings, flows, snapshots: [...snaps.values()].sort((x, y) => (x.account + x.as_of).localeCompare(y.account + y.as_of)) };
}

// Summary for the preview screen (adds which snapshots replace existing ones and which flows are already stored).
export async function describe(env, v) {
  const existingSnaps = new Set((await env.DB.prepare(
    "SELECT a.label, s.as_of FROM snapshots s JOIN accounts a ON a.id = s.account_id").all()).results.map(r => (r.label + "|" + r.as_of).toLowerCase()));
  const existingFlows = new Set((await env.DB.prepare(
    "SELECT a.label, f.date, f.type, f.amount_cents FROM cash_flows f JOIN accounts a ON a.id = f.account_id").all()).results
    .map(r => [r.label, r.date, r.type, r.amount_cents].join("|").toLowerCase()));
  const newFlows = v.flows.filter(f => !existingFlows.has([f.account, f.date, f.type, f.amount_cents].join("|").toLowerCase()));
  return {
    accounts: { new: v.accounts.filter(a => a.isNew).map(a => a.label), updated: v.accounts.filter(a => !a.isNew).length },
    snapshots: v.snapshots.map(s => ({ ...s, replaces: existingSnaps.has((s.account + "|" + s.as_of).toLowerCase()) })),
    contributions: { new: newFlows.length, alreadyStored: v.flows.length - newFlows.length,
      total_cents: newFlows.reduce((t, f) => t + f.amount_cents, 0) },
    holdingRows: v.holdings.length,
  };
}

// One transaction: rows travel as JSON parameters so a large backfill is still a handful of statements.
export async function commit(env, v, { source = "upload", by }) {
  const J = x => JSON.stringify(x);
  const snapKeys = v.snapshots.map(s => ({ account: s.account, as_of: s.as_of }));
  const secs = [...new Map(v.holdings.map(h => [h.key, { key: h.key, name: h.name, ticker: h.ticker, price_source: h.price_source }])).values()];
  const x = (j, f) => `json_extract(${j}.value, '$.${f}')`;
  const touched = [...snapKeys, ...v.flows.map(f => ({ account: f.account, as_of: f.date }))];
  const stmts = [
    // Daily values from these dates on are stale; the next price run recomputes them.
    env.DB.prepare(`DELETE FROM daily_values WHERE EXISTS (SELECT 1 FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")}
      WHERE a.id = daily_values.account_id AND daily_values.date >= ${x("j", "as_of")})`).bind(J(touched)),
    env.DB.prepare(`INSERT INTO accounts (label, owner, provider, account_type, tax_treatment, goal, contributes, notes)
      SELECT ${["label", "owner", "provider", "account_type", "tax_treatment", "goal", "contributes", "notes"].map(f => x("j", f)).join(", ")}
      FROM json_each(?) j WHERE true
      ON CONFLICT(label) DO UPDATE SET owner = excluded.owner, provider = excluded.provider, account_type = excluded.account_type,
        tax_treatment = excluded.tax_treatment, goal = excluded.goal, contributes = excluded.contributes, notes = excluded.notes,
        active = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(J(v.accounts)),
    env.DB.prepare(`INSERT INTO securities (key, name, ticker, price_source)
      SELECT ${x("j", "key")}, ${x("j", "name")}, ${x("j", "ticker")}, ${x("j", "price_source")} FROM json_each(?) j WHERE true
      ON CONFLICT(key) DO NOTHING`).bind(J(secs)),
    env.DB.prepare(`DELETE FROM holdings WHERE snapshot_id IN (SELECT s.id FROM snapshots s JOIN accounts a ON a.id = s.account_id
      JOIN json_each(?) j ON a.label = ${x("j", "account")} AND s.as_of = ${x("j", "as_of")})`).bind(J(snapKeys)),
    env.DB.prepare(`DELETE FROM snapshots WHERE id IN (SELECT s.id FROM snapshots s JOIN accounts a ON a.id = s.account_id
      JOIN json_each(?) j ON a.label = ${x("j", "account")} AND s.as_of = ${x("j", "as_of")})`).bind(J(snapKeys)),
    env.DB.prepare(`INSERT INTO snapshots (account_id, as_of, source, created_by)
      SELECT a.id, ${x("j", "as_of")}, ?, ? FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")}`).bind(source, by, J(snapKeys)),
    env.DB.prepare(`INSERT INTO holdings (snapshot_id, security_id, units, unit_value, market_value_cents, cost_basis_cents, vested, interest_rate, maturity, notes)
      SELECT s.id, sec.id, ${["units", "unit_value", "market_value_cents", "cost_basis_cents", "vested", "interest_rate", "maturity", "notes"].map(f => x("j", f)).join(", ")}
      FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")}
      JOIN snapshots s ON s.account_id = a.id AND s.as_of = ${x("j", "as_of")} JOIN securities sec ON sec.key = ${x("j", "key")}`).bind(J(v.holdings)),
    env.DB.prepare(`INSERT INTO cash_flows (account_id, date, type, amount_cents, notes)
      SELECT a.id, ${x("j", "date")}, ${x("j", "type")}, ${x("j", "amount_cents")}, ${x("j", "notes")}
      FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")} WHERE true
      ON CONFLICT(account_id, date, type, amount_cents) DO NOTHING`).bind(J(v.flows)),
  ];
  await env.DB.batch(stmts);
}
