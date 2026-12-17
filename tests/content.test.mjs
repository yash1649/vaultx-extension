// Content script test in jsdom (no layout engine, so element sizes are faked).
// Run: cd extension && npm install && npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const src = fs.readFileSync(path.resolve(import.meta.dirname, "../content/content.js"), "utf8");
let n = 0;
const ok = (m) => console.log(`  ok ${++n}  ${m}`);
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function page(html, { matches = [], unlocked = true, url = "https://github.com/login", settings = {} } = {}) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.__vaultxTestMode = true; // open shadow roots so the test can look inside
  w.HTMLElement.prototype.getBoundingClientRect = function () { return { width: 200, height: 30, left: 10, right: 210, top: 10, bottom: 40 }; };
  const sent = [];
  let pending = null;
  w.chrome = {
    runtime: {
      lastError: null,
      onMessage: { addListener: (fn) => (w.__onMsg = fn) },
      sendMessage: (m, cb) => {
        sent.push(JSON.parse(JSON.stringify(m))); // plain objects: jsdom's realm differs from Node's
        const reply = (r) => setTimeout(() => cb(r), 0);
        switch (m.type) {
          case "getSettings": return reply({ inlineIcons: true, savePrompts: true, autofillOnLoad: false, ...settings });
          case "matches": return reply(unlocked ? { matches } : { locked: true, matches: [] });
          case "contentFill": return reply({ username: "octo", password: "ghpass" });
          case "generate": return reply({ password: "Gen!Pass-1234567890" });
          case "capture": pending = { action: "add", host: "github.com", username: m.username }; return reply({ pending: true });
          case "getPending": return reply(pending);
          case "pendingDecision": pending = null; return reply({ ok: true, saved: m.decision === "save" });
          default: return reply({ ok: true });
        }
      },
    },
  };
  w.eval(src);
  await tick(60);
  return { w, doc: w.document, sent, T: w.__vaultxTest };
}
const shadow = (doc, sel) => [...doc.querySelectorAll("div")].map((d) => d.shadowRoot).filter(Boolean).flatMap((r) => [...r.querySelectorAll(sel)]);

const LOGIN = `<form id="f"><input name="email" type="email" id="u"><input name="password" type="password" id="p"><button type="submit">Sign in</button></form>`;
const GH = [{ id: "a1", site: "GitHub", label: "", username: "octo", locked: false }];

// 1. icons + fill from the menu
{
  const { doc, sent, w } = await page(LOGIN, { matches: GH });
  assert.equal(shadow(doc, "button.icon").length, 2); ok("icon on the username and password fields");
  shadow(doc, "button.icon")[1].click();
  await tick();
  const items = shadow(doc, ".item");
  assert.equal(items.length, 1);
  assert.equal(items[0].querySelector("b").textContent, "GitHub");
  assert.equal(items[0].querySelector("span").textContent, "octo"); ok("menu lists the matching login");
  items[0].click();
  await tick();
  assert.equal(doc.getElementById("u").value, "octo");
  assert.equal(doc.getElementById("p").value, "ghpass"); ok("clicking a login fills username and password");
  assert.deepEqual(sent.find((m) => m.type === "contentFill"), { type: "contentFill", id: "a1" });
}

// 2. XSS: hostile entry names are text, never markup
{
  const evil = [{ id: "e", site: '<img src=x onerror="window.pwned=1">', label: "", username: "<b>x</b>", locked: false }];
  const { doc, w } = await page(LOGIN, { matches: evil });
  shadow(doc, "button.icon")[1].click();
  await tick();
  assert.equal(shadow(doc, ".item img").length, 0);
  assert.ok(!w.pwned); ok("entry names can't inject HTML into the menu");
}

// 3. locked vault: icon shows, menu offers unlock
{
  const { doc, sent } = await page(LOGIN, { unlocked: false });
  shadow(doc, "button.icon")[1].click();
  await tick();
  assert.ok(shadow(doc, ".note")[0].textContent.includes("locked"));
  shadow(doc, ".item")[0].click();
  await tick();
  assert.ok(sent.some((m) => m.type === "openPopup")); ok("locked: menu offers to open the popup");
}

// 4. no saved login: no icons on a normal login page, generator on a sign-up page
{
  const { doc } = await page(LOGIN, { matches: [] });
  assert.equal(shadow(doc, "button.icon").length, 0); ok("no clutter when nothing is saved for the site");
  const up = await page(`<form id="f"><input type="email" id="u"><input type="password" id="p1" autocomplete="new-password"><input type="password" id="p2" autocomplete="new-password"></form>`, { matches: [] });
  const icons = shadow(up.doc, "button.icon");
  assert.ok(icons.length >= 2);
  icons.at(-1).click();
  await tick();
  const gen = shadow(up.doc, ".item").find((i) => i.textContent.includes("Suggest"));
  gen.click();
  await tick();
  assert.equal(up.doc.getElementById("p1").value, "Gen!Pass-1234567890");
  assert.equal(up.doc.getElementById("p2").value, "Gen!Pass-1234567890"); ok("sign-up form: suggests a password and fills the confirm field");
}

// 5. username-only first step (multi-step logins)
{
  const { doc } = await page(`<form><input type="email" id="u" autocomplete="username"></form>`, { matches: GH });
  assert.equal(shadow(doc, "button.icon").length, 1); ok("icon on username-only step when a login exists");
  const none = await page(`<form><input type="email" name="newsletter-email"></form>`, { matches: [] });
  assert.equal(shadow(none.doc, "button.icon").length, 0); ok("newsletter email boxes are ignored");
}

// 6. popup "Fill" button / shortcut message
{
  const { doc, w } = await page(LOGIN, { matches: GH });
  let res;
  w.__onMsg({ type: "fill", username: "u1", password: "p1" }, {}, (r) => (res = JSON.parse(JSON.stringify(r))));
  assert.equal(doc.getElementById("u").value, "u1");
  assert.equal(doc.getElementById("p").value, "p1");
  assert.deepEqual(res, { ok: true }); ok("popup fill message fills the main form");
}

// 7. save prompt
{
  const { doc, sent, T } = await page(LOGIN, { matches: [] });
  doc.getElementById("u").value = "new@user.io";
  doc.getElementById("p").value = "hunter2hunter2";
  doc.getElementById("f").dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  await tick();
  const cap = sent.find((m) => m.type === "capture");
  assert.deepEqual(cap, { type: "capture", username: "new@user.io", password: "hunter2hunter2" }); ok("submitting a login is captured");
  await T.showPending();
  await tick();
  const bar = shadow(doc, ".bar")[0];
  assert.ok(bar.textContent.includes("Save password to VaultX?") && bar.textContent.includes("new@user.io on github.com"));
  assert.ok(!bar.textContent.includes("hunter2")); ok("save bar shows who/where but never the password");
  [...bar.querySelectorAll("button")].find((b) => b.textContent === "Save").click();
  await tick();
  assert.deepEqual(sent.at(-1), { type: "pendingDecision", decision: "save" }); ok("Save button reports the decision");
}

// 8. show/hide eye buttons must not trigger a capture
{
  const { doc, sent } = await page(`<form id="f"><input type="password" id="p"><button type="button" aria-label="Show password">eye</button></form>`, { matches: [] });
  doc.getElementById("p").value = "half-typed";
  doc.querySelector("button").click();
  await tick();
  assert.ok(!sent.some((m) => m.type === "capture")); ok("show-password button isn't treated as a submit");
}

// 9. settings: icons can be turned off
{
  const { doc } = await page(LOGIN, { matches: GH, settings: { inlineIcons: false } });
  assert.equal(shadow(doc, "button.icon").length, 0); ok("inline icons can be disabled");
}

console.log(`\nAll ${n} checks passed.`);
process.exit(0);
