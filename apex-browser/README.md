# Apex Browser V1.3

An original Electron desktop browser with per-profile proxy and fingerprint
management, for Windows 10/11 64-bit. Inspired by the multi-profile browser
feature set; all code, branding and UI text are original.

**V1.3 changes (2026-11-30) — blank-white launched window FIXED:**
- Launched profile windows now have a real browser: tab strip + toolbar
  (back / forward / reload / address bar) + one `BrowserView` per tab —
  see [V1.3: Browser chrome, proxy auth & error page](#v13-browser-chrome-proxy-auth--error-page)
  below.
- Proxy login (username/password) challenges are now answered from the
  profile's stored proxy credentials instead of hanging on a blank page.
- A failed page load now shows an in-window error page (Hinglish reason,
  failed URL, error code, proxy-check result) with a working Retry
  button — never a blank white window again.
- First tab is still `https://whatismyipaddress.com` (V1.2), now
  verified end to end through the new browser window.
- **Manager verification (2026-11-30):** every V1.3 point re-traced in
  code, full suite **23 PASS, 0 FAIL**, headless launch verified on
  Linux. The 8th IPC channel `apex:browser:switch-tab` is ACCEPTED as
  intentional (clickable tabs are impossible without it). See
  TEST-REPORT.md, "V1.3 update" section, for the per-point verdicts.
- Check-before-launch proxy gating, auto-open
  `https://whatismyipaddress.com` as the first tab, and persistent Gmail
  login (Chrome jaisa) — see [V1.2: Launch flow](#v12-launch-flow) below.
- **App logo:** the APEX AI MEDIA logo (gold A, white AI, black background)
  is now the app icon everywhere — see [App logo](#app-logo) below.
  The old default Electron icon / `build/icon-placeholder.txt` are gone.

**V1.1 change (2026-11-30):** 1 profile can now store and switch between
up to **3 Gmail accounts** (was 1 Gmail per profile in V1). See
[Gmail accounts](#gmail-accounts-max-3-per-profile) below. Everything else
— Public 10 free profiles / Admin unlimited, proxy + fail-closed
kill-switch, fingerprint, settings, pricing — is unchanged.

## Requirements

- Windows 10/11 64-bit (also builds/runs on Linux for development)
- Node.js 20+ and npm

## Install

```powershell
cd apex-browser
npm install
```

## Run (development)

```powershell
npm start
```

This launches Electron with `main.js`, which opens the app shell
(`renderer/index.html`) at 1280×860.

## Build a Windows installer

```powershell
npm run build:win
```

Output goes to `dist/` (NSIS installer, x64). Linux build:

```bash
npm run build:linux
```

**Ready-made Windows exe (no build on your PC):** this folder lives in the
APEX-AI-MEDIA repo under `apex-browser/`. Every push to it triggers the
GitHub Actions workflow
`.github/workflows/build-apex-browser-windows.yml` (repo root), which builds
the installer on a Windows runner and attaches it to the
`apex-browser-v1.3.0` GitHub Release — download the setup exe there and
install. The workflow also restores the app icons from
`build/icon.png.b64` (binary icons cannot be pushed through the GitHub
connector, so the PNG travels as base64 text and the ICO is regenerated).

## Test

```bash
npm test
```

Runs `node tests/run-all.js` (test harness owned by the test agent).

## V1.3: Browser chrome, proxy auth & error page

### What was broken
Starting a profile opened a bare `BrowserWindow` that called
`win.loadURL(startUrl)` with no toolbar, no tabs, no address bar and
no load-failure handling. On Windows the launched window showed only
the File/Edit/View/Window/Help menu and a **blank white page** — the
user could not navigate, could not see which page was loading, and a
dead proxy or a proxy login challenge left the window blank forever.

### What changed
- **(a) Browser toolbar / tabs / address bar** — new
  `src/browser-window.js`: one `BrowserWindow` loads
  `renderer/profile-browser.html` as the top chrome (36px tab strip +
  48px toolbar = 84px, matching `TOOLBAR_HEIGHT` in the module and
  `#tab-bar`/`#toolbar` heights in `renderer/profile-browser.css`),
  with one Electron `BrowserView` per tab below it. `main.js`
  `launchProfile()` now `await`s `createProfileBrowserWindow()` with
  partition `persist:apex-<id>`, fingerprint user agent, per-profile
  preload, `build/icon.png`, title `<profile name> — Apex Browser`,
  `startUrl`, fingerprint inject script, `onTabState` /
  `onLoadError` callbacks and the fingerprint window size — and throws
  loudly instead of opening a bare window if the module is not ready.
  IPC (renderer ↔ main, via `renderer/profile-browser-preload.js`,
  context-isolated, no Node/secrets in the renderer):
  `apex:browser:navigate/back/forward/reload/new-tab/close-tab/switch-tab/get-state`
  + push `apex:browser:state`. **Note — 8 channels, not 7:**
  `apex:browser:switch-tab(id)` is intentional and required; without
  it tabs are display-only (no other channel can activate an existing
  tab — `navigate` would load the URL into the wrong tab). It takes
  only a tab id, the same safe class as `close-tab`. Address bar:
  empty input → IP-check URL, bare domain → `https://…`, anything
  else → Google search. `target="_blank"` links open as a new tab in
  the same window instead of spawning a bare window.
- **(b) Proxy check-before-launch + visible result** — unchanged from
  V1.2, re-verified: `main.js` runs the proxy check before any window
  is created and throws the block error on failure (no window, no
  direct internet). The main window now shows "Proxy check kar rahe
  hain…" while it runs, then `Connected — IP • Country • Timezone •
  Ping` on pass, or the block error verbatim on fail, in the
  persistent `#launch-status` banner (not just a 4-second toast), and
  the failure also stays under the profile's Ready badge until a later
  launch succeeds.
- **(c) First tab** — `https://whatismyipaddress.com`, exact, no
  trailing slash. Chain verified: `src/launch.js` `IP_CHECK_URL` →
  `getLaunchConfig().startUrl` → `main.js launchProfile()` (fallback
  in `main.js` also `https://whatismyipaddress.com`) →
  `createProfileBrowserWindow({ startUrl })` → first tab. (Only when
  the user turns "Open whatismyipaddress.com on launch" OFF does the
  first tab fall back to `https://example.com/` — that is the
  documented OFF behaviour, not a bug.)
- **(d) Proxy auth** — new in V1.3: `src/launch.js`
  `getProxyAuthCredentials(profile)` reads the profile's stored proxy
  username/password; `main.js` has an app-level `login` handler that
  answers **proxy challenges only** (`authInfo.isProxy` — website
  logins are left to Electron's normal dialog). The handler finds the
  profile by the challenging `webContents` — by window match, or by
  session-partition match (`persist:apex-<id>`), so tab `BrowserView`
  webContents are found, not just the main window. With credentials it
  answers the challenge; without them it cancels the challenge and
  shows the error page (`proxy-auth-missing`) instead of hanging blank.
- **(e) Error page** — new `src/error-page.js`: self-contained HTML
  (inline CSS only, no external resources — renders even with a dead
  proxy) with a Hinglish reason, the failed URL, the error code, and
  the proxy-check result block. `main.js` `onLoadError` →
  `handleProfileLoadError` → `showProfileErrorPage` loads it as a
  `data:` URL into **the failed tab's `BrowserView` only** — never
  into the toolbar renderer and never as a blank page. Aborted loads
  (`ERR_ABORTED`) and loads of the error page itself are ignored.
  **Retry:** the error page lives in a tab view whose preload does
  NOT expose `window.apexBrowser`, so the Retry button navigates
  directly back to the failed URL (`APEX_RETRY_URL` embedded in the
  page) — never a reload of the error page itself. `main.js` also
  exposes `apex:profile-browser:retry` for any future tab-view preload
  that wires a retry hook; it reloads the profile tab's last real URL
  via the browser-window handle. No new scope was added in V1.3.
- **(f) Persistent Gmail login** — unchanged, re-verified: session
  partition `persist:apex-<id>`, no storage-clearing call anywhere in
  `main.js`/`src/`, `clearOnClose` / `clearStorageOnClose` always
  `false`, max 3 Gmail accounts per profile (4th blocked).
- **(g) Logo / icon + packaging** — unchanged, re-verified:
  `build/icon.png` MD5-identical to the APEX AI MEDIA source logo,
  `build/icon.ico` with 6 sizes, `win.icon` / `linux.icon` and `files`
  correct in both build configs, placeholder gone, no code signing.

### Exact Windows verification steps (V1.3)
1. On a Windows 10/11 64-bit PC: `cd apex-browser`, `npm install`,
   `npm run build:win`. Install from
   `dist\Apex Browser-1.3.0-setup-x64.exe` (or run the portable exe).
   Confirm the installer/exe shows the APEX AI MEDIA logo.
2. Open Apex Browser. Create a profile (e.g. `USA 1`), Proxy > Custom,
   SOCKS5, paste the USA proxy as `ip:port:username:password`, click
   **Check Proxy** — expect Connected with IP / United States /
   timezone America/New_York and a ping value.
3. Click **Start**. The main window must show "Proxy check kar rahe
   hain…" then `Connected — IP • Country • Timezone • Ping`.
4. The launched window must show a **toolbar at the top**: tab strip
   with one tab, back / forward / reload buttons, and an address bar
   showing `https://whatismyipaddress.com`. **No blank white window.**
5. First tab: `whatismyipaddress.com` must load and show the **proxy
   IP and United States** (not your real IP / country).
6. In the address bar type `youtube.com` and press Enter — YouTube
   must load. Then `facebook.com` — Facebook must load. Click the `+`
   button for a new tab, click between tabs — tab switching must work.
7. Sign in to Gmail/YouTube once in the launched browser. Close the
   browser window, click **Start** again — Gmail must still be logged
   in (Chrome jaisa).
8. Error page (optional, needs a dead proxy): point a profile at a
   dead proxy, Start — the launch is blocked with the proxy error. Or
   with a live proxy, type a bad address (e.g. `http://127.0.0.1:9/`)
   in the launched browser's address bar — an in-window error page
   must appear (Hinglish reason + failed URL + error code), with a
   working **Retry** button that reloads the failed URL. The toolbar
   must stay visible the whole time.
9. Free-limit check: Public build allows 10 profiles (11th blocked
   with "Maximum profiles used — Upgrade"); Admin build unlimited.

## V1.2: Launch flow

### 1. Check proxy before launch (Incogniton jaisa, easy)
Proxy setup stays as easy as V1 — one field
`ip:port:username:password` auto-splits into username/password,
HTTP / HTTPS / SOCKS5 selector, Check Proxy button showing Connected,
IP, Country, Timezone, Ping. NEW: when you click **Start / Launch
Browser**, Check Proxy runs FIRST. If the proxy fails / is dead /
times out, the launch is BLOCKED with the error "Proxy kaam nahi kar
rahi — check karo, browser open nahi hoga" and the browser never opens
on direct internet (fail-closed). If it passes, the Connected result
(IP + country) is shown briefly and then the browser launches. The
standalone Check Proxy button still works on its own.

### 2. Auto-open whatismyipaddress.com on launch
The first tab of every launched profile browser opens
**https://whatismyipaddress.com** exactly, so you instantly see
whether the IP changed and which country (USA or whichever proxy
country) it shows. Setting "Open whatismyipaddress.com on launch",
default ON — toggleable in Settings and per-profile (profile dialog >
Extra tab). Turn it OFF and the first tab falls back to example.com.

### 3. Persistent Gmail login (Chrome jaisa)
Gmail stays logged in when the browser is closed and reopened — no
repeated logout. Each profile has its own persistent session partition
(`persist:apex-<id>`), cookies / local storage are NEVER cleared on
close, restore sessions is ON by default, and save passwords/history
are ON by default. Setting "Keep me logged in (save Gmail session)",
default ON — toggleable in Settings and per-profile (Extra tab).
Sign in once in the launched browser (Google / YouTube sign-in); the
login lives in the browser cookies/storage after that. **Gmail
passwords are never stored** in `profiles.json` or any file.

**How to use it on Windows:** create a profile, Proxy > Custom,
Connection type SOCKS5, paste the USA proxy as
`ip:port:username:password`, click Check Proxy — expect Connected with
IP / United States / timezone America/New_York and a ping value. Click
Start — the proxy is checked again first; on pass the browser opens
with `https://whatismyipaddress.com` as the first tab (check the IP +
country there), then sign in to Gmail/YouTube once. Close the browser
and Start again — Gmail must still be logged in.

## App logo

The APEX AI MEDIA logo (gold A, white AI, black background, text
"APEX AI MEDIA") is the Apex Browser logo everywhere:

- `build/icon.png` — the logo (1254x1254 PNG, copied byte-identical
  from the user's source file).
- `build/icon.ico` — Windows icon with all six sizes (256, 128, 64,
  48, 32, 16), generated from the logo.
- Windows installer + exe icon: `build/icon.ico` (set in
  `build/electron-builder.json` and `package.json` under `win.icon` —
  NSIS + portable use it, so the logo shows on install).
- Linux AppImage icon: `build/icon.png` (`linux.icon`).
- App window icon: `main.js` sets `build/icon.png` on the main window
  and every profile window.
- The old default Electron icon and `build/icon-placeholder.txt` were
  removed in V1.2.
- Tests: `tests/icon.test.js` (8 checks: files exist, ICO sizes,
  build configs point to them, window icon wired, placeholder gone).

## Gmail accounts (max 3 per profile)

Each profile can store **up to 3 Gmail accounts** (minimum 3 allowed as
requested — a profile may hold 0, 1, 2 or 3; a 4th is blocked with the
message "Maximum 3 Gmail accounts per profile — remove one before adding
another").

- Only the Gmail **address label + login state** are stored in
  `profiles.json` (`gmailAccounts: [{ id, label, email, active, addedAt }]`).
  **Gmail passwords are never stored** — sign in inside the launched
  browser; any input carrying a password field is rejected.
- Only **one Gmail is active at a time**. Switching changes the active
  account; removing the active one makes the first remaining account
  active, and frees the slot for a new Gmail.
- **Warning (shown in the UI whenever a 2nd or 3rd Gmail is added):**
  "Google can link multiple Gmails in the same profile — 1 Gmail per
  profile is safest for YouTube multi-channel, 3 is allowed as you
  requested." The 1-Gmail-per-profile safety recommendation is NOT
  removed — 3 is allowed because the user asked for it.
- **How to use it on Windows:** open a profile (Edit, or row menu >
  Gmail Accounts) > tab "Gmail (max 3)" > enter a Gmail address +
  optional label > Add Gmail. Switch / Remove with the buttons next to
  each account. Then Start the profile and sign in to the active Gmail
  in the launched browser (YouTube / Google sign-in). To use another
  Gmail, Switch it in the profile dialog first, then Start the profile.
- The profile table shows the Gmail count per profile (`0/3`, `1/3`,
  `2/3`, `3/3`) plus the active account's label.

## Editions

- **Public** (default): maximum **10 profiles** (free).
- **Admin**: unlimited profiles.

Set the edition with the `APEX_EDITION` environment variable
(`public` or `admin`), or through Settings once the settings module
is present:

```powershell
$env:APEX_EDITION="admin"; npm start
```

## Profiles

Profiles are stored as JSON in the Electron user-data folder
(`%APPDATA%\Apex Browser\profiles.json` on Windows) via
`src/storage.js` (atomic writes). Each profile has its own session
partition (`persist:apex-<id>`), so cookies/storage are isolated.

A profile with a proxy mode other than `none` will not launch until
the proxy module (`src/proxy.js`) is present and can apply the proxy.
Fingerprinting falls back to a default Windows user agent when
`src/fingerprint.js` is not present yet.

## Project layout

| File | Purpose |
| --- | --- |
| `main.js` | Electron main process, windows, IPC |
| `preload.js` | `window.apex` bridge (safe IPC only) |
| `renderer/` | App-shell UI (HTML/CSS/JS) |
| `src/profiles.js` | Profile CRUD + free-limit enforcement + Gmail accounts (V1.1, max 3) |
| `src/browser-window.js` | V1.3 profile browser window: toolbar + tabs + BrowserView per tab (8 IPC channels incl. switch-tab) |
| `src/error-page.js` | V1.3 in-window error page (self-contained HTML, Hinglish reasons, Retry to failed URL) |
| `renderer/profile-browser.html` / `.css` / `.js` / `profile-browser-preload.js` | V1.3 toolbar renderer + context-isolated `window.apexBrowser` bridge |
| `src/launch.js` | V1.2 launch logic: check-before-launch gate, IP-check first tab, persistent login; V1.3: `getProxyAuthCredentials()` |
| `src/settings.js` | Settings + plans (V1.2: launch block — check/IP-check/keep-logged-in, all ON) |
| `build/icon.png` / `build/icon.ico` | APEX AI MEDIA logo — window icon (PNG) + Windows installer/exe icon (ICO, 6 sizes) |
| `tests/launch.test.js` | V1.2 launch tests (17 checks: gate blocks dead proxy, exact IP-check URL, persistence flags) |
| `tests/icon.test.js` | Logo tests (8 checks: icon files, ICO sizes, build config, window icon, placeholder gone) |
| `src/storage.js` | Atomic JSON load/save (generic — no schema change needed for V1.1) |
| `tests/gmail.test.js` | V1.1 Gmail tests (11 checks: limit, duplicate, password-never-stored, switch/remove, legacy load, clone) |
| `src/proxy.js` | *(other agent)* proxy check/apply |
| `src/fingerprint.js` | *(other agent)* fingerprint generation |
| `src/settings.js` | *(other agent)* settings + plans |

## Notes

- No real proxy credentials, proxy IPs or user emails are included
  anywhere in this repo — examples use placeholders such as
  `203.0.113.10:1080` and `user@example.com`.
- This code was authored on Linux; Windows compatibility is by
  construction (Electron + `path` handling + electron-builder NSIS
  target), not by a Windows test run.
