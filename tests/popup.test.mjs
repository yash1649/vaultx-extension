// Popup smoke test in jsdom: login screen, vault list, keyboard fill, copy, extra-password prompt.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const src = fs.readFileSync(path.resolve(import.meta.dirname, "../popup/popup.js"), "utf8");
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const ok = (m) => console.log(`  ok ${++n}  ${m}`);

function boot({ unlocked, entries = [], matches = [] }) {
  const dom = new JSDOM('<!doctype html><body class="popup"><div id="app"></div></body>', { runScripts: "outside-only", url: "chrome-extension://abc/popup/popup.html" });
  const w = dom.window;
  const sent = [];
  const copied = [];
  w.close = () => sent.push({ closed: true });
  Object.defineProperty(w.navigator, "clipboard", { value: { writeText: async (t) => copied.push(t) } });
  w.chrome = {
    tabs: { query: async () => [{ id: 7, url: "https://github.com/login" }], create() {} },
    runtime: {
      openOptionsPage() {},
      sendMessage: async (m) => {
        sent.push(JSON.parse(JSON.stringify(m)));
        switch (m.type) {
          case "getSettings": return { webUrl: "http://localhost:5173", clipboardClearSec: 30 };
          case "status": return { unlocked, lastEmail: "dev@example.com" };
          case "list": return { entries, lockedFolders: [{ id: "lf", name: "vault", path: "Home / vault" }] };
          case "matches": return { matches };
          case "fillTab": return m.extraPw ? { ok: true } : entries.find((e) => e.id === m.id)?.locked ? { needExtra: true } : { ok: true };
          case "credentials": return { value: "secret-value" };
          case "login": return m.password === "right" ? { ok: true } : { error: "Invalid email or password" };
          default: return { ok: true };
        }
      },
    },
  };
  w.eval(src);
  return { w, doc: w.document, sent, copied };
}
const GH = { id: "a1", site: "GitHub", label: "", username: "octo", locked: false, url: "" };
const AMZ = { id: "a2", site: "Amazon", label: "", username: "a@b.c", locked: false, url: "" };
const BANK = { id: "a3", site: "Bank", label: "", username: "me", locked: true, url: "" };

// login screen
{
  const { doc, sent, w } = boot({ unlocked: false });
  await tick();
  assert.ok(doc.querySelector("form.login"));
  assert.equal(doc.querySelector('input[type="email"]').value, "dev@example.com");
  assert.equal(doc.activeElement.type, "password"); ok("login: email remembered, focus on master password");
  doc.querySelector('input[type="password"]').value = "wrong";
  doc.querySelector("form.login").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await tick(40);
  assert.equal(doc.querySelector(".error").textContent, "Invalid email or password");
  assert.equal(doc.querySelector(".error").hidden, false); ok("login: shows server errors");
}

// vault
{
  const { doc, sent, w, copied } = boot({ unlocked: true, entries: [AMZ, BANK, GH], matches: [{ ...GH, score: 2 }] });
  await tick(40);
  const sections = [...doc.querySelectorAll(".section")].map((s) => s.textContent);
  assert.deepEqual(sections, ["This site", "All logins", "Locked folders"]); ok("vault: this-site section first, locked folders listed");
  const rows = [...doc.querySelectorAll(".row")];
  assert.ok(rows[0].textContent.includes("GitHub") && rows[0].querySelector(".primary").textContent === "Fill");
  assert.equal(doc.activeElement.type, "search"); ok("vault: search box focused on open");

  // Enter = fill the best match
  doc.querySelector('input[type="search"]').dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await tick();
  assert.deepEqual(sent.find((m) => m.type === "fillTab"), { type: "fillTab", id: "a1", tabId: 7 });
  assert.ok(sent.some((m) => m.closed)); ok("vault: Enter fills the matching login and closes the popup");

  // typing filters
  const search = doc.querySelector('input[type="search"]');
  search.value = "amaz";
  search.dispatchEvent(new w.Event("input", { bubbles: true }));
  const filtered = [...doc.querySelectorAll(".row")];
  assert.equal(filtered.length, 1); assert.ok(filtered[0].textContent.includes("Amazon")); ok("vault: search filters");

  // copy password from a non-matching row
  [...doc.querySelectorAll(".row .acts button")].find((b) => b.textContent === "Pass").click();
  await tick();
  assert.deepEqual(copied, ["secret-value"]);
  assert.ok(sent.some((m) => m.type === "clipboardCopied"));
  assert.ok(doc.querySelector(".toast").textContent.includes("Clears in 30s")); ok("vault: copy schedules clipboard clearing");
}

// locked entry prompts for its extra password
{
  const { doc, sent, w } = boot({ unlocked: true, entries: [BANK], matches: [{ ...BANK, score: 3 }] });
  await tick(40);
  [...doc.querySelectorAll(".row .primary")][0].click();
  await tick();
  const dlg = doc.querySelector(".dialog");
  assert.ok(dlg && dlg.textContent.includes("Extra password for Bank"));
  dlg.querySelector("input").value = "epw";
  dlg.dispatchEvent(new w.Event("submit", { cancelable: true }));
  await tick(40);
  assert.deepEqual(sent.filter((m) => m.type === "fillTab").at(-1), { type: "fillTab", id: "a3", tabId: 7, extraPw: "epw" }); ok("locked entry: asks for the extra password, then fills");
}
console.log(`\nAll ${n} checks passed.`);
process.exit(0);
