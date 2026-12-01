'use strict';

const fs = require('fs');
const path = require('path');

/**
 * JSON storage helpers with atomic writes.
 * Atomic write = write to a temp file in the same directory, then rename.
 * A rename within one directory is atomic on Windows and POSIX, so a
 * crash mid-write never leaves a half-written JSON file behind.
 */

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Load a JSON file. Returns `fallback` when the file does not exist,
 * is empty, or cannot be parsed (a corrupt file is renamed aside
 * with a .corrupt-<timestamp> suffix instead of being deleted).
 * @param {string} filePath
 * @param {*} fallback
 */
function loadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    try {
      const bad = filePath + '.corrupt-' + Date.now();
      fs.renameSync(filePath, bad);
      console.warn('[storage] corrupt JSON moved aside:', bad, err.message);
    } catch (_) { /* best effort only */ }
    return fallback;
  }
}

/**
 * Save a value as JSON with an atomic write.
 * @param {string} filePath
 * @param {*} value
 */
function saveJson(filePath, value) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

module.exports = { loadJson, saveJson, ensureDir };
