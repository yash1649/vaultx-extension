// Copied from client/src/crypto.js. Keep the two in sync: the extension must derive exactly the same keys
// and use the same wrapping format as the web app, or it can't read the vault.
// Differences: deriveKeys also returns the master key's raw bytes (rawKey) so the unlocked state can live in
// chrome.storage.session (memory only, cleared when the browser closes), and importMaster() restores it.
// All encryption happens in the browser (Web Crypto). The server only stores ciphertext.
//
// Key hierarchy:
//   master key (from your master password)
//     └─ folder key  (random, wrapped by its parent's key)
//          └─ item key (random per password entry / file, wrapped by the folder key)
// An "extra password" adds one more wrapping layer around a folder or item key.
const enc = new TextEncoder();
const dec = new TextDecoder();
const ITERATIONS = 310000;

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));

// One password -> two independent secrets:
//   authHash : sent to the server to log in (server stores only a bcrypt of it)
//   encKey   : AES-256-GCM master key that never leaves this browser tab
export async function deriveKeys(email, password) {
  const e = email.trim().toLowerCase();
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits", "deriveKey"]);
  const authBits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode("vaultx-auth:" + e), iterations: ITERATIONS, hash: "SHA-256" },
    base,
    256
  );
  const extractableKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode("vaultx-enc:" + e), iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const rawKey = toB64(new Uint8Array(await crypto.subtle.exportKey("raw", extractableKey)));
  return { authHash: toHex(authBits), encKey: await importMaster(rawKey), rawKey };
}

// Restore the master key from its stored raw bytes (non-extractable once imported).
export const importMaster = (rawB64) =>
  crypto.subtle.importKey("raw", fromB64(rawB64), "AES-GCM", false, ["encrypt", "decrypt"]);

async function encryptBytes(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return out;
}

async function decryptBytes(key, bytes) {
  const u8 = new Uint8Array(bytes);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: u8.slice(0, 12) }, key, u8.slice(12));
}

export async function encryptJSON(key, obj) {
  return toB64(await encryptBytes(key, enc.encode(JSON.stringify(obj))));
}

export async function decryptJSON(key, b64) {
  return JSON.parse(dec.decode(await decryptBytes(key, fromB64(b64))));
}

export async function encryptFile(key, file) {
  const bytes = await encryptBytes(key, new Uint8Array(await file.arrayBuffer()));
  return new Blob([bytes], { type: "application/octet-stream" });
}

export const decryptFile = (key, arrayBuffer) => decryptBytes(key, arrayBuffer);

// ---------- keys for folders and items ----------

export const newKey = () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
export const newSalt = () => toB64(crypto.getRandomValues(new Uint8Array(16)));

// Key derived from an extra password (folder/file lock).
export async function lockKeyFrom(password, saltB64) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: fromB64(saltB64), iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

// Wrap `key` with the parent key. If lockKey is given, wrap with it first (extra layer).
export async function packKey(parentKey, key, lockKey) {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const inner = lockKey ? enc.encode(toB64(await encryptBytes(lockKey, raw))) : raw;
  return toB64(await encryptBytes(parentKey, inner));
}

// Reverse of packKey. Throws if a key is wrong.
export async function unpackKey(parentKey, blob, locked, lockKey) {
  let bytes = new Uint8Array(await decryptBytes(parentKey, fromB64(blob)));
  if (locked) bytes = new Uint8Array(await decryptBytes(lockKey, fromB64(dec.decode(bytes))));
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", true, ["encrypt", "decrypt"]);
}

// Move a wrapped key to a new parent without needing the extra password.
export async function rewrapKey(oldParent, newParent, blob) {
  const bytes = new Uint8Array(await decryptBytes(oldParent, fromB64(blob)));
  return toB64(await encryptBytes(newParent, bytes));
}
