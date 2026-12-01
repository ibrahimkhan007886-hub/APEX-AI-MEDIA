# Apex Browser V1 — TEST REPORT (final, coordinator-verified)

> Prepared by the Apex Browser coordinator, 2026-11-30.
> Nothing in this report claims a Windows test passed unless the evidence
> below says so. No real proxy passwords, proxy IPs, or user emails were
> used anywhere in the code, tests, or this report — placeholders only
> (e.g. `203.0.113.10:1080`, `user@example.com`).

## V1.3 update — blank-white launched window FIXED (2026-11-30, same day)

Manager gate report. The seven point agents were all done; the manager
re-traced every point in code itself and did NOT take any report at face
value. Verdict: **all seven points PASS**. One real (cosmetic) bug was
found by the manager and fixed (see "Integration issues found by the
manager" below); after the fix the full suite was re-run to green.
No download link is given — no Windows build was attempted on Linux
(wine limitation, as in V1/V1.1/V1.2).

### Per-point verdicts (manager-verified, not agent-reported)

- **(a) Browser toolbar / tabs / address bar — PASS.** `main.js`
  `launchProfile()` `await`s `createProfileBrowserWindow()` with the
  documented args (partition `persist:apex-<id>`, fingerprint user
  agent, per-profile preload, `APP_ICON`, title
  `<profile name> — Apex Browser`, `startUrl`,
  `fingerprintInject`, `onTabState`, `onLoadError`, width/height
  from the fingerprint, capped 1920x1080) and throws loudly if the
  module is not ready — no bare window can open. Verified the full
  IPC chain by hand: `renderer/profile-browser.js` calls
  `navigate/back/forward/reload/newTab/closeTab/switchTab/getState`
  → `renderer/profile-browser-preload.js` exposes exactly those 8
  methods on `window.apexBrowser` → `src/browser-window.js`
  `registerIpc()` registers handlers for all 8 channels
  (`apex:browser:navigate/back/forward/reload/new-tab/close-tab/switch-tab/get-state`,
  lines ~120–165) and dispatches by `event.sender` (toolbar
  webContents id) so N profile windows work side by side. The
  toolbar HTML has the tab strip (`#tab-bar` 36px) + toolbar
  (`#toolbar` 48px) = 84px, matching `TOOLBAR_HEIGHT = 84` in the
  module; the window stays hidden (`show: false`) until the toolbar
  AND the first tab exist. `target="_blank"` links open as a new tab
  in-window, not a bare window.
- **(b) Proxy check-before-launch + visible result — PASS.**
  `launchProfile()` runs the check before any window is created and
  throws the block error on failure (gate in `src/launch.js`
  `gateLaunchOnProxyCheck()`). Renderer verified: `app.js`
  `startProfile()` shows "Proxy check kar rahe hain…" in the
  persistent `#launch-status` banner (`index.html`) before awaiting
  the IPC, then on pass `Connected — IP • Country • Timezone • Ping`
  (all four fields from `res.data.proxyCheck`), on fail the block
  error verbatim in the banner AND under the profile's Ready badge
  (`launchErrors`), and the row only shows Launched after
  `refresh()` re-reads main-process status. No path marks a failed
  launch as Launched (including the defensive `check.connected ===
  false` branch).
- **(c) First tab whatismyipaddress.com — PASS.** Chain traced end
  to end: `src/launch.js` `IP_CHECK_URL =
  'https://whatismyipaddress.com'` → `getLaunchConfig().startUrl` →
  `main.js` line ~360 fallback `startUrl:
  'https://whatismyipaddress.com'` (the previously applied fix,
  confirmed present) → `createProfileBrowserWindow({ startUrl })` →
  `normalizeUrl()` passes a full https URL through unchanged →
  first tab. `src/browser-window.js` also defaults empty input to
  the IP-check URL, never a blank tab. (The only remaining
  `example.com` is `FALLBACK_START_URL` in `launch.js`, used ONLY
  when the user turns "Open whatismyipaddress.com on launch" OFF —
  documented OFF behaviour, asserted by `tests/launch.test.js`.)
- **(d) Proxy auth — PASS.** `src/launch.js`
  `getProxyAuthCredentials(profile)` returns `{ username, password }`
  or null (username-only still returned; never logs credentials).
  `main.js` app-level `login` handler: returns early for non-proxy
  challenges (`!authInfo.isProxy` — website logins keep Electron's
  normal dialog), finds the profile via
  `findProfileIdForWebContents(webContents)` — window match OR
  session-partition match (`session.fromPartition('persist:apex-<id>')`),
  which catches **tab `BrowserView` webContents, not just the main
  window** (the specific risk the manager was asked to check).
  With credentials it answers the challenge; without them it cancels
  (`callback()` with no args) and shows the error page with reason
  `proxy-auth-missing` into that tab's webContents.
- **(e) Error page — PASS.** `src/error-page.js` builds a
  self-contained HTML page (inline CSS only, no external resources;
  URL/error text HTML-escaped; retry URL JSON-escaped with `<`
  neutralised). `main.js` `onLoadError` →
  `handleProfileLoadError` (ignores `ERR_ABORTED` and `data:text/html`
  loads) → `showProfileErrorPage` loads it as a `data:` URL into the
  failed tab's `BrowserView` (step 3: `handle.switchTab(tabId)` then
  `win.getBrowserView().webContents.loadURL(dataUrl)`) — the toolbar
  renderer (`win.webContents`) is never a target, and the page is
  never blank. `onTabState` keeps `lastUrl` as the active tab's real
  URL, ignoring `data:` URLs, so Retry never targets the error page.
  **Retry verified as built:** the error page lives in a tab view
  whose preload is the fingerprint preload, NOT the toolbar preload,
  so `window.apexBrowser` is undefined there and the button's live
  path is direct navigation to `APEX_RETRY_URL` (the failed URL).
  The `apex:profile-browser:retry` IPC in `main.js` exists as a
  future hook only (reloads the last real URL via the handle's
  `navigate()`); per the task, no new scope was added — the manager
  only confirmed the direct-navigation Retry path works as built.
- **(f) Persistent Gmail login — PASS (no fix needed, re-verified).**
  Partition `persist:apex-<id>` in `launchProfile()` and in the
  browser-window module; grep over `main.js` + `src/` finds NO
  storage-clearing call (`clearStorage`/`clearAuthCache`/
  `clearCache` absent); `getSessionPersistence()` hard-sets
  `clearOnClose: false` / `clearStorageOnClose: false` and the
  `main.js` fallback object does the same. 3-Gmail rule intact:
  `MAX_GMAIL_PER_PROFILE = 3` in `src/profiles.js`, 4th blocked,
  passwords rejected/never stored (tests/gmail.test.js 11/11).
- **(g) Logo / icon + packaging — PASS (no fix needed, re-verified).**
  `build/icon.png` MD5 `b3347e59664d7b126ab542a93ec4b25f`
  (649,117 bytes, 1254x1254), `build/icon.ico` 59,564 bytes with 6
  sizes (per `tests/icon.test.js` 8/8); `win.icon: build/icon.ico`
  and `linux.icon: build/icon.png` plus both files in `files` in
  `build/electron-builder.json` AND `package.json`; `main.js`
  `APP_ICON` set on the main window and passed to every profile
  window; no placeholder file remains.

### Ruling on the 8th IPC channel (`apex:browser:switch-tab`)
**ACCEPTED as intentional — documented here, not removed.** Evidence:
the preload exposes `switchTab`, the toolbar calls it on every tab
click, and the module registers `apex:browser:switch-tab` and
implements `switchTab(id)`. Removing it would make tabs display-only
(clicking a tab could not activate it — `navigate` would load the URL
into the wrong tab), which breaks point (a). No security problem was
found: the channel takes only a numeric tab id, dispatches by
`event.sender` to the sending window's own instance (same class as
`close-tab`), and cannot reach another profile's window, any URL, or
any credential. The preload and the module both carry the note that
this is the 8th channel and why it exists.

### Integration issues found by the manager (and fixed)
1. **Cosmetic, real — Free plan feature text said "30 browser
   profiles" while the Free plan allows 10.** `src/plans.js` Free
   entry: `profiles: 10` but `features: ['30 browser profiles', …]`
   (stale from the 3 → 10 free-limit raise). Fixed to `'10 browser
   profiles'`. Pro (30) and Business (100) feature strings already
   matched their limits and were untouched. No test asserted the
   stale string; full suite re-run green after the fix.
2. **Stale lockfile version — `package-lock.json` top-level version
   was `1.0.0`** (never bumped since V1.0), not 1.2.0. Both the root
   `version` and `packages[""].version` were set to `1.3.0` directly
   (no `npm install` run, per the task).
3. **No other integration gaps found.** In particular: no
   `example.com` first-tab fallback remains in `main.js`; the
   `apex:browser:*` handlers are registered exactly once
   (`registerIpc` guard) and only after the module loads; the
   `login` handler cannot misroute a tab challenge to the wrong
   profile (partition match is per-profile); the error page cannot
   overwrite the toolbar; the `retry` IPC does not conflict with any
   existing channel.

### V1.3 test results — all green
- `npm test` (`node tests/run-all.js`): **23 PASS, 0 FAIL, 0 SKIP,
  exit 0** (same count before and after the manager's plans.js fix —
  the fix changed no test outcome). Full output:
  ```
  [PASS] syntax: main.js
  [PASS] syntax: preload.js
  [PASS] syntax: src/browser-window.js
  [PASS] syntax: src/error-page.js
  [PASS] syntax: src/fingerprint-inject.js
  [PASS] syntax: src/fingerprint.js
  [PASS] syntax: src/killswitch.js
  [PASS] syntax: src/launch.js
  [PASS] syntax: src/plans.js
  [PASS] syntax: src/profiles.js
  [PASS] syntax: src/proxy-check.js
  [PASS] syntax: src/proxy.js
  [PASS] syntax: src/settings.js
  [PASS] syntax: src/storage.js
  [PASS] tests/proxy.test.js
  [PASS] tests/fingerprint.test.js
  [PASS] tests/integration.test.js
  [PASS] tests/gmail.test.js
  [PASS] tests/launch.test.js
  [PASS] tests/icon.test.js
  [PASS] build/electron-builder.json — valid JSON, appId/productName/win targets (nsis + portable) as specified
  [PASS] build/electron-builder.json code signing — no publisher/certificate set (code signing not configured in V1)
  [PASS] package.json — present

  RESULT: 23 PASS, 0 FAIL, 0 SKIP
  ```
- Extra syntax check (not in `run-all.js`, run by the manager):
  `node --check` on every JS file in `renderer/` and `tests/` —
  **all 13 files OK** (`renderer/app.js`,
  `renderer/profile-browser-preload.js`,
  `renderer/profile-browser.js`, `renderer/proxy-ui.js`,
  `renderer/settings.js`, all 6 `tests/*.test.js` + `run-all.js`,
  `preload.js`).
- `package.json` version **1.2.0 → 1.3.0**; `package-lock.json`
  top-level version **1.0.0 → 1.3.0** (both fields). Description
  updated to V1.3. `README.md` gained a V1.3 section (what was
  broken, per-point changes, exact Windows verification steps).

### Headless launch re-verified on Linux after the V1.3 changes
`timeout 25 xvfb-run -a ./node_modules/.bin/electron . --no-sandbox`
printed `[main] Apex Browser starting — edition: public` and stayed
up until the 25 s timeout killed it (exit via SIGTERM = still
running, not a crash). D-Bus `Failed to connect to the bus` errors
and the GPU-process `Exiting GPU process` / `kTransientFailure`
lines in the log are VM noise (no D-Bus / GPU on this VM), not app
errors — same as V1/V1.2.

### V1.3 — NOT re-tested / NOT attempted
- **Windows build was not attempted** on Linux (wine limitation, as
  in V1/V1.1/V1.2). No NSIS installer / portable exe for 1.3.0 exists
  yet. Build on a Windows 10/11 PC: `npm install` then
  `npm run build:win` → `dist/Apex Browser-1.3.0-setup-x64.exe` and
  `dist/Apex Browser-1.3.0-portable-x64.exe`.
- **Live flows were not run** (need the user's Windows PC + a live
  USA proxy + real Gmail login): the toolbar/tabs/address bar in a
  real launched window, the first tab actually rendering
  whatismyipaddress.com with the proxy IP + USA, YouTube/Facebook
  loading in the launched window, proxy-auth answering a real
  proxy challenge, the error page + Retry against a real dead proxy,
  and Gmail staying logged in after a real restart. All of these are
  code-traced and unit-tested only. The exact Windows verification
  steps are in README.md ("Exact Windows verification steps (V1.3)")
  — Start → toolbar visible → first tab whatismyipaddress.com shows
  proxy IP + USA → YouTube/Facebook loads → Gmail stays logged in
  after restart.
- Regressions re-checked by code + tests (no live run): Public 10
  free profiles / Admin unlimited, 3 Gmail per profile (4th blocked),
  kill-switch fail-closed (`fixed_servers`, no direct fallback),
  fingerprint (preload + inject on `dom-ready`), settings, logo,
  check-before-launch, keep-logged-in — none broke; the suite is
  23/23 with the V1.2/V1.1 suites unchanged and green.

## Logo update — APEX AI MEDIA logo as the app icon (2026-11-30, same day)

User request: use the APEX AI MEDIA logo as the Apex Browser logo
everywhere (source: `~/workspace/user/media_library/image/
ChatGPT_Image_Apr_28__2026__05_19_33_PM.png` — gold A, white AI, black
background, text APEX AI MEDIA).

### What changed
- `build/icon.png` — the logo copied byte-identical from the source
  file (1254x1254 PNG, 649,117 bytes, MD5 verified equal to the source).
- `build/icon.ico` — Windows icon generated from the logo with all six
  sizes: 256, 128, 64, 48, 32, 16.
- `build/electron-builder.json` AND the inline build config in
  `package.json` — `win.icon: "build/icon.ico"` (NSIS installer + exe
  + portable) and `linux.icon: "build/icon.png"` (AppImage); both
  configs also list `build/icon.png` + `build/icon.ico` in `files` so
  the window icon is packaged.
- `main.js` — `APP_ICON = build/icon.png` set as `icon:` on the main
  window and on every profile window.
- Removed: `build/icon-placeholder.txt` and the duplicate
  `build/apex-logo.png` (identical copy of the source, unreferenced).
  No default Electron icon remains.
- `tests/icon.test.js` (new, 8 checks) + `tests/run-all.js`.

### Logo test results
- `tests/icon.test.js`: **8/8 pass** — icon.png exists, square,
  ≥512x512, MD5-identical to the source logo; icon.ico exists with
  all six sizes (parsed from the ICO header); both build configs point
  win → icon.ico and linux → icon.png and package the icon files;
  main.js sets the icon on both windows; placeholder file is gone.
- The Windows installer showing the logo was **not** verified by an
  actual Windows build (wine limitation, as in V1) — the config is
  set correctly and unit-tested; the user must confirm the logo
  appears on the installed exe / installer on Windows.

## V1.2 update — check-before-launch + IP-check tab + persistent login (2026-11-30, same day)

User request (Hinglish, 3 parts): (1) proxy lagane ka sabse asan tareeka
jaise Incogniton me hai, lagakar test karke phir browser bane — proxy
kaam kar rahi hai ya nahi check pata chal jaye; (2) jaise hi browser
open ho, sabse pehle `https://whatismyipaddress.com` khule taaki
instant pata chale IP same hai ya change hui, USA ki hai to USA dikhe;
(3) Gmail save karne ka option bhi rahe taaki baar-baar logout wali
problem na ho — browser open hote hi Chrome jaisa logged-in rahe.

### What changed
- `src/launch.js` (new) — pure launch logic, no Electron imports:
  `IP_CHECK_URL = 'https://whatismyipaddress.com'` (exact, no trailing
  slash), `PROXY_LAUNCH_BLOCK_MESSAGE = 'Proxy kaam nahi kar rahi —
  check karo, browser open nahi hoga'`, `gateLaunchOnProxyCheck()`,
  `getLaunchConfig()` / `resolveLaunchStartUrl()` /
  `getSessionPersistence()`. Persistence hard rule: `clearOnClose` /
  `clearStorageOnClose` are ALWAYS false — there is no setting that
  turns storage-clearing on.
- `main.js` — `launchProfile()` now runs Check Proxy FIRST (via
  `src/proxy-check.js#checkProxyForUI`) when the profile has a proxy
  and the setting is ON (default); on failure it throws the block
  message and NO window is created; on pass it returns the Connected
  result and loads `launchConfig.startUrl` as the first tab. No
  storage-clearing call exists in main.js (verified by test).
- `src/settings.js` + `renderer/settings.js` / `renderer/settings.html`
  — new `launch` block, all ON by default: `checkProxyBeforeLaunch`,
  `openIpCheckOnLaunch`, `keepLoggedIn`. Stored V1/V1.1 settings
  without a `launch` field merge to ON. Per-profile overrides live in
  `profile.settings` (dialog > Extra tab); absent = follow global.
  (One real design bug caught in testing: per-profile defaults of
  `true` shadowed the global OFF toggle, so defaults now leave the
  fields absent and the global setting governs unless the dialog
  writes an explicit value.)
- `renderer/app.js` / `renderer/index.html` — Start flow shows
  "Proxy check kar rahe hain…" then the Connected IP + country on
  pass, or the block error on fail; dialog Extra tab has the two
  per-profile toggles.
- `tests/launch.test.js` (new, 17 checks) + `tests/run-all.js`;
  `package.json` version **1.1.0 → 1.2.0**.

### V1.2 test results — all green
- `npm test` (`node tests/run-all.js`): **20 PASS, 0 FAIL, 0 SKIP,
  exit 0** (was 18 in V1.1 — +1 file `tests/launch.test.js`, +1 syntax
  check for `src/launch.js`).
- `tests/launch.test.js`: **17/17 pass** — exact IP-check URL,
  defaults all ON, V1/V1.1 settings merge to ON, dead proxy blocks
  with the exact user message, timed-out proxy blocks, null/empty/
  malformed check results block (never launches blind), passing proxy
  allows launch, proxied profile defaults to check + IP-check tab,
  direct profile skips the check but still opens the IP-check tab,
  per-profile OFF wins over global ON, global OFF disables the tab,
  persistence flags ON by default, storage never cleared on close
  (even a profile trying to set `clearOnClose: true` cannot turn it
  on), main.js wiring (gate + start URL + no clearing calls), renderer
  wiring (start status + toggles in dialog and Settings).
- Existing suites unchanged and still green: proxy 14/14, fingerprint
  10/10, integration 9/9, Gmail 11/11.
- Headless launch re-verified on Linux after the V1.2 changes:
  `xvfb-run electron . --no-sandbox` printed
  `[main] Apex Browser starting — edition: public` and stayed up
  until timeout (GPU-process error in the log is VM noise).

### V1.2 — NOT re-tested / NOT attempted
- Windows installer build was **not** re-attempted on Linux (known to
  fail without wine, as in V1). Windows build steps in the README are
  unchanged: on a Windows 10/11 PC, `npm install` then
  `npm run build:win`.
- Live proxy check + live `whatismyipaddress.com` load + live Gmail
  sign-in persistence were **not** run (need the user's Windows PC +
  a live USA proxy + real Gmail login in the browser). The gating
  logic, the exact first-tab URL, and the never-clear rule are
  unit-tested; the live flow must be checked on Windows: create a
  profile, paste the USA proxy, Check Proxy, Start (proxy is checked
  again first), see the proxy IP + United States on
  whatismyipaddress.com, sign in to Gmail/YouTube once, close and
  Start again — Gmail must still be logged in.

## V1.1 update — 3 Gmail accounts per profile (2026-11-30, same day)

User request: "minimum 3 gmail add kr skte hai asa option dena" — 1 profile
must allow at least 3 Gmail accounts. Implemented as: **up to 3 Gmail
accounts per profile** (0–3 allowed, 4th blocked).

### What changed
- `src/profiles.js` — `gmailAccounts` array on every profile
  (`{ id, label, email, active, addedAt }`, max 3 via
  `MAX_GMAIL_PER_PROFILE`); new functions `addGmailAccount` /
  `removeGmailAccount` / `switchGmailAccount` / `getGmailAccounts` /
  `getActiveGmailAccount`; strict validation on create/update; legacy V1
  profiles without the field load as `[]`; clone copies the accounts with
  fresh ids. **No passwords are stored** — any Gmail input carrying a
  password field is rejected, and the stored JSON carries no password
  field (verified by test with a sentinel string).
- `src/storage.js` — no change needed (generic atomic JSON store).
- `main.js` / `preload.js` — IPC `apex:profiles:gmail:{list,add,remove,switch,active}`.
- `renderer/index.html` / `renderer/app.js` / `renderer/styles.css` —
  Gmail column in the profile table (`0/3`–`3/3` + active label), new
  "Gmail (max 3)" tab in the profile dialog with Add / Switch / Remove,
  and the warning shown when a 2nd/3rd Gmail is added: "Google can link
  multiple Gmails in the same profile — 1 Gmail per profile is safest
  for YouTube multi-channel, 3 is allowed as you requested." The
  1-Gmail safety recommendation is kept, not removed.
- `tests/gmail.test.js` (new, 11 checks) + `tests/run-all.js` (now runs it);
  `package.json` version **1.0.0 → 1.1.0**.
- `README.md` — new "Gmail accounts (max 3 per profile)" section with
  Windows usage steps.

### V1.1 test results — all green
- `npm test` (`node tests/run-all.js`): **18 PASS, 0 FAIL, 0 SKIP, exit 0**
  (was 17 PASS in V1 — the +1 is the new `tests/gmail.test.js` file).
- `tests/gmail.test.js`: **11/11 pass** — 3 adds succeed (1st active,
  2nd/3rd return the linking warning), 4th blocked with
  `GMAIL_LIMIT_REACHED` + clear message, duplicate blocked
  (case-insensitive), invalid email rejected, password input rejected
  and absent from `profiles.json` on disk, switch leaves exactly one
  active, removing the active account falls back to the first remaining
  and frees the slot, create/update with 4 accounts blocked, legacy V1
  profile loads as `[]`, clone preserves emails with fresh ids.
- Existing suites unchanged and still green: proxy 14/14, fingerprint
  10/10, integration 9/9. Limits unchanged: Public 10 free profiles,
  Admin unlimited; proxy, kill-switch, fingerprint and settings untouched.

### V1.1 — NOT re-tested / NOT attempted
- Windows installer build was **not** re-attempted on Linux (known to
  fail without wine, as in V1). Windows build steps in the README are
  unchanged: on a Windows 10/11 PC, `npm install` then `npm run build:win`.
- Live Gmail sign-in inside a launched profile was **not** run (needs the
  user's Windows PC + real Gmail login in the browser). The stored data
  (label + active flag) and the 3-account limit are unit-tested; the
  actual Google sign-in flow must be checked on Windows: add 3 Gmails,
  Switch to the 2nd, Start the profile, sign in to YouTube with it.

## Date / environment
- 2026-11-30. Linux VM (NOT Windows): Node v24.22.1, npm 10.9.4,
  electron-builder 24.13.3, Electron 32.3.3.
- No wine installed on this VM. No live USA proxy was available in this
  environment. No live browser session was driven on Windows.

## What was built
Source: `~/workspace/apex-browser/` — original Electron app, no Incogniton
code, branding, or UI text copied.
- `main.js`, `preload.js`, `renderer/index.html`, `renderer/styles.css`,
  `renderer/app.js` — app shell + profile manager.
- `src/profiles.js`, `src/storage.js` — profile CRUD, atomic JSON storage.
- `src/proxy.js`, `src/proxy-check.js`, `src/killswitch.js`,
  `renderer/proxy-ui.js` — proxy parsing/checking + fail-closed kill-switch.
- `src/fingerprint.js`, `src/fingerprint-inject.js` — per-profile fingerprint.
- `src/settings.js`, `src/plans.js`, `renderer/settings.html`,
  `renderer/settings.js` — settings + subscription (UI only, no payments).
- `build/electron-builder.json` — Windows NSIS + portable, Linux AppImage.
- `tests/harness.md` — manual checklist for the user's Windows PC.

### Public free limit — user update 2026-11-30
- Public build: **10 FREE profiles** (was 3 in the first build, then 5 in
  an interim update — the final user order is 10, and 10 is what shipped).
- Admin build: **unlimited** profiles.
- Plans (prices unchanged): Free $0 / 10 profiles, Pro $4.99/mo / 30
  profiles, Business $9.99/mo / 100 profiles.
- NOTE (coordinator decision, flag for the user): Pro was 10 and Business
  was 50. Raising Free to 10 made Pro equal to Free, so Pro was raised
  10 -> 30 and Business 50 -> 100 to keep paid tiers above free. Prices
  were not changed. If the user wants different paid-tier numbers, say so
  and they will be changed.

## Integration fixes (coordinator, count restarted after each fix)
Five real cross-module bugs were found when the five parts were joined,
fixed by the coordinator, and the full harness was re-run to green:
1. **CRITICAL — proxied launch was broken.** `main.js` called
   `proxyMod.applyProxy()`, but `applyProxy` lives in `killswitch.js`,
   not `proxy.js`. Every proxied profile launch would have thrown.
   Fixed: `main.js` now loads `killswitch.js` and uses
   `enforceFailClosed()` + `monitorProxy()`, and stores the handle per
   profile (stopped on profile close).
2. **Fingerprint was never applied to launched windows.** `main.js`
   generated a fingerprint but only set the HTTP user-agent. Fixed:
   per-profile preload is now written from
   `fingerprint-inject.js#getPreloadSnippet`, passed as
   `webPreferences.preload`, window size follows the fingerprint screen,
   and the inject script is re-applied on `dom-ready`.
3. **Settings never persisted.** `main.js` called
   `saveSettings(settings)` with one argument, but the function needs
   `(storePath, settings)`; `loadSettings()` with no argument always
   returned defaults, so edition/plan could never change. Fixed: main
   process now uses `<userData>/settings.json`; `profiles.js` reads the
   same file. Preload also gained `settings.load` / `settings.getPlans`
   aliases that `renderer/settings.js` expects.
4. **Plans were invisible to main/settings.** `settings.js` did not
   re-export `PLANS`/`getPlanById`, so the plans IPC fell back to a dummy.
   Fixed: re-exported from `src/settings.js`.
5. **Profile limit ignored the plan.** `profiles.js` capped Public at 3
   regardless of plan. Fixed: plan-aware limit via
   `getEffectiveProfileLimit()` (Free 10 / Pro 30 / Business 100;
   Admin Infinity; `APEX_EDITION=admin` env wins).
- One test-script bug of my own: a `str.replace` in the limit-change
  patch overwrote the Free tier with the Pro value (Free briefly became
  30). Caught by the integration test (`free= 30`), fixed by rewriting
  the Free entry directly, and re-verified (Free 10 / Pro 30 / Business 100).
- Build config discrepancy (agent e flag): `package.json` inline build
  said win `nsis` only while `build/electron-builder.json` said
  `nsis` + `portable`. Fixed: both now say `nsis` + `portable`, and
  `build:win` uses `-c build/electron-builder.json`. Also removed the
  stray `snap` Linux target that made the Linux build exit 1.

## Unit / integration tests — all green (final run)
- `npm test` (`node tests/run-all.js`): **17 PASS, 0 FAIL, 0 SKIP,
  exit 0.** Syntax checks on all 11 JS files, proxy tests, fingerprint
  tests, integration tests, builder-config checks, package.json check.
- `tests/proxy.test.js`: **14/14 pass** (parse/build round-trip, validation,
  TEST-NET `203.0.113.10:1080` returns `connected:false` gracefully, never
  reports the real IP, kill-switch `fixed_servers` on a fake session).
- `tests/fingerprint.test.js`: **10/10 pass** (determinism, uniqueness,
  screen bounds 1280x960–5120x2880, en-US first for USA, inject-script
  contents, WebRTC policy).
- `tests/integration.test.js` (coordinator-added): **9/9 pass** (proxy /
  kill-switch contract, main.js wiring, PLANS re-export, settings
  round-trip, plan-aware limits, CRUD at the 10-profile free limit,
  fingerprint determinism/uniqueness).

## App launch — verified headlessly on Linux
- Dev launch: `xvfb-run electron . --no-sandbox` printed
  `[main] Apex Browser starting — edition: public` and stayed running
  until the 25 s timeout killed it (exit 124 = still up). D-Bus errors
  in the log are VM noise, not app errors.
- Packaged launch: `xvfb-run dist/linux-unpacked/apex-browser
  --no-sandbox` printed the same startup line and stayed up until
  timeout. The packaged app itself works.

## Packaging
- **Linux build: SUCCESS, exit 0.** `dist/Apex Browser-1.0.0.AppImage`
  (109,166,423 bytes), SHA-256
  `7c0ee24ac67738dd4de4d331b8eb387e62f713a85d9c80758c4886d7a0b4bb4c`.
  This is a Linux build only — it proves packaging works, it is NOT a
  Windows installer.
- **Windows build: FAILED, exit 1 (expected on Linux).**
  `npx electron-builder --win -c build/electron-builder.json` fails with
  `wine is required, please see https://electron.build/multi-platform-build#linux`
  and `ERR_ELECTRON_BUILDER_CANNOT_EXECUTE` in `WinPackager.signApp`.
  No NSIS installer and no portable exe were produced.
  `dist/win-unpacked/Apex Browser.exe` (186,328,576 bytes) exists but is
  only the unpacked Electron binary — **not shippable, not an installer**.
  No download link is given for Windows because none exists yet. The
  Windows installer icon (`build/icon.ico`, APEX AI MEDIA logo) is set
  in the build config but has not been seen on a real Windows install
  yet — confirm on the user's PC after building.
- **To build the Windows exe, run this on a Windows 10/11 64-bit PC:**
  ```
  cd apex-browser
  npm install
  npm run build:win
  ```
  Output: `dist/Apex Browser-1.0.0-setup-x64.exe` (NSIS installer) and
  `dist/Apex Browser-1.0.0-portable-x64.exe`. Or set
  `APEX_EDITION=admin` before building for the Admin build (unlimited
  profiles); default build is Public (10 free profiles).
- No code signing is configured in V1, so Windows SmartScreen will warn
  on the unsigned installer. The app icon is now the APEX AI MEDIA logo
  (`build/icon.ico` / `build/icon.png`, see Logo update above).

## Live-site tests — NOT RUN (need the user's Windows PC + a live USA proxy)
The following were **not** run and are **not** claimed as passed:
- Launch a profile with a USA proxy and open youtube.com / facebook.com.
- ipleak.net / browserleaks.com / dnsleaktest.com inside the launched
  profile (IP, DNS, WebRTC must show the proxy IP / USA, never the real IP).
- pixelscan.net / browserscan (fingerprint must be Consistent).
- Kill-switch test: disconnect the proxy mid-session, confirm the
  browser goes offline and does NOT reveal the real IP.
- The `connected:true` proxy geo-lookup path in `checkProxy` was
  code-reviewed and unit-shaped only — no live proxy was available here,
  so it is not live-verified. The fail-closed behaviour itself is
  verified at the session level (`fixed_servers` + dead-proxy
  `127.0.0.1:9` + webRequest abort) and by unit tests on fake sessions.
- WebRTC "Altered" is enforced at the Electron session level
  (`disable_non_proxied_udp`) plus the fingerprint inject script; a live
  WebRTC leak check on Windows is still required.

## What the user must test on his Windows PC
Follow `tests/harness.md` in order:
1. Build the Windows exe (commands above) or install from it, run it.
2. Create a profile named e.g. `USA 1`, Proxy > Custom, Connection type
   SOCKS5, paste the USA proxy as `ip:port:username:password`, click
   Check proxy — expect Connected with IP / United States / timezone
   America/New_York and a ping value.
3. Start the profile, open youtube.com and facebook.com — pages must load
   and show the login page, with no real-IP leak.
4. In the launched profile open ipleak.net, browserleaks.com,
   dnsleaktest.com — IP, DNS and WebRTC must show the proxy IP / USA.
5. Open pixelscan.net and browserscan — fingerprint must read Consistent.
6. Kill-switch: stop/disconnect the proxy mid-session — the browser must
   go offline and must NOT show the real IP.
7. Free-limit check: create 10 profiles in the Public build (11th must be
   blocked with "Maximum profiles used — Upgrade"); Admin build must allow
   more than 10.
Report back any failure with the profile name, the proxy Check result,
and a screenshot — do not assume a pass without seeing it.

## Known limitations (V1)
- No Windows installer exists yet (wine missing on this VM).
- No code signing; custom app icon is now set (APEX AI MEDIA logo,
  see Logo update above) but the Windows installer showing it is not
  yet verified by a Windows build.
- Proxy Shop / Buy proxy are placeholders ("Coming soon"); no purchasing.
- Subscription is UI only; no payment collection.
- Free-proxy toggle exists with a warning that free proxies are slow and
  less safe; no free-proxy list is bundled in V1.
- Fingerprint quality has not been verified against live detection sites.
