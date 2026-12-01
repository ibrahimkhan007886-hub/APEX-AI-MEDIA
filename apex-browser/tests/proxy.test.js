'use strict';

// ---------------------------------------------------------------------------
// proxy.test.js — Apex Browser V1 (agent b: Proxy + Kill-Switch)
//
// Plain Node test, no framework: `node tests/proxy.test.js`.
// Placeholders only: 203.0.113.10 is a TEST-NET documentation address
// (RFC 5737) — it is not a real proxy, so the checkProxy test below
// must return connected:false quickly and must never report the
// machine's real IP.
// ---------------------------------------------------------------------------

const assert = require('node:assert');
const path = require('node:path');

const { parseProxyString, buildProxyString, validateProxy, checkProxy } = require(path.join(__dirname, '..', 'src', 'proxy'));
const { applyProxy, enforceFailClosed, clearProxy } = require(path.join(__dirname, '..', 'src', 'killswitch'));
const { checkProxyForUI, formatProxyCheckResult } = require(path.join(__dirname, '..', 'src', 'proxy-check'));

let passed = 0;

function ok(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed += 1; console.log(`ok - ${name}`); })
    .catch((err) => {
      console.error(`FAIL - ${name}: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
      throw err;
    });
}

function fakeSession() {
  const calls = [];
  return {
    calls,
    lastProxy: null,
    setProxy(config) {
      calls.push(config);
      this.lastProxy = config;
      return Promise.resolve();
    },
  };
}

async function main() {
  // -- parse / build round-trip -------------------------------------------
  await ok('parse "ip:port" and build round-trip', () => {
    const p = parseProxyString('203.0.113.10:1080');
    assert.deepStrictEqual(p, { host: '203.0.113.10', port: 1080, username: '', password: '' });
    assert.strictEqual(buildProxyString(p), '203.0.113.10:1080');
  });

  await ok('parse "ip:port:user:pass" and build round-trip', () => {
    const p = parseProxyString('203.0.113.10:1080:proxyuser:placeholder-pass');
    assert.deepStrictEqual(p, { host: '203.0.113.10', port: 1080, username: 'proxyuser', password: 'placeholder-pass' });
    assert.strictEqual(buildProxyString(p), '203.0.113.10:1080:proxyuser:placeholder-pass');
  });

  await ok('parse "host:port:user:pass" with a hostname', () => {
    const p = parseProxyString('proxy.example.test:8080:user:pass');
    assert.strictEqual(p.host, 'proxy.example.test');
    assert.strictEqual(p.port, 8080);
    assert.strictEqual(buildProxyString(p), 'proxy.example.test:8080:user:pass');
  });

  await ok('parse strips an http:// scheme prefix', () => {
    const p = parseProxyString('http://203.0.113.10:1080:proxyuser:placeholder-pass');
    assert.strictEqual(p.host, '203.0.113.10');
    assert.strictEqual(p.port, 1080);
    assert.strictEqual(p.username, 'proxyuser');
  });

  await ok('parse rejects an empty string and a bad port', () => {
    assert.throws(() => parseProxyString(''), /non-empty/);
    assert.throws(() => parseProxyString('203.0.113.10:notaport'), /port/);
    assert.throws(() => parseProxyString('203.0.113.10:99999'), /port/);
  });

  // -- validate ------------------------------------------------------------
  await ok('validate accepts a good proxy and rejects a bad port', () => {
    assert.strictEqual(validateProxy({ host: '203.0.113.10', port: 1080 }), null);
    assert.strictEqual(validateProxy({ host: '203.0.113.10', port: 1080, protocol: 'SOCKS5' }), null);
    assert.match(validateProxy({ host: '203.0.113.10', port: 0 }), /port/);
    assert.match(validateProxy({ host: '203.0.113.10', port: 70000 }), /port/);
    assert.match(validateProxy({ host: '', port: 1080 }), /host/);
    assert.match(validateProxy(null), /missing/);
  });

  // -- proxy-check formatting ----------------------------------------------
  await ok('formatProxyCheckResult normalises a raw result', () => {
    const out = formatProxyCheckResult({ connected: true, ip: '203.0.113.10', country: 'United States', timezone: 'America/New_York', pingMs: 42, error: null });
    assert.deepStrictEqual(out, { connected: true, ip: '203.0.113.10', country: 'United States', timezone: 'America/New_York', pingMs: 42, error: null });
    const empty = formatProxyCheckResult({});
    assert.deepStrictEqual(empty, { connected: false, ip: null, country: null, timezone: null, pingMs: null, error: null });
  });

  // -- kill-switch on a fake session ---------------------------------------
  await ok('killswitch applyProxy records fixed_servers mode on a fake session', async () => {
    const session = fakeSession();
    await applyProxy(session, { host: '203.0.113.10', port: 1080, protocol: 'SOCKS5' });
    assert.strictEqual(session.calls.length, 1);
    assert.strictEqual(session.lastProxy.mode, 'fixed_servers');
    assert.strictEqual(session.lastProxy.proxyRules, 'socks5://203.0.113.10:1080');
    assert.strictEqual(session.lastProxy.proxyBypassRules, '<local>');
  });

  await ok('killswitch applyProxy uses http scheme for HTTP', async () => {
    const session = fakeSession();
    await applyProxy(session, { host: '203.0.113.10', port: 8080, protocol: 'HTTP' });
    assert.strictEqual(session.lastProxy.proxyRules, 'http://203.0.113.10:8080');
  });

  await ok('killswitch enforceFailClosed disconnect() points at the dead proxy', async () => {
    const session = fakeSession();
    const handle = enforceFailClosed(session, { host: '203.0.113.10', port: 1080, protocol: 'HTTP' });
    assert.strictEqual(session.lastProxy.mode, 'fixed_servers');
    assert.strictEqual(handle.isDisconnected(), false);
    await handle.disconnect();
    assert.strictEqual(handle.isDisconnected(), true);
    assert.strictEqual(session.lastProxy.proxyRules, 'http://127.0.0.1:9');
    assert.strictEqual(session.lastProxy.mode, 'fixed_servers');
  });

  await ok('killswitch clearProxy switches the fake session to direct', async () => {
    const session = fakeSession();
    await applyProxy(session, { host: '203.0.113.10', port: 1080, protocol: 'HTTP' });
    await clearProxy(session);
    assert.strictEqual(session.lastProxy.mode, 'direct');
  });

  // -- checkProxy against TEST-NET (must fail gracefully, never hang,
  //    never leak the real IP) ---------------------------------------------
  await ok('checkProxy with TEST-NET 203.0.113.10:1080 returns connected:false gracefully', async () => {
    const started = Date.now();
    const result = await checkProxy({ host: '203.0.113.10', port: 1080, protocol: 'HTTP' }, 3000);
    const elapsed = Date.now() - started;
    assert.strictEqual(result.connected, false, `expected connected:false, got ${JSON.stringify(result)}`);
    assert.strictEqual(result.ip, null, 'failed check must not report any IP (never the real IP)');
    assert.strictEqual(typeof result.error, 'string');
    assert.ok(result.error.length > 0, 'failed check must carry an error message');
    assert.ok(elapsed < 15000, `checkProxy took too long (${elapsed}ms) — must not hang`);
  });

  await ok('checkProxyForUI returns the UI shape for a dead TEST-NET proxy', async () => {
    const result = await checkProxyForUI({ host: '203.0.113.10', port: 1080, protocol: 'SOCKS5' }, 3000);
    assert.strictEqual(result.connected, false);
    assert.strictEqual(result.ip, null);
    assert.strictEqual(typeof result.error, 'string');
    assert.deepStrictEqual(Object.keys(result).sort(), ['connected', 'country', 'error', 'ip', 'pingMs', 'timezone']);
  });

  await ok('checkProxy with an invalid proxy returns connected:false (never throws)', async () => {
    const result = await checkProxy({ host: '', port: 99999 }, 1000);
    assert.strictEqual(result.connected, false);
    assert.strictEqual(result.ip, null);
    assert.ok(result.error);
  });

  console.log(`\n${passed} proxy test(s) passed.`);
}

main().catch(() => {
  // ok() already set exitCode=1 and printed the failure.
  console.error('proxy tests failed.');
  process.exit(1);
});
