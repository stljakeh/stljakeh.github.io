/* Shared light/dark theme controller. Loaded first in <body> on every page so
   the saved (or OS-preferred) theme applies before first paint.
   - Persists in localStorage under 'stl-theme' (never renamed: user pref).
   - Any `<button data-theme-toggle>` on the page becomes a toggle.
   - Fires a document 'stl:theme' event on change (stats chart redraws on it).
   Usage: window.STL_THEME.get() -> 'light' | 'dark'
          window.STL_THEME.set('dark') */

(function() {
  var KEY = 'stl-theme';

  function preferred() {
    try {
      var s = localStorage.getItem(KEY);
      if (s === 'light' || s === 'dark') return s;
    } catch (e) {}
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (e) {}
    return 'light';
  }

  function label(t) {
    return t === 'dark' ? 'Dark mode: on' : 'Dark mode: off';
  }

  function syncButtons(t) {
    var btns = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].textContent = label(t);
      btns[i].setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
    }
  }

  function syncThemeColor(t) {
    var color = t === 'dark' ? '#171114' : '#f4ecdd';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = color;
  }

  function apply(t) {
    document.documentElement.setAttribute('data-theme', t);
    syncThemeColor(t);
    syncButtons(t);
  }

  window.STL_THEME = {
    get: function() {
      return document.documentElement.getAttribute('data-theme') || 'light';
    },
    set: function(t) {
      if (t !== 'light' && t !== 'dark') return;
      try { localStorage.setItem(KEY, t); } catch (e) {}
      apply(t);
      try { window.dispatchEvent(new Event('stl:theme')); } catch (e) {}
    }
  };

  function wireNav() {
    var nav = document.getElementById('sitenav');
    var btn = document.querySelector('.menu-btn');
    if (!nav || !btn || nav._stlNavWired) return;
    nav._stlNavWired = true;

    function syncExpanded() {
      btn.setAttribute('aria-expanded', nav.classList.contains('open') ? 'true' : 'false');
    }

    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncExpanded).observe(nav, { attributes: true, attributeFilter: ['class'] });
    }
    syncExpanded();

    document.addEventListener('click', function(e) {
      if (!nav.classList.contains('open')) return;
      var t = e.target;
      if (btn.contains(t)) return;
      if (nav.contains(t)) {
        if (t.closest && t.closest('a')) nav.classList.remove('open');
        return;
      }
      nav.classList.remove('open');
    });

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && nav.classList.contains('open')) {
        nav.classList.remove('open');
      }
    });
  }

  function isStandaloneMode() {
    try {
      if (window.navigator && window.navigator.standalone === true) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) {}
    return false;
  }

  function isIOSDevice() {
    try {
      var ua = window.navigator.userAgent || '';
      return /iPhone|iPad|iPod/i.test(ua) || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
    } catch (e) {}
    return false;
  }

  function registerServiceWorker() {
    if (window._stlSwRegistered) return;
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    window._stlSwRegistered = true;

    var hadController = !!navigator.serviceWorker.controller;
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function() {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });

    var lastCheck = 0;
    function checkUpdate(reg) {
      if (!reg || typeof reg.update !== 'function') return;
      if (reg.waiting) {
        try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
      }
      var now = Date.now();
      if (now - lastCheck < 30000) return;
      lastCheck = now;
      reg.update().catch(function() {});
    }

    window.addEventListener('load', function() {
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(function(reg) {
        checkUpdate(reg);
        document.addEventListener('visibilitychange', function() {
          if (document.visibilityState === 'visible') checkUpdate(reg);
        });
        window.addEventListener('pageshow', function() { checkUpdate(reg); });
        window.addEventListener('focus', function() { checkUpdate(reg); });
      }).catch(function() {});
    });
  }

  // Prevents iOS standalone PWAs from kicking same-origin page taps out to Safari tabs.
  function wireStandaloneNavigation() {
    if (window._stlStandaloneNavWired) return;
    window._stlStandaloneNavWired = true;
    document.addEventListener('click', function(e) {
      if (!isStandaloneMode()) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var target = e.target;
      var anchor = target && target.closest ? target.closest('a[href]') : null;
      if (!anchor) return;
      if (anchor.hasAttribute('download')) return;
      var tgt = anchor.getAttribute('target');
      if (tgt && tgt !== '_self') return;
      var rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref.charAt(0) === '#') return;
      var url;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch (err) {
        return;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return;
      e.preventDefault();
      window.location.assign(url.href);
    }, false);
  }

  var deferredInstallPrompt = null;

  function showIOSInstallGuide() {
    var existing = document.getElementById('stlPwaGuide');
    if (existing) { existing.remove(); }
    var backdrop = document.createElement('div');
    backdrop.id = 'stlPwaGuide';
    backdrop.className = 'pwa-guide-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'stlPwaGuideTitle');
    backdrop.innerHTML =
      '<div class="pwa-guide-card">' +
        '<h3 id="stlPwaGuideTitle">Install STL Ledger</h3>' +
        '<p>Add St. Louis Sports Ledger to your Home Screen so every page opens inside one full-screen app window:</p>' +
        '<ol>' +
          '<li>Tap the <strong>Share</strong> button in Safari.</li>' +
          '<li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>' +
        '</ol>' +
        '<p class="pwa-guide-note">If you already have an older Home Screen icon, remove it once and re-add it so it picks up the new app mode.</p>' +
        '<button type="button" class="pwa-guide-close" id="stlPwaGuideClose">Got it</button>' +
      '</div>';
    document.body.appendChild(backdrop);
    function close() { backdrop.remove(); }
    backdrop.addEventListener('click', function(ev) { if (ev.target === backdrop) close(); });
    var closeBtn = document.getElementById('stlPwaGuideClose');
    if (closeBtn) closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', function onKey(ev) {
      if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); }
    });
  }

  function syncInstallButton() {
    var nav = document.getElementById('sitenav');
    if (!nav) return;
    var btn = document.getElementById('pwaInstallBtn');
    if (isStandaloneMode() || (!deferredInstallPrompt && !isIOSDevice())) {
      if (btn) btn.remove();
      return;
    }
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'pwaInstallBtn';
      btn.type = 'button';
      btn.className = 'nav-theme-btn nav-install-btn';
      btn.textContent = isIOSDevice() && !deferredInstallPrompt ? 'Add to Home' : 'Install app';
      btn.addEventListener('click', function() {
        if (deferredInstallPrompt) {
          var p = deferredInstallPrompt;
          deferredInstallPrompt = null;
          p.prompt();
          if (p.userChoice && typeof p.userChoice.then === 'function') {
            p.userChoice.then(function() { syncInstallButton(); });
          } else {
            syncInstallButton();
          }
        } else {
          showIOSInstallGuide();
        }
        nav.classList.remove('open');
      });
      nav.appendChild(btn);
    } else {
      btn.textContent = isIOSDevice() && !deferredInstallPrompt ? 'Add to Home' : 'Install app';
    }
  }

  function wireInstallPrompt() {
    if (window._stlInstallWired) return;
    window._stlInstallWired = true;
    window.addEventListener('beforeinstallprompt', function(e) {
      e.preventDefault();
      deferredInstallPrompt = e;
      syncInstallButton();
    });
    window.addEventListener('appinstalled', function() {
      deferredInstallPrompt = null;
      syncInstallButton();
    });
  }

  function wire() {
    var btns = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < btns.length; i++) {
      if (btns[i]._stlWired) continue;
      btns[i]._stlWired = true;
      btns[i].addEventListener('click', function() {
        window.STL_THEME.set(window.STL_THEME.get() === 'dark' ? 'light' : 'dark');
      });
    }
    syncButtons(window.STL_THEME.get());
    wireNav();
    syncInstallButton();
  }

  registerServiceWorker();
  wireStandaloneNavigation();
  wireInstallPrompt();
  apply(preferred());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
