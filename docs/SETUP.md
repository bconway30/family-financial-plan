# Owner setup (Cloudflare dashboard)

The worker refuses everything (403) until Cloudflare Access is on **and** its three secrets are set.
Do the preview worker first; production is the same steps on `family-financial-plan` once `main` is deployed.
Cloudflare's screens change; if a label differs, look for the nearest match.

## 1. Zero Trust (once per account)
1. Open https://one.dash.cloudflare.com and pick your account.
2. If asked, choose a team name (this becomes `<team>.cloudflareaccess.com`) and the **Free** plan.

## 2. Protect the worker
1. https://dash.cloudflare.com → **Workers & Pages** → `family-financial-plan-preview`.
2. **Access** tab → **Protect this Worker behind Access** → **All traffic**.
3. Authentication policy: **Cloudflare account** for now → **Apply Access**.
4. Allow the spouse too: Zero Trust → **Access** → **Applications** → open the new app → **Policies** →
   edit the policy so **Include** is **Emails**: your email and your spouse's. Login method: **One-time PIN**
   (or Google). Session duration: up to 1 month.
5. On the same app, copy the **Application Audience (AUD) Tag**.
6. Note your team domain: Zero Trust → **Settings** (it reads `<team>.cloudflareaccess.com`).

## 3. Worker secrets (never in Git or chat)
**Workers & Pages** → `family-financial-plan-preview` → **Settings** → **Variables and Secrets** → **Add**,
type **Secret**, one each:

| Name | Value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | the AUD tag from step 2.5 |
| `ADMIN_EMAIL` | your sign-in email (you become the admin) |

## 4. Check the lock
1. In a private/incognito window, open the preview URL: you should get Cloudflare's sign-in page.
2. Sign in with your email: the app opens; **More** shows Role: Admin.
3. In **More → People**, add your spouse as **Viewer**; on her phone she signs in and sees Role: Viewer.

## 5. Production (after the Phase 1 merge)
1. **Workers & Pages** → **Create** → **Import a repository** → `family-financial-plan`, branch `main`,
   deploy command `npx wrangler deploy` (no build command). This is Cloudflare's Git build, like Course Factory.
2. Repeat steps 2–4 on `family-financial-plan`.
3. Add to Home Screen: open the production URL in Safari → Share → **Add to Home Screen**.
