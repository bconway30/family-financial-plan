// Sets up Cloudflare Access for one environment and gives the worker its Access settings. Idempotent.
//   node scripts/access-setup.mjs preview|production
// Needs env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, ADMIN_EMAIL, SPOUSE_EMAIL (GitHub secrets; never printed).
// Token permissions: Workers Scripts Edit, D1 Edit, Access: Apps and Policies Edit,
//                    Access: Organizations, Identity Providers, and Groups Edit.
// What it does:
//   1. Makes sure the One-time PIN login method exists.
//   2. Creates or updates the reusable policy "Family Financial Plan - household": allow exactly the two emails.
//   3. Creates or updates the Access application for the worker's workers.dev address with that policy.
//   4. Saves ACCESS_TEAM_DOMAIN, ACCESS_AUD and ADMIN_EMAIL as worker secrets.
//   5. Adds the spouse to the app's users table as a viewer if she isn't there yet (never changes an existing role).
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const target = process.argv[2];
const T = {
  preview: { worker: "family-financial-plan-preview", db: "ffp-db-preview", envFlag: ["--env", "preview"], label: "Family Financial Plan (preview)" },
  production: { worker: "family-financial-plan", db: "ffp-db", envFlag: ["--env", ""], label: "Family Financial Plan" },
}[target];
if (!T) die("usage: node scripts/access-setup.mjs preview|production");

const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
const email = v => String(v || "").trim().toLowerCase();
const ADMIN = email(process.env.ADMIN_EMAIL), SPOUSE = email(process.env.SPOUSE_EMAIL);
const okEmail = e => /^[^\s@'"\\;]+@[^\s@'"\\;]+\.[^\s@'"\\;]+$/.test(e) && e.length <= 200;
if (!token || !account) die("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required.");
if (!okEmail(ADMIN)) die("ADMIN_EMAIL secret is missing or not an email address.");
if (SPOUSE && !okEmail(SPOUSE)) die("SPOUSE_EMAIL secret is not an email address.");
const people = [ADMIN, ...(SPOUSE && SPOUSE !== ADMIN ? [SPOUSE] : [])];
const POLICY_NAME = "Family Financial Plan - household", SESSION = "720h";

function die(msg) { console.error("✘ " + msg); process.exit(1); }

async function cf(method, path, body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) {
    const errs = (j.errors || []).map(e => `${e.code}: ${e.message}`).join("; ") || r.status;
    const hint = r.status === 403 || /auth/i.test(errs) ? " (check the API token's Access permissions)" : "";
    throw new Error(`${method} ${path} failed: ${errs}${hint}`);
  }
  return j.result;
}

const coversHost = (app, host) => app.domain === host || (app.self_hosted_domains || []).includes(host) ||
  (app.destinations || []).some(d => d.uri === host || d.uri === host + "/");

async function main() {
  const org = await cf("GET", "/access/organizations").catch(e => die("Zero Trust isn't set up on this account yet, or the token can't read it. " + e.message));
  const team = org.auth_domain;
  if (!team || !team.endsWith(".cloudflareaccess.com")) die("Couldn't read the Zero Trust team domain.");
  const { subdomain } = await cf("GET", "/workers/subdomain");
  const host = `${T.worker}.${subdomain}.workers.dev`;
  console.log(`Team: ${team}\nAddress: ${host}`);

  // 1. One-time PIN login
  const idps = await cf("GET", "/access/identity_providers");
  if (!idps.some(i => i.type === "onetimepin")) {
    await cf("POST", "/access/identity_providers", { name: "One-time PIN", type: "onetimepin", config: {} });
    console.log("✓ Added the One-time PIN login method");
  } else console.log("✓ One-time PIN login method present");

  // 2. Reusable policy: exactly these emails
  const policyBody = { name: POLICY_NAME, decision: "allow", include: people.map(e => ({ email: { email: e } })), session_duration: SESSION };
  const policies = await cf("GET", "/access/policies");
  let policy = policies.find(p => p.name === POLICY_NAME);
  policy = policy ? await cf("PUT", `/access/policies/${policy.id}`, policyBody) : await cf("POST", "/access/policies", policyBody);
  console.log(`✓ Policy "${POLICY_NAME}" allows ${people.length} email(s)`);

  // 3. Application for the worker's address
  const appBody = { name: T.label, type: "self_hosted", domain: host, destinations: [{ type: "public", uri: host }],
    session_duration: SESSION, app_launcher_visible: false, policies: [{ id: policy.id, precedence: 1 }] };
  const apps = await cf("GET", "/access/apps");
  const matches = apps.filter(a => coversHost(a, host));
  for (const a of matches) console.log(`  existing app on this address: "${a.name}" (type ${a.type})`);
  let app;
  if (matches.length) app = await cf("PUT", `/access/apps/${matches[0].id}`, appBody);
  else app = await cf("POST", "/access/apps", appBody);
  if (!app.aud) die("The Access app has no audience tag.");
  console.log(`✓ Access app "${T.label}" protects ${host}`);

  // 4. Worker secrets (temp file, deleted right after)
  const dir = mkdtempSync(join(tmpdir(), "ffp-"));
  const file = join(dir, "secrets.json");
  try {
    writeFileSync(file, JSON.stringify({ ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: app.aud, ADMIN_EMAIL: ADMIN }), { mode: 0o600 });
    execFileSync("npx", ["-y", "wrangler@4", "secret", "bulk", file, ...T.envFlag], { stdio: ["ignore", "ignore", "inherit"] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  console.log("✓ Worker secrets set: ACCESS_TEAM_DOMAIN, ACCESS_AUD, ADMIN_EMAIL");

  // 5. Spouse as viewer (only if not already listed)
  if (SPOUSE && SPOUSE !== ADMIN) {
    execFileSync("npx", ["-y", "wrangler@4", "d1", "execute", T.db, "--remote", ...T.envFlag, "--command",
      `INSERT INTO users (email, role) VALUES ('${SPOUSE}', 'viewer') ON CONFLICT(email) DO NOTHING`],
      { stdio: ["ignore", "ignore", "inherit"] });
    console.log("✓ Spouse listed in the app (viewer unless already changed)");
  }
  console.log(`\nDone. Test in a private window: https://${host}`);
}
main().catch(e => die(e.message));
