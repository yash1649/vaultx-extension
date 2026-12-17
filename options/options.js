import { getSettings, setSettings, getLocal, setLocal } from "../lib/settings.js";

const $ = (id) => document.getElementById(id);
const TEXT = ["apiUrl", "webUrl", "genLength"];
const SELECT = ["autoLockMin", "clipboardClearSec"];
const BOOL = ["lockOnSystemLock", "inlineIcons", "savePrompts", "autofillOnLoad", "genSymbols"];

async function load() {
  const s = await getSettings();
  for (const k of [...TEXT, ...SELECT]) $(k).value = s[k];
  for (const k of BOOL) $(k).checked = !!s[k];
  renderNever();
}

async function renderNever() {
  const { neverSave = [] } = await getLocal("neverSave");
  const box = $("never");
  box.replaceChildren();
  if (!neverSave.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "None. Choose “Never for this site” in a save prompt to add one.";
    box.append(p);
  }
  for (const host of neverSave) {
    const row = document.createElement("div");
    row.className = "hostrow";
    const name = document.createElement("span");
    name.textContent = host;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ghost";
    b.textContent = "Remove";
    b.onclick = async () => { await setLocal({ neverSave: neverSave.filter((h) => h !== host) }); renderNever(); };
    row.append(name, b);
    box.append(row);
  }
}

// Non-localhost servers need the browser's permission to be contacted.
async function ensureAccess(url) {
  const origins = [new URL(url).origin + "/*"];
  if (await chrome.permissions.contains({ origins })) return true;
  return chrome.permissions.request({ origins });
}

$("test").onclick = async () => {
  const msg = $("testMsg");
  msg.textContent = "Testing…";
  try {
    const url = $("apiUrl").value.replace(/\/+$/, "");
    if (!(await ensureAccess(url))) throw new Error("Permission to reach that address was declined.");
    const r = await fetch(url + "/api/health");
    msg.textContent = r.ok ? "Connected." : `The server answered with ${r.status}.`;
  } catch (e) {
    msg.textContent = e.message.includes("fetch") ? "Can't reach that address." : e.message;
  }
};

$("f").onsubmit = async (e) => {
  e.preventDefault();
  const msg = $("msg");
  try {
    for (const k of ["apiUrl", "webUrl"]) new URL($(k).value);
    if (!(await ensureAccess($("apiUrl").value))) throw new Error("Permission to reach the server address was declined.");
    const patch = {};
    for (const k of TEXT) patch[k] = k === "genLength" ? Math.min(64, Math.max(8, Number($(k).value) || 20)) : $(k).value.replace(/\/+$/, "");
    for (const k of SELECT) patch[k] = Number($(k).value);
    for (const k of BOOL) patch[k] = $(k).checked;
    await setSettings(patch);
    msg.textContent = "Saved.";
  } catch (err) {
    msg.textContent = err.message;
  }
};

load();
