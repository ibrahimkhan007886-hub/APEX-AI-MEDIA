'use strict';

const fs = require('fs');
const path = require('path');
const { PLANS, getPlanById } = require('./plans');

// Default settings for Apex Browser V1.
// edition: 'public' | 'admin' — Admin is unlimited, Public is plan-limited.
function defaultSettings() {
  return {
    account: {
      username: '',
      email: '',
    },
    cloudSaving: false,
    serverLocation: 'United States',
    autoProxyChecker: true,
    confirmBeforeClosing: true,
    twoFactor: false,
    plan: 'free',
    edition: 'public',
    fingerprint: {
      minResolution: '1280x960',
      maxResolution: '5120x2880',
      useLatestUserAgent: true,
      enableWebcamByDefault: false,
    },
    browser: {
      savePasswords: true,
      saveHistory: true,
      restoreSessions: true,
      colorBadges: true,
      useGoogleSTUN: true,
      blockTURN: false,
      windowName: 'profile',
      runWithoutSandbox: false,
      hideLogo: false,
    },
    // V1.2 — launch behaviour (all ON by default):
    // checkProxyBeforeLaunch: Start par pehle proxy check, fail par launch block.
    // openIpCheckOnLaunch: pehli tab https://whatismyipaddress.com kholegi.
    // keepLoggedIn: Gmail session browser band karke dobara kholne par bhi rahegi.
    launch: {
      checkProxyBeforeLaunch: true,
      openIpCheckOnLaunch: true,
      keepLoggedIn: true,
    },
  };
}

function mergeWithDefaults(stored) {
  const defaults = defaultSettings();
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return defaults;
  }
  return {
    ...defaults,
    ...stored,
    account: { ...defaults.account, ...(stored.account || {}) },
    fingerprint: { ...defaults.fingerprint, ...(stored.fingerprint || {}) },
    browser: { ...defaults.browser, ...(stored.browser || {}) },
    // V1.2 — merge the launch block; stored V1/V1.1 settings have no
    // `launch` field, so missing keys fall back to ON (see defaults).
    launch: {
      checkProxyBeforeLaunch: stored.launch && typeof stored.launch.checkProxyBeforeLaunch === 'boolean'
        ? stored.launch.checkProxyBeforeLaunch : defaults.launch.checkProxyBeforeLaunch,
      openIpCheckOnLaunch: stored.launch && typeof stored.launch.openIpCheckOnLaunch === 'boolean'
        ? stored.launch.openIpCheckOnLaunch : defaults.launch.openIpCheckOnLaunch,
      keepLoggedIn: stored.launch && typeof stored.launch.keepLoggedIn === 'boolean'
        ? stored.launch.keepLoggedIn : defaults.launch.keepLoggedIn,
    },
  };
}

// Load settings from a JSON file. Missing or unreadable/corrupt files
// return defaults instead of throwing, so first launch always works.
function loadSettings(storePath) {
  if (!storePath) return defaultSettings();
  try {
    if (!fs.existsSync(storePath)) return defaultSettings();
    const raw = fs.readFileSync(storePath, 'utf8');
    if (!raw.trim()) return defaultSettings();
    return mergeWithDefaults(JSON.parse(raw));
  } catch (_err) {
    return defaultSettings();
  }
}

// Save settings to a JSON file. Creates the parent directory if needed.
function saveSettings(storePath, settings) {
  if (!storePath) throw new Error('saveSettings requires a storePath');
  const merged = mergeWithDefaults(settings);
  const dir = path.dirname(storePath);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

// Effective profile limit:
// - Admin edition: unlimited (Infinity), regardless of plan.
// - Public edition: the current plan's profile count
//   (free 10, pro 30, business 100; unknown plan falls back to Free).
function getEffectiveProfileLimit(settings) {
  const merged = mergeWithDefaults(settings || {});
  if (merged.edition === 'admin') return Infinity;
  const plan = getPlanById(merged.plan);
  return typeof plan.profiles === 'number' ? plan.profiles : PLANS[0].profiles;
}

module.exports = {
  defaultSettings,
  mergeWithDefaults,
  loadSettings,
  saveSettings,
  getEffectiveProfileLimit,
  // Re-exported so main.js / profiles.js can read plans without a second require.
  PLANS,
  getPlanById,
};
