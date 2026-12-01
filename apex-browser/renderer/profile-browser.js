'use strict';

// profile-browser.js — toolbar + tab strip logic for the profile browser
// window. Runs in the toolbar renderer only, with NO Node access: the
// only bridge is window.apexBrowser from renderer/profile-browser-preload.js
// (invoke-only IPC to the main process, same { ok, data } envelope as
// the main window's preload.js). Tab switching uses
// apex:browser:switch-tab — see the note in profile-browser-preload.js.

(function () {
  var bridge = window.apexBrowser;

  var tabsEl = document.getElementById('tabs');
  var newTabBtn = document.getElementById('new-tab-btn');
  var backBtn = document.getElementById('back-btn');
  var forwardBtn = document.getElementById('forward-btn');
  var reloadBtn = document.getElementById('reload-btn');
  var spinnerEl = document.getElementById('loading-spinner');
  var addressBar = document.getElementById('address-bar');
  var errorBar = document.getElementById('error-bar');
  var errorMessageEl = document.getElementById('error-message');
  var errorRetryBtn = document.getElementById('error-retry-btn');
  var errorDismissBtn = document.getElementById('error-dismiss-btn');
  var viewHostMessage = document.getElementById('view-host-message');

  var lastState = null;
  var lastErrorKey = ''; // "tabId|errorCode" — so dismiss sticks until a new error
  var errorDismissedFor = '';

  function unwrap(result) {
    if (result && typeof result === 'object' && 'ok' in result) {
      if (result.ok) return result.data;
      throw new Error(result.error || 'Browser command failed.');
    }
    return result;
  }

  function activeTab(state) {
    if (!state || !Array.isArray(state.tabs)) return null;
    for (var i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === state.activeTabId) return state.tabs[i];
    }
    return state.tabs[0] || null;
  }

  function render(state) {
    if (!state || !Array.isArray(state.tabs)) return;
    lastState = state;
    var active = activeTab(state);

    // --- Tabs ---
    tabsEl.innerHTML = '';
    state.tabs.forEach(function (tab) {
      var tabEl = document.createElement('button');
      tabEl.type = 'button';
      tabEl.className = 'tab' + (tab.id === state.activeTabId ? ' active' : '') + (tab.loading ? ' loading' : '');
      tabEl.setAttribute('role', 'tab');
      tabEl.title = tab.url || tab.title || 'New tab';
      tabEl.addEventListener('click', function () {
        if (tab.id !== state.activeTabId) call('switchTab', tab.id);
      });

      if (tab.loading) {
        var spin = document.createElement('span');
        spin.className = 'tab-spinner';
        tabEl.appendChild(spin);
      }
      var titleEl = document.createElement('span');
      titleEl.className = 'tab-title';
      titleEl.textContent = tab.loading && !tab.title ? 'Loading…' : (tab.title || tab.url || 'New tab');
      tabEl.appendChild(titleEl);

      // Close button: shown on every tab; the last tab's close closes
      // the window (main-process behaviour, like Chrome).
      var closeEl = document.createElement('span');
      closeEl.className = 'tab-close';
      closeEl.textContent = '×';
      closeEl.title = 'Close tab';
      closeEl.addEventListener('click', function (ev) {
        ev.stopPropagation();
        call('closeTab', tab.id);
      });
      tabEl.appendChild(closeEl);
      tabsEl.appendChild(tabEl);
    });

    // --- Navigation buttons + spinner ---
    backBtn.disabled = !state.canGoBack;
    forwardBtn.disabled = !state.canGoForward;
    var loading = !!(active && active.loading);
    spinnerEl.classList.toggle('hidden', !loading);
    reloadBtn.title = loading ? 'Reload' : 'Reload';

    // --- Address bar: never clobber what the user is typing ---
    if (document.activeElement !== addressBar) {
      var url = active ? (active.url || '') : '';
      if (addressBar.value !== url) addressBar.value = url;
    }

    // --- Error bar: show the active tab's load error until dismissed ---
    var err = active && active.error ? active.error : null;
    var errKey = err ? (active.id + '|' + err.errorCode) : '';
    if (err && errKey !== errorDismissedFor) {
      errorMessageEl.textContent = 'Could not load ' + (err.url || active.url || 'this page') +
        ' — ' + (err.errorDescription || ('error ' + err.errorCode)) + '.';
      errorBar.classList.remove('hidden');
      lastErrorKey = errKey;
    } else if (!err) {
      errorBar.classList.add('hidden');
      errorDismissedFor = '';
      lastErrorKey = '';
    }

    // --- View-host placeholder text ---
    if (viewHostMessage) {
      viewHostMessage.textContent = state.tabs.length === 0
        ? 'No tabs open.'
        : (loading ? 'Loading…' : '');
    }

    // Keep the window title in step with the active tab.
    if (active && active.title) document.title = active.title + ' — Apex Browser';
  }

  function call(method) {
    if (!bridge || typeof bridge[method] !== 'function') {
      showBridgeError();
      return Promise.resolve(null);
    }
    var args = Array.prototype.slice.call(arguments, 1);
    return Promise.resolve(bridge[method].apply(bridge, args))
      .then(function (result) {
        var data = unwrap(result);
        if (data) render(data);
        return data;
      })
      .catch(function (err) {
        showError('Browser command failed: ' + (err && err.message ? err.message : err));
        return null;
      });
  }

  function refresh() {
    if (!bridge || typeof bridge.getState !== 'function') { showBridgeError(); return; }
    Promise.resolve(bridge.getState())
      .then(function (result) { var data = unwrap(result); if (data) render(data); })
      .catch(function () { /* keep last rendered state; polling retries */ });
  }

  function showBridgeError() {
    if (errorBar.classList.contains('hidden')) {
      errorMessageEl.textContent = 'Toolbar could not reach the browser process. Close and relaunch the profile.';
      errorBar.classList.remove('hidden');
    }
  }

  function showError(message) {
    errorMessageEl.textContent = message;
    errorBar.classList.remove('hidden');
  }

  // --- Toolbar events ---
  backBtn.addEventListener('click', function () { call('back'); });
  forwardBtn.addEventListener('click', function () { call('forward'); });
  reloadBtn.addEventListener('click', function () { call('reload'); });
  newTabBtn.addEventListener('click', function () { call('newTab'); });

  addressBar.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      var value = addressBar.value.trim();
      if (value) { call('navigate', value); addressBar.blur(); }
    } else if (ev.key === 'Escape') {
      var active = lastState ? activeTab(lastState) : null;
      addressBar.value = active ? (active.url || '') : '';
      addressBar.blur();
    }
  });
  addressBar.addEventListener('focus', function () { addressBar.select(); });

  errorRetryBtn.addEventListener('click', function () {
    errorBar.classList.add('hidden');
    call('reload');
  });
  errorDismissBtn.addEventListener('click', function () {
    errorBar.classList.add('hidden');
    errorDismissedFor = lastErrorKey;
  });

  // --- Live updates: main pushes state on every tab event; poll as a
  // fallback so a missed push never leaves stale titles / spinner. ---
  if (bridge && typeof bridge.onState === 'function') {
    bridge.onState(function (state) { render(state); });
  }
  setInterval(refresh, 2000);

  // Initial state (first tab is created by the main process before the
  // window is shown, so this should already list the start URL).
  refresh();
})();
