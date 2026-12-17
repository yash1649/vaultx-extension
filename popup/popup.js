// VaultX popup. All secrets stay in the service worker; this page only asks it to do things.
const $app = document.getElementById("app");
const send = (m) => chrome.runtime.sendMessage(m);

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") n.className = v;
    else if (k === "value") n.value = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(kid));
  return n;
}

let toastTimer;
function toast(text, isError = false) {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast" + (isError ? " err" : ""), role: "status" }, text);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), isError ? 4000 : 2200);
}

const S = { tab: null, entries: [], matches: [], lockedFolders: [], q: "", sel: 0, settings: {} };

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && /^https?:/.test(tab.url || "") ? { id: tab.id, url: tab.url, host: new URL(tab.url).hostname.replace(/^www\./, "") } : null;
}

async function start() {
  S.settings = await send({ type: "getSettings" });
  const st = await send({ type: "status" });
  if (st.unlocked) return vaultScreen();
  loginScreen(st.lastEmail);
}

// ---------- login ----------
function loginScreen(email = "") {
  const err = h("p", { class: "error", role: "alert", hidden: true });
  const emailIn = h("input", { type: "email", value: email, autocomplete: "username", required: true, placeholder: "you@example.com" });
  const pwIn = h("input", { type: "password", autocomplete: "current-password", required: true, class: "no-native-reveal" });
  const btn = h("button", { class: "primary", type: "submit" }, "Unlock");
  const form = h("form", { class: "login", onsubmit: async (e) => {
    e.preventDefault();
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = "Unlocking…";
    const r = await send({ type: "login", email: emailIn.value, password: pwIn.value });
    if (r?.error) {
      err.textContent = r.error;
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = "Unlock";
      pwIn.select();
      return;
    }
    vaultScreen();
  } },
    h("img", { class: "logo", src: "../icons/icon128.png", alt: "" }),
    h("h1", {}, "VaultX"),
    h("p", { class: "muted" }, "Unlock your vault. Your master password never leaves this device."),
    h("label", {}, "Email", emailIn),
    h("label", {}, "Master password", pwIn),
    err, btn,
    h("p", { class: "muted", style: "margin-top:16px" },
      "No account yet? ",
      h("button", { type: "button", class: "link", onclick: () => chrome.tabs.create({ url: S.settings.webUrl }) }, "Create one in the VaultX app"),
      " · ",
      h("button", { type: "button", class: "link", onclick: () => chrome.runtime.openOptionsPage() }, "Server settings"))
  );
  $app.replaceChildren(form);
  (email ? pwIn : emailIn).focus();
}

// ---------- vault ----------
const lc = (s) => (s || "").toLowerCase();
const matchesQuery = (e, q) => !q || [e.site, e.label, e.username, e.url].some((f) => lc(f).includes(q));

function visibleRows() {
  const q = lc(S.q.trim());
  const matchIds = new Set(S.matches.map((m) => m.id));
  const byId = new Map(S.entries.map((e) => [e.id, e]));
  if (!q) {
    const mine = S.matches.map((m) => byId.get(m.id) || m).map((e) => ({ ...e, isMatch: true }));
    const rest = S.entries.filter((e) => !matchIds.has(e.id)).map((e) => ({ ...e, isMatch: false }));
    return { sections: [["This site", mine], ["All logins", rest]].filter(([, rows]) => rows.length) };
  }
  const rows = S.entries.filter((e) => matchesQuery(e, q)).map((e) => ({ ...e, isMatch: matchIds.has(e.id) }));
  rows.sort((a, b) => Number(b.isMatch) - Number(a.isMatch));
  return { sections: rows.length ? [["Results", rows]] : [] };
}

async function vaultScreen(refresh = false) {
  S.tab = await activeTab();
  const [list, m] = await Promise.all([send({ type: "list", refresh }), S.tab ? send({ type: "matches", url: S.tab.url }) : { matches: [] }]);
  if (list?.error) return loginScreen();
  S.entries = list.entries;
  S.lockedFolders = list.lockedFolders;
  S.matches = m?.matches || [];
  S.q = "";
  S.sel = 0;

  const search = h("input", { type: "search", placeholder: "Search logins", "aria-label": "Search logins", autocomplete: "off",
    oninput: (e) => { S.q = e.target.value; S.sel = 0; renderList(); },
    onkeydown: (e) => {
      const n = flat.length;
      if (e.key === "ArrowDown") { e.preventDefault(); S.sel = Math.min(S.sel + 1, n - 1); renderList(true); }
      else if (e.key === "ArrowUp") { e.preventDefault(); S.sel = Math.max(S.sel - 1, 0); renderList(true); }
      else if (e.key === "Enter" && flat[S.sel]) { e.preventDefault(); primary(flat[S.sel]); }
    } });
  const listEl = h("div", { class: "list", role: "listbox" });
  let flat = [];

  function renderList(keepScroll) {
    const { sections } = visibleRows();
    flat = sections.flatMap(([, rows]) => rows);
    S.sel = Math.max(0, Math.min(S.sel, flat.length - 1));
    const out = [];
    let i = 0;
    for (const [title, rows] of sections) {
      out.push(h("div", { class: "section" }, title));
      for (const e of rows) out.push(rowEl(e, i++));
    }
    if (!flat.length) {
      out.push(h("div", { class: "empty" }, S.entries.length ? "No logins match your search." : "No logins yet. Add one with + or in the VaultX app."));
    }
    if (!S.q && S.lockedFolders.length) {
      out.push(h("div", { class: "section" }, "Locked folders"));
      for (const f of S.lockedFolders)
        out.push(h("div", { class: "row" }, h("div", { class: "avatar" }, "🔒"), h("div", { class: "meta" }, h("strong", {}, f.name), h("span", {}, f.path)),
          h("div", { class: "acts" }, h("button", { class: "ghost", onclick: () => unlockFolder(f) }, "Unlock"))));
    }
    listEl.replaceChildren(...out);
    if (keepScroll) listEl.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
  }

  function rowEl(e, i) {
    const canUseHere = S.tab && !e.isMatch;
    return h("div", { class: "row" + (i === S.sel ? " sel" : ""), role: "option", onclick: () => primary(e), onmouseenter: () => {} },
      h("div", { class: "avatar" }, (e.site || "?")[0].toUpperCase()),
      h("div", { class: "meta" },
        h("strong", {}, [e.site, e.label].filter(Boolean).join(" · "), e.locked ? h("span", { class: "badge" }, "extra lock") : null),
        h("span", {}, e.username || (e.locked ? "Locked" : "(no username)"))),
      h("div", { class: "acts" },
        e.isMatch && S.tab ? h("button", { class: "primary", title: "Fill this page", onclick: (ev) => { ev.stopPropagation(); fill(e); } }, "Fill") : null,
        canUseHere ? h("button", { class: "ghost", title: "Remember this site for this login, then fill", onclick: (ev) => { ev.stopPropagation(); useHere(e); } }, "Use here") : null,
        !e.locked ? h("button", { class: "ghost", title: "Copy username", onclick: (ev) => { ev.stopPropagation(); copy(e, "username"); } }, "User") : null,
        h("button", { class: "ghost", title: "Copy password", onclick: (ev) => { ev.stopPropagation(); copy(e, "password"); } }, "Pass")));
  }

  const primary = (e) => (e.isMatch && S.tab ? fill(e) : copy(e, "password"));

  $app.replaceChildren(
    h("div", { class: "top" },
      h("div", { class: "brand" }, h("img", { src: "../icons/icon32.png", alt: "" }), "VaultX"),
      h("button", { class: "iconbtn", title: "Add a login", "aria-label": "Add a login", onclick: () => addScreen() }, "＋"),
      h("button", { class: "iconbtn", title: "Password generator", "aria-label": "Password generator", onclick: () => generatorScreen() }, "✦"),
      h("button", { class: "iconbtn", title: "Settings", "aria-label": "Settings", onclick: () => chrome.runtime.openOptionsPage() }, "⚙"),
      h("button", { class: "iconbtn", title: "Lock now", "aria-label": "Lock now", onclick: async () => { await send({ type: "lock" }); loginScreen(); } }, "🔒")),
    h("div", { class: "search" }, search),
    listEl,
    h("div", { class: "foot" },
      h("span", { class: "muted" }, S.tab ? S.tab.host : "No web page open"),
      h("button", { class: "link", onclick: () => chrome.tabs.create({ url: S.settings.webUrl }) }, "Open VaultX")));
  renderList();
  search.focus();

  // ----- actions -----
  async function withExtra(e, call) {
    let extra;
    for (;;) {
      const r = await call(extra);
      if (r?.needExtra) {
        extra = await askExtra(e);
        if (extra == null) return null;
        continue;
      }
      return r;
    }
  }
  async function fill(e) {
    const r = await withExtra(e, (extraPw) => send({ type: "fillTab", id: e.id, tabId: S.tab.id, extraPw }));
    if (!r) return;
    if (r.error) return toast(r.error, true);
    window.close();
  }
  async function useHere(e) {
    const r = await send({ type: "link", id: e.id, tabId: S.tab.id });
    if (r?.error) return toast(r.error, true);
    const ok = await send({ type: "list", refresh: true });
    S.entries = ok.entries;
    const m = await send({ type: "matches", url: S.tab.url });
    S.matches = m.matches || [];
    const again = S.matches.find((x) => x.id === e.id);
    if (again) fill({ ...e, ...again, isMatch: true });
    else renderList();
  }
  async function copy(e, field) {
    const r = await withExtra(e, (extraPw) => send({ type: "credentials", id: e.id, field, extraPw }));
    if (!r) return;
    if (r.error) return toast(r.error, true);
    await navigator.clipboard.writeText(r.value);
    if (field === "password") {
      send({ type: "clipboardCopied" });
      const s = S.settings.clipboardClearSec;
      toast(s ? `Password copied. Clears in ${s}s.` : "Password copied.");
    } else toast("Username copied.");
  }
  async function unlockFolder(f) {
    const pw = await askExtra({ site: f.name }, `Extra password for the folder “${f.name}”`);
    if (pw == null) return;
    const r = await send({ type: "unlockFolder", id: f.id, pw });
    if (r?.error) return toast(r.error, true);
    toast("Folder unlocked for this session.");
    vaultScreen(true);
  }
}

function askExtra(e, title) {
  return new Promise((resolve) => {
    const input = h("input", { type: "password", autocomplete: "off", "aria-label": "Extra password", class: "no-native-reveal" });
    const close = (v) => { overlay.remove(); resolve(v); };
    const overlay = h("div", { class: "overlay" },
      h("form", { class: "dialog", onsubmit: (ev) => { ev.preventDefault(); close(input.value || null); } },
        h("h3", {}, title || `Extra password for ${e.site}`),
        h("p", { class: "muted" }, "This item has its own lock."),
        h("label", {}, input),
        h("div", { class: "btns" }, h("button", { class: "primary", type: "submit" }, "Continue"), h("button", { class: "ghost", type: "button", onclick: () => close(null) }, "Cancel"))));
    overlay.addEventListener("keydown", (ev) => { if (ev.key === "Escape") close(null); });
    document.body.append(overlay);
    input.focus();
  });
}

// ---------- add ----------
async function addScreen() {
  const tab = S.tab;
  const g = await send({ type: "generate" });
  const site = h("input", { value: tab ? tab.host.split(".").slice(-2, -1)[0].replace(/^./, (c) => c.toUpperCase()) : "", required: true, placeholder: "e.g. GitHub" });
  const url = h("input", { value: tab ? new URL(tab.url).origin : "", placeholder: "https://example.com" });
  const user = h("input", { autocomplete: "off", placeholder: "Username or email" });
  const pw = h("input", { type: "password", value: g.password, autocomplete: "off", required: true, class: "no-native-reveal" });
  const show = h("button", { type: "button", class: "ghost", onclick: () => { pw.type = pw.type === "password" ? "text" : "password"; show.textContent = pw.type === "password" ? "Show" : "Hide"; } }, "Show");
  const regen = h("button", { type: "button", class: "ghost", title: "Generate a new password", onclick: async () => { pw.value = (await send({ type: "generate" })).password; } }, "New");
  const save = h("button", { class: "primary", type: "submit" }, "Save to VaultX");
  $app.replaceChildren(
    h("div", { class: "top" }, h("button", { class: "iconbtn", "aria-label": "Back", onclick: () => vaultScreen() }, "←"), h("div", { class: "brand" }, "Add a login")),
    h("form", { class: "panel", onsubmit: async (e) => {
      e.preventDefault();
      save.disabled = true;
      let u = url.value.trim();
      try { u = u ? new URL(/^[a-z]+:/i.test(u) ? u : "https://" + u).origin : ""; } catch { u = ""; }
      const r = await send({ type: "add", site: site.value, url: u, username: user.value, password: pw.value });
      if (r?.error) { save.disabled = false; return toast(r.error, true); }
      await vaultScreen(true);
      toast("Saved to VaultX.");
    } },
      h("label", {}, "Site name", site), h("label", {}, "Website address (optional)", url), h("label", {}, "Username", user),
      h("label", {}, "Password", h("div", { class: "pwbox" }, pw, show, regen)),
      h("p", { class: "muted" }, "Saved in your Home folder, encrypted here before it's uploaded."), save));
  (site.value ? user : site).focus();
}

// ---------- generator ----------
async function generatorScreen() {
  const s = S.settings;
  const opts = { length: s.genLength || 20, lower: true, upper: true, digits: true, symbols: s.genSymbols !== false };
  const out = h("div", { class: "gen", "aria-live": "polite" });
  const regen = async () => { out.textContent = (await send({ type: "generate", opts })).password; };
  const len = h("input", { type: "range", min: 8, max: 64, value: opts.length, oninput: (e) => { opts.length = Number(e.target.value); lenLabel.textContent = opts.length; regen(); } });
  const lenLabel = h("strong", {}, String(opts.length));
  const check = (key, text) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: opts[key], onchange: (e) => { opts[key] = e.target.checked; regen(); } }), text);
  $app.replaceChildren(
    h("div", { class: "top" }, h("button", { class: "iconbtn", "aria-label": "Back", onclick: () => vaultScreen() }, "←"), h("div", { class: "brand" }, "Password generator")),
    h("div", { class: "panel" }, out,
      h("label", {}, h("span", {}, "Length: ", lenLabel), len),
      h("div", { class: "checks" }, check("lower", "a–z"), check("upper", "A–Z"), check("digits", "0–9"), check("symbols", "Symbols")),
      h("div", { class: "btns" },
        h("button", { class: "primary", onclick: async () => { await navigator.clipboard.writeText(out.textContent); send({ type: "clipboardCopied" }); toast("Copied."); } }, "Copy"),
        h("button", { class: "ghost", onclick: regen }, "Regenerate"))));
  regen();
}

start();
