'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadJson, saveJson, ensureDir } = require('./storage');

// ---------------------------------------------------------------------------
// Edition / limits
// ---------------------------------------------------------------------------
// Public edition: max 10 profiles (user update 2026-11-30, was 3). Admin edition: unlimited.
// Edition comes from APEX_EDITION env, or from src/settings.js (PLANS /
// loadSettings) when that module exists. Missing settings module = Public.
const FREE_PROFILE_LIMIT = 10;

// ---------------------------------------------------------------------------
// Gmail accounts per profile (V1.1 — user request 2026-11-30)
// ---------------------------------------------------------------------------
// V1 was 1 profile = 1 Gmail (safest). V1.1: 1 profile can store and switch
// between up to 3 Gmail accounts (minimum 3 allowed, maximum 3 per profile).
// Only the Gmail address label + login state are stored. NEVER store a
// password here — login happens in the launched browser, and any input
// containing a password field is rejected outright.
const MAX_GMAIL_PER_PROFILE = 3;
const GMAIL_LINK_WARNING = 'Google can link multiple Gmails in the same profile — 1 Gmail per profile is safest for YouTube multi-channel, 3 is allowed as you requested.';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function _gmailLimitError() {
  const err = new Error(
    `Maximum ${MAX_GMAIL_PER_PROFILE} Gmail accounts per profile — remove one before adding another. ${GMAIL_LINK_WARNING}`
  );
  err.code = 'GMAIL_LIMIT_REACHED';
  err.limit = MAX_GMAIL_PER_PROFILE;
  return err;
}

function _newGmailId() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

// Strict validation for user-supplied Gmail input. Throws on any problem.
function normalizeGmailAccount(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Gmail account must be an object with an email address.');
  if ('password' in raw || 'pass' in raw) {
    throw new Error('Gmail passwords are never stored in Apex Browser — sign in inside the launched browser instead.');
  }
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  if (!email || !EMAIL_RE.test(email)) throw new Error(`Invalid Gmail address: ${String(raw.email || '')}`);
  const label = typeof raw.label === 'string' && raw.label.trim()
    ? raw.label.trim().slice(0, 80)
    : email.split('@')[0];
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : _newGmailId(),
    label,
    email,
    active: raw.active === true,
    addedAt: typeof raw.addedAt === 'string' && raw.addedAt ? raw.addedAt : new Date().toISOString(),
  };
}

// Strict normalisation for a whole list (create / update / add paths).
function normalizeGmailAccounts(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Error('gmailAccounts must be an array.');
  if (list.length > MAX_GMAIL_PER_PROFILE) throw _gmailLimitError();
  const seen = new Set();
  const out = list.map((raw) => {
    const a = normalizeGmailAccount(raw);
    if (seen.has(a.email)) throw new Error(`Duplicate Gmail address in this profile: ${a.email}`);
    seen.add(a.email);
    return a;
  });
  // At most one active account; if none is marked active, the first is.
  const actives = out.filter((a) => a.active);
  if (actives.length > 1) out.forEach((a, i) => { a.active = i === out.findIndex((x) => x.active); });
  else if (out.length && !actives.length) out[0].active = true;
  return out;
}

// Lenient sanitiser for data loaded from disk (legacy V1 profiles have no
// gmailAccounts at all; corrupt entries are dropped, never crash loading).
function sanitizeGmailAccounts(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, MAX_GMAIL_PER_PROFILE)) {
    try {
      const a = normalizeGmailAccount(raw);
      if (seen.has(a.email)) continue;
      seen.add(a.email);
      out.push(a);
    } catch (_) { /* drop the bad entry */ }
  }
  const actives = out.filter((a) => a.active);
  if (actives.length > 1) out.forEach((a, i) => { a.active = i === out.findIndex((x) => x.active); });
  else if (out.length && !actives.length) out[0].active = true;
  return out;
}

function _findGmail(profile, accountIdOrEmail) {
  const key = String(accountIdOrEmail || '').trim().toLowerCase();
  if (!key) return null;
  return (profile.gmailAccounts || []).find((a) => a.id === accountIdOrEmail || a.email === key) || null;
}

function getEdition() {
  if (process.env.APEX_EDITION) {
    const e = String(process.env.APEX_EDITION).toLowerCase();
    if (e === 'admin' || e === 'public') return e;
  }
  try {
    const settings = require('./settings');
    if (settings && typeof settings.loadSettings === 'function') {
      // Prefer the persisted settings file (same folder as profiles.json).
      let s = null;
      try { s = settings.loadSettings(path.join(getDataDir(), 'settings.json')); } catch (_) { s = null; }
      if (!s) s = settings.loadSettings();
      if (s && s.edition) return String(s.edition).toLowerCase() === 'admin' ? 'admin' : 'public';
    }
    if (settings && settings.PLANS && settings.PLANS.edition) {
      return String(settings.PLANS.edition).toLowerCase() === 'admin' ? 'admin' : 'public';
    }
  } catch (err) {
    // settings.js not present yet — safe default, do not crash.
    if (err.code !== 'MODULE_NOT_FOUND') console.warn('[profiles] settings lookup failed:', err.message);
  }
  return 'public';
}

function getProfileLimit() {
  // Env var wins (Admin builds set APEX_EDITION=admin).
  if (process.env.APEX_EDITION && String(process.env.APEX_EDITION).toLowerCase() === 'admin') return Infinity;
  // Prefer the plan-aware limit from settings.js when available
  // (Free 10 / Pro 30 / Business 100 in Public; Infinity in Admin).
  try {
    const settings = require('./settings');
    if (settings && typeof settings.getEffectiveProfileLimit === 'function') {
      let stored = null;
      try { stored = settings.loadSettings(path.join(getDataDir(), 'settings.json')); } catch (_) { stored = null; }
      if (stored) return settings.getEffectiveProfileLimit(stored);
      return settings.getEffectiveProfileLimit();
    }
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') console.warn('[profiles] limit lookup failed:', err.message);
  }
  return getEdition() === 'admin' ? Infinity : FREE_PROFILE_LIMIT;
}

// ---------------------------------------------------------------------------
// Persistence location
// ---------------------------------------------------------------------------
function getDataDir() {
  try {
    // Inside Electron, use the real app userData path.
    const electron = require('electron');
    if (electron && electron.app && typeof electron.app.getPath === 'function') {
      return electron.app.getPath('userData');
    }
  } catch (_) { /* not running under Electron */ }
  // Node / test fallback: ~/.apex-browser (Windows: %APPDATA% via os.homedir
  // is handled by Electron in production; this path is only for tests/CLI).
  return path.join(os.homedir(), '.apex-browser');
}

function getProfilesPath() {
  return path.join(getDataDir(), 'profiles.json');
}

// Allow tests / main.js to point at a different file.
let overridePath = null;
function setProfilesPath(p) { overridePath = p; }
function profilesPath() { return overridePath || getProfilesPath(); }

// ---------------------------------------------------------------------------
// Profile shape / defaults
// ---------------------------------------------------------------------------
function defaultProfile(overrides) {
  const now = new Date().toISOString();
  const base = {
    id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'),
    name: 'Untitled Profile',
    group: 'Default',
    tags: [],
    pinned: false,
    disabled: false,
    os: 'Windows',
    browser: 'Apex Engine',
    browserVersion: '1.0',
    storage: 'local',
    proxy: {
      mode: 'none', // 'custom' | 'library' | 'free' | 'none'
      protocol: 'SOCKS5', // 'SOCKS5' | 'HTTP' | 'HTTPS'
      host: '',
      port: 0,
      username: '',
      password: '',
      rotating: false,
      provider: 'Main provider',
    },
    fingerprint: {
      webrtc: 'altered',
      fillWebRTC: true,
      geolocation: 'prompt',
      fillLocation: true,
      customDNS: false,
    },
    settings: {
      savePasswords: true,
      saveHistory: true,
      restoreSessions: true,
      colorBadges: true,
      useGoogleSTUN: true,
      blockTURN: false,
      windowName: 'profile',
      // V1.2 — per-profile launch overrides are OPTIONAL and NOT set
      // here on purpose: an absent value means "follow the global
      // Settings > launch toggle" (default ON). The profile dialog
      // writes an explicit true/false when the user saves the profile.
      //   settings.openIpCheckOnLaunch — first tab opens
      //     https://whatismyipaddress.com (absent = global).
      //   settings.keepLoggedIn — Gmail stays logged in across
      //     restarts (absent = global).
    },
    // V1.1: Gmail accounts for this profile (label + login state only, no
    // passwords). Max 3 — see MAX_GMAIL_PER_PROFILE above.
    gmailAccounts: [],
    status: 'Ready', // 'Ready' | 'Launched'
    createdAt: now,
    lastEdit: now,
  };
  if (!overrides) return base;
  // Deep-merge the nested objects so partial overrides keep defaults.
  const merged = { ...base, ...overrides };
  if (overrides.proxy) merged.proxy = { ...base.proxy, ...overrides.proxy };
  if (overrides.fingerprint) merged.fingerprint = { ...base.fingerprint, ...overrides.fingerprint };
  if (overrides.settings) merged.settings = { ...base.settings, ...overrides.settings };
  if (Array.isArray(overrides.tags)) merged.tags = [...overrides.tags];
  if (overrides.gmailAccounts !== undefined) merged.gmailAccounts = normalizeGmailAccounts(overrides.gmailAccounts);
  return merged;
}

function validateProfileInput(input) {
  if (!input || typeof input !== 'object') throw new Error('Profile data must be an object.');
  if (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim())) {
    throw new Error('Profile name must be a non-empty string.');
  }
  if (input.proxy && input.proxy.mode && !['custom', 'library', 'free', 'none'].includes(input.proxy.mode)) {
    throw new Error("proxy.mode must be 'custom', 'library', 'free' or 'none'.");
  }
  if (input.proxy && input.proxy.protocol && !['SOCKS5', 'HTTP', 'HTTPS'].includes(input.proxy.protocol)) {
    throw new Error("proxy.protocol must be 'SOCKS5', 'HTTP' or 'HTTPS'.");
  }
  if (input.proxy && input.proxy.port !== undefined && input.proxy.port !== '' && input.proxy.port !== 0) {
    const p = Number(input.proxy.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('proxy.port must be 1-65535.');
  }
  if (input.gmailAccounts !== undefined) {
    // Strict: re-use the normaliser so a bad list fails loudly here.
    normalizeGmailAccounts(input.gmailAccounts);
  }
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------
function listProfiles() {
  const data = loadJson(profilesPath(), []);
  if (!Array.isArray(data)) return [];
  // Normalise gmailAccounts on load: legacy V1 profiles have none (-> []),
  // corrupt entries are dropped, passwords (if any) are stripped.
  const normalised = data.map((p) => ({ ...p, gmailAccounts: sanitizeGmailAccounts(p.gmailAccounts) }));
  // Pinned first, then most recently edited.
  return normalised.sort((a, b) => {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
    return String(b.lastEdit || '').localeCompare(String(a.lastEdit || ''));
  });
}

function getProfile(id) {
  if (!id) return null;
  return listProfiles().find((p) => p.id === id) || null;
}

function _saveAll(profiles) {
  ensureDir(path.dirname(profilesPath()));
  saveJson(profilesPath(), profiles);
}

function createProfile(input) {
  validateProfileInput(input || {});
  const all = listProfiles();
  const limit = getProfileLimit();
  if (all.length >= limit) {
    const err = new Error(
      `Maximum profiles used — Upgrade. The ${getEdition()} edition allows ${limit} profile(s).`
    );
    err.code = 'PROFILE_LIMIT_REACHED';
    err.limit = limit;
    err.edition = getEdition();
    throw err;
  }
  const profile = defaultProfile(input || {});
  // Keep caller-supplied id only if unique; otherwise keep the generated one.
  if (input && input.id && all.some((p) => p.id === input.id)) profile.id = defaultProfile().id;
  all.push(profile);
  _saveAll(all);
  return profile;
}

function updateProfile(id, patch) {
  if (!id) throw new Error('Profile id is required.');
  validateProfileInput(patch || {});
  const all = listProfiles();
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error(`Profile not found: ${id}`);
  const current = all[idx];
  const updated = { ...current, ...patch, id: current.id, createdAt: current.createdAt };
  if (patch.proxy) updated.proxy = { ...current.proxy, ...patch.proxy };
  if (patch.fingerprint) updated.fingerprint = { ...current.fingerprint, ...patch.fingerprint };
  if (patch.settings) updated.settings = { ...current.settings, ...patch.settings };
  if (Array.isArray(patch.tags)) updated.tags = [...patch.tags];
  if (patch.gmailAccounts !== undefined) updated.gmailAccounts = normalizeGmailAccounts(patch.gmailAccounts);
  else updated.gmailAccounts = sanitizeGmailAccounts(current.gmailAccounts);
  updated.lastEdit = new Date().toISOString();
  all[idx] = updated;
  _saveAll(all);
  return updated;
}

function deleteProfile(id) {
  const all = listProfiles();
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error(`Profile not found: ${id}`);
  const [removed] = all.splice(idx, 1);
  _saveAll(all);
  return removed;
}

function cloneProfile(id) {
  const src = getProfile(id);
  if (!src) throw new Error(`Profile not found: ${id}`);
  const all = listProfiles();
  const limit = getProfileLimit();
  if (all.length >= limit) {
    const err = new Error(`Maximum profiles used — Upgrade. The ${getEdition()} edition allows ${limit} profile(s).`);
    err.code = 'PROFILE_LIMIT_REACHED';
    err.limit = limit;
    err.edition = getEdition();
    throw err;
  }
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  copy.name = `${src.name} (copy)`;
  // Cloned Gmail accounts keep their emails/labels but get fresh ids.
  copy.gmailAccounts = sanitizeGmailAccounts(src.gmailAccounts).map((a) => ({ ...a, id: _newGmailId() }));
  copy.status = 'Ready';
  copy.pinned = false;
  copy.createdAt = new Date().toISOString();
  copy.lastEdit = copy.createdAt;
  all.push(copy);
  _saveAll(all);
  return copy;
}

function disableProfile(id, disabled = true) {
  return updateProfile(id, { disabled: Boolean(disabled) });
}

function moveToGroup(id, group) {
  if (typeof group !== 'string' || !group.trim()) throw new Error('Group name must be a non-empty string.');
  return updateProfile(id, { group: group.trim() });
}

function setStatus(id, status) {
  if (!['Ready', 'Launched'].includes(status)) throw new Error("status must be 'Ready' or 'Launched'.");
  return updateProfile(id, { status });
}

// ---------------------------------------------------------------------------
// Gmail accounts per profile (V1.1) — label + login state only, no passwords
// ---------------------------------------------------------------------------
function _loadForGmail(id) {
  if (!id) throw new Error('Profile id is required.');
  const all = listProfiles();
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error(`Profile not found: ${id}`);
  return { all, idx, profile: all[idx] };
}

function _saveGmailProfile(all, idx, profile) {
  const updated = { ...profile, lastEdit: new Date().toISOString() };
  all[idx] = updated;
  _saveAll(all);
  return updated;
}

function getGmailAccounts(id) {
  const profile = getProfile(id);
  if (!profile) throw new Error(`Profile not found: ${id}`);
  return sanitizeGmailAccounts(profile.gmailAccounts).map((a) => ({ ...a }));
}

function getActiveGmailAccount(id) {
  const accounts = getGmailAccounts(id);
  return accounts.find((a) => a.active) || accounts[0] || null;
}

function addGmailAccount(id, input) {
  const { all, idx, profile } = _loadForGmail(id);
  const accounts = sanitizeGmailAccounts(profile.gmailAccounts);
  const account = normalizeGmailAccount(input || {});
  // Duplicate check first: a duplicate must say "already added" even when
  // the profile is already full (otherwise the limit message would mislead).
  if (accounts.some((a) => a.email === account.email)) {
    throw new Error(`That Gmail is already added to this profile: ${account.email}`);
  }
  if (accounts.length >= MAX_GMAIL_PER_PROFILE) throw _gmailLimitError();
  if (!accounts.length) account.active = true; // first account is active
  accounts.push(account);
  const saved = _saveGmailProfile(all, idx, { ...profile, gmailAccounts: accounts });
  return {
    profile: saved,
    account: { ...account },
    warning: accounts.length >= 2 ? GMAIL_LINK_WARNING : null,
  };
}

function removeGmailAccount(id, accountIdOrEmail) {
  const { all, idx, profile } = _loadForGmail(id);
  const accounts = sanitizeGmailAccounts(profile.gmailAccounts);
  const target = _findGmail({ gmailAccounts: accounts }, accountIdOrEmail);
  if (!target) throw new Error(`Gmail account not found in this profile: ${String(accountIdOrEmail || '')}`);
  const remaining = accounts.filter((a) => a.id !== target.id);
  if (target.active && remaining.length) remaining[0].active = true;
  return _saveGmailProfile(all, idx, { ...profile, gmailAccounts: remaining });
}

function switchGmailAccount(id, accountIdOrEmail) {
  const { all, idx, profile } = _loadForGmail(id);
  const accounts = sanitizeGmailAccounts(profile.gmailAccounts);
  const target = _findGmail({ gmailAccounts: accounts }, accountIdOrEmail);
  if (!target) throw new Error(`Gmail account not found in this profile: ${String(accountIdOrEmail || '')}`);
  accounts.forEach((a) => { a.active = a.id === target.id; });
  const saved = _saveGmailProfile(all, idx, { ...profile, gmailAccounts: accounts });
  return { profile: saved, active: { ...target, active: true } };
}

module.exports = {
  FREE_PROFILE_LIMIT,
  getEdition,
  getProfileLimit,
  getDataDir,
  getProfilesPath,
  setProfilesPath,
  defaultProfile,
  listProfiles,
  getProfile,
  createProfile,
  updateProfile,
  deleteProfile,
  cloneProfile,
  disableProfile,
  moveToGroup,
  setStatus,
  // V1.1 — Gmail accounts per profile
  MAX_GMAIL_PER_PROFILE,
  GMAIL_LINK_WARNING,
  normalizeGmailAccounts,
  sanitizeGmailAccounts,
  getGmailAccounts,
  getActiveGmailAccount,
  addGmailAccount,
  removeGmailAccount,
  switchGmailAccount,
};
