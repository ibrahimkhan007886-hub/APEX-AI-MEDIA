// Restores build/icon.png + build/icon.ico from build/icon.png.b64 (base64 text).
//
// Why: binary files cannot be pushed through the GitHub MCP snapshot push, so
// the APEX logo PNG travels as base64 text and the ICO is regenerated from it.
// Used by the GitHub Actions Windows build (and only there).
// Run: npm install --no-save png-to-ico && node scripts/restore-icons.js
//
// The ICO must contain all six Windows sizes (256/128/64/48/32/16) — the
// same six tests/icon.test.js requires. png-to-ico's default only emits four
// (256/48/32/16), so we build the six sizes ourselves from its resize +
// imagesToIco helpers instead of using its default export.
'use strict';
const fs = require('fs');
const path = require('path');

const ICO_SIZES = [256, 128, 64, 48, 32, 16];

const dir = path.join(__dirname, '..', 'build');
const b64Path = path.join(dir, 'icon.png.b64');
const pngPath = path.join(dir, 'icon.png');
const icoPath = path.join(dir, 'icon.ico');

async function main() {
  const b64 = fs.readFileSync(b64Path, 'utf8').replace(/\s+/g, '');
  fs.writeFileSync(pngPath, Buffer.from(b64, 'base64'));
  const pngStat = fs.statSync(pngPath);
  console.log('icon.png restored: ' + pngStat.size + ' bytes');
  if (pngStat.size === 0) throw new Error('icon.png is empty after restore');

  const pngToIcoMod = require('png-to-ico');
  const imagesToIco = pngToIcoMod.imagesToIco;
  if (typeof imagesToIco !== 'function') {
    throw new Error('png-to-ico does not export imagesToIco');
  }
  const { readPNG, resize } = require('png-to-ico/lib/png.js');
  const png = await readPNG(pngPath);
  if (png.width !== png.height) {
    throw new Error('icon.png must be square, got ' + png.width + 'x' + png.height);
  }
  const base = png.width !== 256 ? resize(png, 256, 256) : png;
  const images = ICO_SIZES.map((s) => (s === 256 ? base : resize(base, s, s)));
  const ico = imagesToIco(images);
  fs.writeFileSync(icoPath, ico);
  const icoStat = fs.statSync(icoPath);
  console.log('icon.ico generated: ' + icoStat.size + ' bytes (' + ICO_SIZES.join('/') + ')');

  // Sanity: ICO magic bytes must be 00 00 01 00, with all six sizes present
  const head = fs.readFileSync(icoPath);
  if (head[0] !== 0 || head[1] !== 0 || head[2] !== 1 || head[3] !== 0) {
    throw new Error('icon.ico failed magic-byte check');
  }
  const count = head.readUInt16LE(4);
  const found = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    found.push(head[off] === 0 ? 256 : head[off]);
  }
  for (const s of ICO_SIZES) {
    if (!found.includes(s)) throw new Error('icon.ico missing size ' + s + 'x' + s);
  }
  console.log('icon assets OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
