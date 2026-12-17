// Shared helpers for folders, passwords and files: keys, extra-password locks, moving.
import { newKey, newSalt, lockKeyFrom, packKey, unpackKey, rewrapKey, encryptJSON, decryptJSON } from "./crypto.js";

// New random key for a folder/item, wrapped for storage. lockPw is optional.
export async function createItemKey(parentKey, lockPw) {
  const dek = await newKey();
  if (!lockPw) return { dek, keyBlob: await packKey(parentKey, dek, null), locked: false, lockSalt: null };
  const lockSalt = newSalt();
  const keyBlob = await packKey(parentKey, dek, await lockKeyFrom(lockPw, lockSalt));
  return { dek, keyBlob, locked: true, lockSalt };
}

// Get a folder's or item's key. Asks for the extra password if it is locked.
// Returns null if the person cancels.
export async function getDek(ask, parentKey, node, label) {
  let lockKey = null;
  if (node.locked) {
    const pw = await ask(`Extra password for “${label}”`);
    if (pw == null) return null;
    lockKey = await lockKeyFrom(pw, node.lockSalt);
  }
  try {
    return await unpackKey(parentKey, node.keyBlob, node.locked, lockKey);
  } catch {
    throw new Error("Wrong extra password.");
  }
}

// Fields to save to add an extra password to an unlocked folder/item.
export async function addLock(ask, parentKey, node, label) {
  const pw = await ask(`Choose an extra password for “${label}”`, { confirm: true });
  if (!pw) return null;
  const key = await unpackKey(parentKey, node.keyBlob, false, null);
  const lockSalt = newSalt();
  return { keyBlob: await packKey(parentKey, key, await lockKeyFrom(pw, lockSalt)), locked: true, lockSalt };
}

// Fields to save to remove the extra password (needs the current one).
export async function removeLock(ask, parentKey, node, label) {
  const key = await getDek(ask, parentKey, node, label);
  if (!key) return null;
  return { keyBlob: await packKey(parentKey, key, null), locked: false, lockSalt: null };
}

// Fields to save to move an item into another folder (re-encrypts its name, re-wraps its key).
export async function moveFields(ctx, item, destValue) {
  const dest = await ctx.resolveDest(destValue);
  if (!dest) return null;
  const meta = await decryptJSON(ctx.key, item.nameBlob);
  return {
    folder: dest.id,
    nameBlob: await encryptJSON(dest.key, meta),
    keyBlob: await rewrapKey(ctx.key, dest.key, item.keyBlob),
  };
}
