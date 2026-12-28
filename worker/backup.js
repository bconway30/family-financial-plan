// Dropbox backup: connect once (OAuth, app-folder access), then the quarterly job (scripts/backup.mjs) uploads a workbook.
// The refresh token is stored only encrypted, with a key derived from DROPBOX_APP_SECRET (a Worker and GitHub secret).
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function keyFor(appSecret) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("ffp-dropbox-v1|" + appSecret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function seal(text, appSecret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return "v1:" + b64(iv) + ":" + b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(appSecret), enc.encode(text)));
}
export async function unseal(s, appSecret) {
  const [v, iv, ct] = String(s).split(":");
  if (v !== "v1") throw new Error("Unknown sealed format.");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await keyFor(appSecret), unb64(ct)));
}
const get = async (env, key) => { const r = await env.DB.prepare("SELECT data FROM backup_state WHERE key = ?").bind(key).first(); return r ? JSON.parse(r.data) : null; };
const put = (env, key, data) => env.DB.prepare("INSERT INTO backup_state (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data").bind(key, JSON.stringify(data)).run();

export async function backupStatus(env) {
  const s = (await get(env, "dropbox")) || {};
  return { configured: !!(env.DROPBOX_APP_KEY && env.DROPBOX_APP_SECRET), connected: !!s.refresh, account: s.account || null,
    last_run: s.last_run || null, last_status: s.last_status || "never", last_file: s.last_file || null, error: s.error || null };
}

const redirectUri = origin => origin + "/api/backup/dropbox/callback";
export async function startConnect(env, origin) {
  if (!env.DROPBOX_APP_KEY || !env.DROPBOX_APP_SECRET) return { error: "Dropbox isn't configured yet (app key and secret missing)." };
  const state = b64(crypto.getRandomValues(new Uint8Array(18))).replace(/[+/=]/g, "");
  await put(env, "dropbox_oauth", { state, expires: Date.now() + 10 * 60e3 });
  const u = new URL("https://www.dropbox.com/oauth2/authorize");
  u.search = new URLSearchParams({ client_id: env.DROPBOX_APP_KEY, response_type: "code", token_access_type: "offline", redirect_uri: redirectUri(origin), state }).toString();
  return { location: u.toString() };
}
export async function finishConnect(env, origin, code, state, fetcher = fetch) {
  const o = await get(env, "dropbox_oauth");
  await env.DB.prepare("DELETE FROM backup_state WHERE key = 'dropbox_oauth'").run();
  const fail = async msg => { const cur = (await get(env, "dropbox")) || {}; await put(env, "dropbox", { ...cur, error: msg }); return { error: msg }; };
  if (!o || !state || o.state !== state || Date.now() > o.expires) return fail("That Dropbox sign-in link expired or didn't match. Try Connect Dropbox again.");
  if (!code) return fail("Dropbox didn't send an approval (was Allow tapped?). Try Connect Dropbox again.");
  const r = await fetcher("https://api.dropboxapi.com/oauth2/token", { method: "POST",
    headers: { authorization: "Basic " + btoa(env.DROPBOX_APP_KEY + ":" + env.DROPBOX_APP_SECRET), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, grant_type: "authorization_code", redirect_uri: redirectUri(origin) }).toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.refresh_token) return fail("Dropbox didn't accept the approval. Try Connect Dropbox again.");
  const cur = (await get(env, "dropbox")) || {};
  await put(env, "dropbox", { ...cur, refresh: await seal(j.refresh_token, env.DROPBOX_APP_SECRET), error: null });
  return { ok: true };
}
export async function disconnect(env) {
  await env.DB.prepare("DELETE FROM backup_state").run();
  return { ok: true };
}
