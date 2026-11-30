/* Cloudflare Worker Push Relay for St. Louis Sports Ledger (GitHub Pages PWA)
 * Zero-dependency Web Crypto VAPID (RFC 8292) + aes128gcm (RFC 8291) Web Push sender
 * and scheduled live scoreboard / coaching change monitor.
 */

const VALID_TEAMS = new Set(['cardinals', 'blues', 'city-sc', 'battlehawks']);

const MONITOR_TEAMS = [
  { key: 'cardinals', id: '24', label: 'Cardinals', url: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard' },
  { key: 'blues', id: '19', label: 'Blues', url: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard' },
  { key: 'city-sc', id: '21812', label: 'CITY SC', url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/scoreboard' },
  { key: 'battlehawks', id: '112651', label: 'Battlehawks', url: 'https://site.api.espn.com/apis/site/v2/sports/football/ufl/scoreboard' }
];

const UTF8 = new TextEncoder();

function bytesToBase64Url(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const clean = String(str || '')
    .trim()
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const pad = '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob((clean + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function normalizeVapidKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function isValidPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) return false;
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  return (
    host === 'web.push.apple.com' ||
    host.endsWith('.push.apple.com') ||
    host === 'fcm.googleapis.com' ||
    host === 'android.googleapis.com' ||
    host === 'updates.push.services.mozilla.com' ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.notify.windows.com')
  );
}

function isValidPushKey(val) {
  return typeof val === 'string' && /^[A-Za-z0-9_+/\-]{8,256}={0,2}$/.test(val);
}

function sanitizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const teams = Array.isArray(src.teams)
    ? Array.from(new Set(src.teams.filter((t) => typeof t === 'string' && VALID_TEAMS.has(t))))
    : ['cardinals', 'blues', 'city-sc', 'battlehawks'];
  return {
    teams,
    gameStart: src.gameStart !== false,
    liveScoring: src.liveScoring !== false,
    finalScores: src.finalScores !== false,
    coachingChanges: src.coachingChanges !== false
  };
}

async function subIdFor(endpoint) {
  const hash = await crypto.subtle.digest('SHA-256', UTF8.encode(String(endpoint)));
  const bytes = new Uint8Array(hash).slice(0, 12);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || 'https://stljakeh.github.io')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (!origin || (!allowed.includes(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };
}

function jsonResponse(body, status, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders
    }
  });
}

function getVapidConfig(env) {
  const publicKey = normalizeVapidKey(env.VAPID_PUBLIC_KEY);
  const privateKey = normalizeVapidKey(env.VAPID_PRIVATE_KEY);
  const rawSub = String(env.VAPID_SUBJECT || '').trim();
  const subject = /^(mailto:|https:\/\/)/i.test(rawSub) ? rawSub : 'mailto:alerts@stlsportsledger.local';
  if (!publicKey || !privateKey) {
    throw new Error('Missing VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY worker secret');
  }
  const pubBytes = base64UrlToBytes(publicKey);
  const privBytes = base64UrlToBytes(privateKey);
  if (pubBytes.length !== 65 || pubBytes[0] !== 4 || privBytes.length !== 32) {
    throw new Error('Invalid VAPID key length (expected 65-byte uncompressed public key and 32-byte private key)');
  }
  return { publicKey, privateKey, pubBytes, privBytes, subject };
}

async function createVapidAuthHeader(endpoint, vapid) {
  const url = new URL(endpoint);
  const headerB64 = bytesToBase64Url(UTF8.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payloadB64 = bytesToBase64Url(
    UTF8.encode(JSON.stringify({ aud: url.origin, exp, sub: vapid.subject }))
  );
  const unsigned = `${headerB64}.${payloadB64}`;

  const x = bytesToBase64Url(vapid.pubBytes.slice(1, 33));
  const y = bytesToBase64Url(vapid.pubBytes.slice(33, 65));
  const d = bytesToBase64Url(vapid.privBytes);

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    UTF8.encode(unsigned)
  );
  const jwt = `${unsigned}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

export async function encryptWebPushPayload(subscription, payloadText) {
  const uaPublicBytes = base64UrlToBytes(subscription.keys.p256dh);
  const authSecretBytes = base64UrlToBytes(subscription.keys.auth);
  if (uaPublicBytes.length !== 65 || authSecretBytes.length !== 16) {
    throw new Error('Invalid subscriber encryption keys');
  }

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey },
    asKeyPair.privateKey,
    256
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikmBaseKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveBits']);
  const keyInfo = concatBytes(UTF8.encode('WebPush: info\x00'), uaPublicBytes, asPublicBytes);
  const ikm = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: authSecretBytes, info: keyInfo },
    ikmBaseKey,
    256
  );

  const prkKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const cekBits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: UTF8.encode('Content-Encoding: aes128gcm\x00') },
    prkKey,
    128
  );
  const nonceBits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: UTF8.encode('Content-Encoding: nonce\x00') },
    prkKey,
    96
  );

  const aesKey = await crypto.subtle.importKey('raw', cekBits, 'AES-GCM', false, ['encrypt']);
  const plaintext = concatBytes(UTF8.encode(payloadText), new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonceBits }, aesKey, plaintext)
  );

  const header = new Uint8Array(21 + asPublicBytes.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

async function sendWebPush(env, record, payload) {
  const vapid = getVapidConfig(env);
  const authHeader = await createVapidAuthHeader(record.endpoint, vapid);
  const body = await encryptWebPushPayload(record, JSON.stringify(payload));

  const resp = await fetch(record.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '3600',
      'Urgency': 'high'
    },
    body
  });

  if (resp.status === 404 || resp.status === 410) {
    await env.PUSH_KV.delete(`sub:${record.id}`);
    return { ok: false, gone: true, status: resp.status };
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    return { ok: false, status: resp.status, message: errText || `Push service returned ${resp.status}` };
  }
  return { ok: true };
}

async function listAllSubscriptions(env) {
  const records = [];
  let cursor;
  do {
    const page = await env.PUSH_KV.list({ prefix: 'sub:', cursor });
    const values = await Promise.all(page.keys.map((k) => env.PUSH_KV.get(k.name, 'json')));
    for (const v of values) {
      if (v && isValidPushEndpoint(v.endpoint) && v.keys) records.push(v);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return records;
}

function extractTeamGameState(scoreboardData, teamId) {
  const events = Array.isArray(scoreboardData && scoreboardData.events) ? scoreboardData.events : [];
  for (const ev of events) {
    const comp = ev.competitions && ev.competitions[0];
    const competitors = (comp && comp.competitors) || [];
    const us = competitors.find((c) => String(c.team && c.team.id) === String(teamId));
    if (!us) continue;
    const opp = competitors.find((c) => String(c.team && c.team.id) !== String(teamId));
    const st = (comp && comp.status && comp.status.type) || {};
    return {
      eventId: String(ev.id || ''),
      state: st.state || 'pre',
      detail: st.shortDetail || st.detail || '',
      ourScore: us.score != null ? String(us.score) : '0',
      oppScore: opp && opp.score != null ? String(opp.score) : '0',
      oppName: (opp && opp.team && (opp.team.shortDisplayName || opp.team.abbreviation || opp.team.displayName)) || 'Opponent'
    };
  }
  return null;
}

async function runMonitor(env) {
  const subs = await listAllSubscriptions(env);
  if (!subs.length) return;

  const prevGames = (await env.PUSH_KV.get('state:games', 'json')) || {};
  const nextGames = { ...prevGames };
  const alerts = [];

  await Promise.allSettled(
    MONITOR_TEAMS.map(async (team) => {
      try {
        const resp = await fetch(team.url, { headers: { 'User-Agent': 'stlsportsledger-push-worker/1.0' } });
        if (!resp.ok) return;
        const data = await resp.json();
        const cur = extractTeamGameState(data, team.id);
        if (!cur) return;
        const prev = prevGames[team.key];
        nextGames[team.key] = cur;
        if (!prev || prev.eventId !== cur.eventId) return;

        const scoreLine = `${team.label} ${cur.ourScore}, ${cur.oppName} ${cur.oppScore}`;
        if (prev.state === 'pre' && cur.state === 'in') {
          alerts.push({
            filter: (r) => r.prefs.teams.includes(team.key) && r.prefs.gameStart,
            payload: {
              title: `${team.label} Game Started`,
              body: `vs ${cur.oppName}${cur.detail ? ' · ' + cur.detail : ''}`,
              url: '/Sports/dashboard.html',
              tag: `stl-start-${team.key}-${cur.eventId}`
            }
          });
        } else if (cur.state === 'in' && (prev.ourScore !== cur.ourScore || prev.oppScore !== cur.oppScore)) {
          alerts.push({
            filter: (r) => r.prefs.teams.includes(team.key) && r.prefs.liveScoring,
            payload: {
              title: `${team.label} Score Update`,
              body: `${scoreLine}${cur.detail ? ' (' + cur.detail + ')' : ''}`,
              url: '/Sports/dashboard.html',
              tag: `stl-live-${team.key}-${cur.eventId}`
            }
          });
        } else if (prev.state !== 'post' && cur.state === 'post') {
          alerts.push({
            filter: (r) => r.prefs.teams.includes(team.key) && r.prefs.finalScores,
            payload: {
              title: `Final · ${team.label}`,
              body: `${scoreLine}${cur.detail ? ' · ' + cur.detail : ''}`,
              url: '/Sports/dashboard.html',
              tag: `stl-final-${team.key}-${cur.eventId}`
            }
          });
        }
      } catch {}
    })
  );

  await env.PUSH_KV.put('state:games', JSON.stringify(nextGames));

  // Optional coaching move check against published GitHub Pages coaches snapshot (~every 15m)
  const coachState = (await env.PUSH_KV.get('state:coaches', 'json')) || { lastCheckedAt: 0, names: {} };
  const now = Date.now();
  if (now - (coachState.lastCheckedAt || 0) >= 15 * 60 * 1000) {
    const nextNames = { ...(coachState.names || {}) };
    try {
      const siteOrigin = String(env.SITE_ORIGIN || 'https://stljakeh.github.io').replace(/\/+$/, '');
      const resp = await fetch(`${siteOrigin}/Sports/data/coaches.json`, { headers: { 'Cache-Control': 'no-cache' } });
      if (resp.ok) {
        const data = await resp.json();
        for (const c of data.coaches || []) {
          if (!c || !c.id || !c.name) continue;
          const prevName = nextNames[c.id];
          nextNames[c.id] = c.name;
          if (prevName && prevName !== c.name) {
            alerts.push({
              filter: (r) => r.prefs.coachingChanges,
              payload: {
                title: `Coaching Update · ${c.team}`,
                body: `${c.name} is now ${c.role}`,
                url: '/Sports/coaches.html',
                tag: `stl-coach-${c.id}`
              }
            });
          }
        }
      }
    } catch {}
    await env.PUSH_KV.put('state:coaches', JSON.stringify({ lastCheckedAt: now, names: nextNames }));
  }

  for (const item of alerts) {
    const targets = subs.filter(item.filter);
    await Promise.allSettled(targets.map((rec) => sendWebPush(env, rec, item.payload)));
  }
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'GET' && path === '/api/push/public-key') {
      try {
        const vapid = getVapidConfig(env);
        return jsonResponse({ publicKey: vapid.publicKey, persistentVapid: true }, 200, cors);
      } catch (err) {
        return jsonResponse({ error: err.message }, 500, cors);
      }
    }

    if (request.method === 'POST' && path === '/api/push/status') {
      const body = await request.json().catch(() => null);
      const endpoint = body && body.endpoint;
      if (!isValidPushEndpoint(endpoint)) {
        return jsonResponse({ error: 'Invalid push endpoint' }, 400, cors);
      }
      const id = await subIdFor(endpoint);
      const existing = await env.PUSH_KV.get(`sub:${id}`, 'json');
      return jsonResponse({ subscribed: Boolean(existing), prefs: existing ? existing.prefs : null }, 200, cors);
    }

    if (request.method === 'POST' && path === '/api/push/subscribe') {
      const body = await request.json().catch(() => null);
      const sub = body && body.subscription;
      if (
        !sub ||
        typeof sub !== 'object' ||
        !isValidPushEndpoint(sub.endpoint) ||
        !sub.keys ||
        !isValidPushKey(sub.keys.p256dh) ||
        !isValidPushKey(sub.keys.auth)
      ) {
        return jsonResponse({ error: 'Invalid Web Push subscription' }, 400, cors);
      }
      const id = await subIdFor(sub.endpoint);
      const prefs = sanitizePrefs(body && body.prefs);
      const record = {
        id,
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
        prefs,
        updatedAt: new Date().toISOString()
      };
      await env.PUSH_KV.put(`sub:${id}`, JSON.stringify(record));
      return jsonResponse({ ok: true, id, prefs }, 200, cors);
    }

    if (request.method === 'POST' && path === '/api/push/unsubscribe') {
      const body = await request.json().catch(() => null);
      const endpoint = body && body.endpoint;
      if (!isValidPushEndpoint(endpoint)) {
        return jsonResponse({ error: 'Invalid push endpoint' }, 400, cors);
      }
      const id = await subIdFor(endpoint);
      await env.PUSH_KV.delete(`sub:${id}`);
      return jsonResponse({ ok: true }, 200, cors);
    }

    if (request.method === 'POST' && path === '/api/push/test') {
      const body = await request.json().catch(() => null);
      const endpoint = body && body.endpoint;
      if (!isValidPushEndpoint(endpoint)) {
        return jsonResponse({ error: 'Invalid push endpoint' }, 400, cors);
      }
      const id = await subIdFor(endpoint);
      const record = await env.PUSH_KV.get(`sub:${id}`, 'json');
      if (!record) {
        return jsonResponse({ error: 'Device is not subscribed' }, 404, cors);
      }
      const result = await sendWebPush(env, record, {
        title: 'STL Sports Ledger',
        body: 'Mobile push alerts are active on your iPhone for St. Louis scores and coaching news.',
        url: '/Sports/dashboard.html',
        tag: 'stl-ledger-test'
      });
      if (result.gone) {
        return jsonResponse({ error: 'Push subscription expired' }, 410, cors);
      }
      if (!result.ok) {
        return jsonResponse({ error: result.message || 'Push delivery failed' }, 502, cors);
      }
      return jsonResponse({ ok: true }, 200, cors);
    }

    return jsonResponse({ error: 'Not found' }, 404, cors);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runMonitor(env));
  }
};
