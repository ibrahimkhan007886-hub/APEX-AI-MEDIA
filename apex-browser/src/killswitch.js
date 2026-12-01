'use strict';

// ---------------------------------------------------------------------------
// killswitch.js — Apex Browser V1 (agent b: Proxy + Kill-Switch)
//
// Original code for Apex Browser.
//
// FAIL-CLOSED DESIGN (read this before changing anything):
//   Electron's session.setProxy({ mode: 'fixed_servers', ... }) is
//   fail-closed by design: when a fixed proxy is configured, Chromium
//   routes matching traffic through that proxy and FAILS the request
//   if the proxy is unreachable — it does NOT silently fall back to a
//   direct connection. That is the whole kill-switch: the danger is
//   not a failed request, it is ever clearing the proxy or switching
//   to 'system'/'direct' while a profile is supposed to be proxied.
//   So: (1) never call clearProxy() while a proxied profile is live;
//   (2) on disconnect, point the session at a DEAD proxy
//   (http://127.0.0.1:9 — nothing listens on port 9) so traffic is
//   blocked rather than leaked; (3) enforceFailClosed() adds a
//   webRequest.onBeforeRequest guard that cancels requests once the
//   disconnected flag is set, as a second layer under the dead proxy.
//   proxyBypassRules '<local>' keeps LAN/local addresses direct, as
//   Electron expects; all internet traffic still goes via the proxy.
// ---------------------------------------------------------------------------

const { normalizeProtocol, protocolScheme } = require('./proxy');

const DEAD_PROXY_RULES = 'http://127.0.0.1:9';

// Per-session fail-closed state. WeakMap so a destroyed session's
// state is garbage-collected instead of leaking.
const sessionState = new WeakMap();

function getState(session) {
  let state = sessionState.get(session);
  if (!state) {
    state = { disconnected: false, listener: null, monitor: null };
    sessionState.set(session, state);
  }
  return state;
}

function buildProxyConfig(proxy) {
  const scheme = protocolScheme(proxy && proxy.protocol);
  return {
    mode: 'fixed_servers',
    proxyRules: `${scheme}://${proxy.host}:${proxy.port}`,
    proxyBypassRules: '<local>',
  };
}

function assertSession(session) {
  if (!session || typeof session.setProxy !== 'function') {
    throw new TypeError('killswitch requires an Electron session with setProxy().');
  }
}

/**
 * Apply a proxy to an Electron session, fail-closed.
 * Calls session.setProxy({ mode: 'fixed_servers',
 *   proxyRules: '<protocol>://<host>:<port>',
 *   proxyBypassRules: '<local>' }).
 * Electron never falls back to direct in fixed_servers mode: if the
 * proxy dies, requests fail instead of leaking. Returns whatever
 * session.setProxy() returns (a Promise in Electron).
 */
function applyProxy(session, proxy) {
  assertSession(session);
  if (!proxy || !proxy.host || !proxy.port) {
    throw new Error('applyProxy requires a proxy with host and port.');
  }
  const state = getState(session);
  state.disconnected = false;
  return session.setProxy(buildProxyConfig(proxy));
}

/**
 * Point a session at the dead proxy (127.0.0.1:9) so all traffic is
 * blocked, not leaked. Internal helper — also exposed via the handle
 * returned by enforceFailClosed().
 */
function applyDeadProxy(session) {
  assertSession(session);
  return session.setProxy({
    mode: 'fixed_servers',
    proxyRules: DEAD_PROXY_RULES,
    proxyBypassRules: '<local>',
  });
}

/**
 * Apply the proxy AND install the fail-closed guard.
 * Same setProxy call as applyProxy(), plus a
 * session.webRequest.onBeforeRequest listener that cancels every
 * request once the disconnected flag is set.
 *
 * Returns a handle: { disconnect(), setDisconnected(v), isDisconnected(), stop() }
 *   disconnect()      — set the flag and re-point the session at the
 *                       dead proxy (127.0.0.1:9). Call this from the
 *                       monitor's onDisconnect or any disconnect path.
 *   setDisconnected(v)— set/clear the flag without touching setProxy.
 *   isDisconnected()  — read the flag.
 *   stop()            — remove the webRequest listener (best effort).
 * The handle's disconnect() is what makes a drop fail-closed instead
 * of falling back to direct.
 */
function enforceFailClosed(session, proxy) {
  assertSession(session);
  const state = getState(session);
  state.disconnected = false;

  const applied = applyProxy(session, proxy);

  // Second layer: cancel requests at the webRequest level once flagged.
  // Guarded so a fake/minimal session object without webRequest still
  // works (tests) — the dead-proxy setProxy above remains the primary
  // kill-switch in that case.
  if (session.webRequest && typeof session.webRequest.onBeforeRequest === 'function') {
    const listener = (details, callback) => {
      if (state.disconnected) {
        if (typeof callback === 'function') callback({ cancel: true });
        return { cancel: true };
      }
      if (typeof callback === 'function') callback({});
      return {};
    };
    state.listener = listener;
    try {
      // Electron accepts onBeforeRequest(listener) or
      // onBeforeRequest(filter, listener); listener-only is the form
      // used here.
      session.webRequest.onBeforeRequest(listener);
    } catch (_) {
      try {
        session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, listener);
      } catch (_) { /* listener is best-effort; dead proxy still applies */ }
    }
  }

  async function disconnect() {
    state.disconnected = true;
    try {
      await applyDeadProxy(session);
    } catch (err) {
      // Flag is already set, so the webRequest guard still blocks
      // traffic even if setProxy itself failed.
      console.warn('[killswitch] dead-proxy setProxy failed:', err && err.message);
    }
    return state.disconnected;
  }

  return {
    applied,
    disconnect,
    setDisconnected(value) { state.disconnected = Boolean(value); },
    isDisconnected() { return state.disconnected; },
    stop() {
      if (session.webRequest && state.listener) {
        try {
          // Electron: passing null removes the listener.
          session.webRequest.onBeforeRequest(null);
        } catch (_) { /* best effort */ }
        state.listener = null;
      }
    },
  };
}

/**
 * Periodically re-check a proxy and call onDisconnect on failure.
 * Uses checkProxy() with a short timeout so a dead proxy is noticed
 * promptly without a long hang. On the FIRST consecutive failure it
 * calls onDisconnect(result) once and stops — the caller (main
 * process) is expected to fail closed at that point (see
 * enforceFailClosed().disconnect()). It does NOT itself clear the
 * proxy or switch to direct: that would leak traffic.
 *
 * @param {object} session        Electron session (kept for symmetry
 *                                with applyProxy; not used directly
 *                                here — the callback owns the response).
 * @param {object} proxy          Proxy object ({ host, port, ... }).
 * @param {function} onDisconnect Called once as onDisconnect(result)
 *                                where result is the checkProxy()
 *                                result ({ connected:false, error }).
 * @param {number} [intervalMs=30000]  How often to re-check.
 * @param {number} [timeoutMs=5000]    Per-check timeout.
 * @returns {{ stop(): void, timer: object }} Handle; call stop() when
 *          the profile/window closes.
 */
function monitorProxy(session, proxy, onDisconnect, intervalMs = 30000, timeoutMs = 5000) {
  if (typeof onDisconnect !== 'function') {
    throw new TypeError('monitorProxy requires an onDisconnect callback.');
  }
  const { checkProxy } = require('./proxy');
  const interval = Number.isFinite(Number(intervalMs)) && Number(intervalMs) > 0
    ? Number(intervalMs)
    : 30000;
  let stopped = false;
  let inFlight = false;

  async function tick() {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const result = await checkProxy(proxy, timeoutMs);
      if (!result.connected && !stopped) {
        stopped = true;
        clearInterval(timer);
        onDisconnect(result);
      }
    } catch (err) {
      // checkProxy never throws by contract; this is belt-and-braces.
      if (!stopped) {
        stopped = true;
        clearInterval(timer);
        onDisconnect({
          connected: false, ip: null, country: null, timezone: null,
          pingMs: null, error: err && err.message ? err.message : 'Proxy monitor check failed.',
        });
      }
    } finally {
      inFlight = false;
    }
  }

  const timer = setInterval(tick, interval);
  if (timer.unref) timer.unref();
  return {
    timer,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * Clear the proxy from a session (back to a direct connection).
 * ONLY call this when the user explicitly removes the proxy / the
 * profile is closed — never as a fallback while a proxied profile is
 * live, or traffic will leak direct. Also clears the fail-closed
 * flag and removes the webRequest listener installed by
 * enforceFailClosed().
 */
function clearProxy(session) {
  assertSession(session);
  const state = sessionState.get(session);
  if (state) {
    state.disconnected = false;
    if (session.webRequest && state.listener) {
      try { session.webRequest.onBeforeRequest(null); } catch (_) { /* ignore */ }
      state.listener = null;
    }
  }
  return session.setProxy({ mode: 'direct' });
}

module.exports = {
  applyProxy,
  enforceFailClosed,
  monitorProxy,
  clearProxy,
  applyDeadProxy,
  DEAD_PROXY_RULES,
  // Re-exported for main-process convenience (same normalisation).
  normalizeProtocol,
  protocolScheme,
};
