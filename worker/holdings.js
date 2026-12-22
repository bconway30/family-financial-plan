// Holdings view: every fund across the scope's accounts, what kind it is, the look-through split by asset class,
// the stocks gap to target in dollars, and which accounts hold the bonds and cash.
import { listAccounts } from "./accounts.js";
import { profileOf, targetFor } from "./mix.js";

// Share of a fund's US stocks that is large cap, by category. Blends follow the total US market (roughly 80% large).
const LARGE_SHARE = { "US large cap": 1, "US small/mid cap": 0, "Single stock": 1 };
const largeShare = cat => (cat in LARGE_SHARE ? LARGE_SHARE[cat] : 0.8);

export const BUCKETS = [["us_large", "US large-cap stocks"], ["us_small", "US small/mid-cap stocks"], ["intl_dev", "International developed stocks"],
  ["em", "Emerging-market stocks"], ["other", "Other-region stocks (Canada, Latin America, Middle East, Africa)"], ["bonds", "Bonds and stable value"],
  ["cash", "Cash"], ["unknown", "No profile yet"]];

export async function holdingsView(env, scope) {
  const goal = scope && scope.startsWith("goal:") ? scope.slice(5) : null;
  const { accounts } = await listAccounts(env);
  const inScope = accounts.filter(a => a.as_of && (goal ? a.goal === goal : a.goal !== "Cash reserve"));
  const byId = new Map(inScope.map(a => [a.id, a]));
  const rows = (await env.DB.prepare(`
    SELECT sn.account_id, h.security_id, h.market_value_cents, s.name, s.ticker, s.category, s.price_source, s.employer_stock, s.profile_source,
           s.stocks_pct, s.bonds_pct, s.cash_pct, s.region_us, s.region_europe, s.region_dev_apac, s.region_em_asia, s.region_other, s.china_pct
    FROM accounts a JOIN snapshots sn ON sn.id = (SELECT id FROM snapshots WHERE account_id = a.id ORDER BY as_of DESC LIMIT 1)
    JOIN holdings h ON h.snapshot_id = sn.id AND h.vested = 1 JOIN securities s ON s.id = h.security_id`).all()).results
    .filter(r => byId.has(r.account_id));

  // Scale each account's uploaded holdings to its latest daily value (as the mix cards do).
  const uploaded = new Map();
  for (const r of rows) uploaded.set(r.account_id, (uploaded.get(r.account_id) || 0) + r.market_value_cents);
  const buckets = Object.fromEntries(BUCKETS.map(([k]) => [k, 0]));
  const funds = new Map(), where = new Map();
  let total = 0, stocks = 0, employer = 0;
  for (const r of rows) {
    const a = byId.get(r.account_id), up = uploaded.get(r.account_id);
    const v = up > 0 ? r.market_value_cents * (a.value_cents / up) : 0, p = profileOf({ ...r, account_type: a.account_type });
    total += v; stocks += v * p.stocks;
    if (r.employer_stock || a.account_type === "Stock plan (RSU)") employer += v;
    const sv = v * p.stocks;
    if (p.regions) {
      const us = sv * p.regions.us, ls = largeShare(r.category);
      buckets.us_large += us * ls; buckets.us_small += us * (1 - ls);
      buckets.intl_dev += sv * (p.regions.europe + p.regions.dev_apac); buckets.em += sv * p.regions.em_asia; buckets.other += sv * p.regions.other;
    } else buckets.unknown += sv;
    buckets.bonds += v * p.bonds; buckets.cash += v * p.cash; buckets.unknown += v * p.unknown;
    const autoCat = p.source === "assumed cash" ? "Cash / money market" : p.source === "assumed bond-like" ? "Stable value" : null;
    const f = funds.get(r.security_id) || { id: r.security_id, name: r.name, ticker: r.ticker, category: r.category || autoCat,
      stocks_pct: p.source === "no profile" ? null : Math.round(p.stocks * 100), profiled: p.source !== "no profile", cents: 0, accounts: new Map() };
    f.cents += v; f.accounts.set(a.label, (f.accounts.get(a.label) || 0) + v); funds.set(r.security_id, f);
    const w = where.get(a.id) || { label: a.label, tax_treatment: a.tax_treatment, account_type: a.account_type, cents: 0 };
    w.cents += v * (p.bonds + p.cash); where.set(a.id, w);
  }
  const pct = c => (total > 0 ? (c / total) * 100 : 0);
  const t = goal ? targetFor(await env.DB.prepare("SELECT * FROM targets WHERE goal = ?").bind(goal).first(), new Date().getUTCFullYear()) : null;
  return {
    scope: scope || "all", goal, total_cents: Math.round(total),
    buckets: BUCKETS.map(([k, label]) => ({ key: k, label, cents: Math.round(buckets[k]), pct: pct(buckets[k]) })).filter(b => b.key !== "unknown" || b.cents > 0),
    employer_cents: Math.round(employer), employer_pct: pct(employer),
    // Measured on the part with a profile, so funds without one don't read as "not stocks".
    target: t && (() => { const known = total - buckets.unknown;
      return { stocks_pct: t.stocks, known_cents: Math.round(known), unknown_pct: pct(buckets.unknown), stocks_cents: Math.round(known * t.stocks / 100),
        gap_cents: Math.round(known * t.stocks / 100 - stocks), band: t.band }; })(),
    stocks_cents: Math.round(stocks),
    funds: [...funds.values()].sort((a, b) => b.cents - a.cents).map(f => ({ ...f, cents: Math.round(f.cents), pct: pct(f.cents),
      accounts: [...f.accounts.entries()].sort((x, y) => y[1] - x[1]).map(([label, c]) => ({ label, cents: Math.round(c) })) })),
    bonds_cash_by_account: [...where.values()].filter(w => w.cents >= 100).sort((a, b) => b.cents - a.cents).map(w => ({ ...w, cents: Math.round(w.cents) })),
  };
}
