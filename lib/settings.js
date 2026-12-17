export const DEFAULTS = {
  apiUrl: "http://localhost:5000", // VaultX API
  webUrl: "http://localhost:5173", // VaultX web app (for "Open VaultX")
  autoLockMin: 30, // 0 = stay unlocked until the browser closes
  lockOnSystemLock: true,
  clipboardClearSec: 30, // 0 = never
  inlineIcons: true,
  savePrompts: true,
  autofillOnLoad: false,
  genLength: 20,
  genSymbols: true,
};

export async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...settings };
}
export const setSettings = async (patch) => chrome.storage.local.set({ settings: { ...(await getSettings()), ...patch } });
export const getLocal = (keys) => chrome.storage.local.get(keys);
export const setLocal = (obj) => chrome.storage.local.set(obj);
