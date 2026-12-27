/**
 * St. Louis Sports Ledger — Cloudflare Web Push Worker
 *
 * Pure Web Crypto (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) with zero npm deps.
 *
 * Endpoints:
 *   GET  /api/push/public-key   -> { configured, publicKey }
 *   POST /api/push/subscribe    -> saves/updates a browser push subscription in KV
 *   POST /api/push/unsubscribe  -> removes a subscription from KV
 *   POST /api/push/test         -> sends a single test push to the caller's subscription
 *
 * Scheduled Cron (every 5 min):
 *   Polls ESPN scoreboards for Cardinals (MLB), Blues (NHL), CITY SC (MLS), and
 *   Battlehawks (UFL), and notifies matching subscribers once per game start/final.
 */

const TRACKED_TEAMS = [
  { key: 'cardinals',   name: 'Cardinals',   sport: 'baseball', league: 'mlb',   id: '24',     url: '/Sports/dashboard.html' },
  { key: 'blues',       name: 'Blues',       sport: 'hockey',   league: 'nhl',   id: '19',     url: '/Sports/dashboard.html' },
  { key: 'city-sc',     name: 'CITY SC',     sport: 'soccer',   league: 'usa.1', id: '21812',  url: '/Sports/dashboard.html' },
  { key: 'battlehawks', name: 'Battlehawks', sport: 'football', league: 'ufl',   id: '112651', url: '/Sports/dashboard.html' }
];

const VALID_TEAM_KEYS = new Set(TRACKED_TEAMS.map((t) => t.key));
const ALLOWED_PUSH_HOST_RE = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9-]+\.push\.services\.mozilla\.com|android\.googleapis\.com)$/i;
const TEST_COOLDOWN_SEC = 15;
const KV_MIN_TTL_SEC = 60;
const SENT_TTL_SEC = 48 * 3600;
const SUB_TTL_SEC = 180 * 24 * 3600;

/* ---------- Base64url & byte helpers ---------- */

function b64urlEncode(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const clean = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  let len = 0;
  for (const a of arrays) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

async function sha256Hex(str) {
  const data = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, dataBytes);
  return new Uint8Array(sig);
}

/* ---------- RFC 8292 VAPID ES256 JWT ---------- */

function getVapidConfig(env) {
  const publicKey = String(env?.VAPID_PUBLIC_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  const privateKey = String(env?.VAPID_PRIVATE_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  let subject = String(env?.VAPID_SUBJECT || '').trim().replace(/^['"]|['"]$/g, '');
  if (subject && !/^(mailto:|https?:\/\/)/i.test(subject)) {
    subject = subject.includes('@') ? `mailto:${subject}` : `https://${subject}`;
  }
  return { publicKey, privateKey, subject };
}

function vapidConfigured(env) {
  const v = getVapidConfig(env);
  return !!(v.publicKey && v.privateKey && v.subject);
}

async function importVapidPrivateKey(pubB64, privB64) {
  const pubBytes = b64urlDecode(pubB64);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 key');
  }
  const x = b64urlEncode(pubBytes.slice(1, 33));
  const y = b64urlEncode(pubBytes.slice(33, 65));
  return crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d: privB64, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

async function createVapidHeader(endpoint, env) {
  const vapid = getVapidConfig(env);
  const origin = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify({
    aud: origin,
    exp,
    sub: vapid.subject
  })));
  const unsigned = `${header}.${payload}`;
  const key = await importVapidPrivateKey(vapid.publicKey, vapid.privateKey);
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(unsigned)
  );
  const jwt = `${unsigned}.${b64urlEncode(sig)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

/* ---------- RFC 8291 Web Push Payload Encryption (aes128gcm) ---------- */

export async function encryptWebPushPayload(subscription, payloadJson) {
  const uaPublicBytes = b64urlDecode(subscription.keys.p256dh);
  const authSecret = b64urlDecode(subscription.keys.auth);
  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Invalid p256dh key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid auth secret');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, asKeyPair.privateKey, 256)
  );

  const enc = new TextEncoder();
  const prkKey = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes, new Uint8Array([1]));
  const ikm = await hmacSha256(prkKey, keyInfo);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concatBytes(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const plaintext = concatBytes(enc.encode(payloadJson), new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext)
  );

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096, false);
  const idlen = new Uint8Array([asPublicBytes.length]);
  return concatBytes(salt, rs, idlen, asPublicBytes, ciphertext);
}

async function sendWebPush(subscription, payloadObj, env, urgency = 'normal') {
  const body = await encryptWebPushPayload(subscription, JSON.stringify(payloadObj));
  const authHeader = await createVapidHeader(subscription.endpoint, env);
  return fetch(subscription.endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Authorization': authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '3600',
      'Urgency': urgency
    },
    body
  });
}

/* ---------- Validation & CORS ---------- */

function matchAllowedOrigin(origin, env) {
  if (!origin) return null;
  const normOrigin = origin.trim().replace(/\/+$/, '').toLowerCase();
  const raw = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
  for (const pat of raw) {
    if (pat === '*') return '*';
    if (pat === normOrigin) return origin;
    if (pat.startsWith('https://*.') || pat.startsWith('*.')) {
      const suffix = pat.startsWith('https://*.')
        ? pat.slice('https://*'.length)
        : pat.slice('*'.length);
      if (normOrigin.startsWith('https://') && normOrigin.endsWith(suffix)) {
        const host = normOrigin.slice('https://'.length);
        if (!host.includes('/')) return origin;
      }
    }
  }
  return null;
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = matchAllowedOrigin(origin, env);
  const h = {
    'Vary': 'Origin',
    'Cache-Control': 'no-store'
  };
  if (allowed) {
    h['Access-Control-Allow-Origin'] = allowed;
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

function jsonResp(data, status, req, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(req, env)
    }
  });
}

function validateSubscription(sub) {
  if (!sub || typeof sub !== 'object') return 'Missing subscription';
  if (typeof sub.endpoint !== 'string' || sub.endpoint.length > 1024) return 'Invalid endpoint';
  let parsed;
  try {
    parsed = new URL(sub.endpoint);
  } catch {
    return 'Malformed endpoint URL';
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_PUSH_HOST_RE.test(parsed.hostname)) {
    return 'Unsupported push service endpoint';
  }
  const p256dh = sub.keys && sub.keys.p256dh;
  const auth = sub.keys && sub.keys.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return 'Missing subscription keys';
  try {
    const pubBytes = b64urlDecode(p256dh);
    if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) return 'Invalid p256dh key';
    if (b64urlDecode(auth).length !== 16) return 'Invalid auth key length';
  } catch {
    return 'Malformed subscription keys';
  }
  return null;
}

function sanitizePrefs(body) {
  const rawTeams = Array.isArray(body.teams) ? body.teams : Array.from(VALID_TEAM_KEYS);
  const teams = rawTeams.filter((t) => typeof t === 'string' && VALID_TEAM_KEYS.has(t));
  const rawEvents = body.events && typeof body.events === 'object' ? body.events : {};
  return {
    teams: teams.length ? Array.from(new Set(teams)) : [],
    events: {
      start: rawEvents.start !== false,
      final: rawEvents.final !== false
    }
  };
}

/* ---------- Scheduled Game Polling ---------- */

function scoreText(c) {
  if (!c || c.score == null) return '';
  if (typeof c.score === 'object') return String(c.score.displayValue ?? c.score.value ?? '');
  return String(c.score);
}

async function fetchTeamEvents(team) {
  const url = `https://site.api.espn.com/apis/site/v2/sports/${team.sport}/${team.league}/teams/${team.id}`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'stl-ledger-push/1.0' }
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  const events = [];
  if (Array.isArray(data?.team?.nextEvent)) events.push(...data.team.nextEvent);

  // Also check recent scoreboard around today for finals
  const sbUrl = `https://site.api.espn.com/apis/site/v2/sports/${team.sport}/${team.league}/scoreboard`;
  try {
    const sbResp = await fetch(sbUrl, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'stl-ledger-push/1.0' }
    });
    if (sbResp.ok) {
      const sb = await sbResp.json();
      for (const ev of (sb.events || [])) {
        const comps = ev.competitions?.[0]?.competitors || [];
        if (comps.some((c) => String(c.team?.id) === team.id)) {
          events.push(ev);
        }
      }
    }
  } catch {}

  const byId = new Map();
  for (const ev of events) {
    if (ev && ev.id) byId.set(String(ev.id), ev);
  }
  return Array.from(byId.values());
}

async function collectAlerts(env) {
  const alerts = [];
  const nowMs = Date.now();

  for (const team of TRACKED_TEAMS) {
    let events = [];
    try {
      events = await fetchTeamEvents(team);
    } catch {
      continue;
    }

    for (const ev of events) {
      const comp = ev.competitions?.[0];
      if (!comp) continue;
      const st = comp.status?.type || {};
      const state = st.state || '';
      const comps = comp.competitors || [];
      const us = comps.find((c) => String(c.team?.id) === team.id);
      const opp = comps.find((c) => String(c.team?.id) !== team.id);
      if (!us || !opp) continue;

      const oppName = opp.team?.shortDisplayName || opp.team?.abbreviation || 'Opponent';
      const vs = us.homeAway === 'home' ? 'vs' : 'at';
      const startMs = Date.parse(ev.date || '');

      if (state === 'in' || (state === 'pre' && Number.isFinite(startMs) && startMs - nowMs <= 10 * 60 * 1000 && startMs - nowMs >= -5 * 60 * 1000)) {
        const sentKey = `sent:${team.key}:${ev.id}:start`;
        if (!(await env.SUBSCRIPTIONS.get(sentKey))) {
          alerts.push({
            sentKey,
            teamKey: team.key,
            eventType: 'start',
            payload: {
              title: `${team.name} Game Starting`,
              body: `${team.name} ${vs} ${oppName}`,
              tag: `${team.key}-${ev.id}-start`,
              url: team.url
            }
          });
        }
      } else if (state === 'post' && st.completed === true) {
        if (Number.isFinite(startMs) && nowMs - startMs > 18 * 3600 * 1000) continue;
        const sentKey = `sent:${team.key}:${ev.id}:final`;
        if (!(await env.SUBSCRIPTIONS.get(sentKey))) {
          const ourS = scoreText(us);
          const oppS = scoreText(opp);
          const outcome = us.winner === true ? 'WIN' : (opp.winner === true ? 'LOSS' : 'FINAL');
          const detail = (ourS && oppS) ? `${outcome}: ${ourS}–${oppS} ${vs} ${oppName}` : `Final ${vs} ${oppName}`;
          alerts.push({
            sentKey,
            teamKey: team.key,
            eventType: 'final',
            payload: {
              title: `${team.name} Final`,
              body: detail,
              tag: `${team.key}-${ev.id}-final`,
              url: team.url
            }
          });
        }
      }
    }
  }
  return alerts;
}

async function runScheduledAlerts(env) {
  if (!vapidConfigured(env) || !env.SUBSCRIPTIONS) return;
  const alerts = await collectAlerts(env);
  if (!alerts.length) return;

  const allKeys = [];
  let cursor;
  do {
    const page = await env.SUBSCRIPTIONS.list(cursor ? { prefix: 'sub:', cursor } : { prefix: 'sub:' });
    if (Array.isArray(page.keys)) allKeys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const records = [];
  for (const key of allKeys) {
    const raw = await env.SUBSCRIPTIONS.get(key.name);
    if (!raw) continue;
    try {
      records.push({ kvKey: key.name, data: JSON.parse(raw) });
    } catch {}
  }

  for (const alert of alerts) {
    await env.SUBSCRIPTIONS.put(alert.sentKey, '1', { expirationTtl: SENT_TTL_SEC });
    const targets = records.filter(({ data }) =>
      Array.isArray(data.teams) &&
      data.teams.includes(alert.teamKey) &&
      data.events &&
      data.events[alert.eventType] !== false
    );
    await Promise.allSettled(
      targets.map(async ({ kvKey, data }) => {
        try {
          const resp = await sendWebPush(data.subscription, alert.payload, env);
          if (resp.status === 404 || resp.status === 410) {
            await env.SUBSCRIPTIONS.delete(kvKey);
          }
        } catch {}
      })
    );
  }
}

/* ---------- HTTP Router ---------- */

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url);

      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(req, env) });
      }

      if (url.pathname === '/api/push/public-key' && req.method === 'GET') {
        if (!vapidConfigured(env)) {
          return jsonResp({ configured: false, publicKey: '' }, 200, req, env);
        }
        return jsonResp({ configured: true, publicKey: getVapidConfig(env).publicKey }, 200, req, env);
      }

    if (url.pathname === '/api/push/subscribe' && req.method === 'POST') {
      if (!vapidConfigured(env)) {
        return jsonResp({ error: 'VAPID keys are not configured on this Worker yet.' }, 503, req, env);
      }
      if (!env.SUBSCRIPTIONS) {
        return jsonResp({ error: 'Push storage is not configured on this Worker.' }, 500, req, env);
      }
      let body;
      try {
        body = await req.json();
      } catch {
        return jsonResp({ error: 'Invalid JSON body' }, 400, req, env);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return jsonResp({ error: 'Invalid JSON body' }, 400, req, env);
      }
      const err = validateSubscription(body.subscription);
      if (err) return jsonResp({ error: err }, 400, req, env);

      const prefs = sanitizePrefs(body);
      const id = await sha256Hex(body.subscription.endpoint);
      await env.SUBSCRIPTIONS.put(
        `sub:${id}`,
        JSON.stringify({
          subscription: {
            endpoint: body.subscription.endpoint,
            keys: {
              p256dh: body.subscription.keys.p256dh,
              auth: body.subscription.keys.auth
            }
          },
          teams: prefs.teams,
          events: prefs.events,
          updatedAt: new Date().toISOString()
        }),
        { expirationTtl: SUB_TTL_SEC }
      );
      return jsonResp({ ok: true, teams: prefs.teams, events: prefs.events }, 200, req, env);
    }

    if (url.pathname === '/api/push/unsubscribe' && req.method === 'POST') {
      if (!env.SUBSCRIPTIONS) {
        return jsonResp({ error: 'Push storage is not configured on this Worker.' }, 500, req, env);
      }
      let body;
      try {
        body = await req.json();
      } catch {
        return jsonResp({ error: 'Invalid JSON body' }, 400, req, env);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return jsonResp({ error: 'Invalid JSON body' }, 400, req, env);
      }
      const endpoint = body.endpoint || (body.subscription && body.subscription.endpoint);
      if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 1024) {
        return jsonResp({ error: 'Invalid endpoint' }, 400, req, env);
      }
      const id = await sha256Hex(endpoint);
      await env.SUBSCRIPTIONS.delete(`sub:${id}`);
      return jsonResp({ ok: true }, 200, req, env);
    }

    if (url.pathname === '/api/push/test' && req.method === 'POST') {
      if (!vapidConfigured(env)) {
        return jsonResp({ error: 'VAPID keys are not configured on this Worker yet.' }, 503, req, env);
      }
      if (!env.SUBSCRIPTIONS) {
        return jsonResp({ error: 'Push storage is not configured on this Worker.' }, 500, req, env);
      }
      let body;
      try {
        body = await req.json();
      } catch {
        return jsonResp({ error: 'Invalid JSON body' }, 400, req, env);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return jsonResp({ error: 'Invalid JSON body' }, 400, req, env);
      }
      const err = validateSubscription(body.subscription);
      if (err) return jsonResp({ error: err }, 400, req, env);

      const id = await sha256Hex(body.subscription.endpoint);
      const rateKey = `rate:test:${id}`;
      const lastTs = Number(await env.SUBSCRIPTIONS.get(rateKey));
      const nowMs = Date.now();
      if (Number.isFinite(lastTs) && nowMs - lastTs < TEST_COOLDOWN_SEC * 1000) {
        return jsonResp({ error: 'Please wait a few seconds before sending another test alert.' }, 429, req, env);
      }
      await env.SUBSCRIPTIONS.put(rateKey, String(nowMs), { expirationTtl: KV_MIN_TTL_SEC });

      let resp;
      try {
        resp = await sendWebPush(
          body.subscription,
          {
            title: 'St. Louis Sports Ledger',
            body: 'Test alert delivered — game alerts are active.',
            tag: 'stl-ledger-test',
            url: '/Sports/dashboard.html'
          },
          env,
          'high'
        );
      } catch (pushErr) {
        console.error('Push delivery error:', pushErr && pushErr.message ? pushErr.message : pushErr);
        return jsonResp({ error: 'Push delivery failed' }, 502, req, env);
      }
      if (resp.status === 404 || resp.status === 410) {
        await env.SUBSCRIPTIONS.delete(`sub:${id}`);
        return jsonResp({ error: 'Push subscription expired; please re-enable alerts.' }, 410, req, env);
      }
      if (!resp.ok) {
        let detail = '';
        try {
          detail = (await resp.text()).replace(/\s+/g, ' ').trim().slice(0, 140);
        } catch {}
        console.error('Push service rejected request:', resp.status, detail);
        return jsonResp(
          { error: `Push service returned HTTP ${resp.status}` },
          502,
          req,
          env
        );
      }
      return jsonResp({ ok: true }, 200, req, env);
    }

    return jsonResp({ error: 'Not found' }, 404, req, env);
    } catch (unhandled) {
      console.error('Unhandled Worker error:', unhandled && unhandled.message ? unhandled.message : unhandled);
      return jsonResp({ error: 'Unexpected Worker error' }, 500, req, env);
    }
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runScheduledAlerts(env));
  }
};
