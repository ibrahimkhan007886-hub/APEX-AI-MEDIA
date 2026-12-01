'use strict';

// ---------------------------------------------------------------------------
// proxy-ui.js — Apex Browser V1 (agent b: Proxy + Kill-Switch)
//
// Renderer-side proxy panel. Original Apex UI — no copied text.
// Runs in the Electron renderer (plain DOM, no Node APIs here).
//
// renderProxyPanel(container, profile, callbacks)
//   container : DOM element to render into (emptied first).
//   profile   : profile object; its .proxy field pre-fills the form
//               ({ protocol, host, port, username, password, rotating,
//                  provider, mode }). Missing profile = blank defaults.
//   callbacks : optional { onCheck(proxy) -> result|Promise<result>,
//                          onCopy(proxyString),
//                          onSave(proxy),
//                          onFreeProxyToggle(enabled) }
//               onCheck's result is { connected, ip, country, timezone,
//               pingMs, error } — the shape from src/proxy-check.js.
//               If onCheck is absent, Check shows a "not wired up" note
//               instead of pretending to check.
//
// Placeholders only in this file: 203.0.113.10 is a TEST-NET
// documentation address (RFC 5737), "proxyuser" / "placeholder-pass"
// stand in for real credentials — never paste real ones here.
// ---------------------------------------------------------------------------

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.ApexProxyUI = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {

  var PROTOCOLS = ['HTTP', 'HTTPS', 'SOCKS5'];

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function setText(node, text) {
    node.textContent = text == null ? '' : String(text);
  }

  // Parse "host:port:user:pass" typed into the single proxy field.
  // Returns null when the text is not yet a complete proxy string.
  function splitProxyInput(value) {
    var s = String(value || '').trim()
      .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
      .replace(/\/.*$/, '');
    var parts = s.split(':');
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return {
      host: parts[0],
      port: parts[1],
      username: parts.length >= 3 ? parts[2] : '',
      password: parts.length >= 4 ? parts.slice(3).join(':') : '',
    };
  }

  function buildProxyString(p) {
    if (!p || !p.host || !p.port) return '';
    if (p.username) return p.host + ':' + p.port + ':' + p.username + ':' + (p.password || '');
    return p.host + ':' + p.port;
  }

  function renderProxyPanel(container, profile, callbacks) {
    if (!container || typeof document === 'undefined') {
      throw new Error('renderProxyPanel requires a container element.');
    }
    callbacks = callbacks || {};
    var proxy = (profile && profile.proxy) || {};
    var initialProtocol = String(proxy.protocol || 'HTTP').toUpperCase();
    if (PROTOCOLS.indexOf(initialProtocol) === -1) initialProtocol = 'HTTP';

    container.innerHTML = '';
    var root = el('div', 'apex-proxy-panel');
    container.appendChild(root);

    // ---- Tabs -----------------------------------------------------------
    var tabs = ['Proxy Library', 'Custom proxy', 'Free proxy', 'Buy proxy'];
    var tabBar = el('div', 'apex-proxy-tabs');
    var panels = {};
    root.appendChild(tabBar);

    var activeTab = 'Custom proxy';
    if (proxy.mode === 'library') activeTab = 'Proxy Library';
    else if (proxy.mode === 'free') activeTab = 'Free proxy';

    function showTab(name) {
      activeTab = name;
      var buttons = tabBar.querySelectorAll('[data-tab]');
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].classList.toggle('active', buttons[i].getAttribute('data-tab') === name);
        buttons[i].setAttribute('aria-selected', buttons[i].getAttribute('data-tab') === name ? 'true' : 'false');
      }
      Object.keys(panels).forEach(function (key) {
        panels[key].style.display = key === name ? '' : 'none';
      });
    }

    tabs.forEach(function (name) {
      var btn = el('button', 'apex-proxy-tab' + (name === activeTab ? ' active' : ''), name);
      btn.type = 'button';
      btn.setAttribute('data-tab', name);
      btn.setAttribute('aria-selected', name === activeTab ? 'true' : 'false');
      btn.addEventListener('click', function () { showTab(name); });
      tabBar.appendChild(btn);
    });

    // ---- Shared result area (used by the Custom tab) --------------------
    var resultBox = el('div', 'apex-proxy-result');
    resultBox.style.display = 'none';

    function showResult(result) {
      resultBox.innerHTML = '';
      resultBox.style.display = '';
      if (!result) return;
      if (result.connected) {
        resultBox.classList.remove('failed');
        resultBox.classList.add('connected');
        resultBox.appendChild(el('div', 'apex-proxy-result-title', 'Connected'));
        var rows = [
          ['IP', result.ip],
          ['Country', result.country],
          ['Timezone', result.timezone],
          ['Ping', result.pingMs != null ? result.pingMs + ' ms' : null],
        ];
        rows.forEach(function (row) {
          if (row[1] == null) return;
          var line = el('div', 'apex-proxy-result-row');
          line.appendChild(el('span', 'apex-proxy-result-label', row[0] + ': '));
          line.appendChild(el('span', 'apex-proxy-result-value', String(row[1])));
          resultBox.appendChild(line);
        });
      } else {
        resultBox.classList.remove('connected');
        resultBox.classList.add('failed');
        resultBox.appendChild(el('div', 'apex-proxy-result-title', 'Failed'));
        resultBox.appendChild(el('div', 'apex-proxy-result-error',
          result.error || 'Proxy check failed.'));
      }
    }

    // ---- Current proxy state (read by Check / Copy / Save) --------------
    var state = {
      protocol: initialProtocol,
      host: String(proxy.host || ''),
      port: proxy.port != null ? String(proxy.port) : '',
      username: String(proxy.username || ''),
      password: String(proxy.password || ''),
      rotating: Boolean(proxy.rotating),
      provider: String(proxy.provider || 'Main provider'),
    };

    function currentProxyObject() {
      return {
        protocol: state.protocol,
        host: state.host,
        port: Number(state.port) || 0,
        username: state.username,
        password: state.password,
        rotating: state.rotating,
        provider: state.provider,
      };
    }

    // ---- Tab: Proxy Library ---------------------------------------------
    var libraryPanel = el('div', 'apex-proxy-tab-panel');
    libraryPanel.appendChild(el('p', 'apex-proxy-note',
      'Saved proxies for this profile live here. Add one from Custom proxy first.'));
    var libraryList = el('div', 'apex-proxy-library-list');
    var saved = Array.isArray(profile && profile.savedProxies) ? profile.savedProxies : [];
    if (saved.length === 0) {
      libraryList.appendChild(el('p', 'apex-proxy-empty', 'No saved proxies yet.'));
    } else {
      saved.forEach(function (item) {
        var row = el('div', 'apex-proxy-library-row');
        row.appendChild(el('span', '', (item.host || '') + ':' + (item.port || '')));
        libraryList.appendChild(row);
      });
    }
    libraryPanel.appendChild(libraryList);
    panels['Proxy Library'] = libraryPanel;
    root.appendChild(libraryPanel);

    // ---- Tab: Custom proxy ----------------------------------------------
    var customPanel = el('div', 'apex-proxy-tab-panel');

    function field(labelText, inputNode, hint) {
      var wrap = el('label', 'apex-proxy-field');
      wrap.appendChild(el('span', 'apex-proxy-label', labelText));
      wrap.appendChild(inputNode);
      if (hint) wrap.appendChild(el('span', 'apex-proxy-hint', hint));
      return wrap;
    }

    // Connection type
    var typeSelect = el('select', 'apex-proxy-input');
    PROTOCOLS.forEach(function (p) {
      var opt = el('option', '', p);
      opt.value = p;
      if (p === state.protocol) opt.selected = true;
      typeSelect.appendChild(opt);
    });
    typeSelect.addEventListener('change', function () { state.protocol = typeSelect.value; });
    customPanel.appendChild(field('Connection type', typeSelect));

    // Single proxy input — auto-splits into username / password below.
    var proxyInput = el('input', 'apex-proxy-input');
    proxyInput.type = 'text';
    proxyInput.placeholder = '203.0.113.10:1080:username:password';
    proxyInput.autocomplete = 'off';
    proxyInput.spellcheck = false;
    proxyInput.value = buildProxyString({
      host: state.host, port: state.port,
      username: state.username, password: state.password,
    });
    var userInput = el('input', 'apex-proxy-input');
    userInput.type = 'text';
    userInput.placeholder = 'proxyuser';
    userInput.autocomplete = 'off';
    userInput.value = state.username;
    var passInput = el('input', 'apex-proxy-input');
    passInput.type = 'password';
    passInput.placeholder = 'placeholder-pass';
    passInput.autocomplete = 'off';
    passInput.value = state.password;

    proxyInput.addEventListener('input', function () {
      var parsed = splitProxyInput(proxyInput.value);
      if (!parsed) return;
      state.host = parsed.host;
      state.port = parsed.port;
      state.username = parsed.username;
      state.password = parsed.password;
      userInput.value = parsed.username;
      passInput.value = parsed.password;
    });
    userInput.addEventListener('input', function () {
      state.username = userInput.value;
      proxyInput.value = buildProxyString({
        host: state.host, port: state.port,
        username: state.username, password: state.password,
      });
    });
    passInput.addEventListener('input', function () {
      state.password = passInput.value;
      proxyInput.value = buildProxyString({
        host: state.host, port: state.port,
        username: state.username, password: state.password,
      });
    });
    customPanel.appendChild(field('Proxy', proxyInput,
      'One line: host:port or host:port:username:password — the username and password fill in below automatically.'));
    customPanel.appendChild(field('Proxy username', userInput));
    customPanel.appendChild(field('Proxy password', passInput));

    // Rotating proxy toggle
    var rotatingWrap = el('label', 'apex-proxy-toggle-row');
    var rotatingInput = el('input', 'apex-proxy-toggle');
    rotatingInput.type = 'checkbox';
    rotatingInput.checked = state.rotating;
    rotatingInput.addEventListener('change', function () { state.rotating = rotatingInput.checked; });
    rotatingWrap.appendChild(rotatingInput);
    rotatingWrap.appendChild(el('span', '', 'Rotating proxy'));
    customPanel.appendChild(rotatingWrap);

    // Proxy information provider
    var providerSelect = el('select', 'apex-proxy-input');
    ['Main provider', 'Built-in lookup'].forEach(function (name) {
      var opt = el('option', '', name);
      opt.value = name;
      if (name === state.provider) opt.selected = true;
      providerSelect.appendChild(opt);
    });
    providerSelect.addEventListener('change', function () { state.provider = providerSelect.value; });
    customPanel.appendChild(field('Proxy information provider', providerSelect));

    // Check + Copy buttons
    var actions = el('div', 'apex-proxy-actions');
    var checkBtn = el('button', 'apex-proxy-btn apex-proxy-btn-primary', 'Check');
    checkBtn.type = 'button';
    var copyBtn = el('button', 'apex-proxy-btn', 'Copy');
    copyBtn.type = 'button';
    var copyNote = el('span', 'apex-proxy-note');
    actions.appendChild(checkBtn);
    actions.appendChild(copyBtn);
    actions.appendChild(copyNote);
    customPanel.appendChild(actions);
    customPanel.appendChild(resultBox);

    checkBtn.addEventListener('click', function () {
      setText(copyNote, '');
      var proxyObj = currentProxyObject();
      if (typeof callbacks.onCheck !== 'function') {
        showResult({ connected: false, error: 'Proxy check is not wired up yet.' });
        return;
      }
      checkBtn.disabled = true;
      setText(checkBtn, 'Checking…');
      var out;
      try {
        out = callbacks.onCheck(proxyObj);
      } catch (err) {
        checkBtn.disabled = false;
        setText(checkBtn, 'Check');
        showResult({ connected: false, error: err && err.message ? err.message : 'Proxy check failed.' });
        return;
      }
      Promise.resolve(out).then(function (result) {
        checkBtn.disabled = false;
        setText(checkBtn, 'Check');
        showResult(result || { connected: false, error: 'Proxy check returned no result.' });
      }).catch(function (err) {
        checkBtn.disabled = false;
        setText(checkBtn, 'Check');
        showResult({ connected: false, error: err && err.message ? err.message : 'Proxy check failed.' });
      });
    });

    copyBtn.addEventListener('click', function () {
      var text = buildProxyString({
        host: state.host, port: state.port,
        username: state.username, password: state.password,
      });
      if (typeof callbacks.onCopy === 'function') callbacks.onCopy(text);
      function done() { setText(copyNote, 'Copied'); }
      if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { setText(copyNote, 'Copy failed — select and copy manually.'); });
      } else {
        setText(copyNote, 'Clipboard unavailable — select and copy manually.');
      }
    });

    panels['Custom proxy'] = customPanel;
    root.appendChild(customPanel);

    // ---- Tab: Free proxy -------------------------------------------------
    var freePanel = el('div', 'apex-proxy-tab-panel');
    var freeWrap = el('label', 'apex-proxy-toggle-row');
    var freeToggle = el('input', 'apex-proxy-toggle');
    freeToggle.type = 'checkbox';
    freeToggle.checked = proxy.mode === 'free';
    freeToggle.addEventListener('change', function () {
      if (typeof callbacks.onFreeProxyToggle === 'function') callbacks.onFreeProxyToggle(freeToggle.checked);
    });
    freeWrap.appendChild(freeToggle);
    freeWrap.appendChild(el('span', '', 'Use built-in free proxy list'));
    freePanel.appendChild(freeWrap);
    freePanel.appendChild(el('p', 'apex-proxy-warning',
      'Free proxies are slow and less safe — use your own USA proxy for Facebook/Instagram/YouTube. Paid upgrade coming later.'));
    panels['Free proxy'] = freePanel;
    root.appendChild(freePanel);

    // ---- Tab: Buy proxy (placeholder) ------------------------------------
    var buyPanel = el('div', 'apex-proxy-tab-panel');
    buyPanel.appendChild(el('p', 'apex-proxy-note',
      'Proxy purchase is not available in this version yet.'));
    var buyBtn = el('button', 'apex-proxy-btn', 'Coming soon');
    buyBtn.type = 'button';
    buyBtn.disabled = true;
    buyPanel.appendChild(buyBtn);
    panels['Buy proxy'] = buyPanel;
    root.appendChild(buyPanel);

    showTab(activeTab);

    return {
      root: root,
      getProxy: currentProxyObject,
      showResult: showResult,
    };
  }

  return { renderProxyPanel: renderProxyPanel };
});
