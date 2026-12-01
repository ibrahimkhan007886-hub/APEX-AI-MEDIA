// Apex Browser — test harness runner
// Usage: node tests/run-all.js   (run from the project root, or anywhere;
// the script resolves the project root as the parent of this tests/ dir)
// Runs:
//   1. node --check syntax checks on main.js, preload.js, src/*.js
//   2. tests/proxy.test.js        (if present)
//   3. tests/fingerprint.test.js  (if present)
//   3b. tests/integration.test.js (coordinator: cross-module contracts)
//   3c. tests/gmail.test.js (V1.1: max 3 Gmail accounts per profile)
//   3d. tests/launch.test.js (V1.2: check-before-launch + IP-check tab + persistent login)
//   3e. tests/icon.test.js (APEX AI MEDIA logo: icon.png + icon.ico + build config)
//   4. JSON validity check on build/electron-builder.json
// Prints PASS / FAIL / SKIP per check and exits non-zero on any FAIL.
// Placeholders only — never put real proxy passwords, IPs or user emails
// in test files (example placeholder: 203.0.113.10:1080).
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;
let skip = 0;
const failures = [];

function report(status, name, detail) {
  const line = `[${status}] ${name}${detail ? ' — ' + detail : ''}`;
  console.log(line);
  if (status === 'PASS') pass += 1;
  else if (status === 'FAIL') { fail += 1; failures.push(line); }
  else skip += 1;
}

function runNode(args, label) {
  const res = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  if (res.error) return { ok: false, detail: res.error.message };
  if (res.status !== 0) {
    const tail = ((res.stderr || '') + (res.stdout || '')).trim().split('\n').slice(-5).join(' | ');
    return { ok: false, detail: `exit ${res.status}${tail ? ': ' + tail : ''}` };
  }
  return { ok: true };
}

// --- 1. Syntax checks -------------------------------------------------------
const syntaxTargets = ['main.js', 'preload.js'];
const srcDir = path.join(ROOT, 'src');
if (fs.existsSync(srcDir)) {
  for (const f of fs.readdirSync(srcDir).sort()) {
    if (f.endsWith('.js')) syntaxTargets.push(path.join('src', f));
  }
}
if (syntaxTargets.length === 0) {
  report('FAIL', 'syntax: no JS source files found', 'expected main.js, preload.js, src/*.js');
} else {
  for (const rel of syntaxTargets) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      report('FAIL', `syntax: ${rel}`, 'file missing');
      continue;
    }
    const r = runNode(['--check', full], rel);
    report(r.ok ? 'PASS' : 'FAIL', `syntax: ${rel}`, r.ok ? '' : r.detail);
  }
}

// --- 2. Unit test files ------------------------------------------------------
for (const testFile of ['tests/proxy.test.js', 'tests/fingerprint.test.js', 'tests/integration.test.js', 'tests/gmail.test.js', 'tests/launch.test.js', 'tests/icon.test.js']) {
  const full = path.join(ROOT, testFile);
  if (!fs.existsSync(full)) {
    report('FAIL', testFile, 'file missing — not yet delivered by its agent');
    continue;
  }
  const r = runNode([full], testFile);
  report(r.ok ? 'PASS' : 'FAIL', testFile, r.ok ? '' : r.detail);
}

// --- 3. Build config JSON validity -------------------------------------------
const builderPath = path.join(ROOT, 'build', 'electron-builder.json');
if (!fs.existsSync(builderPath)) {
  report('FAIL', 'build/electron-builder.json', 'file missing');
} else {
  try {
    const cfg = JSON.parse(fs.readFileSync(builderPath, 'utf8'));
    const ok = cfg.appId === 'com.apex.browser'
      && cfg.productName === 'Apex Browser'
      && Array.isArray(cfg.win && cfg.win.target)
      && cfg.win.target.includes('nsis')
      && cfg.win.target.includes('portable');
    report(ok ? 'PASS' : 'FAIL', 'build/electron-builder.json',
      ok ? 'valid JSON, appId/productName/win targets (nsis + portable) as specified'
        : 'JSON parsed but appId/productName/win targets do not match the spec');
    if (cfg.win && (cfg.win.certificateFile || cfg.win.publisherName)) {
      report('FAIL', 'build/electron-builder.json code signing',
        'signing fields present — V1 must NOT set publisher/certificate');
    } else {
      report('PASS', 'build/electron-builder.json code signing',
        'no publisher/certificate set (code signing not configured in V1)');
    }
  } catch (e) {
    report('FAIL', 'build/electron-builder.json', 'invalid JSON: ' + e.message);
  }
}

// --- 4. package.json presence (informational; build needs it) ----------------
if (!fs.existsSync(path.join(ROOT, 'package.json'))) {
  report('SKIP', 'package.json', 'not yet present — npm install / electron-builder build cannot run until it exists');
} else {
  report('PASS', 'package.json', 'present');
}

// --- Summary -----------------------------------------------------------------
console.log('');
console.log(`RESULT: ${pass} PASS, ${fail} FAIL, ${skip} SKIP`);
if (failures.length) {
  console.log('Failures:');
  for (const f of failures) console.log('  ' + f);
}
process.exit(fail > 0 ? 1 : 0);
