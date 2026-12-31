// App shell: hash routes (#dashboard #accounts #account/<id> #upload #goals #more), data from /api.
import { readFile } from "./sheet-read.js";
import * as Plan from "./plan.js";
import * as BM from "./budget-math.js";
import * as Say from "./insights.js";
import { TERMS } from "./terms.js";
import { readCsv, readXlsx } from "./sheet-read.js";

const $ = s => document.querySelector(s);
const TABS = { dashboard: "Dashboard", accounts: "Accounts", budget: "Budget", goals: "Goals", more: "More" };
const TAB_OF = { bperiod: "budget", btxns: "budget", bupload: "budget", bplan: "budget", badd: "budget", holdings: "dashboard", account: "accounts", upload: "accounts", contributions: "accounts", profile: "dashboard" };
let me = null, pendingImport = null;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
const money = c => usd.format((c || 0) / 100);
const qty = n => (+n).toLocaleString("en-US", { maximumFractionDigits: 3 });
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const GOAL_ORDER = ["Retirement", "College - BC", "College - CC", "College - TC", "General investing", "Cash reserve"];
const goalRank = g => { const i = GOAL_ORDER.indexOf(g); return i < 0 ? 99 : i; };
const day = s => s ? new Date(s + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—";

async function api(path, opts = {}) {
  const write = opts.method && opts.method !== "GET";
  const r = await fetch(path, { credentials: "same-origin", ...opts, body: write ? (opts.body || "{}") : undefined,
    headers: { ...(write ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok && !opts.raw) throw new Error(data.message || data.error || "HTTP " + r.status);
  return opts.raw ? { status: r.status, data } : data;
}

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  kids.flat().forEach(k => k !== null && k !== undefined && n.append(k));
  return n;
}

// A term with a dotted underline; tapping it shows (or hides) its one-line explanation right below.
function term(label, key) {
  const b = el("button", { type: "button", className: "term", textContent: label });
  b.setAttribute("aria-expanded", "false");
  let note = null;
  b.addEventListener("click", e => {
    e.preventDefault();
    if (note) { note.remove(); note = null; b.setAttribute("aria-expanded", "false"); return; }
    const text = el("div", { className: "explain", role: "note", textContent: TERMS[key] }), row = b.closest("tr");
    note = row ? el("tr", {}, el("td", { colSpan: row.cells.length }, text)) : text;
    (row || b.closest(".split > div") || b.closest("label") || b.closest("p, h2, h3, .lbl") || b).after(note);
    b.setAttribute("aria-expanded", "true");
  });
  return b;
}

// ---------- routing ----------
function route() {
  const [view, arg] = (location.hash.slice(1) || "dashboard").split("/");
  const name = TABS[view] || TAB_OF[view] ? view : "dashboard";
  document.querySelectorAll(".view").forEach(v => { v.hidden = v.id !== "view-" + name; });
  const tab = TAB_OF[name] || name;
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === tab));
  $("#title").textContent = { upload: "Upload", contributions: "Contributions", profile: "Fund profile", holdings: "Holdings", bperiod: "Budget",
    btxns: "Transactions", bupload: "Upload transactions", bplan: "Budget plan", badd: "Add a transaction" }[name] || TABS[tab];
  window.scrollTo(0, 0);
  ({ dashboard: showDashboard, accounts: showAccounts, account: () => showAccount(arg), upload: showUpload, contributions: showContributions, profile: () => showProfile(arg), holdings: () => showHoldings(arg),
     goals: showGoals, more: showMore, budget: showBudget, bperiod: () => showBPeriod(arg), btxns: () => showBTxns(arg), bupload: showBUpload,
     bplan: showBPlan, badd: showBAdd }[name] || (() => {}))();
}

// ---------- performance ----------
const PERIOD_LABEL = { "1M": "1 month", "3M": "3 months", YTD: "Year to date", "1Y": "1 year", ALL: "All" };
let perfPeriod = "YTD";
const pct = r => r === null || r === undefined ? "—" : (r >= 0 ? "+" : "−") + Math.abs(r * 100).toFixed(1) + "%";
const signedMoney = c => (c >= 0 ? "+" : "−") + money(Math.abs(c));
const cls = c => c > 0 ? "pos" : c < 0 ? "neg" : "";

function perfChart(series) {
  if (!series || series.length < 2) return null;
  const W = 300, H = 150, pad = 6, vals = series.flatMap(r => [r[1], r[2]]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const x = i => (i / (series.length - 1)) * W, y = v => H - pad - ((v - min) / (max - min || 1)) * (H - 2 * pad);
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("preserveAspectRatio", "none"); svg.classList.add("chart");
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Value compared with money put in");
  for (const [k, c] of [[2, "c"], [1, "v"]]) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", "M" + series.map((r, i) => `${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join("L")); p.setAttribute("class", c);
    svg.append(p);
  }
  return el("div", {}, svg, el("div", { className: "legend" }, el("span", {}, el("i"), "Value"), el("span", {}, el("i", { className: "c" }), "Money put in")));
}

function perfCard(p, title, onPeriod) {
  const chips = el("div", { className: "chips" }, Object.keys(PERIOD_LABEL).map(k =>
    el("button", { type: "button", className: k === perfPeriod ? "on" : "", textContent: k === "YTD" ? "YTD" : k === "ALL" ? "All" : k,
      ariaLabel: PERIOD_LABEL[k], onclick: () => { perfPeriod = k; onPeriod(); } })));
  if (!p) return el("div", { className: "card" }, el("h2", { textContent: title }), chips,
    el("p", { className: "muted small", textContent: "Performance appears after the next nightly price run." }));
  const ret = p.annualized ? " a year" : "", vs = Say.versusBlend(p);
  return el("div", { className: "card" }, el("h2", { textContent: title }), chips,
    el("p", { className: "sub", textContent: `${day(p.start)} – ${day(p.end)}${p.end_estimated ? " · latest values estimated" : ""}` }),
    p.limited ? el("p", { className: "sub warn", textContent: `Your data starts ${day(p.data_start)}, so this is measured from then, not the full ${PERIOD_LABEL[p.period].toLowerCase()}.` }) : null,
    el("div", { className: "split" },
      el("div", {}, "Value at start", el("b", { textContent: money(p.start_cents) })),
      el("div", {}, "Value now", el("b", { textContent: money(p.end_cents) })),
      el("div", {}, term("You added", "you_added"), el("b", { className: cls(p.added_cents), textContent: signedMoney(p.added_cents) })),
      el("div", {}, term("Markets added", "markets_added"), el("b", { className: cls(p.gain_cents), textContent: signedMoney(p.gain_cents) })),
      el("div", {}, term("Your return" + ret, "your_return"), el("b", { className: cls(p.personal_return), textContent: pct(p.personal_return) })),
      el("div", {}, term("Investments' return" + ret, "investments_return"), el("b", { className: cls(p.twr), textContent: pct(p.twr) })),
      p.blend ? el("div", {}, term("Index funds, same mix" + ret, "blend"), el("b", { className: cls(p.blend.return), textContent: pct(p.blend.return) })) : null),
    vs ? el("p", { className: "small", textContent: vs }) : null,
    perfChart(p.series),
    el("p", { className: "sub", textContent: (p.benchmark.return === null ? "" : `For reference, the ${p.benchmark.name} (all US stocks) returned ${pct(p.benchmark.return)}${ret} over the same dates. `)
      + (vs ? "" : "A comparison with index funds in your mix appears once most of this money has fund profiles. ")
      + (p.added_estimated_cents ? `Includes ${money(p.added_estimated_cents)} of estimated contributions.` : "") }));
}

// ---------- dashboard ----------
async function showDashboard() {
  try {
    const d = await api("/api/accounts");
    $("#dashTotal").textContent = d.accounts.length ? money(d.total_cents) : "—";
    $("#dashAsOf").textContent = asOfText(d);
    const goals = {};
    for (const a of d.accounts) goals[a.goal] = (goals[a.goal] || 0) + a.value_cents;
    let perf = { all: null, goals: [] };
    try { perf = await api("/api/performance?period=" + perfPeriod); } catch {}
    const gp = Object.fromEntries(perf.goals.map(g => [g.goal, g]));
    $("#dashPerf").replaceChildren(d.accounts.length ? perfCard(perf.all, "Performance", showDashboard) : "");
    $("#dashGoals").replaceChildren(...(d.accounts.length ? [el("div", { className: "card" }, el("h2", { textContent: "By goal" }),
      el("p", { className: "sub", textContent: PERIOD_LABEL[perfPeriod] }),
      el("table", { className: "t" }, el("tbody", {}, Object.entries(goals).sort((a, b) => goalRank(a[0]) - goalRank(b[0])).map(([g, c]) => {
        const p = gp[g];
        return el("tr", {}, el("td", {}, g, p ? el("div", { className: "sub", textContent:
            `You added ${signedMoney(p.added_cents)} · markets ${signedMoney(p.gain_cents)} · return ${pct(p.personal_return)}${p.annualized ? " a year" : ""}` }) : null),
          el("td", { className: "n", textContent: money(c) }));
      }))))] : []));
    showAttention(d, d.accounts.length ? loadMix() : Promise.resolve({}));
  } catch (e) { $("#dashAsOf").textContent = "Couldn't load balances (" + e.message + ")."; }
}

// Up to three things worth acting on; "All good" only when every check actually loaded.
const localToday = () => new Date().toLocaleDateString("en-CA");
async function showAttention(accounts, mixes) {
  const box = $("#dashAttention"), quiet = p => p.catch(() => null);
  const [budget, sync, m] = await Promise.all([quiet(api("/api/budget/summary")), quiet(api("/api/budget/sync")), quiet(mixes)]);
  const missed = [!budget || !sync ? "the budget" : null, !m ? "your mix" : null].filter(Boolean);
  const items = Say.attention({ accounts, budget, sync, mix: m && m.ret, all: m && m.all, today: localToday(), canEdit: !!(me && me.canEdit) });
  const draw = all => {
    const shown = all ? items : items.slice(0, 3), rest = items.length - shown.length;
    box.replaceChildren(el("div", { className: "card" }, el("h2", { textContent: "What needs attention" }),
      items.length ? el("ul", { className: "todo" }, shown.map(i => el("li", {}, el("a", { href: i.href }, el("span", { textContent: i.text }), el("span", { textContent: "›", ariaHidden: "true" })))))
        : missed.length ? null : el("p", { className: "pos", style: "margin:0", textContent: "All good. Nothing needs you right now." }),
      rest > 0 ? el("button", { type: "button", className: "link edit", textContent: `Show ${rest} more`, onclick: () => draw(true) }) : null,
      missed.length ? el("p", { className: "sub", textContent: `Couldn't check ${missed.join(" or ")}. Reload to try again.` }) : null));
  };
  draw(false);
}

const p0 = v => (v === null || v === undefined ? "—" : v.toFixed(0) + "%");
function bar(label, value, target, extra) {
  const v = Math.max(0, Math.min(100, value || 0));
  const track = el("div", { className: "track" }, el("div", { className: "fill", style: `width:${v}%` }));
  if (target !== undefined && target !== null) track.append(el("div", { className: "mark", style: `left:calc(${Math.min(100, target)}% - 1px)`, title: "Target" }));
  return el("div", { className: "bar" }, el("div", { className: "lbl" }, el("span", {}, label),
    el("span", { textContent: (extra ? extra + " · " : "") + p0(value) + (target !== undefined && target !== null ? ` · target ${p0(target)}` : "") })), track);
}
async function loadMix() {
  try {
    const [ret, all] = await Promise.all([api("/api/mix?scope=" + encodeURIComponent("goal:Retirement")), api("/api/mix?scope=all")]);
    const cards = [];
    if (ret.total_cents) {
      const t = ret.target;
      cards.push(el("div", { className: "card" }, el("h2", { textContent: "Retirement mix vs target" }),
        t ? el("p", { className: "sub" }, term("Your target path", "target_path"), `: stocks glide from ${t.stocks_start}% stocks (${t.start_year}) to ${t.stocks_end}% (${t.end_year}); this year ${p0(t.stocks)}. US is ${t.us_share}% of stocks.`) : null,
        el("div", { className: "bars" },
          bar("Stocks", ret.mix.stocks, t && t.stocks),
          bar(term("Bonds and stable value", "stable_value"), ret.mix.bonds, null),
          bar("Cash", ret.mix.cash, null),
          t ? bar("Bonds + cash", ret.mix.bonds + ret.mix.cash, t.bonds_cash) : null,
          ret.us_pct_of_stocks !== null ? bar("US share of stocks", ret.us_pct_of_stocks, t && t.us_share) : null,
          ret.mix.unknown > 0.5 ? bar(term("No profile yet", "profile"), ret.mix.unknown, null) : null),
        ret.flags.length ? el("ul", { className: "flags" }, ret.flags.map(f => el("li", { textContent: f }))) : el("p", { className: "small pos", textContent: "Within 5 points of target." }),
        el("a", { href: "#holdings/goal:Retirement", className: "more", textContent: "See funds and what's inside ›" })));
    }
    if (all.total_cents) {
      cards.push(el("div", { className: "card" }, el("h2", { textContent: "Where your stocks are" }),
        el("p", { className: "sub", textContent: "All investments except the cash reserve. Shares of the stock portion." }),
        el("div", { className: "bars" }, all.regions.map(r => bar(r.label, r.pct)),
          all.china_pct > 0.5 ? bar("…of which China", all.china_pct) : null,
          all.region_unknown_pct > 0.5 ? bar("Region not known yet", all.region_unknown_pct) : null),
        el("h2", { style: "margin-top:1rem" }, term("Concentration", "concentration")),
        el("table", { className: "t" }, el("tbody", {},
          el("tr", {}, el("td", { textContent: "Employer stock (vested)" }), el("td", { className: "n", textContent: p0(all.employer_pct) })),
          all.largest.map(s => el("tr", {}, el("td", {}, "Largest: " + s.name, s.ticker ? el("span", { className: "tag", textContent: s.ticker }) : null), el("td", { className: "n", textContent: p0(s.pct) }))))),
        el("p", { className: "sub", textContent: "Index funds hold hundreds of companies, so a large share in one fund isn't the same risk as one company." }),
        all.flags.length ? el("ul", { className: "flags" }, all.flags.map(f => el("li", { textContent: f }))) : null,
        all.unprofiled.length ? el("p", { className: "sub", textContent: `No profile yet: ${all.unprofiled.slice(0, 6).join(", ")}${all.unprofiled.length > 6 ? "…" : ""}. Tap "See all funds" to add them.` }) : null,
        el("a", { href: "#holdings/all", className: "more", textContent: "See all funds ›" })));
    }
    $("#dashMix").replaceChildren(...cards);
    return { ret, all };
  } catch (e) { $("#dashMix").replaceChildren(el("p", { className: "err", textContent: "Couldn't load the mix (" + e.message + ")." })); return null; }
}
const asOfText = d => !d.as_of ? "No uploads yet." : (d.as_of.oldest === d.as_of.newest ? "As of " + day(d.as_of.newest)
  : `As of ${day(d.as_of.oldest)} – ${day(d.as_of.newest)}`) + (d.accounts.some(a => a.estimated) ? " · includes estimates since your last uploads" : "");

// ---------- accounts ----------
async function showAccounts() {
  $("#uploadBtn").hidden = !(me && me.canEdit);
  const box = $("#accGroups");
  try {
    const d = await api("/api/accounts");
    $("#accTotal").textContent = d.accounts.length ? money(d.total_cents) : "—";
    $("#accAsOf").textContent = asOfText(d) + (d.unvested_cents ? ` · ${money(d.unvested_cents)} unvested not included` : "");
    if (!d.accounts.length) { box.replaceChildren(el("p", { className: "muted", textContent: "No accounts yet. Download the template, fill it in, and upload it." })); return; }
    const groups = new Map();
    for (const a of d.accounts) { if (!groups.has(a.goal)) groups.set(a.goal, []); groups.get(a.goal).push(a); }
    box.replaceChildren(...[...groups].sort((x, y) => goalRank(x[0]) - goalRank(y[0])).map(([goal, list]) => el("div", { className: "group" },
      el("h3", {}, el("span", { textContent: goal }), el("span", { textContent: money(list.reduce((t, a) => t + a.value_cents, 0)) })),
      list.map(a => el("a", { className: "rowlink", href: "#account/" + a.id },
        el("div", { className: "main" }, el("div", { className: "name", textContent: a.label }),
          el("div", { className: "sub", textContent: `${a.provider} · ${a.account_type}` + (a.as_of ? ` · ${day(a.as_of)}` : " · no upload yet") })),
        el("div", { className: "amt" }, a.as_of ? money(a.value_cents) : "—", a.estimated ? el("div", { className: "sub", textContent: "est." }) : null))))));
  } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: "Couldn't load accounts (" + e.message + ")." })); }
}

function sparkline(history) {
  const v = history.map(h => h.value_cents);
  if (v.length < 2) return null;
  const min = Math.min(...v), max = Math.max(...v), W = 300, H = 70, pad = 4;
  const pts = v.map((y, i) => `${(i / (v.length - 1)) * W},${H - pad - ((y - min) / (max - min || 1)) * (H - 2 * pad)}`);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("preserveAspectRatio", "none"); svg.classList.add("spark");
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Value at each upload");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", "M" + pts.join("L"));
  svg.append(p);
  return svg;
}

async function showAccount(id) {
  const box = $("#acctBody");
  box.replaceChildren(el("p", { className: "muted", textContent: "Loading…" }));
  try {
    const d = await api("/api/accounts/" + encodeURIComponent(id)), a = d.account;
    $("#title").textContent = a.label;
    const vested = d.holdings.filter(h => h.vested), unvested = d.holdings.filter(h => !h.vested);
    const latest = d.history[d.history.length - 1];
    const lastDaily = d.daily[d.daily.length - 1];
    const current = lastDaily && latest && lastDaily.date >= latest.as_of ? { cents: lastDaily.value_cents, date: lastDaily.date, est: !!lastDaily.estimated }
      : latest ? { cents: latest.value_cents, date: latest.as_of, est: false } : null;
    const holdingRows = list => list.map(h => el("tr", {},
      el("td", {}, h.name, h.ticker ? el("span", { className: "tag", textContent: h.ticker }) : null,
        el("div", { className: "sub", textContent: `${qty(h.units)} × ${usd2.format(h.unit_value)}` +
          (h.interest_rate ? ` · ${(h.interest_rate * 100).toFixed(2)}%` : "") + (h.maturity ? ` · matures ${day(h.maturity)}` : "") })),
      el("td", { className: "n", textContent: money(h.market_value_cents) })));
    const canEdit = me && me.canEdit;
    let perf = null;
    try { perf = (await api(`/api/performance?scope=account:${a.id}&period=${perfPeriod}`)).perf; } catch {}
    const perfBox = perfCard(perf, "Performance", () => showAccount(id));
    box.replaceChildren(...[
      el("div", { className: "card" },
        el("div", { className: "sub", textContent: `${a.provider} · ${a.account_type} · ${a.owner} · ${a.tax_treatment}` }),
        el("p", { className: "big", textContent: current ? money(current.cents) : "—" }),
        el("p", { className: "muted small", textContent: !current ? "No upload yet" : `As of ${day(current.date)}` +
          (current.est ? ` · estimated from daily prices since your ${day(latest.as_of)} upload` : "") }),
        sparkline(d.daily.length > 1 ? d.daily : d.history),
        el("p", { className: "small", textContent: `Net contributions on record: ${money(d.external_contributions_cents)}` +
          (d.external_contributions_cents !== d.net_contributions_cents ? ` (plus ${money(d.net_contributions_cents - d.external_contributions_cents)} moved between your own accounts)` : "") })),
      perfBox,
      vested.length ? el("div", { className: "card" }, el("h2", { textContent: "Holdings" }),
        el("p", { className: "sub", textContent: `Units and prices as uploaded on ${day(latest.as_of)}` }),
        el("table", { className: "t" }, el("tbody", {}, holdingRows(vested)))) : null,
      unvested.length ? el("div", { className: "card" }, el("h2", { textContent: "Unvested (not in totals)" }),
        el("table", { className: "t" }, el("tbody", {}, holdingRows(unvested)))) : null,
      d.flows.length ? el("div", { className: "card" }, el("h2", { textContent: `Contributions (${d.flow_count})` }),
        el("table", { className: "t" }, el("tbody", {}, d.flows.slice(0, 25).map(f => el("tr", {},
          el("td", {}, f.type, el("div", { className: "sub", textContent: day(f.date) + (f.notes ? " · " + f.notes : "") })),
          el("td", { className: "n", textContent: (/^(Transfer out|Withdrawal|Fee)/.test(f.type) ? "−" : "") + money(f.amount_cents) })))))) : null,
      el("div", { className: "card" }, el("h2", { textContent: `Uploads (${d.history.length})` }),
        el("table", { className: "t" }, el("tbody", {}, [...d.history].reverse().map(h => el("tr", {},
          el("td", {}, day(h.as_of), el("div", { className: "sub", textContent: plural(h.rows, "row") + (h.source === "sample" ? " · sample" : "") })),
          el("td", { className: "n", textContent: money(h.value_cents) }),
          canEdit ? el("td", { className: "n" }, el("button", { className: "link", type: "button", textContent: "Delete",
            onclick: async () => {
              if (!confirm(`Delete the ${day(h.as_of)} upload for ${a.label}? Its holdings for that date are removed.`)) return;
              try { await api("/api/snapshots/" + h.id, { method: "DELETE" }); showAccount(id); } catch (e) { alert("Couldn't delete (" + e.message + ")."); }
            } })) : null)))))].filter(Boolean));
  } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: "Couldn't load this account (" + e.message + ")." })); }
}

// ---------- holdings ----------
const CATEGORIES = ["US large cap", "US small/mid cap", "US total market", "International developed", "Emerging markets", "Global stocks",
  "Target-date / balanced", "Bonds", "Stable value", "Cash / money market", "Single stock", "Other"];
const usd0 = c => usd.format(Math.round(c / 100));
const hrow = (label, value, cls = "") => el("tr", { className: cls }, el("td", {}, label), el("td", { className: "n", textContent: value }));
async function showHoldings(scope) {
  scope = decodeURIComponent(scope || "goal:Retirement");
  const box = $("#holdingsBody");
  const chips = el("div", { className: "chips" }, [["goal:Retirement", "Retirement"], ["all", "All investments"]].map(([k, t]) =>
    el("button", { type: "button", className: k === scope ? "on" : "", textContent: t, onclick: () => { location.hash = "holdings/" + k; } })));
  box.replaceChildren(chips, el("p", { className: "muted", textContent: "Loading…" }));
  let d;
  try { d = await api("/api/holdings?scope=" + encodeURIComponent(scope)); } catch (e) { box.replaceChildren(chips, el("p", { className: "err", textContent: e.message })); return; }
  if (!d.total_cents) { box.replaceChildren(chips, el("p", { className: "muted", textContent: "Nothing uploaded here yet." })); return; }
  const scopeName = scope === "all" ? "all investments except the cash reserve" : "retirement accounts";
  const look = el("div", { className: "card" }, el("h2", { textContent: "What you own, by asset class" }),
    el("p", { className: "sub", textContent: `${usd0(d.total_cents)} across ${scopeName}. Blended funds (target-date, 529 portfolios) are split into what they hold.` }),
    el("div", { className: "bars" }, d.buckets.map(b => bar(b.label, b.pct, null, usd0(b.cents)))),
    d.employer_cents ? el("p", { className: "sub", textContent: `Includes ${usd0(d.employer_cents)} (${p0(d.employer_pct)}) in your employer's stock, counted in US large-cap.` }) : null,
    el("p", { className: "sub", textContent: "US large vs small/mid follows each fund's category; total-market and blended funds count as about 80% large-cap." }));
  const cards = [look];
  if (d.target) {
    const g = d.target.gap_cents;
    cards.push(el("div", { className: "card" }, el("h2", { textContent: "Stocks vs target" }),
      el("table", { className: "t" }, el("tbody", {},
        hrow("Stocks now", `${usd0(d.stocks_cents)} · ${p0(d.target.known_cents ? d.stocks_cents / d.target.known_cents * 100 : 0)}`),
        hrow("Target this year", `${usd0(d.target.stocks_cents)} · ${p0(d.target.stocks_pct)}`),
        hrow(g > 0 ? "Under target by" : "Over target by", usd0(Math.abs(g)), "strong"))),
      d.target.unknown_pct > 1 ? el("p", { className: "sub warn", textContent: `Measured on the ${p0(100 - d.target.unknown_pct)} that has a fund profile; ${p0(d.target.unknown_pct)} has none yet, so this will shift once those are added.` }) : null,
      d.bonds_cash_by_account.length ? el("h3", { textContent: "Where the bonds and cash are" }) : null,
      d.bonds_cash_by_account.length ? el("table", { className: "t" }, el("tbody", {}, d.bonds_cash_by_account.map(w =>
        hrow(`${w.label} · ${w.tax_treatment}`, usd0(w.cents))))) : null,
      el("p", { className: "sub", textContent: "Exchanging funds inside a 401(k), 403(b), TSP or IRA doesn't create a tax bill; selling in a taxable account can. Target-date funds rebalance themselves." })));
  }
  const bare = d.funds.filter(f => !f.profiled);
  if (bare.length) cards.unshift(el("div", { className: "card" }, el("h2", {}, `${bare.length} fund${bare.length === 1 ? " needs" : "s need"} a `, term("profile", "profile")),
    el("ul", { className: "todo" }, bare.map(f => el("li", {}, el("a", { href: "#profile/" + f.id }, el("span", { textContent: f.name }), el("span", { textContent: "›", ariaHidden: "true" })))))));
  cards.push(el("div", { className: "card" }, el("h2", { textContent: `Funds (${d.funds.length})` }),
    el("ul", { className: "list" }, d.funds.map(f => el("li", {}, el("a", { href: "#profile/" + f.id, className: "row-link" },
      el("div", { className: "row-main" },
        el("span", { textContent: f.name }, f.ticker ? el("span", { className: "tag", textContent: f.ticker }) : null),
        el("span", { className: "n", textContent: usd0(f.cents) })),
      el("div", { className: "small muted", textContent: [f.category || (f.profiled ? "Category not set" : "No profile yet"), p0(f.pct) + " of total",
        f.stocks_pct !== null ? f.stocks_pct + "% stocks" : null].filter(Boolean).join(" · ") }),
      el("div", { className: "small muted", textContent: f.accounts.map(a => a.label).join(", ") }))))),
    el("p", { className: "sub", textContent: "Tap a fund to see or edit its profile and category." })));
  box.replaceChildren(chips, ...cards);
}

// ---------- fund profile ----------
async function showProfile(id) {
  const box = $("#profileBody"), edit = me && me.canEdit;
  let s;
  try { s = (await api("/api/pricing")).securities.find(x => String(x.id) === String(id)); } catch {}
  if (!s) { box.replaceChildren(el("p", { className: "err", textContent: "Fund not found." })); return; }
  const f = (k, label) => { const i = el("input", { type: "text", inputMode: "decimal", value: s[k] ?? "", disabled: !edit, placeholder: "%" }); i.dataset.k = k; return el("label", {}, label, i); };
  const emp = el("input", { type: "checkbox", checked: !!s.employer_stock, disabled: !edit });
  const catSel = el("select", { disabled: !edit }, el("option", { value: "", textContent: "Not set" }),
    CATEGORIES.map(c => el("option", { value: c, textContent: c, selected: s.category === c })));
  const msg = el("p", { className: "msg", role: "status" });
  box.replaceChildren(el("div", { className: "card" }, el("h2", { textContent: s.name }),
    el("p", { className: "sub", textContent: (s.ticker ? s.ticker + " · " : "") + (s.profile_source ? `${s.profile_source}${s.profile_as_of ? " · " + day(s.profile_as_of) : ""}` : "No profile yet") }),
    el("p", { className: "sub", textContent: "From the fund's fact sheet: its split of stocks, bonds and cash (adding to 100), then where its stocks are (adding to 100)." }),
    el("div", { className: "stack" },
      el("div", { className: "grid2" }, f("stocks_pct", "Stocks %"), f("bonds_pct", "Bonds %"), f("cash_pct", "Cash %")),
      el("div", { className: "grid2" }, f("region_us", "US %"), f("region_europe", "Europe %"), f("region_dev_apac", "Developed Asia-Pacific %"),
        f("region_em_asia", "Emerging Asia %"), f("region_other", "Other %"), f("china_pct", "…of which China %")),
      el("label", {}, "Category", catSel),
      el("label", { style: "display:flex;gap:.5rem;align-items:center" }, emp, "This is my employer's stock"),
      edit ? el("button", { type: "button", textContent: "Save profile", onclick: async () => {
        const body = { employer_stock: emp.checked, category: catSel.value };
        box.querySelectorAll("input[data-k]").forEach(i => { body[i.dataset.k] = i.value.trim(); });
        try { await api(`/api/securities/${s.id}/profile`, { method: "PUT", body: JSON.stringify(body) }); msg.textContent = "Saved."; }
        catch (e) { msg.textContent = e.message; }
      } }) : null, msg)));
}

// ---------- contributions ----------
const dollars = c => (c / 100).toFixed(2);
async function showContributions() {
  const box = $("#contribBody"), edit = me && me.canEdit;
  let d;
  try { d = await api("/api/contributions"); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: "Couldn't load (" + e.message + ")." })); return; }
  const msg = el("p", { className: "msg", role: "status" });
  const act = async (fn, ok) => { try { await fn(); showContributions(); } catch (e) { msg.textContent = e.message; } };
  const opt = (v, t) => el("option", { value: v, textContent: t ?? v });
  const acctSel = () => el("select", {}, opt("", "Account…"), d.accounts.map(a => opt(a.id, a.label)));

  // To confirm
  const pending = el("div", { className: "card" }, el("h2", { textContent: d.pending.length ? `To confirm (${d.pending.length})` : "To confirm" }),
    d.pending.length ? el("p", { className: "sub", textContent: "Estimated from your payday schedules. Confirm, fix the amount, or dismiss if it didn't happen." })
      : el("p", { className: "muted small", textContent: "Nothing to confirm." }),
    edit && d.pending.length > 1 ? el("button", { type: "button", className: "ghost", textContent: `Confirm all ${d.pending.length} as shown`,
      onclick: () => confirm(`Confirm all ${d.pending.length} estimates at the amounts shown?`) && act(async () => {
        for (const row of box.querySelectorAll(".pend")) await api("/api/contributions/" + row.dataset.id, { method: "PUT", body: JSON.stringify({ amount: row.querySelector("input").value }) });
      }) }) : null,
    d.pending.map(f => {
      const amt = el("input", { type: "text", inputMode: "decimal", value: dollars(f.amount_cents), ariaLabel: "Amount", disabled: !edit });
      const rowEl = el("div", { className: "pend" },
        el("div", { className: "main" }, el("div", { className: "name", textContent: f.label }), el("div", { className: "sub", textContent: `${day(f.date)} · ${f.type}` })),
        amt, edit ? el("button", { type: "button", textContent: "Confirm", onclick: () => act(() => api("/api/contributions/" + f.id, { method: "PUT", body: JSON.stringify({ amount: amt.value }) })) }) : null,
        edit ? el("button", { type: "button", className: "link", textContent: "Dismiss", onclick: () => confirm("Dismiss this estimate? It won't come back.") && act(() => api("/api/contributions/" + f.id, { method: "DELETE" })) }) : null);
      rowEl.dataset.id = f.id;
      return rowEl;
    }), msg);

  // Add one-time
  let add = null;
  if (edit) {
    const a = acctSel(), dt = el("input", { type: "date", value: d.today, max: d.today }), ty = el("select", {}, d.flowTypes.map(t => opt(t))),
      am = el("input", { type: "text", inputMode: "decimal", placeholder: "0.00" }), no = el("input", { type: "text", placeholder: "optional", maxLength: 200 });
    ty.value = "One-time deposit";
    add = el("div", { className: "card" }, el("h2", { textContent: "Add a contribution" }),
      el("div", { className: "stack" }, el("label", {}, "Account", a), el("label", {}, "Date", dt), el("label", {}, "Type", ty), el("label", {}, "Amount ($)", am), el("label", {}, "Notes", no),
        el("button", { type: "button", textContent: "Add", onclick: () => act(() => api("/api/contributions", { method: "POST",
          body: JSON.stringify({ account_id: a.value, date: dt.value, type: ty.value, amount: am.value, notes: no.value }) })) })));
  }

  // Payday schedules
  const sched = el("div", { className: "card" }, el("h2", { textContent: "Payday schedules" }),
    el("p", { className: "sub", textContent: "Each payday after an account's latest upload becomes an estimate to confirm here." }),
    d.schedules.length ? el("table", { className: "t" }, el("tbody", {}, d.schedules.map(s => el("tr", {},
      el("td", {}, s.label, el("div", { className: "sub", textContent: `${s.frequency} from ${day(s.first_date)} · ${s.flow_type === "Recurring deposit" ? "deposit" : "you"} ${money(s.employee_cents)}` +
        (s.employer_cents ? ` + employer ${money(s.employer_cents)}` : "") + (s.notes ? ` · ${s.notes}` : "") })),
      edit ? el("td", { className: "n" }, el("button", { className: "link", type: "button", textContent: "Remove",
        onclick: () => confirm(`Remove the schedule for ${s.label}? Estimates already listed stay until you confirm or dismiss them.`) && act(() => api("/api/schedules/" + s.id, { method: "DELETE" })) })) : null))))
      : el("p", { className: "muted small", textContent: "No schedules yet." }));
  if (edit) {
    const a = acctSel(), fq = el("select", {}, d.frequencies.map(f => opt(f))), fd = el("input", { type: "date", max: d.today }),
      ty = el("select", {}, opt("Employee payroll", "Paycheck contribution"), opt("Recurring deposit", "Recurring deposit (e.g. monthly 529)")),
      ee = el("input", { type: "text", inputMode: "decimal", placeholder: "0.00" }), er = el("input", { type: "text", inputMode: "decimal", placeholder: "0.00" }),
      no = el("input", { type: "text", placeholder: "optional", maxLength: 200 });
    sched.append(el("details", {}, el("summary", { className: "small", textContent: "Add a schedule" }),
      el("div", { className: "stack" }, el("label", {}, "Account", a), el("label", {}, "Type", ty), el("label", {}, "How often", fq),
        el("label", {}, "A recent payday (or the first one)", fd), el("label", {}, "Your amount each time ($)", ee),
        el("label", {}, "Employer amount each time ($)", er), el("label", {}, "Notes", no),
        el("button", { type: "button", textContent: "Save schedule", onclick: () => act(() => api("/api/schedules", { method: "POST",
          body: JSON.stringify({ account_id: a.value, frequency: fq.value, first_date: fd.value, flow_type: ty.value, employee: ee.value || 0, employer: er.value || 0, notes: no.value }) })) }))));
  }

  // Recent confirmed
  const recent = el("div", { className: "card" }, el("h2", { textContent: "Recently confirmed" }),
    d.recent.length ? el("table", { className: "t" }, el("tbody", {}, d.recent.map(f => el("tr", {},
      el("td", {}, f.label, el("div", { className: "sub", textContent: `${day(f.date)} · ${f.type}` + (f.notes ? " · " + f.notes : "") })),
      el("td", { className: "n", textContent: (/^(Transfer out|Withdrawal|Fee)/.test(f.type) ? "−" : "") + money(f.amount_cents) }),
      edit ? el("td", { className: "n" }, el("button", { className: "link", type: "button", textContent: "Delete",
        onclick: () => confirm("Delete this contribution?") && act(() => api("/api/contributions/" + f.id, { method: "DELETE" })) })) : null))))
      : el("p", { className: "muted small", textContent: "None yet." }));
  box.replaceChildren(...[pending, add, sched, recent].filter(Boolean));
}

// ---------- upload ----------
function showUpload() {
  if (!(me && me.canEdit)) { $("#uploadMsg").textContent = "Your role can view but not upload."; $("#fileInput").disabled = true; return; }
  $("#fileInput").disabled = false;
}

function issueList(title, items, cls) {
  if (!items || !items.length) return null;
  return el("div", { className: "card" }, el("h2", { className: cls || "", textContent: title }),
    el("ul", { className: "plain" }, items.map(i => el("li", { textContent: (i.row ? `${i.sheet} row ${i.row}: ` : i.sheet !== "File" ? `${i.sheet}: ` : "") + i.msg }))));
}

async function onFile() {
  const file = $("#fileInput").files[0], msg = $("#uploadMsg"), out = $("#uploadPreview");
  out.replaceChildren(); pendingImport = null;
  if (!file) return;
  msg.textContent = "Reading " + file.name + "…";
  let payload;
  try { payload = await readFile(file); } catch (e) { msg.textContent = ""; out.replaceChildren(issueList("Couldn't read the file", [{ sheet: "File", msg: e.message }], "err")); return; }
  msg.textContent = "Checking…";
  const profiles = payload.profiles || []; delete payload.profiles;
  if (profiles.length) {
    out.append(await profileCard(profiles));
    if (!payload.accounts.length && !payload.holdings.length && !payload.contributions.length) {
      msg.textContent = "";
      if (payload.skipped && payload.skipped.length) out.append(issueList(`Skipped ${plural(payload.skipped.length, "row")} with nothing to save`, payload.skipped));
      return;
    }
  }
  const { status, data } = await api("/api/import?dry=1", { method: "POST", body: JSON.stringify(payload), raw: true });
  msg.textContent = "";
  const skippedNote = payload.skipped && payload.skipped.length ? issueList(`Skipped ${plural(payload.skipped.length, "row")} with nothing to save`, payload.skipped) : null;
  const keep = [...out.children];
  if (status === 422) { out.replaceChildren(...keep, ...[issueList("Fix these and upload again", data.errors, "err"), issueList("Also noticed", data.warnings), skippedNote].filter(Boolean)); return; }
  if (status !== 200) { out.replaceChildren(...keep, issueList("Upload failed", [{ sheet: "File", msg: data.message || data.error || "HTTP " + status }], "err")); return; }
  pendingImport = payload;
  const s = data.summary;
  const check = moneyCheckCard(s.money_check || []);
  const replaced = s.snapshots.filter(x => x.replaces).length;
  out.replaceChildren(...keep, ...[
    el("div", { className: "card" }, el("h2", { textContent: "Ready to save" }),
      el("ul", { className: "plain" },
        el("li", { textContent: `${s.accounts.new.length} new account(s)` + (s.accounts.updated ? `, ${s.accounts.updated} updated` : "") }),
        el("li", { textContent: `${s.snapshots.length - s.unchangedSnapshots} new or changed account snapshot(s)` +
          (s.unchangedSnapshots ? `, ${s.unchangedSnapshots} unchanged (skipped)` : "") +
          (replaced - s.unchangedSnapshots > 0 ? ` — ${replaced - s.unchangedSnapshots} replace earlier uploads for the same date` : "") }),
        el("li", { textContent: `${s.contributions.new} new contribution row(s), ${money(s.contributions.total_cents)}` + (s.contributions.alreadyStored ? ` (${s.contributions.alreadyStored} already saved, skipped)` : "") })),
      el("div", { className: "row" },
        el("button", { type: "button", textContent: "Save", onclick: saveImport }),
        el("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: () => { $("#fileInput").value = ""; out.replaceChildren(); pendingImport = null; } }))),
    check,
    s.snapshots.length ? el("div", { className: "card" }, el("h2", { textContent: "Snapshots" }),
      el("table", { className: "t" }, el("tbody", {}, s.snapshots.slice(0, 60).map(x => el("tr", {},
        el("td", {}, x.account, el("div", { className: "sub", textContent: day(x.as_of) + " · " + plural(x.rows, "row") + (x.unchanged ? " · unchanged" : x.replaces ? " · replaces" : "") +
          (x.unvested_cents ? ` · ${money(x.unvested_cents)} unvested` : "") })),
        el("td", { className: "n", textContent: money(x.value_cents) }))))),
      s.snapshots.length > 60 ? el("p", { className: "sub", textContent: `…and ${s.snapshots.length - 60} more` }) : null) : null,
    issueList("Check these", data.warnings), skippedNote].filter(Boolean));
}

// Money that moved since the last upload but isn't recorded: ask, so deposits aren't shown as market gains.
let moneyAnswers = [];
function moneyCheckCard(list) {
  moneyAnswers = [];
  if (!list.length) return null;
  const IN = [["Employee payroll", "Paycheck contributions"], ["One-time deposit", "A deposit"], ["Rollover in (from outside)", "A rollover from outside"],
    ["Transfer in (from another account here)", "A transfer from another account here"], ["", "Reinvested dividends or interest"]];
  const OUT = [["Withdrawal", "A withdrawal"], ["Transfer out (to another account here)", "A transfer to another account here"], ["Fee", "A fee"], ["", "Something else (not a withdrawal)"]];
  return el("div", { className: "card" }, el("h2", { textContent: "Did you move money?" }),
    el("p", { className: "sub", textContent: "Share counts changed by more than your recorded contributions explain. Your answers are saved with the upload, so deposits aren't counted as market gains." }),
    list.map(c => {
      const sel = el("select", { ariaLabel: "What was this?" }, el("option", { value: "?", textContent: "Choose what this was…" }),
        (c.amount_cents > 0 ? IN : OUT).map(([v, t]) => el("option", { value: v, textContent: t })));
      const amt = el("input", { type: "text", inputMode: "decimal", value: (Math.abs(c.amount_cents) / 100).toFixed(2), ariaLabel: "Amount" });
      moneyAnswers.push({ c, sel, amt });
      return el("div", { className: "stack", style: "padding:.6rem 0;border-top:1px solid var(--line)" },
        el("div", {}, el("b", { textContent: c.account }), el("div", { className: "small muted", textContent:
          `About ${money(Math.abs(c.amount_cents))} ${c.amount_cents > 0 ? "more" : "less"} in shares between ${day(c.from)} and ${day(c.to)}` })),
        sel, amt);
    }));
}

// The Profiles sheet is checked and saved on its own, with its own button.
async function profileCard(profiles) {
  const box = el("div", { className: "card" });
  const { status, data } = await api("/api/profiles?dry=1", { method: "POST", body: JSON.stringify({ profiles }), raw: true });
  const head = el("h2", { textContent: "Fund profiles" });
  if (status !== 200 && status !== 422) { box.append(head, el("p", { className: "err", textContent: data.message || data.error || "HTTP " + status })); return box; }
  const list = el("ul", { className: "plain" }, data.matched.map(m => el("li", { textContent: `${m.name} → ${m.holdings.join(", ")}` })));
  box.append(head, el("p", { className: "sub", textContent: `${plural(data.matched.length, "profile")} match your holdings.` }), list);
  if (data.errors.length) { box.append(issueList("Fix these and upload again", data.errors, "err")); }
  else if (data.matched.length) {
    const m = el("p", { className: "msg", role: "status" });
    box.append(el("button", { type: "button", textContent: "Save profiles", onclick: async e => {
      e.target.disabled = true;
      const r = await api("/api/profiles", { method: "POST", body: JSON.stringify({ profiles }), raw: true });
      m.textContent = r.status === 200 ? `Saved ${plural(r.data.saved, "fund")}. The mix cards use them right away.` : (r.data.message || "Not saved.");
    } }), m);
  }
  if (data.unmatched.length) box.append(issueList("Not matched", data.unmatched));
  return box;
}

async function saveImport() {
  if (!pendingImport) return;
  const out = $("#uploadPreview");
  const open = moneyAnswers.filter(a => a.sel.value === "?").length;
  if (open && !confirm(`${open === 1 ? "One question" : open + " questions"} about moved money ${open === 1 ? "is" : "are"} unanswered. Save anyway? Those amounts will count as market gains or losses.`)) return;
  const extra = [];
  for (const { c, sel, amt } of moneyAnswers) {
    if (!sel.value || sel.value === "?") continue;
    const v = parseFloat(amt.value.replace(/[$,\s]/g, ""));
    if (!(v > 0)) { alert(`Enter an amount for ${c.account}.`); return; }
    extra.push({ _row: 0, account: c.account, date: c.to, type: sel.value, amount: v, notes: "Confirmed at upload" });
  }
  pendingImport = { ...pendingImport, contributions: [...pendingImport.contributions, ...extra] };
  out.querySelectorAll("button").forEach(b => { b.disabled = true; });
  const { status, data } = await api("/api/import", { method: "POST", body: JSON.stringify(pendingImport), raw: true });
  pendingImport = null; $("#fileInput").value = "";
  if (status !== 200) { out.replaceChildren(issueList("Not saved", data.errors || [{ sheet: "File", msg: data.message || data.error }], "err")); return; }
  out.replaceChildren(el("div", { className: "card" }, el("h2", { textContent: "Saved" }),
    el("p", { textContent: `${data.summary.snapshots.length} snapshot(s) and ${data.summary.contributions.new} contribution row(s) saved.` }),
    el("a", { className: "btn", href: "#accounts", textContent: "See accounts" })));
}

// ---------- more ----------
function showMore() {
  if (me && me.role === "admin") { loadUsers(); loadBackup(); }
  loadPricing();
}

async function loadBackup() {
  const card = $("#backupCard"), box = $("#backupBody");
  card.hidden = false;
  let b; try { b = await api("/api/backup"); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
  const lines = [];
  if (!b.configured) lines.push(el("p", { className: "sub", textContent: "Quarterly backup to your Dropbox isn't set up yet: the Dropbox app key and secret need to be added first." }));
  else if (!b.connected) lines.push(el("p", { className: "sub", textContent: "Ready to connect. You'll approve access to one Dropbox folder (Apps → Family Financial Plan); the app can only add files there." }),
    el("a", { className: "more", href: "/api/backup/dropbox/start", textContent: "Connect Dropbox ›" }));
  else lines.push(el("p", { className: "small" }, el("b", { textContent: "Dropbox connected" }),
      b.last_run ? ` · last backup ${when(b.last_run)}: ${b.last_status === "ok" ? b.last_file : b.last_status}` : " · first backup on the 1st of next quarter"),
    el("p", { className: "sub", textContent: "Runs Jan 1, Apr 1, Jul 1 and Oct 1. Files go to Dropbox → Apps → Family Financial Plan." }),
    el("button", { type: "button", className: "ghost small", textContent: "Disconnect", onclick: async () => {
      if (!confirm("Stop backing up to Dropbox? Files already in Dropbox stay there.")) return; await api("/api/backup/dropbox", { method: "DELETE" }); loadBackup(); } }));
  if (b.error) lines.push(el("p", { className: "sub warn", textContent: b.error }));
  box.replaceChildren(...lines);
}

const when = iso => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
async function loadPricing() {
  const box = $("#pricingBody");
  try {
    const d = await api("/api/pricing"), r = d.runs[0];
    const status = !r ? el("p", { className: "muted small", textContent: "The price job hasn't run yet. It runs nightly after mutual fund prices are published (about 1:30 AM ET)." })
      : el("p", { className: "small" }, el("b", { textContent: { ok: "Last run OK", partial: "Last run finished with problems", failed: "Last run failed", running: "Running now" }[r.status] }),
          ` · ${when(r.finished_at || r.started_at)} · ${r.summary.symbols ?? 0} price sources, ${r.summary.values ?? 0} daily values`);
    const problems = r && r.summary.problems && r.summary.problems.length
      ? el("ul", { className: "plain small" }, r.summary.problems.slice(0, 8).map(p => el("li", { className: "err", textContent: p }))) : null;
    const rows = d.securities.map(s => el("tr", {},
      el("td", {}, s.name, el("div", { className: "sub", textContent: s.feed_symbol
          ? `${s.feed_symbol}${s.feed_note ? " · " + s.feed_note : ""}${s.last_date ? ` · ${usd2.format(s.last_price)} on ${day(s.last_date)}` : " · no price yet"}`
          : s.price_source === "cash" ? (s.interest_rate ? `Cash · grows at ${(s.interest_rate * 100).toFixed(2)}% interest`
            : "Cash · stays at uploaded balance (add an interest rate on the Holdings sheet to grow it)")
          : s.proxy_ticker ? `No own price · follows ${s.proxy_ticker} (est.)`
          : s.interest_rate ? `No market price · grows at ${(s.interest_rate * 100).toFixed(2)}% (est.)` : "No price source · stays at uploaded value" })),
      el("td", { className: "n" }, el("a", { className: "back", href: "#profile/" + s.id, textContent: s.stocks_pct === null ? "Profile" : "Profile ✓" }),
        me && me.canEdit ? el("button", { className: "link edit", type: "button", textContent: "Source", onclick: () => editFeed(s) }) : null)));
    box.replaceChildren(...[status, problems, el("table", { className: "t" }, el("tbody", {}, rows))].filter(Boolean));
  } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: "Couldn't load prices (" + e.message + ")." })); }
}
async function editFeed(s) {
  const feed = prompt(`Price source for "${s.name}".\nExamples: FXAIX · TSP:C Fund · NY529:1003045 · VA529:2036\nLeave empty for none.`, s.feed_symbol || "");
  if (feed === null) return;
  const proxy = prompt("Proxy ticker to follow when there's no price source (e.g. TRRMX). Leave empty for none.", s.proxy_ticker || "");
  if (proxy === null) return;
  try { await api("/api/securities/" + s.id, { method: "PUT", body: JSON.stringify({ feed_symbol: feed.trim(), proxy_ticker: proxy.trim() }) });
    loadPricing(); alert("Saved. Values update after the next nightly price run."); }
  catch (e) { alert("Couldn't save (" + e.message + ")."); }
}

async function loadUsers() {
  const list = $("#userList"), msg = $("#usersMsg");
  try {
    const { users } = await api("/api/users");
    list.replaceChildren(...users.map(u => {
      const li = el("li", {}, el("span", { className: "who", textContent: u.email }));
      if (u.fixed) { li.append(el("span", { className: "muted", textContent: "Admin" })); return li; }
      const sel = el("select", { ariaLabel: "Role for " + u.email },
        el("option", { value: "viewer", textContent: "Viewer" }), el("option", { value: "editor", textContent: "Editor" }));
      sel.value = u.role;
      sel.onchange = async () => {
        try { await api("/api/users/" + encodeURIComponent(u.email), { method: "PUT", body: JSON.stringify({ role: sel.value }) });
          msg.textContent = u.email + " is now " + sel.value + "."; }
        catch (e) { msg.textContent = "Couldn't change role (" + e.message + ")."; loadUsers(); }
      };
      const rm = el("button", { className: "link", type: "button", textContent: "Remove" });
      rm.onclick = async () => {
        if (!confirm("Remove " + u.email + "? They lose access to the app.")) return;
        try { await api("/api/users/" + encodeURIComponent(u.email), { method: "DELETE" }); msg.textContent = "Removed."; loadUsers(); }
        catch (e) { msg.textContent = "Couldn't remove (" + e.message + ")."; }
      };
      li.append(sel, rm);
      return li;
    }));
  } catch (e) { msg.textContent = "Couldn't load people (" + e.message + ")."; }
}

async function init() {
  document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => { location.hash = b.dataset.view; }));
  window.addEventListener("hashchange", route);
  $("#fileInput").addEventListener("change", onFile);
  $("#addUser").addEventListener("submit", async ev => {
    ev.preventDefault();
    const email = $("#newEmail").value.trim(), role = $("#newRole").value;
    try { await api("/api/users", { method: "POST", body: JSON.stringify({ email, role }) });
      $("#newEmail").value = ""; $("#usersMsg").textContent = "Added " + email + " as " + role + "."; loadUsers(); }
    catch (e) { $("#usersMsg").textContent = "Couldn't add (" + e.message + ")."; }
  });
  $("#sampleBtn").addEventListener("click", async () => {
    if (!confirm("Replace ALL data on this preview site with made-up sample data?")) return;
    $("#sampleMsg").textContent = "Loading…";
    try { const r = await api("/api/sample", { method: "POST" });
      $("#sampleMsg").textContent = `Loaded ${r.accounts} accounts, ${r.snapshots} snapshots, ${r.contributions} contributions.`; }
    catch (e) { $("#sampleMsg").textContent = "Couldn't load (" + e.message + ")."; }
  });
  try {
    me = await api("/api/me");
    $("#meEmail").textContent = me.email;
    $("#meRole").textContent = me.role[0].toUpperCase() + me.role.slice(1);
    $("#usersCard").hidden = me.role !== "admin";
    $("#sampleCard").hidden = !(me.role === "admin" && me.env !== "production");
    if (me.env !== "production") { $("#envBadge").textContent = me.env; $("#envBadge").hidden = false; }
  } catch (e) { $("#meEmail").textContent = "Couldn't confirm sign-in. Reload the page."; }
  route();
}
init();


// ---------- goals (Phase 6) ----------
const dollars0 = v => usd.format(Math.round(v || 0));
const pct0 = f => Math.round((f || 0) * 100) + "%";
let goalsState = null;

function slider(label, value, { min, max, step, fmt }, onInput) {
  const out = el("span", { textContent: fmt(value) });
  const i = el("input", { type: "range", min, max, step, value });
  i.addEventListener("input", () => { out.textContent = fmt(+i.value); onInput(+i.value); });
  return el("label", { className: "slider" }, el("span", { className: "lbl" }, label, out), i);
}
// Orange always means "off plan". College coverage is a choice, so it never turns orange.
function fundedBar(f, offPlan = false) {
  const w = Math.max(0, Math.min(100, f * 100));
  return el("div", { className: "bar" }, el("div", { className: "track" }, el("div", { className: "fill" + (f >= 1 ? " ok" : offPlan ? " warn" : ""), style: `width:${w}%` })));
}
// "Show how": the workings, folded away; stays open while sliders redraw the card.
function showHow(state, key, ...kids) {
  const d = el("details", { className: "how", open: !!state[key] }, el("summary", { textContent: "Show how" }), ...kids);
  d.addEventListener("toggle", () => { state[key] = d.open; });
  return d;
}
const line = (label, value, cls = "") => el("tr", { className: cls }, el("td", {}, label), el("td", { className: "n", textContent: value }));

async function showGoals() {
  const box = $("#goalsBody");
  try { goalsState = await api("/api/goals"); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
  goalsState.work = JSON.parse(JSON.stringify(goalsState.settings.retirement));   // slider copy, not saved
  goalsState.cover = {}; goalsState.open = {};
  renderGoals();
}

function renderGoals() {
  const G = goalsState, box = $("#goalsBody");
  box.replaceChildren(retirementCard(G), ...G.college.map(c => collegeCard(G, c)), settingsCard(G));
}

function retirementCard(G) {
  const card = el("div", { className: "card" });
  const draw = () => {
    const s = { ...G.settings, retirement: G.work };
    const r = Plan.retirement({ ...G.retirement, now: G.now, target: G.target }, s), b = r.cases.base;
    const rent = r.rent, say = Say.retirementHeadline(r, JSON.stringify(G.work) !== JSON.stringify(G.settings.retirement));
    body.replaceChildren(
      el("p", { className: "lead", textContent: say.lead }), el("p", { className: "leadmore", textContent: say.more }), fundedBar(b.funded, !say.ok),
      el("p", { className: "sub" }, `${dollars0(b.projected)} expected, ${dollars0(r.need)} needed (${pct0(b.funded)} `, term("funded", "funded"), "). ",
        term("Weaker returns", "weaker_returns"), ` ${pct0(r.cases.low.funded)}, stronger ${pct0(r.cases.high.funded)}. In `, term("today's dollars", "todays_dollars"), "."),
      showHow(G.open, "retirement",
      el("h3", { textContent: "What you'll need in January " + r.retire }),
      el("table", { className: "t" }, el("tbody", {},
        line("Spending a year (after tax, today's $)", dollars0(r.spend)),
        line("Healthcare a year on Medicare, both of you", "+" + dollars0(r.health_year)),
        line("Social Security, after tax", "−" + dollars0(r.ss_after_tax)),
        line(`Rental income once the mortgage is paid, after tax${rent.known ? "" : " (not entered)"}`, "−" + dollars0(r.rent_after_tax)),
        line("Needed from savings, each year", dollars0(r.gap_after_tax), "strong"),
        line(`Before tax (${Math.round(r.eff_tax * 100)}% average tax)`, dollars0(r.draw)),
        line(`Savings to cover that for ${Plan.HORIZON} years (${(r.withdrawal_rate * 100).toFixed(2).replace(/\.?0+$/, "")}% a year)`, dollars0(r.level_need)),
        r.health_growth_adds > 500 ? line(`Plus healthcare rising to ${dollars0(r.health_end)} a year by ${r.retire + Plan.HORIZON - 1}`, dollars0(r.health_growth_adds)) : null,
        r.ss_bridge > 500 ? line("Plus years before Social Security starts", dollars0(r.ss_bridge)) : null,
        r.health_bridge > 500 ? line("Plus health cover before Medicare", dollars0(r.health_bridge)) : null,
        r.mortgage_adds > 500 ? line(`Plus rental mortgage payments until ${rent.payoff}`, dollars0(r.mortgage_adds)) : null,
        line("Total needed", dollars0(r.need), "strong"))),
      el("h3", { textContent: "What you'll have in January " + r.retire + " (base case)" }),
      el("table", { className: "t" }, el("tbody", {},
        line(`Today's ${dollars0(G.retirement.balance)} (${G.retirement.goals.join(" + ")}), grown`, dollars0(b.from_balance)),
        line(`${dollars0(r.contrib)} a year (${G.work.contrib !== null && G.work.contrib !== undefined && G.work.contrib !== "" ? (G.work.contrib === G.settings.retirement.contrib ? "from your settings" : "slider") : "from payday schedules and recent deposits"}) × ${r.years.toFixed(1).replace(/\.0$/, "")} years = ${dollars0(r.contrib * r.years)} added, grown`, dollars0(b.from_contrib)),
        line("Projected total", dollars0(b.projected), "strong"),
        line(b.projected >= r.need ? "Cushion over what's needed" : "Shortfall", signedDollars(b.projected - r.need), "strong"),
        r.stocks_now !== null && r.stocks_target - r.stocks_now > 0.02 ? line(`Projected total if you moved to your ${pct0(r.stocks_target)} stock target`, dollars0(r.projected_at_target)) : null,
        line("Yearly saving that would just reach the need", b.contrib_needed > 0 ? dollars0(b.contrib_needed) : "$0 — already there"))),
      rent.known ? el("p", { className: "sub", textContent: `Rental now: ${signedDollars(rent.now_year / 12)} a month after the mortgage; ` +
        `${dollars0(rent.free_year / 12)} a month once it's paid off${rent.payoff ? " (" + rent.payoff + ")" : ""}.` +
        (rent.equity !== null ? ` Equity ${dollars0(rent.equity)} is a reserve, not counted.` : "") }) : null,
      el("p", { className: "sub", textContent: "Today's dollars; returns after inflation. " +
        (r.stocks_now === null ? "Growth follows your target mix, because over half your money has no fund profile yet. " : `Growth uses the ${pct0(r.stocks_now)} stocks you hold now, easing down with your target path. `) +
        "Your home isn't counted, nor is what changes if one of you dies early (the smaller Social Security benefit would stop). Working through " + r.retire + "? Set the year to " + (r.retire + 1) + "."  })));
  };
  const body = el("div");
  const W = G.work, set = k => v => { W[k] = v; draw(); };
  const contribNow = W.contrib ?? G.retirement.contrib;
  const sliders = el("div", { className: "stack" },
    slider("Spending a year", W.spend, { min: 40000, max: 250000, step: 5000, fmt: dollars0 }, set("spend")),
    slider("Retire in January of", W.retire_year, { min: G.year + 1, max: G.year + 35, step: 1, fmt: v => String(v) }, set("retire_year")),
    slider("Saving a year", contribNow, { min: 0, max: 150000, step: 1000, fmt: dollars0 }, set("contrib")),
    slider(term("Withdrawal rate", "withdrawal_rate"), W.withdrawal_rate, { min: 3, max: 5.5, step: 0.25, fmt: v => v + "%" }, set("withdrawal_rate")),
    slider(term("Stock return after inflation", "real_return"), W.stock_real, { min: 2, max: 8, step: 0.5, fmt: v => v + "%" }, set("stock_real")));
  const edit = me && me.canEdit, msg = el("p", { className: "msg", role: "status" });
  const saved = G.scenarios.length ? el("div", { className: "chips" }, G.scenarios.map(sc => el("button", { type: "button", textContent: sc.name, title: "Load",
    onclick: () => { Object.assign(G.work, sc.data); renderGoals(); } }))) : null;
  card.append(el("h2", { textContent: "Retirement" }), body, el("h3", { textContent: "Try a scenario" }), sliders,
    el("div", { className: "row" },
      el("button", { type: "button", className: "ghost", textContent: "Reset", onclick: () => { G.work = JSON.parse(JSON.stringify(G.settings.retirement)); renderGoals(); } }),
      edit ? el("button", { type: "button", textContent: "Save scenario", onclick: async () => {
        const name = prompt("Name this scenario"); if (!name) return;
        try { await api("/api/scenarios", { method: "POST", body: JSON.stringify({ name, data: G.work }) }); await showGoals(); } catch (e) { msg.textContent = e.message; }
      } }) : null,
      edit && G.scenarios.length ? el("button", { type: "button", className: "ghost", textContent: "Delete a scenario…", onclick: async () => {
        const name = prompt("Delete which scenario? Type its name:\n" + G.scenarios.map(s => s.name).join("\n")); const sc = G.scenarios.find(s => s.name === name);
        if (sc) { await api("/api/scenarios/" + sc.id, { method: "DELETE" }); await showGoals(); }
      } }) : null),
    ...[saved ? el("p", { className: "sub", textContent: "Saved scenarios (tap to load):" }) : null, saved, msg].filter(Boolean));
  draw();
  return card;
}
const signedDollars = v => (v < 0 ? "−" : "") + dollars0(Math.abs(v));

function collegeCard(G, c) {
  const child = G.settings.college.children.find(x => x.code === c.code);
  const card = el("div", { className: "card" }), body = el("div");
  // The slider stays put in the page while its numbers redraw, so dragging isn't interrupted.
  const work = el("div");
  const share = slider("Share you cover", G.cover[c.code] ?? 50, { min: 0, max: 100, step: 5, fmt: v => v + "%" }, v => { G.cover[c.code] = v; draw(); });
  const draw = () => {
    const p = Plan.college({ balance: c.balance, contrib: c.contrib, now: G.now }, G.settings.college, child, G.cover[c.code] ?? 50), say = Say.collegeHeadline(p);
    body.replaceChildren(
      el("p", { className: "lead", textContent: say.lead }), say.more ? el("p", { className: "leadmore", textContent: say.more }) : "", fundedBar(p.pace.funded),
      el("p", { className: "sub", textContent: `Starts ${p.start} · ${dollars0(c.balance)} today` + (c.stocks_pct !== null ? ` · ${Math.round(c.stocks_pct)}% stocks` : "") +
        ` · ${p.years} years of in-state tuition and fees: ${dollars0(p.need)} (today's $)` }));
    work.replaceChildren(
      el("table", { className: "t" }, el("tbody", {},
        line(`Current pace (${dollars0(p.pace.contrib)} a year${c.contrib ? "" : "; none recorded"})`, `${dollars0(p.pace.projected)} · ${pct0(p.pace.funded)}`),
        line("Stop contributing now", `${pct0(p.stop.funded)} · kids cover ${dollars0(p.stop.kids_pay)}`),
        line("Fully fund in-state", `${dollars0(p.full.contrib)} a year`),
        line(`Cover ${p.partial.pct}%`, `${dollars0(p.partial.contrib)} a year · kids cover ${dollars0(p.partial.kids_pay)}`),
        line("ROTC or service academy", `${dollars0(p.rotc.leftover)} left in the 529`))),
      el("p", { className: "sub", textContent: "If tuition is covered by an academy or a scholarship, the 10% penalty is waived on withdrawals up to that value, but the growth part is still taxed as income. " +
        "Or, tax-free: move the 529 to a sibling, or roll up to $35,000 over a lifetime into the child's Roth IRA (yearly limits and a 15-year account age apply)." }));
  };
  card.append(el("h2", { textContent: "College — " + c.code }), body, showHow(G.open, c.code, work, share));
  if (!c.accounts) card.append(el("p", { className: "sub", textContent: `No accounts have the goal "${c.goal}" yet.` }));
  draw();
  return card;
}

function settingsCard(G) {
  const edit = me && me.canEdit;
  const section = (key, title, fields, note) => {
    const data = G.settings[key], msg = el("p", { className: "msg", role: "status" });
    const inputs = fields.map(([k, label, kind]) => {
      const i = kind === "bool" ? el("input", { type: "checkbox", checked: data[k] !== false, disabled: !edit })
        : el("input", { type: "text", inputMode: kind === "month" ? "text" : "decimal", value: data[k] ?? "", disabled: !edit, placeholder: kind === "month" ? "YYYY-MM" : "" });
      i.dataset.k = k; i.dataset.kind = kind || "num";
      return kind === "bool" ? el("label", { style: "display:flex;gap:.5rem;align-items:center" }, i, label) : el("label", {}, label, i);
    });
    return el("details", { className: "card" }, el("summary", { textContent: title }),
      note ? el("p", { className: "sub", textContent: note }) : null,
      el("div", { className: "stack" }, el("div", { className: "grid2" }, inputs),
        edit ? el("button", { type: "button", textContent: "Save", onclick: async () => {
          const body = {};
          for (const i of inputs.map(x => x.querySelector("input") || x)) {
            body[i.dataset.k] = i.dataset.kind === "bool" ? i.checked : i.dataset.kind === "month" ? i.value.trim() : i.value.trim().replace(/[$,%\s]/g, "");
          }
          try { await api("/api/goals/" + key, { method: "PUT", body: JSON.stringify(body) }); msg.textContent = "Saved."; await showGoals(); }
          catch (e) { msg.textContent = e.message; }
        } }) : null, msg));
  };
  return el("div", {},
    el("h3", { className: "section", textContent: "Plan settings" }),
    section("rental", "Rental property", [["rent_monthly", "Rent a month ($)"], ["mgmt_pct", "Management fee (% of rent)"], ["upkeep_pct", "Repairs and vacancy (% of rent)"],
      ["pi_monthly", "Mortgage principal + interest a month ($)"], ["escrow_monthly", "Property tax + insurance a month ($)"], ["payoff", "Mortgage payoff (YYYY-MM)", "month"],
      ["balance", "Mortgage balance ($)"], ["value", "Property value ($)"], ["count_pct", "Share of net rent counted (%)"]],
      "If your mortgage payment includes taxes and insurance (escrow), split it: principal + interest in one box, taxes + insurance in the other. Those continue after payoff. For repairs and vacancy, 10% of rent is a common planning figure."),
    section("social_security", "Social Security", [["you", "Your yearly benefit ($, today's)"], ["you_start", "Your start year"],
      ["spouse", "Spouse's yearly benefit ($, today's)"], ["spouse_start", "Spouse's start year"], ["include", "Count Social Security", "bool"]],
      "From ssa.gov → my Social Security → your estimate at the age you plan to claim. Enter yearly amounts."),
    section("retirement", "Retirement assumptions", [["spend", "Spending a year (after tax, $)"], ["retire_year", "Retire in January of (year)"], ["tax_rate", "Tax rate on retirement income (%)"],
      ["withdrawal_rate", "Withdrawal rate (%)"], ["contrib", "Saving a year ($; blank = from payday schedules)"], ["stock_real", "Stock return after inflation (%)"],
      ["bond_real", "Bond return after inflation (%)"], ["spread", "Low/high spread (± points)"],
      ["include_general", "Count General investing accounts", "bool"]]),
    section("retirement", "Healthcare", [["you_medicare", "Year you turn 65 (Medicare)"], ["spouse_medicare", "Year spouse turns 65 (Medicare)"],
      ["health_pre65", "Before Medicare: per person a year ($)"], ["health_medicare", "On Medicare: per person a year ($)"],
      ["health_growth", "Growth above inflation (%)"]],
      "Per person, today's dollars. Before Medicare counts only for years between retirement and 65 (marketplace plan; a 2026 benchmark silver plan for a 60-year-old averages $15,914, KFF). On Medicare is every year from 65: Part B ($2,513 in 2027) plus, if you count them, a drug plan, a supplement or Medicare Advantage, and out-of-pocket. Enter about 2513 for Part B only. Medicare years left blank = your retirement year."),
    section("college", "College assumptions", [["cost", "Yearly tuition and fees today ($)"], ["growth_real", "Cost growth above inflation (%)"], ["years", "Years of college"],
      ["return_real", "529 return after inflation (%)"], ["spread", "Low/high spread (± points)"]],
      "Default: Virginia public four-year in-state tuition and mandatory fees, 2026-27 (SCHEV), the higher of Virginia and New York."));
}


// ---------- budget ----------
const bm = c => usd.format(Math.round((c || 0) / 100));
const bm2 = c => (c < 0 ? "−" : "") + usd2.format(Math.abs(c || 0) / 100).replace(/(\.\d\d)\d+$/, "$1");
const shortDay = d => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const btr = (label, a, b, cls = "") => el("tr", { className: cls }, el("td", {}, label), el("td", { className: "n", textContent: a }), el("td", { className: "n muted", textContent: b }));
function meter(spent, plan) {
  const f = plan > 0 ? spent / plan : 0;
  return el("div", { className: "bar" }, el("div", { className: "track" }, el("div", { className: "fill" + (f > 1 ? " warn" : ""), style: `width:${Math.min(100, f * 100)}%` })));
}
function kindTable(plan, actual, title) {
  const rows = [["income", "Income"], ["fixed", "Fixed bills"], ["annual", term("Annual & lumpy", "annual")], ["savings", "Savings"], ["flexible", term("Flexible spending", "flexible")]];
  return el("table", { className: "t" }, el("thead", {}, el("tr", {}, el("th", { textContent: title || "" }), el("th", { className: "n", textContent: "Actual" }), el("th", { className: "n", textContent: "Plan" }))),
    el("tbody", {}, rows.map(([k, l]) => btr(l, bm(actual[k]), bm(plan[k]))),
      btr("Left over (income − everything)", bm(actual.net), bm(plan.income - plan.fixed - plan.annual - plan.savings - plan.flexible), "strong")));
}

async function showBudget() {
  const box = $("#budgetBody");
  let d; try { d = await api("/api/budget/summary"); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
  const w = d.week, edit = me && me.canEdit;
  const chip = (href, textContent) => el("a", { className: "chip", href, textContent });
  const extra = el("div", { className: "chips", hidden: true }, chip("#badd", "Add a transaction"), chip("#bupload", "Upload a file"));
  const more = edit ? el("button", { type: "button", textContent: "More", onclick: () => {
    extra.hidden = !extra.hidden; more.setAttribute("aria-expanded", String(!extra.hidden)); more.classList.toggle("on", !extra.hidden); } }) : null;
  if (more) more.setAttribute("aria-expanded", "false");
  const nav = el("div", {}, el("div", { className: "chips" }, chip("#btxns", "Transactions"), chip("#bperiod/month", "Reports"), chip("#bplan", "Plan"), more), edit ? extra : null);
  if (!d.count && !d.allowance_cents) {
    box.replaceChildren(nav, el("div", { className: "card" }, el("h2", { textContent: "Set up your budget" }),
      el("p", { textContent: "1. Plan: set your weekly allowance for flexible spending, and monthly amounts for paychecks, fixed bills and savings." }),
      el("p", { textContent: "2. Upload: download transactions (CSV) from USAA and each Chase card and upload them. Automatic bank sync comes next." }),
      edit ? el("a", { href: "#bplan", className: "more", textContent: "Start with the plan ›" }) : null));
    return;
  }
  const fresh = el("p", { className: "small fresh", textContent: "Checking how current this is…" });
  const week = el("div", { className: "card" }, el("h2", { textContent: "This week" }),
    el("p", { className: "big" + (w.left < 0 ? " neg" : ""), textContent: (w.left < 0 ? bm(-w.left) + " over" : bm(w.left) + " left") }),
    meter(w.spent, w.allowance), fresh,
    el("p", { className: "sub", textContent: `${bm(w.spent)} of ${bm(w.allowance)} flexible spending · ${shortDay(w.start)}–${shortDay(w.end)}` +
      (w.left > 0 && w.days_left > 1 ? ` · about ${bm(w.per_day)} a day for ${w.days_left} days` : "") }),
    el("a", { href: "#bperiod/week", className: "more", textContent: "See this week ›" }));
  const m = d.month;
  const month = el("div", { className: "card" }, el("h2", { textContent: new Date(m.start + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) }),
    kindTable(m.plan, m.actual), el("p", { className: "sub", textContent: `Flexible plan to date: ${bm(m.plan_to_date.flexible)} · spent ${bm(m.actual.flexible)}.` }),
    el("a", { href: "#bperiod/month", className: "more", textContent: "See the month ›" }));
  const maxW = Math.max(d.allowance_cents, ...d.trend.map(t => t.flexible), 1);
  const trend = el("div", { className: "card" }, el("h2", { textContent: "Flexible spending, last 12 weeks" }),
    el("div", { className: "wbars" }, d.trend.map(t => el("div", { className: "wbar", title: `${shortDay(t.start)}: ${bm(t.flexible)}` },
      el("div", { className: "wfill" + (t.flexible > d.allowance_cents ? " warn" : ""), style: `height:${Math.round(t.flexible / maxW * 100)}%` })))),
    el("p", { className: "sub", textContent: `Line = weekly allowance ${bm(d.allowance_cents)}. Average ${bm(d.trend.reduce((a, t) => a + t.flexible, 0) / d.trend.length)} a week.` }));
  trend.querySelector(".wbars").style.setProperty("--line", `${Math.round(d.allowance_cents / maxW * 100)}%`);
  const y = d.year;
  const year = el("div", { className: "card" }, el("h2", { textContent: "Year to date" }),
    y.start.slice(5) !== "01-01" ? el("p", { className: "sub", textContent: `Since ${day(y.start)}, your first transaction.` }) : null, kindTable(y.plan, y.actual),
    el("a", { href: "#bperiod/year", className: "more", textContent: "See the year ›" }));
  const sync = el("div", { className: "card" }, el("h2", { textContent: "Bank sync" }), el("p", { className: "muted", textContent: "Loading…" }));
  const freshText = f => { fresh.textContent = f.text; fresh.classList.toggle("warn", f.warn); };
  api("/api/budget/sync").then(sy => { sync.replaceChildren(...syncCard(sy)); freshText(Say.freshness(sy, d.last_date, localToday(), stamp)); })
    .catch(() => { sync.remove(); fresh.textContent = "Couldn't check how current this is."; });
  box.replaceChildren(nav,
    d.uncategorized ? el("a", { className: "banner", href: "#btxns/uncategorized", textContent: `${d.uncategorized} transaction${d.uncategorized === 1 ? "" : "s"} to categorize ›` }) : el("span"),
    week, month, trend, year, sync,
    el("p", { className: "sub", textContent: d.last_date ? `Latest transaction ${day(d.last_date)}. Uncategorized money out counts as flexible spending.` : "" }));
}

const stamp = t => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
function syncCard(sy) {
  const edit = me && me.canEdit;
  const when = t => t ? stamp(t) : "never";
  const head = el("h2", { textContent: "Bank sync" });
  if (!sy.connected) return [head, el("p", { className: "sub", textContent: sy.errors.length ? sy.errors[0] : "Not connected yet. Once the SimpleFIN setup token is saved as a GitHub secret, the nightly job connects and brings in transactions." })];
  return [head,
    el("p", { className: "sub" + (sy.status === "ok" ? "" : " warn"), textContent: `Last run ${when(sy.last_run)} · ${({ ok: "OK", partial: "finished with problems", error: "failed" }[sy.status] || sy.status)}` +
      (sy.added !== null ? ` · ${sy.added} new` : "") + (sy.skipped_uploaded ? ` · ${sy.skipped_uploaded} already uploaded` : "") }),
    ...sy.errors.map(e => el("p", { className: "sub warn", textContent: e })),
    el("ul", { className: "list" }, sy.accounts.map(a => el("li", {}, el("div", { className: "who" }, el("b", { textContent: a.label }),
      el("div", { className: "small muted", textContent: `${a.bank || ""} · ${a.txns} transactions` })),
      edit ? el("button", { type: "button", className: "ghost small", textContent: "Rename", onclick: async () => {
        const n = prompt("Name for this account (no account numbers)", a.label); if (!n || n === a.label) return;
        try { await api("/api/budget/sync/accounts/" + encodeURIComponent(a.id), { method: "PUT", body: JSON.stringify({ label: n }) }); showBudget(); } catch (e) { alert(e.message); } } }) : null))),
    el("p", { className: "sub", textContent: "Runs nightly with prices. Pending purchases come in once they post." })];
}

async function showBPeriod(arg) {
  const [period, date] = (arg || "month").split(":");
  const box = $("#bperiodBody");
  let d; try { d = await api(`/api/budget/period?period=${period}${date ? "&date=" + date : ""}`); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
  const shift = n => { const s = period === "week" ? BM.addDays(d.start, 7 * n) : period === "month" ? (() => { const x = new Date(d.start + "T00:00:00Z"); x.setUTCMonth(x.getUTCMonth() + n); return BM.iso(x); })() : `${+d.start.slice(0, 4) + n}-01-01`; return `#bperiod/${period}:${s}`; };
  const label = period === "week" ? `${shortDay(d.start)} – ${shortDay(d.end)}` : period === "month" ? new Date(d.start + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) : d.start.slice(0, 4);
  const head = el("div", { className: "row", style: "justify-content:space-between;align-items:center" },
    el("a", { href: shift(-1), className: "more", textContent: "‹ Previous" }), el("b", { textContent: label }), el("a", { href: shift(1), className: "more", textContent: "Next ›" }));
  const chips = el("div", { className: "chips" }, ["week", "month", "year"].map(p => el("button", { type: "button", className: p === period ? "on" : "", textContent: p[0].toUpperCase() + p.slice(1),
    onclick: () => { location.hash = `bperiod/${p}:${d.start}`; } })));
  const cats = new Map(d.categories.map(c => [c.id, c]));
  const byCat = Object.entries(d.actual.byCategory).map(([id, v]) => ({ c: cats.get(+id) || { name: "Uncategorized", kind: "flexible" }, v, plan: d.plan.byCategory[id] || 0 }))
    .sort((a, b) => b.v - a.v);
  const cards = [el("div", { className: "card" }, el("h2", { textContent: "Plan vs actual" }), kindTable(d.plan, d.actual))];
  if (period === "week") cards.push(el("div", { className: "card" }, el("h2", {}, term("Weekly allowance", "allowance")),
    el("p", { className: "big", textContent: `${bm(d.actual.flexible)} of ${bm(d.allowance_cents)}` }), meter(d.actual.flexible, d.allowance_cents)));
  if (d.weeks) cards.push(el("div", { className: "card" }, el("h2", { textContent: "Flexible spending by week" }),
    el("table", { className: "t" }, el("tbody", {}, d.weeks.map(w => btr(`${shortDay(w.start)} – ${shortDay(w.end)}${w.open ? " (so far)" : ""}`, bm(w.spent), "of " + bm(d.allowance_cents))))),
    el("p", { className: "sub", textContent: "Whole Sunday–Saturday weeks, so the first and last can include days from the month before or after." })));
  if (d.months) cards.push(el("div", { className: "card" }, el("h2", { textContent: "By month" }),
    el("table", { className: "t" }, el("thead", {}, el("tr", {}, ["", "Income", "Spent", "Saved", "Left over"].map((h, i) => el("th", { className: i ? "n" : "", textContent: h })))),
      el("tbody", {}, d.months.map(m => el("tr", {}, el("td", { textContent: new Date(m.month + "-01T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }) }),
        el("td", { className: "n", textContent: bm(m.actual.income) }), el("td", { className: "n", textContent: bm(m.actual.fixed + m.actual.flexible) }),
        el("td", { className: "n", textContent: bm(m.actual.savings) }), el("td", { className: "n" + (m.actual.net < 0 ? " neg" : ""), textContent: bm(m.actual.net) }))))),
    el("p", { className: "sub", textContent: `Plan per month: income ${bm(d.months[0].plan.income)}, fixed bills ${bm(d.months[0].plan.fixed)}, savings ${bm(d.months[0].plan.savings)}, flexible about ${bm(d.allowance_cents * 30.4 / 7)}.` })));
  cards.push(el("div", { className: "card" }, el("h2", { textContent: "By category" }),
    byCat.length ? el("table", { className: "t" }, el("tbody", {}, byCat.map(x => el("tr", {},
      el("td", {}, el("a", { href: `#btxns/c${x.c.id || 0}:${d.start}:${d.end}`, textContent: x.c.name }), el("span", { className: "small muted", textContent: " · " + BM.KIND_LABEL[x.c.kind] })),
      el("td", { className: "n", textContent: bm(x.v) }), el("td", { className: "n muted", textContent: x.plan ? "of " + bm(x.plan) : "" }))))) : el("p", { className: "muted", textContent: "No transactions in this period." })));
  if (d.transactions.length) cards.push(txnList(d.transactions, d.categories, () => showBPeriod(arg)));
  box.replaceChildren(chips, head, ...cards);
}

function txnList(txns, categories, refresh) {
  const edit = me && me.canEdit;
  const opts = sel => [el("option", { value: "", textContent: "Uncategorized", selected: !sel }), ...BM.KINDS.map(k => {
    const g = el("optgroup", { label: BM.KIND_LABEL[k] }); categories.filter(c => c.kind === k && (c.active || c.id === sel)).forEach(c => g.append(el("option", { value: c.id, textContent: c.name, selected: c.id === sel }))); return g; })];
  return el("div", { className: "card" }, el("h2", { textContent: `Transactions (${txns.length})` }),
    el("ul", { className: "list" }, txns.map(t => {
      const s = el("select", { disabled: !edit, ariaLabel: "Category" }, opts(t.category_id));
      s.addEventListener("change", async () => {
        const val = s.value ? Number(s.value) : null; let rule = null;
        if (val) { const guess = t.description.toLowerCase().replace(/[#*]?\d{3,}.*$/, "").replace(/\s+/g, " ").trim().slice(0, 40);
          const a = prompt(`Always use this category for descriptions containing… (edit, or leave empty for just this one)`, guess); rule = a && a.trim().length >= 3 ? a.trim() : null; }
        try { const r = await api("/api/budget/transactions/" + t.id, { method: "PUT", body: JSON.stringify({ category_id: val, note: t.note, rule }) });
          if (r.applied) alert(`Also categorized ${r.applied} other transaction${r.applied === 1 ? "" : "s"}.`); refresh(); } catch (e) { alert(e.message); }
      });
      return el("li", { style: "display:block" },
        el("div", { className: "row-main" }, el("span", { textContent: t.description }), el("span", { className: "n" + (t.amount_cents > 0 ? " pos" : ""), textContent: bm2(t.amount_cents) })),
        el("div", { className: "small muted", textContent: `${day(t.date)} · ${t.account_label}${t.bank_category ? " · bank: " + t.bank_category : ""}` }), s,
        edit && t.source === "manual" ? el("button", { type: "button", className: "ghost small", textContent: "Delete", onclick: async () => {
          if (confirm("Delete this transaction?")) { await api("/api/budget/transactions/" + t.id, { method: "DELETE" }); refresh(); } } }) : null);
    })), el("p", { className: "sub", textContent: "Choosing a category can also save a rule, so future transactions like it are categorized automatically." }));
}

let txnSearch = { q: "", sort: "newest" };
async function showBTxns(arg) {
  const box = $("#btxnsBody");
  let q = "";
  const m = (arg || "").match(/^c(\d+):(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/);
  if (arg === "uncategorized") q = "uncategorized=1";
  else if (m) q = (m[1] === "0" ? "uncategorized=1" : "category=" + m[1]) + `&start=${m[2]}&end=${m[3]}`;
  const search = el("input", { type: "search", placeholder: "Search, e.g. SAM", value: txnSearch.q, maxLength: 40, ariaLabel: "Search transactions" });
  const sort = el("select", { ariaLabel: "Sort" }, [["newest", "Newest first"], ["oldest", "Oldest first"], ["largest", "Largest amount"], ["smallest", "Smallest amount"]]
    .map(([v, t]) => el("option", { value: v, textContent: t, selected: txnSearch.sort === v })));
  const results = el("div", {}, el("p", { className: "muted", textContent: "Loading…" }));
  let seq = 0;
  const load = async () => {
    const my = ++seq;
    txnSearch = { q: search.value.trim(), sort: sort.value };
    const qs = [q, txnSearch.q ? "q=" + encodeURIComponent(txnSearch.q) : "", "sort=" + txnSearch.sort].filter(Boolean).join("&");
    let d; try { d = await api("/api/budget/transactions?" + qs); } catch (e) { results.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
    if (my !== seq) return;                                  // a newer search finished first
    const summary = el("p", { className: "sub", textContent: `${d.total} transaction${d.total === 1 ? "" : "s"}` + (d.out_cents ? ` · ${bm(d.out_cents)} out` : "") +
      (d.in_cents ? ` · ${bm(d.in_cents)} in` : "") + (d.total > d.transactions.length ? ` · showing ${d.transactions.length}` : "") });
    results.replaceChildren(summary, d.transactions.length ? txnList(d.transactions, d.categories, load) : el("p", { className: "muted", textContent: "Nothing matches." }));
  };
  let timer = null;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
  sort.addEventListener("change", load);
  box.replaceChildren(el("div", { className: "chips" },
      el("button", { type: "button", className: !arg ? "on" : "", textContent: "All", onclick: () => { location.hash = "btxns"; } }),
      el("button", { type: "button", className: arg === "uncategorized" ? "on" : "", textContent: "Uncategorized", onclick: () => { location.hash = "btxns/uncategorized"; } })),
    el("div", { className: "searchbar" }, search, sort), results);
  load();
}

async function showBUpload() {
  const box = $("#buploadBody");
  let accounts = []; try { accounts = (await api("/api/budget/transactions?start=2999-01-01")).accounts; } catch {}
  const acct = el("input", { type: "text", list: "bAccts", placeholder: "e.g. USAA checking, Chase card 1", maxLength: 40 });
  const dl = el("datalist", { id: "bAccts" }, accounts.map(a => el("option", { value: a })));
  const flip = el("input", { type: "checkbox" }), file = el("input", { type: "file", accept: ".csv,.xlsx" });
  const out = el("div"), msg = el("p", { className: "msg", role: "status" });
  let pending = null;
  const check = async () => {
    out.replaceChildren(); pending = null;
    if (!acct.value.trim()) { msg.textContent = "Name the account first (it's how duplicates are recognized next time)."; return; }
    if (!file.files[0]) return;
    msg.textContent = "Reading…";
    try {
      const f = file.files[0], rows = f.name.toLowerCase().endsWith(".csv") ? readCsv(await f.text()) : Object.values(await readXlsx(await f.arrayBuffer()))[0];
      const p = BM.parseBankRows(rows, { flip: flip.checked });
      if (!p.txns.length) { msg.textContent = p.errors[0] || "No transactions found."; return; }
      const body = { account: acct.value.trim(), txns: p.txns };
      const r = await api("/api/budget/import?dry=1", { method: "POST", body: JSON.stringify(body) });
      const outs = p.txns.filter(t => t.amount_cents < 0).length;
      msg.textContent = "";
      pending = body;
      out.replaceChildren(el("div", { className: "card" }, el("h2", { textContent: "Ready to save" }),
        el("p", { textContent: `${r.new} new transaction${r.new === 1 ? "" : "s"} for ${r.account}${r.first ? ` (${day(r.first)} – ${day(r.last)})` : ""}. ${r.categorized} categorized automatically.` }),
        r.duplicates ? el("p", { className: "sub", textContent: `${r.duplicates} already saved; skipped.` }) : null,
        r.already_synced ? el("p", { className: "sub", textContent: `${r.already_synced} already brought in by bank sync; skipped.` }) : null,
        r.pending_skipped ? el("p", { className: "sub", textContent: `${r.pending_skipped} pending; they'll come in once posted.` }) : null,
        p.errors.length ? el("p", { className: "sub warn", textContent: `${p.errors.length} row(s) skipped: ${p.errors[0]}` }) : null,
        el("p", { className: "sub", textContent: `${outs} of ${p.txns.length} are money out. If purchases show as money in, tick "purchases are positive" and choose the file again.` }),
        r.new ? el("button", { type: "button", textContent: "Save", onclick: async e => { e.target.disabled = true;
          try { const s = await api("/api/budget/import", { method: "POST", body: JSON.stringify(pending) }); msg.textContent = `Saved ${s.saved}.`; out.replaceChildren(); file.value = ""; }
          catch (x) { msg.textContent = x.message; e.target.disabled = false; } } }) : null));
    } catch (e) { msg.textContent = e.message; }
  };
  file.addEventListener("change", check); flip.addEventListener("change", check);
  box.replaceChildren(el("div", { className: "card" }, el("h2", { textContent: "Upload transactions" }),
    el("p", { className: "sub", textContent: "For history older than bank sync reaches (about 90 days). USAA: Transactions → Export (CSV). Chase: card → Activity → Download account activity (CSV). Use the same account name as on the Bank sync card; overlapping dates are fine, repeats are skipped." }),
    el("div", { className: "stack" }, el("label", {}, "Account", acct), dl, el("label", {}, "File (.csv or .xlsx)", file),
      el("label", { style: "display:flex;gap:.5rem;align-items:center" }, flip, "Purchases are positive in this file"), msg)), out);
}

async function showBPlan() {
  const box = $("#bplanBody"), edit = me && me.canEdit;
  let d; try { d = await api("/api/budget/summary"); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
  const allow = el("input", { type: "text", inputMode: "decimal", value: d.allowance_cents ? d.allowance_cents / 100 : "", disabled: !edit, placeholder: "e.g. 600" });
  const rows = d.categories.map(c => ({ ...c }));
  let annual = true;                                   // enter amounts per year (stored as a twelfth per month)
  const per = () => (annual ? 12 : 1);
  const tbody = el("ul", { className: "list" });
  const draw = () => tbody.replaceChildren(...rows.map(c => {
    const name = el("input", { type: "text", value: c.name, disabled: !edit, maxLength: 40 }); name.oninput = () => { c.name = name.value; };
    const kind = el("select", { disabled: !edit }, BM.KINDS.map(k => el("option", { value: k, textContent: BM.KIND_LABEL[k], selected: c.kind === k })));
    kind.onchange = () => { c.kind = kind.value; draw(); };
    const amt = BM.PLANNED.includes(c.kind) ? el("input", { type: "text", inputMode: "decimal", value: c.monthly_cents ? Math.round(c.monthly_cents * per()) / 100 : "", disabled: !edit, placeholder: annual ? "$ a year" : "$ a month" }) : el("span", { className: "small muted", textContent: c.kind === "flexible" ? "weekly allowance" : "not counted" });
    if (amt.tagName === "INPUT") amt.oninput = () => { const v = amt.value.replace(/[$,\s]/g, ""); c.monthly_cents = v === "" ? null : Math.round(parseFloat(v) * 100 / per()); };
    const on = el("input", { type: "checkbox", checked: !!c.active, disabled: !edit, ariaLabel: "In use" }); on.onchange = () => { c.active = on.checked; };
    return el("li", { className: "catrow" }, name, el("div", { className: "catgrid" }, kind, amt, el("label", { className: "small", style: "display:flex;gap:.3rem;align-items:center" }, on, "In use")));
  }));
  draw();
  const msg = el("p", { className: "msg", role: "status" });
  const totals = () => { const k = per(), s = x => rows.filter(c => c.active && c.kind === x).reduce((t, c) => t + (c.monthly_cents || 0), 0) * k;
    const a = Math.round(parseFloat((allow.value || "0").replace(/[$,\s]/g, "")) * 100) || 0, flex = a * (annual ? 52 : 30.4 / 7);
    return `${annual ? "Per year" : "Per month"}: take-home ${bm(s("income"))} − fixed ${bm(s("fixed"))} − annual ${bm(s("annual"))} − savings ${bm(s("savings"))} − flexible ~${bm(flex)} = ${bm(s("income") - s("fixed") - s("annual") - s("savings") - flex)} unplanned.`; };
  const tot = el("p", { className: "sub", textContent: totals() });
  box.addEventListener("input", () => { tot.textContent = totals(); });
  box.replaceChildren(
    el("div", { className: "card" }, el("h2", { textContent: "Weekly allowance" }),
      el("p", { className: "sub", textContent: "One amount for all flexible spending (groceries, dining, shopping…), Sunday to Saturday." }),
      el("label", {}, "Per week ($)", allow), tot),
    el("div", { className: "card" }, el("h2", { textContent: "Categories and plan" }),
      el("div", { className: "chips" }, ["Per year", "Per month"].map((t, i) => el("button", { type: "button", className: (i === 0) === annual ? "on" : "",
        textContent: t, onclick: e => { annual = i === 0; e.target.parentNode.querySelectorAll("button").forEach((b, j) => b.classList.toggle("on", j === i)); draw(); tot.textContent = totals(); } }))),
      el("p", { className: "sub", textContent: "Plan income as take-home pay (what lands in the bank, after taxes, 401(k) and insurance). Annual & lumpy is for costs that come a few times a year (gifts, home projects): planned by the year, outside the weekly allowance. Transfers (card payments) and Not counted are left out." }),
      tbody,
      edit ? el("button", { type: "button", className: "ghost", textContent: "+ Add a category", onclick: () => { rows.push({ name: "", kind: "flexible", monthly_cents: null, active: 1 }); draw(); } }) : null),
    edit ? el("button", { type: "button", textContent: "Save plan", onclick: async () => {
      const a = Math.round(parseFloat((allow.value || "0").replace(/[$,\s]/g, "")) * 100);
      try { await api("/api/budget/plan", { method: "PUT", body: JSON.stringify({ allowance_cents: isFinite(a) ? a : 0 }) });
        await api("/api/budget/categories", { method: "PUT", body: JSON.stringify({ categories: rows.filter(c => c.name.trim()) }) });
        msg.textContent = "Saved."; } catch (e) { msg.textContent = e.message; } } }) : null, msg);
}

async function showBAdd() {
  const box = $("#baddBody");
  let d; try { d = await api("/api/budget/transactions?start=2999-01-01"); } catch (e) { box.replaceChildren(el("p", { className: "err", textContent: e.message })); return; }
  const today = new Date().toLocaleDateString("en-CA");
  const date = el("input", { type: "date", value: today }), desc = el("input", { type: "text", maxLength: 120, placeholder: "e.g. Farmers market" });
  const amt = el("input", { type: "text", inputMode: "decimal", placeholder: "$" });
  const dir = el("select", {}, el("option", { value: "out", textContent: "Money out" }), el("option", { value: "in", textContent: "Money in" }));
  const acct = el("input", { type: "text", list: "bAccts2", value: "Cash", maxLength: 40 });
  const cat = el("select", {}, el("option", { value: "", textContent: "Uncategorized" }), d.categories.filter(c => c.active).map(c => el("option", { value: c.id, textContent: c.name })));
  const msg = el("p", { className: "msg", role: "status" });
  box.replaceChildren(el("div", { className: "card stack" }, el("label", {}, "Date", date), el("label", {}, "Description", desc),
    el("div", { className: "grid2" }, el("label", {}, "Amount", amt), el("label", {}, "Direction", dir)), el("label", {}, "Category", cat),
    el("label", {}, "Account", acct), el("datalist", { id: "bAccts2" }, d.accounts.map(a => el("option", { value: a }))),
    el("button", { type: "button", textContent: "Save", onclick: async () => {
      const c = BM.toCents(amt.value); if (!c) { msg.textContent = "Enter an amount."; return; }
      try { await api("/api/budget/transactions", { method: "POST", body: JSON.stringify({ date: date.value, description: desc.value, amount_cents: dir.value === "out" ? -Math.abs(c) : Math.abs(c),
        category_id: cat.value || null, account: acct.value }) }); msg.textContent = "Saved."; desc.value = ""; amt.value = ""; } catch (e) { msg.textContent = e.message; } } }), msg));
}
