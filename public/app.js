// App shell: hash routes (#dashboard #accounts #account/<id> #upload #goals #more), data from /api.
import { readFile } from "./sheet-read.js";

const $ = s => document.querySelector(s);
const TABS = { dashboard: "Dashboard", accounts: "Accounts", goals: "Goals", more: "More" };
const TAB_OF = { account: "accounts", upload: "accounts", contributions: "accounts", profile: "more" };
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

// ---------- routing ----------
function route() {
  const [view, arg] = (location.hash.slice(1) || "dashboard").split("/");
  const name = TABS[view] || TAB_OF[view] ? view : "dashboard";
  document.querySelectorAll(".view").forEach(v => { v.hidden = v.id !== "view-" + name; });
  const tab = TAB_OF[name] || name;
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === tab));
  $("#title").textContent = { upload: "Upload", contributions: "Contributions", profile: "Fund profile" }[name] || TABS[tab];
  window.scrollTo(0, 0);
  ({ dashboard: showDashboard, accounts: showAccounts, account: () => showAccount(arg), upload: showUpload, contributions: showContributions, profile: () => showProfile(arg),
     more: showMore }[name] || (() => {}))();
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
  const ret = p.annualized ? " a year" : "";
  return el("div", { className: "card" }, el("h2", { textContent: title }), chips,
    el("p", { className: "sub", textContent: `${day(p.start)} – ${day(p.end)}${p.end_estimated ? " · latest values estimated" : ""}` }),
    el("div", { className: "split" },
      el("div", {}, "Value at start", el("b", { textContent: money(p.start_cents) })),
      el("div", {}, "Value now", el("b", { textContent: money(p.end_cents) })),
      el("div", {}, "You added", el("b", { className: cls(p.added_cents), textContent: signedMoney(p.added_cents) })),
      el("div", {}, "Markets added", el("b", { className: cls(p.gain_cents), textContent: signedMoney(p.gain_cents) })),
      el("div", {}, "Your return" + ret, el("b", { className: cls(p.personal_return), textContent: pct(p.personal_return) })),
      el("div", {}, "Investments' return" + ret, el("b", { className: cls(p.twr), textContent: pct(p.twr) })),
      el("div", {}, `${p.benchmark.name}, same dates` + ret, el("b", { className: cls(p.benchmark.return), textContent: pct(p.benchmark.return) }))),
    perfChart(p.series),
    el("p", { className: "sub", textContent: "Your return counts when you added money; the investments' return doesn't, so it compares fairly with the "
      + p.benchmark.name + "." + (p.added_estimated_cents ? ` Includes ${money(p.added_estimated_cents)} of estimated contributions.` : "") }));
}

// ---------- dashboard ----------
async function showDashboard() {
  try {
    const d = await api("/api/accounts");
    $("#dashTotal").textContent = d.accounts.length ? money(d.total_cents) : "—";
    $("#dashAsOf").textContent = asOfText(d);
    const pb = $("#dashPending");
    pb.hidden = !d.pending_contributions;
    pb.textContent = d.pending_contributions === 1 ? "1 estimated contribution to confirm ›" : `${d.pending_contributions} estimated contributions to confirm ›`;
    const goals = {};
    for (const a of d.accounts) goals[a.goal] = (goals[a.goal] || 0) + a.value_cents;
    let perf = { all: null, goals: [] };
    try { perf = await api("/api/performance?period=" + perfPeriod); } catch {}
    const gp = Object.fromEntries(perf.goals.map(g => [g.goal, g]));
    $("#dashPerf").replaceChildren(d.accounts.length ? perfCard(perf.all, "Performance", showDashboard) : "");
    $("#dashGoals").replaceChildren(...(d.accounts.length ? [el("div", { className: "card" }, el("h2", { textContent: "By goal" }),
      el("p", { className: "sub", textContent: PERIOD_LABEL[perfPeriod] + ": added · markets · your return" }),
      el("table", { className: "t" }, el("tbody", {}, Object.entries(goals).sort((a, b) => goalRank(a[0]) - goalRank(b[0])).map(([g, c]) => {
        const p = gp[g];
        return el("tr", {}, el("td", {}, g, p ? el("div", { className: "sub", textContent:
            `${signedMoney(p.added_cents)} · ${signedMoney(p.gain_cents)} · ${pct(p.personal_return)}${p.annualized ? "/yr" : ""}` }) : null),
          el("td", { className: "n", textContent: money(c) }));
      }))))] : []));
    if (d.accounts.length) loadMix();
  } catch (e) { $("#dashAsOf").textContent = "Couldn't load balances (" + e.message + ")."; }
}

const p0 = v => (v === null || v === undefined ? "—" : v.toFixed(0) + "%");
function bar(label, value, target) {
  const v = Math.max(0, Math.min(100, value || 0));
  const track = el("div", { className: "track" }, el("div", { className: "fill", style: `width:${v}%` }));
  if (target !== undefined && target !== null) track.append(el("div", { className: "mark", style: `left:calc(${Math.min(100, target)}% - 1px)`, title: "Target" }));
  return el("div", { className: "bar" }, el("div", { className: "lbl" }, el("span", { textContent: label }),
    el("span", { textContent: p0(value) + (target !== undefined && target !== null ? ` · target ${p0(target)}` : "") })), track);
}
async function loadMix() {
  try {
    const [ret, all] = await Promise.all([api("/api/mix?scope=" + encodeURIComponent("goal:Retirement")), api("/api/mix?scope=all")]);
    const cards = [];
    if (ret.total_cents) {
      const t = ret.target;
      cards.push(el("div", { className: "card" }, el("h2", { textContent: "Retirement mix vs target" }),
        t ? el("p", { className: "sub", textContent: `Target glides from ${t.stocks_start}% stocks (${t.start_year}) to ${t.stocks_end}% (${t.end_year}); this year ${p0(t.stocks)}. US is ${t.us_share}% of stocks.` }) : null,
        el("div", { className: "bars" },
          bar("Stocks", ret.mix.stocks, t && t.stocks),
          bar("Bonds and stable value", ret.mix.bonds, null),
          bar("Cash", ret.mix.cash, null),
          t ? bar("Bonds + cash", ret.mix.bonds + ret.mix.cash, t.bonds_cash) : null,
          ret.us_pct_of_stocks !== null ? bar("US share of stocks", ret.us_pct_of_stocks, t && t.us_share) : null,
          ret.mix.unknown > 0.5 ? bar("No profile yet", ret.mix.unknown, null) : null),
        ret.flags.length ? el("ul", { className: "flags" }, ret.flags.map(f => el("li", { textContent: f }))) : el("p", { className: "small pos", textContent: "Within 5 points of target." })));
    }
    if (all.total_cents) {
      cards.push(el("div", { className: "card" }, el("h2", { textContent: "Where your stocks are" }),
        el("p", { className: "sub", textContent: "All investments except the cash reserve. Shares of the stock portion." }),
        el("div", { className: "bars" }, all.regions.map(r => bar(r.label, r.pct)),
          all.china_pct > 0.5 ? bar("…of which China", all.china_pct) : null,
          all.region_unknown_pct > 0.5 ? bar("Region not known yet", all.region_unknown_pct) : null),
        el("h2", { textContent: "Concentration", style: "margin-top:1rem" }),
        el("table", { className: "t" }, el("tbody", {},
          el("tr", {}, el("td", { textContent: "Employer stock (vested)" }), el("td", { className: "n", textContent: p0(all.employer_pct) })),
          all.largest.map(s => el("tr", {}, el("td", {}, "Largest: " + s.name, s.ticker ? el("span", { className: "tag", textContent: s.ticker }) : null), el("td", { className: "n", textContent: p0(s.pct) }))))),
        el("p", { className: "sub", textContent: "Index funds hold hundreds of companies, so a large share in one fund isn't the same risk as one company." }),
        all.flags.length ? el("ul", { className: "flags" }, all.flags.map(f => el("li", { textContent: f }))) : null,
        all.unprofiled.length ? el("p", { className: "sub", textContent: `No profile yet: ${all.unprofiled.slice(0, 6).join(", ")}${all.unprofiled.length > 6 ? "…" : ""}. Add them under More → Prices.` }) : null));
    }
    $("#dashMix").replaceChildren(...cards);
  } catch (e) { $("#dashMix").replaceChildren(el("p", { className: "err", textContent: "Couldn't load the mix (" + e.message + ")." })); }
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

// ---------- fund profile ----------
async function showProfile(id) {
  const box = $("#profileBody"), edit = me && me.canEdit;
  let s;
  try { s = (await api("/api/pricing")).securities.find(x => String(x.id) === String(id)); } catch {}
  if (!s) { box.replaceChildren(el("p", { className: "err", textContent: "Fund not found." })); return; }
  const f = (k, label) => { const i = el("input", { type: "text", inputMode: "decimal", value: s[k] ?? "", disabled: !edit, placeholder: "%" }); i.dataset.k = k; return el("label", {}, label, i); };
  const emp = el("input", { type: "checkbox", checked: !!s.employer_stock, disabled: !edit });
  const msg = el("p", { className: "msg", role: "status" });
  box.replaceChildren(el("div", { className: "card" }, el("h2", { textContent: s.name }),
    el("p", { className: "sub", textContent: (s.ticker ? s.ticker + " · " : "") + (s.profile_source ? `${s.profile_source}${s.profile_as_of ? " · " + day(s.profile_as_of) : ""}` : "No profile yet") }),
    el("p", { className: "sub", textContent: "From the fund's fact sheet: its split of stocks, bonds and cash (adding to 100), then where its stocks are (adding to 100)." }),
    el("div", { className: "stack" },
      el("div", { className: "grid2" }, f("stocks_pct", "Stocks %"), f("bonds_pct", "Bonds %"), f("cash_pct", "Cash %")),
      el("div", { className: "grid2" }, f("region_us", "US %"), f("region_europe", "Europe %"), f("region_dev_apac", "Developed Asia-Pacific %"),
        f("region_em_asia", "Emerging Asia %"), f("region_other", "Other %"), f("china_pct", "…of which China %")),
      el("label", { style: "display:flex;gap:.5rem;align-items:center" }, emp, "This is my employer's stock"),
      edit ? el("button", { type: "button", textContent: "Save profile", onclick: async () => {
        const body = { employer_stock: emp.checked };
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
    s.snapshots.length ? el("div", { className: "card" }, el("h2", { textContent: "Snapshots" }),
      el("table", { className: "t" }, el("tbody", {}, s.snapshots.slice(0, 60).map(x => el("tr", {},
        el("td", {}, x.account, el("div", { className: "sub", textContent: day(x.as_of) + " · " + plural(x.rows, "row") + (x.unchanged ? " · unchanged" : x.replaces ? " · replaces" : "") +
          (x.unvested_cents ? ` · ${money(x.unvested_cents)} unvested` : "") })),
        el("td", { className: "n", textContent: money(x.value_cents) }))))),
      s.snapshots.length > 60 ? el("p", { className: "sub", textContent: `…and ${s.snapshots.length - 60} more` }) : null) : null,
    issueList("Check these", data.warnings), skippedNote].filter(Boolean));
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
  if (me && me.role === "admin") loadUsers();
  loadPricing();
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
