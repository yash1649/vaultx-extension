// Decides which saved logins belong to the page you're on.
// Entries made in the web app only have a site name (and optionally a URL), so we match on:
//   1. the entry's URL (exact host, then same registered domain)
//   2. the 20 well-known sites from the website dropdown (GitHub -> github.com, ...)
//   3. a site name that equals the page's domain name ("Amazon" on amazon.in)

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne", "go"]);

export const KNOWN = {
  Google: ["google.com"],
  Gmail: ["gmail.com", "google.com"],
  YouTube: ["youtube.com", "google.com"],
  Facebook: ["facebook.com", "fb.com", "messenger.com"],
  Instagram: ["instagram.com"],
  WhatsApp: ["whatsapp.com"],
  "X (Twitter)": ["x.com", "twitter.com"],
  LinkedIn: ["linkedin.com"],
  GitHub: ["github.com"],
  Microsoft: ["microsoft.com", "live.com", "office.com", "microsoftonline.com", "outlook.com", "azure.com", "xbox.com"],
  Apple: ["apple.com", "icloud.com"],
  Amazon: ["amazon.com", "amazon.in", "amazon.co.uk", "amazon.de"],
  Netflix: ["netflix.com"],
  Spotify: ["spotify.com"],
  Reddit: ["reddit.com"],
  Discord: ["discord.com"],
  PayPal: ["paypal.com"],
  Dropbox: ["dropbox.com"],
  Snapchat: ["snapchat.com"],
  Telegram: ["telegram.org", "t.me"],
};

export function hostOf(urlLike) {
  if (!urlLike) return "";
  const u = String(urlLike).trim();
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : "https://" + u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

// Registered domain, e.g. accounts.google.com -> google.com, shop.example.co.uk -> example.co.uk.
// Small heuristic instead of the full public suffix list.
export function baseDomain(host) {
  if (!host || !host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host)) return host;
  const p = host.split(".");
  const n = p.length;
  if (n >= 3 && p[n - 1].length === 2 && SECOND_LEVEL.has(p[n - 2])) return p.slice(-3).join(".");
  return p.slice(-2).join(".");
}

export const isSecureUrl = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
};

// Name to give a new entry created from a page.
export function friendlySite(host) {
  const base = baseDomain(host);
  for (const [name, domains] of Object.entries(KNOWN)) if (domains.some((d) => baseDomain(d) === base)) return name;
  const sld = (base.split(".")[0] || host || "Site");
  return sld.charAt(0).toUpperCase() + sld.slice(1);
}

// 0 = no match, higher = better.
export function scoreEntry(entry, pageUrl) {
  const host = hostOf(pageUrl);
  if (!host) return 0;
  const base = baseDomain(host);
  let best = 0;
  const eh = hostOf(entry.url);
  if (eh) {
    if (eh === host) best = 4;
    else if (baseDomain(eh) === base) best = 3;
  }
  for (const d of KNOWN[entry.site] || []) {
    if (d === host) best = Math.max(best, 3);
    else if (baseDomain(d) === base) best = Math.max(best, 2);
  }
  const name = String(entry.site || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (best === 0 && name.length >= 4 && name === base.split(".")[0]) best = 1;
  return best;
}

export function matchEntries(entries, pageUrl) {
  return entries
    .map((e) => ({ ...e, score: scoreEntry(e, pageUrl) }))
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score || a.site.localeCompare(b.site) || a.username.localeCompare(b.username));
}
