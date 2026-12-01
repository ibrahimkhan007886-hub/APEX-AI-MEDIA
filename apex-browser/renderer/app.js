'use strict';

/* Apex Browser — renderer (app shell + profile manager).
 * Talks to main only through window.apex (preload.js). No Node access here.
 * The Proxy Library view optionally loads renderer/proxy-ui.js when present.
 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

let profiles = [];
let limitInfo = { edition: 'public', limit: 10, used: 0 };
let editingId = null;
let currentView = 'profiles';
// V1.3 — last launch failure per profile, shown under its Ready badge until
// a later launch succeeds (or the profile is removed). Never set locally:
// the row status itself always comes from the main process via refresh().
let launchErrors = {};
// V1.1 — Gmail accounts shown/edited in the profile dialog (max 3/profile).
const MAX_GMAIL_PER_PROFILE = 3;
const GMAIL_LINK_WARNING = 'Google can link multiple Gmails in the same profile — 1 Gmail per profile is safest for YouTube multi-channel, 3 is allowed as you requested.';
let dialogGmails = [];

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.textContent = ''; }, 4000);
}

// V1.3 — persistent launch result, shown above the profile table (the toast
// above disappears after 4s, so a launch result must not live only there).
// kind is 'checking' | 'connected' | 'launched' | 'failed' (stored for
// reference; styling reuses the existing .banner class).
function showLaunchStatus(msg, kind) {
  const el = $('#launch-status');
  if (el) {
    el.textContent = msg;
    el.dataset.kind = kind || '';
    el.classList.remove('hidden');
  }
  toast(msg);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function proxyLabel(p) {
  if (!p.proxy || p.proxy.mode === 'none' || !p.proxy.host) return '—';
  const port = p.proxy.port ? `:${p.proxy.port}` : '';
  return `${escapeHtml(p.proxy.host)}${port}`;
}

// V1.1 — Gmail count for the table, e.g. "1/3". Only the address label is
// shown; passwords are never stored or displayed.
function gmailAccountsOf(p) {
  return Array.isArray(p.gmailAccounts) ? p.gmailAccounts : [];
}
function gmailLabel(p) {
  const accounts = gmailAccountsOf(p);
  const active = accounts.find((a) => a.active) || accounts[0];
  const count = `${accounts.length}/${MAX_GMAIL_PER_PROFILE}`;
  return active ? `${count} — ${escapeHtml(active.label || active.email)}` : count;
}

function fmtDate(iso) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString(); } catch (_) { return String(iso); }
}

function filteredProfiles() {
  const q = ($('#search-input').value || '').trim().toLowerCase();
  const f = $('#filter-select').value;
  return profiles.filter((p) => {
    if (f === 'pinned' && !p.pinned) return false;
    if (f === 'disabled' && !p.disabled) return false;
    if ((f === 'Ready' || f === 'Launched') && p.status !== f) return false;
    if (!q) return true;
    const hay = [p.name, p.group, ...(p.tags || [])].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

function renderTable() {
  const tbody = $('#profile-tbody');
  const rows = filteredProfiles();
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty">No profiles match — try a different search or filter.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map((p) => `
    <tr data-id="${escapeHtml(p.id)}">
      <td>${p.pinned ? '📌 ' : ''}${escapeHtml(p.name)}${p.disabled ? ' (disabled)' : ''}</td>
      <td>${proxyLabel(p)}</td>
      <td>${gmailLabel(p)}</td>
      <td>${escapeHtml(p.group || '')}</td>
      <td>${(p.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</td>
      <td><span class="status ${escapeHtml(p.status)}">${escapeHtml(p.status)}</span>${launchErrors[p.id] ? `<div style="font-size:12px;margin-top:4px">${escapeHtml(launchErrors[p.id])}</div>` : ''}</td>
      <td>${escapeHtml(p.browser || 'Apex Engine')} ${escapeHtml(p.browserVersion || '1.0')}</td>
      <td>${escapeHtml(fmtDate(p.lastEdit))}</td>
      <td>
        <div class="row-actions">
          ${p.status === 'Launched'
            ? `<button type="button" data-action="stop">Stop</button>`
            : `<button type="button" class="primary" data-action="start" ${p.disabled ? 'disabled' : ''}>Start</button>`}
          <button type="button" data-action="menu" aria-label="More actions">…</button>
        </div>
      </td>
    </tr>`).join('');
}

function renderBanner() {
  const banner = $('#limit-banner');
  const atLimit = Number.isFinite(limitInfo.limit) && limitInfo.used >= limitInfo.limit;
  banner.classList.toggle('hidden', !atLimit);
  $('#new-profile-btn').disabled = atLimit;
}

async function refresh() {
  if (!window.apex) { toast('Bridge unavailable — run inside Apex Browser (Electron).'); return; }
  const [listRes, limitRes, editionRes] = await Promise.all([
    window.apex.profiles.list(),
    window.apex.profiles.limit(),
    window.apex.shell.edition(),
  ]);
  if (listRes.ok) profiles = listRes.data || [];
  else toast(listRes.error || 'Could not load profiles.');
  // A launch error is stale once the profile is Launched (main process
  // state wins) or the profile is gone — drop it so the row shows reality.
  Object.keys(launchErrors).forEach((id) => {
    const p = profiles.find((x) => x.id === id);
    if (!p || p.status === 'Launched') delete launchErrors[id];
  });
  if (limitRes.ok) limitInfo = limitRes.data;
  if (editionRes.ok) {
    $('#edition-badge').textContent = `${editionRes.data.edition === 'admin' ? 'Admin' : 'Public'} edition`;
    limitInfo.edition = editionRes.data.edition;
  }
  renderTable();
  renderBanner();
}

// --- Views / navigation -----------------------------------------------------
function showView(view) {
  currentView = view;
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.add('hidden'));
  const map = {
    profiles: '#view-profiles', 'proxy-library': '#view-proxy-library',
    'proxy-shop': '#view-proxy-shop', assets: '#view-assets',
    team: '#view-team', settings: '#view-settings', trash: '#view-trash',
  };
  const el = $(map[view] || '#view-profiles');
  if (el) el.classList.remove('hidden');
  if (view === 'proxy-library') loadProxyUi();
  if (view === 'settings') loadSettingsSummary();
}

// Proxy Library placeholder: load renderer/proxy-ui.js only if it exists.
function loadProxyUi() {
  if (loadProxyUi._done) return;
  const slot = $('#proxy-library-slot');
  const script = document.createElement('script');
  script.src = 'proxy-ui.js';
  script.onload = () => { loadProxyUi._done = true; };
  script.onerror = () => {
    loadProxyUi._done = true; // do not retry endlessly
    slot.innerHTML = '<p>Proxy Library module (renderer/proxy-ui.js) is not installed yet.</p>';
  };
  document.body.appendChild(script);
}

async function loadSettingsSummary() {
  const el = $('#settings-summary');
  try {
    const res = await window.apex.settings.get();
    el.textContent = res.ok ? JSON.stringify(res.data, null, 2) : `Settings unavailable: ${res.error}`;
  } catch (e) { el.textContent = `Settings unavailable: ${e.message}`; }
}

// --- Gmail accounts (V1.1) -------------------------------------------------
// Label + login state only — passwords are never stored. Adding a 2nd/3rd
// Gmail shows the linking warning; a 4th is blocked by the main process.
function renderGmailPanel() {
  const list = $('#gmail-list');
  const warning = $('#gmail-warning');
  warning.classList.toggle('hidden', dialogGmails.length < 2);
  if (!dialogGmails.length) {
    list.innerHTML = `<p class="empty">No Gmail added yet (0/${MAX_GMAIL_PER_PROFILE}).</p>`;
    return;
  }
  list.innerHTML = dialogGmails.map((a) => `
    <div class="gmail-row" data-gmail-id="${escapeHtml(a.id || a.email)}">
      <span class="gmail-addr">${escapeHtml(a.label || a.email)} — ${escapeHtml(a.email)}</span>
      ${a.active ? '<span class="gmail-active">Active</span>' : `<button type="button" data-gmail-action="switch">Switch</button>`}
      <button type="button" data-gmail-action="remove">Remove</button>
    </div>`).join('')
    + `<p class="empty">${dialogGmails.length}/${MAX_GMAIL_PER_PROFILE} Gmail accounts in this profile.</p>`;
}

function gmailIpc() {
  return window.apex && window.apex.profiles && window.apex.profiles.gmail
    ? window.apex.profiles.gmail : null;
}

async function addGmailFromDialog() {
  const email = ($('#gmail-email-input').value || '').trim();
  const label = ($('#gmail-label-input').value || '').trim();
  const resultEl = $('#gmail-add-result');
  if (!email) { resultEl.textContent = 'Enter a Gmail address first.'; return; }
  if (dialogGmails.length >= MAX_GMAIL_PER_PROFILE) {
    resultEl.textContent = `Maximum ${MAX_GMAIL_PER_PROFILE} Gmail accounts per profile — remove one before adding another. ${GMAIL_LINK_WARNING}`;
    return;
  }
  const ipc = gmailIpc();
  try {
    if (ipc && editingId) {
      const res = await ipc.add(editingId, { email, label: label || undefined });
      if (!res.ok) { resultEl.textContent = res.error || 'Could not add Gmail.'; return; }
      dialogGmails = (res.data.profile && res.data.profile.gmailAccounts) || dialogGmails;
      if (res.data.warning) toast(res.data.warning);
    } else {
      // No saved profile yet (new profile) or no IPC: keep it in dialog state;
      // it is saved with the profile on submit. Duplicate check is local here.
      if (dialogGmails.some((a) => a.email.toLowerCase() === email.toLowerCase())) {
        resultEl.textContent = `That Gmail is already added to this profile: ${email}`;
        return;
      }
      dialogGmails.push({ id: `local-${Date.now()}`, label: label || email.split('@')[0], email: email.toLowerCase(), active: dialogGmails.length === 0, addedAt: new Date().toISOString() });
    }
    $('#gmail-email-input').value = '';
    $('#gmail-label-input').value = '';
    resultEl.textContent = '';
    renderGmailPanel();
  } catch (e) { resultEl.textContent = e.message; }
}

async function gmailRowAction(action, gmailId) {
  const ipc = gmailIpc();
  try {
    if (ipc && editingId) {
      const res = action === 'switch'
        ? await ipc.switch(editingId, gmailId)
        : await ipc.remove(editingId, gmailId);
      if (!res.ok) { toast(res.error || 'Gmail action failed.'); return; }
      const profile = res.data.profile || res.data;
      dialogGmails = (profile && profile.gmailAccounts) || dialogGmails;
    } else {
      if (action === 'switch') dialogGmails.forEach((a) => { a.active = (a.id || a.email) === gmailId; });
      else dialogGmails = dialogGmails.filter((a) => (a.id || a.email) !== gmailId);
      if (dialogGmails.length && !dialogGmails.some((a) => a.active)) dialogGmails[0].active = true;
    }
    renderGmailPanel();
    await refresh();
  } catch (e) { toast(e.message); }
}

// --- Profile dialog ---------------------------------------------------------
function openDialog(profile) {
  editingId = profile ? profile.id : null;
  $('#dialog-title').textContent = profile ? 'Edit Profile' : 'New Profile';
  dialogGmails = profile ? gmailAccountsOf(profile).map((a) => ({ ...a })) : [];
  $('#gmail-email-input').value = '';
  $('#gmail-label-input').value = '';
  $('#gmail-add-result').textContent = '';
  renderGmailPanel();
  const form = $('#profile-form');
  form.reset();
  if (profile) {
    form.name.value = profile.name || '';
    form.group.value = profile.group || '';
    form.tags.value = (profile.tags || []).join(', ');
    form['proxy.mode'].value = profile.proxy?.mode || 'none';
    form['proxy.protocol'].value = profile.proxy?.protocol || 'SOCKS5';
    form['proxy.host'].value = profile.proxy?.host || '';
    form['proxy.port'].value = profile.proxy?.port || '';
    form['proxy.username'].value = profile.proxy?.username || '';
    form['proxy.password'].value = profile.proxy?.password || '';
    form['proxy.rotating'].checked = Boolean(profile.proxy?.rotating);
    form['proxy.provider'].value = profile.proxy?.provider || 'Main provider';
    form['fingerprint.webrtc'].value = profile.fingerprint?.webrtc || 'altered';
    form['fingerprint.fillWebRTC'].checked = profile.fingerprint?.fillWebRTC !== false;
    form['fingerprint.geolocation'].value = profile.fingerprint?.geolocation || 'prompt';
    form['fingerprint.fillLocation'].checked = profile.fingerprint?.fillLocation !== false;
    form['fingerprint.customDNS'].checked = Boolean(profile.fingerprint?.customDNS);
    form['settings.savePasswords'].checked = profile.settings?.savePasswords !== false;
    form['settings.saveHistory'].checked = profile.settings?.saveHistory !== false;
    form['settings.restoreSessions'].checked = profile.settings?.restoreSessions !== false;
    form['settings.colorBadges'].checked = profile.settings?.colorBadges !== false;
    form['settings.useGoogleSTUN'].checked = profile.settings?.useGoogleSTUN !== false;
    form['settings.blockTURN'].checked = Boolean(profile.settings?.blockTURN);
    form['settings.windowName'].value = profile.settings?.windowName || 'profile';
    // V1.2 — per-profile launch toggles (default ON, same as global Settings).
    form['settings.openIpCheckOnLaunch'].checked = profile.settings?.openIpCheckOnLaunch !== false;
    form['settings.keepLoggedIn'].checked = profile.settings?.keepLoggedIn !== false;
  }
  switchTab('general');
  $('#profile-dialog').showModal();
}

function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== name));
}

function readForm() {
  const form = $('#profile-form');
  const fd = new FormData(form);
  const get = (k) => (fd.get(k) ?? '').toString().trim();
  return {
    name: get('name'),
    group: get('group') || 'Default',
    tags: get('tags') ? get('tags').split(',').map((t) => t.trim()).filter(Boolean) : [],
    os: get('os') || 'Windows',
    // V1.1: Gmail accounts added in the dialog (label + email only).
    // For an existing profile these were already saved via IPC; sending the
    // same list here keeps create (new profile) and update in sync.
    gmailAccounts: dialogGmails.map((a) => ({ id: a.id, label: a.label, email: a.email, active: a.active, addedAt: a.addedAt })),
    proxy: {
      mode: get('proxy.mode') || 'none',
      protocol: get('proxy.protocol') || 'SOCKS5',
      host: get('proxy.host'),
      port: get('proxy.port') ? Number(get('proxy.port')) : 0,
      username: get('proxy.username'),
      password: get('proxy.password'),
      rotating: form['proxy.rotating'].checked,
      provider: get('proxy.provider') || 'Main provider',
    },
    fingerprint: {
      webrtc: get('fingerprint.webrtc') || 'altered',
      fillWebRTC: form['fingerprint.fillWebRTC'].checked,
      geolocation: get('fingerprint.geolocation') || 'prompt',
      fillLocation: form['fingerprint.fillLocation'].checked,
      customDNS: form['fingerprint.customDNS'].checked,
    },
    settings: {
      savePasswords: form['settings.savePasswords'].checked,
      saveHistory: form['settings.saveHistory'].checked,
      restoreSessions: form['settings.restoreSessions'].checked,
      colorBadges: form['settings.colorBadges'].checked,
      useGoogleSTUN: form['settings.useGoogleSTUN'].checked,
      blockTURN: form['settings.blockTURN'].checked,
      windowName: get('settings.windowName') || 'profile',
      // V1.2 — per-profile launch overrides (global Settings wins when absent).
      openIpCheckOnLaunch: form['settings.openIpCheckOnLaunch'].checked,
      keepLoggedIn: form['settings.keepLoggedIn'].checked,
    },
  };
}

// V1.2 — Start flow: proxy is checked FIRST in the main process before
// any browser window opens. Fail = launch blocked, no direct internet.
// V1.3 — the result is VISIBLE, not just a 4s toast: the check runs with
// "Proxy check kar rahe hain…" in the launch-status banner, a pass shows
// the Connected result (IP + Country + Timezone + Ping from the launch
// response's proxyCheck field), and a failure shows the block error in
// the banner AND under the profile's Ready badge. The row only ever shows
// Launched when the launch IPC returned ok and refresh() re-reads the
// main-process status; on failure nothing here marks it Launched.
function formatProxyCheck(check) {
  const parts = [
    `IP ${check.ip || '—'}`,
    `Country ${check.country || '—'}`,
    `Timezone ${check.timezone || '—'}`,
    `Ping ${check.pingMs != null ? `${check.pingMs} ms` : '—'}`,
  ];
  return parts.join(' • ');
}

async function startProfile(profile) {
  const BLOCK_MSG = 'Proxy kaam nahi kar rahi — check karo, browser open nahi hoga';
  // (1) Immediately visible while the check runs — before awaiting the IPC.
  showLaunchStatus(`"${profile.name}" — Proxy check kar rahe hain…`, 'checking');
  let res;
  try {
    res = await window.apex.profiles.launch(profile.id);
  } catch (e) {
    const msg = (e && e.message) || BLOCK_MSG;
    launchErrors[profile.id] = msg;
    showLaunchStatus(`"${profile.name}" — ${msg}`, 'failed');
    renderTable();
    return { ok: false, error: msg };
  }
  if (!res.ok) {
    // (3) Blocked: show the main-process error, keep the row Ready.
    const msg = res.error || BLOCK_MSG;
    launchErrors[profile.id] = msg;
    showLaunchStatus(`"${profile.name}" — ${msg}`, 'failed');
    renderTable();
    return res;
  }
  const check = res.data && res.data.proxyCheck;
  if (check && !check.connected) {
    // Defensive only: the main-process gate should already have blocked
    // this, so never present it as a successful launch.
    const msg = check.error || BLOCK_MSG;
    launchErrors[profile.id] = msg;
    showLaunchStatus(`"${profile.name}" — ${msg}`, 'failed');
    renderTable();
    return res;
  }
  delete launchErrors[profile.id];
  if (check && check.connected) {
    // (2) Connected result, all four fields from proxyCheck.
    showLaunchStatus(`"${profile.name}" — Connected — ${formatProxyCheck(check)} — browser khul raha hai, pehli tab me IP dikhegi.`, 'connected');
  } else {
    // No proxy check result (e.g. direct / no-proxy profile): no proxy
    // fields to show, so say where the IP can be verified instead.
    showLaunchStatus(`"${profile.name}" — Browser launched — pehli tab https://whatismyipaddress.com khulegi, wahan IP check karo.`, 'launched');
  }
  return res;
}

// --- Row "…" menu -----------------------------------------------------------
async function rowMenu(profile) {
  const actions = [
    'Edit', 'Gmail Accounts', 'Check Proxy', 'Clone Profile', 'Launch Browser', 'Launch Options',
    'Browser Management', 'Extensions', 'Backup & Recovery', 'Move to Group',
    'Add tag', 'Pin to Top', profile.disabled ? 'Enable profile' : 'Disable profile', 'Delete',
  ];
  const choice = window.prompt(`Actions for "${profile.name}":\n${actions.map((a, i) => `${i + 1}. ${a}`).join('\n')}\n\nEnter a number (or Cancel):`);
  if (choice === null) return;
  const idx = Number(choice) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= actions.length) { toast('Unknown action.'); return; }
  const action = actions[idx];
  try {
    let res;
    switch (action) {
      case 'Edit': openDialog(profile); return;
      case 'Gmail Accounts': openDialog(profile); switchTab('gmail'); return;
      case 'Check Proxy': {
        res = await window.apex.proxy.check(profile.proxy);
        toast(res.ok ? `Proxy check: ${JSON.stringify(res.data)}` : `Proxy check failed: ${res.error}`);
        return;
      }
      case 'Clone Profile':
        res = await window.apex.profiles.clone(profile.id);
        toast(res.ok ? 'Profile cloned.' : res.error); break;
      case 'Launch Browser':
        await startProfile(profile); // toasts its own result; do not re-toast below
        res = null;
        break;
      case 'Launch Options': toast('Launch Options are not implemented in this app-shell build.'); return;
      case 'Browser Management': toast('Browser Management is not implemented in this app-shell build.'); return;
      case 'Extensions': toast('Extensions are managed under Browser Assets.'); showView('assets'); return;
      case 'Backup & Recovery': toast('Backup & Recovery is not implemented in this app-shell build.'); return;
      case 'Move to Group': {
        const group = window.prompt('Move to group:', profile.group || 'Default');
        if (group === null) return;
        res = await window.apex.profiles.moveToGroup(profile.id, group);
        toast(res.ok ? `Moved to “${group}”.` : res.error); break;
      }
      case 'Add tag': {
        const tag = window.prompt('Add tag:');
        if (!tag) return;
        const tags = [...new Set([...(profile.tags || []), tag.trim()])];
        res = await window.apex.profiles.update(profile.id, { tags });
        toast(res.ok ? 'Tag added.' : res.error); break;
      }
      case 'Pin to Top':
        res = await window.apex.profiles.update(profile.id, { pinned: !profile.pinned });
        toast(res.ok ? (profile.pinned ? 'Unpinned.' : 'Pinned to top.') : res.error); break;
      case 'Disable profile': case 'Enable profile':
        res = await window.apex.profiles.disable(profile.id, !profile.disabled);
        toast(res.ok ? (profile.disabled ? 'Profile enabled.' : 'Profile disabled.') : res.error); break;
      case 'Delete':
        if (!window.confirm(`Delete profile "${profile.name}"? This cannot be undone.`)) return;
        res = await window.apex.profiles.delete(profile.id);
        toast(res.ok ? 'Profile deleted.' : res.error); break;
      default: return;
    }
    if (res && !res.ok) toast(res.error);
    await refresh();
  } catch (e) { toast(e.message); }
}

// --- Wiring -----------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  const savedTheme = localStorage.getItem('apex-theme');
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;

  $('#theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('apex-theme', next);
  });

  $$('.nav-item').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  $('#new-profile-btn').addEventListener('click', () => openDialog(null));
  $('#search-input').addEventListener('input', renderTable);
  $('#filter-select').addEventListener('change', renderTable);
  $('#upgrade-btn').addEventListener('click', () => toast('Upgrade is handled by the Admin / licensing module — not part of this app-shell build.'));
  $$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  $('#dialog-cancel').addEventListener('click', () => $('#profile-dialog').close());

  $('#check-proxy-btn').addEventListener('click', async () => {
    const data = readForm();
    const res = await window.apex.proxy.check(data.proxy);
    $('#check-proxy-result').textContent = res.ok ? `OK: ${JSON.stringify(res.data)}` : `Failed: ${res.error}`;
  });

  $('#gmail-add-btn').addEventListener('click', addGmailFromDialog);
  $('#gmail-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-gmail-action]');
    if (!btn) return;
    const row = e.target.closest('.gmail-row');
    if (!row) return;
    await gmailRowAction(btn.dataset.gmailAction, row.dataset.gmailId);
  });

  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = readForm();
    const res = editingId
      ? await window.apex.profiles.update(editingId, data)
      : await window.apex.profiles.create(data);
    if (!res.ok) { toast(res.error || 'Could not save profile.'); return; }
    $('#profile-dialog').close();
    toast(editingId ? 'Profile updated.' : 'Profile created.');
    await refresh();
  });

  $('#profile-tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const row = e.target.closest('tr[data-id]');
    if (!row) return;
    const profile = profiles.find((p) => p.id === row.dataset.id);
    if (!profile) return;
    const action = btn.dataset.action;
    if (action === 'start') {
      await startProfile(profile);
      await refresh();
    } else if (action === 'stop') {
      const res = await window.apex.profiles.stop(profile.id);
      toast(res.ok ? 'Browser stopped.' : (res.error || 'Stop failed.'));
      await refresh();
    } else if (action === 'menu') {
      await rowMenu(profile);
    }
  });

  if (window.apex && window.apex.shell && window.apex.shell.onProfileStatus) {
    window.apex.shell.onProfileStatus(() => refresh());
  }

  refresh();
});
