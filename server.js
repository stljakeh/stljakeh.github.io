import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import vm from 'vm';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const PORT = Number(process.env.PORT) || 3000;

function readJsonWithMtime(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { mtimeMs: stat.mtimeMs, data };
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      console.error(`Failed reading JSON ${path.basename(filePath)}:`, err.message || err);
    }
    return null;
  }
}

function writeJsonAtomic(filePath, data, space = 2) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, space) + '\n', 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

const COACHES_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'coaches.json');
const COACHES_CACHE_TTL_MS = 10 * 60 * 1000;
let coachesCache = { at: 0, mtimeMs: 0, payload: null, inflight: null };

const BATTLEHAWKS_LEADERS_PATH = path.join(__dirname, 'Sports', 'data', 'battlehawks-leaders.json');
const BATTLEHAWKS_CACHE_TTL_MS = 10 * 60 * 1000;
let battlehawksCache = { at: 0, mtimeMs: 0, payload: null, inflight: null };

const UFL_CAMP_LIMIT = 64;
const UFL_COUNTS_TTL_MS = 15 * 60 * 1000;
const UFL_COUNTS_REFRESH_COOLDOWN_MS = 15 * 1000;
const UFL_OVERRIDES_PATH = path.join(__dirname, 'Sports', 'data', 'ufl-roster-overrides.json');
const UFL_COUNTS_SNAPSHOT_PATH = path.join(__dirname, 'Sports', 'data', 'ufl-roster-counts.json');
let uflCountsCache = { at: 0, lastRefreshAt: 0, payload: null, inflight: null };

const NPB_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'npb-lastgame.json');
const NPB_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-npb.py');
const KBO_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'kbo-lastgame.json');
const KBO_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-kbo.py');
const ASIA_CACHE_TTL_MS = 15 * 60 * 1000;
const ASIA_REFRESH_COOLDOWN_MS = 15 * 1000;
const asiaCache = {
  npb: { at: 0, mtimeMs: 0, lastRefreshAt: 0, payload: null, inflight: null },
  kbo: { at: 0, mtimeMs: 0, lastRefreshAt: 0, payload: null, inflight: null }
};

const AMBUSH_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'ambush.json');
const AMBUSH_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-ambush.py');
const AMBUSH_IDLE_TTL_MS = 15 * 60 * 1000;
const AMBUSH_LIVE_TTL_MS = 60 * 1000;
const AMBUSH_REFRESH_COOLDOWN_MS = 15 * 1000;
let ambushCache = { at: 0, mtimeMs: 0, lastRefreshAt: 0, payload: null, inflight: null };

const FORMER_PLAYERS_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'former-players.json');
const FORMER_PLAYERS_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-former-players.py');
const FORMER_PLAYERS_CACHE_TTL_MS = 60 * 60 * 1000;
const FORMER_PLAYERS_REFRESH_COOLDOWN_MS = 30 * 1000;
const FORMER_PLAYERS_REBUILD_TIMEOUT_MS = 240 * 1000;
let formerPlayersCache = { at: 0, mtimeMs: 0, lastRefreshAt: 0, lastFailureAt: 0, payload: null, inflight: null };

const FORMER_PLAYERS_CAL_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'former-players-calendar.json');
const FORMER_PLAYERS_CAL_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-former-players-calendar.py');
const FORMER_PLAYERS_CAL_CACHE_TTL_MS = 10 * 60 * 1000;
const FORMER_PLAYERS_CAL_REFRESH_COOLDOWN_MS = 20 * 1000;
const FORMER_PLAYERS_CAL_REBUILD_TIMEOUT_MS = 180 * 1000;
let formerPlayersCalCache = { at: 0, mtimeMs: 0, lastRefreshAt: 0, lastFailureAt: 0, payload: null, inflight: null };

const REBUILD_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const SUBPROCESS_MAX_BUFFER = 8 * 1024 * 1024;

function formatExecError(err) {
  if (!err) return 'unknown error';
  if (err.killed) return `timed out${err.signal ? ` (${err.signal})` : ''}`;
  const stderr = typeof err.stderr === 'string' ? err.stderr.trim().slice(-400) : '';
  if (stderr) return `${err.message || 'Command failed'} | ${stderr}`;
  return err.message || String(err);
}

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

async function fetchLiveSoccerPlayoffs(coach) {
  const src = coach.sources || {};
  if (coach.sport !== 'soccer' || !src.espnTeam || !Array.isArray(coach.seasons)) return null;
  const liveSeason = coach.seasons.find((s) => s.live === true);
  if (!liveSeason || !/playoff/i.test(liveSeason.season || '')) return null;
  const yrMatch = String(liveSeason.season).match(/\b(20\d{2})\b/);
  const seasonYear = yrMatch ? yrMatch[1] : String(new Date().getFullYear());
  const scheduleUrl = src.espnSchedule || `${src.espnTeam}/schedule?season=${seasonYear}`;
  try {
    const data = await fetchJson(scheduleUrl);
    const events = Array.isArray(data.events) ? data.events : [];
    const teamId = String(coach.teamId || '');
    const completed = [];
    const upcoming = [];

    for (const ev of events) {
      const stInfo = ev.seasonType || {};
      const stId = String(stInfo.id || '');
      const stTxt = `${stInfo.name || ''} ${stInfo.abbreviation || ''}`;
      if (stId === '1' || /^regular season$/i.test(String(stInfo.name || '').trim())) continue;
      if (!/playoff|postseason|semifinal|final|mls cup|round one|knockout/i.test(stTxt)) continue;

      const comp = Array.isArray(ev.competitions) ? ev.competitions[0] : null;
      if (!comp) continue;
      const statusType = comp.status?.type || {};
      const isDone = statusType.completed === true || statusType.state === 'post';
      const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
      const ours = competitors.find((c) => String(c.id || c.team?.id || '') === teamId);
      const opp = competitors.find((c) => String(c.id || c.team?.id || '') !== teamId);
      if (!ours || !opp) continue;

      const roundName = String(stInfo.name || stInfo.abbreviation || 'Playoffs')
        .replace(/^(Western|Eastern)\s+Conference\s+Playoffs\s*-\s*/i, '')
        .replace(/^(Western|Eastern)\s+Conference\s*-\s*/i, '')
        .trim() || 'Playoffs';
      const oppAbbr = opp.team?.abbreviation || opp.team?.shortDisplayName || 'OPP';

      if (isDone) {
        const ourScore = Number(ours.score?.value ?? ours.score?.displayValue);
        const oppScore = Number(opp.score?.value ?? opp.score?.displayValue);
        if (!Number.isFinite(ourScore) || !Number.isFinite(oppScore)) continue;
        let result = 'T';
        if (ourScore > oppScore) result = 'W';
        else if (ourScore < oppScore) result = 'L';
        else if (ours.winner === true) result = 'W';
        else if (opp.winner === true) result = 'L';
        completed.push({
          date: ev.date || '',
          round: roundName,
          oppAbbr,
          ourScore,
          oppScore,
          result,
          oursAdvance: ours.advance === true,
          oppAdvance: opp.advance === true
        });
      } else {
        upcoming.push({
          date: ev.date || '',
          round: roundName,
          oppAbbr
        });
      }
    }

    if (!completed.length) return null;
    completed.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    upcoming.sort((a, b) => String(a.date).localeCompare(String(b.date)));

    let w = 0, l = 0, t = 0;
    for (const g of completed) {
      if (g.result === 'W') w++;
      else if (g.result === 'L') l++;
      else t++;
    }

    const latest = completed[completed.length - 1];
    const roundGames = completed.filter((g) => g.round === latest.round && g.oppAbbr === latest.oppAbbr);
    const rw = roundGames.filter((g) => g.result === 'W').length;
    const rl = roundGames.filter((g) => g.result === 'L').length;
    const rate = roundGames.length > 1
      ? `${rw}–${rl} vs ${latest.oppAbbr}`
      : `${latest.ourScore}–${latest.oppScore} vs ${latest.oppAbbr}`;

    let finish = `${latest.round} (active)`;
    let statusTag = 'ongoing';
    if (upcoming.length) {
      finish = `Next: ${upcoming[0].round} vs ${upcoming[0].oppAbbr}`;
    } else if (latest.oursAdvance) {
      finish = `${latest.round} Won (${rw}–${rl}) · Advanced`;
      statusTag = 'Advanced';
    } else if (latest.oppAdvance) {
      finish = `Eliminated · ${latest.round} (${rw}–${rl})`;
      statusTag = 'Eliminated';
    }

    return { w, l, t, rate, finish, statusTag };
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

function applyLiveSoccerPlayoffsToCoach(coach, po) {
  if (!po || coach.sport !== 'soccer' || !Array.isArray(coach.seasons)) return coach;
  const liveIdx = coach.seasons.findIndex((s) => s.live === true);
  if (liveIdx === -1) return coach;

  const poRec = `${po.w}–${po.l}–${po.t}`;
  const updatedSeasons = coach.seasons.map((s, idx) => {
    if (idx !== liveIdx) return s;
    return {
      ...s,
      w: po.w,
      l: po.l,
      t: po.t,
      record: poRec,
      rate: po.rate,
      finish: po.finish
    };
  });

  const totW = updatedSeasons.reduce((acc, s) => acc + (s.w || 0), 0);
  const totL = updatedSeasons.reduce((acc, s) => acc + (s.l || 0), 0);
  const totT = updatedSeasons.reduce((acc, s) => acc + (s.t || 0), 0);

  return {
    ...coach,
    postseasonSub: `${poRec} Playoffs (${po.statusTag})`,
    seasons: updatedSeasons,
    seasonTotal: {
      ...coach.seasonTotal,
      record: `${totW}–${totL}–${totT}`
    }
  };
}

function ordSuffix(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

function applyLiveMaslToCoach(coach, ambushData) {
  if (!ambushData || !ambushData.ambushStanding || !Array.isArray(coach.seasons)) return coach;
  if (coach.sport !== 'masl' && String(coach.teamId || '') !== '680522') return coach;
  const st = ambushData.ambushStanding;
  const liveIdx = coach.seasons.findIndex((s) => s.live === true);
  if (liveIdx === -1) return coach;

  const w = Number(st.wins) || 0;
  const l = Number(st.losses) || 0;
  const otl = Number(st.otl) || 0;
  const gp = Number(st.gp) || (w + l + otl);
  const pts = Number(st.points) || 0;
  const rk = Number(st.rank);
  const rkTxt = Number.isFinite(rk) && rk > 0 ? `${rk}${ordSuffix(rk)} MASL` : 'MASL';
  const rem = Number(ambushData.gamesRemaining);
  const finishStr = rem === 0 && gp > 0
    ? `${rkTxt} (${gp} GP)`
    : `${rkTxt} · In progress (${gp} GP)`;

  const updatedSeasons = coach.seasons.map((s, idx) => {
    if (idx !== liveIdx) return s;
    return {
      ...s,
      w,
      l,
      t: otl,
      record: `${w}–${l}–${otl}`,
      rate: `${pts} pts`,
      finish: finishStr
    };
  });

  const totW = updatedSeasons.reduce((acc, s) => acc + (s.w || 0), 0);
  const totL = updatedSeasons.reduce((acc, s) => acc + (s.l || 0), 0);
  const totT = updatedSeasons.reduce((acc, s) => acc + (s.t || 0), 0);
  const totGp = totW + totL + totT;
  const totRate = totGp > 0 ? (totW / totGp).toFixed(3).replace(/^0/, '') : '.000';

  return {
    ...coach,
    headlineRecord: `${totW}–${totL}–${totT}`,
    rateValue: `${totRate} WIN%`,
    rateSub: `${totGp} games coached`,
    seasons: updatedSeasons,
    seasonTotal: {
      ...coach.seasonTotal,
      record: `${totW}–${totL}–${totT}`,
      rate: totRate,
      finish: `${totGp} GP · Incl. ${ambushData.seasonName || '2026–27'}`
    }
  };
}

async function buildLiveCoachesPayload() {
  const disk = readJsonWithMtime(COACHES_DATA_PATH);
  if (!disk || !disk.data) throw new Error('Missing coaches baseline JSON');
  const raw = disk.data;
  const baseCoaches = Array.isArray(raw.coaches) ? raw.coaches : [];
  let changedAny = false;

  const hasMasl = baseCoaches.some((c) => c.sport === 'masl' || String(c.teamId || '') === '680522');
  let ambushData = null;
  if (hasMasl) {
    try {
      ambushData = await getAmbushPayload(false);
    } catch {}
  }

  const updatedCoaches = await Promise.all(
    baseCoaches.map(async (coach) => {
      const isMasl = coach.sport === 'masl' || String(coach.teamId || '') === '680522';
      const [detected, liveRecord, liveSoccerPo] = await Promise.all([
        detectCoachForTeam(coach),
        isMasl ? Promise.resolve(null) : fetchLiveTeamRecord(coach),
        isMasl ? Promise.resolve(null) : fetchLiveSoccerPlayoffs(coach)
      ]);

      if (detected) {
        const normDetected = normalizeName(detected.name);
        const known = [coach.name, ...(coach.aliases || [])].map(normalizeName);
        if (normDetected && !known.includes(normDetected)) {
          changedAny = true;
          return fetchNewCoachProfile(coach, detected, liveRecord);
        }
      }

      let synced = applyLiveRecordToCoach(coach, liveRecord);
      synced = applyLiveSoccerPlayoffsToCoach(synced, liveSoccerPo);
      synced = applyLiveMaslToCoach(synced, ambushData);
      return {
        ...synced,
        verifiedAt: new Date().toISOString(),
        verifiedSource: isMasl && ambushData ? 'DigitalShift' : (detected ? detected.sourceLabel : 'Baseline')
      };
    })
  );

  const payload = {
    generated_at: raw.generated_at,
    checked_at: new Date().toISOString(),
    coaching_change_detected: changedAny,
    coaches: updatedCoaches
  };

  let mtimeMs = disk.mtimeMs;
  if (changedAny) {
    try {
      writeJsonAtomic(COACHES_DATA_PATH, { generated_at: payload.checked_at, coaches: updatedCoaches }, 2);
      mtimeMs = fs.statSync(COACHES_DATA_PATH).mtimeMs;
    } catch (err) {
      console.error('Failed persisting updated coaches.json:', err && err.message ? err.message : err);
    }
  }

  return { payload, mtimeMs };
}

app.get('/api/coaches', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const now = Date.now();
  let diskMtime = 0;
  try {
    diskMtime = fs.statSync(COACHES_DATA_PATH).mtimeMs;
  } catch {}
  if (
    !forceRefresh &&
    coachesCache.payload &&
    coachesCache.mtimeMs === diskMtime &&
    now - coachesCache.at < COACHES_CACHE_TTL_MS
  ) {
    return res.json(coachesCache.payload);
  }
  try {
    if (!coachesCache.inflight) {
      coachesCache.inflight = buildLiveCoachesPayload()
        .then(({ payload, mtimeMs }) => {
          coachesCache.at = Date.now();
          coachesCache.mtimeMs = mtimeMs;
          coachesCache.payload = payload;
          return payload;
        })
        .finally(() => {
          coachesCache.inflight = null;
        });
    }
    const payload = await coachesCache.inflight;
    return res.json(payload);
  } catch (err) {
    console.error('coaches refresh failed:', err && err.message ? err.message : err);
    const fallback = readJsonWithMtime(COACHES_DATA_PATH);
    if (fallback && fallback.data) {
      return res.json({ ...fallback.data, checked_at: new Date().toISOString(), fallback: true });
    }
    return res.status(500).json({ error: 'Unable to load coaches data' });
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
    const offset = cells.length > headers.length && /^\d+$/.test(cells[0]) ? 1 : 0;
    const rawPlayer = cells[iPlayer + offset] || '';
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
  const disk = readJsonWithMtime(BATTLEHAWKS_LEADERS_PATH);
  if (!disk || !disk.data) throw new Error('Missing battlehawks leaders baseline JSON');
  const base = disk.data;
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
    mtimeMs: disk.mtimeMs,
    payload: {
      team: base.team || 'St. Louis Battlehawks',
      category: base.category || 'Battlehawks QB Leaders (Reg Season)',
      baselineThroughSeason: baseSeason,
      throughSeason: liveSeasonsMerged.length ? Math.max(...liveSeasonsMerged) : baseSeason,
      liveSeasonsMerged,
      checked_at: new Date().toISOString(),
      leaders
    }
  };
}

app.get('/api/battlehawks-leaders', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const now = Date.now();
  let diskMtime = 0;
  try {
    diskMtime = fs.statSync(BATTLEHAWKS_LEADERS_PATH).mtimeMs;
  } catch {}
  if (
    !forceRefresh &&
    battlehawksCache.payload &&
    battlehawksCache.mtimeMs === diskMtime &&
    now - battlehawksCache.at < BATTLEHAWKS_CACHE_TTL_MS
  ) {
    return res.json(battlehawksCache.payload);
  }
  try {
    if (!battlehawksCache.inflight) {
      battlehawksCache.inflight = buildLiveBattlehawksLeaders()
        .then(({ payload, mtimeMs }) => {
          battlehawksCache.at = Date.now();
          battlehawksCache.mtimeMs = mtimeMs;
          battlehawksCache.payload = payload;
          return payload;
        })
        .finally(() => {
          battlehawksCache.inflight = null;
        });
    }
    const payload = await battlehawksCache.inflight;
    return res.json(payload);
  } catch (err) {
    console.error('battlehawks-leaders refresh failed:', err && err.message ? err.message : err);
    const fallback = readJsonWithMtime(BATTLEHAWKS_LEADERS_PATH);
    if (fallback && fallback.data) {
      return res.json({ ...fallback.data, checked_at: new Date().toISOString(), fallback: true });
    }
    return res.status(500).json({ error: 'Unable to load Battlehawks leaders' });
  }
});

async function fetchLiveUflRosterCounts() {
  const hdrs = { 'User-Agent': 'STLSportsLedger/1.0 (https://stljakeh.github.io)', Accept: 'application/json' };
  const [teamsResp, rostersResp] = await Promise.all([
    fetch('https://www.theufl.com/api/teams?per_page=50', { headers: hdrs, signal: AbortSignal.timeout(12000) }),
    fetch('https://www.theufl.com/api/rosters?include=season&per_page=200', { headers: hdrs, signal: AbortSignal.timeout(12000) })
  ]);
  if (!teamsResp.ok || !rostersResp.ok) {
    throw new Error(`UFL API error: teams=${teamsResp.status} rosters=${rostersResp.status}`);
  }
  const teamsJson = await teamsResp.json();
  const rostersJson = await rostersResp.json();
  const teamsRaw = Array.isArray(teamsJson.data) ? teamsJson.data : [];
  const rostersRaw = Array.isArray(rostersJson.data) ? rostersJson.data : [];

  const activeTeams = new Map();
  for (const t of teamsRaw) {
    if (t && !t.hide_in_dropdown && t.id != null) {
      activeTeams.set(String(t.id), {
        id: String(t.id),
        name: String(t.name || '').trim(),
        slug: String(t.slug || '').trim(),
        color: /^#[0-9a-fA-F]{6}$/.test(t.color || '') ? t.color : '#00529B'
      });
    }
  }

  // Pick the latest regular-season year present among active teams
  const regRosters = rostersRaw.filter((r) => {
    const s = r && r.season;
    if (!s || !activeTeams.has(String(r.team_id))) return false;
    const title = String(s.title || '').toLowerCase();
    return s.year && !title.includes('postseason') && s.sr_type !== 'PST';
  });
  const seasonYear = regRosters.reduce((mx, r) => Math.max(mx, Number(r.season.year) || 0), 0);
  if (!seasonYear) throw new Error('No active UFL season rosters found');

  const latestByTeam = new Map();
  for (const r of regRosters) {
    if (Number(r.season.year) !== seasonYear) continue;
    const tid = String(r.team_id);
    if (!latestByTeam.has(tid) || Number(r.id) > Number(latestByTeam.get(tid).id)) {
      latestByTeam.set(tid, r);
    }
  }

  const prevDisk = readJsonWithMtime(UFL_COUNTS_SNAPSHOT_PATH);
  const prevByTeam = new Map();
  const prevList = (uflCountsCache.payload && uflCountsCache.payload.teams)
    || (prevDisk && prevDisk.data && prevDisk.data.teams)
    || [];
  for (const pt of prevList) {
    if (pt && pt.id != null) prevByTeam.set(String(pt.id), pt);
  }

  let partialFailure = false;
  const settled = await Promise.allSettled(
    Array.from(activeTeams.values()).map(async (team) => {
      const r = latestByTeam.get(team.id);
      if (!r) return null;
      const resp = await fetch(
        `https://www.theufl.com/api/rosters/${encodeURIComponent(r.id)}?include=visiblePlayerRosters.player`,
        { headers: hdrs, signal: AbortSignal.timeout(12000) }
      );
      if (!resp.ok) throw new Error(`UFL roster ${r.id} HTTP ${resp.status}`);
      const json = await resp.json();
      const body = json && json.data ? json.data : json;
      const players = Array.isArray(body.visible_player_rosters)
        ? body.visible_player_rosters
        : Array.isArray(body.visiblePlayerRosters)
          ? body.visiblePlayerRosters
          : [];
      const count = players.length;
      const parts = team.name.split(/\s+/);
      const shortName = parts.length > 1 ? parts[parts.length - 1] : team.name;
      return {
        id: team.id,
        name: team.name,
        shortName,
        slug: team.slug,
        color: team.color,
        isBattlehawks: team.id === '1',
        count,
        limit: UFL_CAMP_LIMIT,
        available: Math.max(0, UFL_CAMP_LIMIT - count),
        rosterId: String(r.id)
      };
    })
  );

  const activeArr = Array.from(activeTeams.values());
  const rows = [];
  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    if (res.status === 'fulfilled' && res.value) {
      rows.push(res.value);
    } else if (res.status === 'rejected') {
      partialFailure = true;
      const fallback = prevByTeam.get(activeArr[i].id);
      if (fallback) {
        const lc = typeof fallback.liveCount === 'number' ? fallback.liveCount : fallback.count;
        rows.push({
          ...fallback,
          count: lc,
          liveCount: lc,
          limit: UFL_CAMP_LIMIT,
          available: Math.max(0, UFL_CAMP_LIMIT - lc)
        });
      }
    }
  }

  if (!rows.length) throw new Error('No UFL roster counts could be loaded');
  const teams = rows
    .filter(Boolean)
    .sort((a, b) => b.count - a.count || a.shortName.localeCompare(b.shortName));

  const payload = {
    season: seasonYear,
    limit: UFL_CAMP_LIMIT,
    source: 'theufl.com',
    updated_at: new Date().toISOString(),
    teams
  };
  if (!partialFailure) {
    try {
      writeJsonAtomic(UFL_COUNTS_SNAPSHOT_PATH, payload, 2);
    } catch {}
  } else {
    payload.partial = true;
  }
  return payload;
}

function readUflOverrides() {
  const disk = readJsonWithMtime(UFL_OVERRIDES_PATH);
  const raw = disk && disk.data && typeof disk.data === 'object' && !Array.isArray(disk.data)
    ? disk.data
    : {};
  const clean = {};
  for (const [teamId, entry] of Object.entries(raw)) {
    if (!/^\d{1,5}$/.test(teamId) || !entry || typeof entry !== 'object') continue;
    const cnt = Number(entry.count);
    if (!Number.isInteger(cnt) || cnt < 0 || cnt > 99) continue;
    clean[teamId] = {
      count: cnt,
      note: typeof entry.note === 'string' ? entry.note.trim().slice(0, 80) : '',
      updated_at: typeof entry.updated_at === 'string' ? entry.updated_at : ''
    };
  }
  return clean;
}

function applyUflOverrides(basePayload) {
  const overrides = readUflOverrides();
  const limit = basePayload.limit || UFL_CAMP_LIMIT;
  let overrideCountTotal = 0;
  const teams = (basePayload.teams || []).map((t) => {
    const liveCount = typeof t.liveCount === 'number' ? t.liveCount : t.count;
    const ov = overrides[String(t.id)] || null;
    const isOverridden = !!ov;
    if (isOverridden) overrideCountTotal++;
    const effective = isOverridden ? ov.count : liveCount;
    return {
      ...t,
      liveCount,
      count: effective,
      available: Math.max(0, limit - effective),
      isOverridden,
      overrideCount: isOverridden ? ov.count : null,
      overrideNote: isOverridden ? ov.note : '',
      overrideUpdatedAt: isOverridden ? ov.updated_at : ''
    };
  }).sort((a, b) => b.count - a.count || a.shortName.localeCompare(b.shortName));
  return {
    ...basePayload,
    overrideTotal: overrideCountTotal,
    teams
  };
}

app.get('/api/ufl-roster-counts', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const now = Date.now();
  if (!forceRefresh && uflCountsCache.payload && now - uflCountsCache.at < UFL_COUNTS_TTL_MS) {
    return res.json(applyUflOverrides(uflCountsCache.payload));
  }
  if (!forceRefresh && !uflCountsCache.payload) {
    const disk = readJsonWithMtime(UFL_COUNTS_SNAPSHOT_PATH);
    if (disk && disk.data && Array.isArray(disk.data.teams) && disk.data.teams.length) {
      const genMs = Date.parse(disk.data.updated_at || '');
      uflCountsCache.payload = disk.data;
      uflCountsCache.at = Number.isFinite(genMs) ? genMs : 0;
      if (Number.isFinite(genMs) && now - genMs < UFL_COUNTS_TTL_MS) {
        return res.json(applyUflOverrides(disk.data));
      }
    }
  }
  if (
    forceRefresh &&
    uflCountsCache.payload &&
    !uflCountsCache.inflight &&
    now - uflCountsCache.lastRefreshAt < UFL_COUNTS_REFRESH_COOLDOWN_MS
  ) {
    return res.json({ ...applyUflOverrides(uflCountsCache.payload), refreshThrottled: true });
  }
  try {
    if (!uflCountsCache.inflight) {
      if (forceRefresh) uflCountsCache.lastRefreshAt = now;
      uflCountsCache.inflight = fetchLiveUflRosterCounts()
        .then((payload) => {
          uflCountsCache.at = Date.now();
          uflCountsCache.payload = payload;
          return payload;
        })
        .finally(() => {
          uflCountsCache.inflight = null;
        });
    }
    const payload = await uflCountsCache.inflight;
    return res.json(applyUflOverrides(payload));
  } catch (err) {
    console.error('ufl-roster-counts failed:', err && err.message ? err.message : err);
    if (uflCountsCache.payload) {
      return res.json({ ...applyUflOverrides(uflCountsCache.payload), stale: true });
    }
    const disk = readJsonWithMtime(UFL_COUNTS_SNAPSHOT_PATH);
    if (disk && disk.data && Array.isArray(disk.data.teams) && disk.data.teams.length) {
      return res.json({ ...applyUflOverrides(disk.data), stale: true });
    }
    return res.status(502).json({ error: 'Unable to load live UFL roster counts' });
  }
});

app.post('/api/ufl-roster-counts/override', express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : null;
    if (!body) return res.status(400).json({ error: 'Invalid JSON body' });
    const updates = Array.isArray(body.overrides) ? body.overrides : [body];
    if (!updates.length || updates.length > 20) {
      return res.status(400).json({ error: 'Expected 1 to 20 override entries' });
    }
    const current = readUflOverrides();
    const nowIso = new Date().toISOString();
    for (const item of updates) {
      if (!item || typeof item !== 'object') {
        return res.status(400).json({ error: 'Invalid override entry' });
      }
      const teamId = String(item.teamId == null ? '' : item.teamId).trim();
      if (!/^\d{1,5}$/.test(teamId)) {
        return res.status(400).json({ error: 'Invalid teamId' });
      }
      if (item.count === null || item.count === '' || item.count === undefined) {
        delete current[teamId];
        continue;
      }
      const cnt = Number(item.count);
      if (!Number.isInteger(cnt) || cnt < 0 || cnt > 99) {
        return res.status(400).json({ error: 'Count must be an integer between 0 and 99' });
      }
      const note = typeof item.note === 'string' ? item.note.trim().slice(0, 80) : '';
      current[teamId] = { count: cnt, note, updated_at: nowIso };
    }
    writeJsonAtomic(UFL_OVERRIDES_PATH, current, 2);

    if (!uflCountsCache.payload) {
      uflCountsCache.payload = await fetchLiveUflRosterCounts();
      uflCountsCache.at = Date.now();
    }
    return res.json(applyUflOverrides(uflCountsCache.payload));
  } catch (err) {
    console.error('ufl-roster-counts override failed:', err && err.message ? err.message : err);
    return res.status(500).json({ error: 'Unable to save UFL roster count override' });
  }
});

app.delete('/api/ufl-roster-counts/overrides', async (req, res) => {
  try {
    writeJsonAtomic(UFL_OVERRIDES_PATH, {}, 2);
    if (!uflCountsCache.payload) {
      uflCountsCache.payload = await fetchLiveUflRosterCounts();
      uflCountsCache.at = Date.now();
    }
    return res.json(applyUflOverrides(uflCountsCache.payload));
  } catch (err) {
    console.error('ufl-roster-counts clear failed:', err && err.message ? err.message : err);
    return res.status(500).json({ error: 'Unable to clear UFL roster overrides' });
  }
});

async function getAsiaBaseballPayload(key, scriptPath, dataPath, forceRefresh) {
  const slot = asiaCache[key];
  const now = Date.now();
  let diskMtime = 0;
  try {
    diskMtime = fs.statSync(dataPath).mtimeMs;
  } catch {}

  if (!forceRefresh && slot.payload && slot.mtimeMs === diskMtime && now - slot.at < ASIA_CACHE_TTL_MS) {
    return slot.payload;
  }
  const disk = readJsonWithMtime(dataPath);
  const diskPayload = disk ? disk.data : null;
  let diskFresh = false;
  let genMs = NaN;
  if (diskPayload) {
    genMs = Date.parse(diskPayload.generated_at || '');
    if (Number.isFinite(genMs) && now - genMs < ASIA_CACHE_TTL_MS) {
      diskFresh = true;
    }
  }
  if (!forceRefresh && diskFresh && diskPayload) {
    slot.at = genMs;
    slot.mtimeMs = disk.mtimeMs;
    slot.payload = diskPayload;
    return diskPayload;
  }
  if (forceRefresh && diskPayload && !slot.inflight && now - slot.lastRefreshAt < ASIA_REFRESH_COOLDOWN_MS) {
    return { ...diskPayload, refreshThrottled: true };
  }
  if (!slot.inflight) {
    if (forceRefresh) slot.lastRefreshAt = now;
    slot.inflight = (async () => {
      try {
        await execFileAsync('python3', [scriptPath], { timeout: 20000, maxBuffer: SUBPROCESS_MAX_BUFFER });
      } catch (err) {
        console.error(`${key} rebuild failed:`, err && err.message ? err.message : err);
      }
      const fresh = readJsonWithMtime(dataPath);
      if (!fresh || !fresh.data) throw new Error(`Missing ${key} data after rebuild`);
      slot.at = Date.parse(fresh.data.generated_at || '') || Date.now();
      slot.mtimeMs = fresh.mtimeMs;
      slot.payload = fresh.data;
      return fresh.data;
    })().finally(() => {
      slot.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    slot.payload = diskPayload;
    slot.mtimeMs = disk.mtimeMs;
    return { ...diskPayload, refreshing: true };
  }
  if (diskPayload) {
    return Promise.race([
      slot.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, refreshing: true, stale: true }), 4500))
    ]);
  }
  return slot.inflight;
}

app.get('/api/npb-eagles', async (req, res) => {
  try {
    const payload = await getAsiaBaseballPayload('npb', NPB_SCRIPT_PATH, NPB_DATA_PATH, req.query.refresh === '1');
    return res.json(payload);
  } catch (err) {
    console.error('npb-eagles route error:', err && err.message ? err.message : err);
    return res.status(500).json({ error: 'Unable to load Rakuten Eagles data' });
  }
});

app.get('/api/kbo-dinos', async (req, res) => {
  try {
    const payload = await getAsiaBaseballPayload('kbo', KBO_SCRIPT_PATH, KBO_DATA_PATH, req.query.refresh === '1');
    return res.json(payload);
  } catch (err) {
    console.error('kbo-dinos route error:', err && err.message ? err.message : err);
    return res.status(500).json({ error: 'Unable to load NC Dinos data' });
  }
});

function ambushCacheTtlMs(payload) {
  if (!payload) return AMBUSH_IDLE_TTL_MS;
  if (payload.liveGame) return AMBUSH_LIVE_TTL_MS;
  const iso = payload.nextGame && payload.nextGame.datetimeTz;
  if (iso) {
    const diff = Date.parse(iso) - Date.now();
    if (Number.isFinite(diff) && diff > -4 * 3600000 && diff < 2 * 3600000) {
      return AMBUSH_LIVE_TTL_MS;
    }
  }
  return AMBUSH_IDLE_TTL_MS;
}

async function getAmbushPayload(forceRefresh) {
  const now = Date.now();
  let diskMtime = 0;
  try {
    diskMtime = fs.statSync(AMBUSH_DATA_PATH).mtimeMs;
  } catch {}
  const cachedTtl = ambushCacheTtlMs(ambushCache.payload);
  if (
    !forceRefresh &&
    ambushCache.payload &&
    ambushCache.mtimeMs === diskMtime &&
    now - ambushCache.at < cachedTtl
  ) {
    return ambushCache.payload;
  }
  const disk = readJsonWithMtime(AMBUSH_DATA_PATH);
  const diskPayload = disk ? disk.data : null;
  let diskFresh = false;
  let genMs = NaN;
  if (diskPayload) {
    genMs = Date.parse(diskPayload.generated_at || '');
    const diskTtl = ambushCacheTtlMs(diskPayload);
    if (Number.isFinite(genMs) && now - genMs < diskTtl) {
      diskFresh = true;
    }
  }
  if (!forceRefresh && diskFresh && diskPayload) {
    ambushCache.at = genMs;
    ambushCache.mtimeMs = disk.mtimeMs;
    ambushCache.payload = diskPayload;
    return diskPayload;
  }
  if (forceRefresh && diskPayload && !ambushCache.inflight && now - ambushCache.lastRefreshAt < AMBUSH_REFRESH_COOLDOWN_MS) {
    return { ...diskPayload, refreshThrottled: true };
  }
  if (!ambushCache.inflight) {
    if (forceRefresh) ambushCache.lastRefreshAt = now;
    ambushCache.inflight = (async () => {
      try {
        await execFileAsync('python3', [AMBUSH_SCRIPT_PATH], { timeout: 25000, maxBuffer: SUBPROCESS_MAX_BUFFER });
      } catch (err) {
        console.error('ambush rebuild failed:', err && err.message ? err.message : err);
      }
      const fresh = readJsonWithMtime(AMBUSH_DATA_PATH);
      if (!fresh || !fresh.data) throw new Error('Missing ambush data after rebuild');
      ambushCache.at = Date.parse(fresh.data.generated_at || '') || Date.now();
      ambushCache.mtimeMs = fresh.mtimeMs;
      ambushCache.payload = fresh.data;
      return fresh.data;
    })().finally(() => {
      ambushCache.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    ambushCache.payload = diskPayload;
    ambushCache.mtimeMs = disk.mtimeMs;
    return { ...diskPayload, refreshing: true };
  }
  if (diskPayload) {
    return Promise.race([
      ambushCache.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, refreshing: true, stale: true }), 4500))
    ]);
  }
  return ambushCache.inflight;
}

app.get('/api/ambush', async (req, res) => {
  try {
    const payload = await getAmbushPayload(req.query.refresh === '1');
    return res.json(payload);
  } catch (err) {
    console.error('ambush route error:', err && err.message ? err.message : err);
    const fallback = readJsonWithMtime(AMBUSH_DATA_PATH);
    if (fallback && fallback.data) {
      return res.json({ ...fallback.data, fallback: true });
    }
    return res.status(500).json({ error: 'Unable to load St. Louis Ambush data' });
  }
});

async function getFormerPlayersPayload(forceRefresh) {
  const now = Date.now();
  let diskMtime = 0;
  try {
    diskMtime = fs.statSync(FORMER_PLAYERS_DATA_PATH).mtimeMs;
  } catch {}
  if (
    !forceRefresh &&
    formerPlayersCache.payload &&
    formerPlayersCache.mtimeMs === diskMtime &&
    now - formerPlayersCache.at < FORMER_PLAYERS_CACHE_TTL_MS
  ) {
    return formerPlayersCache.payload;
  }
  const disk = readJsonWithMtime(FORMER_PLAYERS_DATA_PATH);
  const diskPayload = disk ? disk.data : null;
  let diskFresh = false;
  let genMs = NaN;
  if (diskPayload) {
    genMs = Date.parse(diskPayload.generated_at || diskPayload.generatedAt || '');
    if (Number.isFinite(genMs) && now - genMs < FORMER_PLAYERS_CACHE_TTL_MS) {
      diskFresh = true;
    }
  }
  if (!forceRefresh && diskFresh && diskPayload) {
    formerPlayersCache.at = genMs;
    formerPlayersCache.mtimeMs = disk.mtimeMs;
    formerPlayersCache.payload = diskPayload;
    return diskPayload;
  }
  if (
    !forceRefresh &&
    diskPayload &&
    !formerPlayersCache.inflight &&
    formerPlayersCache.lastFailureAt &&
    now - formerPlayersCache.lastFailureAt < REBUILD_FAILURE_BACKOFF_MS
  ) {
    formerPlayersCache.payload = diskPayload;
    formerPlayersCache.mtimeMs = disk.mtimeMs;
    return diskPayload;
  }
  if (forceRefresh && diskPayload && !formerPlayersCache.inflight && now - formerPlayersCache.lastRefreshAt < FORMER_PLAYERS_REFRESH_COOLDOWN_MS) {
    return { ...diskPayload, refreshThrottled: true };
  }
  if (!formerPlayersCache.inflight) {
    if (forceRefresh) formerPlayersCache.lastRefreshAt = now;
    formerPlayersCache.inflight = (async () => {
      try {
        await execFileAsync('python3', [FORMER_PLAYERS_SCRIPT_PATH], { timeout: FORMER_PLAYERS_REBUILD_TIMEOUT_MS, maxBuffer: SUBPROCESS_MAX_BUFFER });
        formerPlayersCache.lastFailureAt = 0;
      } catch (err) {
        formerPlayersCache.lastFailureAt = Date.now();
        console.error('former-players rebuild failed:', formatExecError(err));
      }
      const fresh = readJsonWithMtime(FORMER_PLAYERS_DATA_PATH);
      if (!fresh || !fresh.data) throw new Error('Missing former-players data after rebuild');
      formerPlayersCache.at = Date.parse(fresh.data.generated_at || fresh.data.generatedAt || '') || Date.now();
      formerPlayersCache.mtimeMs = fresh.mtimeMs;
      formerPlayersCache.payload = fresh.data;
      return fresh.data;
    })().finally(() => {
      formerPlayersCache.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    formerPlayersCache.payload = diskPayload;
    formerPlayersCache.mtimeMs = disk.mtimeMs;
    return { ...diskPayload, refreshing: true };
  }
  if (diskPayload) {
    return Promise.race([
      formerPlayersCache.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, refreshing: true, stale: true }), 6000))
    ]);
  }
  return formerPlayersCache.inflight;
}

app.get('/api/former-players', async (req, res) => {
  try {
    const payload = await getFormerPlayersPayload(req.query.refresh === '1');
    return res.json(payload);
  } catch (err) {
    console.error('former-players route error:', err && err.message ? err.message : err);
    const fallback = readJsonWithMtime(FORMER_PLAYERS_DATA_PATH);
    if (fallback && fallback.data) {
      return res.json({ ...fallback.data, fallback: true });
    }
    return res.status(500).json({ error: 'Unable to load former St. Louis players data' });
  }
});

async function getFormerPlayersCalendarPayload(forceRefresh) {
  const now = Date.now();
  let diskMtime = 0;
  try {
    diskMtime = fs.statSync(FORMER_PLAYERS_CAL_DATA_PATH).mtimeMs;
  } catch {}
  if (
    !forceRefresh &&
    formerPlayersCalCache.payload &&
    formerPlayersCalCache.mtimeMs === diskMtime &&
    now - formerPlayersCalCache.at < FORMER_PLAYERS_CAL_CACHE_TTL_MS
  ) {
    return formerPlayersCalCache.payload;
  }
  const disk = readJsonWithMtime(FORMER_PLAYERS_CAL_DATA_PATH);
  const diskPayload = disk ? disk.data : null;
  let diskFresh = false;
  let genMs = NaN;
  if (diskPayload) {
    genMs = Date.parse(diskPayload.generated_at || '');
    if (Number.isFinite(genMs) && now - genMs < FORMER_PLAYERS_CAL_CACHE_TTL_MS) {
      diskFresh = true;
    }
  }
  if (!forceRefresh && diskFresh && diskPayload) {
    formerPlayersCalCache.at = genMs;
    formerPlayersCalCache.mtimeMs = disk.mtimeMs;
    formerPlayersCalCache.payload = diskPayload;
    return diskPayload;
  }
  if (
    !forceRefresh &&
    diskPayload &&
    !formerPlayersCalCache.inflight &&
    formerPlayersCalCache.lastFailureAt &&
    now - formerPlayersCalCache.lastFailureAt < REBUILD_FAILURE_BACKOFF_MS
  ) {
    formerPlayersCalCache.payload = diskPayload;
    formerPlayersCalCache.mtimeMs = disk.mtimeMs;
    return diskPayload;
  }
  if (forceRefresh && diskPayload && !formerPlayersCalCache.inflight && now - formerPlayersCalCache.lastRefreshAt < FORMER_PLAYERS_CAL_REFRESH_COOLDOWN_MS) {
    return { ...diskPayload, refreshThrottled: true };
  }
  if (!formerPlayersCalCache.inflight) {
    if (forceRefresh) formerPlayersCalCache.lastRefreshAt = now;
    formerPlayersCalCache.inflight = (async () => {
      try {
        await execFileAsync('python3', [FORMER_PLAYERS_CAL_SCRIPT_PATH], { timeout: FORMER_PLAYERS_CAL_REBUILD_TIMEOUT_MS, maxBuffer: SUBPROCESS_MAX_BUFFER });
        formerPlayersCalCache.lastFailureAt = 0;
      } catch (err) {
        formerPlayersCalCache.lastFailureAt = Date.now();
        console.error('former-players-calendar rebuild failed:', formatExecError(err));
      }
      const fresh = readJsonWithMtime(FORMER_PLAYERS_CAL_DATA_PATH);
      if (!fresh || !fresh.data) throw new Error('Missing former-players-calendar data after rebuild');
      formerPlayersCalCache.at = Date.parse(fresh.data.generated_at || '') || Date.now();
      formerPlayersCalCache.mtimeMs = fresh.mtimeMs;
      formerPlayersCalCache.payload = fresh.data;
      return fresh.data;
    })().finally(() => {
      formerPlayersCalCache.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    formerPlayersCalCache.payload = diskPayload;
    formerPlayersCalCache.mtimeMs = disk.mtimeMs;
    return { ...diskPayload, refreshing: true };
  }
  if (diskPayload) {
    return Promise.race([
      formerPlayersCalCache.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, refreshing: true, stale: true }), 35000))
    ]);
  }
  return formerPlayersCalCache.inflight;
}

app.get('/api/former-players-calendar', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const payload = await getFormerPlayersCalendarPayload(req.query.refresh === '1');
    return res.json(payload);
  } catch (err) {
    console.error('former-players-calendar route error:', err && err.message ? err.message : err);
    const fallback = readJsonWithMtime(FORMER_PLAYERS_CAL_DATA_PATH);
    if (fallback && fallback.data) {
      return res.json({ ...fallback.data, fallback: true });
    }
    return res.status(500).json({ error: 'Unable to load former St. Louis players calendar data' });
  }
});

app.get('/api/push/public-key', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ configured: false, publicKey: '' });
});

const QUICK_TEAMS_TTL_MS = 45 * 1000;
const quickTeamCache = new Map();
const FIFA_RANKINGS_TTL_MS = 15 * 60 * 1000;
let fifaRankingsCache = { at: 0, map: null };
let fifaRankingsInFlight = null;

function ordinalSuffix(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

async function getFifaRankings(forceRefresh) {
  const now = Date.now();
  if (!forceRefresh && fifaRankingsCache.map && now - fifaRankingsCache.at < FIFA_RANKINGS_TTL_MS) {
    return fifaRankingsCache.map;
  }
  if (!forceRefresh && fifaRankingsInFlight) return fifaRankingsInFlight;
  fifaRankingsInFlight = (async () => {
    try {
      const data = await fetchJson(
        'https://api.fifa.com/api/v3/fifarankings/rankings/live?gender=1&sportType=0&language=en',
        4000
      );
      const map = {};
      for (const r of (data?.Results || [])) {
        if (!r || !r.IdCountry || !r.Rank) continue;
        map[String(r.IdCountry).toUpperCase()] = {
          rank: Number(r.Rank),
          prevRank: r.PrevRank != null ? Number(r.PrevRank) : null,
          pts: r.TotalPoints != null ? Number(r.TotalPoints) : null
        };
      }
      if (Object.keys(map).length > 0) {
        fifaRankingsCache = { at: Date.now(), map };
      }
      return fifaRankingsCache.map || map;
    } catch {
      return fifaRankingsCache.map || {};
    } finally {
      fifaRankingsInFlight = null;
    }
  })();
  return fifaRankingsInFlight;
}

const CONFIG_JS_PATH = path.join(__dirname, 'Sports', 'js', 'config.js');
let configuredTeamsCache = null;
let configuredTeamsMtimeMs = 0;

function getConfiguredTeams() {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(CONFIG_JS_PATH).mtimeMs;
  } catch {}
  if (configuredTeamsCache && configuredTeamsMtimeMs === mtimeMs) {
    return configuredTeamsCache;
  }
  try {
    const src = fs.readFileSync(CONFIG_JS_PATH, 'utf8');
    const ctx = { window: {} };
    ctx.window = ctx;
    vm.runInNewContext(src, ctx, { timeout: 500 });
    const cfg = ctx.STL && ctx.STL.config;
    configuredTeamsCache = {
      dashboard: Array.isArray(cfg?.TEAMS) ? cfg.TEAMS : [],
      others: Array.isArray(cfg?.OTHER_TEAMS) ? cfg.OTHER_TEAMS : []
    };
    configuredTeamsMtimeMs = mtimeMs;
  } catch (err) {
    console.error('Failed loading Sports/js/config.js:', err && err.message ? err.message : err);
    if (!configuredTeamsCache) {
      configuredTeamsCache = { dashboard: [], others: [] };
    }
  }
  return configuredTeamsCache;
}

function trimQuickEspnEvent(e) {
  if (!e || !e.competitions || !e.competitions[0]) return null;
  const c = e.competitions[0];
  const tc = {
    status: c.status || null,
    competitors: (c.competitors || []).map((x) => ({
      team: x.team ? { id: x.team.id, abbreviation: x.team.abbreviation, displayName: x.team.displayName } : null,
      homeAway: x.homeAway || null,
      score: x.score != null ? x.score : null,
      winner: x.winner === true
    }))
  };
  if (c.venue) tc.venue = c.venue;
  if (c.broadcasts) tc.broadcasts = c.broadcasts;
  if (c.odds) tc.odds = c.odds;
  if (c.seasonType) tc.seasonType = c.seasonType;
  const out = { id: e.id, date: e.date, competitions: [tc] };
  if (e.seasonType) out.seasonType = e.seasonType;
  if (e.season && e.season.displayName) out.season = { displayName: e.season.displayName };
  if (e.name) out.name = e.name;
  return out;
}

function trimQuickEspnTeam(t) {
  if (!t) return null;
  const out = {
    id: t.id != null ? String(t.id) : undefined,
    record: t.record || null,
    standingSummary: t.standingSummary || '',
    nextEvent: (t.nextEvent || []).map(trimQuickEspnEvent).filter(Boolean)
  };
  if (t.fifaRank != null) out.fifaRank = t.fifaRank;
  if (t.fifaPrevRank != null) out.fifaPrevRank = t.fifaPrevRank;
  if (t.fifaPoints != null) out.fifaPoints = t.fifaPoints;
  return out;
}

function computeCalendarYearSummary(teamId, events) {
  const yearNow = new Date().getFullYear();
  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const ev of (events || [])) {
    const c = ev.competitions?.[0];
    const st = c?.status?.type;
    if (!st || st.completed !== true) continue;
    const d = new Date(ev.date);
    if (!Number.isFinite(d.getTime()) || d.getFullYear() !== yearNow) continue;
    const us = (c.competitors || []).find((x) => String(x.team?.id) === String(teamId));
    const opp = (c.competitors || []).find((x) => String(x.team?.id) !== String(teamId));
    if (!us || !opp) continue;
    if (us.winner === true) wins++;
    else if (opp.winner === true) losses++;
    else ties++;
  }
  return { wins, losses, ties };
}

app.get('/api/quick-teams', async (req, res) => {
  const scope = String(req.query.scope || 'dashboard').toLowerCase();
  const forceRefresh = req.query.refresh === '1';
  const cfg = getConfiguredTeams();
  const pool = scope === 'others'
    ? cfg.others
    : (scope === 'all' ? [...cfg.dashboard, ...cfg.others] : cfg.dashboard);
  const espnTeams = pool.filter((t) => t && !t.manual && !t.kbo && !t.npbName && !t.masl && !t.optimx && !t.psl);
  const now = Date.now();
  const out = {};
  const toFetch = [];

  for (const t of espnTeams) {
    const cached = quickTeamCache.get(t.cardClass);
    if (!forceRefresh && cached && now - cached.at < QUICK_TEAMS_TTL_MS) {
      out[t.cardClass] = cached.events
        ? { team: cached.team, events: cached.events }
        : { team: cached.team };
    } else {
      toFetch.push(t);
    }
  }

  if (toFetch.length) {
    const needsFifa = toFetch.some((t) => !!t.fifaCode);
    const fifaPromise = needsFifa ? getFifaRankings(forceRefresh) : Promise.resolve({});

    await Promise.allSettled(toFetch.map(async (t) => {
      const baseUrl = `https://site.api.espn.com/apis/site/v2/sports/${encodeURIComponent(t.sport)}/${encodeURIComponent(t.leagueSlug)}/teams/${encodeURIComponent(t.id)}`;
      try {
        if (t.isNationalTeam) {
          const [teamData, schedPast, schedFix, fifaMap] = await Promise.all([
            fetchJson(baseUrl, 4500),
            fetchJson(`${baseUrl}/schedule`, 4500).catch(() => null),
            fetchJson(`${baseUrl}/schedule?fixture=true`, 4500).catch(() => null),
            fifaPromise
          ]);
          const mergedMap = new Map();
          for (const src of [schedPast?.events || [], schedFix?.events || []]) {
            for (const ev of src) {
              const trimmedEv = trimQuickEspnEvent(ev);
              if (trimmedEv && trimmedEv.id) mergedMap.set(String(trimmedEv.id), trimmedEv);
            }
          }
          const events = Array.from(mergedMap.values());
          const trimmed = trimQuickEspnTeam(teamData?.team || { id: t.id, nextEvent: [] });
          if (events.length) {
            const rec = computeCalendarYearSummary(t.id, events);
            trimmed.record = {
              items: [{
                summary: `${rec.wins}-${rec.losses}-${rec.ties}`,
                stats: [
                  { name: 'wins', value: rec.wins },
                  { name: 'losses', value: rec.losses },
                  { name: 'ties', value: rec.ties }
                ]
              }]
            };
          }
          const fifa = t.fifaCode && fifaMap ? fifaMap[String(t.fifaCode).toUpperCase()] : null;
          if (fifa && fifa.rank) {
            trimmed.fifaRank = fifa.rank;
            trimmed.fifaPrevRank = fifa.prevRank;
            trimmed.fifaPoints = fifa.pts;
            trimmed.standingSummary = `${fifa.rank}${ordinalSuffix(fifa.rank)} in FIFA World Ranking`;
          } else {
            trimmed.standingSummary = '';
          }
          quickTeamCache.set(t.cardClass, { at: Date.now(), team: trimmed, events });
          out[t.cardClass] = { team: trimmed, events };
          return;
        }
        const data = await fetchJson(baseUrl, 4500);
        if (data && data.team) {
          const trimmed = trimQuickEspnTeam(data.team);
          quickTeamCache.set(t.cardClass, { at: Date.now(), team: trimmed });
          out[t.cardClass] = { team: trimmed };
        }
      } catch {
        const stale = quickTeamCache.get(t.cardClass);
        if (stale) {
          out[t.cardClass] = stale.events
            ? { team: stale.team, events: stale.events, stale: true }
            : { team: stale.team, stale: true };
        }
      }
    }));
  }

  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    generated_at: new Date().toISOString(),
    teams: out
  });
});

app.use('/api', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).json({ error: 'API endpoint not found' });
});

app.use('/Sports', (req, res, next) => {
  let reqPath = req.path || '';
  try {
    reqPath = decodeURIComponent(reqPath);
  } catch {
    return res.status(400).send('Bad Request');
  }
  if (
    /^\/tools(\/|$)/i.test(reqPath) ||
    /\.(py|pyc|ps1|sh|tmp|env|bak)$/i.test(reqPath) ||
    reqPath.split('/').some((seg) => seg.startsWith('.') && seg.length > 0)
  ) {
    return res.status(404).send('Not Found');
  }
  return next();
});

app.use('/Sports', express.static(path.join(__dirname, 'Sports'), {
  dotfiles: 'ignore',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.includes(`${path.sep}data${path.sep}`)) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  }
}));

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
    if (file === 'index.html') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
    res.sendFile(path.join(__dirname, file));
  });
}

app.get('/manifest.webmanifest', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'manifest.webmanifest'));
});

app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(__dirname, 'sw.js'));
});

app.get('/', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.use((err, req, res, _next) => {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
    ? err.status
    : 500;
  if (status >= 500) {
    console.error('Unhandled server error:', err && err.message ? err.message : err);
  }
  if (res.headersSent) return;
  if (req.path && req.path.startsWith('/api')) {
    return res.status(status).json({ error: status >= 500 ? 'Internal server error' : 'Bad request' });
  }
  return res.status(status).send(status >= 500 ? 'Internal Server Error' : 'Bad Request');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
});
