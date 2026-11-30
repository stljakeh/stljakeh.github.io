import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import net from 'net';
import * as webpush from 'web-push';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '16kb' }));
const PORT = Number(process.env.PORT) || 3000;

const PUSH_ALLOWED_ORIGINS = new Set([
  'https://stljakeh.github.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  ...String(process.env.PUSH_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
]);

app.use('/api/push', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && PUSH_ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

const COACHES_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'coaches.json');
const COACHES_CACHE_TTL_MS = 10 * 60 * 1000;
let coachesCache = { at: 0, payload: null };

const BATTLEHAWKS_LEADERS_PATH = path.join(__dirname, 'Sports', 'data', 'battlehawks-leaders.json');
const BATTLEHAWKS_CACHE_TTL_MS = 10 * 60 * 1000;
let battlehawksCache = { at: 0, payload: null };

function normalizeName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019']/g, "'")
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function initialsFor(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function cleanWikiValue(raw) {
  if (!raw) return '';
  let s = String(raw)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/'''?/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,;\s]+|[,;\s]+$/g, '')
    .trim();
  if (/^(vacant|tbd|tba|none|n\/a|-+|—+)$/i.test(s)) return '';
  return s;
}

function parseInfoboxField(wikitext, fields) {
  if (!wikitext) return { value: '', linkTitle: '' };
  for (const field of fields) {
    const re = new RegExp('^\\|\\s*' + field + '\\s*=\\s*(.+)$', 'im');
    const m = wikitext.match(re);
    if (!m) continue;
    const raw = m[1].split(/\n\|/)[0].trim();
    const linkMatch = raw.match(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/);
    const linkTitle = linkMatch ? linkMatch[1].trim() : '';
    const value = cleanWikiValue(raw);
    if (value) return { value, linkTitle };
  }
  return { value: '', linkTitle: '' };
}

function parseBirthDate(wikitext) {
  if (!wikitext) return '';
  const m = wikitext.match(/\{\{birth\s+date(?:\s+and\s+age)?\|(?:[^|{}]*\|)*?(\d{4})\|(\d{1,2})\|(\d{1,2})/i);
  if (!m) return '';
  const y = m[1];
  const mo = String(m[2]).padStart(2, '0');
  const d = String(m[3]).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

async function fetchJson(url, ms = 6000) {
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(ms),
    headers: { 'User-Agent': 'stljakeh.github.io-coaches/1.0' }
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function detectCoachForTeam(coach) {
  const src = coach.sources || {};
  let detected = null;
  let sourceLabel = '';

  // 1. Official MLB Stats API for Cardinals Manager
  if (src.mlbCoaches) {
    try {
      const data = await fetchJson(src.mlbCoaches);
      const mgr = (data.roster || []).find(
        (r) => r.jobId === 'MNGR' || /^manager$/i.test(r.job || '')
      );
      if (mgr && mgr.person && mgr.person.fullName) {
        detected = { name: mgr.person.fullName.trim(), linkTitle: '' };
        sourceLabel = 'MLB Stats API';
      }
    } catch {}
  }

  // 2. ESPN Roster API for NHL / MLB head coach
  if (!detected && src.espnRoster) {
    try {
      const data = await fetchJson(src.espnRoster);
      const c0 = Array.isArray(data.coach) ? data.coach[0] : null;
      if (c0 && (c0.firstName || c0.lastName)) {
        detected = {
          name: [c0.firstName, c0.lastName].filter(Boolean).join(' ').trim(),
          linkTitle: ''
        };
        sourceLabel = 'ESPN Roster API';
      }
    } catch {}
  }

  // 3. Wikipedia team infobox (primary for MLS/UFL, fallback for NHL/MLB)
  if (!detected && src.wikiTitle) {
    try {
      const url =
        'https://en.wikipedia.org/w/api.php?action=query&titles=' +
        encodeURIComponent(src.wikiTitle) +
        '&redirects=1&prop=revisions&rvprop=content&rvslots=main&rvsection=0&format=json';
      const data = await fetchJson(url);
      const pages = Object.values(data.query?.pages || {});
      const wikitext = pages[0]?.revisions?.[0]?.slots?.main?.['*'] || '';
      const parsed = parseInfoboxField(wikitext, src.wikiFields || ['coach', 'head_coach', 'manager']);
      if (parsed.value) {
        detected = { name: parsed.value, linkTitle: parsed.linkTitle };
        sourceLabel = 'Wikipedia';
      }
    } catch {}
  }

  return detected ? { ...detected, sourceLabel } : null;
}

async function fetchLiveTeamRecord(coach) {
  const src = coach.sources || {};
  if (!src.espnTeam) return null;
  try {
    const data = await fetchJson(src.espnTeam);
    const team = data.team;
    const item = team?.record?.items?.[0];
    if (!item || !Array.isArray(item.stats)) return null;
    const stat = (name) => {
      const s = item.stats.find((x) => x.name === name);
      return s && typeof s.value === 'number' ? s.value : null;
    };
    return {
      wins: stat('wins'),
      losses: stat('losses'),
      ties: stat('ties'),
      otLosses: stat('otLosses'),
      gamesPlayed: stat('gamesPlayed'),
      points: stat('points'),
      winPercent: stat('winPercent'),
      summary: item.summary || '',
      standingSummary: team.standingSummary || ''
    };
  } catch {
    return null;
  }
}

async function fetchNewCoachProfile(baseCoach, detected, liveRecord) {
  const wikiLookup = detected.linkTitle || detected.name;
  let birthDate = '';
  let birthPlace = '—';
  let almaMater = '—';
  let bio = `${detected.name} was detected via ${detected.sourceLabel} as the ${baseCoach.role.toLowerCase()} of the ${baseCoach.team}.`;
  let headshot = '';
  let careerRows = [];

  try {
    const [infoRes, sumRes] = await Promise.allSettled([
      fetchJson(
        'https://en.wikipedia.org/w/api.php?action=query&titles=' +
          encodeURIComponent(wikiLookup) +
          '&redirects=1&prop=revisions&rvprop=content&rvslots=main&rvsection=0&format=json'
      ),
      fetchJson(
        'https://en.wikipedia.org/api/rest_v1/page/summary/' +
          encodeURIComponent(wikiLookup.replace(/\s+/g, '_'))
      )
    ]);

    if (infoRes.status === 'fulfilled') {
      const pages = Object.values(infoRes.value.query?.pages || {});
      const wt = pages[0]?.revisions?.[0]?.slots?.main?.['*'] || '';
      birthDate = parseBirthDate(wt);
      const bp = parseInfoboxField(wt, ['birth_place']);
      if (bp.value) birthPlace = bp.value;
      const am = parseInfoboxField(wt, ['alma_mater', 'college', 'education']);
      if (am.value) almaMater = am.value;
      const prev = parseInfoboxField(wt, ['coached_for', 'past_teams', 'former_teams']);
      if (prev.value) {
        careerRows.push({ label: 'Prior Coaching / Playing', value: prev.value });
      }
    }
    if (sumRes.status === 'fulfilled' && sumRes.value) {
      if (sumRes.value.extract) {
        const sentences = sumRes.value.extract.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ');
        if (sentences) bio = sentences;
      }
      const rawImg = sumRes.value.thumbnail?.source || sumRes.value.originalimage?.source || '';
      if (rawImg) headshot = rawImg.split('?')[0];
    }
  } catch {}

  const todayIso = new Date().toISOString().slice(0, 10);
  const todayDisp = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });

  const recStr = liveRecord && liveRecord.wins != null
    ? (baseCoach.sport === 'hockey'
        ? `${liveRecord.wins}–${liveRecord.losses}–${liveRecord.otLosses || 0}`
        : baseCoach.sport === 'soccer'
          ? `${liveRecord.wins}–${liveRecord.losses}–${liveRecord.ties || 0}`
          : `${liveRecord.wins}–${liveRecord.losses}`)
    : '0–0';

  return {
    ...baseCoach,
    initials: initialsFor(detected.name),
    headshot,
    name: detected.name,
    aliases: [detected.name],
    franchiseNumber: `Appointed ${todayDisp} (auto-detected via ${detected.sourceLabel})`,
    hiredDate: todayIso,
    hiredDisplay: todayDisp,
    birthDate: birthDate || '',
    birthPlace,
    almaMater,
    contractNote: `Replaces ${baseCoach.name} · Detected via ${detected.sourceLabel}`,
    headlineRecord: recStr,
    headlineLabel: 'CURRENT TENURE',
    rateValue: liveRecord?.winPercent != null ? `.${Math.round(liveRecord.winPercent * 1000).toString().padStart(3, '0')}` : 'New Hire',
    rateSub: liveRecord?.standingSummary || 'Newly appointed',
    postseasonValue: '—',
    postseasonSub: 'First season in STL',
    highlightTag: 'New Coach Detected',
    autoUpdated: true,
    detectedSource: detected.sourceLabel,
    previousCoach: {
      name: baseCoach.name,
      record: baseCoach.headlineRecord,
      hiredDisplay: baseCoach.hiredDisplay
    },
    bio,
    seasons: [
      {
        season: 'Current',
        record: recStr,
        rate: '—',
        finish: liveRecord?.standingSummary || 'Active tenure',
        live: true,
        w: liveRecord?.wins || 0,
        l: liveRecord?.losses || 0,
        t: baseCoach.sport === 'hockey' ? (liveRecord?.otLosses || 0) : (liveRecord?.ties || 0)
      }
    ],
    seasonTotal: {
      record: recStr,
      rate: '—',
      finish: liveRecord?.standingSummary || 'New coaching tenure'
    },
    careerRows: careerRows.length
      ? careerRows
      : [{ label: 'Prior Tenure', value: `Succeeded ${baseCoach.name} (${baseCoach.headlineRecord})` }],
    honors: [`Auto-updated from ${detected.sourceLabel} upon coaching change detection`]
  };
}

function applyLiveRecordToCoach(coach, liveRecord) {
  if (!liveRecord || liveRecord.wins == null || !Array.isArray(coach.seasons)) return coach;
  const liveIdx = coach.seasons.findIndex((s) => s.live === true);
  if (liveIdx === -1) return coach;

  // Only overwrite active season row for teams actively tracked in-season (NHL Blues)
  if (coach.sport !== 'hockey') return coach;

  const w = liveRecord.wins || 0;
  const l = liveRecord.losses || 0;
  const otl = liveRecord.otLosses || 0;
  const gp = liveRecord.gamesPlayed || (w + l + otl);
  const ptsPct = gp > 0 ? ((w * 2 + otl) / (gp * 2)).toFixed(3).replace(/^0/, '') : '.000';

  const updatedSeasons = coach.seasons.map((s, idx) => {
    if (idx !== liveIdx) return s;
    return {
      ...s,
      w,
      l,
      t: otl,
      record: `${w}–${l}–${otl}`,
      rate: ptsPct,
      finish: `In progress (${gp} GP)`
    };
  });

  const totW = updatedSeasons.reduce((acc, s) => acc + (s.w || 0), 0);
  const totL = updatedSeasons.reduce((acc, s) => acc + (s.l || 0), 0);
  const totT = updatedSeasons.reduce((acc, s) => acc + (s.t || 0), 0);
  const totGp = totW + totL + totT;
  const totRate = totGp > 0 ? ((totW * 2 + totT) / (totGp * 2)).toFixed(3).replace(/^0/, '') : '.000';

  return {
    ...coach,
    headlineRecord: `${totW}–${totL}–${totT}`,
    rateValue: `${totRate} PTS%`,
    rateSub: `${totGp} games coached`,
    seasons: updatedSeasons,
    seasonTotal: {
      ...coach.seasonTotal,
      record: `${totW}–${totL}–${totT}`,
      rate: totRate,
      finish: `${totGp} GP · 3–4 Postseason`
    }
  };
}

async function buildLiveCoachesPayload() {
  const raw = JSON.parse(fs.readFileSync(COACHES_DATA_PATH, 'utf8'));
  const baseCoaches = Array.isArray(raw.coaches) ? raw.coaches : [];
  let changedAny = false;

  const updatedCoaches = await Promise.all(
    baseCoaches.map(async (coach) => {
      const [detected, liveRecord] = await Promise.all([
        detectCoachForTeam(coach),
        fetchLiveTeamRecord(coach)
      ]);

      if (detected) {
        const normDetected = normalizeName(detected.name);
        const known = [coach.name, ...(coach.aliases || [])].map(normalizeName);
        if (normDetected && !known.includes(normDetected)) {
          changedAny = true;
          return fetchNewCoachProfile(coach, detected, liveRecord);
        }
      }

      const synced = applyLiveRecordToCoach(coach, liveRecord);
      return {
        ...synced,
        verifiedAt: new Date().toISOString(),
        verifiedSource: detected ? detected.sourceLabel : 'Baseline'
      };
    })
  );

  const payload = {
    generated_at: raw.generated_at,
    checked_at: new Date().toISOString(),
    coaching_change_detected: changedAny,
    coaches: updatedCoaches
  };

  if (changedAny) {
    try {
      fs.writeFileSync(
        COACHES_DATA_PATH,
        JSON.stringify({ generated_at: payload.checked_at, coaches: updatedCoaches }, null, 2) + '\n',
        'utf8'
      );
    } catch {}
  }

  return payload;
}

app.get('/api/coaches', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const now = Date.now();
  if (!forceRefresh && coachesCache.payload && now - coachesCache.at < COACHES_CACHE_TTL_MS) {
    return res.json(coachesCache.payload);
  }
  try {
    const payload = await buildLiveCoachesPayload();
    coachesCache = { at: Date.now(), payload };
    return res.json(payload);
  } catch (err) {
    try {
      const fallback = JSON.parse(fs.readFileSync(COACHES_DATA_PATH, 'utf8'));
      return res.json({ ...fallback, checked_at: new Date().toISOString(), fallback: true });
    } catch {
      return res.status(500).json({ error: 'Unable to load coaches data' });
    }
  }
});

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&rsquo;|&#8217;/g, '’')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"');
}

function parseIntStat(val) {
  const s = String(val || '').replace(/,/g, '').trim();
  if (!s || s === '-' || s === '—') return 0;
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

async function fetchBattlehawksSeasonPassing(seasonYear) {
  const url = `https://www.foxsports.com/ufl/st-louis-battlehawks-team-stats?category=passing&sort=p_yds&season=${seasonYear}&seasonType=reg&sortOrder=desc`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(7000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; stljakeh-sports-ledger/1.0)'
    }
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const heading = decodeHtmlEntities((h1Match ? h1Match[1] : '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  if (!heading.includes(String(seasonYear)) || !/PASSING/i.test(heading)) {
    return [];
  }

  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) =>
    [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) =>
      decodeHtmlEntities(c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    )
  );
  if (rows.length < 2) return [];

  const headerIdx = rows.findIndex((r) => r.includes('PLAYERS') && r.includes('PYDS'));
  if (headerIdx === -1) return [];
  const headers = rows[headerIdx];
  const col = (name) => headers.indexOf(name);
  const iPlayer = col('PLAYERS');
  const iGp = col('GP');
  const iPatt = col('PATT');
  const iPyds = col('PYDS');
  const iPtd = col('PTD');
  const iInt = col('INT');
  if (iPlayer === -1 || iPyds === -1) return [];

  // Rows from Fox Sports may include a leading rank cell (`1`, `Luis Perez QB`, ...)
  const out = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const cells = rows[r];
    if (!cells || cells.length < headers.length) continue;
    const offset = /^\d+$/.test(cells[0]) && cells.length > headers.length ? 1 : (cells[0] && /^\d+$/.test(cells[0]) ? 1 : 0);
    const rawPlayer = cells[iPlayer + offset] || cells[iPlayer] || '';
    const posMatch = rawPlayer.match(/\s+(QB|RB|WR|TE|FB|K|P|DB|LB|DL|OL)$/i);
    const pos = posMatch ? posMatch[1].toUpperCase() : '';
    const name = rawPlayer.replace(/\s+(QB|RB|WR|TE|FB|K|P|DB|LB|DL|OL)$/i, '').trim();
    if (!name) continue;
    const gp = iGp !== -1 ? parseIntStat(cells[iGp + offset] ?? cells[iGp]) : 0;
    const patt = iPatt !== -1 ? parseIntStat(cells[iPatt + offset] ?? cells[iPatt]) : 0;
    const yards = parseIntStat(cells[iPyds + offset] ?? cells[iPyds]);
    const td = iPtd !== -1 ? parseIntStat(cells[iPtd + offset] ?? cells[iPtd]) : 0;
    const ints = iInt !== -1 ? parseIntStat(cells[iInt + offset] ?? cells[iInt]) : 0;
    if (yards === 0 && patt === 0 && td === 0 && ints === 0) continue;
    out.push({ name, pos, gp, patt, yards, td, int: ints });
  }
  return out;
}

async function buildLiveBattlehawksLeaders() {
  const base = JSON.parse(fs.readFileSync(BATTLEHAWKS_LEADERS_PATH, 'utf8'));
  const baseSeason = Number(base.baselineThroughSeason) || 2026;
  const maxYear = Math.max(baseSeason + 1, new Date().getFullYear());

  const byKey = new Map();
  for (const qb of base.leaders || []) {
    byKey.set(normalizeName(qb.name), {
      name: qb.name,
      yards: Number(qb.yards) || 0,
      gp: Number(qb.gp) || 0,
      td: Number(qb.td) || 0,
      int: Number(qb.int) || 0
    });
  }

  const yearsToCheck = [];
  for (let y = baseSeason + 1; y <= maxYear; y++) {
    yearsToCheck.push(y);
  }

  const seasonResults = await Promise.allSettled(
    yearsToCheck.map(async (yr) => ({ yr, rows: await fetchBattlehawksSeasonPassing(yr) }))
  );

  const liveSeasonsMerged = [];
  for (const res of seasonResults) {
    if (res.status !== 'fulfilled' || !res.value.rows.length) continue;
    const { yr, rows } = res.value;
    let mergedAny = false;
    for (const row of rows) {
      const key = normalizeName(row.name);
      const existing = byKey.get(key);
      if (row.pos && row.pos !== 'QB' && !existing) continue;
      mergedAny = true;
      if (existing) {
        existing.yards += row.yards;
        existing.gp += row.gp;
        existing.td += row.td;
        existing.int += row.int;
      } else {
        byKey.set(key, {
          name: row.name,
          yards: row.yards,
          gp: row.gp,
          td: row.td,
          int: row.int
        });
      }
    }
    if (mergedAny) liveSeasonsMerged.push(yr);
  }

  const leaders = Array.from(byKey.values()).sort(
    (a, b) => b.yards - a.yards || b.td - a.td || a.gp - b.gp
  );

  return {
    team: base.team || 'St. Louis Battlehawks',
    category: base.category || 'Battlehawks QB Leaders (Reg Season)',
    baselineThroughSeason: baseSeason,
    throughSeason: liveSeasonsMerged.length ? Math.max(...liveSeasonsMerged) : baseSeason,
    liveSeasonsMerged,
    checked_at: new Date().toISOString(),
    leaders
  };
}

app.get('/api/battlehawks-leaders', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const now = Date.now();
  if (!forceRefresh && battlehawksCache.payload && now - battlehawksCache.at < BATTLEHAWKS_CACHE_TTL_MS) {
    return res.json(battlehawksCache.payload);
  }
  try {
    const payload = await buildLiveBattlehawksLeaders();
    battlehawksCache = { at: Date.now(), payload };
    return res.json(payload);
  } catch (err) {
    try {
      const fallback = JSON.parse(fs.readFileSync(BATTLEHAWKS_LEADERS_PATH, 'utf8'));
      return res.json({ ...fallback, checked_at: new Date().toISOString(), fallback: true });
    } catch {
      return res.status(500).json({ error: 'Unable to load Battlehawks leaders' });
    }
  }
});

const PUSH_SUBS_PATH = path.join(__dirname, '.push-subscriptions.json');
const VALID_PUSH_TEAMS = new Set(['cardinals', 'blues', 'city-sc', 'battlehawks']);

function normalizeVapidKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function isValidVapidKeyPair(publicKey, privateKey) {
  if (!publicKey || !privateKey) return false;
  if (!/^[A-Za-z0-9_-]+$/.test(publicKey) || !/^[A-Za-z0-9_-]+$/.test(privateKey)) return false;
  try {
    return (
      Buffer.from(publicKey, 'base64url').length === 65 &&
      Buffer.from(privateKey, 'base64url').length === 32
    );
  } catch {
    return false;
  }
}

function initVapidConfig() {
  const envPublic = normalizeVapidKey(process.env.VAPID_PUBLIC_KEY);
  const envPrivate = normalizeVapidKey(process.env.VAPID_PRIVATE_KEY);
  const envSubject = String(process.env.VAPID_SUBJECT || '').trim().replace(/^['"]|['"]$/g, '');
  const fallbackSubject = 'mailto:alerts@stlsportsledger.local';
  const subject = /^(mailto:|https:\/\/)/i.test(envSubject) ? envSubject : fallbackSubject;

  if (isValidVapidKeyPair(envPublic, envPrivate)) {
    try {
      webpush.setVapidDetails(subject, envPublic, envPrivate);
      return { keys: { publicKey: envPublic, privateKey: envPrivate }, configuredViaEnv: true };
    } catch (err) {
      console.warn('Invalid VAPID env configuration, falling back to ephemeral VAPID keys:', err && err.message);
    }
  } else if (envPublic || envPrivate) {
    console.warn('Ignoring invalid or placeholder VAPID env keys; using ephemeral VAPID keys.');
  }

  const generated = webpush.generateVAPIDKeys();
  webpush.setVapidDetails(fallbackSubject, generated.publicKey, generated.privateKey);
  return { keys: generated, configuredViaEnv: false };
}

const { keys: VAPID_KEYS, configuredViaEnv: VAPID_CONFIGURED_VIA_ENV } = initVapidConfig();

function subIdFor(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 24);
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
  if (!host || net.isIP(host) !== 0 || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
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

function sanitizePushPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const teams = Array.isArray(src.teams)
    ? Array.from(new Set(src.teams.filter((t) => typeof t === 'string' && VALID_PUSH_TEAMS.has(t))))
    : ['cardinals', 'blues', 'city-sc', 'battlehawks'];
  return {
    teams,
    gameStart: src.gameStart !== false,
    liveScoring: src.liveScoring !== false,
    finalScores: src.finalScores !== false,
    coachingChanges: src.coachingChanges !== false
  };
}

function loadPushSubscriptions() {
  const map = new Map();
  try {
    if (!fs.existsSync(PUSH_SUBS_PATH)) return map;
    const raw = JSON.parse(fs.readFileSync(PUSH_SUBS_PATH, 'utf8'));
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (
          entry &&
          isValidPushEndpoint(entry.endpoint) &&
          entry.keys &&
          isValidPushKey(entry.keys.p256dh) &&
          isValidPushKey(entry.keys.auth)
        ) {
          const id = subIdFor(entry.endpoint);
          map.set(id, {
            id,
            endpoint: entry.endpoint,
            keys: { p256dh: entry.keys.p256dh, auth: entry.keys.auth },
            prefs: sanitizePushPrefs(entry.prefs),
            updatedAt: entry.updatedAt || new Date().toISOString()
          });
        }
      }
    }
  } catch {}
  return map;
}

const pushSubscriptions = loadPushSubscriptions();

function savePushSubscriptions() {
  try {
    fs.writeFileSync(
      PUSH_SUBS_PATH,
      JSON.stringify(Array.from(pushSubscriptions.values()), null, 2) + '\n',
      'utf8'
    );
  } catch {}
}

async function sendWebPush(record, payload) {
  try {
    await webpush.sendNotification(
      { endpoint: record.endpoint, keys: record.keys },
      JSON.stringify(payload),
      { TTL: 3600 }
    );
    return { ok: true };
  } catch (err) {
    const status = err && Number(err.statusCode);
    if (status === 404 || status === 410) {
      pushSubscriptions.delete(record.id);
      savePushSubscriptions();
      return { ok: false, gone: true, status };
    }
    return { ok: false, status: status || 500, message: err && err.message ? err.message : 'Push delivery failed' };
  }
}

async function broadcastPush(filterFn, payload) {
  const targets = Array.from(pushSubscriptions.values()).filter(filterFn);
  if (!targets.length) return;
  await Promise.allSettled(targets.map((rec) => sendWebPush(rec, payload)));
}

app.get('/api/push/public-key', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    publicKey: VAPID_KEYS.publicKey,
    persistentVapid: VAPID_CONFIGURED_VIA_ENV
  });
});

app.post('/api/push/status', (req, res) => {
  const endpoint = req.body && req.body.endpoint;
  if (!isValidPushEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid push endpoint' });
  }
  const existing = pushSubscriptions.get(subIdFor(endpoint));
  return res.json({
    subscribed: Boolean(existing),
    prefs: existing ? existing.prefs : null
  });
});

app.post('/api/push/subscribe', (req, res) => {
  const sub = req.body && req.body.subscription;
  if (
    !sub ||
    typeof sub !== 'object' ||
    !isValidPushEndpoint(sub.endpoint) ||
    !sub.keys ||
    !isValidPushKey(sub.keys.p256dh) ||
    !isValidPushKey(sub.keys.auth)
  ) {
    return res.status(400).json({ error: 'Invalid Web Push subscription' });
  }
  const id = subIdFor(sub.endpoint);
  const prefs = sanitizePushPrefs(req.body && req.body.prefs);
  pushSubscriptions.set(id, {
    id,
    endpoint: sub.endpoint,
    keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    prefs,
    updatedAt: new Date().toISOString()
  });
  savePushSubscriptions();
  ensurePushMonitor();
  return res.json({ ok: true, id, prefs });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const endpoint = req.body && req.body.endpoint;
  if (!isValidPushEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid push endpoint' });
  }
  pushSubscriptions.delete(subIdFor(endpoint));
  savePushSubscriptions();
  return res.json({ ok: true });
});

app.post('/api/push/test', async (req, res) => {
  const endpoint = req.body && req.body.endpoint;
  if (!isValidPushEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid push endpoint' });
  }
  const record = pushSubscriptions.get(subIdFor(endpoint));
  if (!record) {
    return res.status(404).json({ error: 'Device is not subscribed' });
  }
  const result = await sendWebPush(record, {
    title: 'STL Sports Ledger',
    body: 'Mobile push alerts are active on this device for St. Louis scores and coaching news.',
    url: '/Sports/dashboard.html',
    tag: 'stl-ledger-test'
  });
  if (result.gone) {
    return res.status(410).json({ error: 'Push subscription expired' });
  }
  if (!result.ok) {
    return res.status(502).json({ error: result.message || 'Push delivery failed' });
  }
  return res.json({ ok: true });
});

const MONITOR_TEAMS = [
  { key: 'cardinals', id: '24', label: 'Cardinals', url: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard' },
  { key: 'blues', id: '19', label: 'Blues', url: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard' },
  { key: 'city-sc', id: '21812', label: 'CITY SC', url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/scoreboard' },
  { key: 'battlehawks', id: '112651', label: 'Battlehawks', url: 'https://site.api.espn.com/apis/site/v2/sports/football/ufl/scoreboard' }
];
const lastGameStates = new Map();
let pushMonitorTimer = null;
let lastCoachCheckAt = 0;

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

async function runPushMonitorTick() {
  if (!pushSubscriptions.size) return;

  await Promise.allSettled(
    MONITOR_TEAMS.map(async (team) => {
      try {
        const data = await fetchJson(team.url, 6000);
        const cur = extractTeamGameState(data, team.id);
        if (!cur) return;
        const prev = lastGameStates.get(team.key);
        lastGameStates.set(team.key, cur);
        if (!prev || prev.eventId !== cur.eventId) return;

        const scoreLine = `${team.label} ${cur.ourScore}, ${cur.oppName} ${cur.oppScore}`;
        if (prev.state === 'pre' && cur.state === 'in') {
          await broadcastPush(
            (r) => r.prefs.teams.includes(team.key) && r.prefs.gameStart,
            {
              title: `${team.label} Game Started`,
              body: `vs ${cur.oppName}${cur.detail ? ' · ' + cur.detail : ''}`,
              url: '/Sports/dashboard.html',
              tag: `stl-start-${team.key}-${cur.eventId}`
            }
          );
        } else if (cur.state === 'in' && (prev.ourScore !== cur.ourScore || prev.oppScore !== cur.oppScore)) {
          await broadcastPush(
            (r) => r.prefs.teams.includes(team.key) && r.prefs.liveScoring,
            {
              title: `${team.label} Score Update`,
              body: `${scoreLine}${cur.detail ? ' (' + cur.detail + ')' : ''}`,
              url: '/Sports/dashboard.html',
              tag: `stl-live-${team.key}-${cur.eventId}`
            }
          );
        } else if (prev.state !== 'post' && cur.state === 'post') {
          await broadcastPush(
            (r) => r.prefs.teams.includes(team.key) && r.prefs.finalScores,
            {
              title: `Final · ${team.label}`,
              body: `${scoreLine}${cur.detail ? ' · ' + cur.detail : ''}`,
              url: '/Sports/dashboard.html',
              tag: `stl-final-${team.key}-${cur.eventId}`
            }
          );
        }
      } catch {}
    })
  );

  const now = Date.now();
  if (now - lastCoachCheckAt >= 10 * 60 * 1000) {
    lastCoachCheckAt = now;
    try {
      const payload = await buildLiveCoachesPayload();
      if (payload && payload.coaching_change_detected) {
        const changed = (payload.coaches || []).filter((c) => c.autoUpdated);
        for (const c of changed) {
          await broadcastPush(
            (r) => r.prefs.coachingChanges,
            {
              title: `Coaching Update · ${c.team}`,
              body: `${c.name} detected as ${c.role}`,
              url: '/Sports/coaches.html',
              tag: `stl-coach-${c.id}`
            }
          );
        }
      }
    } catch {}
  }
}

function ensurePushMonitor() {
  if (pushMonitorTimer || !pushSubscriptions.size) return;
  runPushMonitorTick().catch(() => {});
  pushMonitorTimer = setInterval(() => {
    if (!pushSubscriptions.size) {
      clearInterval(pushMonitorTimer);
      pushMonitorTimer = null;
      return;
    }
    runPushMonitorTick().catch(() => {});
  }, 75000);
}

app.get('/manifest.webmanifest', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'manifest.webmanifest'));
});

app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'sw.js'));
});

app.use('/Sports', express.static(path.join(__dirname, 'Sports')));

const rootAssets = [
  'index.html',
  'favicon.ico',
  'favicon.svg',
  'apple-touch-icon.png',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-maskable-512x512.png'
];
for (const file of rootAssets) {
  app.get('/' + file, (_req, res) => {
    res.sendFile(path.join(__dirname, file));
  });
}

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
  ensurePushMonitor();
});
