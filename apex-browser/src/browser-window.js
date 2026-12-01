'use strict';

// ---------------------------------------------------------------------------
// browser-window.js — Apex Browser V1.3 repair (agent A: browser UI)
//
// Replaces the bare BrowserWindow in main.js launchProfile() (which called
// win.loadURL(startUrl) with no toolbar, tabs or loading state, so the
// launched profile window on Windows was BLANK WHITE with only the
// File/Edit/View/Window/Help menu).
//
// Design: ONE BrowserWindow loads renderer/profile-browser.html as the top
// chrome (tab strip + navigation toolbar, 84px tall). ONE Electron
// BrowserView per tab sits BELOW the toolbar and renders the web page.
// The toolbar renderer talks to this module only through the
// apex:browser:* IPC channels exposed by
// renderer/profile-browser-preload.js (context-isolated, no Node, no
// secrets in the renderer).
//
// main.js wiring is agent B's job. From main.js launchProfile() the call
// is (see the exact signature below):
//
//   const { createProfileBrowserWindow, IP_CHECK_URL } =
//     require('./src/browser-window');
//   const browser = await createProfileBrowserWindow({
//     partition,            // e.g. `persist:apex-<profileId>`
//     userAgent,            // fingerprint UA (falls back to Electron default)
//     profilePreload,       // per-profile fingerprint preload file path (or null)
//     icon: APP_ICON,       // build/icon.png — window icon, passed in by caller
//     title: `${profile.name} — Apex Browser`,
//     startUrl: launchConfig.startUrl, // first tab; caller passes IP_CHECK_URL
//     fingerprintInject,    // script string (or () => string) re-run on dom-ready
//     onTabState: (state) => { /* optional: mirror tab state to main window */ },
//     onLoadError: ({ url, errorCode, errorDescription }) => { /* agent B:
//       show the error page from src/error-page.js — this module only
//       reports the failure, it never builds the error page itself */ },
//   });
//
// The returned handle is { window, getState, navigate, newTab, closeTab,
// switchTab, close }. Keep a reference (e.g. in profileWindows) and call
// browser.close() from stopProfile().
//
// No real Gmail addresses, passwords, proxy passwords or user emails in
// this file — placeholders only.
// ---------------------------------------------------------------------------

const { BrowserWindow, BrowserView, ipcMain } = require('electron');
const path = require('path');

const IP_CHECK_URL = 'https://whatismyipaddress.com';

// Chrome height: tab strip (36px) + toolbar (48px). MUST match
// renderer/profile-browser.css (#tab-bar 36px + #toolbar 48px).
const TOOLBAR_HEIGHT = 84;

const TOOLBAR_HTML = path.join(__dirname, '..', 'renderer', 'profile-browser.html');
const TOOLBAR_PRELOAD = path.join(__dirname, '..', 'renderer', 'profile-browser-preload.js');

// Chromium net error for an aborted load (e.g. user navigated away
// mid-load). Not a real failure — never surfaced as an error page.
const ERR_ABORTED = -3;

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 860;

// ---------------------------------------------------------------------------
// normalizeUrl(input) — what the address bar / first tab understand.
//   '' / whitespace only  -> IP_CHECK_URL (never a blank tab)
//   full URL with scheme  -> passed through unchanged
//     (https://…, http://…, about:blank, file://…, …)
//   domain / IP / localhost, with optional path/port/query
//                          -> https://… prepended
//   anything else (spaces, single word, no dot) -> Google search
// ---------------------------------------------------------------------------
function normalizeUrl(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return IP_CHECK_URL;
  // Already a full URL: any scheme with "//" (https://, http://, ftp://…).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  // Schemes without "//": about:blank, file:/…, data:…, blob:…, chrome:…
  // ("localhost:3000" is NOT a scheme — it is a host with a port.)
  if (/^(about|file|data|blob|chrome|view-source):/i.test(raw)) return raw;
  // Bare host: domain (has a dot), IPv4, localhost, host:port, host/path…
  // (a dot, a port, localhost, or an IP means "address", not "search").
  const noSpaces = !/\s/.test(raw);
  const looksLikeHost = noSpaces && (
    /localhost/i.test(raw) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(raw) ||
    /^[^/\s:?#]+\.[^/\s:?#]+/.test(raw)
  );
  if (looksLikeHost) return 'https://' + raw.replace(/^\/+/, '');
  return 'https://www.google.com/search?q=' + encodeURIComponent(raw);
}

// ---------------------------------------------------------------------------
// IPC routing: one global set of handlers, dispatched to the window that
// sent the message (via event.sender — the toolbar webContents). This
// keeps N profile windows working side by side without re-registering
// handlers per window (re-registering the same channel throws).
// ---------------------------------------------------------------------------
const instances = new Map(); // toolbar webContents id -> browser handle
let ipcRegistered = false;

function instanceForEvent(event) {
  const sender = event && event.sender;
  if (!sender || sender.isDestroyed()) return null;
  return instances.get(sender.id) || null;
}

function ok(data) { return { ok: true, data }; }
function fail(err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle('apex:browser:navigate', async (event, url) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.navigate(url)); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:back', async (event) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.back()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:forward', async (event) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.forward()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:reload', async (event) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.reload()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:new-tab', async (event, url) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.newTab(url)); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:close-tab', async (event, id) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.closeTab(id)); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:switch-tab', async (event, id) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.switchTab(id)); } catch (e) { return fail(e); }
  });
  ipcMain.handle('apex:browser:get-state', async (event) => {
    const inst = instanceForEvent(event);
    if (!inst) return fail(new Error('Profile browser window is no longer open.'));
    try { return ok(inst.getState()); } catch (e) { return fail(e); }
  });
}

// ---------------------------------------------------------------------------
// createProfileBrowserWindow(options)
//   options: {
//     partition,        // session partition, e.g. `persist:apex-<id>`
//     userAgent,        // optional fingerprint UA
//     profilePreload,   // optional per-profile fingerprint preload file
//     icon,             // window icon path (caller passes build/icon.png)
//     title,            // window title, e.g. `${profile.name} — Apex Browser`
//     startUrl,         // first tab URL (caller passes IP_CHECK_URL)
//     fingerprintInject,// optional script string or () => string, dom-ready
//     onTabState,       // optional (state) => void, on every tab change
//     onLoadError,      // optional ({ url, errorCode, errorDescription,
//                       //   tabId }) => void — caller shows the error page
//     onClosed,         // optional () => void
//     width, height,    // optional window size (defaults 1280x860)
//   }
// Throws if the toolbar HTML fails to load, so the caller can show an
// error instead of a blank white window. Never shows an empty window:
// the window stays hidden until the toolbar AND the first tab exist.
// ---------------------------------------------------------------------------
async function createProfileBrowserWindow(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const partition = typeof opts.partition === 'string' && opts.partition
    ? opts.partition : 'persist:apex-default';
  const userAgent = typeof opts.userAgent === 'string' && opts.userAgent
    ? opts.userAgent : undefined;
  const profilePreload = typeof opts.profilePreload === 'string' && opts.profilePreload
    ? opts.profilePreload : undefined;
  const title = typeof opts.title === 'string' && opts.title
    ? opts.title : 'Apex Browser';
  const startUrl = normalizeUrl(opts.startUrl || IP_CHECK_URL);
  const fingerprintInject = opts.fingerprintInject;
  const onTabState = typeof opts.onTabState === 'function' ? opts.onTabState : null;
  const onLoadError = typeof opts.onLoadError === 'function' ? opts.onLoadError : null;
  const onClosed = typeof opts.onClosed === 'function' ? opts.onClosed : null;
  const width = Number.isFinite(opts.width) ? opts.width : DEFAULT_WIDTH;
  const height = Number.isFinite(opts.height) ? opts.height : DEFAULT_HEIGHT;

  registerIpc();

  const win = new BrowserWindow({
    width,
    height,
    minWidth: 800,
    minHeight: 500,
    title,
    icon: opts.icon,
    show: false, // shown only after toolbar + first tab are ready
    webPreferences: {
      partition,
      preload: TOOLBAR_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // --- Tab bookkeeping (main process is the source of truth) ---
  const tabs = []; // { id, view, title, url, loading, error }
  let nextTabId = 1;
  let activeTabId = null;
  let destroyed = false;

  function getActiveTab() {
    return tabs.find((t) => t.id === activeTabId) || null;
  }

  function publicTab(tab) {
    return {
      id: tab.id,
      title: tab.title || '',
      url: tab.url || '',
      loading: !!tab.loading,
      error: tab.error || null,
    };
  }

  function getState() {
    const active = getActiveTab();
    const wc = active && active.view && !active.view.webContents.isDestroyed()
      ? active.view.webContents : null;
    return {
      tabs: tabs.map(publicTab),
      activeTabId,
      canGoBack: wc ? wc.canGoBack() : false,
      canGoForward: wc ? wc.canGoForward() : false,
    };
  }

  function emitState() {
    const state = getState();
    if (!win.isDestroyed()) {
      try { win.webContents.send('apex:browser:state', state); } catch (_) { /* toolbar gone */ }
    }
    if (onTabState) { try { onTabState(state); } catch (_) { /* caller callback must not break tabs */ } }
    return state;
  }

  function layoutViews() {
    if (win.isDestroyed()) return;
    const bounds = win.getContentBounds();
    const viewHeight = Math.max(0, bounds.height - TOOLBAR_HEIGHT);
    tabs.forEach((tab) => {
      if (tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: bounds.width, height: viewHeight });
      }
    });
  }

  function attachActiveView() {
    if (win.isDestroyed()) return;
    const active = getActiveTab();
    try {
      win.setBrowserView(active ? active.view : null);
    } catch (_) { /* window closing */ }
    layoutViews();
  }

  function runFingerprintInject(view) {
    if (!fingerprintInject) return;
    let script = null;
    try {
      script = typeof fingerprintInject === 'function' ? fingerprintInject() : fingerprintInject;
    } catch (_) { return; }
    if (typeof script !== 'string' || !script) return;
    try {
      view.webContents.executeJavaScript(script).catch(() => { /* page navigated away */ });
    } catch (_) { /* best effort */ }
  }

  function createTab(url) {
    const id = nextTabId++;
    const view = new BrowserView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        ...(profilePreload ? { preload: profilePreload } : {}),
      },
    });
    if (userAgent) { try { view.webContents.setUserAgent(userAgent); } catch (_) { /* best effort */ } }

    const tab = { id, view, title: '', url: normalizeUrl(url), loading: true, error: null };
    tabs.push(tab);

    const wc = view.webContents;

    wc.on('page-title-updated', (_event, pageTitle) => {
      tab.title = String(pageTitle || '');
      emitState();
    });
    wc.on('did-navigate', (_event, navigatedUrl) => {
      tab.url = String(navigatedUrl || '');
      tab.error = null;
      emitState();
    });
    wc.on('did-navigate-in-page', (_event, navigatedUrl) => {
      tab.url = String(navigatedUrl || '');
      emitState();
    });
    wc.on('did-start-loading', () => { tab.loading = true; emitState(); });
    wc.on('did-stop-loading', () => { tab.loading = false; emitState(); });
    wc.on('did-finish-load', () => { tab.loading = false; tab.error = null; emitState(); });
    wc.on('dom-ready', () => runFingerprintInject(view));
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      tab.loading = false;
      if (!isMainFrame || errorCode === ERR_ABORTED) return; // sub-frame / aborted: not an error page
      tab.error = {
        url: String(validatedURL || tab.url || ''),
        errorCode,
        errorDescription: String(errorDescription || ''),
      };
      if (onLoadError) {
        try {
          onLoadError({ url: tab.error.url, errorCode, errorDescription: tab.error.errorDescription, tabId: id });
        } catch (_) { /* caller callback must not break tabs */ }
      }
      emitState();
    });
    wc.on('render-process-gone', (_event, details) => {
      tab.loading = false;
      tab.error = {
        url: tab.url || '',
        errorCode: -1,
        errorDescription: 'Renderer process crashed' +
          (details && details.reason ? ` (${details.reason})` : ''),
      };
      if (onLoadError) {
        try {
          onLoadError({ url: tab.error.url, errorCode: -1, errorDescription: tab.error.errorDescription, tabId: id });
        } catch (_) { /* ignore */ }
      }
      emitState();
    });
    // Links with target="_blank" open as a new tab in this window instead
    // of spawning a bare BrowserWindow (the original blank-window bug).
    wc.setWindowOpenHandler(({ url: newUrl }) => {
      newTab(newUrl);
      return { action: 'deny' };
    });

    view.webContents.loadURL(tab.url).catch(() => { /* did-fail-load reports it */ });
    return tab;
  }

  function switchTab(id) {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return getState();
    activeTabId = tab.id;
    attachActiveView();
    return emitState();
  }

  function newTab(url) {
    const tab = createTab(url == null || String(url).trim() === '' ? IP_CHECK_URL : url);
    activeTabId = tab.id;
    attachActiveView();
    return emitState();
  }

  function closeTab(id) {
    const index = tabs.findIndex((t) => t.id === id);
    if (index === -1) return getState();
    const [removed] = tabs.splice(index, 1);
    try {
      if (removed.view && !removed.view.webContents.isDestroyed()) {
        removed.view.webContents.destroy();
      }
    } catch (_) { /* already gone */ }
    if (tabs.length === 0) {
      // Last tab closed: close the window, like Chrome.
      try { win.close(); } catch (_) { /* already closing */ }
      return { tabs: [], activeTabId: null, canGoBack: false, canGoForward: false };
    }
    if (activeTabId === id) {
      // Activate the neighbour that took this tab's place (or the last tab).
      const next = tabs[Math.min(index, tabs.length - 1)];
      activeTabId = next.id;
    }
    attachActiveView();
    return emitState();
  }

  function navigate(url) {
    const active = getActiveTab();
    if (!active) return newTab(url);
    const target = normalizeUrl(url);
    active.url = target;
    active.error = null;
    active.loading = true;
    active.view.webContents.loadURL(target).catch(() => { /* did-fail-load reports it */ });
    return emitState();
  }

  function back() {
    const active = getActiveTab();
    if (active && active.view.webContents.canGoBack()) active.view.webContents.goBack();
    return getState();
  }

  function forward() {
    const active = getActiveTab();
    if (active && active.view.webContents.canGoForward()) active.view.webContents.goForward();
    return getState();
  }

  function reload() {
    const active = getActiveTab();
    if (active) {
      active.error = null;
      active.view.webContents.reload();
    }
    return emitState();
  }

  function destroyAllViews() {
    tabs.splice(0).forEach((tab) => {
      try {
        if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.destroy();
      } catch (_) { /* ignore */ }
    });
    activeTabId = null;
  }

  const handle = {
    window: win,
    getState,
    navigate,
    back,
    forward,
    reload,
    newTab,
    closeTab,
    switchTab,
    close() { try { win.close(); } catch (_) { /* already closed */ } },
  };

  // --- Window lifecycle ---
  win.on('resize', layoutViews);
  win.on('closed', () => {
    destroyed = true;
    instances.delete(win.webContents.id);
    destroyAllViews();
    if (onClosed) { try { onClosed(); } catch (_) { /* ignore */ } }
  });

  // --- Load the toolbar. A failure here MUST throw: the caller shows an
  // error instead of the blank white window the user reported. The window
  // is still hidden (show: false) at this point, so nothing blank is
  // ever displayed. ---
  try {
    await win.loadFile(TOOLBAR_HTML);
  } catch (err) {
    try { win.destroy(); } catch (_) { /* ignore */ }
    throw new Error(`Profile browser toolbar failed to load: ${err.message}`);
  }
  if (win.isDestroyed()) {
    throw new Error('Profile browser window was closed before the toolbar finished loading.');
  }

  instances.set(win.webContents.id, handle);

  // First tab MUST load the caller's startUrl (IP-check URL by default).
  // Created only after the toolbar loaded, then the window is shown.
  newTab(startUrl);
  win.show();
  win.focus();

  return handle;
}

module.exports = {
  createProfileBrowserWindow,
  IP_CHECK_URL,
  normalizeUrl,
  TOOLBAR_HEIGHT,
};
