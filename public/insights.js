// Plain-English summaries: what needs attention, the headline on each goal, and how fresh the budget number is.
// Pure functions (no page access), so the wording and rules are tested in tests/insights.test.js.
const usd = v => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(v);
const pct = f => Math.round(f * 100) + "%";
const D = s => Date.parse(String(s).slice(0, 10) + "T00:00:00Z");
const shortDay = s => new Date(D(s)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const daysOld = (s, today) => Math.round((D(today) - D(s)) / 86400000);
const list = a => a.length < 3 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
const round = v => { const step = v >= 10000 ? 1000 : 100; return Math.ceil(v / step) * step; };
export const LATE_DAYS = 3;   // a bank account this far behind is worth mentioning

/** Synced accounts whose bank data is behind. */
export const lateAccounts = (sync, today) => (sync && sync.accounts || []).filter(a => a.good_through && daysOld(a.good_through, today) >= LATE_DAYS);

/**
 * Everything worth acting on, most important first. Any input may be null (not loaded): it is skipped here and the caller says so.
 * accounts: /api/accounts · budget: /api/budget/summary · sync: /api/budget/sync · mix: /api/mix for Retirement · all: /api/mix?scope=all
 */
export function attention({ accounts, budget, sync, mix, all, today, canEdit = true }) {
  const out = [], add = (text, href) => out.push({ text, href });
  if (sync && sync.connected) {
    const late = lateAccounts(sync, today);
    if (sync.last_run && daysOld(sync.last_run, today) >= 2) add(`Bank sync hasn't run since ${shortDay(sync.last_run)}`, "#budget");
    else if (sync.status === "error") add(`The last bank sync failed (${shortDay(sync.last_run)})`, "#budget");
    else if (late.length) add(`${list(late.map(a => a.label))} ${late.length === 1 ? "hasn't" : "haven't"} updated since ${shortDay(late.map(a => a.good_through).sort()[0])}`, "#budget");
    else if (sync.status !== "ok" && sync.status !== "never") add("The last bank sync had a problem", "#budget");
  }
  const stale = accounts && accounts.stale_prices || [];
  if (stale.length) add(`${stale.length === 1 ? stale[0].name + " has" : stale.length + " funds have"} had no new price since ${shortDay(stale.map(x => x.last_date).sort()[0])}`, "#more");
  if (budget && budget.allowance_cents > 0 && budget.week.left < 0) add(`This week's spending is ${usd(-budget.week.left / 100)} over your allowance`, "#bperiod/week");
  if (canEdit && budget && budget.uncategorized) add(`${budget.uncategorized} transaction${budget.uncategorized === 1 ? "" : "s"} to categorize`, "#btxns/uncategorized");
  const pend = accounts && accounts.pending_contributions || 0;
  if (canEdit && pend) add(`${pend} estimated contribution${pend === 1 ? "" : "s"} to confirm`, "#contributions");
  if (mix && mix.total_cents) for (const f of mix.flags) if (!/fund profile/.test(f)) add("Retirement: " + f, "#holdings/goal:Retirement");
  if (all && all.total_cents) for (const f of all.flags) {
    if (/fund profile/.test(f)) { if (canEdit) add(`${all.unprofiled.length} fund${all.unprofiled.length === 1 ? " needs a profile (what it holds)" : "s need profiles (what they hold)"}`, "#holdings/all"); }
    else if (!(mix && mix.flags.includes(f))) add("All investments: " + f, "#holdings/all");
  }
  return out;
}

/** One or two sentences for retirement. r: Plan.retirement() result; changed: a slider differs from the saved settings. */
export function retirementHeadline(r, changed = false) {
  const b = r.cases.base, low = r.cases.low, gap = b.funded - 1, off = Math.round(Math.abs(gap) * 100), start = changed ? "With these changes, you'd be" : "You're";
  if (off < 1) return { lead: `${start} right at what you need to retire in January ${r.retire}.`, more: "There's no cushion, so a weak market would leave you short.", ok: gap >= 0 };
  if (gap > 0) return { ok: true, lead: `${start} on track to retire in January ${r.retire}, with about ${off}% to spare.`,
    more: low.funded >= 1 ? "That holds even if returns are weaker than expected." : `If returns are weaker than expected, you'd have about ${pct(low.funded)} of what you need.` };
  const extra = b.contrib_needed - r.contrib;
  return { ok: false, lead: `${start} about ${off}% short of what you need to retire in January ${r.retire}.`,
    more: r.years > 0 && Number.isFinite(extra) && extra > 0 ? `Saving about ${usd(round(extra))} more a year would close the gap.` : "Retiring later or spending less would close the gap." };
}

/** College, for one child. p: Plan.college() result. */
export function collegeHeadline(p) {
  const f = p.pace.funded, what = "in‑state tuition and fees";   // non-breaking hyphen
  if (f >= 0.995) return { lead: `On pace to cover all of ${what}.`, more: "" };
  return { lead: `On pace to cover ${pct(f)} of ${what}.`,
    more: `Saving about ${usd(round(p.full.contrib))} a year${p.pace.contrib > 0 ? ` instead of ${usd(p.pace.contrib)}` : ""} would cover all of it.` };
}

/** How current "left this week" is. when: formatter for a timestamp, in the reader's time zone. */
export function freshness(sync, lastDate, today, when) {
  if (!sync || !sync.connected) return { text: (lastDate ? `Latest transaction ${shortDay(lastDate)}. ` : "") + "Purchases made since your last upload aren't counted.", warn: false };
  const late = lateAccounts(sync, today), at = sync.last_ok || sync.last_run;
  if (late.length) return { warn: true, text: `May be too high: ${late.map(a => `${a.label} hasn't updated since ${shortDay(a.good_through)}`).join("; ")}.` };
  if (sync.status === "error") return { warn: true, text: `May be too high: the last sync failed${sync.last_ok ? `, so this is as of ${when(sync.last_ok)}` : ""}.` };
  if (at && daysOld(at, today) >= 2) return { warn: true, text: `May be too high: the last good bank sync was ${when(at)}.` };
  return { warn: false, text: (at ? `As of ${when(at)}. ` : "") + "Pending purchases aren't counted until they post, so you may have a little less." };
}

/** One sentence comparing the investments with index funds in the same mix. p: one performance result. */
export function versusBlend(p) {
  if (!p.blend || p.blend.return === null || p.twr === null) return null;
  const w = p.blend.weights, d = (p.twr - p.blend.return) * 100, pts = Math.abs(d).toFixed(1);
  const mix = [[w.us, "US stocks"], [w.intl, "international stocks"], [w.bonds, "bonds"], [w.cash, "cash"]].filter(x => x[0] > 0).map(([v, n]) => `${v}% ${n}`);
  return `Your investments ${Math.abs(d) < 0.25 ? "did about the same as" : `did ${pts} points${p.annualized ? " a year" : ""} ${d > 0 ? "better" : "worse"} than`} index funds in your current mix (${list(mix)}).`;
}
