'use strict';

/**
 * Apex Browser V1 — Fingerprint Engine tests.
 * Node test, no framework. Run: node tests/fingerprint.test.js
 */

const assert = require('node:assert');
const {
  generateFingerprint,
  applyTimezoneFromProxy,
} = require('../src/fingerprint');
const {
  getInjectScript,
  getWebRTCPolicy,
  getPreloadSnippet,
} = require('../src/fingerprint-inject');

let passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  console.log('ok - ' + name);
}

// 1. Determinism: same id twice => identical fingerprint.
test('determinism: same profile id produces identical fingerprint', () => {
  const a = generateFingerprint({ id: 'profile-001' });
  const b = generateFingerprint({ id: 'profile-001' });
  assert.deepStrictEqual(a, b);
});

// Determinism with an explicit seed override.
test('determinism: same id + same seedOverride produces identical fingerprint', () => {
  const a = generateFingerprint({ id: 'profile-001' }, 'seed-42');
  const b = generateFingerprint({ id: 'profile-001' }, 'seed-42');
  assert.deepStrictEqual(a, b);
});

// 2. Uniqueness: 10 different ids => at least 9 distinct userAgent+canvasSeed combos.
test('uniqueness: 10 different ids give at least 9 distinct userAgent+canvasSeed combos', () => {
  const combos = new Set();
  for (let i = 0; i < 10; i++) {
    const fp = generateFingerprint({ id: 'profile-' + i });
    combos.add(fp.userAgent + '|' + fp.canvasSeed);
  }
  assert.ok(combos.size >= 9, 'expected >= 9 distinct combos, got ' + combos.size);
});

// 3. Screen within bounds: min 1280x960, max 5120x2880.
test('screen within bounds (1280x960 min, 5120x2880 max)', () => {
  for (let i = 0; i < 20; i++) {
    const fp = generateFingerprint({ id: 'screen-check-' + i });
    assert.ok(fp.screen.width >= 1280, 'width too small: ' + fp.screen.width);
    assert.ok(fp.screen.height >= 960, 'height too small: ' + fp.screen.height);
    assert.ok(fp.screen.width <= 5120, 'width too large: ' + fp.screen.width);
    assert.ok(fp.screen.height <= 2880, 'height too large: ' + fp.screen.height);
  }
});

// 4. Languages: en-US first for USA.
test('languages en-US first for USA proxy', () => {
  const fp = generateFingerprint({ id: 'usa-1', proxyCountry: 'US' });
  assert.deepStrictEqual(fp.languages.slice(0, 1), ['en-US']);
  assert.strictEqual(fp.languages[0], 'en-US');
  const fp2 = generateFingerprint({ id: 'usa-2', proxy: { country: 'USA' } });
  assert.strictEqual(fp2.languages[0], 'en-US');
});

// 5. Fingerprint shape: realistic, self-consistent Windows fields.
test('fingerprint has realistic Windows fields', () => {
  const fp = generateFingerprint({ id: 'shape-1' });
  assert.match(fp.userAgent, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\)/);
  assert.match(fp.userAgent, /Chrome\/(12[0-6])\.0\.0\.0 Safari\/537\.36$/);
  assert.strictEqual(fp.platform, 'Win32');
  assert.strictEqual(fp.timezone, 'America/New_York');
  assert.ok([4, 8, 12, 16].includes(fp.hardwareConcurrency));
  assert.ok([4, 8, 16].includes(fp.deviceMemory));
  assert.strictEqual(typeof fp.canvasSeed, 'number');
  assert.strictEqual(typeof fp.audioSeed, 'number');
  assert.ok(fp.webglVendor.startsWith('Google Inc.'));
  assert.ok(typeof fp.webglRenderer === 'string' && fp.webglRenderer.length > 0);
  assert.ok(Array.isArray(fp.fonts) && fp.fonts.length > 0);
  assert.ok(fp.fonts.includes('Arial'));
  assert.strictEqual(fp.webrtc, 'altered');
  assert.strictEqual(fp.geolocation, 'prompt');
});

// 6. Timezone from proxy.
test('timezone comes from proxy when given, and applyTimezoneFromProxy works', () => {
  const fp = generateFingerprint({ id: 'tz-1', proxyTimezone: 'Europe/London' });
  assert.strictEqual(fp.timezone, 'Europe/London');
  const fp2 = generateFingerprint({ id: 'tz-2' });
  const updated = applyTimezoneFromProxy(fp2, 'Asia/Tokyo');
  assert.strictEqual(updated.timezone, 'Asia/Tokyo');
  assert.strictEqual(fp2.timezone, 'America/New_York', 'input must not be mutated');
});

// 7. Inject script: non-empty string containing Canvas and WebGL overrides.
test('inject script is a non-empty string containing Canvas and WebGL overrides', () => {
  const fp = generateFingerprint({ id: 'inject-1' });
  const script = getInjectScript(fp);
  assert.strictEqual(typeof script, 'string');
  assert.ok(script.length > 0, 'inject script must not be empty');
  assert.ok(script.includes('Canvas'), 'inject script must mention Canvas');
  assert.ok(script.includes('WebGL'), 'inject script must mention WebGL');
  assert.ok(script.includes('userAgent'), 'inject script must override userAgent');
  assert.ok(script.includes('DateTimeFormat'), 'inject script must override timezone');
  assert.ok(script.includes(fp.webglRenderer), 'inject script must embed the renderer');
});

// 8. WebRTC policy.
test("getWebRTCPolicy('altered') returns 'altered'", () => {
  assert.strictEqual(getWebRTCPolicy('altered'), 'altered');
  const fp = generateFingerprint({ id: 'webrtc-1' });
  assert.strictEqual(getWebRTCPolicy(fp), 'altered');
  assert.strictEqual(getWebRTCPolicy('disabled'), 'disabled');
  assert.strictEqual(getWebRTCPolicy('only-proxy'), 'only-proxy');
  assert.strictEqual(getWebRTCPolicy({ webrtc: 'bogus' }), 'altered');
});

// 9. Preload snippet embeds the inject script.
test('getPreloadSnippet returns a non-empty string containing the inject script', () => {
  const fp = generateFingerprint({ id: 'preload-1' });
  const snippet = getPreloadSnippet(fp);
  assert.strictEqual(typeof snippet, 'string');
  assert.ok(snippet.length > 0);
  assert.ok(snippet.includes('Canvas'));
  assert.ok(snippet.includes('WebGL'));
});

console.log('\n' + passed + ' fingerprint tests passed.');
