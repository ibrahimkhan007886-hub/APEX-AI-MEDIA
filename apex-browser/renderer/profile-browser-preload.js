'use strict';

// profile-browser-preload.js — context-isolated preload for the profile
// browser TOOLBAR renderer (renderer/profile-browser.html).
//
// Exposes ONLY browser-control IPC under window.apexBrowser. No Node
// access, no Electron internals, no secrets, no profile/proxy data in
// the renderer. Every invoke returns the main process's
// { ok: true, data } / { ok: false, error } envelope (same shape as
// preload.js); profile-browser.js unwraps it.
//
// Channels (invoke, renderer -> main):
//   apex:browser:navigate(url)    load a URL in the active tab
//   apex:browser:back             active tab back
//   apex:browser:forward          active tab forward
//   apex:browser:reload           active tab reload
//   apex:browser:new-tab(url?)    open a tab (default: IP-check URL)
//   apex:browser:close-tab(id)    close a tab (last tab closes window)
//   apex:browser:switch-tab(id)   activate a tab
//   apex:browser:get-state        { tabs, activeTabId, canGoBack, canGoForward }
//
// NOTE on switch-tab: the toolbar cannot offer clickable tabs without
// it — none of the other seven channels can activate an existing tab
// (navigate would load the URL into the WRONG tab). It takes only a tab
// id and is the same safe class as close-tab. If a strict seven-channel
// policy is ever required, remove switchTab here and in
// src/browser-window.js and fall back to polling get-state (tabs would
// then be display-only, not clickable).
//
// Push (main -> renderer, subscription only, no invoke):
//   apex:browser:state            full tab state, sent on every tab event

const { contextBridge, ipcRenderer } = require('electron');

function call(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('apexBrowser', {
  navigate: (url) => call('apex:browser:navigate', String(url == null ? '' : url)),
  back: () => call('apex:browser:back'),
  forward: () => call('apex:browser:forward'),
  reload: () => call('apex:browser:reload'),
  newTab: (url) => call('apex:browser:new-tab', url == null ? undefined : String(url)),
  closeTab: (id) => call('apex:browser:close-tab', id),
  switchTab: (id) => call('apex:browser:switch-tab', id),
  getState: () => call('apex:browser:get-state'),
  onState: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('apex:browser:state', listener);
    return () => ipcRenderer.removeListener('apex:browser:state', listener);
  },
});
