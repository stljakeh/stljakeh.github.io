/* St. Louis Sports Ledger — Web Push Alerts client.
   Mounts an "Alerts" button in #sitenav and connects to either same-origin
   /api/push/* endpoints or a user-configured Cloudflare Push Worker URL. */

(function() {
  var WORKER_KEY = 'stl_push_worker_url_v1';
  var PREFS_KEY = 'stl_push_prefs_v1';

  var TEAMS = [
    { key: 'cardinals',   label: 'Cardinals',   meta: 'MLB' },
    { key: 'blues',       label: 'Blues',       meta: 'NHL' },
    { key: 'city-sc',     label: 'CITY SC',     meta: 'MLS' },
    { key: 'battlehawks', label: 'Battlehawks', meta: 'UFL' }
  ];

  var EVENTS = [
    { key: 'start', label: 'Game start',  meta: 'Tip / Puck / Kick' },
    { key: 'final', label: 'Final score', meta: 'Postgame result' }
  ];

  var state = {
    workerBase: null,
    usingSavedWorker: false,
    configured: false,
    publicKey: '',
    subscription: null,
    editingWorker: false,
    busy: false,
    notice: null, // { kind: 'info'|'ok'|'error', text: string }
    generatedVapid: null // ephemeral in-memory only when user generates keys for Cloudflare setup
  };

  var backdropEl = null;
  var bodyEl = null;
  var escHandler = null;

  function loadPrefs() {
    var def = {
      teams: TEAMS.map(function(t) { return t.key; }),
      events: { start: true, final: true }
    };
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return def;
      var parsed = JSON.parse(raw);
      var validTeamSet = {};
      for (var i = 0; i < TEAMS.length; i++) validTeamSet[TEAMS[i].key] = true;
      var teams = Array.isArray(parsed.teams)
        ? parsed.teams.filter(function(k) { return typeof k === 'string' && validTeamSet[k]; })
        : def.teams;
      var ev = parsed.events && typeof parsed.events === 'object' ? parsed.events : {};
      return {
        teams: teams,
        events: {
          start: ev.start !== false,
          final: ev.final !== false
        }
      };
    } catch (e) {
      return def;
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function loadSavedWorkerUrl() {
    try {
      var raw = localStorage.getItem(WORKER_KEY);
      return raw ? normalizeWorkerUrl(raw) : '';
    } catch (e) {
      return '';
    }
  }

  function saveWorkerUrl(url) {
    try {
      if (url) localStorage.setItem(WORKER_KEY, url);
      else localStorage.removeItem(WORKER_KEY);
    } catch (e) {}
  }

  function normalizeWorkerUrl(input) {
    var trimmed = String(input || '').trim();
    if (!trimmed) return '';
    var u;
    try {
      u = new URL(trimmed);
    } catch (e) {
      return '';
    }
    var isLocal = (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) return '';
    if (u.username || u.password || u.search || u.hash) return '';
    return (u.origin + u.pathname).replace(/\/+$/, '');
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

  function pushSupported() {
    return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  }

  function b64urlToUint8Array(base64url) {
    var clean = String(base64url || '').replace(/-/g, '+').replace(/_/g, '/');
    var pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
    var raw = atob(clean + pad);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function uint8ToB64url(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function generateLocalVapidPair() {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error('Web Crypto API is unavailable in this browser.');
    }
    var kp = await window.crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    var pubRaw = new Uint8Array(await window.crypto.subtle.exportKey('raw', kp.publicKey));
    var privJwk = await window.crypto.subtle.exportKey('jwk', kp.privateKey);
    return {
      publicKey: uint8ToB64url(pubRaw),
      privateKey: privJwk.d
    };
  }

  function apiUrl(path) {
    return (state.workerBase || '') + path;
  }

  async function fetchJson(url, opts) {
    var resp;
    try {
      resp = await fetch(url, opts);
    } catch (netErr) {
      var msgText = (netErr && netErr.message) ? String(netErr.message) : 'Network error';
      var hint = new Error(
        msgText + ' — make sure your Worker URL is right and ALLOWED_ORIGINS on the Worker includes ' + window.location.origin
      );
      hint.cause = netErr;
      throw hint;
    }
    var data = null;
    try {
      data = await resp.json();
    } catch (e) {
      data = {};
    }
    if (!resp.ok) {
      var msg = (data && data.error) ? String(data.error) : ('Request failed (HTTP ' + resp.status + ')');
      var err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function getSwRegistration() {
    if (!('serviceWorker' in navigator)) throw new Error('Service workers are unavailable in this browser.');
    var reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    }
    if (navigator.serviceWorker.ready) {
      await navigator.serviceWorker.ready;
    }
    return reg;
  }

  async function refreshCurrentSubscription() {
    if (!pushSupported()) {
      state.subscription = null;
      return;
    }
    try {
      var reg = await navigator.serviceWorker.getRegistration('/');
      state.subscription = reg ? await reg.pushManager.getSubscription() : null;
    } catch (e) {
      state.subscription = null;
    }
    syncNavButton();
  }

  function syncNavButton() {
    var btn = document.getElementById('navAlertsBtn');
    if (!btn) return;
    var active = !!(state.subscription && Notification.permission === 'granted');
    btn.classList.toggle('is-on', active);
    var labelEl = btn.querySelector('.nav-alerts-label');
    if (labelEl) {
      labelEl.textContent = active ? 'Alerts: on' : 'Alerts';
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function appendStatus(container) {
    if (!state.notice) return;
    var cls = 'push-status';
    if (state.notice.kind === 'ok') cls += ' is-ok';
    else if (state.notice.kind === 'error') cls += ' is-error';
    container.appendChild(el('div', cls, state.notice.text));
  }

  function buildCheckGroup(title, items, isChecked, dataAttr) {
    var group = el('div', 'push-group');
    group.appendChild(el('div', 'push-label', title));
    var box = el('div', 'push-checks');
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var row = el('label', 'push-row');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!isChecked(item.key);
      cb.setAttribute(dataAttr, item.key);
      cb.disabled = state.busy;
      var textWrap = el('span', 'push-row-text');
      textWrap.appendChild(el('span', '', item.label));
      textWrap.appendChild(el('span', 'push-row-meta', item.meta));
      row.appendChild(cb);
      row.appendChild(textWrap);
      box.appendChild(row);
    }
    group.appendChild(box);
    return group;
  }

  function readPrefsFromSheet() {
    var teams = [];
    var teamCbs = bodyEl.querySelectorAll('input[data-push-team]');
    for (var i = 0; i < teamCbs.length; i++) {
      if (teamCbs[i].checked) teams.push(teamCbs[i].getAttribute('data-push-team'));
    }
    var events = { start: false, final: false };
    var evCbs = bodyEl.querySelectorAll('input[data-push-event]');
    for (var j = 0; j < evCbs.length; j++) {
      events[evCbs[j].getAttribute('data-push-event')] = !!evCbs[j].checked;
    }
    return { teams: teams, events: events };
  }

  function setNotice(kind, text) {
    state.notice = text ? { kind: kind, text: text } : null;
  }

  function renderWorkerForm() {
    bodyEl.textContent = '';
    appendStatus(bodyEl);

    bodyEl.appendChild(el(
      'p',
      'push-copy',
      'Connect your Cloudflare Push Worker URL to receive game-start and final-score alerts for St. Louis teams.'
    ));

    var group = el('div', 'push-group');
    group.appendChild(el('label', 'push-label', 'Worker URL'));
    var input = document.createElement('input');
    input.type = 'url';
    input.className = 'push-input';
    input.placeholder = 'https://stl-ledger-push.your-subdomain.workers.dev';
    input.value = loadSavedWorkerUrl() || '';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.disabled = state.busy;
    group.appendChild(input);
    bodyEl.appendChild(group);

    var actions = el('div', 'push-actions');
    var connectBtn = el('button', 'push-btn push-btn-primary', state.busy ? 'Checking…' : 'Connect');
    connectBtn.type = 'button';
    connectBtn.disabled = state.busy;
    connectBtn.addEventListener('click', function() {
      connectWorker(input.value);
    });
    input.addEventListener('keydown', function(ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        connectWorker(input.value);
      }
    });
    actions.appendChild(connectBtn);

    if (state.configured && state.editingWorker) {
      var cancelBtn = el('button', 'push-btn', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.disabled = state.busy;
      cancelBtn.addEventListener('click', function() {
        state.editingWorker = false;
        setNotice(null, '');
        render();
      });
      actions.appendChild(cancelBtn);
    }
    bodyEl.appendChild(actions);

    var note = el('p', 'push-note');
    note.appendChild(document.createTextNode('Not deployed yet? Follow the 5-step guide in '));
    note.appendChild(el('code', '', 'cloudflare-push-worker/README.md'));
    note.appendChild(document.createTextNode(' whenever you are ready, then paste your Worker URL above.'));
    bodyEl.appendChild(note);

    if (window.crypto && window.crypto.subtle) {
      var vapidWrap = el('div', 'push-vapid-box');
      if (!state.generatedVapid) {
        var genLink = el('button', 'push-link-btn', 'Setting up Cloudflare on your phone? Generate VAPID keys here');
        genLink.type = 'button';
        genLink.disabled = state.busy;
        genLink.addEventListener('click', async function() {
          try {
            state.generatedVapid = await generateLocalVapidPair();
            render();
          } catch (e) {
            setNotice('error', e && e.message ? e.message : 'Could not generate keys.');
            render();
          }
        });
        vapidWrap.appendChild(genLink);
      } else {
        vapidWrap.appendChild(el('div', 'push-label', 'Generated on-device (paste as Secrets in Cloudflare)'));
        [['VAPID_PUBLIC_KEY', state.generatedVapid.publicKey], ['VAPID_PRIVATE_KEY', state.generatedVapid.privateKey]].forEach(function(pair) {
          var g = el('div', 'push-group');
          g.appendChild(el('div', 'push-label', pair[0]));
          var row = el('div', 'push-copy-row');
          var valInput = document.createElement('input');
          valInput.type = 'text';
          valInput.readOnly = true;
          valInput.className = 'push-input';
          valInput.value = pair[1];
          valInput.addEventListener('focus', function() { valInput.select(); });
          var copyBtn = el('button', 'push-btn push-copy-btn', 'Copy');
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', async function() {
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(pair[1]);
              } else {
                valInput.select();
                document.execCommand('copy');
              }
              copyBtn.textContent = 'Copied';
              setTimeout(function() { copyBtn.textContent = 'Copy'; }, 1400);
            } catch (err) {
              valInput.select();
            }
          });
          row.appendChild(valInput);
          row.appendChild(copyBtn);
          g.appendChild(row);
          vapidWrap.appendChild(g);
        });
        vapidWrap.appendChild(el('p', 'push-note', 'These keys are kept in memory only and cleared when you close this window.'));
      }
      bodyEl.appendChild(vapidWrap);
    }
  }

  function render() {
    if (!bodyEl) return;
    bodyEl.textContent = '';

    if (isIOSDevice() && !isStandaloneMode()) {
      bodyEl.appendChild(el(
        'div',
        'push-status',
        'On iPhone and iPad, push alerts only work when STL Ledger is opened from your Home Screen.'
      ));
      bodyEl.appendChild(el(
        'p',
        'push-copy',
        'Tap Safari’s Share button, choose Add to Home Screen, then launch the new icon and open Alerts again.'
      ));
      return;
    }

    if (!pushSupported()) {
      bodyEl.appendChild(el(
        'div',
        'push-status is-error',
        'This browser does not support Web Push notifications.'
      ));
      return;
    }

    if (state.editingWorker || !state.configured) {
      renderWorkerForm();
      return;
    }

    var perm = Notification.permission;
    var subscribed = !!(state.subscription && perm === 'granted');
    var prefs = loadPrefs();

    appendStatus(bodyEl);

    if (perm === 'denied') {
      bodyEl.appendChild(el(
        'div',
        'push-status is-error',
        'Notifications are blocked for this site. Re-enable them in your browser or device Settings to turn on alerts.'
      ));
    } else if (subscribed) {
      bodyEl.appendChild(el(
        'div',
        'push-status is-ok',
        'Game alerts are active on this device.'
      ));
    }

    bodyEl.appendChild(buildCheckGroup(
      'Teams',
      TEAMS,
      function(k) { return prefs.teams.indexOf(k) !== -1; },
      'data-push-team'
    ));

    bodyEl.appendChild(buildCheckGroup(
      'Notify when',
      EVENTS,
      function(k) { return prefs.events[k] !== false; },
      'data-push-event'
    ));

    var actions = el('div', 'push-actions');
    if (!subscribed) {
      var enableBtn = el('button', 'push-btn push-btn-primary', state.busy ? 'Enabling…' : 'Enable alerts');
      enableBtn.type = 'button';
      enableBtn.disabled = state.busy || perm === 'denied';
      enableBtn.addEventListener('click', enableAlerts);
      actions.appendChild(enableBtn);
    } else {
      var saveBtn = el('button', 'push-btn push-btn-primary', state.busy ? 'Saving…' : 'Save preferences');
      saveBtn.type = 'button';
      saveBtn.disabled = state.busy;
      saveBtn.addEventListener('click', saveSubscriptionPrefs);
      actions.appendChild(saveBtn);

      var testBtn = el('button', 'push-btn', 'Send test alert');
      testBtn.type = 'button';
      testBtn.disabled = state.busy;
      testBtn.addEventListener('click', sendTestAlert);
      actions.appendChild(testBtn);

      var offBtn = el('button', 'push-btn push-btn-danger', 'Turn off');
      offBtn.type = 'button';
      offBtn.disabled = state.busy;
      offBtn.addEventListener('click', disableAlerts);
      actions.appendChild(offBtn);
    }
    bodyEl.appendChild(actions);

    var foot = el('div', 'push-foot');
    var labelHost = state.workerBase ? state.workerBase.replace(/^https?:\/\//, '') : 'Same-origin API';
    var tag = el('span', 'push-worker-tag', labelHost);
    tag.title = state.workerBase || window.location.origin;
    foot.appendChild(tag);

    var changeBtn = el('button', 'push-link-btn', 'Change Worker URL');
    changeBtn.type = 'button';
    changeBtn.disabled = state.busy;
    changeBtn.addEventListener('click', function() {
      state.editingWorker = true;
      setNotice(null, '');
      render();
    });
    foot.appendChild(changeBtn);
    bodyEl.appendChild(foot);
  }

  async function probeWorker(baseUrl, isSaved) {
    var endpoint = (baseUrl || '') + '/api/push/public-key';
    var data = await fetchJson(endpoint, { cache: 'no-store' });
    if (data && data.configured && data.publicKey) {
      state.workerBase = baseUrl || '';
      state.usingSavedWorker = !!isSaved;
      state.configured = true;
      state.publicKey = String(data.publicKey);
      return true;
    }
    return false;
  }

  async function discoverEndpoint() {
    state.busy = true;
    setNotice('info', 'Checking push service…');
    render();

    var saved = loadSavedWorkerUrl();
    try {
      if (saved) {
        var okSaved = await probeWorker(saved, true);
        if (okSaved) {
          state.editingWorker = false;
          setNotice(null, '');
        } else {
          state.configured = false;
          setNotice('error', 'Worker responded, but VAPID keys are not configured on it yet.');
        }
      } else {
        var okSame = await probeWorker('', false);
        if (okSame) {
          state.editingWorker = false;
          setNotice(null, '');
        } else {
          state.configured = false;
          setNotice(null, '');
        }
      }
    } catch (err) {
      state.configured = false;
      if (saved) {
        setNotice('error', 'Could not reach saved Worker: ' + err.message);
      } else {
        setNotice(null, '');
      }
    } finally {
      state.busy = false;
      await refreshCurrentSubscription();
      render();
    }
  }

  async function connectWorker(rawUrl) {
    var normalized = normalizeWorkerUrl(rawUrl);
    if (!normalized) {
      setNotice('error', 'Enter a valid https:// Worker URL (without query strings or trailing tokens).');
      render();
      return;
    }
    state.busy = true;
    setNotice('info', 'Connecting to Worker…');
    render();
    try {
      var ok = await probeWorker(normalized, true);
      if (!ok) {
        setNotice('error', 'Worker is reachable, but its VAPID secrets are not set up yet.');
      } else {
        saveWorkerUrl(normalized);
        state.editingWorker = false;
        setNotice('ok', 'Worker connected.');
      }
    } catch (err) {
      setNotice('error', 'Could not connect: ' + err.message);
    } finally {
      state.busy = false;
      await refreshCurrentSubscription();
      render();
    }
  }

  async function enableAlerts() {
    var prefs = readPrefsFromSheet();
    if (!prefs.teams.length) {
      setNotice('error', 'Pick at least one team to follow.');
      render();
      return;
    }
    if (!prefs.events.start && !prefs.events.final) {
      setNotice('error', 'Pick at least one alert type (game start or final score).');
      render();
      return;
    }
    savePrefs(prefs);

    state.busy = true;
    setNotice('info', 'Requesting permission…');
    render();

    try {
      var perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setNotice('error', perm === 'denied'
          ? 'Notifications were blocked by the browser.'
          : 'Notification permission was dismissed.');
        return;
      }

      var reg = await getSwRegistration();
      var sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: b64urlToUint8Array(state.publicKey)
        });
      }

      await fetchJson(apiUrl('/api/push/subscribe'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          teams: prefs.teams,
          events: prefs.events
        })
      });

      state.subscription = sub;
      setNotice('ok', 'Alerts enabled. You can send a test alert below.');
    } catch (err) {
      setNotice('error', 'Could not enable alerts: ' + err.message);
    } finally {
      state.busy = false;
      syncNavButton();
      render();
    }
  }

  async function saveSubscriptionPrefs() {
    var prefs = readPrefsFromSheet();
    if (!prefs.teams.length) {
      setNotice('error', 'Pick at least one team, or tap Turn off.');
      render();
      return;
    }
    if (!prefs.events.start && !prefs.events.final) {
      setNotice('error', 'Pick at least one alert type, or tap Turn off.');
      render();
      return;
    }
    savePrefs(prefs);
    if (!state.subscription) return;

    state.busy = true;
    setNotice('info', 'Saving preferences…');
    render();
    try {
      await fetchJson(apiUrl('/api/push/subscribe'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: state.subscription.toJSON(),
          teams: prefs.teams,
          events: prefs.events
        })
      });
      setNotice('ok', 'Preferences saved.');
    } catch (err) {
      setNotice('error', 'Could not save preferences: ' + err.message);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function sendTestAlert() {
    if (!state.subscription) return;
    state.busy = true;
    setNotice('info', 'Sending test alert…');
    render();
    try {
      await fetchJson(apiUrl('/api/push/test'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: state.subscription.toJSON() })
      });
      setNotice('ok', 'Test alert sent.');
    } catch (err) {
      setNotice('error', err.message);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function disableAlerts() {
    state.busy = true;
    setNotice('info', 'Turning off alerts…');
    render();
    try {
      var sub = state.subscription;
      if (sub) {
        try {
          await fetchJson(apiUrl('/api/push/unsubscribe'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: sub.endpoint })
          });
        } catch (e) {}
        try {
          await sub.unsubscribe();
        } catch (e) {}
      }
      state.subscription = null;
      setNotice('info', 'Alerts turned off for this device.');
    } finally {
      state.busy = false;
      syncNavButton();
      render();
    }
  }

  function closeSheet() {
    state.generatedVapid = null;
    if (backdropEl) {
      backdropEl.remove();
      backdropEl = null;
      bodyEl = null;
    }
    if (escHandler) {
      document.removeEventListener('keydown', escHandler);
      escHandler = null;
    }
  }

  function openSheet() {
    closeSheet();
    var nav = document.getElementById('sitenav');
    if (nav) nav.classList.remove('open');

    backdropEl = el('div', 'push-backdrop');
    backdropEl.id = 'stlPushBackdrop';
    backdropEl.setAttribute('role', 'dialog');
    backdropEl.setAttribute('aria-modal', 'true');
    backdropEl.setAttribute('aria-labelledby', 'stlPushTitle');

    var sheet = el('div', 'push-sheet');
    var head = el('div', 'push-head');
    var titleWrap = el('div');
    titleWrap.appendChild(el('div', 'push-kicker', 'Game Notifications'));
    var title = el('h3', 'push-title', 'Alerts');
    title.id = 'stlPushTitle';
    titleWrap.appendChild(title);

    var closeBtn = el('button', 'push-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close alerts dialog');
    closeBtn.addEventListener('click', closeSheet);

    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    bodyEl = el('div', 'push-body');
    sheet.appendChild(head);
    sheet.appendChild(bodyEl);
    backdropEl.appendChild(sheet);

    backdropEl.addEventListener('click', function(ev) {
      if (ev.target === backdropEl) closeSheet();
    });

    escHandler = function(ev) {
      if (ev.key === 'Escape') closeSheet();
    };
    document.addEventListener('keydown', escHandler);

    document.body.appendChild(backdropEl);
    state.editingWorker = false;
    setNotice(null, '');

    if (isIOSDevice() && !isStandaloneMode()) {
      render();
      return;
    }
    if (!pushSupported()) {
      render();
      return;
    }
    discoverEndpoint();
  }

  function mountNavButton() {
    var nav = document.getElementById('sitenav');
    if (!nav || document.getElementById('navAlertsBtn')) return;

    var btn = el('button', 'nav-theme-btn nav-alerts-btn');
    btn.id = 'navAlertsBtn';
    btn.type = 'button';
    btn.appendChild(el('span', 'nav-alerts-label', 'Alerts'));
    btn.appendChild(el('span', 'nav-alerts-dot'));
    btn.addEventListener('click', openSheet);

    var installBtn = document.getElementById('pwaInstallBtn');
    if (installBtn && installBtn.parentNode === nav) {
      nav.insertBefore(btn, installBtn);
    } else {
      nav.appendChild(btn);
    }
    refreshCurrentSubscription();
  }

  window.STL_PUSH = { open: openSheet, close: closeSheet };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountNavButton);
  } else {
    mountNavButton();
  }
})();
