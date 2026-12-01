'use strict';

// ---------------------------------------------------------------------------
// error-page.js — Apex Browser V1.3 (blank-window fix)
//
// Pure Node module (no Electron imports) so it can be unit-tested in
// plain Node. Builds the in-window error page that replaces the old
// BLANK WHITE window whenever a launched profile tab fails to load
// (dead proxy, proxy auth rejected, network error, timeout, ...).
//
// The page is a single self-contained HTML string: inline CSS only, no
// external resources — it must render even when the proxy is dead and
// nothing else can load. The Retry button calls
// window.apexBrowser.retry() when that hook exists; the error page is
// shown inside a tab view whose preload does NOT expose apexBrowser,
// so the button otherwise navigates straight back to the failed URL
// (embedded in the page as APEX_RETRY_URL) — never a bare reload of
// the error page itself.
//
// Placeholders only: no real proxy credentials, Gmail addresses or
// passwords in this file. URLs / error text passed in are HTML-escaped
// before they reach the page.
// ---------------------------------------------------------------------------

// Reason keys -> plain Hinglish/English title + explanation shown on
// the page. Keys are the only values main.js needs to pass; any other
// string is treated as custom display text and shown as-is (escaped).
const ERROR_REASONS = {
  'proxy-failed': {
    title: 'Proxy kaam nahi kar rahi — check karo',
    detail: 'Proxy se connect nahi ho paya. Proxy host, port aur username/password check karo, phir Retry dabao.',
  },
  'proxy-auth-failed': {
    title: 'Proxy ne login reject kar diya',
    detail: 'Proxy ne username/password maanga aur login accept nahi hua. Profile me sahi proxy username/password save karo, phir Retry dabao.',
  },
  'proxy-auth-missing': {
    title: 'Proxy ko login chahiye — par save nahi hai',
    detail: 'Proxy ne username/password maanga, par is profile me koi proxy login save nahi hai. Profile settings me proxy username/password daalo, phir Retry dabao.',
  },
  'load-failed': {
    title: 'Page load nahi hua',
    detail: 'Ye page khul nahi paya. Internet ya proxy check karo, phir Retry dabao.',
  },
  'network-error': {
    title: 'Network error — page load nahi hua',
    detail: 'Network se connect nahi ho paya. Internet ya proxy check karo, phir Retry dabao.',
  },
  'timeout': {
    title: 'Page load hone me bahut time lag gaya',
    detail: 'Page ne time par jawab nahi diya. Proxy slow ya dead ho sakti hai — check karo, phir Retry dabao.',
  },
  'unknown': {
    title: 'Page load nahi hua',
    detail: 'Ye page khul nahi paya. Retry dabao — nahi khula to proxy check karo.',
  },
};

// Resolve a reason (key or free text) to { title, detail } for the page.
function getErrorReason(reason) {
  if (typeof reason === 'string' && ERROR_REASONS[reason]) {
    return { key: reason, ...ERROR_REASONS[reason] };
  }
  if (typeof reason === 'string' && reason.trim()) {
    return { key: 'custom', title: reason.trim(), detail: 'Retry dabao — nahi khula to proxy check karo.' };
  }
  return { key: 'unknown', ...ERROR_REASONS.unknown };
}

// Escape user-controlled text (URL, error description) for HTML.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Format the proxy-check result block (IP / Country / Ping). Returns ''
// when there is no check result to show.
function proxyCheckHtml(proxyCheck) {
  if (!proxyCheck || typeof proxyCheck !== 'object') return '';
  const rows = [];
  const add = (label, value) => {
    if (value === null || value === undefined || value === '') return;
    rows.push(`<div class="row"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`);
  };
  if (proxyCheck.connected === true) {
    add('Proxy check', 'Connected ✓');
  } else if (proxyCheck.connected === false) {
    add('Proxy check', 'Failed ✗');
  }
  add('IP', proxyCheck.ip);
  add('Country', proxyCheck.country);
  if (typeof proxyCheck.pingMs === 'number') add('Ping', `${proxyCheck.pingMs} ms`);
  if (proxyCheck.error) add('Proxy error', proxyCheck.error);
  if (!rows.length) return '';
  return `<div class="proxy"><h2>Proxy check result</h2>${rows.join('')}</div>`;
}

// Build the full error page HTML.
//
//   buildErrorPage({
//     url,               // URL that failed to load (shown on the page)
//     reason,            // ERROR_REASONS key ('proxy-failed', ...), or
//                        // free display text — defaults to 'load-failed'
//     errorCode,         // e.g. 'ERR_PROXY_CONNECTION_FAILED' (optional)
//     errorDescription,  // Chromium's description, if any (optional)
//     proxyCheck,        // { connected, ip, country, pingMs, error }
//                        // from the check-before-launch gate (optional)
//   })
// Returns a complete HTML document string. Never returns ''.
function buildErrorPage(input) {
  const opts = input && typeof input === 'object' ? input : {};
  const reason = getErrorReason(opts.reason || 'load-failed');
  const url = typeof opts.url === 'string' && opts.url ? opts.url : '';
  const errorCode = typeof opts.errorCode === 'string' && opts.errorCode ? opts.errorCode : '';
  const errorDescription = typeof opts.errorDescription === 'string' && opts.errorDescription
    ? opts.errorDescription
    : '';

  const codeLine = errorCode || errorDescription
    ? `<p class="code">${escapeHtml([errorCode, errorDescription].filter(Boolean).join(' — '))}</p>`
    : '';
  // Failed URL as a safe JS string for the Retry button (JSON-escaped,
  // with '<' neutralised so a URL can never break out of the <script>).
  const retryUrlJs = JSON.stringify(url).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Apex Browser — Page load nahi hua</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #101418; color: #e8eaed; font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; padding: 24px; }
  .card { max-width: 560px; width: 100%; background: #1a1f24; border: 1px solid #2c343c;
    border-radius: 12px; padding: 28px 30px; }
  h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.3; }
  p { margin: 0 0 12px; font-size: 15px; line-height: 1.55; color: #c8cdd3; }
  .url { word-break: break-all; font-size: 13px; color: #9aa4ad; }
  .code { font-size: 13px; color: #9aa4ad; font-family: Consolas, monospace; word-break: break-word; }
  button { margin-top: 8px; padding: 11px 26px; font-size: 15px; font-weight: 600; cursor: pointer;
    color: #fff; background: #1a73e8; border: none; border-radius: 8px; }
  button:hover { background: #1765cc; }
  .proxy { margin-top: 20px; padding-top: 16px; border-top: 1px solid #2c343c; }
  .proxy h2 { margin: 0 0 10px; font-size: 14px; color: #9aa4ad; text-transform: uppercase; letter-spacing: 0.05em; }
  .row { display: flex; justify-content: space-between; gap: 16px; padding: 4px 0; font-size: 14px; }
  .label { color: #9aa4ad; }
  .value { text-align: right; word-break: break-all; }
  .hint { margin-top: 16px; font-size: 13px; color: #9aa4ad; }
</style>
</head>
<body>
<div class="card">
  <h1>${escapeHtml(reason.title)}</h1>
  <p>${escapeHtml(reason.detail)}</p>
  ${url ? `<p class="url">Failed URL: ${escapeHtml(url)}</p>` : ''}
  ${codeLine}
  <script>var APEX_RETRY_URL = ${retryUrlJs};</script>
  <button type="button" onclick="try { var p = (window.apexBrowser &amp;&amp; typeof window.apexBrowser.retry === 'function') ? window.apexBrowser.retry() : null; if (p &amp;&amp; typeof p.catch === 'function') { p.catch(function(){ if (window.APEX_RETRY_URL) { window.location.href = window.APEX_RETRY_URL; } else { window.location.reload(); } }); } else if (!p) { if (window.APEX_RETRY_URL) { window.location.href = window.APEX_RETRY_URL; } else { window.location.reload(); } } } catch (e) { if (window.APEX_RETRY_URL) { window.location.href = window.APEX_RETRY_URL; } else { window.location.reload(); } }">Retry</button>
  ${proxyCheckHtml(opts.proxyCheck)}
  <p class="hint">Tip: proxy theek hai ya nahi, ye Apex Browser ke main window me profile par "Check Proxy" se bhi dekh sakte ho.</p>
</div>
</body>
</html>`;
}

module.exports = { buildErrorPage, ERROR_REASONS, getErrorReason, escapeHtml };
