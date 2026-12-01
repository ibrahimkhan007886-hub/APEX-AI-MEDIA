'use strict';
// Apex Browser V1 — integration tests (coordinator-added).
// Catches the cross-module contract bugs found at integration time:
//  - applyProxy lives in killswitch.js, NOT proxy.js (main.js must use it)
//  - main.js must wire the fingerprint preload into launched windows
//  - settings.js must re-export PLANS; profiles limit must be plan-aware
//  - settings save/load must persist via a store path
// Run with: node tests/integration.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let passed = 0;
const pending = [];
function check(name, fn) {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log(`PASS: ${name}`); }
    catch (e) { console.error(`FAIL: ${name}: ${e.message}`); process.exitCode = 1; }
  })());
}

const root = path.join(__dirname, '..');
const proxy = require('../src/proxy');
const killswitch = require('../src/killswitch');
const fingerprint = require('../src/fingerprint');
const inject = require('../src/fingerprint-inject');
const settings = require('../src/settings');
const plans = require('../src/plans');
const profiles = require('../src/profiles');

check('proxy.js exports checkProxy but NOT applyProxy (contract)', () => {
  assert.strictEqual(typeof proxy.checkProxy, 'function');
  assert.strictEqual(typeof proxy.parseProxyString, 'function');
  assert.strictEqual(proxy.applyProxy, undefined);
});

check('killswitch.js exports applyProxy + enforceFailClosed + monitorProxy', () => {
  assert.strictEqual(typeof killswitch.applyProxy, 'function');
  assert.strictEqual(typeof killswitch.enforceFailClosed, 'function');
  assert.strictEqual(typeof killswitch.monitorProxy, 'function');
  assert.strictEqual(typeof killswitch.clearProxy, 'function');
});

check('killswitch applyProxy uses fixed_servers (fail-closed) on a fake session', async () => {
  let got = null;
  const fake = { setProxy: async (cfg) => { got = cfg; }, webRequest: { onBeforeRequest: () => {} } };
  await killswitch.applyProxy(fake, { protocol: 'SOCKS5', host: '203.0.113.10', port: 1080 });
  assert.strictEqual(got.mode, 'fixed_servers');
  assert.ok(String(got.proxyRules).includes('203.0.113.10:1080'));
});

check('main.js wires killswitch + fingerprint preload (static)', () => {
  const src = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.ok(src.includes("'./src/killswitch'"), 'main.js must require killswitch');
  assert.ok(src.includes('enforceFailClosed'), 'main.js must call enforceFailClosed');
  assert.ok(src.includes('getPreloadSnippet'), 'main.js must write per-profile preload');
  assert.ok(src.includes("'./src/fingerprint-inject'"), 'main.js must require fingerprint-inject');
  assert.ok(!src.includes('proxyMod.applyProxy'), 'main.js must NOT call proxyMod.applyProxy');
});

check('settings.js re-exports PLANS + getPlanById', () => {
  assert.ok(Array.isArray(settings.PLANS));
  assert.strictEqual(settings.PLANS.length, 3);
  assert.strictEqual(settings.PLANS[1].price, 4.99);
  assert.strictEqual(typeof settings.getPlanById, 'function');
  assert.strictEqual(settings.getPlanById('pro').profiles, 30);
});

check('settings load/save round-trips via a store path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-settings-'));
  const p = path.join(dir, 'settings.json');
  const saved = settings.saveSettings(p, { edition: 'admin', plan: 'pro', account: { username: 'tester', email: 'user@example.com' } });
  assert.strictEqual(saved.edition, 'admin');
  const loaded = settings.loadSettings(p);
  assert.strictEqual(loaded.edition, 'admin');
  assert.strictEqual(loaded.account.email, 'user@example.com');
  assert.strictEqual(settings.getEffectiveProfileLimit(loaded), Infinity);
  assert.strictEqual(settings.getEffectiveProfileLimit({ edition: 'public', plan: 'free' }), 10);
  assert.strictEqual(settings.getEffectiveProfileLimit({ edition: 'public', plan: 'pro' }), 30);
  assert.strictEqual(settings.getEffectiveProfileLimit({ edition: 'public', plan: 'business' }), 100);
});

check('profiles limit is plan-aware (Admin env = Infinity, default Public = 10)', () => {
  delete process.env.APEX_EDITION;
  assert.strictEqual(profiles.getProfileLimit(), 10);
  process.env.APEX_EDITION = 'admin';
  assert.strictEqual(profiles.getProfileLimit(), Infinity);
  delete process.env.APEX_EDITION;
});

check('profiles CRUD respects the free limit (temp store)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-profiles-'));
  profiles.setProfilesPath(path.join(dir, 'profiles.json'));
  delete process.env.APEX_EDITION;
  const mk = (n) => profiles.createProfile({ name: n, proxy: { mode: 'none' } });
  for (let i = 1; i <= 10; i += 1) mk('P' + i);
  assert.throws(() => mk('P11'), /Maximum profiles used/i);
  assert.strictEqual(profiles.listProfiles().length, 10);
  profiles.deleteProfile(profiles.listProfiles()[0].id);
  mk('P11');
  assert.strictEqual(profiles.listProfiles().length, 10);
});

check('fingerprint is deterministic + unique + USA-first', () => {
  const a = fingerprint.generateFingerprint({ id: 'p1' });
  const b = fingerprint.generateFingerprint({ id: 'p1' });
  const c = fingerprint.generateFingerprint({ id: 'p2' });
  assert.deepStrictEqual(a, b);
  assert.notDeepStrictEqual(a.userAgent + a.canvasSeed, c.userAgent + c.canvasSeed);
  assert.strictEqual(a.languages[0], 'en-US');
  assert.ok(a.screen.width >= 1280 && a.screen.height >= 960);
  const script = inject.getInjectScript(a);
  assert.ok(script.includes('Canvas') && script.includes('WebGL'));
});

(async () => {
  await Promise.all(pending);
  console.log(`\nintegration: ${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
})();
