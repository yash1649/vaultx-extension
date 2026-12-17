# VaultX browser extension

Fills and saves logins from your VaultX vault in Chrome, Edge and Brave (Manifest V3). There is no build step.

## Install (2 minutes)
1. Start VaultX as usual (`npm run dev`). The extension talks to the API at `http://localhost:5000` by default.
2. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**.
3. Click **Load unpacked** and choose this `extension/` folder.
4. Pin the VaultX icon, click it, and sign in with your VaultX email and master password.

Using a different server address? Open the extension's **Settings** (gear in the popup), set the API address and click
**Test connection**. The browser will ask permission to contact that address.

## Using it
| You want to | Do this |
|---|---|
| Fill a login | Click the VaultX icon in the login field and pick a login, **or** press `Ctrl+Shift+L` (`Cmd+Shift+L` on Mac), **or** open the popup and press `Enter` (the matching login is pre-selected) |
| Sign up with a strong password | Click the icon in the new-password field, choose **Suggest a strong password** |
| Save a new login | Sign in on any site. VaultX asks **Save password?** afterwards |
| Update a changed password | Same prompt, offered as **Update** when the username is already saved |
| Copy a username or password | Popup, **User** / **Pass** buttons. Passwords are cleared from the clipboard after 30 s |
| Find a login by name | Open the popup and type |
| Use an existing entry on a new site | Popup, **Use here** (remembers the site's address on that entry, then fills) |
| Use an entry with an extra password | Use the popup. VaultX asks for the extra password each time |
| Open an extra-locked folder | Popup, **Locked folders**, **Unlock** (lasts until VaultX locks) |

The toolbar badge shows how many saved logins match the current page.

**Tip:** add the optional *Website address* to your entries in the web app for the most reliable matching. The 20 sites in the
website dropdown (GitHub, Google, Amazon, ...) match without it.

## How it stays safe
- **Zero knowledge, like the web app.** Your master password is turned into keys inside the extension. The server only ever sees ciphertext.
  The extension uses the same key tree, so anything saved here opens in the web app and vice versa.
- **Unlocked state lives in `chrome.storage.session`:** memory only, never written to disk, wiped when the browser closes,
  and not readable by web pages or content scripts.
- **Auto-lock** after 30 minutes of inactivity (configurable), when the computer locks, or when you press the lock button.
  Locking wipes the key.
- **Pages never get your vault.** A web page only ever receives the one login you picked, and only if it matches that page's domain
  (checked again inside the extension, not just in the page). Look-alike domains (`github.com.evil.com`) don't match.
- **HTTPS only.** VaultX won't fill or offer to save on plain `http://` pages (except `localhost`).
- **No automatic submit.** Fill never presses Enter for you. Autofill on page load is off by default.
- The in-page icon, menu and save bar live in closed shadow DOM, so the page's scripts can't read or click them,
  and names from your vault are inserted as text, never as HTML.
- Clipboard clearing overwrites the clipboard after the timeout, even if you copied something else meanwhile (turn it off in Settings).

## Known limits
- Chromium browsers only. Firefox needs a different background-script setup.
- Fills the top-level page only, not login forms inside iframes.
- Login forms inside a page's own shadow DOM aren't detected.
- New logins are saved to your **Home** folder. Move them in the web app.
- New accounts and password-protected folders' *creation* still happen in the web app.
- Locked entries can't be filled from the in-page menu (the extra password is asked in the popup).
- The popup's "Open" shortcut needs a recent browser (the in-page "Unlock" button falls back to a hint on older ones).

## Tests
```
cd extension
npm install      # jsdom only; the extension itself has no dependencies
npm test
```
Four suites (58 checks): matching and generator, the service worker against a fake VaultX API (using the web app's own crypto to
create the vault), the content script, and the popup. They don't replace trying it in a real browser.

## Files
```
manifest.json            permissions, shortcuts
background.js            service worker: unlock, index, fill, save, auto-lock (the only place secrets are handled)
content/content.js       in-page icon + menu, fill, save prompt
popup/                   toolbar popup (login, search, fill, copy, add, generator)
options/                 settings page
lib/crypto.js, vault.js  copied from client/src (keep in sync!)
lib/match.js             which logins belong to which site
lib/generator.js         password generator
offscreen.*              clears the clipboard after a timeout
```
