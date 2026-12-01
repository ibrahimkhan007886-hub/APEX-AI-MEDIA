'use strict';
// Apex Browser V1.1 — Gmail accounts per profile (max 3).
// Rules under test:
//  - 1 profile can store up to 3 Gmail accounts (label + email only).
//  - A 4th Gmail is blocked with a clear message (code GMAIL_LIMIT_REACHED).
//  - No Gmail password is ever stored: an input carrying a password is
//    rejected, and the stored JSON must not contain that password string.
//  - Only one Gmail is active at a time; removing the active one falls
//    back to the first remaining account.
//  - Legacy V1 profiles (no gmailAccounts field) load as [].
// Run with: node tests/gmail.test.js
// Placeholders only — never put real Gmail addresses or passwords here
// (example addresses use the reserved example.com domain).
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-gmail-'));
  const file = path.join(dir, 'profiles.json');
  profiles.setProfilesPath(file);
  delete process.env.APEX_EDITION;
  return { dir, file };
}

const { file } = freshStore();
const mk = (name) => profiles.createProfile({ name, proxy: { mode: 'none' } });

check('defaultProfile starts with an empty gmailAccounts list', () => {
  const p = profiles.defaultProfile({ name: 'Fresh' });
  assert.deepStrictEqual(p.gmailAccounts, []);
  assert.strictEqual(profiles.MAX_GMAIL_PER_PROFILE, 3);
});

check('add 3 Gmail accounts: first is active, 2nd/3rd return the linking warning', () => {
  const p = mk('Three Gmails');
  const r1 = profiles.addGmailAccount(p.id, { email: 'channel-one@example.com', label: 'Channel One' });
  assert.strictEqual(r1.account.email, 'channel-one@example.com');
  assert.strictEqual(r1.account.active, true);
  assert.strictEqual(r1.warning, null);
  const r2 = profiles.addGmailAccount(p.id, { email: 'channel-two@example.com' });
  assert.ok(r2.warning && r2.warning.includes('1 Gmail per profile is safest'));
  assert.strictEqual(r2.account.active, false);
  const r3 = profiles.addGmailAccount(p.id, { email: 'channel-three@example.com', label: 'Third' });
  assert.ok(r3.warning && r3.warning.includes('1 Gmail per profile is safest'));
  assert.strictEqual(profiles.getGmailAccounts(p.id).length, 3);
  assert.strictEqual(profiles.getActiveGmailAccount(p.id).email, 'channel-one@example.com');
});

check('4th Gmail is blocked with a clear message and code GMAIL_LIMIT_REACHED', () => {
  const p = profiles.listProfiles().find((x) => x.name === 'Three Gmails');
  let err = null;
  try { profiles.addGmailAccount(p.id, { email: 'channel-four@example.com' }); }
  catch (e) { err = e; }
  assert.ok(err, 'expected the 4th add to throw');
  assert.match(err.message, /Maximum 3 Gmail accounts per profile/);
  assert.strictEqual(err.code, 'GMAIL_LIMIT_REACHED');
  assert.strictEqual(profiles.getGmailAccounts(p.id).length, 3);
});

check('duplicate Gmail in the same profile is blocked (case-insensitive)', () => {
  const p = profiles.listProfiles().find((x) => x.name === 'Three Gmails');
  assert.throws(
    () => profiles.addGmailAccount(p.id, { email: 'CHANNEL-ONE@EXAMPLE.COM' }),
    /already added/
  );
});

check('invalid Gmail address is rejected', () => {
  const p = mk('Bad Email');
  assert.throws(() => profiles.addGmailAccount(p.id, { email: 'not-an-email' }), /Invalid Gmail address/);
  assert.throws(() => profiles.addGmailAccount(p.id, { email: '' }), /Invalid Gmail address/);
  assert.strictEqual(profiles.getGmailAccounts(p.id).length, 0);
});

check('Gmail password is never stored: password input is rejected and absent from disk', () => {
  const p = mk('No Passwords');
  assert.throws(
    () => profiles.addGmailAccount(p.id, { email: 'safe@example.com', password: 'SENTINEL-PASS-9f3a1' }),
    /never stored/
  );
  assert.strictEqual(profiles.getGmailAccounts(p.id).length, 0);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('SENTINEL-PASS-9f3a1'), 'password sentinel must not appear in profiles.json');
  const stored = JSON.parse(raw);
  for (const prof of stored) {
    for (const g of prof.gmailAccounts || []) {
      assert.strictEqual('password' in g, false, 'gmail account must not carry a password field');
    }
  }
});

check('switch sets exactly one active Gmail', () => {
  const p = profiles.listProfiles().find((x) => x.name === 'Three Gmails');
  const accounts = profiles.getGmailAccounts(p.id);
  const switched = profiles.switchGmailAccount(p.id, accounts[2].id);
  assert.strictEqual(switched.active.email, 'channel-three@example.com');
  const after = profiles.getGmailAccounts(p.id);
  assert.strictEqual(after.filter((a) => a.active).length, 1);
  assert.strictEqual(after.find((a) => a.active).email, 'channel-three@example.com');
  // Switch by email address also works.
  profiles.switchGmailAccount(p.id, 'channel-two@example.com');
  assert.strictEqual(profiles.getActiveGmailAccount(p.id).email, 'channel-two@example.com');
});

check('remove the active Gmail: first remaining becomes active, slot frees up', () => {
  const p = profiles.listProfiles().find((x) => x.name === 'Three Gmails');
  const before = profiles.getGmailAccounts(p.id);
  assert.strictEqual(profiles.getActiveGmailAccount(p.id).email, 'channel-two@example.com');
  profiles.removeGmailAccount(p.id, 'channel-two@example.com');
  const after = profiles.getGmailAccounts(p.id);
  assert.strictEqual(after.length, 2);
  assert.strictEqual(profiles.getActiveGmailAccount(p.id).email, 'channel-one@example.com');
  // Freed slot: a new Gmail can be added again (back to 3).
  profiles.addGmailAccount(p.id, { email: 'channel-four@example.com' });
  assert.strictEqual(profiles.getGmailAccounts(p.id).length, 3);
  assert.throws(() => profiles.removeGmailAccount(p.id, 'missing@example.com'), /not found/);
});

check('createProfile / updateProfile with 4 Gmail accounts are both blocked', () => {
  const four = [1, 2, 3, 4].map((n) => ({ email: `bulk-${n}@example.com` }));
  assert.throws(() => profiles.createProfile({ name: 'Too Many', gmailAccounts: four }), /Maximum 3 Gmail accounts/);
  const p = mk('Update Limit');
  assert.throws(() => profiles.updateProfile(p.id, { gmailAccounts: four }), /Maximum 3 Gmail accounts/);
  const ok = profiles.updateProfile(p.id, { gmailAccounts: [{ email: 'one@example.com' }] });
  assert.strictEqual(ok.gmailAccounts.length, 1);
  assert.strictEqual(ok.gmailAccounts[0].active, true);
});

check('legacy V1 profile without gmailAccounts loads as an empty list', () => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.push({
    id: 'legacy-v1-profile', name: 'Legacy V1', group: 'Default', tags: [],
    pinned: false, disabled: false, os: 'Windows', browser: 'Apex Engine',
    browserVersion: '1.0', status: 'Ready',
    createdAt: '2026-11-30T00:00:00.000Z', lastEdit: '2026-11-30T00:00:00.000Z',
  });
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  const legacy = profiles.getProfile('legacy-v1-profile');
  assert.ok(legacy, 'legacy profile must still load');
  assert.deepStrictEqual(legacy.gmailAccounts, []);
  assert.strictEqual(profiles.getActiveGmailAccount('legacy-v1-profile'), null);
});

check('cloneProfile copies Gmail accounts with fresh account ids', () => {
  const src = profiles.listProfiles().find((x) => x.name === 'Three Gmails');
  const copy = profiles.cloneProfile(src.id);
  assert.strictEqual(copy.gmailAccounts.length, 3);
  assert.deepStrictEqual(copy.gmailAccounts.map((a) => a.email), src.gmailAccounts.map((a) => a.email));
  assert.notDeepStrictEqual(copy.gmailAccounts.map((a) => a.id), src.gmailAccounts.map((a) => a.id));
});

console.log(`\ngmail: ${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
