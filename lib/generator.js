// Random password generator (crypto.getRandomValues, no modulo bias).
const SETS = {
  lower: "abcdefghijkmnpqrstuvwxyz",
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  digits: "23456789",
  symbols: "!@#$%^&*-_=+?",
};
const FULL = { lower: "abcdefghijklmnopqrstuvwxyz", upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", digits: "0123456789", symbols: SETS.symbols };

function randInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return buf[0] % max;
}

export function generatePassword({ length = 20, lower = true, upper = true, digits = true, symbols = true, avoidAmbiguous = true } = {}) {
  const sets = avoidAmbiguous ? SETS : FULL;
  const on = Object.entries({ lower, upper, digits, symbols }).filter(([, v]) => v).map(([k]) => sets[k]);
  if (on.length === 0) on.push(sets.lower);
  const len = Math.min(64, Math.max(8, Number(length) || 20));
  const all = on.join("");
  const chars = on.map((s) => s[randInt(s.length)]); // at least one from every chosen set
  while (chars.length < len) chars.push(all[randInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
