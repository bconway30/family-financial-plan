# Family Financial Plan

A private, phone-first web app for keeping an eye on the family's retirement, brokerage and 529 accounts.
Read-only: nothing in it can move money.

- Hosting: Cloudflare Workers (static app + API) with a D1 database; production deploys from `main`.
- Sign-in: Cloudflare Access in front of the site; the worker checks the Access token on every request.
- Design: see the design spec (kept outside the repo) and `docs/`.
- Data: no account data, keys or secrets in Git. Tests and the preview site use made-up data only.

## Layout
- `worker/` — the Cloudflare Worker: Access check, roles, API, static files.
- `public/` — the app shell (HTML, CSS, JS, Home Screen manifest and icons).
- `migrations/` — D1 schema, numbered; never edit an applied file.
- `tests/` — `npm test` (Node 22, no dependencies).
- `.github/workflows/` — setup (databases, migrations, preview deploy) and checks.

## Develop locally
```
npm test
npx wrangler@4 d1 migrations apply ffp-db --local
printf 'ENV_NAME="local"\nDEV_USER_EMAIL="owner@example.com"\nADMIN_EMAIL="owner@example.com"\n' > .dev.vars
npx wrangler@4 dev --local      # open http://localhost:8787
```
The local sign-in bypass works only when `ENV_NAME` is `local` and the request is to localhost.
