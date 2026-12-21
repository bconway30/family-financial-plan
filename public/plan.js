// Planning math for the Goals tab, shared by the browser (live sliders) and the tests. Everything is in today's dollars:
// returns are real (after inflation), so balances, spending, rent and Social Security need no inflation step.

export const DEFAULTS = {
  retirement: { spend: 100000, retire_year: 2051, tax_rate: 15, withdrawal_rate: 4, contrib: null, include_general: true,
    stock_real: 5, bond_real: 2, spread: 2,
    health_pre65: 18000, health_medicare: 7000, health_growth: 2, you_medicare: null, spouse_medicare: null },
  rental: { rent_monthly: null, mgmt_pct: 8, upkeep_pct: 5, pi_monthly: null, escrow_monthly: null, payoff: null,
    balance: null, value: null, count_pct: 100 },
  social_security: { you: null, you_start: null, spouse: null, spouse_start: null, include: true },
  college: { cost: 16400, growth_real: 1.5, years: 4, return_real: 3.5, spread: 1.5,
    children: [{ code: "BC", start: 2034 }, { code: "CC", start: 2037 }, { code: "TC", start: 2037 }] },
};
export const CASES = ["low", "base", "high"];

const n = (v, d = 0) => (v === null || v === undefined || v === "" || !isFinite(+v) ? d : +v);

/** Stocks share (0..1) on the Retirement glide path for a year. */
export function glide(t, year) {
  if (!t) return 0.6;
  const span = t.end_year - t.start_year, k = span > 0 ? Math.min(1, Math.max(0, (year - t.start_year) / span)) : 1;
  return (t.stocks_start + (t.stocks_end - t.stocks_start) * k) / 100;
}

/** Grow a balance year by year with contributions at year end. rate(year) is the real return that year. */
export function grow(balance, contrib, fromYear, toYear, rate) {
  let b = balance;
  for (let y = fromYear; y < toYear; y++) b = b * (1 + rate(y)) + contrib;
  return b;
}

/** Yearly contribution that brings `balance` to `goal` by toYear (0 if already there). */
export function contribFor(balance, goal, fromYear, toYear, rate) {
  if (toYear <= fromYear || grow(balance, 0, fromYear, toYear, rate) >= goal) return 0;
  let lo = 0, hi = Math.max(goal, 1);
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; grow(balance, mid, fromYear, toYear, rate) >= goal ? (hi = mid) : (lo = mid); }
  return hi;
}

/** Rental: today's monthly and yearly figures, and what it pays once the mortgage is gone. */
export function rental(r) {
  const rent = n(r.rent_monthly);
  const ops = rent * (n(r.mgmt_pct) + n(r.upkeep_pct)) / 100 + n(r.escrow_monthly);
  const now = rent - ops - n(r.pi_monthly);
  const free = rent - ops;                                   // after payoff: no principal and interest
  const equity = r.value !== null && r.value !== undefined && r.value !== "" ? n(r.value) - n(r.balance) : null;
  return { known: rent > 0, rent_year: rent * 12, now_year: now * 12, free_year: free * 12, payoff: r.payoff || null, equity };
}

/**
 * Retirement. inputs: { balance, pretax_share (0..1), contrib (per year), year (current), target (glide row) }.
 * s: merged settings { retirement, rental, social_security }. Returns the need, the projection per case and the gap.
 */
export function retirement(inp, s) {
  const R = s.retirement, SS = s.social_security, t = n(R.tax_rate) / 100, retire = n(R.retire_year, inp.year + 25);
  const rent = rental(s.rental);
  const payoffYear = rent.payoff ? +String(rent.payoff).slice(0, 4) : null;
  const rentYear = !rent.known ? 0 : (payoffYear && payoffYear > retire ? rent.now_year : rent.free_year) * n(s.rental.count_pct, 100) / 100;
  const ssOn = SS.include !== false;
  const ss = [[SS.you, SS.you_start], [SS.spouse, SS.spouse_start]].map(([a, y]) => ({ amount: ssOn ? n(a) : 0, start: n(y, retire) }));
  const ssAtRetire = ss.filter(p => p.start <= retire).reduce((x, p) => x + p.amount, 0);
  const ssFull = ss.reduce((x, p) => x + p.amount, 0);
  // Income in after-tax terms: rent taxed at the rate; 85% of Social Security taxed at most.
  const afterTax = (ssAmt) => ssAmt * (1 - 0.85 * t) + rentYear * (1 - t);
  // Healthcare, per person, growing faster than inflation by health_growth: Medicare-era costs every year from retirement,
  // and before 65 the higher marketplace cost instead (counted as a bridge, like Social Security's late start).
  const hg = y => Math.pow(1 + n(R.health_growth) / 100, y - inp.year);
  const people = [R.you_medicare, R.spouse_medicare].map(y => n(y, retire));
  const healthYear = people.length * n(R.health_medicare) * hg(retire);
  const gapAfterTax = Math.max(0, n(R.spend) + healthYear - afterTax(ssFull));
  const effTax = t * n(inp.pretax_share);                     // only pre-tax money is taxed when withdrawn
  const draw = gapAfterTax / (1 - effTax);                     // yearly withdrawal from savings, before tax
  const wr = n(R.withdrawal_rate, 4) / 100;
  // Years before Social Security starts are paid from savings too ("bridge").
  const ssBridge = ss.reduce((x, p) => x + (p.start > retire ? p.amount * (1 - 0.85 * t) / (1 - effTax) * (p.start - retire) : 0), 0);
  let healthBridge = 0;
  for (const m of people) for (let y = retire; y < m; y++) healthBridge += Math.max(0, n(R.health_pre65) - n(R.health_medicare)) * hg(y) / (1 - effTax);
  const bridge = ssBridge + healthBridge;
  const need = draw / wr + bridge;
  const contrib = R.contrib !== null && R.contrib !== undefined && R.contrib !== "" ? n(R.contrib) : n(inp.contrib);
  const rate = c => y => { const k = glide(inp.target, y), sp = n(R.spread, 2);
    const d = c === "low" ? -sp : c === "high" ? sp : 0;
    return k * (n(R.stock_real, 5) + d) / 100 + (1 - k) * (n(R.bond_real, 2) + d / 2) / 100; };
  const cases = {};
  for (const c of CASES) {
    const proj = grow(n(inp.balance), contrib, inp.year, retire, rate(c));
    cases[c] = { projected: proj, funded: need > 0 ? proj / need : 1, contrib_needed: contribFor(n(inp.balance), need, inp.year, retire, rate(c)),
      from_balance: grow(n(inp.balance), 0, inp.year, retire, rate(c)), from_contrib: grow(0, contrib, inp.year, retire, rate(c)) };
  }
  return { retire, spend: n(R.spend), tax_rate: t, eff_tax: effTax, rent_year: rentYear, rent, ss_full: ssFull, ss_at_retire: ssAtRetire,
    years: Math.max(0, retire - inp.year), income_after_tax: afterTax(ssFull), gap_after_tax: gapAfterTax, draw, bridge, ss_bridge: ssBridge, health_year: healthYear, health_bridge: healthBridge, withdrawal_rate: wr, need, contrib, cases };
}

/** College for one child. inp: { balance, contrib (per year, current pace), year }. c: college settings; child: { code, start }. */
export function college(inp, c, child, coverPct = 100) {
  const start = n(child.start), years = n(c.years, 4);
  const cost = [];
  for (let k = 0; k < years; k++) cost.push(n(c.cost) * Math.pow(1 + n(c.growth_real) / 100, start + k - inp.year));
  const need = cost.reduce((a, b) => a + b, 0);
  const rate = d => () => (n(c.return_real, 3.5) + d) / 100, sp = n(c.spread, 1.5);
  const at = (contrib, d = 0) => grow(n(inp.balance), contrib, inp.year, start, rate(d));
  const pace = at(n(inp.contrib)), stop = at(0);
  return {
    code: child.code, start, need, per_year: cost,
    pace: { contrib: n(inp.contrib), projected: pace, funded: need ? pace / need : 1, low: at(n(inp.contrib), -sp), high: at(n(inp.contrib), sp) },
    stop: { projected: stop, funded: need ? stop / need : 1, kids_pay: Math.max(0, need - stop) },
    full: { contrib: contribFor(n(inp.balance), need, inp.year, start, rate(0)) },
    partial: { pct: coverPct, contrib: contribFor(n(inp.balance), need * coverPct / 100, inp.year, start, rate(0)), kids_pay: need * (100 - coverPct) / 100 },
    rotc: { leftover: pace, roth_rollover_max: 35000 },
  };
}

/** Merge stored settings over the defaults, section by section. */
export function merged(stored = {}) {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = { ...DEFAULTS[k], ...(stored[k] || {}) };
  return out;
}
