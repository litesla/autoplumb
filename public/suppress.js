// Early suppression for third-party crypto wallet browser extension errors (e.g. Talisman, MetaMask)
(function () {
  if (typeof window === 'undefined') return;

  var extPattern = /Talisman|has not been configured yet|continue with onboarding|MetaMask|polkadot|chrome-extension:\/\//i;

  function matchesExtension(parts) {
    try {
      var text = parts
        .filter(Boolean)
        .map(function (p) {
          if (typeof p === 'string') return p;
          if (p && typeof p === 'object') {
            return [p.message, p.stack, p.filename, p.name].filter(Boolean).join(' ');
          }
          return String(p);
        })
        .join(' ');
      return extPattern.test(text);
    } catch (e) {
      return false;
    }
  }

  // 1. Suppress extension errors in console.error / console.warn without hiding real app errors
  ['error', 'warn'].forEach(function (method) {
    var orig = console[method];
    if (typeof orig !== 'function') return;
    try {
      console[method] = function () {
        var args = Array.prototype.slice.call(arguments);
        if (matchesExtension(args)) return;
        return orig.apply(console, args);
      };
    } catch (e) {}
  });

  // 2. Capture-phase error & unhandledrejection handlers (runs before other listeners)
  window.addEventListener(
    'error',
    function (e) {
      if (matchesExtension([e.message, e.filename, e.error])) {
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
      if (matchesExtension([e.reason])) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    true
  );

  // 3. Legacy window.onerror handler
  var prevOnError = window.onerror;
  window.onerror = function (msg, url, lineNo, colNo, error) {
    if (matchesExtension([msg, url, error])) {
      return true;
    }
    if (typeof prevOnError === 'function') {
      return prevOnError.apply(window, arguments);
    }
    return false;
  };
})();
