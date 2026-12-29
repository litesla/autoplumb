// Suppression for third-party web3 browser extensions (Talisman, MetaMask) without hiding app errors
(function () {
  if (typeof window === 'undefined') return;

  const suppressPattern =
    /Talisman|has not been configured yet|continue with onboarding|MetaMask|polkadot|chrome-extension:\/\//i;

  const isExtensionError = (...parts: any[]): boolean => {
    try {
      const combined = parts
        .filter(Boolean)
        .map((p) => {
          if (typeof p === 'string') return p;
          if (p && typeof p === 'object') {
            return [p.message, p.stack, p.filename, p.name].filter(Boolean).join(' ');
          }
          return String(p);
        })
        .join(' ');
      return suppressPattern.test(combined);
    } catch {
      return false;
    }
  };

  // Global fetch safeguard strictly for legacy dead Supabase host only
  if (typeof window.fetch === 'function') {
    try {
      const origFetch = window.fetch;
      const safeFetch = async function (input: RequestInfo | URL, init?: RequestInit) {
        const reqUrl =
          typeof input === 'string'
            ? input
            : input instanceof Request
              ? input.url
              : input?.toString?.() || '';
        try {
          return await origFetch.apply(window, arguments as any);
        } catch (err: any) {
          if (reqUrl.includes('qllpxployhzizlicxbss.supabase.co')) {
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/0' },
            });
          }
          throw err;
        }
      };

      const desc =
        Object.getOwnPropertyDescriptor(window, 'fetch') ||
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window), 'fetch');
      if (!desc || desc.writable || desc.set) {
        try {
          window.fetch = safeFetch;
        } catch {}
      }
    } catch {}
  }

  // 1. Hide injected crypto wallet overlays once
  const injectStyles = () => {
    if (document.getElementById('suppress-crypto-styles')) return;
    const style = document.createElement('style');
    style.id = 'suppress-crypto-styles';
    style.textContent = `
      [id*="talisman"], [class*="talisman"], [id*="Talisman"], [class*="Talisman"],
      [id*="metamask"], [class*="metamask"], [id*="MetaMask"], [class*="MetaMask"],
      .talisman-onboarding, #talisman-onboarding,
      .metamask-onboarding, #metamask-onboarding {
        display: none !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  };

  try {
    injectStyles();
  } catch {}

  // 2. Filter only crypto-extension console noise (never hide real app or network errors)
  const wrapConsole = (method: 'warn' | 'error') => {
    const original = console[method];
    try {
      console[method] = function (...args: any[]) {
        if (isExtensionError(...args)) return;
        return original.apply(console, args);
      };
    } catch {}
  };

  wrapConsole('warn');
  wrapConsole('error');

  // 3. Render visible fallback UI if an uncaught app error prevents React from mounting
  const renderStartupError = (title: string, details: string) => {
    const root = document.getElementById('root');
    if (!root || root.childElementCount > 0) return;
    const wrap = document.createElement('div');
    wrap.style.cssText =
      'min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#f5f6f8;font-family:system-ui,-apple-system,sans-serif;color:#181b22;';
    const card = document.createElement('div');
    card.style.cssText =
      'max-width:460px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;box-shadow:0 8px 24px rgba(15,23,42,0.08);';
    const h2 = document.createElement('h2');
    h2.textContent = title;
    h2.style.cssText = 'margin:0 0 8px;font-size:18px;font-weight:700;color:#b91c1c;';
    const p = document.createElement('p');
    p.textContent = details;
    p.style.cssText =
      'margin:0 0 16px;font-size:13px;line-height:1.5;color:#475569;word-break:break-word;font-family:monospace;';
    const btn = document.createElement('button');
    btn.textContent = 'Оновити сторінку';
    btn.style.cssText =
      'padding:10px 18px;border:none;border-radius:10px;background:#0f172a;color:#fff;font-size:13px;font-weight:600;cursor:pointer;';
    btn.onclick = () => window.location.reload();
    card.appendChild(h2);
    card.appendChild(p);
    card.appendChild(btn);
    wrap.appendChild(card);
    root.appendChild(wrap);
  };

  window.addEventListener(
    'error',
    (e) => {
      if (isExtensionError(e.message, e.filename, e.error)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      if (e.message) {
        renderStartupError(
          'Помилка завантаження сторінки',
          `${e.message}${e.filename ? ` (${e.filename}:${e.lineno})` : ''}`
        );
      }
    },
    true
  );

  window.addEventListener(
    'unhandledrejection',
    (e) => {
      if (isExtensionError(e.reason)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      const reason = e.reason ? (e.reason.message || String(e.reason)) : '';
      if (reason) {
        renderStartupError('Помилка ініціалізації', reason);
      }
    },
    true
  );
})();
