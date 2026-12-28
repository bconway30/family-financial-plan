// Upload import: validate the three template sheets (sent as JSON by the browser), describe what would change,
// and commit it in one transaction. Rows carry `_row` (the spreadsheet row number) for error messages.
import { LISTS, CASH_TYPES, pick, FLOW_SIGN } from "./lists.js";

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

// What would actually change: new or changed accounts, snapshots whose holdings differ from what's stored, and
// contributions not stored yet. Unchanged rows are skipped, so re-uploading a whole master workbook writes very little.
const fp = h => JSON.stringify([h.key, h.units, h.unit_value, h.market_value_cents, h.cost_basis_cents ?? null, h.vested,
  h.interest_rate ?? null, h.maturity ?? null, h.notes || ""]);
const ACCT_FIELDS = ["owner", "provider", "account_type", "tax_treatment", "goal", "contributes", "notes"];

export async function plan(env, v) {
  const lc = s => String(s).toLowerCase();
  const keys = JSON.stringify(v.snapshots.map(s => ({ account: s.account, as_of: s.as_of })));
  const stored = (await env.DB.prepare(`SELECT a.label, s.as_of, sec.key, h.units, h.unit_value, h.market_value_cents, h.cost_basis_cents,
      h.vested, h.interest_rate, h.maturity, h.notes
    FROM snapshots s JOIN accounts a ON a.id = s.account_id
    JOIN json_each(?) j ON a.label = json_extract(j.value, '$.account') AND s.as_of = json_extract(j.value, '$.as_of')
    LEFT JOIN holdings h ON h.snapshot_id = s.id LEFT JOIN securities sec ON sec.id = h.security_id`).bind(keys).all()).results;
  const have = new Map();
  for (const r of stored) {
    const k = lc(r.label + "|" + r.as_of);
    if (!have.has(k)) have.set(k, []);
    if (r.key) have.get(k).push(fp(r));
  }
  const incoming = new Map();
  for (const h of v.holdings) { const k = lc(h.account + "|" + h.as_of); if (!incoming.has(k)) incoming.set(k, []); incoming.get(k).push(fp(h)); }
  const same = (a, b) => a && b && a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
  const snapshots = v.snapshots.map(s => {
    const k = lc(s.account + "|" + s.as_of);
    return { ...s, replaces: have.has(k), unchanged: same(have.get(k), incoming.get(k)) };
  });
  const changedKeys = new Set(snapshots.filter(s => !s.unchanged).map(s => lc(s.account + "|" + s.as_of)));

  const storedFlows = new Set((await env.DB.prepare(
    "SELECT a.label, f.date, f.type, f.amount_cents FROM cash_flows f JOIN accounts a ON a.id = f.account_id").all()).results
    .map(r => lc([r.label, r.date, r.type, r.amount_cents].join("|"))));
  const flows = v.flows.filter(f => !storedFlows.has(lc([f.account, f.date, f.type, f.amount_cents].join("|"))));

  const storedAccts = new Map((await env.DB.prepare(`SELECT label, ${ACCT_FIELDS.join(", ")}, active FROM accounts`).all()).results.map(a => [lc(a.label), a]));
  const accounts = v.accounts.filter(a => { const o = storedAccts.get(lc(a.label)); return !o || !o.active || ACCT_FIELDS.some(f => (o[f] ?? "") !== (a[f] ?? "")); });

  return { snapshots, flows, accounts, holdings: v.holdings.filter(h => changedKeys.has(lc(h.account + "|" + h.as_of))),
    changedSnapshots: snapshots.filter(s => !s.unchanged), storedFlowCount: v.flows.length - flows.length };
}

/**
 * Money that seems to have come in or gone out since an account's previous upload but isn't in Contributions: the change
 * in units of each vested holding at its new price, less what's recorded. Units don't change when markets move, so this
 * is deposits, withdrawals or reinvested dividends; the owner says which. Small amounts are ignored.
 */
export async function moneyCheck(env, v, p) {
  if (!p.changedSnapshots.length) return [];
  const lc = s => String(s).toLowerCase(), labels = JSON.stringify([...new Set(p.changedSnapshots.map(s => s.account))]);
  const snaps = new Map();                                       // account -> Map(as_of -> [{key, units, unit_value, vested}])
  const put = (acct, asOf, h) => { const k = lc(acct); if (!snaps.has(k)) snaps.set(k, new Map()); const m = snaps.get(k); if (!m.has(asOf)) m.set(asOf, []); if (h) m.get(asOf).push(h); };
  const incoming = new Set(v.snapshots.map(s => lc(s.account + "|" + s.as_of)));
  for (const r of (await env.DB.prepare(`SELECT a.label, s.as_of, sec.key, h.units, h.unit_value, h.vested FROM snapshots s JOIN accounts a ON a.id = s.account_id
      JOIN json_each(?) j ON a.label = j.value JOIN holdings h ON h.snapshot_id = s.id JOIN securities sec ON sec.id = h.security_id`).bind(labels).all()).results)
    if (!incoming.has(lc(r.label + "|" + r.as_of))) put(r.label, r.as_of, r);
  for (const h of v.holdings) put(h.account, h.as_of, h);
  const stored = (await env.DB.prepare(`SELECT a.label AS account, f.date, f.type, f.amount_cents FROM cash_flows f JOIN accounts a ON a.id = f.account_id
      JOIN json_each(?) j ON a.label = j.value`).bind(labels).all()).results;
  const flows = [...stored, ...p.flows], out = [];
  for (const s of p.changedSnapshots) {
    const m = snaps.get(lc(s.account)); if (!m) continue;
    const prev = [...m.keys()].filter(d => d < s.as_of).sort().pop(); if (!prev) continue;
    const sum = list => { const t = new Map(); for (const h of list) if (h.vested) { const x = t.get(h.key) || { units: 0, price: h.unit_value }; x.units += h.units; x.price = h.unit_value; t.set(h.key, x); } return t; };
    const a = sum(m.get(prev)), b = sum(m.get(s.as_of));
    let moved = 0, before = 0;
    for (const x of a.values()) before += x.units * x.price * 100;
    for (const k of new Set([...a.keys(), ...b.keys()])) moved += ((b.get(k)?.units || 0) - (a.get(k)?.units || 0)) * (b.get(k) || a.get(k)).price * 100;
    const recorded = flows.filter(f => lc(f.account) === lc(s.account) && f.date > prev && f.date <= s.as_of).reduce((t, f) => t + (FLOW_SIGN[f.type] || 0) * f.amount_cents, 0);
    const gap = Math.round(moved - recorded);
    if (Math.abs(gap) >= Math.max(10000, before * 0.005)) out.push({ account: s.account, from: prev, to: s.as_of, amount_cents: gap, recorded_cents: recorded });
  }
  return out;
}

// Summary for the preview screen.
export async function describe(env, v) {
  const p = await plan(env, v);
  return {
    money_check: await moneyCheck(env, v, p),
    accounts: { new: v.accounts.filter(a => a.isNew).map(a => a.label), updated: p.accounts.filter(a => !a.isNew).length,
      unchanged: v.accounts.length - p.accounts.length },
    snapshots: p.snapshots,
    unchangedSnapshots: p.snapshots.filter(s => s.unchanged).length,
    contributions: { new: p.flows.length, alreadyStored: p.storedFlowCount, total_cents: p.flows.reduce((t, f) => t + f.amount_cents, 0) },
    holdingRows: v.holdings.length,
  };
}

// One transaction: rows travel as JSON parameters so a large backfill is still a handful of statements.
// Only what changed is written (see plan).
export async function commit(env, v, { source = "upload", by }) {
  const p = await plan(env, v);
  const J = x => JSON.stringify(x);
  const snapKeys = p.changedSnapshots.map(s => ({ account: s.account, as_of: s.as_of }));
  const secs = [...new Map(p.holdings.map(h => [h.key, { key: h.key, name: h.name, ticker: h.ticker, price_source: h.price_source }])).values()];
  const x = (j, f) => `json_extract(${j}.value, '$.${f}')`;
  const touched = [...snapKeys, ...p.flows.map(f => ({ account: f.account, as_of: f.date }))];
  const stmts = [];
  if (touched.length) stmts.push(
    // Daily values from these dates on are stale; the next price run recomputes them.
    env.DB.prepare(`DELETE FROM daily_values WHERE EXISTS (SELECT 1 FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")}
      WHERE a.id = daily_values.account_id AND daily_values.date >= ${x("j", "as_of")})`).bind(J(touched)));
  if (p.accounts.length) stmts.push(
    env.DB.prepare(`INSERT INTO accounts (label, owner, provider, account_type, tax_treatment, goal, contributes, notes)
      SELECT ${["label", ...ACCT_FIELDS].map(f => x("j", f)).join(", ")}
      FROM json_each(?) j WHERE true
      ON CONFLICT(label) DO UPDATE SET owner = excluded.owner, provider = excluded.provider, account_type = excluded.account_type,
        tax_treatment = excluded.tax_treatment, goal = excluded.goal, contributes = excluded.contributes, notes = excluded.notes,
        active = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(J(p.accounts)));
  if (snapKeys.length) stmts.push(
    env.DB.prepare(`INSERT INTO securities (key, name, ticker, price_source)
      SELECT ${x("j", "key")}, ${x("j", "name")}, ${x("j", "ticker")}, ${x("j", "price_source")} FROM json_each(?) j
      WHERE NOT EXISTS (SELECT 1 FROM securities WHERE key = ${x("j", "key")})`).bind(J(secs)),
    env.DB.prepare(`DELETE FROM holdings WHERE snapshot_id IN (SELECT s.id FROM snapshots s JOIN accounts a ON a.id = s.account_id
      JOIN json_each(?) j ON a.label = ${x("j", "account")} AND s.as_of = ${x("j", "as_of")})`).bind(J(snapKeys)),
    env.DB.prepare(`DELETE FROM snapshots WHERE id IN (SELECT s.id FROM snapshots s JOIN accounts a ON a.id = s.account_id
      JOIN json_each(?) j ON a.label = ${x("j", "account")} AND s.as_of = ${x("j", "as_of")})`).bind(J(snapKeys)),
    env.DB.prepare(`INSERT INTO snapshots (account_id, as_of, source, created_by)
      SELECT a.id, ${x("j", "as_of")}, ?, ? FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")}`).bind(source, by, J(snapKeys)),
    env.DB.prepare(`INSERT INTO holdings (snapshot_id, security_id, units, unit_value, market_value_cents, cost_basis_cents, vested, interest_rate, maturity, notes)
      SELECT s.id, sec.id, ${["units", "unit_value", "market_value_cents", "cost_basis_cents", "vested", "interest_rate", "maturity", "notes"].map(f => x("j", f)).join(", ")}
      FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")}
      JOIN snapshots s ON s.account_id = a.id AND s.as_of = ${x("j", "as_of")} JOIN securities sec ON sec.key = ${x("j", "key")}`).bind(J(p.holdings)));
  if (p.flows.length) stmts.push(
    env.DB.prepare(`INSERT INTO cash_flows (account_id, date, type, amount_cents, notes)
      SELECT a.id, ${x("j", "date")}, ${x("j", "type")}, ${x("j", "amount_cents")}, ${x("j", "notes")}
      FROM json_each(?) j JOIN accounts a ON a.label = ${x("j", "account")} WHERE true
      ON CONFLICT(account_id, date, type, amount_cents) DO NOTHING`).bind(J(p.flows)));
  if (stmts.length) await env.DB.batch(stmts);
  return { snapshotsWritten: snapKeys.length, holdingsWritten: p.holdings.length, flowsWritten: p.flows.length, accountsWritten: p.accounts.length };
}
