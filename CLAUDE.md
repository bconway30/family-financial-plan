# Family Financial Plan: standing instructions for Claude

A private, read-only web app that values the family's retirement, brokerage and 529 accounts daily.
The design spec is a separate document the owner keeps; `docs/` holds the operational notes.

## Hard rules
- **No real financial data in Git, ever**: no positions, balances, account numbers, provider exports or
  screenshots of them. Tests, fixtures and the preview site use made-up data only.
- **Never ask the owner to paste an API key, token or real account data into the chat.** The owner enters
  secrets in Cloudflare (Worker secrets) and GitHub (repo secrets) themselves.
- **Read-only**: nothing in the app may move money, connect with write access to a provider, or store a
  provider login.
- **Store only what the views need**: no account numbers, logins, raw uploaded files, employer names,
  children's names or birthdates.
- Real data goes in only on production, only after Cloudflare Access is on and tested from a signed-out browser.

## How we work
- One small step per branch and pull request; test on the preview site; **ask the owner before merging**.
- Run `npm test` before every commit; it must pass.
- Schema changes are new numbered files in `migrations/`; never edit an applied one.
- Secrets live only in Worker secrets (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ADMIN_EMAIL`, later `PRICE_API_KEY`).
  Local values go in `.dev.vars`, which is git-ignored.
- The worker fails closed: no valid Access token, no configured Access settings, or no role → 403.
- `bconway30/Course-Factory` is reference only: never change it, never read its `.dev.vars` or anything
  under `ee-ai-hardware`.
- Keep the chat efficient: short answers, batched questions, no long code in chat.
