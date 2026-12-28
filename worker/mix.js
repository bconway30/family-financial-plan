// Asset mix, regions and concentration, from each account's latest holdings and latest value.
// A holding with no profile counts as "unknown" rather than being guessed, except obvious cash and stable-value lines.

export const REGIONS = [["us", "United States"], ["europe", "Europe"], ["dev_apac", "Developed Asia-Pacific"], ["em_asia", "Emerging Asia"], ["other", "Other"]];
export const LIMITS = { region: 50, china: 10, employer: 10, single: 25 };   // % of the relevant total before a flag (US excluded from region flag)

/** Mix of one holding: {stocks, bonds, cash, unknown} fractions, and region fractions of its stock part (or null). */
export function profileOf(sec) {
  const n = (sec.name || "").toLowerCase();
  if (sec.stocks_pct !== null && sec.stocks_pct !== undefined) {
    const st = +sec.stocks_pct || 0, bd = +sec.bonds_pct || 0, ca = +sec.cash_pct || 0, rest = Math.max(0, 100 - st - bd - ca);
    const reg = sec.region_us === null || sec.region_us === undefined ? null :
      Object.fromEntries(REGIONS.map(([k]) => [k, (+sec["region_" + k] || 0) / 100]));
    return { stocks: st / 100, bonds: bd / 100, cash: ca / 100, unknown: rest / 100, regions: reg, china: (+sec.china_pct || 0) / 100,
      source: sec.profile_source || "profile" };
  }
  if (sec.price_source === "cash" || /^cash\b|\bcash (balance|sweep|account)\b|\bsweep\b|money market|money fund|value advantage|government money|\bcore position\b/.test(n))
    return { stocks: 0, bonds: 0, cash: 1, unknown: 0, regions: null, china: 0, source: "assumed cash" };
  if (/stable value|tiaa traditional|^g fund\b/.test(n))
    return { stocks: 0, bonds: 1, cash: 0, unknown: 0, regions: null, china: 0, source: "assumed bond-like" };
  return { stocks: 0, bonds: 0, cash: 0, unknown: 1, regions: null, china: 0, source: "no profile" };
}

/**
 * holdings: [{account_id, goal, security_id, name, ticker, employer_stock, market_value_cents (at upload), ...profile}]
 * accountValue: Map(account_id -> current value cents). Holdings are scaled so each account sums to its current value.
 */
export function computeMix(holdings, accountValue) {
  const byAcct = new Map();
  for (const h of holdings) { if (!byAcct.has(h.account_id)) byAcct.set(h.account_id, []); byAcct.get(h.account_id).push(h); }
  const out = { total: 0, stocks: 0, bonds: 0, cash: 0, unknown: 0, regions: Object.fromEntries(REGIONS.map(([k]) => [k, 0])),
    regionUnknown: 0, china: 0, employer: 0, bySecurity: new Map(), unprofiled: new Map() };
  for (const [acct, list] of byAcct) {
    const uploaded = list.reduce((t, h) => t + h.market_value_cents, 0);
    const now = accountValue.has(acct) ? accountValue.get(acct) : uploaded;
    const scale = uploaded > 0 ? now / uploaded : 0;
    for (const h of list) {
      const v = h.market_value_cents * scale, p = profileOf(h);
      out.total += v; out.stocks += v * p.stocks; out.bonds += v * p.bonds; out.cash += v * p.cash; out.unknown += v * p.unknown;
      const sv = v * p.stocks;
      if (p.regions) { for (const [k] of REGIONS) out.regions[k] += sv * p.regions[k]; out.china += sv * p.china; }
      else out.regionUnknown += sv;
      if (h.employer_stock || h.account_type === "Stock plan (RSU)") out.employer += v;
      const key = h.security_id;
      const s = out.bySecurity.get(key) || { name: h.name, ticker: h.ticker, cents: 0 };
      s.cents += v; out.bySecurity.set(key, s);
      if (p.source === "no profile") out.unprofiled.set(key, h.name);
    }
  }
  return out;
}

export function targetFor(t, year) {
  if (!t) return null;
  const span = t.end_year - t.start_year, k = span > 0 ? Math.min(1, Math.max(0, (year - t.start_year) / span)) : 1;
  const stocks = t.stocks_start + (t.stocks_end - t.stocks_start) * k;
  return { stocks, bonds_cash: 100 - stocks, us: stocks * t.us_share / 100, intl: stocks * (100 - t.us_share) / 100, band: t.band,
    start_year: t.start_year, stocks_start: t.stocks_start, end_year: t.end_year, stocks_end: t.stocks_end, us_share: t.us_share };
}

/** JSON-friendly summary with percentages, target differences and flags. */
export function summarize(m, target) {
  const pct = c => (m.total > 0 ? (c / m.total) * 100 : 0);
  const stockTotal = m.stocks || 0;
  const rpct = c => (stockTotal > 0 ? (c / stockTotal) * 100 : 0);
  const known = Object.values(m.regions).reduce((a, b) => a + b, 0);
  const res = {
    total_cents: Math.round(m.total),
    mix: { stocks: pct(m.stocks), bonds: pct(m.bonds), cash: pct(m.cash), unknown: pct(m.unknown) },
    regions: REGIONS.map(([k, label]) => ({ key: k, label, pct: rpct(m.regions[k]) })),
    region_unknown_pct: rpct(m.regionUnknown),
    china_pct: rpct(m.china),
    us_pct_of_stocks: known > 0 ? (m.regions.us / known) * 100 : null,
    employer_pct: pct(m.employer),
    largest: [...m.bySecurity.values()].sort((a, b) => b.cents - a.cents).slice(0, 3).map(s => ({ ...s, cents: Math.round(s.cents), pct: pct(s.cents) })),
    unprofiled: [...m.unprofiled.values()],
    flags: [],
  };
  const f = res.flags;
  if (target) {
    res.target = target;
    const bondsCash = res.mix.bonds + res.mix.cash;
    res.diff = { stocks: res.mix.stocks - target.stocks, bonds_cash: bondsCash - target.bonds_cash,
      us_share: res.us_pct_of_stocks === null ? null : res.us_pct_of_stocks - target.us_share };
    // Money with no fund profile might be stocks, so only call stocks "under" if they'd be under even then.
    const under = target.stocks - (res.mix.stocks + res.mix.unknown) > target.band;
    if (res.diff.stocks > target.band || under) f.push(`Stocks are ${res.mix.stocks.toFixed(0)}%, target ${target.stocks.toFixed(0)}% (${res.diff.stocks > 0 ? "over" : "under"} by ${Math.abs(res.diff.stocks).toFixed(0)} points)`);
    if (res.diff.us_share !== null && Math.abs(res.diff.us_share) > target.band) f.push(`US is ${res.us_pct_of_stocks.toFixed(0)}% of stocks, target ${target.us_share}%`);
  }
  for (const r of res.regions) if (r.key !== "us" && r.pct > LIMITS.region) f.push(`${r.label} is ${r.pct.toFixed(0)}% of stocks`);
  if (res.china_pct > LIMITS.china) f.push(`China is ${res.china_pct.toFixed(0)}% of stocks`);
  if (res.employer_pct > LIMITS.employer) f.push(`Employer stock is ${res.employer_pct.toFixed(0)}% of this total`);
  if (res.mix.unknown > 5) f.push(`${res.mix.unknown.toFixed(0)}% has no fund profile yet, so the mix is incomplete`);
  return res;
}
