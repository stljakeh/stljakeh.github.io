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
const PORT = Number(process.env.PORT) || 3000;

const COACHES_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'coaches.json');
const COACHES_CACHE_TTL_MS = 10 * 60 * 1000;
let coachesCache = { at: 0, payload: null };

const BATTLEHAWKS_LEADERS_PATH = path.join(__dirname, 'Sports', 'data', 'battlehawks-leaders.json');
const BATTLEHAWKS_CACHE_TTL_MS = 10 * 60 * 1000;
let battlehawksCache = { at: 0, payload: null };

const NPB_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'npb-lastgame.json');
const NPB_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-npb.py');
const KBO_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'kbo-lastgame.json');
const KBO_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-kbo.py');
const ASIA_CACHE_TTL_MS = 15 * 60 * 1000;
const asiaCache = {
  npb: { at: 0, payload: null, inflight: null },
  kbo: { at: 0, payload: null, inflight: null }
};

const AMBUSH_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'ambush.json');
const AMBUSH_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-ambush.py');
const AMBUSH_IDLE_TTL_MS = 15 * 60 * 1000;
const AMBUSH_LIVE_TTL_MS = 60 * 1000;
let ambushCache = { at: 0, payload: null, inflight: null };

const FORMER_PLAYERS_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'former-players.json');
const FORMER_PLAYERS_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-former-players.py');
const FORMER_PLAYERS_CACHE_TTL_MS = 60 * 60 * 1000;
let formerPlayersCache = { at: 0, payload: null, inflight: null };

const FORMER_PLAYERS_CAL_DATA_PATH = path.join(__dirname, 'Sports', 'data', 'former-players-calendar.json');
const FORMER_PLAYERS_CAL_SCRIPT_PATH = path.join(__dirname, 'Sports', 'tools', 'build-former-players-calendar.py');
const FORMER_PLAYERS_CAL_CACHE_TTL_MS = 10 * 60 * 1000;
let formerPlayersCalCache = { at: 0, payload: null, inflight: null };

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
  const raw = JSON.parse(fs.readFileSync(COACHES_DATA_PATH, 'utf8'));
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

async function getAsiaBaseballPayload(key, scriptPath, dataPath, forceRefresh) {
  const slot = asiaCache[key];
  const now = Date.now();
  if (!forceRefresh && slot.payload && now - slot.at < ASIA_CACHE_TTL_MS) {
    return slot.payload;
  }
  let diskPayload = null;
  let diskFresh = false;
  try {
    const existing = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    diskPayload = existing;
    const genMs = Date.parse(existing.generated_at || '');
    if (Number.isFinite(genMs) && now - genMs < ASIA_CACHE_TTL_MS) {
      diskFresh = true;
    }
  } catch {}
  if (!forceRefresh && diskFresh && diskPayload) {
    slot.at = now;
    slot.payload = diskPayload;
    return diskPayload;
  }
  if (!slot.inflight) {
    slot.inflight = (async () => {
      try {
        await execFileAsync('python3', [scriptPath], { timeout: 20000 });
      } catch {}
      const payload = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
      slot.at = Date.now();
      slot.payload = payload;
      return payload;
    })().finally(() => {
      slot.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    slot.payload = diskPayload;
    return diskPayload;
  }
  if (diskPayload) {
    return Promise.race([
      slot.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, stale: true }), 4500))
    ]);
  }
  return slot.inflight;
}

app.get('/api/npb-eagles', async (req, res) => {
  try {
    const payload = await getAsiaBaseballPayload('npb', NPB_SCRIPT_PATH, NPB_DATA_PATH, req.query.refresh === '1');
    return res.json(payload);
  } catch {
    return res.status(500).json({ error: 'Unable to load Rakuten Eagles data' });
  }
});

app.get('/api/kbo-dinos', async (req, res) => {
  try {
    const payload = await getAsiaBaseballPayload('kbo', KBO_SCRIPT_PATH, KBO_DATA_PATH, req.query.refresh === '1');
    return res.json(payload);
  } catch {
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
  const cachedTtl = ambushCacheTtlMs(ambushCache.payload);
  if (!forceRefresh && ambushCache.payload && now - ambushCache.at < cachedTtl) {
    return ambushCache.payload;
  }
  let diskPayload = null;
  let diskFresh = false;
  try {
    const existing = JSON.parse(fs.readFileSync(AMBUSH_DATA_PATH, 'utf8'));
    diskPayload = existing;
    const genMs = Date.parse(existing.generated_at || '');
    const diskTtl = ambushCacheTtlMs(existing);
    if (Number.isFinite(genMs) && now - genMs < diskTtl) {
      diskFresh = true;
    }
  } catch {}
  if (!forceRefresh && diskFresh && diskPayload) {
    ambushCache.at = now;
    ambushCache.payload = diskPayload;
    return diskPayload;
  }
  if (!ambushCache.inflight) {
    ambushCache.inflight = (async () => {
      try {
        await execFileAsync('python3', [AMBUSH_SCRIPT_PATH], { timeout: 25000 });
      } catch {}
      const payload = JSON.parse(fs.readFileSync(AMBUSH_DATA_PATH, 'utf8'));
      ambushCache.at = Date.now();
      ambushCache.payload = payload;
      return payload;
    })().finally(() => {
      ambushCache.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    ambushCache.payload = diskPayload;
    return diskPayload;
  }
  if (diskPayload) {
    return Promise.race([
      ambushCache.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, stale: true }), 4500))
    ]);
  }
  return ambushCache.inflight;
}

app.get('/api/ambush', async (req, res) => {
  try {
    const payload = await getAmbushPayload(req.query.refresh === '1');
    return res.json(payload);
  } catch {
    try {
      const fallback = JSON.parse(fs.readFileSync(AMBUSH_DATA_PATH, 'utf8'));
      return res.json({ ...fallback, fallback: true });
    } catch {
      return res.status(500).json({ error: 'Unable to load St. Louis Ambush data' });
    }
  }
});

async function getFormerPlayersPayload(forceRefresh) {
  const now = Date.now();
  if (!forceRefresh && formerPlayersCache.payload && now - formerPlayersCache.at < FORMER_PLAYERS_CACHE_TTL_MS) {
    return formerPlayersCache.payload;
  }
  let diskPayload = null;
  let diskFresh = false;
  try {
    const existing = JSON.parse(fs.readFileSync(FORMER_PLAYERS_DATA_PATH, 'utf8'));
    diskPayload = existing;
    const genMs = Date.parse(existing.generated_at || existing.generatedAt || '');
    if (Number.isFinite(genMs) && now - genMs < FORMER_PLAYERS_CACHE_TTL_MS) {
      diskFresh = true;
    }
  } catch {}
  if (!forceRefresh && diskFresh && diskPayload) {
    formerPlayersCache.at = now;
    formerPlayersCache.payload = diskPayload;
    return diskPayload;
  }
  if (!forceRefresh && diskPayload) {
    formerPlayersCache.at = now;
    formerPlayersCache.payload = diskPayload;
    return diskPayload;
  }
  if (!formerPlayersCache.inflight) {
    formerPlayersCache.inflight = (async () => {
      try {
        await execFileAsync('python3', [FORMER_PLAYERS_SCRIPT_PATH], { timeout: 90000 });
      } catch {}
      const payload = JSON.parse(fs.readFileSync(FORMER_PLAYERS_DATA_PATH, 'utf8'));
      formerPlayersCache.at = Date.now();
      formerPlayersCache.payload = payload;
      return payload;
    })().finally(() => {
      formerPlayersCache.inflight = null;
    });
  }
  if (diskPayload) {
    return Promise.race([
      formerPlayersCache.inflight,
      new Promise((resolve) => setTimeout(() => resolve({ ...diskPayload, stale: true }), 6000))
    ]);
  }
  return formerPlayersCache.inflight;
}

app.get('/api/former-players', async (req, res) => {
  try {
    const payload = await getFormerPlayersPayload(req.query.refresh === '1');
    return res.json(payload);
  } catch {
    try {
      const fallback = JSON.parse(fs.readFileSync(FORMER_PLAYERS_DATA_PATH, 'utf8'));
      return res.json({ ...fallback, fallback: true });
    } catch {
      return res.status(500).json({ error: 'Unable to load former St. Louis players data' });
    }
  }
});

async function getFormerPlayersCalendarPayload(forceRefresh) {
  const now = Date.now();
  if (!forceRefresh && formerPlayersCalCache.payload && now - formerPlayersCalCache.at < FORMER_PLAYERS_CAL_CACHE_TTL_MS) {
    return formerPlayersCalCache.payload;
  }
  let diskPayload = null;
  let diskFresh = false;
  try {
    const existing = JSON.parse(fs.readFileSync(FORMER_PLAYERS_CAL_DATA_PATH, 'utf8'));
    diskPayload = existing;
    const genMs = Date.parse(existing.generated_at || '');
    if (Number.isFinite(genMs) && now - genMs < FORMER_PLAYERS_CAL_CACHE_TTL_MS) {
      diskFresh = true;
    }
  } catch {}
  if (!forceRefresh && diskFresh && diskPayload) {
    formerPlayersCalCache.at = Date.parse(diskPayload.generated_at || '') || now;
    formerPlayersCalCache.payload = diskPayload;
    return diskPayload;
  }
  if (!formerPlayersCalCache.inflight) {
    formerPlayersCalCache.inflight = (async () => {
      try {
        await execFileAsync('python3', [FORMER_PLAYERS_CAL_SCRIPT_PATH], { timeout: 90000 });
      } catch (err) {
        console.error('former-players-calendar rebuild failed:', err && err.message ? err.message : err);
      }
      const payload = JSON.parse(fs.readFileSync(FORMER_PLAYERS_CAL_DATA_PATH, 'utf8'));
      formerPlayersCalCache.at = Date.now();
      formerPlayersCalCache.payload = payload;
      return payload;
    })().finally(() => {
      formerPlayersCalCache.inflight = null;
    });
  }
  if (!forceRefresh && diskPayload) {
    formerPlayersCalCache.payload = diskPayload;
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
  } catch {
    try {
      const fallback = JSON.parse(fs.readFileSync(FORMER_PLAYERS_CAL_DATA_PATH, 'utf8'));
      return res.json({ ...fallback, fallback: true });
    } catch {
      return res.status(500).json({ error: 'Unable to load former St. Louis players calendar data' });
    }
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
let configuredTeamsCache = null;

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

function getConfiguredTeams() {
  if (configuredTeamsCache) return configuredTeamsCache;
  try {
    const src = fs.readFileSync(path.join(__dirname, 'Sports', 'js', 'config.js'), 'utf8');
    const ctx = { window: {} };
    ctx.window = ctx;
    vm.runInNewContext(src, ctx);
    const cfg = ctx.STL && ctx.STL.config;
    configuredTeamsCache = {
      dashboard: Array.isArray(cfg?.TEAMS) ? cfg.TEAMS : [],
      others: Array.isArray(cfg?.OTHER_TEAMS) ? cfg.OTHER_TEAMS : []
    };
  } catch {
    configuredTeamsCache = { dashboard: [], others: [] };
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

app.use('/Sports', express.static(path.join(__dirname, 'Sports'), {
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
});
