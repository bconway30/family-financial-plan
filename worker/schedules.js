// Payday schedules -> estimated contributions, and the Contributions screen's reads and writes.
// Estimates start after the account's latest upload (earlier paydays are already in that upload's balances).
import { LISTS } from "./lists.js";

export const FREQUENCIES = ["Every 2 weeks", "Weekly", "Twice a month (15th and last day)", "Monthly"];
export const SCHEDULE_TYPES = ["Employee payroll", "Recurring deposit"];
const iso = d => d.toISOString().slice(0, 10);
const D = s => new Date(s + "T12:00:00Z");
const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0, 12)).getUTCDate();
// Paydays that land on a weekend move to the Friday before.
const weekdayBefore = d => { while (d.getUTCDay() % 6 === 0) d.setUTCDate(d.getUTCDate() - 1); return d; };

/** Due dates of a schedule with after < date <= through. */
export function dueDates(s, after, through) {
  const out = [], start = D(s.first_date);
  if (s.frequency === "Every 2 weeks" || s.frequency === "Weekly") {
    const step = s.frequency === "Weekly" ? 7 : 14;
    for (let d = new Date(start); iso(d) <= through; d.setUTCDate(d.getUTCDate() + step)) if (iso(d) > after) out.push(iso(d));
    return out;
  }
  for (let y = start.getUTCFullYear(), m = start.getUTCMonth(); ; m++) {
    if (m > 11) { y++; m = 0; }
    const days = s.frequency === "Monthly" ? [Math.min(start.getUTCDate(), lastDay(y, m))] : [15, lastDay(y, m)];
    let past = false;
    for (const day of days) {
      const raw = new Date(Date.UTC(y, m, day, 12));
      if (iso(raw) > through) { past = true; break; }
      if (iso(raw) < s.first_date) continue;
      const due = iso(weekdayBefore(raw));
      if (due > after && due <= through) out.push(due);
    }
    if (past || y > 2100) break;
  }
  return out;
}

/** Turn due paydays into estimated cash flows, for every active schedule. `q(sql, params)` returns rows. */
export async function generateEstimates(q, today) {
  const scheds = await q(`SELECT ps.*, (SELECT MAX(as_of) FROM snapshots WHERE account_id = ps.account_id) AS last_upload
    FROM payday_schedules ps WHERE ps.active = 1`);
  let made = 0;
  for (const s of scheds) {
    const after = [s.generated_through, s.last_upload, prevDay(s.first_date)].filter(Boolean).sort().pop();
    const dates = dueDates(s, after, today);
    const rows = dates.flatMap(date => [
      s.employee_cents > 0 && { account_id: s.account_id, date, type: s.flow_type, amount_cents: s.employee_cents, notes: s.notes || "Estimated from payday schedule" },
      s.employer_cents > 0 && { account_id: s.account_id, date, type: "Employer match/contribution", amount_cents: s.employer_cents, notes: s.notes || "Estimated from payday schedule" },
    ].filter(Boolean));
    if (rows.length) {
      await q(`INSERT INTO cash_flows (account_id, date, type, amount_cents, status, notes)
        SELECT json_extract(j.value,'$.account_id'), json_extract(j.value,'$.date'), json_extract(j.value,'$.type'),
               json_extract(j.value,'$.amount_cents'), 'estimated', json_extract(j.value,'$.notes')
        FROM json_each(?) j WHERE true ON CONFLICT(account_id, date, type, amount_cents) DO NOTHING`, [JSON.stringify(rows)]);
      made += rows.length;
    }
    if (today > (s.generated_through || "")) await q("UPDATE payday_schedules SET generated_through = ? WHERE id = ?", [today, s.id]);
  }
  return made;
}
const prevDay = s => { const d = D(s); d.setUTCDate(d.getUTCDate() - 1); return iso(d); };

// ---------- Worker side ----------
const qOf = env => async (sql, params = []) => (await env.DB.prepare(sql).bind(...params).all()).results;
export const easternToday = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

export async function contributionsView(env) {
  const q = qOf(env), today = easternToday();
  await generateEstimates(q, today);
  const pending = await q(`SELECT f.id, f.date, f.type, f.amount_cents, f.notes, a.id AS account_id, a.label
    FROM cash_flows f JOIN accounts a ON a.id = f.account_id WHERE f.status = 'estimated' ORDER BY f.date, a.label`);
  const recent = await q(`SELECT f.id, f.date, f.type, f.amount_cents, f.notes, a.label
    FROM cash_flows f JOIN accounts a ON a.id = f.account_id WHERE f.status = 'confirmed' ORDER BY f.date DESC, f.id DESC LIMIT 40`);
  const schedules = await q(`SELECT ps.id, ps.account_id, a.label, ps.frequency, ps.first_date, ps.employee_cents, ps.employer_cents,
      ps.flow_type, ps.notes, ps.active FROM payday_schedules ps JOIN accounts a ON a.id = ps.account_id ORDER BY a.label`);
  const accounts = await q("SELECT id, label FROM accounts WHERE active = 1 ORDER BY label");
  return { today, pending, recent, schedules, accounts, frequencies: FREQUENCIES, scheduleTypes: SCHEDULE_TYPES, flowTypes: LISTS.flow_type };
}

export async function pendingCount(env) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM cash_flows WHERE status = 'estimated'").first();
  return r ? r.n : 0;
}

// Validation shared by the routes. Amounts arrive in dollars.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cents = v => { const n = Number(String(v ?? "").replace(/[$,\s]/g, "")); return Number.isFinite(n) && n >= 0 && n < 1e8 ? Math.round(n * 100) : null; };

export function checkSchedule(b) {
  const s = { account_id: Number(b.account_id), frequency: String(b.frequency || ""), first_date: String(b.first_date || ""),
    employee_cents: cents(b.employee || 0), employer_cents: cents(b.employer || 0), flow_type: String(b.flow_type || "Employee payroll"),
    notes: String(b.notes || "").slice(0, 200), active: b.active === false || b.active === 0 ? 0 : 1 };
  if (!(s.account_id > 0)) return { error: "Choose an account." };
  if (!FREQUENCIES.includes(s.frequency)) return { error: "Choose how often." };
  if (!DATE.test(s.first_date)) return { error: "Enter the first (or a recent) payday as a date." };
  if (s.employee_cents === null || s.employer_cents === null) return { error: "Amounts must be numbers." };
  if (!s.employee_cents && !s.employer_cents) return { error: "Enter at least one amount." };
  if (!SCHEDULE_TYPES.includes(s.flow_type)) return { error: "Choose a type." };
  return { s };
}

export function checkFlow(b) {
  const f = { account_id: Number(b.account_id), date: String(b.date || ""), type: LISTS.flow_type.find(t => t === b.type) || null,
    amount_cents: cents(b.amount), notes: String(b.notes || "").slice(0, 200) };
  if (!(f.account_id > 0)) return { error: "Choose an account." };
  if (!DATE.test(f.date) || f.date > easternToday()) return { error: "Enter a date that isn't in the future." };
  if (!f.type) return { error: "Choose a type." };
  if (!(f.amount_cents > 0)) return { error: "Enter an amount above zero." };
  return { f };
}

// Values from the flow's date on are stale after any change; the next price run recomputes them.
export const staleFrom = (env, accountId, date) =>
  env.DB.prepare("DELETE FROM daily_values WHERE account_id = ? AND date >= ?").bind(accountId, date);
