// Integration test for the service worker: mocked chrome.* APIs + an in-memory fake of the VaultX API.
// Test data is created with the WEB APP's crypto, so this also proves the extension reads what the web app writes.
// Run: node extension/tests/background.test.mjs   (Node 20+)
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../..");
const web = (f) => import(pathToFileURL(path.join(root, "client/src", f)).href);

// ---------- chrome mock ----------
const clone = (v) => JSON.parse(JSON.stringify(v));
const area = () => {
  const o = {};
  return {
    o,
    get: async (k) => (k == null ? clone(o) : Object.fromEntries([].concat(k).filter((x) => x in o).map((x) => [x, clone(o[x])]))),
    set: async (v) => Object.assign(o, clone(v)),
    remove: async (k) => [].concat(k).forEach((x) => delete o[x]),
    clear: async () => Object.keys(o).forEach((x) => delete o[x]),
  };
};
const log = { alarms: [], badges: [], tabMsgs: [] };
let onMessage;
globalThis.chrome = {
  storage: { local: area(), session: area() },
  runtime: { getURL: (p) => "chrome-extension://abc/" + p, onMessage: { addListener: (fn) => (onMessage = fn) }, sendMessage: async () => {} },
  alarms: { create: (n, i) => log.alarms.push([n, i]), clear: async () => {}, onAlarm: { addListener() {} } },
  action: { setBadgeText: async (b) => log.badges.push(b), setBadgeBackgroundColor: async () => {}, openPopup: async () => {} },
  idle: { setDetectionInterval() {}, onStateChanged: { addListener() {} } },
  commands: { onCommand: { addListener() {} } },
  tabs: {
    get: async (id) => ({ id, url: tabUrl }),
    query: async () => [{ id: 7, url: tabUrl }],
    sendMessage: async (id, m, o) => { log.tabMsgs.push([id, m, o]); return { ok: true }; },
  },
  offscreen: { createDocument: async () => {} },
};
let tabUrl = "https://github.com/login";

// ---------- fake backend ----------
const db = { users: {}, folders: [], passwords: [] };
let seq = 0;
const id = () => "id" + ++seq;
let expireNext = false;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const p = u.pathname.replace(/^\/api/, "");
  const q = u.searchParams;
  const method = opts.method || "GET";
  const body = opts.body ? JSON.parse(opts.body) : {};
  const res = (status, json) => ({ ok: status < 400, status, json: async () => json });
  if (p === "/auth/login") {
    const user = db.users[body.email];
    return user && user.authHash === body.authHash ? res(200, { token: "tok-" + ++seq }) : res(401, { error: "Invalid email or password" });
  }
  if (!String(opts.headers?.Authorization || "").startsWith("Bearer tok-")) return res(401, { error: "no token" });
  if (expireNext) { expireNext = false; return res(401, { error: "expired" }); }
  if (p === "/folders") return res(200, db.folders.filter((f) => f.kind === q.get("kind") && (f.parent || null) === (q.get("parent") || null)));
  if (p === "/passwords" && method === "GET") return res(200, db.passwords.filter((r) => (r.folder || null) === (q.get("folder") || null)));
  if (p === "/passwords" && method === "POST") { const r = { _id: id(), ...body, folder: body.folder || null }; db.passwords.push(r); return res(201, r); }
  const m = p.match(/^\/passwords\/(.+)$/);
  if (m && method === "PATCH") { const r = db.passwords.find((x) => x._id === m[1]); Object.assign(r, body); return res(200, r); }
  return res(404, { error: "not found " + p });
};

// ---------- build a vault with the web app's own code ----------
const C = await web("crypto.js");
const V = await web("vault.js");
const EMAIL = "dev@example.com";
const MASTER = "correct horse battery staple";
const keys = await C.deriveKeys(EMAIL, MASTER);
db.users[EMAIL] = { authHash: keys.authHash };
const master = keys.encKey;
const root_ = { id: null, key: master };

async function folder(parent, name, lockPw) {
  const k = await V.createItemKey(parent.key, lockPw);
  const f = { _id: id(), kind: "passwords", parent: parent.id, nameBlob: await C.encryptJSON(parent.key, { name }), keyBlob: k.keyBlob, locked: k.locked, lockSalt: k.lockSalt };
  db.folders.push(f);
  return { id: f._id, key: k.dek };
}
async function entry(f, meta, data, lockPw) {
  const k = await V.createItemKey(f.key, lockPw);
  const r = { _id: id(), folder: f.id, nameBlob: await C.encryptJSON(f.key, meta), blob: await C.encryptJSON(k.dek, { notes: "", ...data }), keyBlob: k.keyBlob, locked: k.locked, lockSalt: k.lockSalt };
  db.passwords.push(r);
  return r._id;
}
const ghId = await entry(root_, { site: "GitHub", label: "" }, { username: "octo", password: "ghpass" });
const campusId = await entry(root_, { site: "Campus portal", label: "", url: "https://portal.campus.edu.in/login" }, { username: "s1", password: "cp1" });
const bankId = await entry(root_, { site: "Bank", label: "", url: "https://bank.com" }, { username: "me", password: "bankpw" }, "epw");
const work = await folder(root_, "work");
await entry(work, { site: "Amazon", label: "" }, { username: "a@b.c", password: "amz" });
const vault = await folder(root_, "vault", "folderpw");
await entry(vault, { site: "Secret", label: "", url: "https://secret.io" }, { username: "x", password: "y" });

// ---------- load the service worker ----------
await import(pathToFileURL(path.join(root, "extension/background.js")).href);
const popup = { url: "chrome-extension://abc/popup/popup.html" };
const page = (url) => ({ url, tab: { id: 7, url }, frameId: 0 });
const call = (msg, sender = popup) => new Promise((resolve) => onMessage(msg, sender, resolve));

let n = 0;
const ok = (name) => console.log(`  ok ${++n}  ${name}`);

// access control
assert.match((await call({ type: "list" }, page("https://evil.com"))).error, /Not allowed/); ok("content scripts can't list the vault");
assert.match((await call({ type: "login", email: EMAIL, password: MASTER }, page("https://evil.com"))).error, /Not allowed/); ok("content scripts can't log in");

// login
assert.match((await call({ type: "login", email: EMAIL, password: "wrong" })).error, /Invalid/); ok("wrong master password rejected");
assert.equal((await call({ type: "status" })).unlocked, false);
assert.deepEqual(await call({ type: "login", email: EMAIL, password: MASTER }), { ok: true }); ok("login with the web app's keys");
assert.equal((await call({ type: "status" })).unlocked, true);
assert.ok(log.alarms.some(([n_]) => n_ === "autolock")); ok("auto-lock timer set");
assert.equal((await call({ type: "status" })).lastEmail, EMAIL);

// list
let list = await call({ type: "list" });
assert.deepEqual(list.entries.map((e) => e.site).sort(), ["Amazon", "Bank", "Campus portal", "GitHub"]); ok("lists entries from nested folders");
assert.equal(list.lockedFolders.length, 1);
assert.ok(!JSON.stringify(list).includes("ghpass")); ok("list contains no passwords");
assert.equal(list.entries.find((e) => e.site === "Amazon").path, "Home / work");

// matching
let m = await call({ type: "matches" }, page("https://github.com/login"));
assert.deepEqual(m.matches.map((x) => x.site), ["GitHub"]); ok("matches a well-known site without a URL");
assert.deepEqual((await call({ type: "matches" }, page("https://portal.campus.edu.in/x"))).matches.map((x) => x.site), ["Campus portal"]);
assert.deepEqual((await call({ type: "matches" }, page("https://github.com.evil.com/login"))).matches, []); ok("look-alike domain doesn't match");
assert.equal((await call({ type: "matches" }, page("http://github.com/login"))).insecure, true); ok("plain http pages are refused");
assert.equal((await call({ type: "matches" }, page("https://github.com/login"))).matches.length, 1);
assert.equal(log.badges.at(-1).text, "1"); ok("badge shows the number of matches");

// content fill
assert.deepEqual(await call({ type: "contentFill", id: ghId }, page("https://github.com/login")), { username: "octo", password: "ghpass" }); ok("content script fills a matching login");
assert.match((await call({ type: "contentFill", id: campusId }, page("https://github.com/login"))).error, /doesn't belong/); ok("content script can't pull another site's login");
assert.match((await call({ type: "contentFill", id: bankId }, page("https://bank.com/"))).error, /extra password/); ok("locked login isn't released to a page");

// popup copy + locked entries
assert.deepEqual(await call({ type: "credentials", id: ghId, field: "password" }), { value: "ghpass" });
assert.deepEqual(await call({ type: "credentials", id: bankId, field: "password" }), { needExtra: true });
assert.match((await call({ type: "credentials", id: bankId, field: "password", extraPw: "nope" })).error, /Wrong extra/);
assert.deepEqual(await call({ type: "credentials", id: bankId, field: "password", extraPw: "epw" }), { value: "bankpw" }); ok("extra-password entries need the extra password");

// popup fill
tabUrl = "https://github.com/login";
assert.deepEqual(await call({ type: "fillTab", id: ghId, tabId: 7 }), { ok: true });
assert.deepEqual(log.tabMsgs.at(-1).slice(0, 2), [7, { type: "fill", username: "octo", password: "ghpass" }]); ok("popup fill sends credentials to the tab");
assert.match((await call({ type: "fillTab", id: campusId, tabId: 7 })).error, /doesn't belong/);

// locked folder
assert.match((await call({ type: "unlockFolder", id: list.lockedFolders[0].id, pw: "bad" })).error, /Wrong extra/);
assert.deepEqual(await call({ type: "unlockFolder", id: list.lockedFolders[0].id, pw: "folderpw" }), { ok: true });
list = await call({ type: "list" });
assert.ok(list.entries.some((e) => e.site === "Secret") && list.lockedFolders.length === 0); ok("locked folder unlocks for the session");

// link a site to an existing entry
tabUrl = "https://intranet.example.org/login";
assert.deepEqual(await call({ type: "link", id: campusId, tabId: 7 }), { ok: true });
assert.deepEqual((await call({ type: "matches" }, page(tabUrl))).matches.map((x) => x.site), ["Campus portal"]); ok("'Use here' remembers the site on an entry");

// save prompts
const gh = page("https://github.com/login");
assert.deepEqual(await call({ type: "capture", username: "octo", password: "ghpass" }, gh), { ignored: "known" }); ok("unchanged login doesn't prompt");
assert.deepEqual(await call({ type: "capture", username: "octo", password: "newer-pass" }, gh), { pending: true });
let pend = await call({ type: "getPending" }, gh);
assert.equal(pend.action, "update"); assert.equal(pend.site, "GitHub"); assert.ok(!JSON.stringify(pend).includes("newer-pass")); ok("changed password offers an update (without exposing it)");
assert.deepEqual(await call({ type: "pendingDecision", decision: "save" }, gh), { ok: true, saved: true });
assert.deepEqual(await call({ type: "credentials", id: ghId, field: "password" }), { value: "newer-pass" }); ok("update is stored encrypted and readable");
assert.equal(await call({ type: "getPending" }, gh), null);

const fresh = page("https://signup.newsite.com/join");
assert.deepEqual(await call({ type: "capture", username: "n@x.io", password: "Sup3r!secret" }, fresh), { pending: true });
assert.equal((await call({ type: "getPending" }, fresh)).action, "add");
await call({ type: "pendingDecision", decision: "save" }, fresh);
list = await call({ type: "list", refresh: true });
const added = list.entries.find((e) => e.site === "Newsite");
assert.ok(added && added.url === "https://signup.newsite.com" && added.username === "n@x.io"); ok("new login saved to Home");
assert.deepEqual(await call({ type: "credentials", id: added.id, field: "password" }), { value: "Sup3r!secret" });
// stored row must be real ciphertext decryptable by the WEB app's key chain
const row = db.passwords.find((r) => r._id === added.id);
const dek = await C.unpackKey(master, row.keyBlob, false, null);
assert.equal((await C.decryptJSON(dek, row.blob)).password, "Sup3r!secret");
assert.equal((await C.decryptJSON(master, row.nameBlob)).site, "Newsite");
assert.ok(!JSON.stringify(row).includes("Sup3r")); ok("the web app can decrypt what the extension saved");

await call({ type: "capture", username: "z", password: "p" }, page("https://nope.example.com/"));
await call({ type: "pendingDecision", decision: "never" }, page("https://nope.example.com/"));
assert.deepEqual(await call({ type: "capture", username: "z", password: "p2" }, page("https://nope.example.com/")), { ignored: "never" }); ok("'Never for this site' is remembered");
assert.deepEqual(await call({ type: "capture", username: "z", password: "p" }, page("http://plain.example.com/")), { ignored: "off" }); ok("no save prompts on http pages");

// generator
const gen = (await call({ type: "generate" }, page("https://x.com"))).password;
assert.equal(gen.length, 20); assert.ok(/[a-z]/.test(gen) && /[A-Z]/.test(gen) && /\d/.test(gen) && /[^A-Za-z0-9]/.test(gen)); ok("generator output");
assert.equal((await call({ type: "generate", opts: { length: 12, symbols: false } })).password.length, 12);
assert.notEqual(gen, (await call({ type: "generate" })).password);

// token expiry -> silent re-login
expireNext = true;
list = await call({ type: "list", refresh: true });
assert.ok(list.entries.length >= 5); ok("expired session token is renewed silently");

// settings visible to content scripts are limited
const cs = await call({ type: "getSettings" }, gh);
assert.deepEqual(Object.keys(cs).sort(), ["autofillOnLoad", "inlineIcons", "savePrompts"]); ok("content scripts only see UI settings (not server addresses)");

// lock
await call({ type: "lock" });
assert.equal((await call({ type: "status" })).unlocked, false);
assert.match((await call({ type: "list" })).error, /locked/i);
assert.equal((await call({ type: "matches" }, gh)).locked, true);
assert.deepEqual(Object.keys(await chrome.storage.session.get(null)), []); ok("lock wipes the session");

console.log(`\nAll ${n} checks passed.`);
