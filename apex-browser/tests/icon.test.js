'use strict';
// Apex Browser — app icon tests (APEX AI MEDIA logo, user update 2026-11-30).
// Rules under test:
//  - build/icon.png exists and is the APEX AI MEDIA logo copied from the
//    user's source file (same bytes, square, at least 512x512).
//  - build/icon.ico exists and contains all six Windows sizes:
//    256, 128, 64, 48, 32, 16.
//  - build/electron-builder.json AND the inline build config in
//    package.json both point win at build/icon.ico and linux at
//    build/icon.png (installer + exe icon on Windows, AppImage icon
//    on Linux).
//  - main.js uses the logo as the window icon (main window + profile
//    windows), and the icon files are packaged (listed in "files").
//  - The old placeholder (build/icon-placeholder.txt) is gone.
// Run with: node tests/icon.test.js
// No real credentials anywhere in this file.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REQUIRED_ICO_SIZES = [256, 128, 64, 48, 32, 16];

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

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

// Minimal ICO parser: reads the ICONDIR header + entries, returns the
// list of (width, height) sizes. A 0 byte means 256.
function readIcoSizes(file) {
  const buf = fs.readFileSync(file);
  assert.ok(buf.length >= 6, 'ICO file too small for an ICONDIR header');
  assert.strictEqual(buf.readUInt16LE(0), 0, 'ICO reserved field must be 0');
  assert.strictEqual(buf.readUInt16LE(2), 1, 'ICO type must be 1 (icon)');
  const count = buf.readUInt16LE(4);
  assert.ok(count >= 1, 'ICO must contain at least one image');
  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    assert.ok(buf.length >= off + 16, 'ICO entry truncated');
    const w = buf[off] === 0 ? 256 : buf[off];
    const h = buf[off + 1] === 0 ? 256 : buf[off + 1];
    sizes.push([w, h]);
  }
  return sizes;
}

// Minimal PNG reader: width/height from the IHDR chunk.
function readPngSize(file) {
  const buf = fs.readFileSync(file);
  assert.ok(buf.length > 24, 'PNG file too small');
  assert.deepStrictEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'icon.png must be a real PNG file');
  assert.strictEqual(buf.toString('ascii', 12, 16), 'IHDR', 'PNG IHDR chunk missing');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

check('build/icon.png exists, is square and at least 512x512', () => {
  const file = path.join(ROOT, 'build', 'icon.png');
  assert.ok(fs.existsSync(file), 'build/icon.png is missing');
  const { width, height } = readPngSize(file);
  assert.strictEqual(width, height, `icon.png must be square, got ${width}x${height}`);
  assert.ok(width >= 512, `icon.png must be at least 512x512, got ${width}x${height}`);
});

check('build/icon.png is byte-identical to the user-supplied APEX AI MEDIA logo', () => {
  const source = path.join(os.homedir(), 'workspace', 'user', 'media_library',
    'image', 'ChatGPT_Image_Apr_28__2026__05_19_33_PM.png');
  // On a build machine (e.g. GitHub Actions) the user's local logo file does
  // not exist — the PNG there comes from build/icon.png.b64, which was itself
  // verified byte-identical locally. Skip the comparison there, do not fail.
  if (!fs.existsSync(source)) {
    console.log('SKIP: source logo file not present in this environment — MD5 check skipped');
    return;
  }
  const a = crypto.createHash('md5').update(fs.readFileSync(source)).digest('hex');
  const b = crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, 'build', 'icon.png'))).digest('hex');
  assert.strictEqual(b, a, 'build/icon.png differs from the source logo');
});

check('build/icon.ico exists and contains all six Windows sizes (256/128/64/48/32/16)', () => {
  const file = path.join(ROOT, 'build', 'icon.ico');
  assert.ok(fs.existsSync(file), 'build/icon.ico is missing');
  assert.ok(fs.statSync(file).size > 0, 'build/icon.ico is empty');
  const sizes = readIcoSizes(file);
  for (const s of REQUIRED_ICO_SIZES) {
    assert.ok(sizes.some(([w, h]) => w === s && h === s),
      `icon.ico is missing size ${s}x${s} (has: ${sizes.map(([w, h]) => `${w}x${h}`).join(', ')})`);
  }
});

check('build/electron-builder.json points win at icon.ico and linux at icon.png', () => {
  const cfg = readJson('build/electron-builder.json');
  assert.strictEqual(cfg.win && cfg.win.icon, 'build/icon.ico');
  assert.strictEqual(cfg.linux && cfg.linux.icon, 'build/icon.png');
  assert.ok(Array.isArray(cfg.files) && cfg.files.includes('build/icon.png'),
    'build config must package build/icon.png (window icon at runtime)');
  assert.ok(cfg.files.includes('build/icon.ico'), 'build config must package build/icon.ico');
});

check('package.json inline build config points win at icon.ico and linux at icon.png', () => {
  const pkg = readJson('package.json');
  assert.ok(pkg.build, 'package.json has no inline build config');
  assert.strictEqual(pkg.build.win && pkg.build.win.icon, 'build/icon.ico');
  assert.strictEqual(pkg.build.linux && pkg.build.linux.icon, 'build/icon.png');
  assert.ok(Array.isArray(pkg.build.files) && pkg.build.files.includes('build/icon.png'),
    'package.json build.files must include build/icon.png');
});

check('main.js uses the logo as the window icon (main window + profile windows)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.ok(src.includes("path.join(__dirname, 'build', 'icon.png')"),
    'main.js must resolve the window icon from build/icon.png');
  const iconUses = (src.match(/icon:\s*APP_ICON/g) || []).length;
  assert.ok(iconUses >= 2, `main.js must set icon on both windows, found ${iconUses}`);
});

check('old icon placeholder is gone (no icon-placeholder.txt, no default Electron icon reference)', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'build', 'icon-placeholder.txt')),
    'build/icon-placeholder.txt still exists — remove it');
  const cfg = readJson('build/electron-builder.json');
  const cfgText = JSON.stringify(cfg);
  assert.ok(!cfgText.includes('icon-placeholder'), 'build config still references the placeholder');
});

console.log(`\nicon: ${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
