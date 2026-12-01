'use strict';

// ---------------------------------------------------------------------------
// proxy-check.js — Apex Browser V1 (agent b: Proxy + Kill-Switch)
//
// Small main-process helper: run checkProxy() and format the result
// for the UI. The renderer (renderer/proxy-ui.js) only ever receives
// this formatted shape — it never sees raw errors or internals.
// Placeholders only: no real proxy credentials are logged or stored here.
// ---------------------------------------------------------------------------

const { checkProxy } = require('./proxy');

/**
 * Normalise any checkProxy() result into the exact shape the UI
 * expects. Missing fields become null; a missing error becomes null.
 * The returned object always has: connected, ip, country, timezone,
 * pingMs, error.
 */
function formatProxyCheckResult(result) {
  const r = result && typeof result === 'object' ? result : {};
  return {
    connected: Boolean(r.connected),
    ip: typeof r.ip === 'string' && r.ip ? r.ip : null,
    country: typeof r.country === 'string' && r.country ? r.country : null,
    timezone: typeof r.timezone === 'string' && r.timezone ? r.timezone : null,
    pingMs: typeof r.pingMs === 'number' ? r.pingMs : null,
    error: typeof r.error === 'string' && r.error ? r.error : null,
  };
}

/**
 * Run a proxy check and return the UI-ready result.
 * Never throws: on unexpected failure it resolves to a
 * connected:false result (same contract as checkProxy).
 *
 * @param {object} proxy       Proxy object ({ host, port, username,
 *                             password, protocol }).
 * @param {number} [timeoutMs=8000] Per-check timeout.
 * @returns {Promise<{connected:boolean, ip:string|null,
 *   country:string|null, timezone:string|null, pingMs:number|null,
 *   error:string|null}>}
 */
async function checkProxyForUI(proxy, timeoutMs = 8000) {
  try {
    const result = await checkProxy(proxy, timeoutMs);
    return formatProxyCheckResult(result);
  } catch (err) {
    return {
      connected: false,
      ip: null,
      country: null,
      timezone: null,
      pingMs: null,
      error: err && err.message ? err.message : 'Proxy check failed.',
    };
  }
}

module.exports = { checkProxyForUI, formatProxyCheckResult };
