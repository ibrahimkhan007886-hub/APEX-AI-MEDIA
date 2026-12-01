'use strict';
// Apex Browser V1.2 — check-before-launch + IP-check tab + persistent login.
// Rules under test:
//  1. Start / Launch par pehle Check Proxy chalega; proxy fail / dead /
//     timeout ho to launch BLOCK hoga ("Proxy kaam nahi kar rahi — check
//     karo, browser open nahi hoga") aur browser direct internet par
//     kabhi open nahi hoga. Pass hone par launch allowed hai.
//  2. Launched browser ki pehli tab hamesha EXACTLY
//     https://whatismyipaddress.com kholegi (default ON), taaki IP /
//     country turant dikhe. Toggle OFF ho to fallback URL khulta hai.
//  3. Gmail login persistent hai (Chrome jaisa): keepLoggedIn /
//     restoreSessions / savePasswords / saveHistory default ON hain,
//     aur storage kabhi clear nahi hota (clearOnClose /
//     clearStorageOnClose hamesha false). Gmail passwords kahin store
//     nahi hote — ye file koi password input hi nahi leti.
// Run with: node tests/launch.test.js
// Placeholders only — never put real proxy IPs, Gmail addresses or
// passwords here (example proxy 203.0.113.10 is TEST-NET, RFC 5737).
const assert = require('node:assert');

const launch = require('../src/launch');
const settingsMod = require('../src/settings');
const profiles = require('../src/profiles');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (e) {
    console.error(`FAIL: ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

const goodCheck = {
  connected: true, ip: '203.0.113.10', country: 'United States',
  timezone: 'America/New_York', pingMs: 123, error: null,
};
const deadCheck = {
  connected: false, ip: null, country: null, timezone: null,
  pingMs: null, error: 'TCP connect failed: ECONNREFUSED',
};
const timeoutCheck = {
  connected: false, ip: null, country: null, timezone: null,
  pingMs: null, error: 'Connection timed out after 8000ms.',
};

check('IP-check URL is exactly https://whatismyipaddress.com (no other first page)', () => {
  assert.strictEqual(launch.IP_CHECK_URL, 'https://whatismyipaddress.com');
  assert.ok(!launch.IP_CHECK_URL.endsWith('/'), 'no trailing slash — exact URL');
  assert.strictEqual(launch.FALLBACK_START_URL, 'https://example.com/');
});

check('launch defaults are all ON: check-before-launch, IP-check tab, keep-logged-in', () => {
  const d = launch.defaultLaunchSettings();
  assert.strictEqual(d.checkProxyBeforeLaunch, true);
  assert.strictEqual(d.openIpCheckOnLaunch, true);
  assert.strictEqual(d.keepLoggedIn, true);
});

check('global settings defaults (src/settings.js) carry the V1.2 launch block, all ON', () => {
  const s = settingsMod.defaultSettings();
  assert.deepStrictEqual(s.launch, {
    checkProxyBeforeLaunch: true,
    openIpCheckOnLaunch: true,
    keepLoggedIn: true,
  });
  // Browser persistence flags are ON by default too.
  assert.strictEqual(s.browser.restoreSessions, true);
  assert.strictEqual(s.browser.savePasswords, true);
  assert.strictEqual(s.browser.saveHistory, true);
});

check('stored V1/V1.1 settings without a launch block merge to ON defaults', () => {
  const merged = settingsMod.mergeWithDefaults({ plan: 'free', edition: 'public' });
  assert.strictEqual(merged.launch.checkProxyBeforeLaunch, true);
  assert.strictEqual(merged.launch.openIpCheckOnLaunch, true);
  assert.strictEqual(merged.launch.keepLoggedIn, true);
  // An explicit OFF survives the merge (user can turn a toggle off).
  const off = settingsMod.mergeWithDefaults({ launch: { openIpCheckOnLaunch: false } });
  assert.strictEqual(off.launch.openIpCheckOnLaunch, false);
  assert.strictEqual(off.launch.keepLoggedIn, true);
});

check('gateLaunchOnProxyCheck: dead proxy blocks launch with the exact user message', () => {
  const g = launch.gateLaunchOnProxyCheck(deadCheck);
  assert.strictEqual(g.allowed, false);
  assert.match(g.error, /Proxy kaam nahi kar rahi — check karo, browser open nahi hoga/);
  assert.match(g.error, /ECONNREFUSED/);
});

check('gateLaunchOnProxyCheck: timed-out proxy blocks launch', () => {
  const g = launch.gateLaunchOnProxyCheck(timeoutCheck);
  assert.strictEqual(g.allowed, false);
  assert.match(g.error, /Proxy kaam nahi kar rahi — check karo, browser open nahi hoga/);
});

check('gateLaunchOnProxyCheck: null / empty / malformed result blocks launch (never launches blind)', () => {
  for (const bad of [null, undefined, {}, { connected: false }, { connected: 'yes' }]) {
    const g = launch.gateLaunchOnProxyCheck(bad);
    assert.strictEqual(g.allowed, false, `expected block for ${JSON.stringify(bad)}`);
    assert.match(g.error, /Proxy kaam nahi kar rahi/);
  }
});

check('gateLaunchOnProxyCheck: passing proxy allows launch and returns the check result', () => {
  const g = launch.gateLaunchOnProxyCheck(goodCheck);
  assert.strictEqual(g.allowed, true);
  assert.strictEqual(g.error, null);
  assert.strictEqual(g.proxyCheck.ip, '203.0.113.10');
  assert.strictEqual(g.proxyCheck.country, 'United States');
});

check('getLaunchConfig: proxied profile defaults to check-before-launch + IP-check first tab', () => {
  const profile = profiles.defaultProfile({
    name: 'USA 1',
    proxy: { mode: 'custom', protocol: 'SOCKS5', host: '203.0.113.10', port: 1080 },
  });
  const cfg = launch.getLaunchConfig(profile, settingsMod.defaultSettings());
  assert.strictEqual(cfg.checkBeforeLaunch, true);
  assert.strictEqual(cfg.openIpCheckOnLaunch, true);
  assert.strictEqual(cfg.startUrl, 'https://whatismyipaddress.com');
  assert.strictEqual(cfg.ipCheckUrl, 'https://whatismyipaddress.com');
});

check('getLaunchConfig: direct (no-proxy) profile skips the proxy check but still opens the IP-check tab', () => {
  const profile = profiles.defaultProfile({ name: 'Direct', proxy: { mode: 'none' } });
  const cfg = launch.getLaunchConfig(profile, settingsMod.defaultSettings());
  assert.strictEqual(cfg.checkBeforeLaunch, false);
  assert.strictEqual(cfg.startUrl, 'https://whatismyipaddress.com');
});

check('per-profile toggle OFF wins over the global ON: IP-check tab falls back, check still gated by its own toggle', () => {
  const profile = profiles.defaultProfile({
    name: 'No IP tab',
    proxy: { mode: 'custom', protocol: 'SOCKS5', host: '203.0.113.10', port: 1080 },
    settings: { openIpCheckOnLaunch: false, keepLoggedIn: true },
  });
  const cfg = launch.getLaunchConfig(profile, settingsMod.defaultSettings());
  assert.strictEqual(cfg.openIpCheckOnLaunch, false);
  assert.strictEqual(cfg.startUrl, 'https://example.com/');
  assert.strictEqual(cfg.checkBeforeLaunch, true);
});

check('global toggle OFF disables the IP-check tab for profiles without an override', () => {
  const profile = profiles.defaultProfile({
    name: 'Global OFF',
    proxy: { mode: 'custom', protocol: 'SOCKS5', host: '203.0.113.10', port: 1080 },
  });
  const globalOff = settingsMod.defaultSettings();
  globalOff.launch.openIpCheckOnLaunch = false;
  assert.strictEqual(launch.getLaunchConfig(profile, globalOff).startUrl, 'https://example.com/');
  const globalOn = settingsMod.defaultSettings();
  assert.strictEqual(launch.getLaunchConfig(profile, globalOn).startUrl, 'https://whatismyipaddress.com');
});

check('session persistence: keepLoggedIn / restoreSessions / savePasswords / saveHistory are ON by default', () => {
  const profile = profiles.defaultProfile({ name: 'Persist' });
  const p = launch.getSessionPersistence(profile, settingsMod.defaultSettings());
  assert.strictEqual(p.keepLoggedIn, true);
  assert.strictEqual(p.restoreSessions, true);
  assert.strictEqual(p.savePasswords, true);
  assert.strictEqual(p.saveHistory, true);
});

check('session persistence: storage is NEVER cleared on close (clearOnClose always false)', () => {
  const profile = profiles.defaultProfile({ name: 'Never Clear' });
  const p = launch.getSessionPersistence(profile, settingsMod.defaultSettings());
  assert.strictEqual(p.clearOnClose, false);
  assert.strictEqual(p.clearStorageOnClose, false);
  // Even a profile whose own settings try to say otherwise cannot turn
  // clearing on — there is no setting that enables it.
  const sneaky = profiles.defaultProfile({
    name: 'Sneaky', settings: { clearOnClose: true, clearStorageOnClose: true },
  });
  const p2 = launch.getSessionPersistence(sneaky, settingsMod.defaultSettings());
  assert.strictEqual(p2.clearOnClose, false);
  assert.strictEqual(p2.clearStorageOnClose, false);
});

check('per-profile launch overrides are absent by default (global Settings governs), effective config is ON', () => {
  const p = profiles.defaultProfile({ name: 'Defaults' });
  // No explicit per-profile override: the global launch toggles decide.
  assert.strictEqual(p.settings.openIpCheckOnLaunch, undefined);
  assert.strictEqual(p.settings.keepLoggedIn, undefined);
  const cfg = launch.getLaunchConfig(p, settingsMod.defaultSettings());
  assert.strictEqual(cfg.openIpCheckOnLaunch, true);
  assert.strictEqual(cfg.startUrl, 'https://whatismyipaddress.com');
  assert.strictEqual(cfg.persistence.keepLoggedIn, true);
  assert.strictEqual(p.settings.restoreSessions, true);
});

check('main.js wires the V1.2 flow: check-before-launch gate + IP-check URL + no storage clearing', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  // Strip line comments so a comment mentioning a call cannot false-positive.
  const code = src.replace(/\/\/.*$/gm, '');
  assert.ok(code.includes('checkProxyForUI') || code.includes('gateLaunchOnProxyCheck'),
    'main.js must run the proxy check before launch');
  assert.ok(code.includes('launchConfig.startUrl') || code.includes('IP_CHECK_URL'),
    'main.js must load the launch start URL (IP-check tab), not a hardcoded example.com');
  assert.ok(!/clearStorageData/.test(code), 'main.js must never clear session storage on close');
  assert.ok(!/clearCache\(\)/.test(code), 'main.js must never clear the cache on close');
  assert.ok(code.includes('proxyCheckResult') || code.includes('proxyCheck'),
    'main.js must return the proxy check result so the UI can show Connected');
});

check('renderer wires the V1.2 flow: start shows proxy-check status, toggles exist in dialog + settings', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const settingsHtml = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.html'), 'utf8');
  assert.ok(appJs.includes('Proxy check kar rahe hain'), 'Start must tell the user a proxy check is running');
  assert.ok(appJs.includes('startProfile'), 'Start must go through the check-before-launch flow');
  assert.ok(appJs.includes('whatismyipaddress.com'), 'Start success message must name the IP-check first tab');
  assert.ok(indexHtml.includes('settings.openIpCheckOnLaunch'), 'profile dialog must have the IP-check toggle');
  assert.ok(indexHtml.includes('settings.keepLoggedIn'), 'profile dialog must have the keep-logged-in toggle');
  assert.ok(settingsHtml.includes('open-ip-check-on-launch'), 'Settings page must have the IP-check toggle');
  assert.ok(settingsHtml.includes('keep-logged-in'), 'Settings page must have the keep-logged-in toggle');
  assert.ok(settingsHtml.includes('check-proxy-before-launch'), 'Settings page must have the check-before-launch toggle');
});

console.log(`\nlaunch: ${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
