// VaultX content script: inline icon + menu on login fields, fill, "save this password?" prompt.
// It never holds a password until you ask for a fill, and only ever receives logins for the current site.
(() => {
  "use strict";
  if (window.top !== window.self || window.__vaultxContent) return;
  window.__vaultxContent = true;

  const SHADOW = window.__vaultxTestMode ? "open" : "closed"; // closed: the page's own scripts can't reach into our UI
  const secure = location.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const LOGO =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#8839ef"/><path d="M6.5 7.5 12 17l5.5-9.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    );
  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
    .icon{width:22px;height:22px;padding:0;border:0;border-radius:6px;background:none;cursor:pointer;opacity:.9}
    .icon:hover{opacity:1;transform:scale(1.08)}
    .icon img{width:22px;height:22px;display:block}
    .menu{position:fixed;min-width:260px;max-width:360px;max-height:320px;overflow:auto;background:#fff;color:#1f2330;border:1px solid #d0d3de;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.22);padding:6px;font-size:13px}
    .head{display:flex;align-items:center;gap:6px;padding:4px 8px 6px;font-size:11px;font-weight:700;letter-spacing:.06em;color:#7c3aed}
    .head img{width:14px;height:14px}
    .item{display:flex;align-items:center;gap:10px;width:100%;padding:8px;border:0;border-radius:8px;background:none;text-align:left;cursor:pointer;color:inherit;font-size:13px}
    .item:hover,.item:focus{background:#efe9fd;outline:none}
    .av{flex:none;width:28px;height:28px;border-radius:50%;background:#8839ef;color:#fff;display:grid;place-items:center;font-weight:700}
    .t{display:grid;min-width:0}.t b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.t span{color:#5c6075;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .note{padding:8px;color:#5c6075;font-size:12px}
    .sep{height:1px;background:#e4e6ee;margin:4px 0}
    .bar{position:fixed;top:16px;right:16px;width:340px;background:#fff;color:#1f2330;border:1px solid #d0d3de;border-radius:14px;box-shadow:0 14px 36px rgba(0,0,0,.28);padding:14px;font-size:13px}
    .bar h4{margin:0 0 2px;font-size:14px}.bar p{margin:0 0 12px;color:#5c6075;overflow-wrap:anywhere}
    .row{display:flex;gap:8px;flex-wrap:wrap}
    .btn{padding:7px 12px;border-radius:8px;border:1px solid #d0d3de;background:#fff;color:#1f2330;cursor:pointer;font-size:13px}
    .btn.primary{background:#8839ef;border-color:#8839ef;color:#fff;font-weight:600}
    .btn:hover{filter:brightness(.96)}
    .toast{position:fixed;bottom:20px;right:20px;max-width:320px;background:#1f2330;color:#fff;border-radius:10px;padding:10px 14px;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.3)}
    @media (prefers-color-scheme:dark){
      .menu,.bar{background:#1e1e2e;color:#cdd6f4;border-color:#45475a}
      .item:hover,.item:focus{background:#313244}.t span,.note,.bar p{color:#a6adc8}.sep{background:#313244}
      .btn{background:#313244;color:#cdd6f4;border-color:#45475a}.btn.primary{background:#cba6f7;border-color:#cba6f7;color:#1e1e2e}
      .av{background:#cba6f7;color:#1e1e2e}.head{color:#cba6f7}.toast{background:#cdd6f4;color:#1e1e2e}
    }`;

  let settings = { inlineIcons: true, savePrompts: true, autofillOnLoad: false };
  const state = { unlocked: false, insecure: false, matches: [] };
  const icons = new Map(); // input -> { host, kind }
  let menu = null;
  let lastCapture = "";
  let lastCaptureAt = 0;

  const send = (m) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(m, (r) => (chrome.runtime.lastError ? resolve(undefined) : resolve(r)));
      } catch {
        resolve(undefined); // extension was reloaded
      }
    });

  // ---------- tiny UI helpers (all data goes through textContent, never innerHTML) ----------
  function mount(css = CSS) {
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;z-index:2147483647;";
    const root = host.attachShadow({ mode: SHADOW });
    const style = document.createElement("style");
    style.textContent = css;
    root.append(style);
    document.documentElement.append(host);
    return { host, root };
  }
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  function toast(text) {
    const { host, root } = mount();
    host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    root.append(el("div", "toast", text));
    setTimeout(() => host.remove(), 3500);
  }

  // ---------- finding fields ----------
  const USER_HINT = /user|e-?mail|login|account|phone|identifier|\bid\b/i;
  const hint = (n) => [n.name, n.id, n.autocomplete, n.placeholder, n.getAttribute("aria-label"), n.type].join(" ");

  function visible(n) {
    const r = n.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const cs = getComputedStyle(n);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  }

  function collect() {
    const all = [...document.querySelectorAll("input")].filter((n) => !n.disabled && !n.readOnly && visible(n));
    return {
      pw: all.filter((n) => n.type === "password"),
      texts: all.filter((n) => ["text", "email", "tel", ""].includes(n.type)),
    };
  }

  function usernameFor(pwField, texts) {
    const cands = texts.filter(
      (t) => (pwField.form ? t.form === pwField.form : true) && t.compareDocumentPosition(pwField) & Node.DOCUMENT_POSITION_FOLLOWING
    );
    if (!cands.length) return null;
    const hinted = cands.filter((t) => USER_HINT.test(hint(t)));
    return (hinted.length ? hinted : cands).slice(-1)[0];
  }

  const formPw = (pw, form) => pw.filter((p) => (form ? p.form === form : true));
  const isNewForm = (pw, form) => {
    const f = formPw(pw, form);
    return f.some((p) => /new-password/.test(p.autocomplete)) || f.length >= 2 || (form && /sign.?up|regist|create/i.test(form.id + form.className + form.action));
  };

  function targets() {
    const { pw, texts } = collect();
    const out = new Map(); // input -> kind
    for (const p of pw) {
      out.set(p, isNewForm(pw, p.form) ? "newpassword" : "password");
      const u = usernameFor(p, texts);
      if (u && !out.has(u)) out.set(u, "username");
    }
    for (const t of texts) {
      if (out.has(t) || pw.some((p) => (t.form ? p.form === t.form : true))) continue;
      const wantsUser = t.type === "email" || /username|email/.test(t.autocomplete) || USER_HINT.test(hint(t));
      if (wantsUser && !/search|newsletter|subscribe|coupon|promo/i.test(hint(t)) && (state.matches.length || /username/.test(t.autocomplete))) out.set(t, "username-only");
    }
    return out;
  }

  // ---------- inline icons ----------
  function place(input, host) {
    const r = input.getBoundingClientRect();
    if (!visible(input) || r.bottom < 0 || r.top > innerHeight) {
      host.style.display = "none";
      return;
    }
    host.style.display = "";
    host.style.left = Math.max(0, r.right - 28) + "px";
    host.style.top = r.top + (r.height - 22) / 2 + "px";
  }
  let raf = 0;
  const reposition = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      for (const [input, i] of icons) place(input, i.host);
      if (menu) placeMenu();
    });
  };

  function scan() {
    if (!settings.inlineIcons) return clearIcons();
    const wanted = targets();
    for (const [input, i] of icons) {
      if (!wanted.has(input) || !input.isConnected) {
        i.host.remove();
        icons.delete(input);
      }
    }
    for (const [input, kind] of wanted) {
      // Unlocked with nothing saved for this site: only offer the generator on sign-up forms.
      const show = !state.unlocked || state.matches.length > 0 || kind === "newpassword";
      const have = icons.get(input);
      if (!show || state.insecure) {
        if (have) { have.host.remove(); icons.delete(input); }
        continue;
      }
      if (have) { have.kind = kind; continue; }
      const { host, root } = mount();
      const b = el("button", "icon");
      b.type = "button";
      b.title = "VaultX";
      b.setAttribute("aria-label", "VaultX: fill a saved login");
      const img = document.createElement("img");
      img.src = LOGO;
      img.alt = "";
      b.append(img);
      b.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the field
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); openMenu(input); });
      root.append(b);
      icons.set(input, { host, kind });
      place(input, host);
    }
  }
  function clearIcons() {
    for (const [, i] of icons) i.host.remove();
    icons.clear();
  }

  // ---------- menu ----------
  function closeMenu() {
    if (menu) menu.host.remove();
    menu = null;
  }
  function placeMenu() {
    const r = menu.input.getBoundingClientRect();
    const box = menu.box;
    box.style.left = Math.max(8, Math.min(r.left, innerWidth - 270)) + "px";
    box.style.top = Math.min(r.bottom + 4, innerHeight - 80) + "px";
    box.style.minWidth = Math.max(260, r.width) + "px";
  }

  function openMenu(input) {
    closeMenu();
    const kind = icons.get(input)?.kind || "password";
    const { host, root } = mount();
    const box = el("div", "menu");
    box.setAttribute("role", "menu");
    const head = el("div", "head");
    const logo = document.createElement("img");
    logo.src = LOGO;
    logo.alt = "";
    head.append(logo, el("span", "", "VAULTX"));
    box.append(head);

    const addItem = (title, sub, avatar, onClick) => {
      const b = el("button", "item");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.append(el("div", "av", avatar));
      const t = el("div", "t");
      t.append(el("b", "", title));
      if (sub) t.append(el("span", "", sub));
      b.append(t);
      b.addEventListener("click", onClick);
      box.append(b);
      return b;
    };

    if (!state.unlocked) {
      box.append(el("div", "note", "VaultX is locked."));
      addItem("Unlock VaultX", "Opens the toolbar popup", "🔓", async () => {
        closeMenu();
        await send({ type: "openPopup" });
        toast("Click the VaultX toolbar icon to unlock.");
      });
    } else {
      for (const m of state.matches) {
        const label = [m.site, m.label].filter(Boolean).join(" · ");
        addItem(label, m.username || "(no username)", (m.site || "?")[0].toUpperCase(), async () => {
          closeMenu();
          if (m.locked) return toast("This login has an extra password. Use the VaultX toolbar popup.");
          const c = await send({ type: "contentFill", id: m.id });
          if (!c || c.error) return toast(c?.error || "Couldn't fill this login.");
          fillFrom(input, c);
        });
      }
      if (kind === "newpassword") {
        if (state.matches.length) box.append(el("div", "sep"));
        addItem("Suggest a strong password", "Fills this field (and the confirm field)", "✦", async () => {
          closeMenu();
          const r = await send({ type: "generate" });
          if (!r?.password) return;
          for (const p of formPw(collect().pw, input.form)) setValue(p, r.password);
          toast("Strong password filled. VaultX will offer to save it when you submit.");
        });
      }
      if (!state.matches.length && kind !== "newpassword") box.append(el("div", "note", "No saved logins for this site."));
    }
    root.append(box);
    menu = { host, root, box, input };
    placeMenu();
    box.querySelector(".item")?.focus();
  }

  document.addEventListener("mousedown", (e) => {
    if (menu && !e.composedPath().includes(menu.host) && ![...icons.values()].some((i) => e.composedPath().includes(i.host))) closeMenu();
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); }, true);

  // ---------- filling ----------
  function setValue(input, value) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    input.focus();
    setter.call(input, value); // works with React/Vue controlled inputs
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function fillFrom(anchor, { username, password }) {
    const { pw, texts } = collect();
    const form = anchor.form;
    const pwField = anchor.type === "password" ? anchor : formPw(pw, form)[0] || null;
    const userField = anchor.type === "password" ? usernameFor(anchor, texts) : anchor;
    if (userField && username) setValue(userField, username);
    if (pwField && password) setValue(pwField, password);
    if (!pwField && userField) toast("Username filled. Press next, then use VaultX again for the password.");
  }

  // Fill the page's main login form (used by the popup's Fill button, the shortcut and autofill-on-load).
  function fillPage(creds) {
    const { pw, texts } = collect();
    if (pw.length) return fillFrom(pw[0], creds) || true;
    const t = [...targets()].find(([, k]) => k === "username" || k === "username-only");
    if (t) { fillFrom(t[0], creds); return true; }
    return false;
  }

  chrome.runtime.onMessage.addListener((m, _s, sendResponse) => {
    if (m?.type === "fill") {
      sendResponse({ ok: fillPage(m) });
    } else if (m?.type === "autofill-best") {
      autofillBest();
      sendResponse({ ok: true });
    }
  });

  async function autofillBest() {
    await refresh();
    if (!state.unlocked) { await send({ type: "openPopup" }); return toast("VaultX is locked. Click the toolbar icon to unlock."); }
    if (state.insecure) return toast("This page isn't using HTTPS, so VaultX won't fill it.");
    const usable = state.matches.filter((m) => !m.locked);
    if (!state.matches.length) return toast("No saved login for this site.");
    if (usable.length === 1) {
      const c = await send({ type: "contentFill", id: usable[0].id });
      if (!c || c.error) return toast(c?.error || "Couldn't fill.");
      return fillPage(c) || toast("Couldn't find a login form on this page.");
    }
    const first = [...targets()].find(([, k]) => k !== "newpassword");
    if (first) openMenu(first[0]);
    else toast("Couldn't find a login form on this page.");
  }

  // ---------- save prompt ----------
  const SUBMITTY = /log.?in|sign.?in|sign.?up|register|continue|next|submit|create|save|join/i;
  const NOT_SUBMIT = /show|hide|reveal|toggle|eye|visib/i;

  function tryCapture(trigger) {
    if (!settings.savePrompts || !secure) return;
    const { pw, texts } = collect();
    const form = trigger?.closest?.("form") || null;
    const filled = pw.filter((p) => p.value && (form ? p.form === form : true));
    if (!filled.length) return;
    let password;
    if (filled.length === 1) password = filled[0].value;
    else if (filled.length === 2 && filled[0].value === filled[1].value) password = filled[0].value; // sign-up + confirm
    else if (filled.length === 3 && filled[1].value === filled[2].value) password = filled[1].value; // change password
    else return;
    const u = usernameFor(filled[0], texts);
    const username = u?.value || "";
    const sig = username + "\u0000" + password;
    if (sig === lastCapture && Date.now() - lastCaptureAt < 3000) return;
    lastCapture = sig;
    lastCaptureAt = Date.now();
    send({ type: "capture", username, password }).then((r) => {
      if (r?.pending) waitForFormToClose();
    });
  }

  document.addEventListener("submit", (e) => tryCapture(e.target), true);
  document.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) tryCapture(e.target); }, true);
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.('button, input[type="submit"], [role="button"]');
    if (!b) return;
    const text = (b.innerText || b.value || b.getAttribute("aria-label") || "") + " " + (b.id || "") + " " + (b.className || "");
    if (NOT_SUBMIT.test(text)) return;
    const isSubmit = b.matches('input[type="submit"], button[type="submit"]') || (b.tagName === "BUTTON" && !b.getAttribute("type")) || SUBMITTY.test(text);
    if (isSubmit) tryCapture(b);
  }, true);

  // After submitting without a page load (single-page apps), show the prompt once the password field is gone.
  function waitForFormToClose() {
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      if (!collect().pw.length) { clearInterval(t); showPending(); }
      else if (tries > 16) clearInterval(t);
    }, 500);
  }

  async function showPending() {
    const p = await send({ type: "getPending" });
    if (!p || document.getElementById("__vaultx_bar")) return;
    const { host, root } = mount();
    host.id = "__vaultx_bar";
    const bar = el("div", "bar");
    bar.setAttribute("role", "dialog");
    bar.append(
      el("h4", "", p.action === "update" ? "Update saved password?" : "Save password to VaultX?"),
      el("p", "", (p.username ? p.username + " on " : "") + p.host)
    );
    const row = el("div", "row");
    const done = async (decision) => {
      host.remove();
      const r = await send({ type: "pendingDecision", decision });
      if (r?.saved) toast(p.action === "update" ? "Password updated in VaultX." : "Saved to VaultX.");
    };
    const mk = (text, cls, decision) => {
      const b = el("button", "btn " + cls, text);
      b.type = "button";
      b.addEventListener("click", () => done(decision));
      row.append(b);
    };
    mk(p.action === "update" ? "Update" : "Save", "primary", "save");
    mk("Not now", "", "dismiss");
    mk("Never for this site", "", "never");
    bar.append(row);
    root.append(bar);
    setTimeout(() => host.isConnected && host.remove(), 45000);
  }

  // ---------- startup ----------
  async function refresh() {
    const r = await send({ type: "matches" });
    state.unlocked = !!r && !r.locked && !r.error;
    state.insecure = !!r?.insecure;
    state.matches = r?.matches || [];
    scan();
    return r;
  }

  async function init() {
    const s = await send({ type: "getSettings" });
    if (s && !s.error) settings = { ...settings, ...s };
    await refresh();
    new MutationObserver(debounce(scan, 250)).observe(document.documentElement, { childList: true, subtree: true });
    addEventListener("scroll", reposition, true);
    addEventListener("resize", reposition);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    setTimeout(showPending, 800);

    if (settings.autofillOnLoad && state.unlocked && secure) {
      const usable = state.matches.filter((m) => !m.locked);
      const { pw } = collect();
      if (usable.length === 1 && pw.length === 1 && !pw[0].value) {
        const c = await send({ type: "contentFill", id: usable[0].id });
        if (c && !c.error) fillPage(c);
      }
    }
  }
  function debounce(fn, ms) {
    let t;
    return () => { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  window.__vaultxTest = { scan, refresh, icons, collect, targets, showPending, tryCapture, fillPage };
  init();
})();
