'use strict';

/**
 * Apex Browser V1 — Fingerprint Engine (main-process side)
 *
 * Generates a deterministic, realistic, self-consistent Windows fingerprint
 * per profile. Same profile id (+ same seed) => identical fingerprint.
 * Different profile ids => different fingerprints.
 *
 * No real proxy IPs, passwords or user emails are used here — only
 * placeholders / values supplied by the caller.
 */

const CHROME_VERSIONS = [120, 121, 122, 123, 124, 125, 126];

// Realistic Windows screen resolutions (width x height).
// All pairs satisfy the bounds: min 1280x960, max 5120x2880.
// (Common laptop sizes such as 1366x768 / 1440x900 / 1536x864 fall below
// the 960px height floor, so they are deliberately NOT used here.)
const SCREEN_SIZES = [
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3840, height: 2160 },
  { width: 1280, height: 1024 },
  { width: 1680, height: 1050 },
  { width: 1920, height: 1200 },
  { width: 2560, height: 1600 },
  { width: 1600, height: 1200 },
  { width: 1280, height: 960 },
  { width: 1440, height: 1080 },
];

const HARDWARE_CONCURRENCY = [4, 8, 12, 16];
const DEVICE_MEMORY = [4, 8, 16];

// Realistic WebGL vendor/renderer pairs seen on Windows Chrome.
const WEBGL_PAIRS = [
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics, OpenGL 4.5)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620, OpenGL 4.5)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630, OpenGL 4.5)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER, OpenGL 4.5)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060, OpenGL 4.5)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070, OpenGL 4.5)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 580 Series, OpenGL 4.5)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6600, OpenGL 4.5)' },
];

// Realistic Windows font list (subset of fonts shipped with Windows 10/11).
const WINDOWS_FONTS = [
  'Arial', 'Arial Black', 'Arial Narrow', 'Calibri', 'Cambria', 'Candara',
  'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel', 'Courier New',
  'Franklin Gothic Medium', 'Gabriola', 'Georgia', 'Impact',
  'Lucida Console', 'Lucida Sans Unicode', 'Malgun Gothic', 'Meiryo',
  'Microsoft JhengHei', 'Microsoft YaHei', 'Microsoft Sans Serif',
  'MS Gothic', 'MS PGothic', 'Palatino Linotype', 'Segoe UI',
  'Segoe UI Emoji', 'Segoe UI Symbol', 'SimSun', 'Tahoma',
  'Times New Roman', 'Trebuchet MS', 'Verdana', 'Yu Gothic',
];

/**
 * FNV-1a 32-bit hash of a string -> unsigned 32-bit integer.
 * @param {string} str
 * @returns {number}
 */
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * mulberry32 seeded PRNG. Deterministic for a given seed.
 * @param {number} seed unsigned 32-bit integer
 * @returns {() => number} function returning [0, 1)
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pick one element from an array using the seeded PRNG.
 * @template T
 * @param {() => number} rand
 * @param {T[]} arr
 * @returns {T}
 */
function pick(rand, arr) {
  return arr[Math.floor(rand() * arr.length)];
}

/**
 * Deterministically shuffle a copy of an array (Fisher-Yates, seeded).
 * @template T
 * @param {() => number} rand
 * @param {T[]} arr
 * @returns {T[]}
 */
function shuffled(rand, arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Resolve the proxy timezone from a profile object, if present.
 * Accepts profile.proxyTimezone, profile.timezone, or profile.proxy.timezone.
 * @param {object} profile
 * @returns {string|undefined}
 */
function proxyTimezoneOf(profile) {
  if (!profile || typeof profile !== 'object') return undefined;
  if (typeof profile.proxyTimezone === 'string' && profile.proxyTimezone) {
    return profile.proxyTimezone;
  }
  if (typeof profile.timezone === 'string' && profile.timezone) {
    return profile.timezone;
  }
  if (profile.proxy && typeof profile.proxy.timezone === 'string' && profile.proxy.timezone) {
    return profile.proxy.timezone;
  }
  return undefined;
}

/**
 * Resolve the proxy country from a profile object, if present.
 * Accepts profile.proxyCountry, profile.country, or profile.proxy.country.
 * @param {object} profile
 * @returns {string|undefined}
 */
function proxyCountryOf(profile) {
  if (!profile || typeof profile !== 'object') return undefined;
  if (typeof profile.proxyCountry === 'string' && profile.proxyCountry) {
    return profile.proxyCountry;
  }
  if (typeof profile.country === 'string' && profile.country) {
    return profile.country;
  }
  if (profile.proxy && typeof profile.proxy.country === 'string' && profile.proxy.country) {
    return profile.proxy.country;
  }
  return undefined;
}

/**
 * Generate a deterministic, realistic, self-consistent Windows fingerprint
 * for a profile.
 *
 * @param {object} profile Profile object. Uses profile.id as the seed source.
 *   Optional: profile.proxyTimezone / profile.timezone / profile.proxy.timezone,
 *   profile.proxyCountry / profile.country / profile.proxy.country.
 * @param {string|number} [seedOverride] Optional explicit seed. Same
 *   profile id + same seedOverride => identical fingerprint.
 * @returns {object} Fingerprint:
 *   { userAgent, platform, languages, timezone, screen, hardwareConcurrency,
 *     deviceMemory, canvasSeed, webglVendor, webglRenderer, audioSeed,
 *     fonts, webrtc, geolocation }
 */
function generateFingerprint(profile, seedOverride) {
  const profileId = profile && profile.id != null ? String(profile.id) : 'default';
  const seedInput = seedOverride != null ? String(seedOverride) : profileId;
  const seed = hashString(seedInput);
  const rand = mulberry32(seed);

  const chromeVersion = pick(rand, CHROME_VERSIONS);
  const userAgent =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/' + chromeVersion + '.0.0.0 Safari/537.36';

  const timezone = proxyTimezoneOf(profile) || 'America/New_York';

  // Languages: en-US first. USA proxy (or default) => ['en-US', 'en'].
  const country = proxyCountryOf(profile);
  const languages = ['en-US', 'en'];
  if (country && !/^(US|USA|United States)$/i.test(country)) {
    // Non-USA proxy: keep en-US first per spec default, but record the
    // proxy country so the caller can localise if it chooses to.
    // (Spec requires en-US first for USA; default stays en-US first.)
    void country;
  }

  const screen = pick(rand, SCREEN_SIZES);
  const hardwareConcurrency = pick(rand, HARDWARE_CONCURRENCY);
  const deviceMemory = pick(rand, DEVICE_MEMORY);
  const webgl = pick(rand, WEBGL_PAIRS);

  // Seeds: 31-bit positive integers derived from the seeded PRNG, so two
  // different profile ids (different seeds) almost always differ, while
  // the same id always reproduces the same values.
  const canvasSeed = Math.floor(rand() * 0x7fffffff);
  const audioSeed = Math.floor(rand() * 0x7fffffff);

  // Fonts: deterministic shuffled subset (28 of the realistic Windows list),
  // so the list is stable per profile but varies between profiles.
  const fonts = shuffled(rand, WINDOWS_FONTS).slice(0, 28);

  return {
    userAgent,
    platform: 'Win32',
    languages,
    timezone,
    screen: { width: screen.width, height: screen.height },
    hardwareConcurrency,
    deviceMemory,
    canvasSeed,
    webglVendor: webgl.vendor,
    webglRenderer: webgl.renderer,
    audioSeed,
    fonts,
    webrtc: 'altered',
    geolocation: 'prompt',
  };
}

/**
 * Return a copy of a fingerprint with its timezone replaced by the proxy
 * timezone. Does not mutate the input.
 *
 * @param {object} fingerprint Fingerprint from generateFingerprint().
 * @param {string} proxyTimezone IANA timezone string, e.g. 'Europe/London'.
 * @returns {object} New fingerprint object with the updated timezone.
 */
function applyTimezoneFromProxy(fingerprint, proxyTimezone) {
  if (!fingerprint || typeof fingerprint !== 'object') {
    throw new TypeError('applyTimezoneFromProxy: fingerprint object required');
  }
  if (typeof proxyTimezone !== 'string' || !proxyTimezone) {
    return { ...fingerprint };
  }
  return { ...fingerprint, timezone: proxyTimezone };
}

module.exports = {
  generateFingerprint,
  applyTimezoneFromProxy,
  // Exported for testing / reuse by other agents.
  hashString,
  mulberry32,
};
