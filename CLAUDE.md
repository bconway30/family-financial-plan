# Family Financial Plan: standing instructions for Claude

A private, read-only web app that values the family's retirement, brokerage and 529 accounts daily.
The design spec is a separate document the owner keeps; `docs/` holds the operational notes.

## Hard rules
- **No real financial data in Git, ever**: no positions, balances, account numbers, provider exports or
  screenshots of them. Tests, fixtures and the preview site use made-up data only.
- **Never ask the owner to paste an API key, token or real account data into the chat.** The owner enters
  secrets in Cloudflare (Worker secrets) and GitHub (repo secrets) themselves.
- **Read-only**: nothing in the app may move money, connect with write access to a provider, or store a
  provider login. One exception, agreed with the owner: the Budget's bank sync uses SimpleFIN Bridge, which is read-only.
  Its access URL (a read-only credential) is stored in D1 only encrypted (AES-GCM) with a key derived from the
  `SIMPLEFIN_SETUP_TOKEN` GitHub secret. Synced transactions keep only date, description, amount and your account label.
  Sync runs on production only.
- **Backups**: a quarterly workbook of production data goes to the owner's own Dropbox (app-folder access, add-only use).
  The Dropbox refresh token is stored in D1 only encrypted with a key derived from `DROPBOX_APP_SECRET`. Backups leave out
  credentials, sign-in emails and rebuildable data.
- **Store only what the views need**: no account numbers, logins, raw uploaded files, employer names,
  children's names or birthdates.
- Real data goes in only on production, only after Cloudflare Access is on and tested from a signed-out browser.

## How we work
- One small step per branch and pull request; test on the preview site; **ask the owner before merging**.
- Run `npm test` before every commit; it must pass.
- Schema changes are new numbered files in `migrations/`; never edit an applied one.
- Secrets live only in Worker secrets (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ADMIN_EMAIL`) and GitHub repo secrets
  (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ADMIN_EMAIL`, `SPOUSE_EMAIL`, `TIINGO_API_KEY`, `SIMPLEFIN_SETUP_TOKEN`, `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`); the setup workflow's "dropbox" option copies the Dropbox
  pair to the production worker. Local values go in `.dev.vars`, which is git-ignored.
- Prices: `scripts/nightly.mjs`, run by `.github/workflows/nightly.yml` (GitHub Actions, not a Worker cron: the free Worker
  CPU limit is too small). It sends only ticker symbols / fund ids out. Tiingo's free plan is personal use only.
- The worker fails closed: no valid Access token, no configured Access settings, or no role → 403.
- `bconway30/Course-Factory` is reference only: never change it, never read its `.dev.vars` or anything
  under `ee-ai-hardware`.
- Keep the chat efficient: short answers, batched questions, no long code in chat.
