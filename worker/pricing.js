// Pricing: where each holding's daily price comes from, parsing each source, and valuing accounts day by day.
// Pure functions only (used by scripts/nightly.mjs and the tests). Only ticker symbols and fund ids leave the app.

export const TSP_FUNDS = ["L Income", "L 2030", "L 2035", "L 2040", "L 2045", "L 2050", "L 2055", "L 2060", "L 2065", "L 2070", "L 2075",
  "G Fund", "F Fund", "C Fund", "S Fund", "I Fund"];
// Fallback proxies for holdings with no feed of their own (matched on name). Values between uploads are estimates.
export const DEFAULT_PROXIES = [
  [/(t\.? ?rowe|\btrp\b).*retirement 2050|retirement 2050 trust/i, "TRRMX"],
];
const FEED_RE = /^(?:[A-Z0-9][A-Z0-9.\-]{0,11}|TSP:[A-Za-z0-9 ]{3,12}|NY529:\d{4,9}|VA529:[a-z0-9\-]{3,30})$/;
export const validFeed = s => s === null || s === "" || FEED_RE.test(s);

const norm = s => String(s || "").toLowerCase().replace(/portfolio|fund|trust|\(cit\)/g, "").replace(/[^a-z0-9]/g, "");

/** Pick a feed for a security. provider is the account's provider; nyFunds = [{fundId, fundName}] from the NY plan. */
export function autoFeed(sec, provider, nyFunds = []) {
  if (sec.ticker) return { feed: sec.ticker, note: "Tiingo" };
  const p = String(provider || "").toLowerCase(), name = String(sec.name || "");
  if (/thrift savings|\btsp\b/.test(p)) {
    const m = name.match(/^\s*(L\s*(?:Income|20\d\d)|[GFCSI])(?:\s*Fund)?\b/i);
    if (m) {
      const key = m[1].replace(/\s+/g, " ").trim();
      const col = /^L/i.test(key) ? "L " + key.slice(1).trim().replace(/^income$/i, "Income") : key.toUpperCase() + " Fund";
      if (TSP_FUNDS.includes(col)) return { feed: "TSP:" + col, note: "TSP share price" };
    }
  }
  if (/\bny\b|new york|nysaves/.test(p)) {
    const n = norm(name), hit = nyFunds.find(f => norm(f.fundName) === n);
    if (hit) return { feed: "NY529:" + hit.fundId, note: "NY 529 unit price" };
  }
  if (/virginia|invest529/.test(p)) {
    const y = name.match(/\b(20[2-5]\d)\b/);
    if (y) return { feed: "VA529:" + y[1], note: "Virginia 529 unit price" };
    const slug = name.toLowerCase().replace(/portfolio|index/g, "").trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (slug) return { feed: "VA529:" + slug, note: "Virginia 529 unit price (guessed page)" };
  }
  return { feed: null, note: "" };
}
export function defaultProxy(name) {
  const hit = DEFAULT_PROXIES.find(([re]) => re.test(name || ""));
  return hit ? hit[1] : null;
}

// ---------- source parsers -> [{date, close, adj}] ----------
export function parseTiingo(json) {
  if (!Array.isArray(json)) return [];
  return json.filter(r => r && r.close > 0).map(r => ({ date: String(r.date).slice(0, 10), close: +r.close, adj: +(r.adjClose > 0 ? r.adjClose : r.close) }));
}

/** TSP CSV (Date, L Income, ..., I Fund; newest first) -> { 'TSP:C Fund': [{date, close, adj}] } for the wanted columns. */
export function parseTspCsv(text, wanted, since = "0000") {
  const lines = String(text).trim().split(/\r?\n/);
  const head = lines[0].split(",").map(s => s.trim());
  const cols = {};
  for (const w of wanted) { const i = head.indexOf(w.replace(/^TSP:/, "")); if (i > 0) cols[w] = i; }
  const out = Object.fromEntries(Object.keys(cols).map(k => [k, []]));
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(",");
    const date = (c[0] || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < since) continue;
    for (const [k, idx] of Object.entries(cols)) { const v = +c[idx]; if (v > 0) out[k].push({ date, close: v, adj: v }); }
  }
  return out;
}

export function parseNy(json) {
  const p = json && json.perf;
  if (!p || !(p.price > 0) || !p.priceDate) return [];
  const m = String(p.priceDate).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? [{ date: m[1], close: +p.price, adj: +p.price }] : [];
}

/** Virginia Invest529 portfolio page: the "Historical Prices" table (MM/DD/YYYY, $price). */
export function parseVaPage(html) {
  const i = String(html).indexOf("Historical Prices");
  if (i < 0) return [];
  const seg = html.slice(i, i + 4000), out = [];
  for (const m of seg.matchAll(/<td>\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*<\/td>\s*<td>\s*(?:&#36;|\$)\s*([\d,]+\.?\d*)\s*<\/td>/g)) {
    const v = +m[4].replace(/,/g, "");
    if (v > 0) out.push({ date: `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`, close: v, adj: v });
  }
  return out;
}

// ---------- valuation ----------
export function weekdays(from, to) {
  const out = [];
  for (let d = new Date(from + "T12:00:00Z"); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1))
    if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10));
  return out;
}
const addDays = (s, n) => { const d = new Date(s + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 86400000);

/** Price series lookup: latest price on or before `date`, at most `maxGap` days old. */
export function makeLookup(prices) {          // prices: Map(symbol -> [{date, close, adj}] sorted ascending)
  return (symbol, date, maxGap = 7) => {
    const s = symbol && prices.get(symbol);
    if (!s || !s.length || s[0].date > date) return null;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid].date <= date) lo = mid; else hi = mid - 1; }
    return daysBetween(s[lo].date, date) <= maxGap ? s[lo] : null;
  };
}

const FLOW_SIGN = { "Transfer out (to another account here)": -1, "Withdrawal": -1, "Fee": -1 };

/**
 * Value one account on each date.
 * snapshots: [{as_of, holdings:[{units, unit_value, market_value_cents, vested, interest_rate, feed_symbol, proxy}]}] ascending
 * flows: [{date, type, amount_cents}] confirmed cash flows
 * Returns [{date, value_cents, estimated, snapshot_date}] for dates on/after the first snapshot.
 */
export function valueAccount(snapshots, flows, dates, lookup) {
  const out = [];
  let si = -1;
  for (const date of dates) {
    while (si + 1 < snapshots.length && snapshots[si + 1].as_of <= date) si++;
    if (si < 0) continue;
    const snap = snapshots[si];
    let cents = 0;
    for (const h of snap.holdings) {
      if (!h.vested) continue;
      cents += holdingValue(h, snap.as_of, date, lookup);
    }
    for (const f of flows) if (f.date > snap.as_of && f.date <= date) cents += (FLOW_SIGN[f.type] || 1) * f.amount_cents;
    out.push({ date, value_cents: Math.round(cents), estimated: date === snap.as_of ? 0 : 1, snapshot_date: snap.as_of });
  }
  return out;
}

export function holdingValue(h, asOf, date, lookup) {
  const mv = h.market_value_cents;
  if (date === asOf) return mv;
  // Own feed: follow it (adjusted for distributions when we have its price on the upload date).
  if (h.feed_symbol) {
    const now = lookup(h.feed_symbol, date), then = lookup(h.feed_symbol, asOf);
    if (now && then) return mv * (now.adj / then.adj);
    if (now) return h.units * now.close * 100;
    // The feed has stopped: hold its last price since the upload rather than dropping back to the uploaded value.
    const last = lookup(h.feed_symbol, date, Infinity);
    if (last && last.date >= asOf) return then ? mv * (last.adj / then.adj) : h.units * last.close * 100;
  }
  // Proxy fund: apply its return since the upload.
  if (h.proxy) {
    const now = lookup(h.proxy, date), then = lookup(h.proxy, asOf);
    if (now && then) return mv * (now.adj / then.adj);
  }
  // Interest-bearing (CD, savings, TIAA Traditional with a rate): simple daily accrual.
  if (h.interest_rate > 0) return mv * (1 + h.interest_rate * Math.max(0, daysBetween(asOf, date)) / 365);
  return mv;                                   // flat until the next upload
}

export { addDays, daysBetween };
