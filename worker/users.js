// Roles. The admin is named by the ADMIN_EMAIL secret; everyone else is a row in `users` (editor or viewer).
export const ROLES = ["admin", "editor", "viewer"];
export const GRANTABLE = ["editor", "viewer"];
export const canEdit = role => role === "admin" || role === "editor";

export const normEmail = e => (typeof e === "string" ? e.trim().toLowerCase() : "");
export const validEmail = e => e.length >= 3 && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
export const adminEmail = env => normEmail(env.ADMIN_EMAIL);

export async function roleFor(email, env) {
  email = normEmail(email);
  if (!email) return null;
  const admin = adminEmail(env);
  if (admin && email === admin) return "admin";
  const r = await env.DB.prepare("SELECT role FROM users WHERE email = ?").bind(email).first();
  return r && GRANTABLE.includes(r.role) ? r.role : null;
}

export async function list(env) {
  const { results } = await env.DB.prepare("SELECT email, role, created_at, updated_at FROM users ORDER BY email").all();
  const admin = adminEmail(env);
  return [...(admin ? [{ email: admin, role: "admin", fixed: true }] : []), ...results.filter(u => u.email !== admin)];
}

export async function upsert(env, email, role) {
  await env.DB.prepare(
    "INSERT INTO users (email, role) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET role = excluded.role, " +
    "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')").bind(email, role).run();
}

export async function remove(env, email) {
  const r = await env.DB.prepare("DELETE FROM users WHERE email = ?").bind(email).run();
  return (r.meta && r.meta.changes) || 0;
}
