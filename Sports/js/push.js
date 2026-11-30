/* Client Web Push & iOS Home Screen PWA manager for STL Sports Ledger */
(function() {
  var PREFS_KEY = 'stl-push-prefs-v1';
  var RELAY_KEY = 'stl-push-api-base-v1';
  var DEFAULT_PREFS = {
    teams: ['cardinals', 'blues', 'city-sc', 'battlehawks'],
    gameStart: true,
    liveScoring: true,
    finalScores: true,
    coachingChanges: true
  };

  var TEAM_OPTIONS = [
    { key: 'cardinals', label: 'Cardinals (MLB)' },
    { key: 'blues', label: 'Blues (NHL)' },
    { key: 'city-sc', label: 'CITY SC (MLS)' },
    { key: 'battlehawks', label: 'Battlehawks (UFL)' }
  ];

  var deferredInstallPrompt = null;
  var cachedVapidKey = null;
  var cachedKeyRelayBase = '';
  var persistentVapid = true;
  var swRegPromise = null;
  var showRelayEditor = false;

  function isStandalone() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function isIOS() {
    var ua = window.navigator.userAgent || '';
    return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function supportsPush() {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  function readPrefs() {
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_PREFS));
      var p = JSON.parse(raw);
      return {
        teams: Array.isArray(p.teams) ? p.teams : DEFAULT_PREFS.teams.slice(),
        gameStart: p.gameStart !== false,
        liveScoring: p.liveScoring !== false,
        finalScores: p.finalScores !== false,
        coachingChanges: p.coachingChanges !== false
      };
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_PREFS));
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = window.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function ensureSwRegistration() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    if (!swRegPromise) {
      swRegPromise = navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then(function(reg) {
          return navigator.serviceWorker.ready.then(function() { return reg; });
        })
        .catch(function() {
          return null;
        });
    }
    return swRegPromise;
  }

  function normalizeRelayBase(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    try {
      var u = new URL(s);
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) {
        return '';
      }
      var cleanPath = u.pathname.replace(/\/api\/push.*$/i, '').replace(/\/+$/, '');
      return u.origin + cleanPath;
    } catch (e) {
      return '';
    }
  }

  function getConfiguredRelayBase() {
    var cfg = (window.STL && window.STL.config && window.STL.config.PUSH_API_BASE) || window.STL_PUSH_API_BASE || '';
    return normalizeRelayBase(cfg);
  }

  function getStoredRelayBase() {
    try {
      return normalizeRelayBase(localStorage.getItem(RELAY_KEY));
    } catch (e) {
      return '';
    }
  }

  function getRelayBase() {
    return getStoredRelayBase() || getConfiguredRelayBase();
  }

  function saveRelayBase(url) {
    var norm = normalizeRelayBase(url);
    cachedVapidKey = null;
    cachedKeyRelayBase = '';
    try {
      if (norm) localStorage.setItem(RELAY_KEY, norm);
      else localStorage.removeItem(RELAY_KEY);
    } catch (e) {}
    return norm;
  }

  function buildApiUrl(path) {
    var base = getRelayBase();
    return base ? base + path : path;
  }

  async function pushApiFetch(path, options, retriesLeft) {
    var attempts = typeof retriesLeft === 'number' ? retriesLeft : 2;
    var base = getRelayBase();
    var targetUrl = buildApiUrl(path);
    var opts = Object.assign({ credentials: base ? 'omit' : 'same-origin', cache: 'no-store' }, options || {});
    var resp;
    try {
      resp = await fetch(targetUrl, opts);
    } catch (netErr) {
      if (attempts > 0) {
        await new Promise(function(r) { setTimeout(r, 700); });
        return pushApiFetch(path, options, attempts - 1);
      }
      throw new Error('Could not reach the push relay. Check your connection or relay URL.');
    }

    var ct = (resp.headers.get('content-type') || '').toLowerCase();
    var isTransient = resp.status === 502 || resp.status === 503 || resp.status === 504 || (resp.ok && ct.indexOf('text/html') !== -1);
    if (isTransient && attempts > 0) {
      await new Promise(function(r) { setTimeout(r, 800); });
      return pushApiFetch(path, options, attempts - 1);
    }
    return resp;
  }

  async function describeApiFailure(resp, fallbackMsg) {
    var status = resp.status;
    var ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (status === 404) {
      return 'Static hosting detected (HTTP 404). Connect your free Push Relay URL below.';
    }
    if (status === 401 || status === 403 || (resp.ok && ct.indexOf('text/html') !== -1)) {
      return 'Push relay blocked or required login (HTTP ' + status + ').';
    }
    if (status === 502 || status === 503 || status === 504) {
      return 'Push relay is waking up (HTTP ' + status + '). Wait a moment and tap Enable again.';
    }
    if (ct.indexOf('application/json') !== -1) {
      try {
        var j = await resp.json();
        if (j && j.error) return j.error + ' (HTTP ' + status + ')';
      } catch (e) {}
    }
    return (fallbackMsg || 'Push service error') + ' (HTTP ' + status + ')';
  }

  async function fetchPublicKey() {
    var currentBase = getRelayBase();
    if (cachedVapidKey && cachedKeyRelayBase === currentBase) return cachedVapidKey;
    var resp = await pushApiFetch('/api/push/public-key', { method: 'GET' }, 2);
    var ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!resp.ok || ct.indexOf('application/json') === -1) {
      var err = new Error(await describeApiFailure(resp, 'Push service unavailable'));
      err.httpStatus = resp.status;
      throw err;
    }
    var data = await resp.json();
    if (!data || !data.publicKey) {
      throw new Error('Server returned an empty VAPID public key.');
    }
    cachedVapidKey = data.publicKey;
    cachedKeyRelayBase = currentBase;
    persistentVapid = data.persistentVapid !== false;
    return cachedVapidKey;
  }

  async function getCurrentSubscription() {
    if (!supportsPush()) return null;
    var reg = await ensureSwRegistration();
    if (!reg || !reg.pushManager) return null;
    try {
      return await reg.pushManager.getSubscription();
    } catch (e) {
      return null;
    }
  }

  function injectStyles() {
    if (document.getElementById('stlPushStyles')) return;
    var style = document.createElement('style');
    style.id = 'stlPushStyles';
    style.textContent =
      '.stl-push-backdrop{position:fixed;inset:0;z-index:9998;background:rgba(16,8,11,0.56);display:none;align-items:flex-end;justify-content:center;padding:12px 12px max(12px,env(safe-area-inset-bottom));backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);}' +
      '.stl-push-backdrop.open{display:flex;}' +
      '@media(min-width:541px){.stl-push-backdrop{align-items:center;}}' +
      '.stl-push-sheet{width:100%;max-width:460px;max-height:88dvh;overflow-y:auto;background:var(--card,#fffdf8);color:var(--card-ink,#2a151b);border:1px solid var(--line,rgba(42,21,27,0.14));border-radius:18px;padding:18px 18px 20px;box-shadow:0 16px 40px rgba(0,0,0,0.32);font-family:var(--sans,sans-serif);}' +
      '.stl-push-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;}' +
      '.stl-push-title{font-family:var(--serif,Georgia,serif);font-size:1.25rem;font-weight:700;}' +
      '.stl-push-close{width:40px;height:40px;border-radius:999px;border:1px solid var(--line,rgba(42,21,27,0.14));background:none;color:var(--card-ink,#2a151b);font-size:1.15rem;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;}' +
      '.stl-push-status{display:inline-flex;align-items:center;gap:7px;font-family:var(--mono,monospace);font-size:0.7rem;letter-spacing:1px;text-transform:uppercase;padding:5px 10px;border-radius:8px;background:rgba(var(--ink-rgb,42,21,27),0.06);color:var(--card-mute,#8d6f75);margin-bottom:12px;}' +
      '.stl-push-dot{width:8px;height:8px;border-radius:50%;background:var(--card-mute,#8d6f75);}' +
      '.stl-push-status.active{color:#1c7a35;background:rgba(28,122,53,0.11);}' +
      '.stl-push-status.active .stl-push-dot{background:#1c7a35;}' +
      '.stl-push-status.blocked{color:var(--danger,#b3122e);background:rgba(179,18,46,0.11);}' +
      '.stl-push-status.blocked .stl-push-dot{background:var(--danger,#b3122e);}' +
      '.stl-push-copy{font-size:0.86rem;line-height:1.5;color:var(--card-ink,#2a151b);margin-bottom:14px;}' +
      '.stl-push-guide{background:rgba(var(--ink-rgb,42,21,27),0.045);border:1px solid var(--line,rgba(42,21,27,0.12));border-radius:12px;padding:12px 14px;font-size:0.84rem;line-height:1.55;margin-bottom:14px;}' +
      '.stl-push-group{margin:12px 0;padding-top:12px;border-top:1px dashed var(--line,rgba(42,21,27,0.14));}' +
      '.stl-push-glabel{font-family:var(--mono,monospace);font-size:0.65rem;letter-spacing:1.4px;text-transform:uppercase;color:var(--card-mute,#8d6f75);margin-bottom:8px;}' +
      '.stl-push-checks{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;}' +
      '@media(max-width:400px){.stl-push-checks{grid-template-columns:1fr;}}' +
      '.stl-push-check{display:flex;align-items:center;gap:9px;min-height:40px;font-size:0.86rem;cursor:pointer;}' +
      '.stl-push-check input{width:18px;height:18px;accent-color:var(--hero,#c41e3a);flex-shrink:0;}' +
      '.stl-push-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;}' +
      '.stl-push-btn{flex:1 1 140px;min-height:44px;border-radius:10px;border:1px solid var(--line,rgba(42,21,27,0.18));background:none;color:var(--card-ink,#2a151b);font-family:var(--mono,monospace);font-size:0.74rem;font-weight:700;letter-spacing:1px;text-transform:uppercase;padding:10px 14px;cursor:pointer;}' +
      '.stl-push-btn.primary{background:var(--hero,#c41e3a);border-color:var(--hero,#c41e3a);color:#fff;}' +
      '.stl-push-btn:disabled{opacity:0.55;cursor:wait;}' +
      '.stl-push-msg{margin-top:10px;font-size:0.8rem;line-height:1.45;color:var(--card-mute,#8d6f75);}' +
      '.stl-push-msg.err{color:var(--danger,#b3122e);}' +
      '.stl-push-input{width:100%;min-height:42px;border-radius:10px;border:1px solid var(--line,rgba(42,21,27,0.2));background:var(--page,#f4ecdd);color:var(--card-ink,#2a151b);padding:8px 12px;font-family:var(--mono,monospace);font-size:0.78rem;margin:8px 0 4px;}' +
      '.stl-push-linkbtn{margin-top:10px;background:none;border:none;padding:4px 0;color:var(--card-mute,#8d6f75);font-family:var(--mono,monospace);font-size:0.68rem;letter-spacing:0.8px;text-transform:uppercase;text-decoration:underline;cursor:pointer;}' +
      '.stl-offline-bar{position:fixed;left:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:9997;display:none;align-items:center;gap:8px;padding:7px 12px;border-radius:10px;background:#b45309;color:#fff;font-family:var(--mono,monospace);font-size:0.7rem;letter-spacing:0.6px;box-shadow:0 6px 18px rgba(0,0,0,0.25);}' +
      '.stl-offline-bar.show{display:inline-flex;}';
    document.head.appendChild(style);
  }

  function ensureModalDom() {
    injectStyles();
    if (document.getElementById('stlPushBackdrop')) return;

    var bd = document.createElement('div');
    bd.id = 'stlPushBackdrop';
    bd.className = 'stl-push-backdrop';
    bd.setAttribute('role', 'dialog');
    bd.setAttribute('aria-modal', 'true');
    bd.setAttribute('aria-labelledby', 'stlPushTitle');
    bd.innerHTML =
      '<div class="stl-push-sheet">' +
        '<div class="stl-push-head">' +
          '<div class="stl-push-title" id="stlPushTitle">Mobile Push Alerts</div>' +
          '<button type="button" class="stl-push-close" id="stlPushClose" aria-label="Close">&times;</button>' +
        '</div>' +
        '<div id="stlPushBody"></div>' +
      '</div>';
    document.body.appendChild(bd);

    bd.addEventListener('click', function(e) {
      if (e.target === bd) closeModal();
    });
    document.getElementById('stlPushClose').addEventListener('click', closeModal);
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && bd.classList.contains('open')) closeModal();
    });
  }

  function closeModal() {
    var bd = document.getElementById('stlPushBackdrop');
    if (bd) bd.classList.remove('open');
  }

  function collectPrefsFromModal() {
    var sheet = document.getElementById('stlPushBody');
    if (!sheet) return readPrefs();
    var teams = [];
    sheet.querySelectorAll('input[data-team-key]:checked').forEach(function(el) {
      teams.push(el.getAttribute('data-team-key'));
    });
    return {
      teams: teams,
      gameStart: !!sheet.querySelector('input[data-event-key="gameStart"]')?.checked,
      liveScoring: !!sheet.querySelector('input[data-event-key="liveScoring"]')?.checked,
      finalScores: !!sheet.querySelector('input[data-event-key="finalScores"]')?.checked,
      coachingChanges: !!sheet.querySelector('input[data-event-key="coachingChanges"]')?.checked
    };
  }

  function setStatusMessage(text, isErr) {
    var msg = document.getElementById('stlPushMsg');
    if (!msg) return;
    msg.textContent = text || '';
    msg.className = 'stl-push-msg' + (isErr ? ' err' : '');
  }

  async function renderModalBody() {
    var body = document.getElementById('stlPushBody');
    if (!body) return;

    var ios = isIOS();
    var standalone = isStandalone();
    var pushOk = supportsPush();
    var sub = pushOk ? await getCurrentSubscription() : null;
    var perm = pushOk ? Notification.permission : 'unsupported';
    var prefs = readPrefs();

    if (sub) {
      try {
        var stResp = await pushApiFetch('/api/push/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint })
        }, 1);
        if (stResp.ok && (stResp.headers.get('content-type') || '').toLowerCase().indexOf('application/json') !== -1) {
          var stData = await stResp.json();
          if (stData && stData.subscribed && stData.prefs) {
            prefs = stData.prefs;
            savePrefs(prefs);
          }
        }
      } catch (e) {}
    }

    var relayBase = getRelayBase();
    var relayMissing = false;
    var relayError = '';
    if (pushOk) {
      try {
        await fetchPublicKey();
      } catch (probeErr) {
        if (probeErr && probeErr.httpStatus === 404 && !relayBase) {
          relayMissing = true;
        } else {
          relayError = probeErr && probeErr.message ? probeErr.message : '';
        }
      }
    }

    var statusCls = 'stl-push-status';
    var statusLabel = 'Alerts Off';
    if (ios && !standalone) {
      statusLabel = 'Home Screen Required';
    } else if (!pushOk) {
      statusLabel = ios ? 'Re-add Icon for Push' : 'Unsupported Browser';
    } else if (relayMissing) {
      statusLabel = 'Relay Needed';
    } else if (perm === 'denied') {
      statusCls += ' blocked';
      statusLabel = 'Blocked in Settings';
    } else if (sub && perm === 'granted') {
      statusCls += ' active';
      statusLabel = 'Active on this device';
    }

    var html = '<div class="' + statusCls + '"><span class="stl-push-dot"></span><span>' + statusLabel + '</span></div>';

    if (ios && !standalone) {
      html +=
        '<div class="stl-push-copy">Apple requires web apps to be opened from your iPhone Home Screen before push notifications can be enabled.</div>' +
        '<div class="stl-push-guide">' +
          '<strong>On your iPhone:</strong><br>' +
          '1. Tap the <strong>Share</strong> icon in Safari.<br>' +
          '2. Tap <strong>Add to Home Screen</strong>.<br>' +
          '3. Open <strong>STL Ledger</strong> from your Home Screen and tap <strong>Alerts</strong>.' +
        '</div>';
    } else if (!pushOk) {
      html +=
        '<div class="stl-push-guide">' +
          (ios
            ? 'This Home Screen icon was saved before the Web App Manifest was added, so iOS disabled Web Push for it. Remove this icon from your Home Screen and re-add it from Safari (<strong>Share &rarr; Add to Home Screen</strong>) on iOS 16.4+ to unlock push notifications.'
            : 'This browser does not support Web Push notifications. Try Safari on iOS 16.4+ (from Home Screen), Chrome, Edge, or Firefox.') +
        '</div>';
    } else if (relayMissing || showRelayEditor) {
      html +=
        '<div class="stl-push-copy">GitHub Pages only serves static files, so background iPhone notifications need the free companion Push Relay URL (Cloudflare Worker or Node relay).</div>' +
        '<div class="stl-push-guide">' +
          '<div class="stl-push-glabel">Push Relay URL (HTTPS)</div>' +
          '<input type="url" class="stl-push-input" id="stlPushRelayInput" placeholder="https://stl-push-relay.yourname.workers.dev" value="' + (relayBase || '').replace(/"/g, '&quot;') + '">' +
          '<div class="stl-push-actions">' +
            '<button type="button" class="stl-push-btn primary" id="stlPushRelaySave">Save &amp; Connect</button>' +
            (showRelayEditor ? '<button type="button" class="stl-push-btn" id="stlPushRelayCancel">Cancel</button>' : '') +
            (getStoredRelayBase() ? '<button type="button" class="stl-push-btn" id="stlPushRelayClear">Reset</button>' : '') +
          '</div>' +
        '</div>';
    } else {
      html +=
        '<div class="stl-push-copy">Get real-time iPhone notifications for St. Louis game starts, live score updates, final scores, and coaching changes.</div>';

      if (perm === 'denied') {
        html +=
          '<div class="stl-push-guide">Notifications are currently blocked. Open <strong>iOS Settings &rarr; Notifications &rarr; STL Ledger</strong> (or your browser site settings) and allow notifications.</div>';
      }

      html +=
        '<div class="stl-push-group">' +
          '<div class="stl-push-glabel">Teams</div>' +
          '<div class="stl-push-checks">' +
            TEAM_OPTIONS.map(function(t) {
              var checked = prefs.teams.indexOf(t.key) !== -1 ? ' checked' : '';
              return '<label class="stl-push-check"><input type="checkbox" data-team-key="' + t.key + '"' + checked + '><span>' + t.label + '</span></label>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="stl-push-group">' +
          '<div class="stl-push-glabel">Alert Types</div>' +
          '<div class="stl-push-checks">' +
            '<label class="stl-push-check"><input type="checkbox" data-event-key="gameStart"' + (prefs.gameStart ? ' checked' : '') + '><span>Game starts</span></label>' +
            '<label class="stl-push-check"><input type="checkbox" data-event-key="liveScoring"' + (prefs.liveScoring ? ' checked' : '') + '><span>Live scores</span></label>' +
            '<label class="stl-push-check"><input type="checkbox" data-event-key="finalScores"' + (prefs.finalScores ? ' checked' : '') + '><span>Final scores</span></label>' +
            '<label class="stl-push-check"><input type="checkbox" data-event-key="coachingChanges"' + (prefs.coachingChanges ? ' checked' : '') + '><span>Coaching moves</span></label>' +
          '</div>' +
        '</div>' +
        '<div class="stl-push-actions">' +
          (sub
            ? '<button type="button" class="stl-push-btn primary" id="stlPushTestBtn">Send Test Alert</button>' +
              '<button type="button" class="stl-push-btn" id="stlPushDisableBtn">Turn Off</button>'
            : '<button type="button" class="stl-push-btn primary" id="stlPushEnableBtn">Enable Push Notifications</button>') +
        '</div>' +
        '<div><button type="button" class="stl-push-linkbtn" id="stlPushRelayEditBtn">' + (relayBase ? 'Push relay: ' + relayBase.replace(/^https?:\/\//, '') : 'Set custom push relay URL') + '</button></div>';
    }

    if (deferredInstallPrompt && !standalone) {
      html +=
        '<div class="stl-push-actions">' +
          '<button type="button" class="stl-push-btn" id="stlPwaInstallBtn">Install App</button>' +
        '</div>';
    }

    html += '<div class="stl-push-msg" id="stlPushMsg"></div>';
    body.innerHTML = html;

    if (relayError) {
      setStatusMessage(relayError, true);
    } else if (sub && !persistentVapid) {
      setStatusMessage('Note: Push server is using temporary preview VAPID keys; set persistent VAPID secrets on your host/worker.', false);
    }

    var relaySaveBtn = document.getElementById('stlPushRelaySave');
    if (relaySaveBtn) {
      relaySaveBtn.addEventListener('click', async function() {
        var inp = document.getElementById('stlPushRelayInput');
        var nextUrl = normalizeRelayBase(inp ? inp.value : '');
        if (!nextUrl) {
          setStatusMessage('Enter a valid HTTPS URL (for example https://stl-push-relay.yourname.workers.dev).', true);
          return;
        }
        relaySaveBtn.disabled = true;
        setStatusMessage('Connecting to push relay...');
        saveRelayBase(nextUrl);
        try {
          await fetchPublicKey();
          showRelayEditor = false;
          await renderModalBody();
          setStatusMessage('Connected to push relay! Tap Enable Push Notifications.');
        } catch (err) {
          relaySaveBtn.disabled = false;
          setStatusMessage(err && err.message ? err.message : 'Could not connect to push relay.', true);
        }
      });
    }

    var relayCancelBtn = document.getElementById('stlPushRelayCancel');
    if (relayCancelBtn) {
      relayCancelBtn.addEventListener('click', function() {
        showRelayEditor = false;
        renderModalBody();
      });
    }

    var relayClearBtn = document.getElementById('stlPushRelayClear');
    if (relayClearBtn) {
      relayClearBtn.addEventListener('click', function() {
        saveRelayBase('');
        showRelayEditor = false;
        renderModalBody();
      });
    }

    var relayEditBtn = document.getElementById('stlPushRelayEditBtn');
    if (relayEditBtn) {
      relayEditBtn.addEventListener('click', function() {
        showRelayEditor = true;
        renderModalBody();
      });
    }

    var installBtn = document.getElementById('stlPwaInstallBtn');
    if (installBtn && deferredInstallPrompt) {
      installBtn.addEventListener('click', async function() {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice.catch(function() {});
        deferredInstallPrompt = null;
        renderModalBody();
      });
    }

    body.querySelectorAll('input[type="checkbox"]').forEach(function(cb) {
      cb.addEventListener('change', async function() {
        var nextPrefs = collectPrefsFromModal();
        savePrefs(nextPrefs);
        if (sub) {
          try {
            var r = await pushApiFetch('/api/push/subscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ subscription: sub.toJSON(), prefs: nextPrefs })
            }, 1);
            if (r.ok) setStatusMessage('Preferences saved.');
            else setStatusMessage(await describeApiFailure(r, 'Could not save preferences'), true);
          } catch (e) {
            setStatusMessage('Could not save preferences.', true);
          }
        }
      });
    });

    var enableBtn = document.getElementById('stlPushEnableBtn');
    if (enableBtn) {
      enableBtn.addEventListener('click', async function() {
        enableBtn.disabled = true;
        setStatusMessage('Requesting permission...');
        try {
          // Must happen directly inside tap gesture on iOS Safari
          var result = await Notification.requestPermission();
          if (result !== 'granted') {
            await renderModalBody();
            setStatusMessage('Permission was not granted.', true);
            return;
          }
          var reg = await ensureSwRegistration();
          if (!reg || !reg.pushManager) {
            throw new Error('Service worker push manager is unavailable.');
          }
          setStatusMessage('Connecting to push server...');
          var pubKey = await fetchPublicKey();
          var newSub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(pubKey)
          });
          var nextPrefs = collectPrefsFromModal();
          savePrefs(nextPrefs);
          var resp = await pushApiFetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subscription: newSub.toJSON(), prefs: nextPrefs })
          }, 1);
          if (!resp.ok) {
            throw new Error(await describeApiFailure(resp, 'Server rejected push subscription'));
          }
          await renderModalBody();
          syncNavButtons();
          setStatusMessage('Push notifications enabled! Tap "Send Test Alert" to verify on your iPhone.');
        } catch (err) {
          enableBtn.disabled = false;
          setStatusMessage(err && err.message ? err.message : 'Unable to enable push notifications.', true);
        }
      });
    }

    var disableBtn = document.getElementById('stlPushDisableBtn');
    if (disableBtn && sub) {
      disableBtn.addEventListener('click', async function() {
        disableBtn.disabled = true;
        try {
          var endpoint = sub.endpoint;
          await sub.unsubscribe().catch(function() {});
          await pushApiFetch('/api/push/unsubscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: endpoint })
          }, 1).catch(function() {});
          await renderModalBody();
          syncNavButtons();
          setStatusMessage('Push notifications turned off for this device.');
        } catch (e) {
          disableBtn.disabled = false;
          setStatusMessage('Could not turn off notifications.', true);
        }
      });
    }

    var testBtn = document.getElementById('stlPushTestBtn');
    if (testBtn && sub) {
      testBtn.addEventListener('click', async function() {
        testBtn.disabled = true;
        setStatusMessage('Sending test alert...');
        try {
          var resp = await pushApiFetch('/api/push/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: sub.endpoint })
          }, 1);
          if (resp.status === 410) {
            await sub.unsubscribe().catch(function() {});
            await renderModalBody();
            setStatusMessage('Subscription expired. Tap Enable Push Notifications again.', true);
            return;
          }
          if (!resp.ok) {
            throw new Error(await describeApiFailure(resp, 'Failed to send test alert'));
          }
          setStatusMessage('Test alert sent! Check your iPhone notification banner.');
        } catch (err) {
          setStatusMessage(err && err.message ? err.message : 'Failed to send test alert.', true);
        } finally {
          testBtn.disabled = false;
        }
      });
    }
  }

  async function openModal() {
    ensureModalDom();
    var bd = document.getElementById('stlPushBackdrop');
    bd.classList.add('open');
    await renderModalBody();
  }

  async function syncNavButtons() {
    var sub = await getCurrentSubscription().catch(function() { return null; });
    var on = !!(sub && supportsPush() && Notification.permission === 'granted');
    document.querySelectorAll('[data-push-open]').forEach(function(btn) {
      if (btn.classList.contains('nav-theme-btn')) {
        btn.textContent = on ? 'Push alerts: on' : 'Push alerts';
      } else {
        btn.textContent = on ? 'Alerts: on' : 'Alerts';
      }
    });
  }

  function wireNavControls() {
    var nav = document.getElementById('sitenav');
    if (nav && !nav.querySelector('[data-push-open]')) {
      var darkBtn = nav.querySelector('[data-theme-toggle]');
      var pushBtn = document.createElement('button');
      pushBtn.type = 'button';
      pushBtn.className = 'nav-theme-btn';
      pushBtn.setAttribute('data-push-open', '1');
      pushBtn.textContent = 'Push alerts';
      if (darkBtn) nav.insertBefore(pushBtn, darkBtn);
      else nav.appendChild(pushBtn);
    }

    document.querySelectorAll('[data-push-open]').forEach(function(btn) {
      if (btn._stlPushWired) return;
      btn._stlPushWired = true;
      btn.addEventListener('click', function() {
        var sitenav = document.getElementById('sitenav');
        if (sitenav) sitenav.classList.remove('open');
        openModal();
      });
    });

    syncNavButtons();
  }

  function wireOfflineIndicator() {
    injectStyles();
    if (document.getElementById('stlOfflineBar')) return;
    var bar = document.createElement('div');
    bar.id = 'stlOfflineBar';
    bar.className = 'stl-offline-bar';
    bar.textContent = 'Offline — showing cached data';
    document.body.appendChild(bar);

    function update() {
      bar.classList.toggle('show', navigator.onLine === false);
    }
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    update();
  }

  window.addEventListener('beforeinstallprompt', function(e) {
    e.preventDefault();
    deferredInstallPrompt = e;
  });
  window.addEventListener('appinstalled', function() {
    deferredInstallPrompt = null;
  });

  window.STL_PUSH = {
    open: openModal,
    isStandalone: isStandalone,
    isIOS: isIOS,
    supportsPush: supportsPush
  };

  function init() {
    ensureSwRegistration();
    wireNavControls();
    wireOfflineIndicator();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
