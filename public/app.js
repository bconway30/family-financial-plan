// App shell: tab switching, who's signed in, and (for the admin) the People list.
"use strict";
const $ = s => document.querySelector(s);
const TITLES = { dashboard: "Dashboard", accounts: "Accounts", goals: "Goals", more: "More" };
let me = null;

async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: "same-origin", ...opts,
    headers: { ...(opts.body ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "HTTP " + r.status);
  return data;
}

function show(view) {
  if (!TITLES[view]) view = "dashboard";
  document.querySelectorAll(".view").forEach(v => { v.hidden = v.id !== "view-" + view; });
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === view));
  $("#title").textContent = TITLES[view];
  if (location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
  if (view === "more" && me && me.role === "admin") loadUsers();
}

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  kids.forEach(k => n.append(k));
  return n;
}

async function loadUsers() {
  const list = $("#userList"), msg = $("#usersMsg");
  try {
    const { users } = await api("/api/users");
    list.replaceChildren(...users.map(u => {
      const li = el("li", {}, el("span", { className: "who", textContent: u.email }));
      if (u.fixed) { li.append(el("span", { className: "muted", textContent: "Admin" })); return li; }
      const sel = el("select", { ariaLabel: "Role for " + u.email },
        el("option", { value: "viewer", textContent: "Viewer" }), el("option", { value: "editor", textContent: "Editor" }));
      sel.value = u.role;
      sel.onchange = async () => {
        try { await api("/api/users/" + encodeURIComponent(u.email), { method: "PUT", body: JSON.stringify({ role: sel.value }) });
          msg.textContent = u.email + " is now " + sel.value + "."; }
        catch (e) { msg.textContent = "Couldn't change role (" + e.message + ")."; loadUsers(); }
      };
      const rm = el("button", { className: "link", type: "button", textContent: "Remove" });
      rm.onclick = async () => {
        if (!confirm("Remove " + u.email + "? They lose access to the app.")) return;
        try { await api("/api/users/" + encodeURIComponent(u.email), { method: "DELETE" }); msg.textContent = "Removed."; loadUsers(); }
        catch (e) { msg.textContent = "Couldn't remove (" + e.message + ")."; }
      };
      li.append(sel, rm);
      return li;
    }));
  } catch (e) { msg.textContent = "Couldn't load people (" + e.message + ")."; }
}

async function init() {
  document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => show(b.dataset.view)));
  $("#addUser").addEventListener("submit", async ev => {
    ev.preventDefault();
    const email = $("#newEmail").value.trim(), role = $("#newRole").value;
    try { await api("/api/users", { method: "POST", body: JSON.stringify({ email, role }) });
      $("#newEmail").value = ""; $("#usersMsg").textContent = "Added " + email + " as " + role + "."; loadUsers(); }
    catch (e) { $("#usersMsg").textContent = "Couldn't add (" + e.message + ")."; }
  });
  try {
    me = await api("/api/me");
    $("#meEmail").textContent = me.email;
    $("#meRole").textContent = me.role[0].toUpperCase() + me.role.slice(1);
    $("#usersCard").hidden = me.role !== "admin";
    if (me.env !== "production") { $("#envBadge").textContent = me.env; $("#envBadge").hidden = false; }
  } catch (e) { $("#meEmail").textContent = "Couldn't confirm sign-in. Reload the page."; }
  show(location.hash.slice(1));
}
init();
