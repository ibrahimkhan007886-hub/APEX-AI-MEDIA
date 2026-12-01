'use strict';

const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Lazy integration with sibling modules — each is optional at this stage.
// If a module is not present yet, log a warning and continue with a safe
// default instead of crashing the app shell.
function loadOptional(relativePath, label) {
  try {
    return require(relativePath);
  } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND') {
      console.warn(`[main] optional module not present yet: ${label} (${relativePath})`);
    } else {
      console.warn(`[main] optional module failed to load: ${label}:`, err.message);
    }
    return null;
  }
}

const profilesMod = loadOptional('./src/profiles', 'profiles');
const proxyMod = loadOptional('./src/proxy', 'proxy');
const killswitchMod = loadOptional('./src/killswitch', 'killswitch');
const fingerprintMod = loadOptional('./src/fingerprint', 'fingerprint');
const fingerprintInjectMod = loadOptional('./src/fingerprint-inject', 'fingerprint-inject');
const settingsMod = loadOptional('./src/settings', 'settings');
const plansMod = loadOptional('./src/plans', 'plans');
const launchMod = loadOptional('./src/launch', 'launch');
const proxyCheckMod = loadOptional('./src/proxy-check', 'proxy-check');
const browserWindowMod = loadOptional('./src/browser-window', 'browser-window');
const errorPageMod = loadOptional('./src/error-page', 'error-page');

// Persisted settings file (same userData folder as profiles.json).
function settingsPath() {
  try { return path.join(app.getPath('userData'), 'settings.json'); } catch (_) { return null; }
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function getEdition() {
  if (process.env.APEX_EDITION) return String(process.env.APEX_EDITION).toLowerCase();
  try {
    if (settingsMod && typeof settingsMod.loadSettings === 'function') {
      const p = settingsPath();
      const s = p ? settingsMod.loadSettings(p) : settingsMod.loadSettings();
      if (s && s.edition) return String(s.edition).toLowerCase();
    }
  } catch (err) {
    console.warn('[main] could not read edition from settings:', err.message);
  }
  return 'public';
}

let EDITION = getEdition();
const profileWindows = new Map(); // profileId -> BrowserWindow
const profileKillswitches = new Map(); // profileId -> kill-switch handle
const profileWindowHandles = new Map(); // profileId -> handle from createProfileBrowserWindow
const profileLaunchInfo = new Map(); // profileId -> { startUrl, lastUrl, proxyCheck }
const profileProxyChecks = new Map(); // profileId -> last proxy-check result

// ---------------------------------------------------------------------------
// V1.3 — launch error page + proxy auth helpers
// ---------------------------------------------------------------------------
// Find which launched profile a webContents belongs to, by window or by
// session partition (tabs share the profile's session, so the partition
// match also catches tab webContents, not just the window's own).
function findProfileIdForWebContents(wc) {
  if (!wc) return null;
  for (const [id, win] of profileWindows) {
    try {
      if (win && !win.isDestroyed() && win.webContents === wc) return id;
    } catch (_) { /* keep looking */ }
    try {
      if (wc.session && wc.session === session.fromPartition(`persist:apex-${id}`)) return id;
    } catch (_) { /* keep looking */ }
  }
  return null;
}

// Normalise whatever onLoadError is called with into one shape:
//   { url, errorCode, errorDescription, reason, tabId, webContents }
// Accepts a single info object ({ url, errorCode, ... }), Electron
// did-fail style args (event, errorCode, errorDescription, url), or
// (errorCode, errorDescription, url). Returns null when nothing usable
// was passed. The reason is inferred from the code/description when
// the caller did not supply one.
function normaliseLoadError(args) {
  const list = Array.isArray(args) ? args : [args];
  let info = null;
  for (const a of list) {
    if (a && typeof a === 'object' && (a.url || a.validatedURL || a.errorCode !== undefined || a.webContents || a.tab)) {
      info = a;
      break;
    }
  }
  let url = '';
  let errorCode = '';
  let errorDescription = '';
  let reason = '';
  let tabId = null;
  let webContents = null;
  if (info) {
    url = info.url || info.validatedURL || (info.request && info.request.url) || '';
    errorCode = info.errorCode !== undefined && info.errorCode !== null ? String(info.errorCode) : '';
    errorDescription = info.errorDescription || info.description || '';
    reason = info.reason || '';
    tabId = info.tabId !== undefined && info.tabId !== null ? info.tabId : null;
    webContents = info.webContents || (info.tab && info.tab.webContents)
      || (info.window && info.window.webContents) || null;
  } else {
    // Positional form: (errorCode, errorDescription, url).
    const nums = list.filter((a) => typeof a === 'number' || typeof a === 'string');
    if (nums.length >= 3) {
      errorCode = String(nums[0]);
      errorDescription = String(nums[1]);
      url = String(nums[2]);
    } else if (nums.length === 0) {
      return null;
    }
  }
  if (!reason) {
    const hay = `${errorCode} ${errorDescription}`.toLowerCase();
    if (/407|proxy.*auth|auth.*proxy/.test(hay)) reason = 'proxy-auth-failed';
    else if (/proxy/.test(hay)) reason = 'proxy-failed';
    else if (/timed?out|timeout/.test(hay)) reason = 'timeout';
    else if (/internet|network|name_not_resolved|connection/.test(hay)) reason = 'network-error';
    else reason = 'load-failed';
  }
  return { url, errorCode, errorDescription, reason, tabId, webContents };
}

// Load the src/error-page.js HTML into a launched profile's failed tab.
// Never leaves a blank window: tries the browser-window module's
// error-display API first, then the failed tab's BrowserView
// webContents. The profile window's own webContents is the TOOLBAR
// renderer — the error page is NEVER loaded there. Returns true when
// the page was shown, false when no display path worked (caller logs it).
function showProfileErrorPage(profileId, info, fallbackWebContents) {
  if (!errorPageMod || typeof errorPageMod.buildErrorPage !== 'function') {
    console.warn('[main] error-page module not ready — cannot show error page for', profileId);
    return false;
  }
  const launchInfo = profileLaunchInfo.get(profileId);
  const html = errorPageMod.buildErrorPage({
    url: (info && info.url) || (launchInfo && launchInfo.lastUrl) || '',
    reason: (info && info.reason) || 'load-failed',
    errorCode: (info && info.errorCode) || '',
    errorDescription: (info && info.errorDescription) || '',
    proxyCheck: profileProxyChecks.get(profileId)
      || (launchInfo && launchInfo.proxyCheck) || null,
  });
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  // 1) Browser-window module API, if the handle (or window) exposes one.
  //    Verified against src/browser-window.js (agent A): its handle has
  //    NO error-display method, so this step is forward-compat only —
  //    step 2/3 below are the live display paths.
  const candidates = [];
  const handle = profileWindowHandles.get(profileId);
  if (handle) candidates.push(handle);
  const win = profileWindows.get(profileId);
  if (win) candidates.push(win);
  for (const target of candidates) {
    for (const method of ['showErrorPage', 'loadErrorPage', 'showError', 'loadErrorHtml']) {
      try {
        if (target && typeof target[method] === 'function') {
          target[method](html);
          return true;
        }
      } catch (err) {
        console.warn(`[main] ${method}() failed:`, err && err.message);
      }
    }
  }
  // 2) A webContents handed to us directly — the 'login' handler passes
  //    the webContents that issued the proxy challenge, which IS the
  //    failed tab's BrowserView webContents. Correct target.
  const directWc = (info && info.webContents) || fallbackWebContents || null;
  if (directWc && typeof directWc.loadURL === 'function') {
    try {
      directWc.loadURL(dataUrl);
      return true;
    } catch (err) {
      console.warn('[main] error page load into given webContents failed:', err && err.message);
    }
  }
  // 3) The failed tab's BrowserView: activate that tab if needed, then
  //    load the error HTML into the attached view. (win.webContents is
  //    the toolbar — never a target.)
  if (handle && win && !win.isDestroyed()) {
    try {
      if (info && info.tabId != null && typeof handle.getState === 'function') {
        const st = handle.getState();
        if (st && st.activeTabId !== info.tabId && typeof handle.switchTab === 'function') {
          handle.switchTab(info.tabId);
        }
      }
      const view = typeof win.getBrowserView === 'function' ? win.getBrowserView() : null;
      const tabWc = view && view.webContents;
      if (tabWc && typeof tabWc.loadURL === 'function') {
        tabWc.loadURL(dataUrl);
        return true;
      }
    } catch (err) {
      console.warn('[main] error page load into tab view failed:', err && err.message);
    }
  }
  return false;
}

// Called from the createProfileBrowserWindow onLoadError callback.
// Aborted navigations (ERR_ABORTED, e.g. user navigated away) and loads
// of the error page itself are not failures — ignore them.
function handleProfileLoadError(profileId, args, handle) {
  const info = normaliseLoadError(args);
  if (!info) return;
  if (info.errorCode === '-3' || info.errorCode === 'ERR_ABORTED') return;
  if (typeof info.url === 'string' && info.url.startsWith('data:text/html')) return;
  const launchInfo = profileLaunchInfo.get(profileId);
  if (launchInfo && info.url) launchInfo.lastUrl = info.url;
  if (handle) profileWindowHandles.set(profileId, handle);
  const shown = showProfileErrorPage(profileId, info, info.webContents || null);
  if (!shown) console.warn('[main] could not display error page for profile', profileId, info.url);
}

// Reload a launched profile's tab to its last real URL (Retry target).
// The error page itself is a data: URL, so it is never the reload
// target — the launch start URL is used instead. The tab is loaded via
// the browser-window handle's navigate() (active tab's BrowserView);
// the window's own webContents is the toolbar and is never a target.
function reloadProfileWindow(profileId) {
  const info = profileLaunchInfo.get(profileId);
  let url = (info && info.lastUrl) || (info && info.startUrl) || '';
  if (!url || url.startsWith('data:')) url = (info && info.startUrl) || '';
  if (!url) return { reloaded: false };
  const handle = profileWindowHandles.get(profileId);
  if (handle && typeof handle.navigate === 'function') {
    handle.navigate(url);
    return { reloaded: true, url };
  }
  const win = profileWindows.get(profileId);
  if (win && !win.isDestroyed() && typeof win.getBrowserView === 'function') {
    const view = win.getBrowserView();
    if (view && view.webContents) {
      view.webContents.loadURL(url);
      return { reloaded: true, url };
    }
  }
  return { reloaded: false };
}

// V1.3 — PROXY AUTH. When a proxy demands a username/password,
// Electron fires this app-level 'login' event. With no handler the
// challenge was never answered and the launched window stayed BLANK
// WHITE. Now: proxy challenges for a launched profile session are
// answered from that profile's stored proxy credentials
// (launch.js getProxyAuthCredentials). Non-proxy challenges (website
// logins) are left alone so Electron shows its normal dialog. If the
// profile has no stored credentials, the challenge is cancelled and
// the error page is shown instead of hanging blank.
app.on('login', (event, webContents, details, authInfo, callback) => {
  try {
    const info = authInfo || {};
    if (!info.isProxy) return; // website login — default Electron dialog
    const profileId = findProfileIdForWebContents(webContents);
    if (!profileId) return; // not a launched profile window
    const profile = profilesMod && typeof profilesMod.getProfile === 'function'
      ? profilesMod.getProfile(profileId) : null;
    const creds = launchMod && typeof launchMod.getProxyAuthCredentials === 'function'
      ? launchMod.getProxyAuthCredentials(profile)
      : (profile && profile.proxy
        ? { username: profile.proxy.username || '', password: profile.proxy.password || '' }
        : null);
    event.preventDefault();
    if (creds && creds.username) {
      callback(creds.username, creds.password || '');
      return;
    }
    try { callback(); } catch (_) { /* already answered */ }
    const url = (details && (details.url || details.requestUrl
      || (details.request && details.request.url))) || '';
    showProfileErrorPage(profileId, {
      url,
      reason: 'proxy-auth-missing',
      errorCode: 'ERR_PROXY_AUTH_UNSUPPORTED',
      errorDescription: 'Proxy ne username/password maanga, par is profile me koi proxy login save nahi hai.',
    }, webContents);
  } catch (err) {
    console.warn('[main] proxy login handler failed:', err && err.message);
  }
});

// App icon (APEX AI MEDIA logo): build/icon.png is packaged with the app
// (see "files" in build/electron-builder.json) and used as the window
// icon for the main window and every profile window. The Windows
// installer / exe icon comes from build/icon.ico via the build config.
const APP_ICON = path.join(__dirname, 'build', 'icon.png');

// Load the persisted app settings (or defaults when absent). Used by the
// V1.2 launch flow: check-before-launch, IP-check tab, login persistence.
function getAppSettings() {
  try {
    if (settingsMod && typeof settingsMod.loadSettings === 'function') {
      const p = settingsPath();
      return p ? settingsMod.loadSettings(p) : settingsMod.loadSettings();
    }
  } catch (err) {
    console.warn('[main] could not load settings, using defaults:', err.message);
  }
  return null;
}

let mainWindow = null;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: 'Apex Browser',
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
  return mainWindow;
}

// ---------------------------------------------------------------------------
// Launch a profile in its own window / session partition
// ---------------------------------------------------------------------------
async function launchProfile(profileId) {
  if (!profilesMod) throw new Error('Profile module is not available yet.');
  const profile = profilesMod.getProfile(profileId);
  if (!profile) throw new Error(`Profile not found: ${profileId}`);
  if (profile.disabled) throw new Error(`Profile "${profile.name}" is disabled.`);
  if (profileWindows.has(profileId)) {
    const existing = profileWindows.get(profileId);
    if (!existing.isDestroyed()) { existing.focus(); return { launched: true, reused: true }; }
    profileWindows.delete(profileId);
  }

  const partition = `persist:apex-${profile.id}`;
  const ses = session.fromPartition(partition);

  // V1.2 — launch config: check-before-launch, first tab URL, persistence.
  // Fallbacks keep V1 behaviour when the launch module is absent.
  const appSettings = getAppSettings();
  const launchConfig = launchMod && typeof launchMod.getLaunchConfig === 'function'
    ? launchMod.getLaunchConfig(profile, appSettings)
    : {
        startUrl: 'https://whatismyipaddress.com',
        ipCheckUrl: 'https://whatismyipaddress.com',
        checkBeforeLaunch: (profile.proxy && profile.proxy.mode) !== 'none',
        openIpCheckOnLaunch: true,
        persistence: {
          keepLoggedIn: true, restoreSessions: true,
          savePasswords: true, saveHistory: true,
          clearOnClose: false, clearStorageOnClose: false,
        },
      };

  // V1.2 step 1 — CHECK PROXY FIRST (Incogniton jaisa, easy + visible).
  // Proxy configured hai to Start dabate hi Check Proxy chalega. Fail /
  // dead / timeout ho to launch BLOCK hoga aur browser direct internet
  // par kabhi open nahi hoga (fail-closed). Koi window nahi banti yahan.
  let proxyCheckResult = null;
  if (launchConfig.checkBeforeLaunch) {
    const checkFn = proxyCheckMod && typeof proxyCheckMod.checkProxyForUI === 'function'
      ? proxyCheckMod.checkProxyForUI
      : (proxyMod && typeof proxyMod.checkProxy === 'function' ? proxyMod.checkProxy : null);
    if (!checkFn) {
      throw new Error('Proxy kaam nahi kar rahi — check karo, browser open nahi hoga (proxy checker available nahi hai).');
    }
    proxyCheckResult = await checkFn(profile.proxy);
    const gate = launchMod && typeof launchMod.gateLaunchOnProxyCheck === 'function'
      ? launchMod.gateLaunchOnProxyCheck(proxyCheckResult)
      : (proxyCheckResult && proxyCheckResult.connected
        ? { allowed: true }
        : { allowed: false, error: 'Proxy kaam nahi kar rahi — check karo, browser open nahi hoga' });
    if (!gate.allowed) {
      throw new Error(gate.error || 'Proxy kaam nahi kar rahi — check karo, browser open nahi hoga');
    }
  }

  // V1.2 step 3 — PERSISTENT LOGIN (Chrome jaisa). Session partition
  // `persist:apex-<id>` hai, isliye cookies / local storage profile ke
  // userData me bachte hain. Yahan session ko wipe karne wali koi call
  // nahi hoti — browser band karke dobara kholo to Gmail logged-in
  // rahegi. Login khud launched browser me Google/YouTube sign-in se
  // hota hai; Gmail passwords kahin store nahi hote.

  // Proxy: apply via src/killswitch.js (fail-closed) when present.
  // NOTE: applyProxy lives in killswitch.js, NOT in proxy.js (proxy.js only
  // parses/checks proxies). Rule: no kill-switch module / no proxy configured
  // = block launch, UNLESS the profile proxy mode is 'none' (direct
  // connection, user-confirmed choice).
  const proxyMode = (profile.proxy && profile.proxy.mode) || 'none';
  let ksHandle = null;
  if (proxyMode !== 'none') {
    if (killswitchMod && typeof killswitchMod.enforceFailClosed === 'function') {
      try {
        ksHandle = killswitchMod.enforceFailClosed(ses, profile.proxy);
        if (typeof killswitchMod.monitorProxy === 'function') {
          killswitchMod.monitorProxy(ses, profile.proxy, () => {
            try { if (ksHandle) ksHandle.disconnect(); } catch (_) { /* already closed */ }
          });
        }
      } catch (err) {
        throw new Error(`Could not apply proxy for "${profile.name}": ${err.message}`);
      }
    } else {
      throw new Error(
        `Proxy is required for "${profile.name}" (mode: ${proxyMode}) but the kill-switch module is not available yet.`
      );
    }
  } else {
    try { await ses.setProxy({ mode: 'direct' }); } catch (err) { console.warn('[main] setProxy direct failed:', err.message); }
  }

  // Fingerprint: generate via src/fingerprint.js when present, else default UA.
  let fingerprint = null;
  if (fingerprintMod && typeof fingerprintMod.generateFingerprint === 'function') {
    try {
      fingerprint = fingerprintMod.generateFingerprint(profile);
      if (profile.proxy && profile.proxy.timezone) {
        try { fingerprint = fingerprintMod.applyTimezoneFromProxy(fingerprint, profile.proxy.timezone); } catch (_) { /* keep generated */ }
      }
    } catch (err) {
      console.warn('[main] fingerprint generation failed, using default:', err.message);
    }
  } else {
    console.warn('[main] fingerprint module not present yet — using default user agent.');
  }
  const userAgent = (fingerprint && fingerprint.userAgent) || DEFAULT_UA;

  // Write a per-profile preload from src/fingerprint-inject.js so the
  // fingerprint overrides run before page scripts. This is what actually
  // applies Canvas/WebGL/Audio masking in the launched browser.
  let profilePreload = null;
  if (fingerprint && fingerprintInjectMod && typeof fingerprintInjectMod.getPreloadSnippet === 'function') {
    try {
      const profileDir = path.join(app.getPath('userData'), 'profiles', String(profile.id));
      fs.mkdirSync(profileDir, { recursive: true });
      profilePreload = path.join(profileDir, 'preload.js');
      fs.writeFileSync(profilePreload, fingerprintInjectMod.getPreloadSnippet(fingerprint), 'utf8');
    } catch (err) {
      console.warn('[main] could not write profile preload, continuing without it:', err.message);
      profilePreload = null;
    }
  }
  const winWidth = (fingerprint && fingerprint.screen && fingerprint.screen.width) || 1280;
  const winHeight = (fingerprint && fingerprint.screen && fingerprint.screen.height) || 860;

  // V1.3 — the profile browser window comes from src/browser-window.js
  // (agent A). The old bare `new BrowserWindow()` + win.loadURL() had
  // no did-fail handling, so a failed load showed as BLANK WHITE.
  // If that module is not ready yet, fail LOUDLY with an explicit
  // error instead of opening a bare window that can go blank.
  if (!browserWindowMod || typeof browserWindowMod.createProfileBrowserWindow !== 'function') {
    throw new Error('Browser window module not ready — profile browser cannot be launched yet. Please update Apex Browser and try again.');
  }

  // Fingerprint inject script (string): previously executed on every
  // dom-ready here; now handed to the browser-window module, which
  // runs it on each navigation.
  let fingerprintInject = null;
  if (fingerprint && fingerprintInjectMod && typeof fingerprintInjectMod.getInjectScript === 'function') {
    try {
      fingerprintInject = fingerprintInjectMod.getInjectScript(fingerprint);
    } catch (_) { /* best effort — window still opens without inject */ }
  }

  // Per-launch state for the error page + Retry: last known URL and the
  // proxy-check result from the gate above. Set BEFORE creating the
  // window so onLoadError can use it even if the first load fails fast.
  profileLaunchInfo.set(profileId, {
    startUrl: launchConfig.startUrl,
    lastUrl: launchConfig.startUrl,
    proxyCheck: proxyCheckResult,
  });
  if (proxyCheckResult) profileProxyChecks.set(profileId, proxyCheckResult);

  let profileWinHandle = null; // set by the create call; onLoadError closes over it
  // NOTE: createProfileBrowserWindow is ASYNC (verified in
  // src/browser-window.js) — it must be awaited; the handle is
  // { window, getState, navigate, back, forward, reload, newTab,
  //   closeTab, switchTab, close }, not a bare BrowserWindow.
  const winHandle = await browserWindowMod.createProfileBrowserWindow({
    partition,
    userAgent,
    profilePreload,
    icon: APP_ICON,
    title: `${profile.name} — Apex Browser`,
    startUrl: launchConfig.startUrl,
    fingerprintInject,
    // Size hints from the fingerprint (supported: opts.width/height,
    // defaults 1280x860 in the module).
    width: Math.min(winWidth, 1920),
    height: Math.min(winHeight, 1080),
    onTabState: (state) => {
      // The module sends the full tab state:
      // { tabs: [{ id, title, url, loading, error }], activeTabId, ... }.
      // Only the ACTIVE tab's URL is the Retry target. data: URLs (our
      // own error page) are ignored so a shown error page never
      // overwrites the failed URL.
      try {
        const info = profileLaunchInfo.get(profileId);
        if (!info || !state || typeof state !== 'object') return;
        let url = typeof state.url === 'string' ? state.url : '';
        if (!url && Array.isArray(state.tabs)) {
          const active = state.tabs.find((t) => t && t.id === state.activeTabId) || state.tabs[0];
          if (active && typeof active.url === 'string') url = active.url;
        }
        if (url && !url.startsWith('data:')) info.lastUrl = url;
      } catch (_) { /* best effort */ }
    },
    onLoadError: (...args) => { handleProfileLoadError(profileId, args, profileWinHandle); },
  });
  profileWinHandle = winHandle;
  // The module returns a BrowserWindow, or a handle holding it in
  // `.window` (or `.getWindow()`). Normalise to the window for the
  // existing closed/status bookkeeping below.
  const win = winHandle && winHandle.window
    ? winHandle.window
    : (winHandle && typeof winHandle.getWindow === 'function' ? winHandle.getWindow() : winHandle);
  if (!win || typeof win.on !== 'function' || !win.webContents) {
    throw new Error('Browser window module did not return a usable window — profile browser cannot be launched yet.');
  }
  profileWindowHandles.set(profileId, winHandle);

  // Apply fingerprint at the session level where Electron supports it.
  try {
    if (fingerprint && fingerprint.webrtc && ses.setWebRTCIPHandlingPolicy) {
      // 'altered' handling is applied by the fingerprint module in the
      // renderer/preload layer where available; session-level best effort:
      ses.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    }
  } catch (err) { console.warn('[main] WebRTC policy failed:', err.message); }

  // V1.2 step 2 — pehli tab hamesha IP-check site kholegi (default ON),
  // taaki user turant dekh sake IP change hui ya nahi, aur kis country
  // ki dikh rahi hai. URL exact: https://whatismyipaddress.com
  // The start URL is loaded by createProfileBrowserWindow above
  // (startUrl option). A failed load reaches onLoadError, which shows
  // the src/error-page.js page instead of a blank window — there is
  // deliberately no win.loadURL() here any more.
  win.on('closed', () => {
    profileWindows.delete(profileId);
    profileWindowHandles.delete(profileId);
    profileLaunchInfo.delete(profileId);
    profileProxyChecks.delete(profileId);
    const h = profileKillswitches.get(profileId);
    if (h) { try { h.stop(); } catch (_) { /* best effort */ } profileKillswitches.delete(profileId); }
    try { if (profilesMod) profilesMod.setStatus(profileId, 'Ready'); } catch (_) { /* best effort */ }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('apex:profile-status', { id: profileId, status: 'Ready' });
  });

  profileWindows.set(profileId, win);
  if (ksHandle) profileKillswitches.set(profileId, ksHandle);
  try { profilesMod.setStatus(profileId, 'Launched'); } catch (_) { /* best effort */ }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('apex:profile-status', { id: profileId, status: 'Launched' });
  return {
    launched: true,
    reused: false,
    userAgent,
    startUrl: launchConfig.startUrl,
    proxyCheck: proxyCheckResult,
    keepLoggedIn: launchConfig.persistence.keepLoggedIn,
  };
}

function stopProfile(profileId) {
  const win = profileWindows.get(profileId);
  const h = profileKillswitches.get(profileId);
  if (h) { try { h.stop(); } catch (_) { /* best effort */ } profileKillswitches.delete(profileId); }
  if (!win || win.isDestroyed()) { profileWindows.delete(profileId); return { stopped: false }; }
  win.close();
  profileWindows.delete(profileId);
  return { stopped: true };
}

// V1.3 — Retry from the in-window error page. The error page lives in
// a tab view, whose preload does NOT expose window.apexBrowser (that
// bridge exists only in the toolbar renderer), so the button's live
// path is a direct navigation back to the failed URL
// (APEX_RETRY_URL in src/error-page.js). This channel is the
// main-process target offered in case a preload ever wires a retry()
// hook to it: it reloads the profile tab's last URL via the
// browser-window handle. It is a NEW handler — no existing IPC
// handler was touched.
ipcMain.handle('apex:profile-browser:retry', async (_e, profileId) => {
  try { return ok(reloadProfileWindow(profileId)); } catch (e) { return fail(e); }
});

// ---------------------------------------------------------------------------
// IPC — safe, explicit handlers only (see preload.js)
// ---------------------------------------------------------------------------
function ok(data) { return { ok: true, data }; }
function fail(err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }

ipcMain.handle('apex:profiles:list', async () => {
  try { return ok(profilesMod ? profilesMod.listProfiles() : []); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:get', async (_e, id) => {
  try { return ok(profilesMod ? profilesMod.getProfile(id) : null); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:create', async (_e, input) => {
  try { return ok(profilesMod.createProfile(input)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:update', async (_e, id, patch) => {
  try { return ok(profilesMod.updateProfile(id, patch)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:delete', async (_e, id) => {
  try { stopProfile(id); return ok(profilesMod.deleteProfile(id)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:clone', async (_e, id) => {
  try { return ok(profilesMod.cloneProfile(id)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:disable', async (_e, id, disabled) => {
  try { return ok(profilesMod.disableProfile(id, disabled)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:move-group', async (_e, id, group) => {
  try { return ok(profilesMod.moveToGroup(id, group)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:launch', async (_e, id) => {
  try { return ok(await launchProfile(id)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:stop', async (_e, id) => {
  try {
    const r = stopProfile(id);
    if (profilesMod) profilesMod.setStatus(id, 'Ready');
    return ok(r);
  } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:limit', async () => {
  try {
    return ok({
      edition: EDITION,
      limit: profilesMod ? profilesMod.getProfileLimit() : 10,
      used: profilesMod ? profilesMod.listProfiles().length : 0,
    });
  } catch (e) { return fail(e); }
});

// V1.1 — Gmail accounts per profile (max 3, label + login state only).
ipcMain.handle('apex:profiles:gmail:list', async (_e, id) => {
  try { return ok(profilesMod.getGmailAccounts(id)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:gmail:add', async (_e, id, account) => {
  try { return ok(profilesMod.addGmailAccount(id, account)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:gmail:remove', async (_e, id, accountIdOrEmail) => {
  try { return ok(profilesMod.removeGmailAccount(id, accountIdOrEmail)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:gmail:switch', async (_e, id, accountIdOrEmail) => {
  try { return ok(profilesMod.switchGmailAccount(id, accountIdOrEmail)); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:profiles:gmail:active', async (_e, id) => {
  try { return ok(profilesMod.getActiveGmailAccount(id)); } catch (e) { return fail(e); }
});

ipcMain.handle('apex:proxy:check', async (_e, proxy) => {
  try {
    if (proxyMod && typeof proxyMod.checkProxy === 'function') return ok(await proxyMod.checkProxy(proxy));
    return fail(new Error('Proxy module is not available yet.'));
  } catch (e) { return fail(e); }
});

ipcMain.handle('apex:settings:get', async () => {
  try {
    if (settingsMod && typeof settingsMod.loadSettings === 'function') {
      const p = settingsPath();
      return ok(p ? settingsMod.loadSettings(p) : settingsMod.loadSettings());
    }
    return ok({ edition: EDITION });
  } catch (e) { return fail(e); }
});
ipcMain.handle('apex:settings:save', async (_e, settings) => {
  try {
    if (settingsMod && typeof settingsMod.saveSettings === 'function') {
      const p = settingsPath();
      if (!p) return fail(new Error('Settings store path is not available yet.'));
      const saved = settingsMod.saveSettings(p, settings);
      if (saved && saved.edition) EDITION = String(saved.edition).toLowerCase();
      return ok(saved);
    }
    return fail(new Error('Settings module is not available yet.'));
  } catch (e) { return fail(e); }
});
ipcMain.handle('apex:settings:plans', async () => {
  try {
    if (plansMod && plansMod.PLANS) return ok(plansMod.PLANS);
    if (settingsMod && settingsMod.PLANS) return ok(settingsMod.PLANS);
    return ok({ public: { profileLimit: 3 }, admin: { profileLimit: 'unlimited' } });
  } catch (e) { return fail(e); }
});

ipcMain.handle('apex:fingerprint:generate', async (_e, profile) => {
  try {
    if (fingerprintMod && typeof fingerprintMod.generateFingerprint === 'function') {
      return ok(fingerprintMod.generateFingerprint(profile));
    }
    return ok({ userAgent: DEFAULT_UA, note: 'Fingerprint module not present yet — default user agent used.' });
  } catch (e) { return fail(e); }
});

ipcMain.handle('apex:shell:open-external', async (_e, url) => {
  try { await shell.openExternal(String(url)); return ok(true); } catch (e) { return fail(e); }
});
ipcMain.handle('apex:shell:edition', async () => ok({ edition: EDITION }));

app.whenReady().then(() => {
  EDITION = getEdition(); // re-read now that app.getPath('userData') is available
  console.log(`[main] Apex Browser starting — edition: ${EDITION}`);
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  // Keep macOS-style behaviour minimal: quit on Windows/Linux.
  if (process.platform !== 'darwin') app.quit();
});

module.exports = { launchProfile, stopProfile, getEdition };
