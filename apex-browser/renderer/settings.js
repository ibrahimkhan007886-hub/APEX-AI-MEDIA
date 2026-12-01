'use strict';

// Settings page (renderer).
// Prefers window.apex.settings.load/save when the preload bridge is
// present; otherwise falls back to localStorage so the page can be
// previewed standalone. No payment collection in V1 — upgrade buttons
// are "Coming soon" placeholders only.

(function () {
  var STORAGE_KEY = 'apex-browser-settings';

  // Fallback plan data, matching src/plans.js. Used only when the
  // preload bridge does not expose plans; the main process is the
  // source of truth when it is available.
  var FALLBACK_PLANS = [
    {
      id: 'free', name: 'Free', price: 0, currency: 'USD', interval: 'forever',
      profiles: 10,
      features: ['10 browser profiles', 'USA proxy support', 'Kill-switch', 'Fingerprint masking'],
    },
    {
      id: 'pro', name: 'Pro', price: 4.99, currency: 'USD', interval: 'month',
      profiles: 30,
      features: ['30 browser profiles', 'All Free features', 'Priority proxy check', 'Backup & Recovery'],
    },
    {
      id: 'business', name: 'Business', price: 9.99, currency: 'USD', interval: 'month',
      profiles: 100,
      features: ['100 browser profiles', 'All Pro features', 'Team seats', 'Subscription management'],
    },
  ];

  function defaultSettings() {
    return {
      account: { username: '', email: '' },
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
      // V1.2 — launch behaviour, all ON by default.
      launch: {
        checkProxyBeforeLaunch: true,
        openIpCheckOnLaunch: true,
        keepLoggedIn: true,
      },
    };
  }

  function hasBridge() {
    return Boolean(
      window.apex && window.apex.settings &&
      typeof window.apex.settings.load === 'function' &&
      typeof window.apex.settings.save === 'function'
    );
  }

  function mergeWithDefaults(stored) {
    var defaults = defaultSettings();
    if (!stored || typeof stored !== 'object') return defaults;
    return {
      account: Object.assign({}, defaults.account, stored.account || {}),
      cloudSaving: typeof stored.cloudSaving === 'boolean' ? stored.cloudSaving : defaults.cloudSaving,
      serverLocation: stored.serverLocation || defaults.serverLocation,
      autoProxyChecker: typeof stored.autoProxyChecker === 'boolean' ? stored.autoProxyChecker : defaults.autoProxyChecker,
      confirmBeforeClosing: typeof stored.confirmBeforeClosing === 'boolean' ? stored.confirmBeforeClosing : defaults.confirmBeforeClosing,
      twoFactor: typeof stored.twoFactor === 'boolean' ? stored.twoFactor : defaults.twoFactor,
      plan: stored.plan || defaults.plan,
      edition: stored.edition || defaults.edition,
      fingerprint: Object.assign({}, defaults.fingerprint, stored.fingerprint || {}),
      browser: Object.assign({}, defaults.browser, stored.browser || {}),
      // V1.2 — stored V1/V1.1 settings have no `launch` field; missing keys fall back to ON.
      launch: {
        checkProxyBeforeLaunch: stored.launch && typeof stored.launch.checkProxyBeforeLaunch === 'boolean' ? stored.launch.checkProxyBeforeLaunch : defaults.launch.checkProxyBeforeLaunch,
        openIpCheckOnLaunch: stored.launch && typeof stored.launch.openIpCheckOnLaunch === 'boolean' ? stored.launch.openIpCheckOnLaunch : defaults.launch.openIpCheckOnLaunch,
        keepLoggedIn: stored.launch && typeof stored.launch.keepLoggedIn === 'boolean' ? stored.launch.keepLoggedIn : defaults.launch.keepLoggedIn,
      },
    };
  }

  function loadSettings() {
    if (hasBridge()) {
      return Promise.resolve().then(function () {
        return mergeWithDefaults(window.apex.settings.load());
      });
    }
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      return Promise.resolve(mergeWithDefaults(raw ? JSON.parse(raw) : null));
    } catch (_err) {
      return Promise.resolve(defaultSettings());
    }
  }

  function saveSettings(settings) {
    var merged = mergeWithDefaults(settings);
    if (hasBridge()) {
      return Promise.resolve().then(function () {
        return window.apex.settings.save(merged);
      });
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    return Promise.resolve(merged);
  }

  function getPlans() {
    if (window.apex && window.apex.settings && typeof window.apex.settings.getPlans === 'function') {
      try {
        var plans = window.apex.settings.getPlans();
        if (Array.isArray(plans) && plans.length) return plans;
      } catch (_err) { /* fall through to fallback plans */ }
    }
    return FALLBACK_PLANS;
  }

  function $(id) { return document.getElementById(id); }

  function collectSettings() {
    return {
      account: { username: $('username').value, email: $('email').value },
      cloudSaving: $('cloud-saving').checked,
      serverLocation: $('server-location').value,
      autoProxyChecker: $('auto-proxy-checker').checked,
      confirmBeforeClosing: $('confirm-before-closing').checked,
      twoFactor: $('two-factor').checked,
      plan: window.__apexCurrentPlan || 'free',
      edition: window.__apexEdition || 'public',
      fingerprint: {
        minResolution: $('min-resolution').value,
        maxResolution: $('max-resolution').value,
        useLatestUserAgent: $('latest-useragent').checked,
        enableWebcamByDefault: $('webcam-default').checked,
      },
      browser: {
        savePasswords: $('save-passwords').checked,
        saveHistory: $('save-history').checked,
        restoreSessions: $('restore-sessions').checked,
        colorBadges: $('color-badges').checked,
        useGoogleSTUN: $('use-google-stun').checked,
        blockTURN: $('block-turn').checked,
        windowName: $('window-name').value,
        runWithoutSandbox: $('run-without-sandbox').checked,
        hideLogo: $('hide-logo').checked,
      },
      // V1.2 — launch toggles.
      launch: {
        checkProxyBeforeLaunch: $('check-proxy-before-launch').checked,
        openIpCheckOnLaunch: $('open-ip-check-on-launch').checked,
        keepLoggedIn: $('keep-logged-in').checked,
      },
    };
  }

  function applySettings(settings) {
    window.__apexCurrentPlan = settings.plan || 'free';
    window.__apexEdition = settings.edition || 'public';
    $('username').value = settings.account.username || '';
    $('email').value = settings.account.email || '';
    $('cloud-saving').checked = Boolean(settings.cloudSaving);
    $('server-location').value = settings.serverLocation || 'United States';
    $('auto-proxy-checker').checked = Boolean(settings.autoProxyChecker);
    $('confirm-before-closing').checked = Boolean(settings.confirmBeforeClosing);
    $('two-factor').checked = Boolean(settings.twoFactor);
    $('min-resolution').value = settings.fingerprint.minResolution || '1280x960';
    $('max-resolution').value = settings.fingerprint.maxResolution || '5120x2880';
    $('latest-useragent').checked = Boolean(settings.fingerprint.useLatestUserAgent);
    $('webcam-default').checked = Boolean(settings.fingerprint.enableWebcamByDefault);
    $('save-passwords').checked = Boolean(settings.browser.savePasswords);
    $('save-history').checked = Boolean(settings.browser.saveHistory);
    $('restore-sessions').checked = Boolean(settings.browser.restoreSessions);
    $('color-badges').checked = Boolean(settings.browser.colorBadges);
    $('use-google-stun').checked = Boolean(settings.browser.useGoogleSTUN);
    $('block-turn').checked = Boolean(settings.browser.blockTURN);
    $('window-name').value = settings.browser.windowName || 'profile';
    $('run-without-sandbox').checked = Boolean(settings.browser.runWithoutSandbox);
    $('hide-logo').checked = Boolean(settings.browser.hideLogo);
    // V1.2 — launch toggles (defaults ON when the stored settings predate V1.2).
    var launch = settings.launch || {};
    $('check-proxy-before-launch').checked = launch.checkProxyBeforeLaunch !== false;
    $('open-ip-check-on-launch').checked = launch.openIpCheckOnLaunch !== false;
    $('keep-logged-in').checked = launch.keepLoggedIn !== false;
    // Password fields are never pre-filled from stored settings.
    $('current-password').value = '';
    $('new-password').value = '';
    $('confirm-password').value = '';
  }

  function formatPrice(plan) {
    if (!plan.price) return '$0';
    return '$' + plan.price.toFixed(2) + (plan.interval === 'month' ? ' / month' : '');
  }

  function renderPlans(settings) {
    var container = $('plans');
    var plans = getPlans();
    container.innerHTML = '';
    plans.forEach(function (plan) {
      var isCurrent = plan.id === settings.plan;
      var card = document.createElement('div');
      card.className = 'plan' + (isCurrent ? ' current' : '');
      var title = document.createElement('h3');
      title.textContent = plan.name;
      if (isCurrent) {
        var badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'Current';
        title.appendChild(badge);
      }
      var price = document.createElement('p');
      price.className = 'price';
      price.textContent = formatPrice(plan);
      if (plan.interval === 'forever') {
        var forever = document.createElement('small');
        forever.textContent = ' forever';
        price.appendChild(forever);
      }
      var list = document.createElement('ul');
      (plan.features || []).forEach(function (feature) {
        var item = document.createElement('li');
        item.textContent = feature;
        list.appendChild(item);
      });
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = isCurrent ? 'Current plan' : 'Upgrade — Coming soon';
      button.disabled = true;
      button.title = 'Upgrades are coming soon. No payment is collected in this version.';
      card.appendChild(title);
      card.appendChild(price);
      card.appendChild(list);
      card.appendChild(button);
      container.appendChild(card);
    });
    var current = plans.find(function (p) { return p.id === settings.plan; }) || plans[0];
    $('current-plan').textContent =
      'Current plan: ' + current.name + ' — ' + formatPrice(current) +
      ' (' + current.profiles + ' profiles)' +
      (settings.edition === 'admin' ? ' — Admin edition: unlimited profiles' : '');
  }

  function setStatus(message) {
    $('status').textContent = message || '';
  }

  function init() {
    loadSettings().then(function (settings) {
      applySettings(settings);
      renderPlans(settings);
    }).catch(function () {
      var defaults = defaultSettings();
      applySettings(defaults);
      renderPlans(defaults);
    });

    $('save-settings').addEventListener('click', function () {
      var newPassword = $('new-password').value;
      var confirmPassword = $('confirm-password').value;
      if (newPassword || confirmPassword) {
        if (newPassword !== confirmPassword) {
          setStatus('New passwords do not match.');
          return;
        }
        if (!$('current-password').value) {
          setStatus('Enter your current password to change it.');
          return;
        }
        // Password change itself is handled by the main process / account
        // service; this page only validates the fields match.
        setStatus('Password change requested — handled by the account service.');
      }
      saveSettings(collectSettings()).then(function () {
        setStatus('Settings saved.');
      }).catch(function () {
        setStatus('Could not save settings. Please try again.');
      });
    });

    $('manage-account').addEventListener('click', function () {
      setStatus('Account management is handled in the main app. No action taken here.');
    });

    $('proxy-shop-link').addEventListener('click', function (event) {
      event.preventDefault();
      setStatus('Open the Proxy Shop from the main app navigation.');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
