// VaultX service worker. It owns everything sensitive: the unlocked key, the API calls and all decryption.
// Popup and content scripts only ever send it messages. Content scripts never see anything but the
// credentials of an entry that matches the page they're on.
import { deriveKeys, importMaster, encryptJSON, decryptJSON, lockKeyFrom, unpackKey } from "./lib/crypto.js";
import { createItemKey } from "./lib/vault.js";
import { matchEntries, hostOf, friendlySite, isSecureUrl } from "./lib/match.js";
import { generatePassword } from "./lib/generator.js";
import { getSettings, setSettings, getLocal, setLocal } from "./lib/settings.js";

const EXT_URL = chrome.runtime.getURL("");
const PENDING_TTL = 90_000;

// In-memory caches (rebuilt on demand if the worker is restarted by the browser).
let mem = { master: null, index: null, indexAt: 0, building: null };

// ---------- session (chrome.storage.session: memory only, trusted contexts only, cleared on browser close) ----------

async function getSession() {
  const { vx } = await chrome.storage.session.get("vx");
  return vx || null;
}
async function patchSession(patch) {
  const cur = await getSession();
  if (!cur) return null;
  const next = { ...cur, ...patch };
  await chrome.storage.session.set({ vx: next });
  return next;
}
async function getMaster(st) {
  if (!mem.master) mem.master = await importMaster(st.rawKey);
  return mem.master;
}
const invalidate = () => { mem.index = null; mem.indexAt = 0; };

export async function lock() {
  mem = { master: null, index: null, indexAt: 0, building: null };
  await chrome.storage.session.clear();
  await chrome.alarms.clear("autolock");
  try { await chrome.action.setBadgeText({ text: "" }); } catch { /* ignore */ }
}

async function touch() {
  const { autoLockMin } = await getSettings();
  if (autoLockMin > 0) chrome.alarms.create("autolock", { delayInMinutes: Math.max(1, autoLockMin) });
}

// ---------- API ----------

async function apiBase() {
  return (await getSettings()).apiUrl.replace(/\/+$/, "") + "/api";
}

async function rawFetch(url, opts) {
  try {
    return await fetch(url, opts);
  } catch {
    throw new Error(`Can't reach the VaultX server at ${(await getSettings()).apiUrl}. Is it running?`);
  }
}

async function api(path, { method = "GET", json, retry = true } = {}) {
  const st = await getSession();
  if (!st) throw new Error("VaultX is locked.");
  const headers = { Authorization: `Bearer ${st.token}` };
  if (json) headers["Content-Type"] = "application/json";
  const res = await rawFetch((await apiBase()) + path, { method, headers, body: json ? JSON.stringify(json) : undefined });
  if (res.status === 401 && retry) {
    // The 2 hour session token expired: sign in again silently with the stored login value.
    const re = await rawFetch((await apiBase()) + "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: st.email, authHash: st.authHash }),
    });
    if (re.ok) {
      await patchSession({ token: (await re.json()).token });
      return api(path, { method, json, retry: false });
    }
    await lock();
    throw new Error("Your session expired. Unlock VaultX again.");
  }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed (${res.status})`);
  return res.json();
}

// ---------- login / index ----------

async function login(email, password) {
  email = String(email || "").trim().toLowerCase();
  if (!email || !password) throw new Error("Enter your email and master password.");
  const { authHash, encKey, rawKey } = await deriveKeys(email, password);
  const res = await rawFetch((await apiBase()) + "/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, authHash }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Login failed.");
  await chrome.storage.session.set({ vx: { email, token: data.token, authHash, rawKey, pws: {} } });
  await setLocal({ lastEmail: email });
  mem = { master: encKey, index: null, indexAt: 0, building: null };
  try {
    await ensureIndex(true);
  } catch (e) {
    await lock();
    throw e;
  }
  await touch();
}

async function readRow(row, here, path) {
  let meta;
  try {
    meta = await decryptJSON(here.key, row.nameBlob);
  } catch {
    return null;
  }
  const e = {
    id: row._id, site: meta.site || "", label: meta.label || "", url: meta.url || "", username: "",
    locked: !!row.locked, path, blob: row.blob, keyBlob: row.keyBlob, lockSalt: row.lockSalt, folderKey: here.key, dek: null,
  };
  if (!row.locked) {
    try {
      e.dek = await unpackKey(here.key, row.keyBlob, false, null);
      e.username = (await decryptJSON(e.dek, row.blob)).username || "";
    } catch {
      return null;
    }
  }
  return e;
}

async function buildIndex(st) {
  const master = await getMaster(st);
  const entries = [];
  const lockedFolders = [];
  const queue = [{ id: null, key: master, path: "Home" }];
  while (queue.length) {
    const here = queue.shift();
    const [rows, folders] = await Promise.all([
      api(here.id ? `/passwords?folder=${here.id}` : "/passwords"),
      api(`/folders?kind=passwords${here.id ? `&parent=${here.id}` : ""}`),
    ]);
    for (const row of rows) {
      const e = await readRow(row, here, here.path);
      if (e) entries.push(e);
    }
    for (const f of folders) {
      let name;
      try { name = (await decryptJSON(here.key, f.nameBlob)).name; } catch { continue; }
      const path = `${here.path} / ${name}`;
      try {
        if (f.locked && !st.pws[f._id]) {
          lockedFolders.push({ id: f._id, name, path, parentKey: here.key, keyBlob: f.keyBlob, lockSalt: f.lockSalt });
          continue;
        }
        const lockKey = f.locked ? await lockKeyFrom(st.pws[f._id], f.lockSalt) : null;
        queue.push({ id: f._id, key: await unpackKey(here.key, f.keyBlob, f.locked, lockKey), path });
      } catch {
        lockedFolders.push({ id: f._id, name, path, parentKey: here.key, keyBlob: f.keyBlob, lockSalt: f.lockSalt });
      }
    }
  }
  entries.sort((a, b) => a.site.localeCompare(b.site) || a.username.localeCompare(b.username));
  return { entries, lockedFolders };
}

async function ensureIndex(force = false) {
  const st = await getSession();
  if (!st) throw new Error("VaultX is locked.");
  if (!force && mem.index && Date.now() - mem.indexAt < 60_000) return mem.index;
  if (!mem.building) {
    mem.building = buildIndex(st)
      .then((ix) => { mem.index = ix; mem.indexAt = Date.now(); return ix; })
      .finally(() => { mem.building = null; });
  }
  return mem.building;
}

const pub = (e) => ({ id: e.id, site: e.site, label: e.label, username: e.username, url: e.url, locked: e.locked, path: e.path, score: e.score || 0 });

async function credentialsOf(entry, extraPw) {
  let dek = entry.dek;
  if (entry.locked) {
    if (!extraPw) return { needExtra: true };
    try {
      dek = await unpackKey(entry.folderKey, entry.keyBlob, true, await lockKeyFrom(extraPw, entry.lockSalt));
    } catch {
      throw new Error("Wrong extra password.");
    }
  }
  const data = await decryptJSON(dek, entry.blob);
  return { username: data.username || "", password: data.password || "" };
}

// ---------- writing to the vault ----------

async function addEntry({ site, url, username, password, label = "" }) {
  const st = await getSession();
  if (!st) throw new Error("VaultX is locked.");
  site = String(site || "").trim();
  if (!site || !password) throw new Error("A site name and password are required.");
  const master = await getMaster(st);
  const k = await createItemKey(master, null);
  await api("/passwords", {
    method: "POST",
    json: {
      folder: null,
      nameBlob: await encryptJSON(master, { site, label, url: url || "" }),
      blob: await encryptJSON(k.dek, { username: username || "", password, notes: "" }),
      keyBlob: k.keyBlob, locked: false, lockSalt: null,
    },
  });
  invalidate();
}

async function updatePassword(entry, password) {
  const data = await decryptJSON(entry.dek, entry.blob);
  await api(`/passwords/${entry.id}`, { method: "PATCH", json: { blob: await encryptJSON(entry.dek, { ...data, password }) } });
  invalidate();
}

async function linkEntry(id, url) {
  const e = (await ensureIndex()).entries.find((x) => x.id === id);
  if (!e) throw new Error("Entry not found.");
  await api(`/passwords/${id}`, {
    method: "PATCH",
    json: { nameBlob: await encryptJSON(e.folderKey, { site: e.site, label: e.label, url: new URL(url).origin }) },
  });
  invalidate();
}

// ---------- save prompts ----------

const pendingKey = (tabId) => `pending:${tabId}`;

async function capture(msg, sender) {
  const st = await getSession();
  if (!st) return { ignored: "locked" };
  const url = sender.tab.url;
  const host = hostOf(url);
  const settings = await getSettings();
  if (!settings.savePrompts || !isSecureUrl(url)) return { ignored: "off" };
  const { neverSave = [] } = await getLocal("neverSave");
  if (neverSave.includes(host)) return { ignored: "never" };
  const username = String(msg.username || "");
  const password = String(msg.password || "");
  if (!password) return { ignored: "empty" };

  const { entries } = await ensureIndex();
  const cands = matchEntries(entries, url).filter((e) => e.score >= 2 && !e.locked);
  const sameUser = cands.filter((e) => (username ? e.username.toLowerCase() === username.toLowerCase() : cands.length === 1));
  for (const e of sameUser) {
    if ((await decryptJSON(e.dek, e.blob)).password === password) return { ignored: "known" };
  }
  const action = sameUser.length ? "update" : "add";
  await chrome.storage.session.set({
    [pendingKey(sender.tab.id)]: {
      action, entryId: sameUser[0]?.id || null, host, url, username, password,
      site: sameUser[0]?.site || friendlySite(host), expires: Date.now() + PENDING_TTL,
    },
  });
  return { pending: true };
}

async function getPending(sender) {
  const key = pendingKey(sender.tab.id);
  const p = (await chrome.storage.session.get(key))[key];
  if (!p) return null;
  if (p.expires < Date.now()) { await chrome.storage.session.remove(key); return null; }
  return { action: p.action, host: p.host, username: p.username, site: p.site };
}

async function pendingDecision(decision, sender) {
  const key = pendingKey(sender.tab.id);
  const p = (await chrome.storage.session.get(key))[key];
  await chrome.storage.session.remove(key);
  if (!p || p.expires < Date.now()) return { ok: false };
  if (decision === "never") {
    const { neverSave = [] } = await getLocal("neverSave");
    await setLocal({ neverSave: [...new Set([...neverSave, p.host])] });
  } else if (decision === "save") {
    const entry = p.action === "update" ? (await ensureIndex()).entries.find((e) => e.id === p.entryId) : null;
    if (entry) await updatePassword(entry, p.password);
    else await addEntry({ site: p.site, url: new URL(p.url).origin, username: p.username, password: p.password });
    await touch();
    return { ok: true, saved: true };
  }
  return { ok: true };
}

// ---------- badge / clipboard ----------

async function setBadge(tabId, count) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#8839ef" });
    await chrome.action.setBadgeText({ tabId, text: count ? String(count) : "" });
  } catch { /* tab closed */ }
}

async function clearClipboard() {
  try {
    await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["CLIPBOARD"], justification: "Clear a copied password" });
  } catch { /* already open */ }
  try { await chrome.runtime.sendMessage({ target: "offscreen", type: "clear" }); } catch { /* ignore */ }
}

// ---------- message router ----------

const isTrusted = (s) => !!s?.url && s.url.startsWith(EXT_URL);
const isContent = (s) => !!s?.tab && s.frameId === 0 && !isTrusted(s);

async function handle(msg, sender) {
  const trusted = isTrusted(sender);
  const content = isContent(sender);
  if (!trusted && !content) throw new Error("Not allowed.");
  const need = (ok) => { if (!ok) throw new Error("Not allowed."); };

  switch (msg?.type) {
    case "status": {
      need(trusted);
      const st = await getSession();
      const { lastEmail = "" } = await getLocal("lastEmail");
      return { unlocked: !!st, email: st?.email || "", lastEmail };
    }
    case "login":
      need(trusted);
      await login(msg.email, msg.password);
      return { ok: true };
    case "lock":
      need(trusted);
      await lock();
      return { ok: true };

    case "getSettings": {
      const s = await getSettings();
      return trusted ? s : { inlineIcons: s.inlineIcons, savePrompts: s.savePrompts, autofillOnLoad: s.autofillOnLoad };
    }
    case "saveSettings":
      need(trusted);
      await setSettings(msg.patch || {});
      return { ok: true };

    case "list": {
      need(trusted);
      const { entries, lockedFolders } = await ensureIndex(!!msg.refresh);
      await touch();
      return { entries: entries.map(pub), lockedFolders: lockedFolders.map(({ id, name, path }) => ({ id, name, path })) };
    }

    case "matches": {
      const url = content ? sender.tab.url : msg.url;
      if (!(await getSession())) {
        if (content) await setBadge(sender.tab.id, 0);
        return { locked: true, matches: [] };
      }
      if (content && !isSecureUrl(url)) return { matches: [], insecure: true };
      const { entries } = await ensureIndex();
      const matches = matchEntries(entries, url).map(pub);
      if (content) await setBadge(sender.tab.id, matches.length);
      return { matches };
    }

    case "credentials": { // popup copy buttons
      need(trusted);
      const e = (await ensureIndex()).entries.find((x) => x.id === msg.id);
      if (!e) throw new Error("Entry not found.");
      const c = await credentialsOf(e, msg.extraPw);
      if (c.needExtra) return c;
      await touch();
      return { value: msg.field === "username" ? c.username : c.password };
    }

    case "contentFill": { // inline menu in a page
      need(content);
      const url = sender.tab.url;
      if (!isSecureUrl(url)) throw new Error("This page isn't using HTTPS, so VaultX won't fill it.");
      const { entries } = await ensureIndex();
      const e = matchEntries(entries, url).find((x) => x.id === msg.id);
      if (!e) throw new Error("That login doesn't belong to this site.");
      if (e.locked) throw new Error("This login has an extra password. Fill it from the VaultX toolbar popup.");
      await touch();
      return credentialsOf(e);
    }

    case "fillTab": { // popup "Fill" button
      need(trusted);
      const tab = await chrome.tabs.get(msg.tabId);
      if (!isSecureUrl(tab.url || "")) throw new Error("This page isn't using HTTPS, so VaultX won't fill it.");
      const { entries } = await ensureIndex();
      const e = matchEntries(entries, tab.url).find((x) => x.id === msg.id);
      if (!e) throw new Error("That login doesn't belong to this site.");
      const c = await credentialsOf(e, msg.extraPw);
      if (c.needExtra) return c;
      await chrome.tabs.sendMessage(msg.tabId, { type: "fill", username: c.username, password: c.password }, { frameId: 0 });
      await touch();
      return { ok: true };
    }

    case "link": { // "Use on this site": remember this site's address on an existing entry, then fill
      need(trusted);
      const tab = await chrome.tabs.get(msg.tabId);
      if (!isSecureUrl(tab.url || "")) throw new Error("This page isn't using HTTPS.");
      await linkEntry(msg.id, tab.url);
      await touch();
      return { ok: true };
    }

    case "add":
      need(trusted);
      await addEntry(msg);
      await touch();
      return { ok: true };

    case "unlockFolder": {
      need(trusted);
      const st = await getSession();
      const f = (await ensureIndex()).lockedFolders.find((x) => x.id === msg.id);
      if (!f) throw new Error("Folder not found.");
      try {
        await unpackKey(f.parentKey, f.keyBlob, true, await lockKeyFrom(msg.pw, f.lockSalt));
      } catch {
        throw new Error("Wrong extra password.");
      }
      await patchSession({ pws: { ...st.pws, [f.id]: msg.pw } });
      await ensureIndex(true);
      await touch();
      return { ok: true };
    }

    case "generate": {
      const s = await getSettings();
      return { password: generatePassword({ length: s.genLength, symbols: s.genSymbols, ...(msg.opts || {}) }) };
    }

    case "clipboardCopied": {
      need(trusted);
      const { clipboardClearSec } = await getSettings();
      if (clipboardClearSec > 0) chrome.alarms.create("clipclear", { delayInMinutes: Math.max(0.5, clipboardClearSec / 60) });
      return { ok: true };
    }

    case "capture":
      need(content);
      return capture(msg, sender);
    case "getPending":
      need(content);
      return getPending(sender);
    case "pendingDecision":
      need(content);
      return pendingDecision(msg.decision, sender);
    case "openPopup":
      need(content);
      try { await chrome.action.openPopup(); } catch { /* needs a focused browser window */ }
      return { ok: true };

    default:
      throw new Error("Unknown request.");
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === "offscreen") return false;
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: e?.message || String(e) }));
  return true;
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "autolock") lock();
  if (a.name === "clipclear") clearClipboard();
});

chrome.idle.setDetectionInterval(60);
chrome.idle.onStateChanged.addListener(async (state) => {
  if (state === "locked" && (await getSettings()).lockOnSystemLock) lock();
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (cmd !== "autofill") return;
  tab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (tab?.id != null) chrome.tabs.sendMessage(tab.id, { type: "autofill-best" }, { frameId: 0 }).catch(() => {});
});
