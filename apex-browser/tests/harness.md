# Apex Browser V1 — Manual Test Checklist (user's Windows PC)

Run these steps on a Windows 10/11 64-bit PC after installing the built
installer. Use placeholder values only — never enter a real proxy password,
real proxy IP, or personal email in a test note or screenshot shared back.
Placeholder example used below: `203.0.113.10:1080`.

## 0. Prerequisites
- [ ] Windows 10 or 11, 64-bit.
- [ ] Built installer from `dist/` (e.g. `Apex Browser-<version>-setup-x64.exe`)
      or the portable exe (`Apex Browser-<version>-portable-x64.exe`).
- [ ] A test proxy to use (placeholder format: `203.0.113.10:1080`,
      SOCKS5 or HTTP, with test credentials if the proxy requires auth).
- [ ] No other VPN running during the leak tests (a VPN would mask the proxy).

## 1. Install
- [ ] Double-click the setup exe. Installer opens (no code-signing warning
      is expected to be absent — V1 is UNSIGNED, so Windows SmartScreen
      may warn; click "More info" → "Run anyway" only if you trust the build).
- [ ] Choose install location (NSIS allows changing it), finish install.
- [ ] Apex Browser shortcut appears on Desktop and/or Start menu.
- [ ] Portable exe (if testing that): double-click runs without installing.

## 2. Create a profile
- [ ] Launch Apex Browser.
- [ ] Create a new profile (name it e.g. `Test-USA`).
- [ ] Profile appears in the profile list and can be selected/edited/deleted.

## 3. Add a USA placeholder proxy to the profile
- [ ] In the profile, add proxy: host `203.0.113.10`, port `1080`
      (replace with your real test proxy host/port), type SOCKS5 or HTTP
      as supplied by your proxy provider.
- [ ] If the proxy needs auth, enter its username/password in the profile
      (stored locally only — never share these values).
- [ ] Save the profile. No error shown.

## 4. Launch the profile
- [ ] Click Launch on the `Test-USA` profile.
- [ ] A browser window opens. No crash, no blank window that never loads.

## 5. Open YouTube + Facebook
- [ ] In the launched window, open `https://www.youtube.com` — page loads,
      videos/thumbnails visible.
- [ ] Open `https://www.facebook.com` — page loads (login page is fine;
      do not log in unless you intend to).
- [ ] Note the load time and any error page (record exact message if any).

## 6. Leak checks (in the launched profile window)
- [ ] Open `https://ipleak.net` — the IP shown should be the PROXY's IP
      (USA), not your real home IP. DNS servers listed should belong to
      the proxy / its region, not your ISP.
- [ ] Open `https://browserleaks.com/ip` — same check: IP = proxy IP,
      country = USA (or the proxy's country).
- [ ] Open `https://dnsleaktest.com` (Extended test) — DNS servers should
      NOT be your ISP's servers.
- [ ] Record the exact IP/country/DNS shown for each site.

## 7. Fingerprint checks (in the launched profile window)
- [ ] Open `https://pixelscan.net` — record the verdict (e.g. consistent /
      suspicious) and any flagged items.
- [ ] Open `https://browserscan.net` (listed as "browserscan" in the brief)
      — record the fingerprint consistency result.
- [ ] Expected: timezone, language, WebGL/renderer and canvas values match
      the profile's configured fingerprint (USA), with no obvious mismatch
      (e.g. US IP but a non-US timezone).

## 8. Kill-switch test (proxy disconnect)
- [ ] With the profile window open and a page loaded, disconnect the proxy:
      stop the proxy server, or disable network for the proxy host, or
      remove/blank the proxy in the profile and relaunch.
- [ ] Try to load a new page (e.g. `https://example.com`).
- [ ] EXPECTED: the page FAILS to load (connection error / proxy error) —
      traffic must NOT silently fall back to your direct home connection.
- [ ] Check `https://ipleak.net` again if any page loads: if your REAL home
      IP appears, the kill-switch FAILED — record this as a critical bug.

## 9. Close down
- [ ] Close the profile window; the profile remains saved for next launch.
- [ ] Quit Apex Browser from the main window; no hanging processes left
      (check Task Manager for `Apex Browser` / Electron processes).

## Reporting back
For each step, report PASS / FAIL with the exact text or screenshot of what
you saw (IP addresses in screenshots are fine to share with the agent —
but never share proxy passwords). Any FAIL in step 6, 7 or 8 is a blocker
for calling V1 "working".
