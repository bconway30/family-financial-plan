// Performance: contributions vs. market gain, personal (money-weighted) return, time-weighted return, benchmark.
// Pure functions; the nightly job runs them and stores the results in perf_cache.
import { FLOW_SIGN } from "./lists.js";

export const PERIODS = ["1M", "3M", "YTD", "1Y", "ALL"];
export const BENCHMARK = { symbol: "SPY", name: "S&P 500" };
// A fairer yardstick: index funds in the same split of US stocks, international stocks, bonds and cash as the accounts being measured.
export const BLEND = { us: "VTI", intl: "VXUS", bonds: "BND", cash: "BIL" };
const D = s => new Date(s + "T12:00:00Z");
const iso = d => d.toISOString().slice(0, 10);
const days = (a, b) => (D(b) - D(a)) / 86400000;

export function periodStart(period, end, first) {
  if (period === "YTD") return `${+end.slice(0, 4) - 1}-12-31`;
  const back = { "1M": 1, "3M": 3, "1Y": 12 }[period];
  if (!back) return first;
  // Same day of the month, or that month's last day when it's shorter (Mar 31 → Feb 28, not Mar 3).
  const [y, m, d] = end.split("-").map(Number), last = new Date(Date.UTC(y, m - back, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m - 1 - back, Math.min(d, last), 12)));
}

/** Blend weights (adding to 1) from computeMix() totals, or null when under half the money has a fund profile. */
export function blendWeights(m) {
  const known = m.stocks + m.bonds + m.cash;
  if (!(m.total > 0) || known < m.total / 2) return null;
  const reg = Object.values(m.regions).reduce((a, b) => a + b, 0), us = reg > 0 ? m.regions.us / reg : 1;   // no region data: treated as US
  return { us: m.stocks * us / known, intl: m.stocks * (1 - us) / known, bonds: m.bonds / known, cash: m.cash / known };
}

/** Level of a blend, rebalanced daily, on each date; null from the first date a needed price is missing. price(symbol, date) → adj or null. */
export function blendLevels(weights, dates, price) {
  const parts = Object.entries(weights).filter(([, w]) => w > 0.0005), out = new Map();
  let level = 1, prev = null;
  for (const d of dates) {
    const now = parts.map(([k]) => price(BLEND[k], d));
    if (now.some(p => !p)) { if (prev) break; continue; }
    if (prev) level *= 1 + parts.reduce((t, [, w], i) => t + w * (now[i] / prev[i] - 1), 0);
    prev = now; out.set(d, level);
  }
  return out;
}

export const signed = f => (FLOW_SIGN[f.type] || 0) * f.amount_cents;

/** Money-weighted annual rate: flows [{date, amount}] where money in is negative, money out (and the end value) positive. */
export function xirr(cfs) {
  if (cfs.length < 2 || !cfs.some(c => c.amount > 0) || !cfs.some(c => c.amount < 0)) return null;
  const t0 = cfs[0].date;
  const npv = r => cfs.reduce((s, c) => s + c.amount / Math.pow(1 + r, days(t0, c.date) / 365), 0);
  let lo = -0.9999, hi = 10, flo = npv(lo), fhi = npv(hi);
  if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2, fm = npv(mid);
    if (Math.abs(fm) < 1e-7 || hi - lo < 1e-10) return mid;
    if (fm * flo < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

/** Combine accounts into one daily series. An account that starts later brings its first value in as money added. */
export function combine(seriesList) {          // seriesList: [{values:[{date, value_cents, estimated}], flows:[{date, cents, estimated}]}]
  const total = new Map(), flows = [];
  const allDates = [...new Set(seriesList.flatMap(s => s.values.map(v => v.date)))].sort();
  for (const s of seriesList) {
    if (!s.values.length) continue;
    const byDate = new Map(s.values.map(v => [v.date, v]));
    let last = null;
    for (const d of allDates) {
      if (d < s.values[0].date) continue;
      const v = byDate.get(d) || last;                 // carry the last value over gaps
      if (!v) continue;
      last = v;
      const t = total.get(d) || { date: d, value_cents: 0, estimated: 0 };
      t.value_cents += v.value_cents; t.estimated = t.estimated || v.estimated;
      total.set(d, t);
    }
    if (allDates[0] < s.values[0].date) flows.push({ date: s.values[0].date, cents: s.values[0].value_cents, estimated: 0, opening: true });
    flows.push(...s.flows);
  }
  return { values: [...total.values()].sort((a, b) => a.date.localeCompare(b.date)), flows };
}

/**
 * When the data really starts for a group of accounts: the first account start date by which accounts holding at least
 * `share` of the group's money (each at its own first value) are present. Earlier history from a few accounts is ignored,
 * so a first upload isn't read as money added. Accounts that start later still count as money added.
 */
export function dataStart(parts, share = 0.9) {
  const firsts = parts.filter(p => p.values.length).map(p => ({ date: p.values[0].date, v: Math.max(0, p.values[0].value_cents) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const total = firsts.reduce((t, f) => t + f.v, 0);
  if (!firsts.length) return null;
  if (total <= 0) return firsts[firsts.length - 1].date;
  let c = 0;
  for (const f of firsts) { c += f.v; if (c >= total * share) return f.date; }
  return firsts[firsts.length - 1].date;
}

/**
 * values: [{date, value_cents, estimated}] ascending; flows: [{date, cents (signed), estimated}]; bench(date) -> adj price or null.
 * Returns null when there is no value in the period.
 */
export function computePerf({ values, flows, period, bench, floor = null, blend = null }) {
  if (!values.length) return null;
  const end = values[values.length - 1].date;
  const asked = periodStart(period, end, values[0].date);
  const want = floor && floor > asked ? floor : asked;
  let si = 0;
  for (let i = 0; i < values.length; i++) if (values[i].date <= want) si = i;
  const s = values[si], e = values[values.length - 1];
  const inP = flows.filter(f => f.date > s.date && f.date <= e.date).sort((a, b) => a.date.localeCompare(b.date));
  const added = inP.reduce((t, f) => t + f.cents, 0);
  const gain = e.value_cents - s.value_cents - added;

  // Time-weighted: chain daily returns, money moving in or out counted at the end of its day.
  let twr = 1, fi = 0, ok = true;
  for (let i = si + 1; i < values.length; i++) {
    let f = 0;
    while (fi < inP.length && inP[fi].date <= values[i].date) f += inP[fi++].cents;
    const prev = values[i - 1].value_cents;
    if (prev > 0) twr *= (values[i].value_cents - f) / prev;
    else if (values[i].value_cents - f !== 0) ok = false;
  }
  const span = days(s.date, e.date);
  const annual = span >= 365;
  // Personal (money-weighted) return: XIRR, annual, for a year or more; Modified Dietz for the period itself when shorter.
  let mw = null;
  if (span >= 365) mw = xirr([{ date: s.date, amount: -s.value_cents }, ...inP.map(f => ({ date: f.date, amount: -f.cents })), { date: e.date, amount: e.value_cents }]);
  else if (span > 0) {
    const base = s.value_cents + inP.reduce((t, f) => t + f.cents * (days(f.date, e.date) / span), 0);
    mw = base > 0 ? gain / base : null;
  }
  const twrPeriod = ok && span > 0 ? twr - 1 : null;
  const b0 = bench && bench(s.date), b1 = bench && bench(e.date);
  const benchPeriod = b0 && b1 ? b1 / b0 - 1 : null;
  const l0 = blend && blend.levels.get(s.date), l1 = blend && blend.levels.get(e.date);
  const ann = r => (r === null ? null : annual ? Math.pow(1 + r, 365 / span) - 1 : r);

  // Chart: value and money put in (start value + net additions), at most ~120 points.
  const step = Math.max(1, Math.ceil((values.length - si) / 120));
  const series = [];
  let cum = s.value_cents, k = 0;
  for (let i = si; i < values.length; i++) {
    while (k < inP.length && inP[k].date <= values[i].date) cum += inP[k++].cents;
    if ((i - si) % step === 0 || i === values.length - 1) series.push([values[i].date, values[i].value_cents, cum]);
  }
  return {
    period, start: s.date, end: e.date, annualized: annual, limited: !!(floor && floor > asked && period !== "ALL"), data_start: floor,
    start_cents: s.value_cents, end_cents: e.value_cents, added_cents: added, gain_cents: gain,
    added_estimated_cents: inP.filter(f => f.estimated).reduce((t, f) => t + f.cents, 0),
    end_estimated: !!e.estimated,
    personal_return: mw,
    twr: ann(twrPeriod),
    benchmark: { ...BENCHMARK, return: ann(benchPeriod) },
    blend: l0 && l1 ? { return: ann(l1 / l0 - 1), weights: Object.fromEntries(Object.entries(blend.weights).map(([k, w]) => [k, Math.round(w * 100)])) } : null,
    series,
  };
}
