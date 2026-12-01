'use strict';

// ---------------------------------------------------------------------------
// launch.js — Apex Browser V1.2 (check-before-launch + IP-check tab +
// persistent Gmail login)
//
// Pure launch logic (no Electron imports) so it can be unit-tested in
// plain Node. main.js calls these helpers; the renderer only sees the
// result through the existing apex:profiles:launch IPC.
//
// Three user requests (2026-11-30, Hinglish):
//   1. EASY PROXY + CHECK BEFORE LAUNCH (Incogniton jaisa): Start /
//      Launch par pehle Check Proxy chalega. Proxy fail / dead /
//      timeout ho to launch BLOCK hoga — "Proxy kaam nahi kar rahi —
//      check karo, browser open nahi hoga" — aur browser direct
//      internet par kabhi open nahi hoga (fail-closed, V1 rule).
//      Pass hone par Connected result dikhakar launch hoga.
//   2. AUTO-OPEN whatismyipaddress.com ON LAUNCH: launched browser ki
//      pehli tab hamesha https://whatismyipaddress.com kholegi, taaki
//      user turant dekh sake IP same hai ya change hui, aur kis country
//      (USA ya jo bhi proxy country) ki dikh rahi hai. Setting
//      "Open whatismyipaddress.com on launch", default ON.
//   3. PERSISTENT GMAIL LOGIN (Chrome jaisa): browser band karke dobara
//      kholo to Gmail logged-in rahe — baar-baar logout nahi. Per-profile
//      userData / cookies / local storage kabhi clear nahi hote, restore
//      sessions ON by default, save passwords/history ON by default.
//      Setting "Keep me logged in (save Gmail session)", default ON.
//      Login khud launched browser me Google/YouTube sign-in se hota
//      hai aur browser cookies/storage se bachta hai — Gmail passwords
//      kahin bhi (profiles.json ya kisi plain-text file me) store nahi
//      hote.
//
// Placeholders only: no real proxy credentials, Gmail addresses or
// passwords in this file.
// ---------------------------------------------------------------------------

const IP_CHECK_URL = 'https://whatismyipaddress.com';
const FALLBACK_START_URL = 'https://example.com/';

const PROXY_LAUNCH_BLOCK_MESSAGE =
  'Proxy kaam nahi kar rahi — check karo, browser open nahi hoga';

// Default launch settings (global). Per-profile settings override these.
function defaultLaunchSettings() {
  return {
    // 1 — check the proxy before every launch; block on failure.
    checkProxyBeforeLaunch: true,
    // 2 — first tab on launch.
    openIpCheckOnLaunch: true,
    // 3 — keep Gmail / site sessions across browser restarts.
    keepLoggedIn: true,
  };
}

// Merge a stored launch block over the defaults (backward compatible:
// stored settings from V1 / V1.1 have no `launch` field at all).
function mergeLaunchSettings(stored) {
  const defaults = defaultLaunchSettings();
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return defaults;
  return {
    checkProxyBeforeLaunch: typeof stored.checkProxyBeforeLaunch === 'boolean'
      ? stored.checkProxyBeforeLaunch : defaults.checkProxyBeforeLaunch,
    openIpCheckOnLaunch: typeof stored.openIpCheckOnLaunch === 'boolean'
      ? stored.openIpCheckOnLaunch : defaults.openIpCheckOnLaunch,
    keepLoggedIn: typeof stored.keepLoggedIn === 'boolean'
      ? stored.keepLoggedIn : defaults.keepLoggedIn,
  };
}

// Per-profile launch overrides live in profile.settings:
//   settings.openIpCheckOnLaunch (boolean, optional)
//   settings.keepLoggedIn (boolean, optional)
// A profile value wins over the global value; an absent value falls
// back to the global value; absent global falls back to the default (ON).
function resolveLaunchSetting(profile, settings, key) {
  const global = mergeLaunchSettings(settings && settings.launch);
  if (profile && profile.settings && typeof profile.settings[key] === 'boolean') {
    return profile.settings[key];
  }
  return global[key];
}

function shouldCheckProxyBeforeLaunch(profile, settings) {
  const mode = (profile && profile.proxy && profile.proxy.mode) || 'none';
  if (mode === 'none') return false; // no proxy configured — nothing to check
  return resolveLaunchSetting(profile, settings, 'checkProxyBeforeLaunch');
}

function shouldOpenIpCheckOnLaunch(profile, settings) {
  return resolveLaunchSetting(profile, settings, 'openIpCheckOnLaunch');
}

function shouldKeepLoggedIn(profile, settings) {
  return resolveLaunchSetting(profile, settings, 'keepLoggedIn');
}

// First URL for the launched browser window.
function resolveLaunchStartUrl(profile, settings) {
  return shouldOpenIpCheckOnLaunch(profile, settings) ? IP_CHECK_URL : FALLBACK_START_URL;
}

// ---------------------------------------------------------------------------
// Proxy authentication (V1.3 — blank-window fix)
// ---------------------------------------------------------------------------
// The launched browser used to show a BLANK WHITE window when the proxy
// demanded a username/password: Electron fires an app-level 'login'
// event for proxy auth, and with no handler the challenge was never
// answered. main.js now answers it from the profile's stored proxy
// credentials (see getProxyAuthCredentials). Credentials are only ever
// read here and handed to Electron's login callback — never logged,
// never written to a file, never sent anywhere else.
//
// Accepts a profile ({ proxy: { username, password, ... } }) or a proxy
// object directly ({ username, password, ... }).
// Returns { username, password } when a username is stored, or null
// when there is nothing to answer with (no proxy / no username).
// A stored username with an empty password is still returned — some
// proxies accept a username-only login, and Electron needs the
// username to even attempt the challenge.
function getProxyAuthCredentials(profileOrProxy) {
  if (!profileOrProxy || typeof profileOrProxy !== 'object') return null;
  const proxy = profileOrProxy.proxy && typeof profileOrProxy.proxy === 'object'
    ? profileOrProxy.proxy
    : profileOrProxy;
  const username = typeof proxy.username === 'string' ? proxy.username.trim() : '';
  if (!username) return null;
  return {
    username,
    password: typeof proxy.password === 'string' ? proxy.password : '',
  };
}

// True when the profile carries proxy credentials to answer a 'login'
// challenge with. main.js uses this to decide between answering the
// challenge and showing the error page instead of hanging blank.
function hasProxyAuthCredentials(profileOrProxy) {
  return getProxyAuthCredentials(profileOrProxy) !== null;
}

// Gate a launch on a proxy-check result.
//   checkResult: { connected, ip, country, timezone, pingMs, error }
//     (the shape from src/proxy-check.js / src/proxy.js).
// Returns { allowed: true, proxyCheck } on success, or
// { allowed: false, error } on failure. Never throws.
function gateLaunchOnProxyCheck(checkResult) {
  const r = checkResult && typeof checkResult === 'object' ? checkResult : {};
  if (r.connected === true) {
    return { allowed: true, proxyCheck: r, error: null };
  }
  const detail = typeof r.error === 'string' && r.error ? ` (${r.error})` : '';
  return {
    allowed: false,
    proxyCheck: r,
    error: `${PROXY_LAUNCH_BLOCK_MESSAGE}${detail}`,
  };
}

// Session-persistence flags for a launch. All ON by default:
// restoreSessions / savePasswords / saveHistory come from the profile
// settings (which default to true) or the global browser settings;
// keepLoggedIn is the V1.2 toggle. clearOnClose is ALWAYS false —
// Apex Browser never clears a profile's cookies / storage on close,
// which is exactly what keeps Gmail logged in like Chrome.
function getSessionPersistence(profile, settings) {
  const profileSettings = (profile && profile.settings) || {};
  const browserSettings = (settings && settings.browser) || {};
  const pick = (key) => {
    if (typeof profileSettings[key] === 'boolean') return profileSettings[key];
    if (typeof browserSettings[key] === 'boolean') return browserSettings[key];
    return true; // default ON
  };
  return {
    keepLoggedIn: shouldKeepLoggedIn(profile, settings),
    restoreSessions: pick('restoreSessions'),
    savePasswords: pick('savePasswords'),
    saveHistory: pick('saveHistory'),
    // Hard rule, not a setting: never wipe the profile session on close.
    clearOnClose: false,
    clearStorageOnClose: false,
  };
}

// One call for main.js: everything it needs to decide a launch.
function getLaunchConfig(profile, settings) {
  return {
    startUrl: resolveLaunchStartUrl(profile, settings),
    ipCheckUrl: IP_CHECK_URL,
    checkBeforeLaunch: shouldCheckProxyBeforeLaunch(profile, settings),
    openIpCheckOnLaunch: shouldOpenIpCheckOnLaunch(profile, settings),
    persistence: getSessionPersistence(profile, settings),
  };
}

module.exports = {
  IP_CHECK_URL,
  FALLBACK_START_URL,
  PROXY_LAUNCH_BLOCK_MESSAGE,
  defaultLaunchSettings,
  mergeLaunchSettings,
  resolveLaunchSetting,
  shouldCheckProxyBeforeLaunch,
  shouldOpenIpCheckOnLaunch,
  shouldKeepLoggedIn,
  resolveLaunchStartUrl,
  gateLaunchOnProxyCheck,
  getSessionPersistence,
  getLaunchConfig,
  // V1.3 — proxy auth for the app-level 'login' handler in main.js.
  getProxyAuthCredentials,
  hasProxyAuthCredentials,
};
