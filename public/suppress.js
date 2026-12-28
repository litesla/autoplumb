// Global early error suppression for third-party browser extensions (Talisman, MetaMask, etc.)
(function () {
  if (typeof window === 'undefined') return;

  var suppressPattern = /Talisman|onboarding|configured yet|MetaMask|web3|ethereum|evm|polkadot/i;

  // 1. Lightweight Console Wrapper (only error & warn, avoiding JSON.stringify overhead on log/info/debug)
  var methods = ['error', 'warn'];
  var argToFastText = function (a) {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return (a.message || '') + ' ' + (a.stack || '');
    if (a && typeof a === 'object') {
      if (typeof a.message === 'string') return a.message;
      return '';
    }
    return String(a);
  };
  for (var i = 0; i < methods.length; i++) {
    (function (method) {
      var orig = console[method];
      console[method] = function () {
        try {
          var msg = '';
          for (var j = 0; j < arguments.length; j++) {
            var part = argToFastText(arguments[j]);
            if (part) msg += (msg ? ' ' : '') + part;
          }
          if (msg && suppressPattern.test(msg)) {
            return;
          }
        } catch (e) {}
        if (orig) {
          orig.apply(console, arguments);
        }
      };
    })(methods[i]);
  }

  // 2. Global Error Event Handlers
  var prevOnError = window.onerror;
  window.onerror = function (msg, url, lineNo, colNo, error) {
    var errStr = [msg, url, error ? error.message : '', error ? error.stack : ''].join(' ');
    if (suppressPattern.test(errStr)) {
      return true; // suppresses the error
    }
    if (prevOnError) {
      return prevOnError.apply(window, arguments);
    }
    return false;
  };

  window.addEventListener(
    'error',
    function (e) {
      var msg = (e.message || (e.error && e.error.message) || '').toString();
      if (suppressPattern.test(msg)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    true
  );

  window.addEventListener(
    'unhandledrejection',
    function (e) {
      var reason = e.reason ? (e.reason.message || e.reason.stack || e.reason).toString() : '';
      if (suppressPattern.test(reason)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    true
  );

  // 3. Prevent postMessage noise from extensions without serializing arbitrary payloads
  window.addEventListener(
    'message',
    function (e) {
      try {
        var d = e.data;
        var dataStr = typeof d === 'string'
          ? d
          : (d && typeof d === 'object' ? [d.source, d.target, d.type, d.name, d.origin].filter(Boolean).join(' ') : '');
        if (dataStr && suppressPattern.test(dataStr)) {
          e.stopImmediatePropagation();
        }
      } catch (err) {}
    },
    true
  );

  // 4. Neutralize web3 / talisman properties
  try {
    var dummyProxy = new Proxy({}, {
      get: function (_, prop) {
        if (prop === 'isMetaMask' || prop === 'isTalisman') return true;
        if (prop === 'request' || prop === 'send' || prop === 'enable') return function () { return Promise.resolve([]); };
        if (prop === 'on' || prop === 'removeListener') return function () {};
        return undefined;
      }
    });

    ['talisman', 'metamask', 'ethereum', 'web3'].forEach(function (key) {
      try {
        Object.defineProperty(window, key, {
          get: function () { return dummyProxy; },
          set: function () {},
          configurable: true
        });
      } catch (e) {}
    });
  } catch (e) {}

  // 5. CSS Injection to hide any overlay UI from extensions
  var injectStyles = function () {
    var style = document.createElement('style');
    style.id = 'suppress-crypto-styles';
    style.textContent = [
      '[id*="talisman"]', '[class*="talisman"]', '[id*="Talisman"]', '[class*="Talisman"]',
      '[id*="metamask"]', '[class*="metamask"]', '[id*="MetaMask"]', '[class*="MetaMask"]',
      '[id*="ethereum"]', '[class*="ethereum"]', '[id*="web3"]', '[class*="web3"]',
      'iframe[src*="talisman"]', 'div[style*="talisman"]',
      '.talisman-onboarding', '#talisman-onboarding'
    ].join(', ') + ' { display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }';

    if (!document.getElementById('suppress-crypto-styles')) {
      (document.head || document.documentElement).appendChild(style);
    }
  };

  try {
    injectStyles();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', injectStyles);
    }
  } catch (e) {}
})();
