'use strict';

/**
 * Apex Browser V1 — Fingerprint Inject (renderer / preload side)
 *
 * Builds the JavaScript string that is executed inside a launched profile
 * browser (via Electron webPreferences.preload, or via
 * webContents.executeJavaScript on DOM ready) to make the page see the
 * generated fingerprint instead of the real machine.
 *
 * Noise is deliberately SUBTLE (a few LSBs on a small fraction of pixels /
 * audio samples) so YouTube / Facebook rendering is not visibly affected.
 * No real proxy IPs, passwords or user emails are used here.
 */

const WEBRTC_POLICIES = ['altered', 'real', 'disabled', 'only-proxy'];

/**
 * Validate / normalise a WebRTC policy value.
 * @param {string} value
 * @returns {string} one of 'altered' | 'real' | 'disabled' | 'only-proxy'
 */
function normaliseWebRTCPolicy(value) {
  if (WEBRTC_POLICIES.includes(value)) return value;
  return 'altered';
}

/**
 * Return the WebRTC policy for a fingerprint.
 *
 * - 'altered' (default): WebRTC stays on, but the public IP it reports is
 *   replaced with the proxy IP, so the real IP is not leaked. Note: this
 *   "leaks" the proxy IP as the public IP — that is the intended behaviour
 *   (the proxy IP is the one the site is supposed to see).
 * - 'real': WebRTC untouched; real local/public IPs may leak. Not recommended
 *   when a proxy is in use.
 * - 'disabled': WebRTC is turned off entirely (strongest leak protection,
 *   but breaks voice/video calls and some realtime features).
 * - 'only-proxy': WebRTC is forced to try the proxy first / proxy-only
 *   candidates, so traffic does not fall back to a direct connection.
 *
 * @param {object|string} fingerprint Fingerprint object from
 *   generateFingerprint(), or a policy string such as 'altered'.
 * @returns {'altered'|'real'|'disabled'|'only-proxy'}
 */
function getWebRTCPolicy(fingerprint) {
  if (typeof fingerprint === 'string') {
    return normaliseWebRTCPolicy(fingerprint);
  }
  if (fingerprint && typeof fingerprint.webrtc === 'string') {
    return normaliseWebRTCPolicy(fingerprint.webrtc);
  }
  return 'altered';
}

/**
 * Build the inject script for a fingerprint.
 *
 * Overrides (all via Object.defineProperty / prototype patching, applied
 * before page scripts run when used as a preload):
 * - navigator.userAgent / platform / languages / hardwareConcurrency /
 *   deviceMemory
 * - screen width / height (and availWidth / availHeight)
 * - Canvas 2D: getImageData / toDataURL with seeded, subtle per-pixel noise
 * - WebGL: getParameter for UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL
 * - AudioContext: getChannelData / AnalyserNode frequency data with subtle noise
 * - Intl.DateTimeFormat: timezone forced to the fingerprint timezone
 *
 * @param {object} fingerprint Fingerprint from generateFingerprint().
 * @returns {string} Non-empty JS string to execute in the page context.
 */
function getInjectScript(fingerprint) {
  if (!fingerprint || typeof fingerprint !== 'object') {
    throw new TypeError('getInjectScript: fingerprint object required');
  }

  const fp = {
    userAgent: fingerprint.userAgent || '',
    platform: fingerprint.platform || 'Win32',
    languages: Array.isArray(fingerprint.languages) ? fingerprint.languages : ['en-US', 'en'],
    hardwareConcurrency: fingerprint.hardwareConcurrency || 8,
    deviceMemory: fingerprint.deviceMemory || 8,
    screenWidth: fingerprint.screen && fingerprint.screen.width ? fingerprint.screen.width : 1920,
    screenHeight: fingerprint.screen && fingerprint.screen.height ? fingerprint.screen.height : 1080,
    canvasSeed: typeof fingerprint.canvasSeed === 'number' ? fingerprint.canvasSeed : 0,
    audioSeed: typeof fingerprint.audioSeed === 'number' ? fingerprint.audioSeed : 0,
    webglVendor: fingerprint.webglVendor || 'Google Inc. (Intel)',
    webglRenderer: fingerprint.webglRenderer || 'ANGLE (Intel, Intel(R) UHD Graphics 620, OpenGL 4.5)',
    timezone: fingerprint.timezone || 'America/New_York',
    webrtc: normaliseWebRTCPolicy(fingerprint.webrtc),
  };

  // JSON-encode once on the main-process side so the injected string is
  // safe to embed (no template-injection from fingerprint values).
  const fpJson = JSON.stringify(fp);

  return `(function () {
  'use strict';
  var FP = ${fpJson};

  // Seeded PRNG (mulberry32) — deterministic per profile, used only for
  // the tiny noise values so the same profile is stable across page loads.
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var canvasRand = mulberry32(FP.canvasSeed);
  var audioRand = mulberry32(FP.audioSeed);

  function defineGetter(obj, prop, value) {
    try {
      Object.defineProperty(obj, prop, {
        configurable: true,
        enumerable: true,
        get: function () { return value; },
      });
    } catch (e) { /* read-only host object on some pages — leave as-is */ }
  }

  // ---- navigator ----
  try {
    defineGetter(window.navigator, 'userAgent', FP.userAgent);
    defineGetter(window.navigator, 'platform', FP.platform);
    defineGetter(window.navigator, 'languages', FP.languages.slice());
    defineGetter(window.navigator, 'language', FP.languages[0]);
    defineGetter(window.navigator, 'hardwareConcurrency', FP.hardwareConcurrency);
    defineGetter(window.navigator, 'deviceMemory', FP.deviceMemory);
    // Keep webdriver hidden so automation is not trivially detectable.
    defineGetter(window.navigator, 'webdriver', false);
  } catch (e) {}

  // ---- screen ----
  try {
    defineGetter(window.screen, 'width', FP.screenWidth);
    defineGetter(window.screen, 'height', FP.screenHeight);
    defineGetter(window.screen, 'availWidth', FP.screenWidth);
    defineGetter(window.screen, 'availHeight', FP.screenHeight);
    defineGetter(window.screen, 'colorDepth', 24);
    defineGetter(window.screen, 'pixelDepth', 24);
  } catch (e) {}

  // ---- Canvas 2D: subtle seeded noise ----
  // Noise is +/-1 on a small fraction (~0.5%) of pixels only. This keeps
  // YouTube / Facebook rendering visually identical while making the
  // canvas fingerprint differ from the real hardware value.
  try {
    var origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (sx, sy, sw, sh) {
      var imageData = origGetImageData.apply(this, arguments);
      var data = imageData.data;
      for (var i = 0; i < data.length; i += 4) {
        if (canvasRand() < 0.005) {
          var delta = canvasRand() < 0.5 ? -1 : 1;
          data[i] = Math.max(0, Math.min(255, data[i] + delta));
        }
      }
      return imageData;
    };

    var origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function () {
      // Route through getImageData noise by re-rendering onto a temp canvas.
      try {
        var tmp = document.createElement('canvas');
        tmp.width = this.width;
        tmp.height = this.height;
        var ctx = tmp.getContext('2d');
        if (ctx && this.width > 0 && this.height > 0) {
          ctx.drawImage(this, 0, 0);
          var img = ctx.getImageData(0, 0, tmp.width, tmp.height);
          ctx.putImageData(img, 0, 0);
          return origToDataURL.apply(tmp, arguments);
        }
      } catch (e) {}
      return origToDataURL.apply(this, arguments);
    };
  } catch (e) {}

  // ---- WebGL: spoof vendor / renderer ----
  try {
    var UNMASKED_VENDOR_WEBGL = 0x9245;
    var UNMASKED_RENDERER_WEBGL = 0x9246;
    var origGetParameter = WebGLRenderingContext.prototype.getParameter;
    function patchWebGL(proto) {
      if (!proto || !proto.getParameter) return;
      var orig = proto.getParameter;
      proto.getParameter = function (param) {
        if (param === UNMASKED_VENDOR_WEBGL) return FP.webglVendor;
        if (param === UNMASKED_RENDERER_WEBGL) return FP.webglRenderer;
        return orig.apply(this, arguments);
      };
    }
    patchWebGL(WebGLRenderingContext.prototype);
    if (typeof WebGL2RenderingContext !== 'undefined') {
      patchWebGL(WebGL2RenderingContext.prototype);
    }
    // Also cover getExtension('WEBGL_debug_renderer_info') consumers.
    var origGetExtension = WebGLRenderingContext.prototype.getExtension;
    WebGLRenderingContext.prototype.getExtension = function (name) {
      if (name === 'WEBGL_debug_renderer_info') {
        return {
          UNMASKED_VENDOR_WEBGL: UNMASKED_VENDOR_WEBGL,
          UNMASKED_RENDERER_WEBGL: UNMASKED_RENDERER_WEBGL,
        };
      }
      return origGetExtension.apply(this, arguments);
    };
  } catch (e) {}

  // ---- AudioContext: subtle noise on channel / analyser data ----
  try {
    if (typeof AudioBuffer !== 'undefined' && AudioBuffer.prototype.getChannelData) {
      var origGetChannelData = AudioBuffer.prototype.getChannelData;
      AudioBuffer.prototype.getChannelData = function () {
        var data = origGetChannelData.apply(this, arguments);
        for (var i = 0; i < data.length; i += 997) {
          data[i] += (audioRand() - 0.5) * 0.0002;
        }
        return data;
      };
    }
    if (typeof AnalyserNode !== 'undefined' && AnalyserNode.prototype.getFloatFrequencyData) {
      var origFreq = AnalyserNode.prototype.getFloatFrequencyData;
      AnalyserNode.prototype.getFloatFrequencyData = function (array) {
        var out = origFreq.apply(this, arguments);
        for (var i = 0; i < array.length; i++) {
          array[i] += (audioRand() - 0.5) * 0.01;
        }
        return out;
      };
    }
  } catch (e) {}

  // ---- Intl.DateTimeFormat: force fingerprint timezone ----
  try {
    var OrigDTF = Intl.DateTimeFormat;
    function PatchedDTF() {
      var args = Array.prototype.slice.call(arguments);
      var locales = args[0];
      var options = args[1] ? Object.assign({}, args[1]) : {};
      if (!options.timeZone) options.timeZone = FP.timezone;
      return new OrigDTF(locales, options);
    }
    PatchedDTF.prototype = OrigDTF.prototype;
    PatchedDTF.supportedLocalesOf = OrigDTF.supportedLocalesOf.bind(OrigDTF);
    Intl.DateTimeFormat = PatchedDTF;
    var origResolved = OrigDTF.prototype.resolvedOptions;
    OrigDTF.prototype.resolvedOptions = function () {
      var opts = origResolved.call(this);
      opts.timeZone = FP.timezone;
      return opts;
    };
  } catch (e) {}

  // ---- WebRTC policy marker ----
  // The actual WebRTC handling (altered / disabled / only-proxy) is enforced
  // by the main process (e.g. session / webRequest / RTCPeerConnection
  // config in the BrowserWindow). The marker below lets page-level code and
  // the main process agree on the chosen policy.
  window.__APEX_WEBRTC_POLICY__ = FP.webrtc;
  window.__APEX_FINGERPRINT__ = {
    timezone: FP.timezone,
    screen: { width: FP.screenWidth, height: FP.screenHeight },
    webglVendor: FP.webglVendor,
    webglRenderer: FP.webglRenderer,
  };
})();`;
}

/**
 * Return a preload-file snippet for Electron webPreferences.preload use.
 *
 * The returned string is the full contents to write into the generated
 * preload file for a profile window. It runs the inject script in the
 * preload context (before page scripts) and exposes the fingerprint on
 * window.__APEX_FINGERPRINT__.
 *
 * Main-process usage:
 *   const fs = require('fs');
 *   const path = require('path');
 *   const preloadPath = path.join(profileDir, 'preload.js');
 *   fs.writeFileSync(preloadPath, getPreloadSnippet(fingerprint));
 *   new BrowserWindow({ webPreferences: { preload: preloadPath, ... } });
 *
 * @param {object} fingerprint Fingerprint from generateFingerprint().
 * @returns {string} Preload file contents.
 */
function getPreloadSnippet(fingerprint) {
  const inject = getInjectScript(fingerprint);
  return [
    "'use strict';",
    '// Apex Browser V1 — generated fingerprint preload (per-profile).',
    '// Runs before page scripts; do not edit by hand — regenerate it from',
    '// the profile fingerprint instead.',
    inject,
    '',
  ].join('\n');
}

module.exports = {
  getInjectScript,
  getWebRTCPolicy,
  getPreloadSnippet,
  WEBRTC_POLICIES,
};
