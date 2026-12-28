// Planning math for the Goals tab, shared by the browser (live sliders) and the tests. Everything is in today's dollars:
// returns are real (after inflation), so balances, spending, rent and Social Security need no inflation step.

export const DEFAULTS = {
  retirement: { spend: 100000, retire_year: 2051, tax_rate: 15, withdrawal_rate: 4, contrib: null, include_general: true,
    stock_real: 5, bond_real: 2, spread: 2,
    health_pre65: 18000, health_medicare: 7000, health_growth: 2, you_medicare: null, spouse_medicare: null },
  rental: { rent_monthly: null, mgmt_pct: 8, upkeep_pct: 10, pi_monthly: null, escrow_monthly: null, payoff: null,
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

/** A date as a fractional year (2026-07-02 → about 2026.5), so projections move a little each day, not a year at a time. */
export function yearFrac(iso) {
  const y = +iso.slice(0, 4), a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1);
  return y + (Date.parse(iso.slice(0, 10) + "T00:00:00Z") - a) / (b - a);
}

/** Grow a balance to `to`, adding contributions at each year's end. from/to may be fractional; rate(year) is that year's real return. */
export function grow(balance, contrib, from, to, rate) {
  let b = balance;
  for (let t = from; t < to - 1e-9;) {
    const y = Math.floor(t + 1e-9), end = Math.min(y + 1, to), dt = end - t;
    b = b * Math.pow(1 + rate(y), dt) + contrib * dt;
    t = end;
  }
  return b;
}

/** Years retirement has to last, and the real return at which withdrawing `wr` a year lasts exactly that long. */
export const HORIZON = 30;
export function impliedReturn(wr, years = HORIZON) {
  let lo = -0.2, hi = 1;
  for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; let v = 0; for (let k = 0; k < years; k++) v += Math.pow(1 + m, -k); v > 1 / wr ? (lo = m) : (hi = m); }
  return (lo + hi) / 2;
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
  // Mortgage payments still due in a calendar year (the payoff month is the last payment).
  const [py, pm] = r.payoff ? String(r.payoff).split("-").map(Number) : [0, 0];
  const monthsDue = y => (y < py ? 12 : y === py ? pm : 0);
  return { known: rent > 0, rent_year: rent * 12, now_year: now * 12, free_year: free * 12, payoff: r.payoff || null, equity,
    year: y => free * 12 - n(r.pi_monthly) * monthsDue(y) };
}

/**
 * Retirement, from January of the retirement year. inp: { balance, pretax_share (0..1), contrib (per year), now (fractional
 * year) or year, target (glide row), stocks_now (0..1 actually held, or null) }. s: merged settings.
 *
 * The need is worked out year by year for 30 years: spending + that year's healthcare - Social Security once it starts -
 * that year's net rent. Each year is discounted at the return the withdrawal rate implies, so with level costs the answer
 * is exactly cost / withdrawal rate. It is then shown as a level base plus what each complication adds.
 */
export function retirement(inp, s) {
  const R = s.retirement, SS = s.social_security, t = n(R.tax_rate) / 100, now = n(inp.now, inp.year), retire = n(R.retire_year, Math.floor(now) + 25);
  const rent = rental(s.rental), share = n(s.rental.count_pct, 100) / 100, wr = n(R.withdrawal_rate, 4) / 100;
  const net = v => (v > 0 ? v * (1 - t) : v);                  // rent is taxed; a loss isn't cushioned by tax
  const ssOn = SS.include !== false;
  const ss = [[SS.you, SS.you_start], [SS.spouse, SS.spouse_start]].map(([a, y]) => ({ amount: ssOn ? n(a) : 0, start: n(y, retire) }));
  const ssFull = ss.reduce((x, p) => x + p.amount, 0), ssNet = v => v * (1 - 0.85 * t);        // at most 85% is taxed
  const hg = y => Math.pow(1 + n(R.health_growth) / 100, y - now), people = [R.you_medicare, R.spouse_medicare].map(y => n(y, retire));
  const med = n(R.health_medicare), pre = Math.max(med, n(R.health_pre65)), healthYear = people.length * med * hg(retire);
  const rentFree = rent.known ? net(rent.free_year * share) : 0;
  const effTax = t * n(inp.pretax_share), i = impliedReturn(wr);          // only pre-tax money is taxed when withdrawn

  // Need with each complication switched on in turn; the differences are what each one adds.
  const need = on => {
    let sum = 0;
    for (let k = 0; k < HORIZON; k++) {
      const y = retire + k, g = hg(on.growth ? y : retire);
      const health = people.reduce((x, m) => x + (on.pre && y < m ? pre : med) * g, 0);
      const benefits = ss.reduce((x, p) => x + (on.ss && y < p.start ? 0 : p.amount), 0);
      const r = !rent.known ? 0 : on.mortgage ? net(rent.year(y) * share) : rentFree;
      sum += Math.max(0, n(R.spend) + health - ssNet(benefits) - r) / (1 - effTax) * Math.pow(1 + i, -k);
    }
    return sum;
  };
  const steps = [need({}), need({ growth: 1 }), need({ growth: 1, ss: 1 }), need({ growth: 1, ss: 1, pre: 1 }), need({ growth: 1, ss: 1, pre: 1, mortgage: 1 })];
  const total = steps[4];

  // Projection: the stock share you actually hold until the glide path falls below it, then the glide path.
  const held = inp.stocks_now === null || inp.stocks_now === undefined ? null : n(inp.stocks_now);
  const contrib = R.contrib !== null && R.contrib !== undefined && R.contrib !== "" ? n(R.contrib) : n(inp.contrib);
  const rate = (c, atTarget) => y => { const g = glide(inp.target, y), k = held === null || atTarget ? g : Math.min(held, g), sp = n(R.spread, 2);
    const d = c === "low" ? -sp : c === "high" ? sp : 0;
    return k * (n(R.stock_real, 5) + d) / 100 + (1 - k) * (n(R.bond_real, 2) + d / 2) / 100; };
  const cases = {};
  for (const c of CASES) {
    const f = rate(c), proj = grow(n(inp.balance), contrib, now, retire, f);
    cases[c] = { projected: proj, funded: total > 0 ? proj / total : 1, contrib_needed: contribFor(n(inp.balance), total, now, retire, f),
      from_balance: grow(n(inp.balance), 0, now, retire, f), from_contrib: grow(0, contrib, now, retire, f) };
  }
  const atTarget = grow(n(inp.balance), contrib, now, retire, rate("base", true));
  const gap = Math.max(0, n(R.spend) + healthYear - ssNet(ssFull) - rentFree);
  return { retire, years: Math.max(0, retire - now), spend: n(R.spend), tax_rate: t, eff_tax: effTax, withdrawal_rate: wr, rent, rent_after_tax: rentFree,
    ss_full: ssFull, ss_after_tax: ssNet(ssFull), health_year: healthYear, health_end: people.length * med * hg(retire + HORIZON - 1), gap_after_tax: gap, draw: gap / (1 - effTax),
    level_need: steps[0], health_growth_adds: steps[1] - steps[0], ss_bridge: steps[2] - steps[1], health_bridge: steps[3] - steps[2], mortgage_adds: steps[4] - steps[3],
    need: total, contrib, cases, stocks_now: held, stocks_target: glide(inp.target, Math.floor(now)), projected_at_target: atTarget };
}

/** College starts in the fall: about two-thirds of the way through the start year. */
export const FALL = 0.65;
/** College for one child. inp: { balance, contrib (per year, current pace), now (fractional year) or year }. c: college settings; child: { code, start }. */
export function college(inp, c, child, coverPct = 100) {
  const start = n(child.start), years = n(c.years, 4), now = n(inp.now, inp.year), fall = start + FALL;
  const cost = [];
  for (let k = 0; k < years; k++) cost.push(n(c.cost) * Math.pow(1 + n(c.growth_real) / 100, Math.max(0, fall + k - now)));
  const need = cost.reduce((a, b) => a + b, 0);
  const rate = d => () => (n(c.return_real, 3.5) + d) / 100, sp = n(c.spread, 1.5);
  const at = (contrib, d = 0) => grow(n(inp.balance), contrib, now, fall, rate(d));
  const pace = at(n(inp.contrib)), stop = at(0);
  return {
    code: child.code, start, years, need, per_year: cost,
    pace: { contrib: n(inp.contrib), projected: pace, funded: need ? pace / need : 1, low: at(n(inp.contrib), -sp), high: at(n(inp.contrib), sp) },
    stop: { projected: stop, funded: need ? stop / need : 1, kids_pay: Math.max(0, need - stop) },
    full: { contrib: contribFor(n(inp.balance), need, now, fall, rate(0)) },
    partial: { pct: coverPct, contrib: contribFor(n(inp.balance), need * coverPct / 100, now, fall, rate(0)), kids_pay: need * (100 - coverPct) / 100 },
    rotc: { leftover: pace, roth_rollover_max: 35000 },
  };
}

/** Merge stored settings over the defaults, section by section. */
export function merged(stored = {}) {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = { ...DEFAULTS[k], ...(stored[k] || {}) };
  return out;
}
