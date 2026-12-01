'use strict';

// ---------------------------------------------------------------------------
// proxy.js — Apex Browser V1 (agent b: Proxy + Kill-Switch)
//
// Original code for Apex Browser. No third-party proxy code, branding or
// UI text is copied here.
//
// Proxy object shape (matches src/profiles.js):
//   { host, port, username, password, protocol }
//   protocol: 'HTTP' | 'HTTPS' | 'SOCKS5' (case-insensitive on input,
//   normalised to upper-case internally). Defaults to 'HTTP' when absent.
//
// Placeholders only in this file and in tests/docs: never put a real
// proxy password, real proxy IP, or a user email in code. Example values
// used below (203.0.113.10) are TEST-NET documentation addresses
// (RFC 5737) and are not real proxies.
// ---------------------------------------------------------------------------

const net = require('net');

const DEFAULT_TIMEOUT_MS = 8000;

// Targets used only for the post-handshake IP lookup, and only ever
// contacted *through* the proxy (or not at all — see checkProxy).
const IP_ECHO_HOST = 'api.ipify.org';
const IP_INFO_HOST = 'ipapi.co';

/**
 * Normalise a protocol value to 'HTTP' | 'HTTPS' | 'SOCKS5'.
 * Accepts 'socks' as an alias for 'SOCKS5'. Unknown values fall back
 * to 'HTTP' so callers never crash on a bad string.
 */
function normalizeProtocol(value) {
  const p = String(value == null ? 'HTTP' : value).trim().toUpperCase();
  if (p === 'HTTPS') return 'HTTPS';
  if (p === 'SOCKS5' || p === 'SOCKS' || p === 'SOCKS4') return 'SOCKS5';
  return 'HTTP';
}

/**
 * Scheme used in Electron proxyRules / proxy URLs for a protocol.
 * HTTP -> 'http', HTTPS -> 'https', SOCKS5 -> 'socks5'.
 */
function protocolScheme(protocol) {
  const p = normalizeProtocol(protocol);
  if (p === 'HTTPS') return 'https';
  if (p === 'SOCKS5') return 'socks5';
  return 'http';
}

/**
 * Parse a proxy string into { host, port, username, password }.
 *
 * Accepted forms:
 *   "ip:port"
 *   "ip:port:username:password"
 *   "host:port:user:pass"          (hostname instead of IP — same shape)
 *   "http://host:port:user:pass"   (an optional scheme prefix is stripped)
 *   "host:port:user"               (password defaults to '')
 *
 * A password containing ':' is kept whole (everything after the third
 * colon is the password). Throws an Error on a malformed string.
 */
function parseProxyString(str) {
  if (typeof str !== 'string' || !str.trim()) {
    throw new Error('Proxy string must be a non-empty string.');
  }
  let s = str.trim();
  // Strip an optional scheme prefix and any trailing slash/path.
  s = s.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '').replace(/\/.*$/, '');
  const parts = s.split(':');
  if (parts.length < 2) {
    throw new Error('Proxy string must be "host:port" or "host:port:username:password".');
  }
  const host = parts[0].trim();
  const port = Number(parts[1]);
  if (!host) throw new Error('Proxy host is empty.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Proxy port must be an integer 1-65535, got "${parts[1]}".`);
  }
  const username = parts.length >= 3 ? parts[2] : '';
  // Password may itself contain ':' — rejoin the remainder.
  const password = parts.length >= 4 ? parts.slice(3).join(':') : '';
  return { host, port, username, password };
}

/**
 * Reverse of parseProxyString: { host, port, username, password } ->
 * "host:port" or "host:port:username:password".
 */
function buildProxyString(proxy) {
  if (!proxy || typeof proxy !== 'object') {
    throw new Error('buildProxyString requires a proxy object.');
  }
  const host = String(proxy.host || '').trim();
  const port = Number(proxy.port);
  if (!host) throw new Error('Proxy host is empty.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Proxy port must be an integer 1-65535.');
  }
  if (proxy.username) {
    return `${host}:${port}:${proxy.username}:${proxy.password || ''}`;
  }
  return `${host}:${port}`;
}

/**
 * Validate a proxy object. Returns an error string, or null when valid.
 * Never throws.
 */
function validateProxy(proxy) {
  try {
    if (!proxy || typeof proxy !== 'object') return 'Proxy is missing.';
    if (!proxy.host || typeof proxy.host !== 'string' || !proxy.host.trim()) {
      return 'Proxy host is required.';
    }
    if (/\s/.test(String(proxy.host))) return 'Proxy host must not contain spaces.';
    const port = Number(proxy.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return 'Proxy port must be an integer between 1 and 65535.';
    }
    if (proxy.protocol != null) {
      const p = String(proxy.protocol).trim().toUpperCase();
      if (!['HTTP', 'HTTPS', 'SOCKS5', 'SOCKS'].includes(p)) {
        return 'Proxy protocol must be HTTP, HTTPS or SOCKS5.';
      }
    }
    if (proxy.username != null && typeof proxy.username !== 'string') {
      return 'Proxy username must be a string.';
    }
    if (proxy.password != null && typeof proxy.password !== 'string') {
      return 'Proxy password must be a string.';
    }
    return null;
  } catch (err) {
    return err && err.message ? err.message : 'Invalid proxy.';
  }
}

// --- internal helpers: raw TCP + handshakes (no heavy dependencies) -------

function tcpConnect(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`Connection timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  });
}

/** Read from a socket until `predicate(buffer)` is true, or timeout. */
function readUntil(socket, predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Timed out waiting for proxy response.'));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    function cleanup() {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
    }
    function onData(chunk) {
      buf = Buffer.concat([buf, chunk]);
      if (predicate(buf)) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(buf);
      }
    }
    function onError(err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    }
    socket.on('data', onData);
    socket.once('error', onError);
  });
}

function readBytes(socket, n, timeoutMs) {
  return readUntil(socket, (buf) => buf.length >= n, timeoutMs);
}

function httpConnectHandshake(socket, proxy, timeoutMs) {
  return new Promise((resolve, reject) => {
    const target = `${IP_ECHO_HOST}:443`;
    let req = `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n`;
    if (proxy.username) {
      const creds = Buffer.from(`${proxy.username}:${proxy.password || ''}`).toString('base64');
      req += `Proxy-Authorization: Basic ${creds}\r\n`;
    }
    req += 'Proxy-Connection: keep-alive\r\n\r\n';
    socket.write(req);
    readUntil(socket, (buf) => buf.indexOf('\r\n\r\n') !== -1, timeoutMs)
      .then((buf) => {
        const head = buf.toString('utf8', 0, buf.indexOf('\r\n\r\n'));
        const statusLine = head.split('\r\n')[0] || '';
        const m = statusLine.match(/HTTP\/\d+(?:\.\d+)?\s+(\d+)/);
        const code = m ? Number(m[1]) : 0;
        if (code === 200) return resolve();
        if (code === 407) return reject(new Error('Proxy authentication failed (HTTP 407). Check username/password.'));
        if (code) return reject(new Error(`Proxy CONNECT failed (HTTP ${code}).`));
        reject(new Error(`Proxy CONNECT failed: unexpected response "${statusLine}".`));
      })
      .catch(reject);
  });
}

async function socks5Handshake(socket, proxy, timeoutMs) {
  const hasAuth = Boolean(proxy.username);
  // Greeting: version 5, methods: no-auth (0x00), and user/pass (0x02) if set.
  socket.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
  const methodRes = await readBytes(socket, 2, timeoutMs);
  if (methodRes[0] !== 0x05) throw new Error('SOCKS5 proxy sent an invalid greeting reply.');
  const method = methodRes[1];
  if (method === 0xff) throw new Error('SOCKS5 proxy rejected all authentication methods.');
  if (method === 0x02) {
    if (!hasAuth) throw new Error('SOCKS5 proxy requires username/password authentication.');
    const user = Buffer.from(String(proxy.username), 'utf8');
    const pass = Buffer.from(String(proxy.password || ''), 'utf8');
    socket.write(Buffer.concat([
      Buffer.from([0x01, user.length]), user,
      Buffer.from([pass.length]), pass,
    ]));
    const authRes = await readBytes(socket, 2, timeoutMs);
    if (authRes[0] !== 0x01 || authRes[1] !== 0x00) {
      throw new Error('SOCKS5 authentication failed. Check username/password.');
    }
  } else if (method !== 0x00) {
    throw new Error(`SOCKS5 proxy requested unsupported auth method ${method}.`);
  }
  // CONNECT to api.ipify.org:443, address type 0x03 (domain name).
  const domain = Buffer.from(IP_ECHO_HOST, 'utf8');
  const req = Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03, domain.length]), domain,
    Buffer.from([0x01, 0xbb]), // port 443
  ]);
  socket.write(req);
  const res = await readBytes(socket, 10, timeoutMs);
  if (res[0] !== 0x05) throw new Error('SOCKS5 proxy sent an invalid CONNECT reply.');
  if (res[1] !== 0x00) {
    const reasons = { 1: 'general failure', 2: 'connection not allowed', 3: 'network unreachable', 4: 'host unreachable', 5: 'connection refused', 7: 'command not supported', 8: 'address type not supported' };
    throw new Error(`SOCKS5 CONNECT failed (${reasons[res[1]] || `code ${res[1]}`}).`);
  }
}

/**
 * Try to learn the egress IP / country / timezone *through* the proxy.
 * Uses Node's built-in fetch with undici's ProxyAgent when that is
 * available in this Node build. Returns null when no proxied lookup is
 * possible — the caller then falls back to "Unknown (TCP OK)" and must
 * NEVER fall back to a direct (non-proxied) fetch, which would expose
 * the machine's real IP as if it were the proxy's.
 */
async function proxiedGeoLookup(proxy, timeoutMs) {
  let ProxyAgent = null;
  try {
    // undici ships with Node 18+; require() works in Node >= 22 builds
    // used by this app, and fails cleanly elsewhere.
    const undici = require('undici');
    ProxyAgent = undici && undici.ProxyAgent;
  } catch (_) {
    ProxyAgent = null;
  }
  if (!ProxyAgent || typeof fetch !== 'function') return null;

  const scheme = protocolScheme(proxy.protocol);
  // SOCKS proxies are not supported by undici ProxyAgent — TCP OK only.
  if (scheme === 'socks5') return null;

  const auth = proxy.username
    ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@`
    : '';
  const proxyUrl = `${scheme}://${auth}${proxy.host}:${proxy.port}`;
  let dispatcher;
  try {
    dispatcher = new ProxyAgent(proxyUrl);
  } catch (_) {
    return null;
  }
  const deadline = Date.now() + Math.max(500, timeoutMs);
  const remaining = () => Math.max(500, deadline - Date.now());

  try {
    const ipRes = await fetch(`https://${IP_ECHO_HOST}?format=json`, {
      dispatcher,
      signal: AbortSignal.timeout(remaining()),
    });
    if (!ipRes.ok) return null;
    const ipJson = await ipRes.json().catch(() => null);
    const ip = ipJson && typeof ipJson.ip === 'string' ? ipJson.ip.trim() : '';
    if (!ip) return null;

    let country = null;
    let timezone = null;
    try {
      const infoRes = await fetch(`https://${IP_INFO_HOST}/json/`, {
        dispatcher,
        signal: AbortSignal.timeout(remaining()),
      });
      if (infoRes.ok) {
        const info = await infoRes.json().catch(() => null);
        if (info) {
          country = info.country_name || info.country || null;
          timezone = info.timezone || null;
        }
      }
    } catch (_) { /* country/timezone are best-effort only */ }

    return {
      ip,
      country: country || 'Unknown (TCP OK)',
      timezone: timezone || 'Unknown (TCP OK)',
    };
  } catch (_) {
    return null;
  }
}

function failResult(error, pingMs) {
  return {
    connected: false,
    ip: null,
    country: null,
    timezone: null,
    pingMs: typeof pingMs === 'number' ? pingMs : null,
    error: error instanceof Error ? error.message : String(error || 'Proxy check failed.'),
  };
}

/**
 * Check a proxy end-to-end and report what it can do.
 *
 * Steps: (1) validate, (2) TCP-connect to host:port (timed — this is
 * the ping), (3) protocol handshake — HTTP CONNECT for HTTP/HTTPS,
 * SOCKS5 greeting/auth/CONNECT for SOCKS5, (4) best-effort proxied
 * geo lookup (see proxiedGeoLookup).
 *
 * Returns a Promise that ALWAYS resolves (never throws / never rejects
 * uncaught) with:
 *   { connected, ip, country, timezone, pingMs, error }
 * On TCP/handshake failure: connected:false, ip:null, error set.
 * On TCP success without a usable geo lookup: connected:true,
 * ip = the proxy host, country/timezone = 'Unknown (TCP OK)'.
 * The machine's real IP is never reported as the proxy IP.
 */
async function checkProxy(proxy, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const start = Date.now();
  const timeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  try {
    const validationError = validateProxy(proxy);
    if (validationError) return failResult(validationError, null);

    const protocol = normalizeProtocol(proxy.protocol);
    const connectStart = Date.now();
    let socket;
    try {
      socket = await tcpConnect(proxy.host, Number(proxy.port), timeout);
    } catch (err) {
      const msg = /timed out/i.test(err.message)
        ? `Connection timed out after ${timeout}ms — host unreachable or port closed.`
        : `TCP connect failed: ${err.message}`;
      return failResult(msg, null);
    }
    const pingMs = Date.now() - connectStart;

    try {
      const remaining = Math.max(500, timeout - (Date.now() - start));
      if (protocol === 'SOCKS5') {
        await socks5Handshake(socket, proxy, remaining);
      } else {
        await httpConnectHandshake(socket, proxy, remaining);
      }
    } catch (err) {
      try { socket.destroy(); } catch (_) { /* ignore */ }
      return failResult(err.message || 'Proxy handshake failed.', pingMs);
    } finally {
      // Handshake socket is only for verification; close it before the
      // (separate) geo lookup so we never leak a half-open connection.
      try { socket.destroy(); } catch (_) { /* ignore */ }
    }

    // TCP + handshake succeeded. Geo lookup is best-effort through the
    // proxy only; on any failure fall back to TCP-OK placeholders.
    const remaining = Math.max(500, timeout - (Date.now() - start));
    const geo = await proxiedGeoLookup(proxy, remaining);
    if (geo) {
      return { connected: true, ip: geo.ip, country: geo.country, timezone: geo.timezone, pingMs, error: null };
    }
    return {
      connected: true,
      ip: String(proxy.host),
      country: 'Unknown (TCP OK)',
      timezone: 'Unknown (TCP OK)',
      pingMs,
      error: null,
    };
  } catch (err) {
    // Defensive: checkProxy must never throw uncaught.
    return failResult(err && err.message ? err.message : 'Proxy check failed.', null);
  }
}

module.exports = {
  parseProxyString,
  buildProxyString,
  validateProxy,
  checkProxy,
  normalizeProtocol,
  protocolScheme,
  DEFAULT_TIMEOUT_MS,
};
