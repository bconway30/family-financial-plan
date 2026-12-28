// Family Financial Plan worker. Every request: Access token check -> role lookup -> API or static app.
// API (JSON):  GET /api/me                     any signed-in user
//              GET /api/accounts[/<id>]        any signed-in user
//              POST /api/import[?dry=1]        admin or editor (preview with dry=1, then commit)
//              DELETE /api/snapshots/<id>      admin or editor (undo one account's upload for one date)
//              GET /api/pricing                any signed-in user (price job runs, price source per security)
//              PUT /api/securities/<id>        admin or editor (set price feed / proxy by hand)
//              GET /api/mix?scope=all|goal:<g>  any signed-in user (mix vs target, regions, concentration)
//              PUT /api/securities/<id>/profile admin or editor (a fund's stocks/bonds/cash and regions)
//              POST /api/profiles[?dry=1]      admin or editor (many profiles from an upload's Profiles sheet)
//              GET /api/budget/summary[?date]  this week's allowance, month and year to date vs plan, 12-week trend
//              GET /api/budget/period?period=week|month|year&date  plan vs actual and transactions for one period
//              GET /api/budget/transactions?start&end&category&uncategorized=1&q=<contains>&sort=newest|oldest|largest|smallest
//              POST /api/budget/import[?dry=1], POST /api/budget/transactions, PUT|DELETE /api/budget/transactions/<id>,
//              PUT /api/budget/plan, PUT /api/budget/categories, PUT /api/budget/sync/accounts/<id>   admin or editor
//              GET /api/budget/sync            bank sync status and synced accounts
//              GET /api/backup, GET /api/backup/dropbox/start|callback, DELETE /api/backup/dropbox   admin only (Dropbox backup)
//              GET /api/holdings?scope=goal:X|all   every fund, look-through by asset class, gap to target
//              GET /api/goals                  inputs for the Goals tab (balances, contributions, settings, scenarios)
//              PUT /api/goals/<section>        admin or editor (retirement, rental, social_security, college settings)
//              POST /api/scenarios, DELETE /api/scenarios/<id>  admin or editor (saved retirement scenarios)
//              GET /api/performance?period=&scope=  any signed-in user (stored by the nightly job)
//              GET /api/contributions          any signed-in user (estimates to confirm, recent, payday schedules)
//              POST /api/contributions         admin or editor (add a contribution; confirmed)
//              PUT/DELETE /api/contributions/<id>  admin or editor (confirm / change amount / dismiss or delete)
//              POST /api/schedules, PUT/DELETE /api/schedules/<id>  admin or editor (payday schedules)
//              POST /api/sample                admin, never on production (replace all data with made-up sample data)
//              GET/POST /api/users             admin (list / add or change a person: editor or viewer)
//              PUT/DELETE /api/users/<email>   admin (change role / remove)
// Writes need same-origin JSON requests. Anything unauthenticated or unknown gets a bare 403/404.
import { verifyAccessJwt, tokenFrom } from "./access.js";
import * as U from "./users.js";
import * as I from "./importer.js";
import * as G from "./goals.js";
import { holdingsView } from "./holdings.js";
import * as BG from "./budget.js";
import * as BK from "./backup.js";
import * as Q from "./accounts.js";
import { samplePayload, SAMPLE_SCHEDULE, SAMPLE_PLAN, SAMPLE_BUDGET_PLAN, sampleBudgetTxns } from "./sample.js";
import { validFeed } from "./pricing.js";
import * as S from "./schedules.js";

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; manifest-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; " +
    "form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "strict-transport-security": "max-age=31536000",
};
const MAX_BODY = 16 * 1024, MAX_IMPORT = 4 * 1024 * 1024;

const json = (data, status = 200) => new Response(JSON.stringify(data), { status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });
const text = (body, status) => new Response(body, { status,
  headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });

export default {
  async fetch(req, env, ctx) {
    try { return await handle(req, env); }
    catch (e) { console.error(e && e.stack || e); return json({ error: "server_error" }, 500); }
  },
};

// deps.fetcher lets tests supply Access's signing keys.
export async function handle(req, env, deps = {}) {
  const url = new URL(req.url), path = url.pathname, method = req.method;
  const isApi = path.startsWith("/api/");
  const deny = (status, reason) => {
    console.log(JSON.stringify({ denied: status, reason, path }));
    return isApi ? json({ error: status === 404 ? "not_found" : "forbidden" }, status) : text(status === 404 ? "Not found" : "Not authorized", status);
  };

  if (!["GET", "HEAD", "POST", "PUT", "DELETE"].includes(method)) return deny(405, "method");
  if (!["GET", "HEAD"].includes(method)) {
    const origin = req.headers.get("origin");
    if (!origin || origin !== url.origin || req.headers.get("sec-fetch-site") === "cross-site") return deny(403, "cross_origin");
    if (!(req.headers.get("content-type") || "").startsWith("application/json")) return deny(403, "content_type");
  }

  const who = await identify(req, env, url, deps);
  if (!who.ok) return deny(403, who.reason);
  const role = await U.roleFor(who.email, env);
  if (!role) return deny(403, "no_role");
  const user = { email: who.email, role };

  if (isApi) return api(req, env, url, user);
  if (method !== "GET" && method !== "HEAD") return deny(405, "method");
  const res = await env.ASSETS.fetch(req);
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  out.headers.set("cache-control", /\.(png|svg|ico)$/.test(path) ? "private, max-age=86400" : "private, no-cache");
  return out;
}

async function identify(req, env, url, deps) {
  // Local development only: wrangler dev on localhost with ENV_NAME="local" in .dev.vars.
  if (env.ENV_NAME === "local" && ["localhost", "127.0.0.1"].includes(url.hostname) && env.DEV_USER_EMAIL) {
    return { ok: true, email: U.normEmail(env.DEV_USER_EMAIL) };
  }
  return verifyAccessJwt(tokenFrom(req), env, { fetcher: deps.fetcher || fetch });
}

async function readJson(req, max = MAX_BODY) {
  const raw = await req.text();
  if (raw.length > max) return null;
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

async function api(req, env, url, user) {
  const path = url.pathname, method = req.method;
  if (path === "/api/me" && method === "GET") {
    return json({ email: user.email, role: user.role, canEdit: U.canEdit(user.role), env: env.ENV_NAME || "production" });
  }

  if (path === "/api/accounts" && method === "GET") return json(await Q.listAccounts(env));
  let m = path.match(/^\/api\/accounts\/(\d{1,9})$/);
  if (m && method === "GET") { const d = await Q.accountDetail(env, Number(m[1])); return d ? json(d) : json({ error: "not_found" }, 404); }

  if (path === "/api/import" && method === "POST") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const body = await readJson(req, MAX_IMPORT);
    if (!body) return json({ error: "bad_request", message: "The file was too large or couldn't be read." }, 400);
    const existing = (await env.DB.prepare("SELECT label, provider, account_type FROM accounts").all()).results;
    const v = I.validate(body, existing, new Date().toISOString().slice(0, 10));
    if (v.errors.length) return json({ ok: false, errors: v.errors, warnings: v.warnings }, 422);
    const summary = await I.describe(env, v);
    if (url.searchParams.get("dry") === "1") return json({ ok: true, dry: true, summary, warnings: v.warnings });
    await I.commit(env, v, { source: "upload", by: user.email });
    return json({ ok: true, summary, warnings: v.warnings });
  }

  m = path.match(/^\/api\/snapshots\/(\d{1,9})$/);
  if (m && method === "DELETE") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    return (await Q.deleteSnapshot(env, Number(m[1]))) ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }

  if (path === "/api/pricing" && method === "GET") return json(await Q.pricing(env));
  if (path === "/api/mix" && method === "GET") {
    const scope = url.searchParams.get("scope") || "all";
    if (!/^(all|goal:[\w ()\-]{1,40})$/.test(scope)) return json({ error: "bad_scope" }, 400);
    return json(await Q.mixView(env, scope));
  }
  if (path.startsWith("/api/backup")) {                 // admin only: connect Dropbox for the quarterly backup
    if (user.role !== "admin") return json({ error: "forbidden" }, 403);
    if (path === "/api/backup" && method === "GET") return json(await BK.backupStatus(env));
    if (path === "/api/backup/dropbox/start" && method === "GET") {
      const r = await BK.startConnect(env, url.origin);
      return r.error ? json({ error: "invalid", message: r.error }, 400) : new Response(null, { status: 302, headers: { location: r.location } });
    }
    if (path === "/api/backup/dropbox/callback" && method === "GET") {
      const r = await BK.finishConnect(env, url.origin, url.searchParams.get("code"), url.searchParams.get("state"));
      await r;
      return new Response(null, { status: 302, headers: { location: "/#more" } });   // the Backups card shows the result
    }
    if (path === "/api/backup/dropbox" && method === "DELETE") return json(await BK.disconnect(env));
    return json({ error: "not_found" }, 404);
  }
  if (path.startsWith("/api/budget/")) {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const dateArg = d => (/^\d{4}-\d{2}-\d{2}$/.test(d || "") ? d : today);
    const sp = url.searchParams, edit = U.canEdit(user.role), body = async () => (await readJson(req, MAX_IMPORT)) || {};
    const out = r => r.error ? json({ error: "invalid", message: r.error }, 400) : r.status === 404 ? json({ error: "not_found" }, 404) : json(r);
    if (path === "/api/budget/summary" && method === "GET") return json(await BG.summary(env, dateArg(sp.get("date"))));
    if (path === "/api/budget/period" && method === "GET") {
      const period = sp.get("period");
      if (!["week", "month", "year"].includes(period)) return json({ error: "bad_request" }, 400);
      return json(await BG.periodView(env, period, dateArg(sp.get("date")), today));
    }
    if (path === "/api/budget/transactions" && method === "GET") {
      await BG.ensureSetup(env);
      const q = { start: /^\d{4}-\d{2}-\d{2}$/.test(sp.get("start") || "") ? sp.get("start") : null, end: /^\d{4}-\d{2}-\d{2}$/.test(sp.get("end") || "") ? sp.get("end") : null,
        uncategorized: sp.get("uncategorized") === "1", category: /^\d{1,9}$/.test(sp.get("category") || "") ? sp.get("category") : null,
        search: (sp.get("q") || "").slice(0, 40), sort: sp.get("sort") || "newest" };
      return json({ ...(await BG.listTxns(env, q)), categories: await BG.categories(env) });
    }
    if (path === "/api/budget/sync" && method === "GET") return json(await BG.syncStatus(env));
    if (!edit) return json({ error: "forbidden" }, 403);
    const sa = path.match(/^\/api\/budget\/sync\/accounts\/([\w.:-]{1,120})$/);
    if (sa && method === "PUT") return out(await BG.renameSyncAccount(env, sa[1], await body()));
    if (path === "/api/budget/import" && method === "POST") return out(await BG.importTxns(env, await body(), sp.get("dry") !== "1"));
    if (path === "/api/budget/transactions" && method === "POST") return out(await BG.addManual(env, await body()));
    if (path === "/api/budget/plan" && method === "PUT") return out(await BG.savePlan(env, await body()));
    if (path === "/api/budget/categories" && method === "PUT") return out(await BG.saveCategories(env, (await body()).categories));
    const tm = path.match(/^\/api\/budget\/transactions\/(\d{1,9})$/);
    if (tm && method === "PUT") return out(await BG.updateTxn(env, Number(tm[1]), await body()));
    if (tm && method === "DELETE") return out(await BG.deleteTxn(env, Number(tm[1])));
    return json({ error: "not_found" }, 404);
  }
  if (path === "/api/holdings" && method === "GET") {
    const scope = url.searchParams.get("scope") || "goal:Retirement";
    if (!/^(all|goal:[A-Za-z -]{1,40})$/.test(scope)) return json({ error: "bad_request" }, 400);
    return json(await holdingsView(env, scope));
  }
  if (path === "/api/goals" && method === "GET") return json(await G.goalsData(env));
  m = path.match(/^\/api\/goals\/(retirement|rental|social_security|college)$/);
  if (m && method === "PUT") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const c = G.checkSettings(m[1], (await readJson(req)) || {});
    if (c.error) return json({ error: "invalid", message: c.error }, 400);
    return json({ ok: true, data: await G.saveSettings(env, m[1], c.data) });
  }
  if (path === "/api/scenarios" && method === "POST") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const c = G.checkScenario((await readJson(req)) || {});
    if (c.error) return json({ error: "invalid", message: c.error }, 400);
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM scenarios").first()).n;
    if (n >= 20) return json({ error: "invalid", message: "Up to 20 saved scenarios; delete one first." }, 400);
    await env.DB.prepare("INSERT INTO scenarios (name, data, created_by) VALUES (?, ?, ?)").bind(c.name, JSON.stringify(c.data), user.email).run();
    return json({ ok: true });
  }
  m = path.match(/^\/api\/scenarios\/(\d{1,9})$/);
  if (m && method === "DELETE") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const r = await env.DB.prepare("DELETE FROM scenarios WHERE id = ?").bind(Number(m[1])).run();
    return r.meta && r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (path === "/api/profiles" && method === "POST") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const body = await readJson(req, MAX_IMPORT);
    if (!body) return json({ error: "bad_request", message: "The file was too large or couldn't be read." }, 400);
    const r = await Q.importProfiles(env, body.profiles, url.searchParams.get("dry") !== "1", new Date().toISOString().slice(0, 10));
    return json({ ok: !r.errors.length, ...r }, r.errors.length ? 422 : 200);
  }
  m = path.match(/^\/api\/securities\/(\d{1,9})\/profile$/);
  if (m && method === "PUT") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const c = Q.checkProfile((await readJson(req)) || {});
    if (c.error) return json({ error: "invalid", message: c.error }, 400);
    return (await Q.setProfile(env, Number(m[1]), c.p)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (path === "/api/performance" && method === "GET") {
    const scope = url.searchParams.get("scope");
    if (scope && !/^(all|goal:[\w ()\-]{1,40}|account:\d{1,9})$/.test(scope)) return json({ error: "bad_scope" }, 400);
    return json(await Q.performance(env, url.searchParams.get("period") || "YTD", scope));
  }

  if (path === "/api/contributions" && method === "GET") return json(await S.contributionsView(env));
  if ((path === "/api/contributions" || path.startsWith("/api/contributions/") || path === "/api/schedules" || path.startsWith("/api/schedules/"))
      && method !== "GET" && !U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
  if (path === "/api/contributions" && method === "POST") {
    const c = S.checkFlow((await readJson(req)) || {});
    if (c.error) return json({ error: "invalid", message: c.error }, 400);
    const f = c.f;
    if (!(await env.DB.prepare("SELECT 1 FROM accounts WHERE id = ?").bind(f.account_id).first())) return json({ error: "invalid", message: "Unknown account." }, 400);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cash_flows (account_id, date, type, amount_cents, status, notes) VALUES (?, ?, ?, ?, 'confirmed', ?)
        ON CONFLICT(account_id, date, type, amount_cents) DO UPDATE SET status = 'confirmed', notes = excluded.notes`)
        .bind(f.account_id, f.date, f.type, f.amount_cents, f.notes),
      S.staleFrom(env, f.account_id, f.date)]);
    return json({ ok: true });
  }
  m = path.match(/^\/api\/contributions\/(\d{1,9})$/);
  if (m && (method === "PUT" || method === "DELETE")) {
    const id = Number(m[1]);
    const f = await env.DB.prepare("SELECT id, account_id, date, type, amount_cents FROM cash_flows WHERE id = ?").bind(id).first();
    if (!f) return json({ error: "not_found" }, 404);
    if (method === "DELETE") {
      await env.DB.batch([env.DB.prepare("DELETE FROM cash_flows WHERE id = ?").bind(id), S.staleFrom(env, f.account_id, f.date)]);
      return json({ ok: true });
    }
    const body = (await readJson(req)) || {};
    const amt = body.amount === undefined ? f.amount_cents : Math.round(Number(String(body.amount).replace(/[$,\s]/g, "")) * 100);
    if (!(amt > 0) || amt >= 1e10) return json({ error: "invalid", message: "Enter an amount above zero." }, 400);
    const dup = amt !== f.amount_cents && await env.DB.prepare("SELECT id FROM cash_flows WHERE account_id = ? AND date = ? AND type = ? AND amount_cents = ? AND id <> ?")
      .bind(f.account_id, f.date, f.type, amt, id).first();
    if (dup) await env.DB.prepare("DELETE FROM cash_flows WHERE id = ?").bind(dup.id).run();
    await env.DB.batch([
      env.DB.prepare("UPDATE cash_flows SET amount_cents = ?, status = 'confirmed' WHERE id = ?").bind(amt, id),
      S.staleFrom(env, f.account_id, f.date)]);
    return json({ ok: true });
  }
  if (path === "/api/schedules" && method === "POST") {
    const c = S.checkSchedule((await readJson(req)) || {});
    if (c.error) return json({ error: "invalid", message: c.error }, 400);
    const s = c.s;
    if (!(await env.DB.prepare("SELECT 1 FROM accounts WHERE id = ?").bind(s.account_id).first())) return json({ error: "invalid", message: "Unknown account." }, 400);
    await env.DB.prepare(`INSERT INTO payday_schedules (account_id, frequency, first_date, employee_cents, employer_cents, flow_type, notes, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(s.account_id, s.frequency, s.first_date, s.employee_cents, s.employer_cents, s.flow_type, s.notes, s.active).run();
    return json({ ok: true });
  }
  m = path.match(/^\/api\/schedules\/(\d{1,9})$/);
  if (m && method === "DELETE") {
    const r = await env.DB.prepare("DELETE FROM payday_schedules WHERE id = ?").bind(Number(m[1])).run();
    return r.meta && r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (m && method === "PUT") {
    const c = S.checkSchedule((await readJson(req)) || {});
    if (c.error) return json({ error: "invalid", message: c.error }, 400);
    const s = c.s;
    const r = await env.DB.prepare(`UPDATE payday_schedules SET account_id = ?, frequency = ?, first_date = ?, employee_cents = ?, employer_cents = ?,
      flow_type = ?, notes = ?, active = ? WHERE id = ?`).bind(s.account_id, s.frequency, s.first_date, s.employee_cents, s.employer_cents, s.flow_type, s.notes, s.active, Number(m[1])).run();
    return r.meta && r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  m = path.match(/^\/api\/securities\/(\d{1,9})$/);
  if (m && method === "PUT") {
    if (!U.canEdit(user.role)) return json({ error: "forbidden" }, 403);
    const body = await readJson(req);
    const feed = String((body && body.feed_symbol) || "").trim(), proxy = String((body && body.proxy_ticker) || "").trim().toUpperCase();
    if (!validFeed(feed) || (proxy && !/^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(proxy))) return json({ error: "invalid_feed" }, 400);
    return (await Q.setFeed(env, Number(m[1]), feed, proxy)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }

  if (path === "/api/sample" && method === "POST") {
    if (user.role !== "admin" || (env.ENV_NAME || "production") === "production") return json({ error: "forbidden" }, 403);
    const v = I.validate(samplePayload(), [], "2026-12-31");
    if (v.errors.length) return json({ ok: false, errors: v.errors }, 500);
    await Q.wipeData(env);
    await I.commit(env, v, { source: "sample", by: user.email });
    const sc = SAMPLE_SCHEDULE;
    await env.DB.prepare(`INSERT INTO payday_schedules (account_id, frequency, first_date, employee_cents, employer_cents, notes)
      SELECT id, ?, ?, ?, ?, 'Made-up sample' FROM accounts WHERE label = ?`).bind(sc.frequency, sc.first_date, sc.employee_cents, sc.employer_cents, sc.account).run();
    for (const [section, data] of Object.entries(SAMPLE_PLAN)) await G.saveSettings(env, section, data);
    await BG.ensureSetup(env);
    await BG.savePlan(env, { allowance_cents: SAMPLE_BUDGET_PLAN.allowance_cents });
    await env.DB.batch(Object.entries(SAMPLE_BUDGET_PLAN.monthly).map(([n, c]) => env.DB.prepare("UPDATE budget_categories SET monthly_cents = ? WHERE name = ?").bind(c, n)));
    await env.DB.batch([["sample mortgage", "Mortgage"], ["sample electric", "Electric"], ["sample auto home insurance", "Life insurance"], ["sample wireless", "Cable & internet"],
      ["transfer to sample brokerage", "Savings & investing"], ["sample 529", "529 contributions"], ["sample employer payroll", "Paychecks"],
      ["sample streaming", "Subscriptions"], ["sample kids", "General & misc"]].map(([p, c]) => env.DB.prepare("INSERT OR IGNORE INTO budget_rules (pattern, category_id) SELECT ?, id FROM budget_categories WHERE name = ?").bind(p, c)));
    for (const [account, txns] of sampleBudgetTxns()) await BG.importTxns(env, { account, txns }, true);
    return json({ ok: true, accounts: v.accounts.length, snapshots: v.snapshots.length, contributions: v.flows.length });
  }

  if (path === "/api/users" || path.startsWith("/api/users/")) {
    if (user.role !== "admin") return json({ error: "forbidden" }, 403);
    if (path === "/api/users" && method === "GET") return json({ users: await U.list(env) });

    let email, body;
    if (path === "/api/users" && method === "POST") {
      body = await readJson(req);
      email = U.normEmail(body && body.email);
    } else if (path.startsWith("/api/users/") && (method === "PUT" || method === "DELETE")) {
      try { email = U.normEmail(decodeURIComponent(path.slice("/api/users/".length))); } catch { email = ""; }
      if (method === "PUT") body = await readJson(req);
    } else return json({ error: "not_found" }, 404);

    if (!U.validEmail(email)) return json({ error: "invalid_email" }, 400);
    if (email === U.adminEmail(env)) return json({ error: "admin_is_fixed" }, 400);
    if (method === "DELETE") return (await U.remove(env, email)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
    const role = body && body.role;
    if (!U.GRANTABLE.includes(role)) return json({ error: "invalid_role" }, 400);
    await U.upsert(env, email, role);
    return json({ ok: true, email, role });
  }
  return json({ error: "not_found" }, 404);
}
