# Deploys

- **Production:** Cloudflare's Git build deploys `main` automatically (Workers & Pages → family-financial-plan → Settings → Builds).
  If the Settings page says the project is disconnected from Git, reconnect it there and make sure Cloudflare's GitHub app
  can see this repo. Check that new deploys show as Git builds, not "Manually deployed".
- **Preview:** `.github/workflows/setup.yml` deploys every non-main branch push to the preview worker.
