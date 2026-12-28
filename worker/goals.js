// Phase 6: inputs for the Goals tab, plan settings and saved scenarios. The projections themselves run in public/plan.js.
import { DEFAULTS, merged, yearFrac } from "../public/plan.js";
import { listAccounts, mixView } from "./accounts.js";

const PER_YEAR = { Weekly: 52, "Every 2 weeks": 26, "Twice a month (15th and last day)": 24, Monthly: 12 };

export async function goalsData(env) {
  const stored = {};
  for (const r of (await env.DB.prepare("SELECT section, data FROM plan_settings").all()).results) {
    try { stored[r.section] = JSON.parse(r.data); } catch {}
  }
  const settings = merged(stored);
  const { accounts } = await listAccounts(env);
  const scheds = (await env.DB.prepare(`SELECT a.goal, ps.account_id, ps.frequency, ps.employee_cents, ps.employer_cents
    FROM payday_schedules ps JOIN accounts a ON a.id = ps.account_id WHERE ps.active = 1 AND a.active = 1`).all()).results;
  // Yearly savings per goal: payday schedules where an account has one, else its confirmed deposits over the last 12 months.
  const contribByGoal = {}, scheduled = new Set();
  for (const s of scheds) {
    scheduled.add(s.account_id);
    contribByGoal[s.goal] = (contribByGoal[s.goal] || 0) + (s.employee_cents + s.employer_cents) * (PER_YEAR[s.frequency] || 12);
  }
  const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const past = (await env.DB.prepare(`SELECT a.goal, cf.account_id, SUM(cf.amount_cents) AS c FROM cash_flows cf JOIN accounts a ON a.id = cf.account_id
    WHERE cf.status = 'confirmed' AND cf.date >= ? AND cf.type IN ('Employee payroll', 'Employer match/contribution', 'Recurring deposit', 'One-time deposit')
    GROUP BY cf.account_id`).bind(since).all()).results;
  for (const r of past) if (!scheduled.has(r.account_id)) contribByGoal[r.goal] = (contribByGoal[r.goal] || 0) + r.c;

  const retGoals = new Set(["Retirement", ...(settings.retirement.include_general ? ["General investing"] : [])]);
  const ret = accounts.filter(a => retGoals.has(a.goal));
  const retCents = ret.reduce((t, a) => t + a.value_cents, 0);
  const pretax = ret.filter(a => a.tax_treatment === "Tax-deferred").reduce((t, a) => t + a.value_cents, 0);
  const target = await env.DB.prepare("SELECT * FROM targets WHERE goal = 'Retirement'").first();
  // The stock share actually held across the counted accounts, measured on funds with a profile (null if over half have none).
  let stock = 0, known = 0;
  for (const g of retGoals) if (ret.some(a => a.goal === g)) {
    const m = await mixView(env, "goal:" + g);
    stock += m.total_cents * m.mix.stocks / 100; known += m.total_cents * (100 - m.mix.unknown) / 100;
  }
  const stocksNow = known > 0 && known >= retCents / 2 ? stock / known : null;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

  const college = [];
  for (const c of settings.college.children) {
    const goal = "College - " + c.code;
    const accs = accounts.filter(a => a.goal === goal);
    let stocks = null;
    if (accs.length) { try { const m = await mixView(env, "goal:" + goal); stocks = m.mix.unknown < 50 ? m.mix.stocks : null; } catch {} }
    college.push({ code: c.code, goal, accounts: accs.length, balance: accs.reduce((t, a) => t + a.value_cents, 0) / 100,
      contrib: (contribByGoal[goal] || 0) / 100, stocks_pct: stocks });
  }
  const scenarios = (await env.DB.prepare("SELECT id, name, data, created_at FROM scenarios ORDER BY id DESC LIMIT 20").all()).results
    .map(r => ({ ...r, data: (() => { try { return JSON.parse(r.data); } catch { return {}; } })() }));
  return {
    year: +today.slice(0, 4), now: yearFrac(today), settings, target, scenarios,
    retirement: { balance: retCents / 100, pretax_share: retCents > 0 ? pretax / retCents : 0, stocks_now: stocksNow, accounts: ret.length,
      contrib: [...retGoals].reduce((t, g) => t + (contribByGoal[g] || 0), 0) / 100, goals: [...retGoals] },
    college,
  };
}

// ---- validation: each field is a number in its range, a YYYY-MM date, a yes/no, or empty (null) ----
const NUM = (min, max) => v => v === null || v === "" || v === undefined ? null : (isFinite(+v) && +v >= min && +v <= max ? +v : undefined);
const MONTH = v => v === null || v === "" || v === undefined ? null : (/^20\d\d-(0[1-9]|1[0-2])$/.test(String(v)) ? String(v) : undefined);
const BOOL = v => v === true || v === false ? v : undefined;
const RULES = {
  retirement: { spend: NUM(0, 2e6), retire_year: NUM(2026, 2080), tax_rate: NUM(0, 60), withdrawal_rate: NUM(1, 10), contrib: NUM(0, 1e6),
    include_general: BOOL, stock_real: NUM(-5, 15), bond_real: NUM(-5, 10), spread: NUM(0, 6),
    health_pre65: NUM(0, 1e5), health_medicare: NUM(0, 1e5), health_growth: NUM(-2, 8), you_medicare: NUM(2026, 2100), spouse_medicare: NUM(2026, 2100) },
  rental: { rent_monthly: NUM(0, 1e5), mgmt_pct: NUM(0, 50), upkeep_pct: NUM(0, 50), pi_monthly: NUM(0, 1e5), escrow_monthly: NUM(0, 1e5),
    payoff: MONTH, balance: NUM(0, 1e8), value: NUM(0, 1e8), count_pct: NUM(0, 100) },
  social_security: { you: NUM(0, 2e5), you_start: NUM(2026, 2100), spouse: NUM(0, 2e5), spouse_start: NUM(2026, 2100), include: BOOL },
  college: { cost: NUM(0, 2e5), growth_real: NUM(-5, 10), years: NUM(1, 8), return_real: NUM(-5, 15), spread: NUM(0, 6) },
};
const LABEL = { spend: "Spending", retire_year: "Retirement year", tax_rate: "Tax rate", withdrawal_rate: "Withdrawal rate", contrib: "Yearly savings",
  rent_monthly: "Rent", mgmt_pct: "Management fee", upkeep_pct: "Repairs and vacancy", pi_monthly: "Principal and interest", escrow_monthly: "Taxes and insurance",
  payoff: "Payoff month (YYYY-MM)", balance: "Mortgage balance", value: "Property value", count_pct: "Share of rent counted",
  you: "Your Social Security", you_start: "Your start year", spouse: "Spouse's Social Security", spouse_start: "Spouse's start year",
  health_pre65: "Health cost before 65", health_medicare: "Health cost on Medicare", health_growth: "Health cost growth",
  you_medicare: "Your Medicare year", spouse_medicare: "Spouse's Medicare year", cost: "Yearly cost", growth_real: "Cost growth", years: "Years", return_real: "529 return", spread: "Low/high spread" };

export function checkSettings(section, body) {
  const rules = RULES[section];
  if (!rules) return { error: "Unknown section." };
  const out = {};
  for (const [k, rule] of Object.entries(rules)) {
    if (!(k in (body || {}))) continue;
    const v = rule(body[k]);
    if (v === undefined) return { error: `${LABEL[k] || k} is not a valid value.` };
    out[k] = v;
  }
  if (section === "college" && body && Array.isArray(body.children)) {
    if (body.children.length > 6) return { error: "Up to 6 children." };
    out.children = [];
    for (const c of body.children) {
      if (!/^[A-Z]{2,3}$/.test(String(c.code || "")) || !(+c.start >= 2026 && +c.start <= 2060)) return { error: "Each child needs initials and a start year." };
      out.children.push({ code: c.code, start: +c.start });
    }
  }
  return { data: out };
}

export async function saveSettings(env, section, data) {
  const cur = await env.DB.prepare("SELECT data FROM plan_settings WHERE section = ?").bind(section).first();
  const next = { ...(cur ? JSON.parse(cur.data) : {}), ...data };
  await env.DB.prepare(`INSERT INTO plan_settings (section, data) VALUES (?, ?)
    ON CONFLICT(section) DO UPDATE SET data = excluded.data, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(section, JSON.stringify(next)).run();
  return next;
}

export function checkScenario(b) {
  const name = String((b && b.name) || "").trim().slice(0, 60);
  if (!name) return { error: "Give the scenario a name." };
  const c = checkSettings("retirement", (b && b.data) || {});
  if (c.error) return c;
  return { name, data: c.data };
}
export { DEFAULTS };
