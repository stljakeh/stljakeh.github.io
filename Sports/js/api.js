window.STL = window.STL || {};

STL.api = {

  _liveScoreCache: {},
  _summaryCache: {},
  _summaryInFlight: {},

  // Timeout wrapper: delegates to STL.shared when available.
  fetchWithTimeout: function(url, ms, fetchOpts) {
    if (window.STL && STL.shared) return STL.shared.fetchWithTimeout(url, ms, fetchOpts);
    ms = ms || 8000;
    if (typeof AbortController === 'undefined') return fetch(url, fetchOpts);
    const ctrl = new AbortController();
    const t = setTimeout(function() { ctrl.abort(); }, ms);
    const opts = fetchOpts ? Object.assign({}, fetchOpts, { signal: ctrl.signal }) : { signal: ctrl.signal };
    return fetch(url, opts).then(function(r) { clearTimeout(t); return r; }, function(e) { clearTimeout(t); throw e; });
  },

  fetchTextWithTimeout: function(url, ms, fetchOpts) {
    if (window.STL && STL.shared && STL.shared.fetchTextWithTimeout) {
      return STL.shared.fetchTextWithTimeout(url, ms, fetchOpts);
    }
    ms = ms || 6500;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const opts = ctrl
      ? (fetchOpts ? Object.assign({}, fetchOpts, { signal: ctrl.signal }) : { signal: ctrl.signal })
      : fetchOpts;
    return new Promise(function(resolve, reject) {
      let done = false;
      const timer = setTimeout(function() {
        if (done) return;
        done = true;
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        const err = new Error('timeout');
        err.name = 'AbortError';
        reject(err);
      }, ms);
      const finishOk = function(val) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(val);
      };
      const finishErr = function(err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(err);
      };
      fetch(url, opts).then(function(resp) {
        if (!resp.ok) {
          if (resp.body && resp.body.cancel) { try { resp.body.cancel(); } catch (e) {} }
          finishErr(new Error('HTTP ' + resp.status));
          return;
        }
        resp.text().then(finishOk, finishErr);
      }, finishErr);
    });
  },

  raceUrls: function(urls, ms) {
    if (window.STL && STL.shared) return STL.shared.raceUrls(urls, ms);
    return new Promise(function(resolve, reject) {
      let pending = urls.length;
      let lastErr = null;
      let settled = false;
      if (!pending) { reject(new Error('no urls')); return; }
      const fail = function(e) {
        lastErr = e;
        if (--pending === 0 && !settled) reject(lastErr);
      };
      urls.forEach(function(u) {
        STL.api.fetchTextWithTimeout(u, ms).then(function(text) {
          if (settled) return;
          let parsed = null;
          try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
          if (parsed && typeof parsed === 'object') {
            settled = true;
            resolve(new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } }));
          } else {
            fail(new Error('non-JSON body'));
          }
        }, fail);
      });
    });
  },

  ensureJson: async function(resp) {
    if (window.STL && STL.shared) return STL.shared.ensureJson(resp);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const text = await resp.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
    if (parsed && typeof parsed === 'object') {
      return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('non-JSON body');
  },

  // Bounded-parallel map: caps proxy burst size so cors.lol doesn't 429
  // the whole refresh. Preserves input order. Limit ~4 keeps dashboard
  // (4 teams) at full speed while others.html (9 teams) stays under limits.
  mapLimit: async function(list, limit, fn) {
    limit = limit || 4;
    const out = new Array(list.length);
    let i = 0;
    const workers = [];
    const n = Math.min(limit, list.length);
    for (let w = 0; w < n; w++) {
      workers.push((async function() {
        while (true) {
          const idx = i++;
          if (idx >= list.length) return;
          out[idx] = await fn(list[idx], idx);
        }
      })());
    }
    await Promise.all(workers);
    return out;
  },

  _jitterSleep: function(baseMs, spreadMs) {
    if (window.STL && STL.shared) return STL.shared.jitterSleep(baseMs, spreadMs);
    const ms = (baseMs || 350) + Math.random() * (spreadMs == null ? 450 : spreadMs);
    return STL.api._sleep(ms);
  },

  fetchWithFallback: async function(url, ms, opts) {
    if (window.STL && STL.shared) return STL.shared.fetchResponseWithFallback(url, ms, opts);
    ms = ms || 6500;
    const maxRounds = (opts && opts.maxRounds) || 2;
    try {
      const text = await STL.api.fetchTextWithTimeout(url, ms);
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (e0) { parsed = null; }
      if (parsed && typeof parsed === 'object') {
        return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('non-JSON body');
    } catch (e) {
      const isAbort = e && e.name === 'AbortError';
      const isTypeError = (typeof TypeError !== 'undefined' && e instanceof TypeError) ||
        (e && e.name === 'TypeError');
      const isBadBody = e && e.message === 'non-JSON body';
      let isRetryableStatus = false;
      if (e && typeof e.message === 'string') {
        const m = e.message.match(/^HTTP (\d+)/);
        if (m) {
          const st = parseInt(m[1], 10);
          isRetryableStatus = (st === 429 || (st >= 500 && st <= 599));
        }
      }
      if (!isAbort && !isTypeError && !isBadBody && !isRetryableStatus) throw e;
      const proxies = (STL.api.HT && STL.api.HT.proxies) || [];
      const urls = proxies.map(function(p) { return p + encodeURIComponent(url); });
      for (let round = 0; round < maxRounds; round++) {
        if (round > 0) await STL.api._jitterSleep(250, 350);
        try {
          return await STL.api.raceUrls(urls, ms);
        } catch (e2) {}
      }
      throw e;
    }
  },

  // Deduplicated + short-TTL cached ESPN summary fetcher so box score,
  // live win probability, and gameday lineups share one HTTP call per event.
  fetchEspnSummary: async function(team, eventId) {
    if (!eventId) return null;
    const key = team.sport + '/' + team.leagueSlug + '/' + eventId;
    const now = Date.now();
    const cached = STL.api._summaryCache[key];
    if (cached && now - cached.at < 15000) return cached.data;
    if (STL.api._summaryInFlight[key]) return STL.api._summaryInFlight[key];
    STL.api._summaryInFlight[key] = (async function() {
      try {
        const resp = await STL.api.fetchWithFallback(
          'https://site.api.espn.com/apis/site/v2/sports/' + team.sport + '/' + team.leagueSlug + '/summary?event=' + eventId
        );
        if (!resp.ok) return null;
        const data = await resp.json();
        STL.api._summaryCache[key] = { at: Date.now(), data: data };
        return data;
      } catch (e) {
        return null;
      } finally {
        delete STL.api._summaryInFlight[key];
      }
    })();
    return STL.api._summaryInFlight[key];
  },

  enrichLiveScores: async function() {
    const teams = STL.dashboard.teamList().filter(t => !t.manual && !t.npbName && !t.kbo && !t.masl && !t.optimx && !t.psl);
    const sports = new Set(teams.map(t => t.sport + '/' + t.leagueSlug));
    if (sports.size === 0) return;
    const now = new Date();
    const dates = [];
    for (let i = -1; i <= 1; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() + i);
      dates.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
    }
    // Throttled (limit 2): keeps scoreboard enrichment from bursting the
    // proxies concurrently with fetchTeam on initial load.
    await STL.api.mapLimit([...sports], 2, async function(key) {
      const sportTeams = teams.filter(function(t) { return t.sport + '/' + t.leagueSlug === key; });
      const prior = {};
      for (const t of sportTeams) {
        const cached = STL.api._liveScoreCache[t.cardClass];
        if (t._liveEvent) {
          prior[t.cardClass] = { event: t._liveEvent, scoreData: t._liveScoreData, status: t._liveStatus };
        } else if (cached) {
          prior[t.cardClass] = cached;
        }
      }
      try {
        // ESPN rejects multi-date scoreboard queries (dates=A-B-C now 400s),
        // so fetch yesterday/today/tomorrow individually and merge. Same
        // coverage as the old dash-joined single request. Sequential per
        // sport (not parallel) to stay under proxy burst limits.
        const days = [];
        for (const day of dates) {
          const resp = await STL.api.fetchWithFallback('https://site.api.espn.com/apis/site/v2/sports/' + key + '/scoreboard?dates=' + day, 5000, { maxRounds: 1 });
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          days.push(await resp.json());
        }
        const seen = {};
        const events = [];
        for (const data of days) {
          for (const ev of (data.events || [])) {
            if (ev && ev.id != null && !seen[ev.id]) { seen[ev.id] = true; events.push(ev); }
          }
        }
        for (const ev of events) {
          const comps = ev.competitions?.[0]?.competitors;
          if (!comps) continue;
          const status = ev.competitions[0].status;
          for (const t of sportTeams) {
            const isOurs = comps.some(c => String(c.team.id) === String(t.id));
            if (!isOurs) continue;
            if (status?.type?.state === 'in') {
              t._liveEvent = ev;
              t._liveScoreData = comps;
              t._liveStatus = status;
            } else if (t._liveEvent && t._liveEvent.id === ev.id) {
              t._liveScoreData = comps;
              t._liveStatus = status;
            }
          }
        }
        for (const t of sportTeams) {
          if (t._liveEvent) {
            STL.api._liveScoreCache[t.cardClass] = { event: t._liveEvent, scoreData: t._liveScoreData, status: t._liveStatus };
          } else {
            delete STL.api._liveScoreCache[t.cardClass];
          }
        }
      } catch (e) {
        for (const t of sportTeams) {
          if (prior[t.cardClass]) {
            t._liveEvent = prior[t.cardClass].event;
            t._liveScoreData = prior[t.cardClass].scoreData;
            t._liveStatus = prior[t.cardClass].status;
          }
        }
      }
    });
  },

  fetchMlsStandings: async function() {
    try {
      const matches = await STL.api.fetchMlsMatches();
      if (!matches || !matches.length) return;

      const finals = [];
      let latestMs = 0;
      const std = {};
      for (const m of matches) {
        if (m.match_status !== 'finalWhistle') continue;
        if (m.home_team_goals == null || m.away_team_goals == null) continue;
        const hc = m.home_team_three_letter_code;
        const ac = m.away_team_three_letter_code;
        if (!hc || !ac) continue;
        const ts = m.planned_kickoff_time ? new Date(m.planned_kickoff_time).getTime() : 0;
        if (isFinite(ts) && ts > latestMs) latestMs = ts;
        finals.push({ hc: hc, ac: ac, hg: m.home_team_goals, ag: m.away_team_goals, ts: isFinite(ts) ? ts : 0 });
        for (const id of [hc, ac]) {
          if (!std[id]) std[id] = { w: 0, l: 0, d: 0, pts: 0 };
        }
        if (m.home_team_goals > m.away_team_goals) { std[hc].w++; std[hc].pts += 3; std[ac].l++; }
        else if (m.away_team_goals > m.home_team_goals) { std[ac].w++; std[ac].pts += 3; std[hc].l++; }
        else { std[hc].d++; std[ac].d++; std[hc].pts++; std[ac].pts++; }
      }

      const west = STL.config.MLSWEST.map(function(t) {
        return { id: t.espn, code: t.code, pts: (std[t.code] || { pts: 0 }).pts };
      });
      west.sort(function(a, b) { return b.pts - a.pts || a.id.localeCompare(b.id); });
      const currRankMap = {};
      west.forEach(function(t, i) {
        window._mlsConfTeams.push({ id: t.id, pts: t.pts });
        window._mlsOverall[t.id] = (i + 1) + STL.utils.suffix(i + 1);
        currRankMap[t.id] = i + 1;
      });

      window._mlsPrevRanks = {};
      if (latestMs > 0 && finals.length) {
        const calcRanksAt = function(cutoffMs) {
          const pPts = {};
          let anyBefore = false;
          for (const f of finals) {
            if (f.ts && f.ts <= cutoffMs) {
              anyBefore = true;
              if (f.hg > f.ag) pPts[f.hc] = (pPts[f.hc] || 0) + 3;
              else if (f.ag > f.hg) pPts[f.ac] = (pPts[f.ac] || 0) + 3;
              else { pPts[f.hc] = (pPts[f.hc] || 0) + 1; pPts[f.ac] = (pPts[f.ac] || 0) + 1; }
            }
          }
          if (!anyBefore) return null;
          const prevWest = STL.config.MLSWEST.map(function(t) {
            return { id: t.espn, pts: pPts[t.code] || 0 };
          });
          prevWest.sort(function(a, b) { return b.pts - a.pts || a.id.localeCompare(b.id); });
          const out = {};
          prevWest.forEach(function(t, i) { out[t.id] = i + 1; });
          return out;
        };
        const r14 = calcRanksAt(latestMs - 14 * 86400000);
        const r21 = calcRanksAt(latestMs - 21 * 86400000);
        west.forEach(function(t) {
          if (r14 && r14[t.id] && r14[t.id] !== currRankMap[t.id]) {
            window._mlsPrevRanks[t.id] = r14[t.id];
          } else if (r21 && r21[t.id]) {
            window._mlsPrevRanks[t.id] = r21[t.id];
          } else if (r14 && r14[t.id]) {
            window._mlsPrevRanks[t.id] = r14[t.id];
          }
        });
      }
    } catch (e) {}
  },

  fetchLineup: async function(team, event) {
    if (!event || !STL.utils.isGameDay(event)) return;
    const comp = event.competitions?.[0];
    if (!comp) return;
    const eventId = event.id;
    try {
      const data = await STL.api.fetchEspnSummary(team, eventId);
      if (!data) return;

      if (team.sport === 'baseball') {
        const players = data.boxscore?.players;
        if (!players) return;
        const teamIdx = players.findIndex(p => String(p.team?.id) === String(team.id));
        if (teamIdx === -1) return;
        const batting = players[teamIdx]?.statistics?.find(s => s.type === 'batting');
        if (!batting?.athletes) return;
        const batters = batting.athletes
          .filter(a => a.starter === true && a.batOrder > 0)
          .sort((a, b) => a.batOrder - b.batOrder)
          .map(a => ({
            batOrder: a.batOrder,
            position: a.position?.abbreviation || '',
            name: a.athlete?.displayName || ''
          }));
        const pitching = players[teamIdx]?.statistics?.find(s => s.type === 'pitching');
        let sp = null;
        if (pitching?.athletes) {
          const spData = pitching.athletes.find(a => a.starter === true);
          if (spData) {
            sp = {
              name: spData.athlete?.displayName || '',
              throws: spData.athlete?.throws || ''
            };
          }
        }
        if (batters.length) {
          team._lineupData = { sport: 'baseball', batters: batters, startingPitcher: sp };
        }
      } else if (team.sport === 'soccer') {
        const rosters = data.rosters;
        if (!rosters) return;
        const teamRoster = rosters.find(r => String(r.team?.id) === String(team.id));
        if (!teamRoster?.roster) return;
        const formation = teamRoster.formation || '';
        const starters = teamRoster.roster
          .filter(p => p.starter === true)
          .sort((a, b) => parseInt(a.formationPlace || 0) - parseInt(b.formationPlace || 0))
          .map(p => ({
            formationPlace: parseInt(p.formationPlace || 0),
            position: p.position?.abbreviation || '',
            name: p.athlete?.displayName || '',
            jersey: p.jersey || ''
          }));
        if (starters.length) {
          team._lineupData = { sport: 'soccer', formation: formation, starters: starters };
        }
      } else if (team.sport === 'hockey') {
        const players = data.boxscore?.players;
        if (!players) return;
        const teamIdx = players.findIndex(p => String(p.team?.id) === String(team.id));
        if (teamIdx === -1) return;
        const stats = players[teamIdx]?.statistics;
        if (!stats) return;
        const forwards = stats.find(s => s.name === 'forwards')?.athletes
          ?.filter(a => a.athlete?.scratched === false)
          ?.map(a => ({
            name: a.athlete?.displayName || '',
            position: a.athlete?.position?.abbreviation || ''
          })) || [];
        const defensemen = stats.find(s => s.name === 'defenses')?.athletes
          ?.filter(a => a.athlete?.scratched === false)
          ?.map(a => ({
            name: a.athlete?.displayName || '',
            position: a.athlete?.position?.abbreviation || ''
          })) || [];
        const goalies = stats.find(s => s.name === 'goalies')?.athletes
          ?.filter(a => a.athlete?.scratched === false)
          ?.map(a => ({
            name: a.athlete?.displayName || '',
            position: a.athlete?.position?.abbreviation || ''
          })) || [];
        let startingGoalie = null;
        const teamComp = comp.competitors?.find(c => String(c.team.id) === String(team.id));
        const probs = teamComp?.probables;
        if (probs) {
          const sg = probs.find(p => p.name === 'probableStartingGoalie');
          if (sg) startingGoalie = { name: sg.athlete?.fullName || '' };
        }
        if (forwards.length || defensemen.length || goalies.length) {
          team._lineupData = { sport: 'hockey', forwards: forwards, defensemen: defensemen, goalies: goalies, startingGoalie: startingGoalie };
        }
      }
    } catch (e) {}
  },

  fetchBoxScore: async function(team, event) {
    if (!event) return;
    try {
      const data = await STL.api.fetchEspnSummary(team, event.id);
      if (!data) return;
      const bs = STL.api.parseBoxScore(data, event.id, false, team);
      if (bs) {
        team._boxScoreData = bs;
        team._boxScoreEventId = event.id;
      }
    } catch (e) {}
  },

  parseBoxScore: function(data, eventId, isLive, team) {
    try {
      const comps = data?.competitions?.[0]?.competitors || data?.header?.competitions?.[0]?.competitors;
      if (!comps || comps.length < 2) return null;
      const home = comps.find(c => c.homeAway === 'home');
      const away = comps.find(c => c.homeAway === 'away') || comps.find(c => c !== home);
      if (!home || !away) return null;
      const sport = team ? team.sport : '';
      const abbrFor = function(id) {
        const c = comps.find(function(x) { return String(x.team?.id) === String(id); });
        return c && c.team ? (c.team.abbreviation || c.team.shortDisplayName || '') : '';
      };
      const bs = {
        eventId: eventId,
        isLive: !!isLive,
        header: {
          home: { id: String(home.team?.id), abbr: abbrFor(home.team?.id) || 'H', name: home.team?.displayName || '', score: STL.utils.getScoreDisplay(home) },
          away: { id: String(away.team?.id), abbr: abbrFor(away.team?.id) || 'A', name: away.team?.displayName || '', score: STL.utils.getScoreDisplay(away) }
        },
        parts: [],
        scoring: [],
        teamStats: []
      };

      const lineVal = function(entry) {
        if (entry == null) return '';
        if (typeof entry === 'string' || typeof entry === 'number') return String(entry);
        if (entry.displayValue != null) return String(entry.displayValue);
        if (entry.value != null) return String(entry.value);
        return '';
      };
      const SKIP_LABEL = '__SKIP__';
      const labelFor = function(entry, idx) {
        if (entry && typeof entry === 'object') {
          const n = parseInt(entry.number, 10);
          if (!isNaN(n)) return n <= 3 ? String(n) : (n === 4 ? 'OT' : n === 5 ? 'SO' : String(n));
          if (entry.name) {
            const nm = String(entry.name).trim().replace(/[^a-z0-9]/gi, '').toLowerCase();
            if (nm === 't' || nm === 'tot' || nm === 'total' || nm === 'f' || nm === 'fin' || nm === 'final' || nm === 'ft') return SKIP_LABEL;
            if (nm === 'ot' || nm === 'ovt' || nm === 'overtime') return 'OT';
            if (nm === 'so' || nm === 'shootout' || nm === 'ps') return 'SO';
            const dm = nm.match(/^(\d+)$/);
            if (dm) return sport === 'basketball' ? 'Q' + dm[1] : dm[1];
            const qm = nm.match(/^q(\d+)$/) || nm.match(/^(\d+)q(r|t)?$/);
            if (qm) return 'Q' + qm[1];
            const hm = nm.match(/^(\d+)h(alf)?$/);
            if (hm) return hm[1] + 'H';
          }
        }
        return String((idx || 0) + 1);
      };
      const pushParts = function(la, lb) {
        const len = Math.max(la.length, lb.length);
        for (let i = 0; i < len; i++) {
          const label = labelFor(la[i] || lb[i] || { number: i + 1 }, i);
          if (label === SKIP_LABEL) continue;
          bs.parts.push({ label: label, home: lineVal(la[i]), away: lineVal(lb[i]) });
        }
        bs.parts.push({ label: 'T', home: bs.header.home.score, away: bs.header.away.score });
      };

      const homeLS = home.linescores;
      const awayLS = away.linescores;
      if (homeLS && awayLS && homeLS.length && awayLS.length) {
        pushParts(homeLS, awayLS);
      } else if (data?.boxscore?.teams) {
        const hb = data.boxscore.teams.find(t => String(t.team?.id) === String(home.team?.id));
        const ab = data.boxscore.teams.find(t => String(t.team?.id) === String(away.team?.id));
        const hls = hb && hb.linescores;
        const als = ab && ab.linescores;
        if (hls && als && hls.length && als.length) pushParts(hls, als);
      }

      const isGoalType = function(d) {
        const t = d && d.type && (d.type.text || d.type.name);
        return !!t && /goal|touchdown|home.?run|field goal|extra point|two.?point|safety|dunk|layup|three.?point|free throw/i.test(String(t));
      };
      const playSources = [
        data?.header?.competitions?.[0]?.details,
        data?.competitions?.[0]?.details,
        data?.plays
      ];
      let plays = data?.scoringPlays || [];
      if (!plays.length) {
        for (const src of playSources) {
          if (!src || !src.length) continue;
          const flagged = src.filter(function(d) { return d && d.scoringPlay === true; });
          if (flagged.length) { plays = flagged; break; }
        }
      }
      if (!plays.length) {
        for (const src of playSources) {
          if (!src || !src.length) continue;
          const typed = src.filter(function(d) { return d && isGoalType(d); });
          if (typed.length) { plays = typed; break; }
        }
      }
      if (plays.length) {
        const periodLabel = function(p) {
          if (typeof p === 'number') return p <= 3 ? ['1st', '2nd', '3rd'][p - 1] : (p === 4 ? 'OT' : p === 5 ? 'SO' : String(p));
          if (p && typeof p === 'object') {
            const n = parseInt(p.number, 10);
            if (!isNaN(n)) return n <= 3 ? ['1st', '2nd', '3rd'][n - 1] : (n === 4 ? 'OT' : n === 5 ? 'SO' : String(n));
            if (p.displayValue) return String(p.displayValue);
          }
          return '';
        };
        for (const play of plays) {
          const type = (play.type && (play.type.text || play.type.name)) || '';
          const teamId = play.team && play.team.id;
          const abbr = abbrFor(teamId) || (play.team && play.team.abbreviation) || '';
          const pNames = (play.participants || []).map(pn => pn.athlete && pn.athlete.displayName).filter(Boolean);
          const clock = (play.clock && play.clock.displayValue) || (play.time && play.time.displayValue) || (play.clock && play.clock.value) || '';
          let text = '';
          if (pNames.length) {
            const scorer = pNames[0];
            const assists = pNames.slice(1);
            text = scorer + (assists.length ? ' (' + assists.join(', ') + ')' : '');
          } else if (play.text || play.shortText || play.description || play.textDescription) {
            text = play.text || play.shortText || play.description || play.textDescription;
          } else {
            continue;
          }
          let kind = '';
          if (type && sport && (sport === 'football' || sport === 'basketball') && type !== 'Goal') kind = type;
          bs.scoring.push({
            teamId: teamId != null ? String(teamId) : '',
            abbr: abbr || '',
            period: periodLabel(play.period),
            clock: String(clock),
            text: kind ? kind + ' ' + text : text,
            ours: team ? String(teamId) === String(team.id) : false
          });
        }
      }

      if (data?.boxscore?.teams) {
        for (const blk of data.boxscore.teams) {
          const tri = String(blk.team?.id || '');
          const st = blk.statistics || [];
          const val = function(name) {
            const s = st.find(s => s.name === name);
            return s && s.displayValue != null ? String(s.displayValue) : null;
          };
          if (sport === 'baseball') {
            const R = val('runs'), H = val('hits'), E = val('errors');
            if (R != null || H != null || E != null) {
              bs.teamStats.push({
                abbr: abbrFor(tri) || blk.team?.abbreviation || '',
                ours: tri === String(team.id),
                label: 'R-H-E',
                value: (R == null ? '-' : R) + '-' + (H == null ? '-' : H) + '-' + (E == null ? '-' : E)
              });
            }
          } else if (sport === 'hockey') {
            const s = val('shotsOnGoal') || val('shots');
            if (s != null) {
              bs.teamStats.push({
                abbr: abbrFor(tri) || blk.team?.abbreviation || '',
                ours: tri === String(team.id),
                label: 'Shots',
                value: s
              });
            }
          }
        }
      }

      const gi = data?.gameInfo || {};
      const hComp = data?.header?.competitions?.[0] || data?.competitions?.[0] || {};
      const venueObj = gi.venue || hComp.venue || null;
      const venueName = venueObj && (venueObj.fullName || venueObj.shortName)
        ? String(venueObj.fullName || venueObj.shortName).trim() : '';
      let locStr = '';
      if (venueObj && venueObj.address) {
        const addr = venueObj.address;
        const city = addr.city ? String(addr.city).trim() : '';
        const state = addr.state ? String(addr.state).trim() : '';
        const country = addr.country ? String(addr.country).trim() : '';
        if (city && (!venueName || venueName.toLowerCase().indexOf(city.split(',')[0].trim().toLowerCase()) === -1)) {
          if (city.indexOf(',') !== -1) locStr = city;
          else if (state) locStr = city + ', ' + state;
          else if (country && !/^(usa|united states)$/i.test(country)) locStr = city + ', ' + country;
          else locStr = city;
        }
      }
      const attRaw = gi.attendance != null ? gi.attendance : hComp.attendance;
      const attNum = Number(attRaw);
      const attStr = (isFinite(attNum) && attNum > 0) ? ('Att. ' + attNum.toLocaleString('en-US')) : '';
      const durRaw = gi.gameTime || gi.duration || hComp.duration || '';
      const durStr = durRaw ? ('Time ' + String(durRaw).trim()) : '';
      let weatherStr = '';
      if (gi.weather) {
        const w = gi.weather;
        const temp = w.temperature != null ? (String(w.temperature).trim() + '\u00B0') : '';
        const cond = w.displayValue ? String(w.displayValue).trim() : '';
        if (temp && cond && cond.toLowerCase().indexOf(temp.toLowerCase()) === -1) weatherStr = temp + ', ' + cond;
        else weatherStr = cond || temp;
      }
      const infoParts = [venueName, locStr, durStr, attStr, weatherStr].filter(Boolean);
      if (infoParts.length) {
        const venueLabel = sport === 'baseball' ? 'Park' : (sport === 'hockey' || sport === 'basketball') ? 'Arena' : 'Stadium';
        bs.scoring.push({
          period: 'Game Info',
          clock: venueLabel,
          text: infoParts.join(' · '),
          abbr: '',
          ours: false
        });
      }
      if (Array.isArray(gi.officials) && gi.officials.length) {
        const refs = [];
        const matched = gi.officials.filter(function(o) {
          const pos = (o.position && (o.position.displayName || o.position.name)) || '';
          return /referee|crew chief/i.test(pos);
        });
        const src = matched.length ? matched : (gi.officials.length === 1 ? gi.officials : []);
        for (const o of src) {
          const nm = String(o.displayName || o.fullName || '').trim();
          if (nm && refs.indexOf(nm) === -1) refs.push(nm);
          if (refs.length >= 2) break;
        }
        if (refs.length) {
          bs.scoring.push({
            period: 'Game Info',
            clock: 'Ref',
            text: refs.join(', '),
            abbr: '',
            ours: false
          });
        }
      }

      if (!bs.parts.length && !bs.scoring.length && !bs.teamStats.length) return null;
      return bs;
    } catch (e) { return null; }
  },

  fetchWinProb: async function(team, event) {
    if (!event) return;
    const comp = event.competitions?.[0];
    if (!comp) return;
    const st = comp.status?.type;
    const eventId = event.id;
    const isLive = st?.state === 'in';

    try {
      if (isLive) {
        const data = await STL.api.fetchEspnSummary(team, eventId);
        if (!data) return;
        const summaryComps = data?.competitions?.[0]?.competitors || data?.header?.competitions?.[0]?.competitors;
        const summaryStatus = data?.competitions?.[0]?.status || data?.header?.competitions?.[0]?.status;
        if (summaryComps) {
          if (!team._liveEvent) team._liveEvent = event;
          team._liveScoreData = summaryComps;
          team._liveStatus = summaryStatus;
        }
        team._liveBoxScore = STL.api.parseBoxScore(data, eventId, true, team) || null;
        const wp = data.winprobability;
        if (!wp || !wp.length) return;
        const latest = wp[wp.length - 1];
        const homePct = latest.homeWinPercentage;
        const tiePct = latest.tiePercentage || 0;
        const isHome = comp.competitors?.find(c => String(c.team.id) === String(team.id))?.homeAway === 'home';
        let winPct = isHome ? homePct : (1 - homePct - tiePct);
        team._winProb = Math.max(0, Math.round(winPct * 1000) / 10);
        team._winProbLive = true;
      } else {
        const d = new Date(event.date);
        const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
        const resp = await STL.api.fetchWithFallback(
          'https://site.api.espn.com/apis/site/v2/sports/' + team.sport + '/' + team.leagueSlug + '/scoreboard?dates=' + dateStr + '&includeOdds=true'
        );
        if (!resp.ok) return;
        const data = await resp.json();
        const ev = data.events?.find(e => e.id === eventId);
        if (!ev) return;
        const odds = ev.competitions?.[0]?.odds?.[0];
        if (!odds) return;
        const isHome = ev.competitions[0].competitors?.find(c => String(c.team.id) === String(team.id))?.homeAway === 'home';
        const ml = isHome ? odds.moneyline?.home?.close?.odds : odds.moneyline?.away?.close?.odds;
        if (!ml) return;
        const num = parseInt(ml);
        let winPct;
        if (num < 0) {
          winPct = Math.abs(num) / (Math.abs(num) + 100);
        } else {
          winPct = 100 / (num + 100);
        }
        team._winProb = Math.round(winPct * 1000) / 10;
        team._winProbLive = false;
      }
    } catch (e) {}
  },

  /* MLS-official data: stats-api.mlssoccer.com sends CORS *, so plain fetch with localStorage caching */

  fetchMlsMatches: async function() {
    if (window.STL && STL.shared) return STL.shared.fetchMlsMatches();
    const url = 'https://stats-api.mlssoccer.com/matches/seasons/' + STL.config.MLS_SEASON_ID +
      '?competition_id=' + STL.config.MLS_COMPETITION_ID +
      '&match_date%5Bgte%5D=2026-02-01&match_date%5Blte%5D=2026-12-31' +
      '&per_page=1000&sort=planned_kickoff_time%3Aasc';
    const cacheKey = 'mls_cache_' + btoa(url);
    const ttlMs = 6 * 3600000;
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Date.now() < parsed.expiry) return parsed.data;
      }
    } catch (e) {}
    try {
      const resp = await STL.api.fetchWithFallback(url);
      if (!resp.ok) return [];
      const data = await resp.json();
      const matches = (data && data.schedule) || [];
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ data: matches, expiry: Date.now() + ttlMs }));
      } catch (e) {}
      return matches;
    } catch (e) {
      return [];
    }
  },

  findNextGameFromScoreboard: async function(team, startDate) {
    // Memoized per team (6h TTL): an offseason team would otherwise run up to
    // 14 scoreboard checks on every refresh. A found future event is reused
    // while still upcoming; a miss is reused for the TTL.
    var memoKey = 'stl_nextgame_' + team.sport + '_' + team.leagueSlug + '_' + team.id;
    var nowMs = Date.now();
    try {
      var memo = JSON.parse(localStorage.getItem(memoKey));
      if (memo && nowMs < memo.expiry) {
        if (memo.event && new Date(memo.event.date).getTime() > nowMs) return memo.event;
        if (!memo.event) return null;
      }
    } catch (e) {}
    var found = await STL.api.scanNextGameFromScoreboard(team, startDate);
    try {
      localStorage.setItem(memoKey, JSON.stringify({ event: found, expiry: nowMs + 6 * 3600000 }));
    } catch (e) {}
    return found;
  },

  // Batched scoreboard scan (3 days concurrently per round) instead of 14
  // sequential waits; stops as soon as the earliest upcoming game is found.
  scanNextGameFromScoreboard: async function(team, startDate) {
    var d = new Date(startDate || Date.now());
    var days = [];
    for (var i = 1; i <= 14; i++) {
      var check = new Date(d);
      check.setDate(check.getDate() + i);
      days.push(check.toISOString().slice(0, 10).replace(/-/g, ''));
    }
    var base = 'https://site.api.espn.com/apis/site/v2/sports/' + team.sport + '/' + team.leagueSlug + '/scoreboard?dates=';
    for (var start = 0; start < days.length; start += 3) {
      var batch = days.slice(start, start + 3);
      var results = await Promise.all(batch.map(function(dateStr) {
        return STL.api.fetchWithFallback(base + dateStr, 4500, { maxRounds: 1 }).then(async function(resp) {
          if (!resp.ok) return null;
          var data = await resp.json();
          for (var j = 0; j < (data.events || []).length; j++) {
            var ev = data.events[j];
            var comps = ev.competitions?.[0]?.competitors;
            if (!comps) continue;
            var isOurs = comps.some(function(c) { return String(c.team.id) === String(team.id); });
            if (isOurs && ev.competitions?.[0]?.status?.type?.state === 'pre') return ev;
          }
          return null;
        }).catch(function() { return null; });
      }));
      for (var r = 0; r < results.length; r++) {
        if (results[r]) return results[r];
      }
    }
    return null;
  },

  // True when a completed game's status indicates it ended in overtime or
  // a shootout. Schedule events carry e.g. detail 'Final/OT'
  // (shortDetail 'Final/OT', altDetail 'OT'); shootouts show 'Final/SO'.
  isOvertimeGame: function(ev) {
    try {
      const t = ev.competitions?.[0]?.status?.type || {};
      const hay = [t.detail, t.shortDetail, t.altDetail].filter(Boolean).join(' ');
      return /(^|[\/\s])(OT|SO)\b|shootout/i.test(hay);
    } catch (e) { return false; }
  },

  // Previous-season final for an MLB club (record + last game) from the MLB
  // Stats API (CORS *). Used when ESPN's schedule is empty in the
  // offseason so the card keeps showing the final record (e.g. 2026's
  // 77-85) until the next season's games appear. Tries the current year
  // first, then the prior year. 6h localStorage cache.
  fetchMlbPrevFinal: async function(team) {
    const mlbamId = team.mlbamId;
    if (!mlbamId) return;
    const cacheKey = 'mlb_prevfinal_v4_' + mlbamId;
    const ttlMs = 6 * 3600000;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (cached && Date.now() < cached.expiry && cached.data) {
        team._prevFinal = cached.data;
        return;
      }
    } catch (e) {}
    try {
      const thisYear = new Date().getFullYear();
      for (const yr of [thisYear, thisYear - 1]) {
        const url = 'https://statsapi.mlb.com/api/v1/schedule?sportIds=1&season=' + yr +
          '&teamId=' + mlbamId + '&startDate=' + yr + '-09-01&endDate=' + yr + '-10-01&hydrate=team,linescore,decisions,venue';
        const resp = await STL.api.fetchWithFallback(url);
        if (!resp.ok) continue;
        const data = await resp.json();
        const finals = [];
        for (const d of (data.dates || [])) {
          for (const g of (d.games || [])) {
            if (g.gameType && g.gameType !== 'R') continue;
            const st = g.status && g.status.detailedState;
            if (!/^final/i.test(st || '') && !/^completed early/i.test(st || '')) continue;
            const away = g.teams && g.teams.away;
            const home = g.teams && g.teams.home;
            if (!away || !home) continue;
            if (String(away.team.id) !== String(mlbamId) && String(home.team.id) !== String(mlbamId)) continue;
            finals.push(g);
          }
        }
        if (!finals.length) continue;
        finals.sort(function(a, b) { return new Date(a.gameDate) - new Date(b.gameDate); });
        const g = finals[finals.length - 1];
        const away = g.teams.away, home = g.teams.home;
        const oursIsHome = String(home.team.id) === String(mlbamId);
        const ours = oursIsHome ? home : away;
        const opp = oursIsHome ? away : home;
        const lr = ours.leagueRecord || {};
        if (!lr.wins && !lr.losses) continue;
        const ourScore = ours.score != null ? ours.score : '?';
        const oppScore = opp.score != null ? opp.score : '?';
        const res = ourScore > oppScore ? 'W' : ourScore < oppScore ? 'L' : 'D';
        const oppAbbr = (opp.team && (opp.team.abbreviation || opp.team.teamName)) || 'opp';
        const awayAbbr = (away.team && (away.team.abbreviation || away.team.teamName)) || 'AWY';
        const homeAbbr = (home.team && (home.team.abbreviation || home.team.teamName)) || 'HME';
        let dateLabel = '';
        try {
          const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          const dt = new Date(g.gameDate);
          dateLabel = months[dt.getMonth()] + ' ' + dt.getDate();
        } catch (e) {}
        const [stData, boxData] = await Promise.all([
          STL.api.fetchWithFallback('https://statsapi.mlb.com/api/v1/standings?leagueId=103,104&season=' + yr + '&standingsTypes=regularSeason&hydrate=division')
            .then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; }),
          g.gamePk
            ? STL.api.fetchWithFallback('https://statsapi.mlb.com/api/v1/game/' + g.gamePk + '/boxscore')
                .then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; })
            : Promise.resolve(null)
        ]);
        let splits = null, prevStanding = '', prevStreak = null, prevLastTen = null;
        try {
          if (stData) {
            outer: for (const div of (stData.records || [])) {
              for (const tr of (div.teamRecords || [])) {
                if (tr.team && String(tr.team.id) === String(mlbamId)) {
                  const srs = (tr.records && tr.records.splitRecords) || [];
                  const hSr = srs.find(function(s) { return s.type === 'home'; });
                  const aSr = srs.find(function(s) { return s.type === 'away'; });
                  if (hSr || aSr) {
                    splits = {
                      home: hSr ? (hSr.wins + '-' + hSr.losses) : '',
                      away: aSr ? (aSr.wins + '-' + aSr.losses) : ''
                    };
                  }
                  const rk = parseInt(tr.divisionRank, 10);
                  const divName = (div.division && (div.division.nameShort || div.division.name)) || team.leagueFull || team.league || 'MLB';
                  if (isFinite(rk) && rk > 0) prevStanding = rk + STL.utils.suffix(rk) + ' in ' + divName;
                  if (tr.streak && tr.streak.streakCode) {
                    const sm = String(tr.streak.streakCode).match(/^(W|L)(\d+)$/i);
                    if (sm) prevStreak = (sm[1].toUpperCase() === 'W' ? 1 : -1) * parseInt(sm[2], 10);
                  }
                  const l10 = srs.find(function(s) { return s.type === 'lastTen'; });
                  if (l10 && l10.wins != null && l10.losses != null) {
                    prevLastTen = { wins: l10.wins, losses: l10.losses, ties: 0, label: 'L10' };
                  }
                  break outer;
                }
              }
            }
          }
        } catch (e) {}

        let boxScore = null;
        try {
          const ls = g.linescore || {};
          const innings = Array.isArray(ls.innings) ? ls.innings : [];
          const parts = innings.map(function(inn, idx) {
            const aR = inn.away && inn.away.runs != null ? String(inn.away.runs) : '';
            let hR = inn.home && inn.home.runs != null ? String(inn.home.runs) : '';
            if (!hR && idx === innings.length - 1 && (home.score || 0) > (away.score || 0)) hR = 'X';
            return { label: String(inn.num || (idx + 1)), away: aR, home: hR };
          });
          if (parts.length) {
            parts.push({ label: 'T', away: String(away.score != null ? away.score : ''), home: String(home.score != null ? home.score : '') });
          }
          const teamStats = [];
          if (ls.teams && ls.teams.away && ls.teams.home) {
            const at = ls.teams.away, ht = ls.teams.home;
            teamStats.push({
              abbr: awayAbbr,
              ours: !oursIsHome,
              label: 'R-H-E',
              value: (at.runs ?? '-') + '-' + (at.hits ?? '-') + '-' + (at.errors ?? '-')
            });
            teamStats.push({
              abbr: homeAbbr,
              ours: oursIsHome,
              label: 'R-H-E',
              value: (ht.runs ?? '-') + '-' + (ht.hits ?? '-') + '-' + (ht.errors ?? '-')
            });
          }
          const scoring = [];
          const dec = g.decisions || {};
          const oursWon = res === 'W';
          const winAbbr = (home.score || 0) >= (away.score || 0) ? homeAbbr : awayAbbr;
          const lossAbbr = winAbbr === homeAbbr ? awayAbbr : homeAbbr;
          if (dec.winner && dec.winner.fullName) {
            scoring.push({ period: 'Pitching Decisions', clock: 'W', text: dec.winner.fullName, abbr: winAbbr, ours: oursWon });
          }
          if (dec.loser && dec.loser.fullName) {
            scoring.push({ period: 'Pitching Decisions', clock: 'L', text: dec.loser.fullName, abbr: lossAbbr, ours: !oursWon });
          }
          if (dec.save && dec.save.fullName) {
            scoring.push({ period: 'Pitching Decisions', clock: 'SV', text: dec.save.fullName, abbr: winAbbr, ours: oursWon });
          }
          const infoArr = (boxData && Array.isArray(boxData.info)) ? boxData.info : [];
          const getInfo = function(lbl) {
            const it = infoArr.find(function(x) { return x && x.label === lbl; });
            return it && it.value ? String(it.value).replace(/\.$/, '').trim() : '';
          };
          const venueName = getInfo('Venue') || (g.venue && g.venue.name) || '';
          const tVal = getInfo('T');
          const attVal = getInfo('Att');
          const weatherVal = getInfo('Weather').replace(/\s+degrees\b/i, '\u00B0');
          const giBits = [
            venueName,
            tVal ? ('Time ' + tVal) : '',
            attVal ? ('Att. ' + attVal) : '',
            weatherVal
          ].filter(Boolean);
          if (giBits.length) {
            scoring.push({ period: 'Game Info', clock: 'Park', text: giBits.join(' · '), abbr: '', ours: false });
          }
          if (parts.length || teamStats.length || scoring.length) {
            boxScore = {
              eventId: 'mlb-' + (g.gamePk || yr),
              isLive: false,
              header: {
                away: { id: !oursIsHome ? String(team.id) : String(away.team.id), abbr: awayAbbr, name: away.team.name || awayAbbr, score: String(away.score != null ? away.score : '') },
                home: { id: oursIsHome ? String(team.id) : String(home.team.id), abbr: homeAbbr, name: home.team.name || homeAbbr, score: String(home.score != null ? home.score : '') }
              },
              parts: parts,
              teamStats: teamStats,
              scoring: scoring
            };
          }
        } catch (e) {}

        const pf = {
          season: yr,
          record: { wins: lr.wins || 0, losses: lr.losses || 0, ties: 0 },
          splits: splits,
          standing: prevStanding,
          streak: prevStreak,
          lastTen: prevLastTen,
          boxScore: boxScore,
          lastGame: {
            text: res + ' ' + ourScore + '-' + oppScore + ' ' + (ours === home ? 'vs' : '@') + ' ' + oppAbbr +
              (dateLabel ? ' · ' + dateLabel : ''),
            cls: res === 'W' ? 'win' : res === 'L' ? 'loss' : 'draw'
          }
        };
        team._prevFinal = pf;
        try { localStorage.setItem(cacheKey, JSON.stringify({ data: pf, expiry: Date.now() + ttlMs })); } catch (e) {}
        return;
      }
    } catch (e) {}
  },

  // True when an event is postseason (playoffs). Schedule events carry
  // event-level seasonType {id:'3', type:3, name:'Postseason'} (the
  // competitions level may too). Postseason games are excluded from the
  // computed regular-season record (e.g. Battlehawks show 6-4, not 6-5).
  isPostseason: function(ev) {
    try {
      const sts = [ev.seasonType, ev.competitions?.[0]?.seasonType].filter(Boolean);
      return sts.some(function(s) {
        return String(s.id) === '3' || s.type === 3 ||
          /postseason|playoff|\bpost\b/i.test(String(s.name || '') + ' ' + String(s.abbreviation || ''));
      });
    } catch (e) { return false; }
  },

  // Persistent ESPN payload cache (6h TTL, same convention as the MLS/MiLB
  // code): once a load succeeds, later loads paint consistently even when
  // live fetches fail. Team and schedule halves are cached independently.
  // Payloads are trimmed to the fields the render path reads — a raw team
  // payload is ~200KB and localStorage is shared with the other caches.
  ESPN_CACHE_TTL_MS: 6 * 3600000,

  espnCacheKey: function(team) {
    return 'stl_espn_' + team.sport + '_' + team.leagueSlug + '_' + team.id;
  },

  trimEspnEvent: function(e) {
    if (!e || !e.competitions || !e.competitions[0]) return null;
    const c = e.competitions[0];
    const tc = {
      status: c.status || null,
      competitors: (c.competitors || []).map(function(x) {
        return {
          team: x.team ? { id: x.team.id, abbreviation: x.team.abbreviation, displayName: x.team.displayName } : null,
          homeAway: x.homeAway || null,
          score: x.score != null ? x.score : null,
          winner: x.winner === true
        };
      })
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
  },

  trimEspnTeam: function(t) {
    if (!t) return null;
    const out = {
      record: t.record || null,
      standingSummary: t.standingSummary || '',
      nextEvent: (t.nextEvent || []).map(function(e) { return STL.api.trimEspnEvent(e); }).filter(Boolean)
    };
    if (t.fifaRank != null) out.fifaRank = t.fifaRank;
    if (t.fifaPrevRank != null) out.fifaPrevRank = t.fifaPrevRank;
    if (t.fifaPoints != null) out.fifaPoints = t.fifaPoints;
    return out;
  },

  readEspnCache: function(team, allowStale) {
    // Returns {team, events, teamAt, eventsAt}, each half present when fresher than TTL (or any cached copy if allowStale).
    const out = { team: null, events: null, teamAt: 0, eventsAt: 0 };
    try {
      const raw = JSON.parse(localStorage.getItem(STL.api.espnCacheKey(team)));
      if (!raw) return out;
      if (raw.team && (allowStale || (raw.teamAt && Date.now() - raw.teamAt < STL.api.ESPN_CACHE_TTL_MS))) {
        out.team = raw.team;
        out.teamAt = raw.teamAt || 0;
      }
      if (raw.events && (allowStale || (raw.eventsAt && Date.now() - raw.eventsAt < STL.api.ESPN_CACHE_TTL_MS))) {
        out.events = raw.events;
        out.eventsAt = raw.eventsAt || 0;
      }
    } catch (e) {}
    return out;
  },

  _hasActiveOrStartedEvent: function(teamObj, events) {
    const now = Date.now();
    const checkList = function(list) {
      if (!Array.isArray(list)) return false;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const st = e && e.competitions && e.competitions[0] && e.competitions[0].status && e.competitions[0].status.type;
        if (!st) continue;
        if (st.state === 'in') return true;
        if (st.completed !== true && st.state !== 'post') {
          const d = e.date ? Date.parse(e.date) : NaN;
          if (isFinite(d) && d <= now) return true;
        }
      }
      return false;
    };
    return checkList(events) || checkList(teamObj && teamObj.nextEvent);
  },

  _hasUpcomingEvent: function(events) {
    if (!Array.isArray(events) || !events.length) return false;
    const now = Date.now();
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const st = e && e.competitions && e.competitions[0] && e.competitions[0].status && e.competitions[0].status.type;
      if (!st || st.completed === true || st.state === 'post' || st.name === 'STATUS_FINAL_PENDING') continue;
      const d = e.date ? Date.parse(e.date) : NaN;
      if (st.state === 'in' || (isFinite(d) && now - d <= 5 * 3600000)) return true;
    }
    return false;
  },

  _fetchMergedSoccerSchedule: async function(team, baseUrl) {
    const parseJson = function(resp) {
      return (resp && resp.ok) ? resp.json().catch(function() { return null; }) : null;
    };
    const pastP = STL.api.fetchWithFallback(baseUrl + '/schedule').then(parseJson).catch(function() { return null; });
    const fixP = STL.api.fetchWithFallback(baseUrl + '/schedule?fixture=true').then(parseJson).catch(function() { return null; });
    const needsAllFix = !team.isNationalTeam && team.leagueSlug !== 'all' && team.leagueSlug !== 'usa.ncaa.m.1';
    const allFixUrl = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams/' + encodeURIComponent(team.id) + '/schedule?fixture=true';
    const allFixP = needsAllFix
      ? STL.api.fetchWithFallback(allFixUrl).then(parseJson).catch(function() { return null; })
      : Promise.resolve(null);
    const results = await Promise.all([pastP, fixP, allFixP]);
    const pastJson = results[0];
    const fixJson = results[1];
    const allFixJson = results[2];
    const seen = {};
    const merged = [];
    [pastJson && pastJson.events, fixJson && fixJson.events, allFixJson && allFixJson.events].forEach(function(list) {
      (list || []).forEach(function(ev) {
        if (ev && ev.id && !seen[ev.id]) {
          seen[ev.id] = true;
          merged.push(ev);
        }
      });
    });
    if (!merged.length && !(pastJson && pastJson.team)) return null;
    return {
      team: (pastJson && pastJson.team) || (fixJson && fixJson.team) || null,
      events: merged
    };
  },

  _sanitizeFallbackEvents: function(events, snapshotAtMs) {
    if (!Array.isArray(events) || !events.length) return [];
    const now = Date.now();
    const isStaleSnap = !(snapshotAtMs && isFinite(snapshotAtMs) && now - snapshotAtMs <= 15 * 60000);
    return events.map(function(e) {
      const comp = e && e.competitions && e.competitions[0];
      const st = comp && comp.status && comp.status.type;
      if (!st || st.state !== 'in') return e;
      const startMs = e.date ? Date.parse(e.date) : NaN;
      const tooOldGame = isFinite(startMs) && now - startMs > 5 * 3600000;
      if (!isStaleSnap && !tooOldGame) return e;
      const clonedComp = Object.assign({}, comp, {
        status: Object.assign({}, comp.status, {
          displayClock: '',
          type: {
            id: '0',
            name: 'STATUS_FINAL_PENDING',
            state: 'pre',
            completed: false,
            description: 'Updating',
            detail: 'Updating score',
            shortDetail: 'Updating'
          }
        })
      });
      return Object.assign({}, e, { competitions: [clonedComp] });
    });
  },

  _sanitizeFallbackTeam: function(teamObj, snapshotAtMs) {
    if (!teamObj) return null;
    if (!Array.isArray(teamObj.nextEvent) || !teamObj.nextEvent.length) return teamObj;
    return Object.assign({}, teamObj, {
      nextEvent: STL.api._sanitizeFallbackEvents(teamObj.nextEvent, snapshotAtMs)
    });
  },

  writeEspnCache: function(team, t, events) {
    // Piecemeal write-through: pass null for halves that weren't fetched.
    try {
      const key = STL.api.espnCacheKey(team);
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { raw = {}; }
      if (t) { raw.team = STL.api.trimEspnTeam(t); raw.teamAt = Date.now(); }
      if (events) {
        raw.events = events.map(function(e) { return STL.api.trimEspnEvent(e); }).filter(Boolean);
        raw.eventsAt = Date.now();
      }
      localStorage.setItem(key, JSON.stringify(raw));
    } catch (e) {}
  },

  // Prefetched ESPN bundle (Sports/data/espn-prefetch.json, refreshed every
  // 6h by .github/workflows/espn-prefetch.yml). Same-origin, so no CORS or
  // proxy involved — first paint is instant and identical on every network.
  // Entries are handed out once per page load (then deleted): the first
  // refresh paints from the bundle while later cycles go live.
  _espnPrefetch: null,

  prefetchBundle: async function() {
    const now = Date.now();
    if (STL.api._espnPrefetch && now - STL.api._espnPrefetch.at < 6 * 3600000) {
      return STL.api._espnPrefetch.data;
    }
    // Single in-flight fetch: all teams' parallel fetchTeam calls share it
    // instead of each downloading the bundle separately.
    if (STL.api._espnPrefetchLoading) return STL.api._espnPrefetchLoading;
    STL.api._espnPrefetchLoading = (async function() {
      try {
        // The tiny meta file gates the large bundle: a stale bundle would be
        // rejected by consumePrefetch, so don't download it at all.
        try {
          const metaText = await STL.api.fetchTextWithTimeout('data/espn-prefetch-meta.json', 4000, { cache: 'no-store' });
          const meta = JSON.parse(metaText);
          const gen = Date.parse(meta.generated_at);
          if (isFinite(gen) && now - gen > STL.api.ESPN_CACHE_TTL_MS) return null;
        } catch (e) {}
        // no-store: Pages CDN + browser HTTP cache can otherwise serve a
        // >6h-old bundle that consumePrefetch then rejects, dropping us to
        // the flaky live path for no reason.
        const text = await STL.api.fetchTextWithTimeout('data/espn-prefetch.json', 8000, { cache: 'no-store' });
        const data = JSON.parse(text);
        if (!data || !data.generated_at || now - Date.parse(data.generated_at) > STL.api.ESPN_CACHE_TTL_MS) return null;
        STL.api._espnPrefetch = { at: Date.now(), data: data };
        return data;
      } finally {
        STL.api._espnPrefetchLoading = null;
      }
    })();
    return STL.api._espnPrefetchLoading;
  },

  _espnStaleBundle: null,
  _espnStaleBundleLoading: null,

  staleBundle: async function() {
    if (STL.api._espnStaleBundle) return STL.api._espnStaleBundle;
    if (STL.api._espnStaleBundleLoading) return STL.api._espnStaleBundleLoading;
    STL.api._espnStaleBundleLoading = (async function() {
      try {
        const text = await STL.api.fetchTextWithTimeout('data/espn-prefetch.json', 8000, { cache: 'no-store' });
        STL.api._espnStaleBundle = JSON.parse(text);
        return STL.api._espnStaleBundle;
      } finally {
        STL.api._espnStaleBundleLoading = null;
      }
    })();
    return STL.api._espnStaleBundleLoading;
  },

  consumePrefetch: async function(team) {
    // Fresh (<=6h) bundle entry for this team, or null. Consumed on read so
    // later refreshes revalidate live. The consumed entry is written through
    // to the ESPN localStorage cache by fetchTeam, so a later live failure
    // still paints the same card (see the cache fallback below).
    try {
      const b = await STL.api.prefetchBundle();
      if (!b || !b.generated_at || !b.teams) return null;
      const genAt = Date.parse(b.generated_at);
      if (!isFinite(genAt) || Date.now() - genAt > STL.api.ESPN_CACHE_TTL_MS) return null;
      const entry = b.teams[team.cardClass];
      if (!entry || !entry.team) return null;
      if (team.isNationalTeam && !entry.team.fifaRank) return null;
      delete b.teams[team.cardClass];
      return Object.assign({}, entry, { generatedAt: genAt });
    } catch (e) { return null; }
  },

  peekStalePrefetch: async function(team) {
    // Last-resort fallback: a stale (>6h) bundle entry, used only when live
    // AND the localStorage cache both miss. Better a slightly old paint than
    // a random "Failed to load".
    try {
      const b = await STL.api.staleBundle();
      if (!b || !b.teams) return null;
      const entry = b.teams[team.cardClass];
      if (!entry || !entry.team) return null;
      if (team.isNationalTeam && !entry.team.fifaRank) return null;
      const genAt = b.generated_at ? Date.parse(b.generated_at) : 0;
      return Object.assign({}, entry, { generatedAt: isFinite(genAt) ? genAt : 0 });
    } catch (e) { return null; }
  },

  _computeTeamState: function(team, allEvents) {
    let lastEvent = null;
    let nextEvent = null;
    let lastDate = null, nextDate = null;
    const nowMs = Date.now();
    for (const e of allEvents) {
      const st = e.competitions?.[0]?.status?.type;
      const d = new Date(e.date);
      if (!isFinite(d)) continue;
      if (st && st.completed === true) {
        if (!lastDate || d > lastDate) { lastDate = d; lastEvent = e; }
      } else if (st && st.name !== 'STATUS_FINAL_PENDING' && (st.state === 'pre' || st.state === 'in' || st.name === 'STATUS_SCHEDULED' || st.name === 'STATUS_PREVIEW')) {
        // Ignore uncompleted games whose kickoff/puck drop was >5h ago so stale
        // snapshots never display yesterday's game as "Next:" or hide the next game.
        if (st.state !== 'in' && nowMs - d.getTime() > 5 * 3600000) continue;
        if (!nextDate || d < nextDate) { nextDate = d; nextEvent = e; }
      }
    }

    const completedEvents = allEvents
      .filter(function(e) { var st = e.competitions?.[0]?.status?.type; return st && (st.completed === true); })
      .sort(function(a, b) { return new Date(b.date) - new Date(a.date); });
    let streak = 0;
    for (const ev of completedEvents) {
      const ha = ev.competitions[0].competitors.find(function(c) { return String(c.team.id) === String(team.id); });
      const opp = ev.competitions[0].competitors.find(function(c) { return String(c.team.id) !== String(team.id); });
      if (!ha || !opp) continue;
      if (ha.winner === true) {
        if (streak >= 0) streak++; else break;
      } else if (!opp.winner) {
        break;
      } else {
        if (streak <= 0) streak--; else break;
      }
    }
    team._computedStreak = streak;

    const yearNow = new Date().getFullYear();
    const isCalYear = !!team.calendarYearRecord;
    let compWins = 0, compLosses = 0, compDraws = 0, compOtl = 0;
    const splitHome = { wins: 0, losses: 0, ties: 0, otLosses: 0 };
    const splitAway = { wins: 0, losses: 0, ties: 0, otLosses: 0 };
    const recent = [];
    for (const ev of completedEvents) {
      if (isCalYear) {
        const d = new Date(ev.date);
        if (!isFinite(d) || d.getFullYear() !== yearNow) continue;
      } else if (STL.api.isPostseason(ev)) {
        continue;
      }
      const ha = ev.competitions[0].competitors.find(function(c) { return String(c.team.id) === String(team.id); });
      const opp = ev.competitions[0].competitors.find(function(c) { return String(c.team.id) !== String(team.id); });
      if (!ha || !opp) continue;
      const bucket = ha.homeAway === 'home' ? splitHome : (ha.homeAway === 'away' ? splitAway : null);
      if (ha.winner === true) {
        compWins++;
        if (bucket) bucket.wins++;
        recent.push('W');
      } else if (opp.winner === true) {
        if (team.sport === 'hockey' && STL.api.isOvertimeGame(ev)) {
          compOtl++;
          if (bucket) bucket.otLosses++;
          recent.push('OTL');
        } else {
          compLosses++;
          if (bucket) bucket.losses++;
          recent.push('L');
        }
      } else {
        compDraws++;
        if (bucket) bucket.ties++;
        recent.push('D');
      }
    }
    const computedRecord = { wins: compWins, losses: compLosses, ties: compDraws };
    if (team.sport === 'hockey') {
      computedRecord.otLosses = compOtl;
      computedRecord.points = compWins * 2 + compOtl;
    }
    if (team.sport === 'soccer') computedRecord.points = compWins * 3 + compDraws;
    team._computedRecord = computedRecord;
    team._computedSplits = { home: splitHome, away: splitAway };
    team._computedRecent = recent;
    team._calendarYearReady = isCalYear && Array.isArray(allEvents) && allEvents.length > 0;

    return { lastEvent: lastEvent, nextEvent: nextEvent, completedEvents: completedEvents };
  },

  fetchFifaRankings: async function(force) {
    const cacheKey = 'stl_fifa_rankings_v1';
    try {
      const saved = JSON.parse(localStorage.getItem(cacheKey));
      if (saved && saved.map) {
        window._fifaRankings = saved.map;
        if (!force && saved.at && Date.now() - saved.at < 3600000) {
          return saved.map;
        }
      }
    } catch (e) {}
    try {
      const resp = await STL.api.fetchWithTimeout(
        'https://api.fifa.com/api/v3/fifarankings/rankings/live?gender=1&sportType=0&language=en',
        4500,
        { cache: force ? 'no-store' : 'default' }
      );
      if (resp && resp.ok) {
        const data = await resp.json();
        const map = {};
        (data.Results || []).forEach(function(r) {
          if (!r || !r.IdCountry || !r.Rank) return;
          map[String(r.IdCountry).toUpperCase()] = {
            rank: Number(r.Rank),
            prevRank: r.PrevRank != null ? Number(r.PrevRank) : null,
            pts: r.TotalPoints != null ? Number(r.TotalPoints) : null
          };
        });
        if (Object.keys(map).length) {
          window._fifaRankings = map;
          try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), map: map })); } catch (e) {}
          return map;
        }
      }
    } catch (e) {}
    return window._fifaRankings || {};
  },

  _notifyHeroPaint: function() {
    if (window.STL && STL.dashboard && STL.dashboard.scheduleHeroUpdate) {
      STL.dashboard.scheduleHeroUpdate();
    }
  },

  _quickTeamsUnavailable: false,

  fetchQuickTeams: async function(teams, isManual) {
    const isStaticHost = typeof location !== 'undefined' &&
      (/\.github\.io$/i.test(location.hostname) || location.protocol === 'file:');
    if (isStaticHost || STL.api._quickTeamsUnavailable) return;
    const espnTeams = (teams || []).filter(function(t) {
      return t && !t.manual && !t.kbo && !t.npbName && !t.masl && !t.optimx && !t.psl;
    });
    if (!espnTeams.length) return;
    const scope = window._useOtherTeams ? 'others' : 'dashboard';
    const url = '/api/quick-teams?scope=' + scope + (isManual ? '&refresh=1' : '');
    try {
      const resp = await STL.api.fetchWithTimeout(url, 4000, { cache: 'no-store' });
      if (!resp || !resp.ok) {
        if (resp && (resp.status === 404 || resp.status === 405)) {
          STL.api._quickTeamsUnavailable = true;
        }
        return;
      }
      const payload = await resp.json();
      const map = payload && payload.teams;
      if (!map) return;
      await Promise.all(espnTeams.map(async function(t) {
        const entry = map[t.cardClass];
        if (!entry || !entry.team) return;
        t._quickTeam = entry.team;
        if (entry.team.fifaRank && t.fifaCode) {
          window._fifaRankings = window._fifaRankings || {};
          window._fifaRankings[t.fifaCode] = {
            rank: entry.team.fifaRank,
            prevRank: entry.team.fifaPrevRank != null ? entry.team.fifaPrevRank : null,
            pts: entry.team.fifaPoints != null ? entry.team.fifaPoints : null
          };
        }
        if (Array.isArray(entry.events) && entry.events.length) {
          t._quickEvents = entry.events;
          STL.api.writeEspnCache(t, entry.team, entry.events);
        } else {
          STL.api.writeEspnCache(t, entry.team, null);
        }
        const cached = STL.api.readEspnCache(t, true);
        const evs = (entry.events && entry.events.length) ? entry.events : (cached.events || []);
        const st = STL.api._computeTeamState(t, evs);
        await STL.render.renderTeam(t, { team: entry.team }, st.lastEvent, st.nextEvent, { skipNetwork: true });
        t._renderedOnce = true;
      }));
      STL.api._notifyHeroPaint();
    } catch (e) {}
  },

  fetchTeam: async function(team, opts) {
    const force = !!(opts && opts.force);
    if (team.manual) {
      STL.render.renderManual(team);
      team._lastFetchOk = true;
      STL.api._notifyHeroPaint();
      return;
    }
    if (team.kbo) {
      await STL.api.fetchKboLive(team, opts);
      team._lastFetchOk = true;
      STL.api._notifyHeroPaint();
      return;
    }
    if (team.npbName) {
      await STL.api.fetchAsiaBaseball(team, opts);
      team._lastFetchOk = true;
      STL.api._notifyHeroPaint();
      return;
    }
    if (team.masl) {
      await STL.api.fetchAmbush(team, opts);
      return;
    }
    if (team.psl) {
      STL.render.renderPslCard(team);
      team._renderedOnce = true;
      team._lastFetchOk = true;
      STL.api._notifyHeroPaint();
      return;
    }
    if (team.optimx) {
      await STL.api.fetchOptimxHockey(team);
      return;
    }
    const baseUrl = 'https://site.api.espn.com/apis/site/v2/sports/' + team.sport + '/' + team.leagueSlug + '/teams/' + team.id;

    // Synchronous 0ms localStorage cache paint (including stale snapshot) BEFORE awaiting network
    // so cold/warm reloads populate cards, logo tiles, and hero headline instantaneously.
    // Sanitize >15m-old live flags so stale snapshots never falsely flash LIVE.
    const earlyCached = !team._renderedOnce ? STL.api.readEspnCache(team, true) : { team: null, events: null, teamAt: 0, eventsAt: 0 };
    if (!team._renderedOnce && earlyCached.team) {
      const safeEarlyTeam = STL.api._sanitizeFallbackTeam(earlyCached.team, earlyCached.teamAt);
      const safeEarlyEvents = STL.api._sanitizeFallbackEvents(earlyCached.events || [], earlyCached.eventsAt);
      const earlyState = STL.api._computeTeamState(team, safeEarlyEvents);
      await STL.render.renderTeam(team, { team: safeEarlyTeam }, earlyState.lastEvent, earlyState.nextEvent, { skipNetwork: true, isEarlyCache: true });
      team._renderedOnce = true;
      STL.api._notifyHeroPaint();
    }

    if (window._quickTeamsPromise && !STL.api._quickTeamsUnavailable) {
      await window._quickTeamsPromise.catch(function() {});
    }
    const pre = (force || team._quickTeam) ? null : await STL.api.consumePrefetch(team);
    const preHasActive = !!(pre && STL.api._hasActiveOrStartedEvent(pre.team, pre.events || []));
    const preIsNewerThanCache = !!(pre && pre.generatedAt && (!earlyCached.teamAt || pre.generatedAt > earlyCached.teamAt));
    const safePreTeam = pre ? STL.api._sanitizeFallbackTeam(pre.team, pre.generatedAt) : null;
    const safePreEvents = pre ? STL.api._sanitizeFallbackEvents(pre.events || [], pre.generatedAt) : [];
    let data = team._quickTeam
      ? { team: team._quickTeam }
      : (pre && (preIsNewerThanCache || !earlyCached.team) ? { team: safePreTeam } : null);
    let allEvents = team._quickEvents || (pre && (preIsNewerThanCache || !earlyCached.events || !earlyCached.events.length) ? safePreEvents : []);
    let loadError = null;
    if (pre && !preHasActive && preIsNewerThanCache) {
      STL.api.writeEspnCache(team, pre.team, pre.events || []);
    }
    const soccerNeedsFixtures = team.sport === 'soccer' && !STL.api._hasUpcomingEvent(allEvents);
    if (!pre || preHasActive || !preIsNewerThanCache || soccerNeedsFixtures) {
      // Paint sanitized prefetch immediately only when localStorage missed (or prefetch is newer).
      if (pre && !team._renderedOnce && safePreTeam) {
        const preState = STL.api._computeTeamState(team, safePreEvents);
        await STL.render.renderTeam(team, { team: safePreTeam }, preState.lastEvent, preState.nextEvent, { skipNetwork: true, isEarlyCache: true });
        team._renderedOnce = true;
        STL.api._notifyHeroPaint();
      }
      // If localStorage missed on cold load, paint stale-prefetched snapshot
      // immediately so cards/hero don't wait on slow CORS proxies.
      if (!team._renderedOnce && !data) {
        const earlyStale = await STL.api.peekStalePrefetch(team);
        if (earlyStale && earlyStale.team) {
          const safeStaleTeam = STL.api._sanitizeFallbackTeam(earlyStale.team, earlyStale.generatedAt);
          const safeStaleEvents = STL.api._sanitizeFallbackEvents(earlyStale.events || [], earlyStale.generatedAt);
          const earlyState = STL.api._computeTeamState(team, safeStaleEvents);
          await STL.render.renderTeam(team, { team: safeStaleTeam }, earlyState.lastEvent, earlyState.nextEvent, { skipNetwork: true, isEarlyCache: true });
          team._renderedOnce = true;
          STL.api._notifyHeroPaint();
        }
      }

      // Start /schedule (CORS *) and (only if /api/quick-teams hasn't already provided it) /teams/{id} in parallel.
      // Paint whichever resolves first so dead CORS proxies on /teams/{id} never delay live schedule updates.
      const applyScheduleStanding = function(baseData, schedJson) {
        if (!schedJson || !schedJson.team) return baseData;
        const stSum = schedJson.team.standingSummary;
        const recSum = schedJson.team.recordSummary;
        if (!baseData || !baseData.team) {
          return {
            team: Object.assign({}, schedJson.team, {
              standingSummary: stSum || '',
              record: recSum ? { items: [{ summary: recSum, stats: [] }] } : null
            })
          };
        }
        if (stSum && !baseData._liveTeamLoaded) {
          return { team: Object.assign({}, baseData.team, { standingSummary: stSum }) };
        }
        return baseData;
      };

      const paintScheduleJson = async function(json) {
        if (json && Array.isArray(json.events) && json.events.length) {
          allEvents = json.events;
          STL.api.writeEspnCache(team, null, allEvents);
          if (window.STL && STL.calendar && STL.calendar.syncTeam) {
            STL.calendar.syncTeam(team);
          }
          const mergedData = applyScheduleStanding(data || (earlyCached.team ? { team: STL.api._sanitizeFallbackTeam(earlyCached.team, earlyCached.teamAt) } : null), json);
          if (mergedData && mergedData.team) {
            const quickState = STL.api._computeTeamState(team, allEvents);
            await STL.render.renderTeam(team, mergedData, quickState.lastEvent, quickState.nextEvent, { skipNetwork: true });
            team._renderedOnce = true;
            STL.api._notifyHeroPaint();
          }
        }
        return json;
      };

      let schedPromise;
      if (allEvents.length && team._quickEvents && !(team.sport === 'soccer' && !STL.api._hasUpcomingEvent(allEvents))) {
        schedPromise = Promise.resolve({ events: allEvents });
      } else if (team.sport === 'soccer') {
        schedPromise = STL.api._fetchMergedSoccerSchedule(team, baseUrl).then(paintScheduleJson).catch(function() { return null; });
      } else {
        schedPromise = STL.api.fetchWithFallback(baseUrl + '/schedule').then(async function(schedResp) {
          if (!schedResp.ok) return null;
          const json = await schedResp.json();
          return paintScheduleJson(json);
        }).catch(function() { return null; });
      }

      let teamPromise;
      if (data && data.team && !preHasActive && preIsNewerThanCache) {
        teamPromise = Promise.resolve(data);
      } else if (team._quickTeam) {
        teamPromise = Promise.resolve({ team: team._quickTeam, _liveTeamLoaded: true });
      } else {
        teamPromise = STL.api.fetchWithFallback(baseUrl, 5000, { maxRounds: 1 }).then(async function(resp) {
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          const json = await resp.json();
          if (json && json.team) {
            json._liveTeamLoaded = true;
            data = json;
            STL.api.writeEspnCache(team, json.team, null);
            const evsNow = allEvents.length ? allEvents : STL.api._sanitizeFallbackEvents((STL.api.readEspnCache(team, true).events || []), earlyCached.eventsAt);
            const quickState = STL.api._computeTeamState(team, evsNow);
            await STL.render.renderTeam(team, json, quickState.lastEvent, quickState.nextEvent, { skipNetwork: true });
            team._renderedOnce = true;
            STL.api._notifyHeroPaint();
          }
          return json;
        }).catch(function(e) {
          loadError = e;
          return null;
        });
      }

      const [teamRes, schedRes] = await Promise.all([teamPromise, schedPromise]);
      if (teamRes && teamRes.team) {
        data = teamRes;
      }
      if (schedRes) {
        allEvents = schedRes.events || [];
        STL.api.writeEspnCache(team, null, allEvents);
        if (window.STL && STL.calendar && STL.calendar.syncTeam) {
          STL.calendar.syncTeam(team);
        }
        if (!teamRes || !teamRes.team) {
          data = applyScheduleStanding(data || (earlyCached.team ? { team: STL.api._sanitizeFallbackTeam(earlyCached.team, earlyCached.teamAt) } : null), schedRes);
        }
      }
    }

    if (!data || !allEvents.length) {
      const cached = STL.api.readEspnCache(team, true);
      if (!data && cached.team) data = { team: STL.api._sanitizeFallbackTeam(cached.team, cached.teamAt) };
      if (!allEvents.length && cached.events) allEvents = STL.api._sanitizeFallbackEvents(cached.events, cached.eventsAt);
    }
    if ((!data || !allEvents.length) && !team._renderedOnce) {
      const stale = await STL.api.peekStalePrefetch(team);
      if (stale) {
        if (!data) data = { team: STL.api._sanitizeFallbackTeam(stale.team, stale.generatedAt) };
        if (!allEvents.length) allEvents = STL.api._sanitizeFallbackEvents(stale.events || [], stale.generatedAt);
      }
    }
    if (!data) {
      team._lastFetchOk = false;
      if (!team._renderedOnce) STL.render.renderError(team, 'Failed to load: ' + (loadError ? loadError.message : 'network error'));
      STL.api._notifyHeroPaint();
      return;
    }

    const state = STL.api._computeTeamState(team, allEvents);
    const lastEvent = state.lastEvent;
    let nextEvent = state.nextEvent;
    const completedEvents = state.completedEvents;

    // Paint core state + record immediately without blocking on MLS standings or secondary enrichments.
    await STL.render.renderTeam(team, data, lastEvent, nextEvent, { skipNetwork: true });
    team._renderedOnce = true;
    STL.api._notifyHeroPaint();

    team._lastGameEventId = lastEvent ? lastEvent.id : null;
    const enrichTasks = [];
    let didEnrich = false;

    if (team.fifaCode && window._fifaRankPromise) {
      didEnrich = true;
      enrichTasks.push(window._fifaRankPromise.catch(function() {}));
    }
    if (team.sport === 'soccer' && team.leagueSlug === 'usa.1' && window._mlsPromise) {
      didEnrich = true;
      enrichTasks.push(window._mlsPromise.catch(function() {}));
    }
    if (completedEvents.length === 0 && team.sport === 'baseball') {
      didEnrich = true;
      enrichTasks.push(STL.api.fetchMlbPrevFinal(team));
    }
    if (lastEvent && team._boxScoreEventId !== lastEvent.id) {
      didEnrich = true;
      enrichTasks.push(STL.api.fetchBoxScore(team, lastEvent));
    }
    if (!nextEvent) {
      didEnrich = true;
      enrichTasks.push(
        STL.api.findNextGameFromScoreboard(team, lastEvent ? lastEvent.date : null).then(async function(ev) {
          if (ev) {
            nextEvent = ev;
            const postTasks = [STL.api.fetchWinProb(team, ev)];
            if (STL.utils.isGameDay(ev)) postTasks.push(STL.api.fetchLineup(team, ev));
            await Promise.all(postTasks);
          }
        })
      );
    } else {
      didEnrich = true;
      enrichTasks.push(STL.api.fetchWinProb(team, nextEvent));
      if (STL.utils.isGameDay(nextEvent)) {
        enrichTasks.push(STL.api.fetchLineup(team, nextEvent));
      }
    }

    if (enrichTasks.length) {
      await Promise.all(enrichTasks);
    }
    if (didEnrich) {
      await STL.render.renderTeam(team, data, lastEvent, nextEvent, { skipNetwork: true });
      STL.api._notifyHeroPaint();
    }
    team._renderedOnce = true;
    team._lastFetchOk = true;
  },

  /* Farm-system affiliates. Lazy-loaded on dropdown open (see STL.toggle.aff).
     MiLB via MLB Stats API (CORS *). AHL/ECHL render statically until their
     league APIs are wired — panels never block the parent card. */

  _affCache: {},
  _affFetching: {},

  fetchAffiliates: async function(cardClass) {
    if (STL.api._affFetching[cardClass]) return;
    STL.api._affFetching[cardClass] = true;
    try {
      const key = STL.utils.affKey(cardClass);
      if (!key) return;
      const list = (STL.config.AFFILIATES && STL.config.AFFILIATES[key]) || [];
      if (key === 'cardinals') {
        await Promise.all(list.map(a => STL.api.fetchMilbAffiliate(cardClass, a)));
      } else if (key === 'blues') {
        await Promise.all(list.map(a => STL.api.fetchHockeyAffiliate(cardClass, a)));
      } else if (key === 'city-sc') {
        await Promise.all(list.map(function(a) {
          if (a.academy) return STL.api.fetchAcademyAffiliate(cardClass, a);
          if (a.mlsnp) return STL.api.fetchMlsnpAffiliate(cardClass, a);
          return Promise.resolve();
        }));
      }
      STL.render.refreshAffPanel(cardClass);
    } finally {
      STL.api._affFetching[cardClass] = false;
    }
  },

  milbSeasonYear: function() { return new Date().getFullYear(); },

  fetchMilbScheduleFinal: async function(tid, sportId, season) {
    // Last regular-season game for the team + the leagueRecord snapshot
    // carried on it (authoritative final W-L — hydrate=record goes empty
    // offseason). Playoff/championship finals are skipped so the record and
    // the Last: line stay regular-season. &team= is ignored by the API, so
    // filter client-side.
    try {
      // Last ~4 weeks only: keeps the payload small (one call per sport).
      const isComplex = sportId === 16;
      const startDate = season + (isComplex ? '-07-01' : '-09-01');
      const endDate = season + (isComplex ? '-08-15' : '-10-01');
      const url = 'https://statsapi.mlb.com/api/v1/schedule?sportIds=' + sportId +
        '&season=' + season + '&startDate=' + startDate + '&endDate=' + endDate + '&hydrate=team';
      const resp = await STL.api.fetchWithTimeout(url, 8000);
      if (!resp.ok) return null;
      const data = await resp.json();
      const finals = [];
      for (const d of (data.dates || [])) {
        for (const g of (d.games || [])) {
          if (g.gameType && g.gameType !== 'R') continue;
          const st = g.status && g.status.detailedState;
          if (!/^final/i.test(st || '') && !/^completed early/i.test(st || '')) continue;
          const away = g.teams && g.teams.away;
          const home = g.teams && g.teams.home;
          if (!away || !home) continue;
          if (String(away.team.id) !== String(tid) && String(home.team.id) !== String(tid)) continue;
          finals.push(g);
        }
      }
      if (!finals.length) return null;
      finals.sort(function(a, b) { return new Date(a.gameDate) - new Date(b.gameDate); });
      const g = finals[finals.length - 1];
      const away = g.teams.away, home = g.teams.home;
      const ours = String(away.team.id) === String(tid) ? away : home;
      const opp = ours === away ? home : away;
      const isHome = ours === home;
      const lr = ours.leagueRecord || {};
      const ourScore = ours.score != null ? ours.score : '?';
      const oppScore = opp.score != null ? opp.score : '?';
      const res = ourScore > oppScore ? 'W' : ourScore < oppScore ? 'L' : 'D';
      let dateLabel = '';
      try {
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const dt = new Date(g.gameDate);
        dateLabel = months[dt.getMonth()] + ' ' + dt.getDate();
      } catch (e) {}
      const oppName = (opp.team && opp.team.name) || 'opp';
      return {
        record: { wins: lr.wins || 0, losses: lr.losses || 0, ties: 0, pct: lr.pct || '' },
        lastGame: res + ' ' + ourScore + '-' + oppScore + ' ' + (isHome ? 'vs' : '@') + ' ' + oppName +
          (dateLabel ? ' · ' + dateLabel : '')
      };
    } catch (e) { return null; }
  },

  fetchMilbStanding: async function(tid, leagueId, season, sportId) {
    // date= must be in-season or records come back empty. Regular-season
    // table only — postseason/all-star rows are skipped.
    try {
      const date = season + (sportId === 16 ? '-07-23' : '-09-20');
      const url = 'https://statsapi.mlb.com/api/v1/standings?leagueId=' + leagueId + '&season=' + season + '&date=' + date;
      const resp = await STL.api.fetchWithTimeout(url, 8000);
      if (!resp.ok) return null;
      const data = await resp.json();
      const recs = (data.records || []).filter(function(r) { return !r.standingsType || r.standingsType === 'regularSeason'; }).slice().reverse();
      for (const r of recs) {
        const rows = (r.teamRecords || []).slice().reverse();
        for (const row of rows) {
          if (String(row.team && row.team.id) !== String(tid)) continue;
          const lr = row.leagueRecord || {};
          if ((lr.wins || 0) + (lr.losses || 0) === 0) continue;
          let standing = null;
          const bits = [];
          // Rank + GB + streak only: the endpoint returns division/league as
          // bare {id,link} with no name, so no division label is available.
          if (row.divisionRank) {
            const rn = parseInt(row.divisionRank);
            bits.push(isFinite(rn) ? rn + STL.utils.suffix(rn) : row.divisionRank);
          }
          if (row.gamesBack != null && String(row.gamesBack) !== '-' && String(row.gamesBack) !== '0' && String(row.gamesBack) !== '0.0') {
            bits.push(row.gamesBack + ' GB');
          }
          if (row.streak && row.streak.streakCode) bits.push(row.streak.streakCode);
          if (bits.length) standing = bits.join(' · ');
          return {
            record: { wins: lr.wins || 0, losses: lr.losses || 0, ties: 0, pct: lr.pct || '' },
            standing: standing
          };
        }
      }
      return null;
    } catch (e) { return null; }
  },

  fetchMilbAffiliate: async function(cardClass, aff) {
    const cacheKey = 'milb_aff_v8_' + aff.name;
    const ttlMs = 6 * 3600000;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (cached && Date.now() < cached.expiry) {
        STL.api._affCache[aff.name] = cached.data;
        return;
      }
      // Drop stale entries (rows cached with empty or prior-year prospects,
      // or with an "undefined" division name in the standing line).
      try { localStorage.removeItem('milb_aff_v7_' + aff.name); } catch (e) {}
      try { localStorage.removeItem('milb_aff_v6_' + aff.name); } catch (e) {}
      try { localStorage.removeItem('milb_aff_v5_' + aff.name); } catch (e) {}
      try { localStorage.removeItem('milb_aff_v4_' + aff.name); } catch (e) {}
      try { localStorage.removeItem('milb_aff_v3_' + aff.name); } catch (e) {}
      try { localStorage.removeItem('milb_aff_v2_' + aff.name); } catch (e) {}
      try { localStorage.removeItem('milb_aff_' + aff.name); } catch (e) {}
    } catch (e) {}
    try {
      // Hardcoded ids (config.js). hydrate=record goes empty in the offseason,
      // so the record comes from the schedule-last-final snapshot with a
      // date-pinned standings fallback. Current year first, then prior year.
      const season = STL.api.milbSeasonYear();
      const tid = aff.id;
      if (!tid) throw new Error('team not found');
      const sportId = aff.sportId;
      const leagueId = aff.leagueId;
      let rec = null, lastGame = null, standing = null, usedSeason = season, isFinal = false;
      for (const yr of [season, season - 1]) {
        const sched = (sportId && tid) ? await STL.api.fetchMilbScheduleFinal(tid, sportId, yr) : null;
        const st = (leagueId && tid) ? await STL.api.fetchMilbStanding(tid, leagueId, yr, sportId) : null;
        const cand = (sched && sched.record && (sched.record.wins + sched.record.losses > 0)) ? sched.record
          : (st && st.record) ? st.record : null;
        if (cand && (cand.wins + cand.losses > 0)) {
          rec = cand;
          lastGame = (sched && sched.lastGame) || null;
          standing = (st && st.standing) || null;
          usedSeason = yr;
          isFinal = (yr !== season);
          break;
        }
      }
      if (!rec) throw new Error('no record found');
      // Prospects use the same season as the record (league leaderboards
      // filtered to our team, so they work offseason too). Falls back one
      // year if the first try comes up empty.
      let prospects = await STL.api.fetchMilbProspects(tid, usedSeason, sportId);
      let prospectSeason = usedSeason;
      if ((!prospects || !prospects.length) && usedSeason > season - 1) {
        const prevPros = await STL.api.fetchMilbProspects(tid, usedSeason - 1, sportId);
        if (prevPros && prevPros.length) {
          prospects = prevPros;
          prospectSeason = usedSeason - 1;
        }
      }
      const data = { record: rec, prospects: prospects, teamId: tid, season: usedSeason, isFinal: isFinal, lastGame: lastGame, standing: standing, prospectSeason: prospectSeason };
      STL.api._affCache[aff.name] = data;
      try { localStorage.setItem(cacheKey, JSON.stringify({ data: data, expiry: Date.now() + ttlMs })); } catch (e) {}
    } catch (e) {
      if (!STL.api._affCache[aff.name]) {
        STL.api._affCache[aff.name] = { error: String(e.message || e) };
      }
    }
  },

  fetchMilbProspects: async function(mlbamId, season, sportId) {
    season = season || STL.api.milbSeasonYear();
    // League-wide season leaderboards, filtered to our team client-side.
    // (The roster hydrate only returns MLB-level stats, and the /stats
    // endpoint ignores its team param — verified 2026-09-30.) Hitters sorted
    // by OPS, pitchers by K (the ERA board is qualifier-limited, so the best
    // ERA is picked from our own pitchers after filtering).
    try {
      const base = 'https://statsapi.mlb.com/api/v1/stats?stats=season&season=' + season + '&gameType=R' +
        (sportId ? '&sportIds=' + sportId : '');
      const hitResp = await STL.api.fetchWithTimeout(base + '&group=hitting&limit=200&sortStat=onBasePlusSlugging&order=desc', 8000);
      const pitResp = await STL.api.fetchWithTimeout(base + '&group=pitching&limit=200&sortStat=strikeOuts&order=desc', 8000);
      const splitsOf = async function(resp) {
        try {
          if (!resp || !resp.ok) return [];
          const data = await resp.json();
          const out = [];
          for (const b of (data.stats || [])) {
            for (const sp of (b.splits || [])) out.push(sp);
          }
          return out;
        } catch (e) { return []; }
      };
      const hitters = [];
      const pitchers = [];
      for (const sp of (await splitsOf(hitResp))) {
        if (String(sp.team && sp.team.id) !== String(mlbamId)) continue;
        const s = sp.stat || {};
        const pa = s.plateAppearances || 0;
        if (pa < 50) continue;
        const ops = parseFloat(s.ops);
        if (!isFinite(ops)) continue;
        hitters.push({
          name: (sp.player && sp.player.fullName) || '',
          pos: (sp.position && sp.position.abbreviation) || '',
          avg: s.avg, hr: s.homeRuns, ops: s.ops, opsNum: ops
        });
      }
      for (const sp of (await splitsOf(pitResp))) {
        if (String(sp.team && sp.team.id) !== String(mlbamId)) continue;
        const s = sp.stat || {};
        const ip = parseFloat(s.inningsPitched);
        if (!isFinite(ip) || ip < 10) continue;
        pitchers.push({ name: (sp.player && sp.player.fullName) || '', pos: 'P', era: s.era, whip: s.whip, so: s.strikeOuts });
      }
      hitters.sort((a, b) => b.opsNum - a.opsNum);
      pitchers.sort((a, b) => parseFloat(a.era) - parseFloat(b.era));
      const out = hitters.slice(0, 2).map(h => ({ name: h.name, pos: h.pos, line: h.avg + ' AVG / ' + h.hr + ' HR / ' + h.ops + ' OPS' }));
      if (pitchers.length) {
        const p = pitchers[0];
        out.push({ name: p.name, pos: 'P', line: p.era + ' ERA / ' + p.whip + ' WHIP / ' + p.so + ' K' });
      } else if (hitters[2]) {
        const h = hitters[2];
        out.push({ name: h.name, pos: h.pos, line: h.avg + ' AVG / ' + h.hr + ' HR / ' + h.ops + ' OPS' });
      }
      return out.slice(0, 3);
    } catch (e) { return []; }
  },

  /* Hockey affiliates via HockeyTech LeagueStat (public client keys embedded
     in the league sites; same feed theahl.com/echl.com use). Served prefetch-first
     from Sports/data/blues-affiliates.json (same-origin, refreshed every 6h by
     .github/workflows/affiliates.yml); live HockeyTech fetch via CORS proxy
     chain (STL.api.HT.proxies) is the fallback, since HockeyTech sends no CORS
     headers. Season + team id resolved at runtime so no per-season edits are
     needed. 6h localStorage cache; any failure degrades to the static row. */

  HT: {
    base: 'https://lscluster.hockeytech.com/feed/index.php',
    proxies: (window.STL && STL.shared && STL.shared.PROXIES) || [
      'https://api.cors.lol/?url=',
      'https://api.allorigins.win/raw?url='
    ],
    leagues: {
      ahl: { code: 'ahl', key: 'ccb91f29d6744675' },
      echl: { code: 'echl', key: '2c2b89ea7345cae8' }
    }
  },

  htUrl: function(league, params) {
    const lg = STL.api.HT.leagues[league];
    let url = STL.api.HT.base + '?key=' + lg.key + '&client_code=' + lg.code + '&fmt=json';
    for (const k in params) url += '&' + k + '=' + encodeURIComponent(params[k]);
    return url;
  },

  _sleep: function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); },

  // Prefetched affiliate panels, fetched once per page load (6h memory cache).
  _affPrefetch: null,

  // Max age of a prefetched affiliate panel before the live path is tried.
  // Just over the 6h workflow cadence so a missed run can't leave game-day
  // results stale for a full day.
  AFF_PREFETCH_MAX_AGE_MS: 7 * 3600000,

  fetchAffPrefetch: async function() {
    const now = Date.now();
    if (STL.api._affPrefetch && now - STL.api._affPrefetch.at < 6 * 3600000) {
      return STL.api._affPrefetch.data;
    }
    const resp = await STL.api.fetchWithTimeout('data/blues-affiliates.json', 5000);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    STL.api._affPrefetch = { at: now, data: data };
    return data;
  },

  htFetchJson: async function(cacheKey, url, ttlMs) {
    ttlMs = ttlMs || 6 * 3600000;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (cached && Date.now() < cached.expiry) return cached.data;
    } catch (e) {}
    const load = async function(u) {
      const text = await STL.api.fetchTextWithTimeout(u, 6500);
      try {
        return JSON.parse(text);
      } catch (e) {
        // statviewfeed schedule comes back as JSONP: ([{...}])
        const start = text.indexOf('[');
        const end = text.lastIndexOf(']');
        if (start < 0 || end < 0) throw e;
        return JSON.parse(text.substring(start, end + 1));
      }
    };
    const store = function(data) {
      try { localStorage.setItem(cacheKey, JSON.stringify({ data: data, expiry: Date.now() + ttlMs })); } catch (e) {}
    };
    const raceTargets = function(urls) {
      return new Promise(function(resolve, reject) {
        let pending = urls.length;
        let lastErr = null;
        let settled = false;
        if (!pending) { reject(new Error('no urls')); return; }
        urls.forEach(function(u) {
          load(u).then(function(data) {
            if (settled) return;
            settled = true;
            resolve(data);
          }, function(e) {
            lastErr = e;
            if (--pending === 0 && !settled) reject(lastErr);
          });
        });
      });
    };
    const proxyUrls = STL.api.HT.proxies.map(function(p) { return p + encodeURIComponent(url); });
    let lastErr = null;
    for (let round = 0; round < 2; round++) {
      if (round > 0) await STL.api._jitterSleep(350, 450);
      try {
        const data = await raceTargets(proxyUrls);
        store(data);
        return data;
      } catch (e) {
        lastErr = e;
      }
    }
    try {
      const directData = await load(url);
      store(directData);
      return directData;
    } catch (e) {
      lastErr = lastErr || e;
    }
    throw lastErr || new Error('fetch failed');
  },

  htPickSeason: function(seasons) {
    if (!seasons || !seasons.length) return null;
    const today = new Date().toISOString().slice(0, 10);
    const isReg = s => /regular/i.test(s.season_name || '');
    const inRange = seasons.filter(s => s.start_date <= today && today <= s.end_date);
    const regInRange = inRange.filter(isReg);
    if (regInRange.length) return regInRange[regInRange.length - 1];
    if (inRange.length) return inRange[inRange.length - 1];
    const regs = seasons.filter(s => isReg(s) && String(s.career) === '1');
    if (regs.length) {
      regs.sort((a, b) => String(a.season_id).localeCompare(String(b.season_id), undefined, { numeric: true }));
      return regs[regs.length - 1];
    }
    return seasons[seasons.length - 1];
  },

  htPriorRegular: function(seasons) {
    // Most recent completed regular season: name matches /regular/,
    // career==1, ended before today. Playoffs are separate entries.
    if (!seasons || !seasons.length) return null;
    const today = new Date().toISOString().slice(0, 10);
    const regs = seasons.filter(s =>
      /regular/i.test(s.season_name || '') && String(s.career) === '1' && s.end_date < today);
    if (!regs.length) return null;
    regs.sort((a, b) => String(a.season_id).localeCompare(String(b.season_id), undefined, { numeric: true }));
    return regs[regs.length - 1];
  },

  htNextRegular: function(seasons) {
    // Earliest upcoming regular season: name matches /regular/, career==1,
    // starting after today.
    if (!seasons || !seasons.length) return null;
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = seasons.filter(s =>
      /regular/i.test(s.season_name || '') && String(s.career) === '1' && s.start_date > today);
    if (!upcoming.length) return null;
    upcoming.sort((a, b) => String(a.season_id).localeCompare(String(b.season_id), undefined, { numeric: true }));
    return upcoming[0];
  },

  fetchHockeySeasonData: async function(league, aff, season, ttlMs) {
    const sid = season.season_id;
    const teamsData = await STL.api.htFetchJson(
      'ht_teams_' + league + '_' + sid,
      STL.api.htUrl(league, { feed: 'modulekit', view: 'teamsbyseason', season_id: sid }), ttlMs);
    const teams = (teamsData && teamsData.SiteKit && teamsData.SiteKit.Teamsbyseason) || [];
    const us = teams.find(t => String(t.name || '').toLowerCase() === aff.name.toLowerCase());
    if (!us) throw new Error('team not found');
    const tid = us.id;

    let record = null;
    let standing = null;
    try {
      const stdData = await STL.api.htFetchJson(
        'ht_std_' + league + '_' + sid,
        STL.api.htUrl(league, { feed: 'modulekit', view: 'statviewtype', stat: 'division', type: 'standings', season_id: sid }), ttlMs);
      const rows = (stdData && stdData.SiteKit && stdData.SiteKit.Statviewtype) || [];
      const row = rows.find(r => String(r.team_id) === String(tid));
      if (row) {
        record = {
          wins: parseInt(row.wins) || 0,
          losses: parseInt(row.losses) || 0,
          otl: parseInt(row.ot_losses) || 0,
          sol: parseInt(row.shootout_losses) || 0,
          points: parseInt(row.points) || 0,
          streak: row.streak || ''
        };
        const divName = row.divisname || row.division_name || '';
        const rn = parseInt(row.rank);
        if (isFinite(rn)) {
          standing = rn + STL.utils.suffix(rn) + (divName ? ' ' + divName : '');
        } else if (row.rank) {
          standing = String(row.rank);
        }
      }
    } catch (e) {}

    let prospects = [];
    try {
      const skData = await STL.api.htFetchJson(
        'ht_sk_' + league + '_' + tid + '_' + sid,
        STL.api.htUrl(league, { feed: 'modulekit', view: 'statviewtype', type: 'skaters', team_id: tid, season_id: sid, sort: 'points' }), ttlMs);
      const skaters = ((skData && skData.SiteKit && skData.SiteKit.Statviewtype) || [])
        .filter(p => p.position !== 'G' && parseInt(p.points) > 0);
      prospects = skaters.slice(0, 3).map(p => ({
        name: p.name || (p.first_name + ' ' + p.last_name),
        pos: p.position || '',
        line: p.goals + ' G / ' + p.assists + ' A / ' + p.points + ' PTS · ' + p.games_played + ' GP'
      }));
    } catch (e) {}

    const games = await STL.api.fetchHockeySchedule(league, tid, sid, ttlMs);
    return {
      record: record, prospects: prospects, standing: standing,
      lastGame: games.last, nextGame: games.next,
      seasonName: season.season_name, seasonStart: season.start_date
    };
  },

  fetchHockeyAffiliate: async function(cardClass, aff) {
    const cacheKey = 'ht_aff_v2_' + aff.name;
    const ttlMs = 6 * 3600000;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (cached && Date.now() < cached.expiry) {
        STL.api._affCache[aff.name] = cached.data;
        return;
      }
    } catch (e) {}
    // Drop the stale v1 entry (preseason 0-0-0 rows without finals).
    try { localStorage.removeItem('ht_aff_' + aff.name); } catch (e) {}
    // Prefetched panels (Sports/data/blues-affiliates.json, refreshed every 6h
    // by .github/workflows/affiliates.yml). Same-origin, so no CORS involved.
    // Trusted for ~one workflow cycle; older than that, the live path is
    // tried so game-day results don't lag a full day when a run is missed.
    // A stale prefetch still beats nothing, so it is kept as the fallback
    // if the live path fails.
    let staleEntry = null;
    try {
      const pre = await STL.api.fetchAffPrefetch();
      const gen = pre && pre.generated_at ? Date.parse(pre.generated_at) : 0;
      const entry = pre && pre.affiliates && pre.affiliates[aff.name];
      if (entry && !entry.error && gen) {
        if (Date.now() - gen < STL.api.AFF_PREFETCH_MAX_AGE_MS) {
          STL.api._affCache[aff.name] = entry;
          try { localStorage.setItem(cacheKey, JSON.stringify({ data: entry, expiry: Date.now() + ttlMs })); } catch (e) {}
          return;
        }
        staleEntry = entry;
      }
    } catch (e) {}
    try {
      const league = aff.league;
      const seasonsData = await STL.api.htFetchJson(
        'ht_seasons_' + league,
        STL.api.htUrl(league, { feed: 'modulekit', view: 'seasons' }), ttlMs);
      const allSeasons = seasonsData && seasonsData.SiteKit && seasonsData.SiteKit.Seasons;
      const season = STL.api.htPickSeason(allSeasons);
      if (!season) throw new Error('no season');
      const cur = await STL.api.fetchHockeySeasonData(league, aff, season, ttlMs);
      // Preseason/offseason: show the most recent completed regular season's
      // final (record + last game + prospects), keeping the current next game.
      const curGames = cur.record ?
        (cur.record.wins + cur.record.losses + cur.record.otl + cur.record.sol) : 0;
      const isPreseason = /preseason/i.test(season.season_name || '');
      const isEmpty = !cur.record || (curGames === 0 && !cur.lastGame && (!cur.prospects || !cur.prospects.length));
      let data = cur;
      if (isPreseason || isEmpty) {
        const prior = STL.api.htPriorRegular(allSeasons);
        if (prior && String(prior.season_id) !== String(season.season_id)) {
          try {
            const prev = await STL.api.fetchHockeySeasonData(league, aff, prior, ttlMs);
            const prevGames = prev.record ? (prev.record.wins + prev.record.losses) : 0;
            if (prevGames > 0) {
              data = {
                record: prev.record,
                prospects: prev.prospects,
                standing: prev.standing,
                lastGame: prev.lastGame,
                nextGame: cur.nextGame,
                seasonName: prev.seasonName,
                seasonStart: prev.seasonStart,
                isFinal: true
              };
            }
          } catch (e) {}
        }
      }
      // Look-ahead: when the current season has no upcoming game left (e.g.
      // ECHL preseason with the regular season starting within days), show
      // the next regular season's opener instead of nothing. Record, last
      // game and prospects stay as computed above.
      if (!data.nextGame) {
        try {
          const nxt = STL.api.htNextRegular(allSeasons);
          if (nxt) {
            const startMs = new Date(nxt.start_date).getTime();
            if (isFinite(startMs) && startMs - Date.now() < 14 * 86400000) {
              const teamsData = await STL.api.htFetchJson(
                'ht_teams_' + league + '_' + nxt.season_id,
                STL.api.htUrl(league, { feed: 'modulekit', view: 'teamsbyseason', season_id: nxt.season_id }), ttlMs);
              const teams = (teamsData && teamsData.SiteKit && teamsData.SiteKit.Teamsbyseason) || [];
              const us = teams.find(function(t) { return String(t.name || '').toLowerCase() === aff.name.toLowerCase(); });
              if (us) {
                const games = await STL.api.fetchHockeySchedule(league, us.id, nxt.season_id, ttlMs);
                if (games.next) data.nextGame = games.next;
              }
            }
          }
        } catch (e) {}
      }
      STL.api._affCache[aff.name] = data;
      try { localStorage.setItem(cacheKey, JSON.stringify({ data: data, expiry: Date.now() + ttlMs })); } catch (e) {}
    } catch (e) {
      if (staleEntry) {
        STL.api._affCache[aff.name] = staleEntry;
        try { localStorage.setItem(cacheKey, JSON.stringify({ data: staleEntry, expiry: Date.now() + ttlMs })); } catch (e2) {}
      } else if (!STL.api._affCache[aff.name]) {
        STL.api._affCache[aff.name] = { error: String(e.message || e) };
      }
    }
  },

  fetchHockeySchedule: async function(league, teamId, seasonId, ttlMs) {
    const out = { last: null, next: null };
    try {
      const data = await STL.api.htFetchJson(
        'ht_sched_' + league + '_' + teamId + '_' + seasonId,
        STL.api.htUrl(league, { feed: 'statviewfeed', view: 'schedule', team: teamId, season: seasonId, month: -1 }), ttlMs);
      const rows = [];
      (data || []).forEach(sec => ((sec && sec.sections) || []).forEach(s => ((s && s.data) || []).forEach(d => {
        if (d && d.row && d.row.game_status) rows.push({ row: d.row, prop: d.prop || {} });
      })));
      if (!rows.length) return out;
      // Any 'Final*' status (Final, Final OT, Final SO) is a completed game.
      const isFinal = g => /^final/i.test(g.row.game_status || '');
      let nextIdx = rows.findIndex(g => !isFinal(g));
      if (nextIdx < 0) nextIdx = rows.length;
      const fmtSide = g => {
        const home = String((g.prop.home_team_city || {}).teamLink) === String(teamId);
        const opp = home ? g.row.visiting_team_city : g.row.home_team_city;
        return { home: home, opp: opp };
      };
      if (nextIdx > 0) {
        const g = rows[nextIdx - 1];
        const s = fmtSide(g);
        const ours = parseInt(s.home ? g.row.home_goal_count : g.row.visiting_goal_count);
        const oppS = parseInt(s.home ? g.row.visiting_goal_count : g.row.home_goal_count);
        const res = ours > oppS ? 'W' : ours < oppS ? 'L' : 'D';
        out.last = res + ' ' + ours + '-' + oppS + ' ' + (s.home ? 'vs' : '@') + ' ' + s.opp +
          ((g.row.date_with_day || g.row.date) ? ' · ' + (g.row.date_with_day || g.row.date) : '');
      }
      if (nextIdx < rows.length) {
        const g = rows[nextIdx];
        const s = fmtSide(g);
        out.next = [(s.home ? 'vs' : '@') + ' ' + s.opp, g.row.date_with_day || g.row.date, g.row.game_status]
          .filter(Boolean).join(' · ');
      }
    } catch (e) {}
    return out;
  },

  // CITY academy records + fixtures + season scoring leaders, prefetched
  // server-side (see Sports/tools/build-academy.py + .github/workflows/
  // academy.yml — footyaccess.com sends no CORS headers). Records and the
  // last/next game per age group come from the team page's flight data;
  // prospects come from FootyAccess's season-scoped MLS NEXT goals feed.
  // Same-origin JSON, memory-cached per page load (all four rows share one
  // fetch).
  _academy: null,

  fetchAcademyData: async function() {
    const now = Date.now();
    if (STL.api._academy && now - STL.api._academy.at < 6 * 3600000) {
      return STL.api._academy.data;
    }
    const resp = await STL.api.fetchWithTimeout('data/city-academy.json', 5000);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    STL.api._academy = { at: now, data: data };
    return data;
  },

  fetchAcademyAffiliate: async function(cardClass, aff) {
    const man = aff.manual || {};
    const seeded = {
      record: man.record || null,
      lastGame: man.lastGame || null,
      nextGame: man.nextGame || null,
      standing: man.standing || null,
      note: aff.note || null
    };
    try {
      const data = await STL.api.fetchAcademyData();
      const t = data && data.teams && aff.academy && data.teams[aff.academy];
      if (t && t.record && ((t.record.wins || 0) + (t.record.losses || 0) + (t.record.ties || 0) > 0)) {
        seeded.record = t.record;
        seeded.note = null;
      }
      if (t && t.goalsFor != null && t.goalsAgainst != null) {
        seeded.goals = { gf: t.goalsFor, ga: t.goalsAgainst };
      }
      if (t && t.lastGame) seeded.lastGame = t.lastGame;
      if (t && t.nextGame) seeded.nextGame = t.nextGame;
      if (t && t.prospects && t.prospects.length) {
        seeded.prospects = t.prospects;
        seeded.prospectLabel = 'Academy leaders · ' + (data.season || 'season');
      }
    } catch (e) {}
    STL.api._affCache[aff.name] = seeded;
  },

  // CITY2 career scoring leaders, prefetched server-side (see
  // Sports/tools/build-city2.py + .github/workflows/city2.yml — the MLS stats
  // API is cursor-paginated and ~900 KB per league-wide page, so this stays
  // out of the browser). Same-origin JSON, memory-cached per page load.
  _city2: null,

  fetchCity2Leaders: async function() {
    const now = Date.now();
    if (STL.api._city2 && now - STL.api._city2.at < 6 * 3600000) {
      return STL.api._city2.data;
    }
    const resp = await STL.api.fetchWithTimeout('data/city2-leaders.json', 5000);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    STL.api._city2 = { at: now, data: data };
    return data;
  },

  attachCity2Leaders: async function(data) {
    if (!data || (data.prospects && data.prospects.length)) return data;
    try {
      const lead = await STL.api.fetchCity2Leaders();
      if (lead && lead.players && lead.players.length) {
        data.prospects = lead.players;
        data.prospectLabel = 'CITY2 leaders · career';
      }
    } catch (e) {}
    return data;
  },

  // St. Louis CITY2 via the MLS official stats API (CORS *, same feed family
  // as the MLS standings override). Regular season (MLS-COM-000003) feeds the
  // record; playoffs (MLS-COM-000004) count for last/next so a postseason run
  // shows. Record stays regular-season only (Battlehawks precedent). Shares
  // MLS_SEASON_ID with the first team. Leaders come from the prefetched
  // city2-leaders.json (see attachCity2Leaders).
  fetchMlsnpAffiliate: async function(cardClass, aff) {
    const cacheKey = 'mlsnp_aff_v2_' + aff.name;
    const ttlMs = 6 * 3600000;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (cached && Date.now() < cached.expiry && cached.data) {
        const had = cached.data.prospects && cached.data.prospects.length;
        const data = await STL.api.attachCity2Leaders(cached.data);
        if (!had && data.prospects) {
          try { localStorage.setItem(cacheKey, JSON.stringify({ data: data, expiry: cached.expiry })); } catch (e) {}
        }
        STL.api._affCache[aff.name] = data;
        return;
      }
    } catch (e) {}
    try {
      let candidates = [];
      try {
        const sResp = await STL.api.fetchWithFallback('https://stats-api.mlssoccer.com/competitions/MLS-COM-000003/seasons');
        if (sResp.ok) {
          const sData = await sResp.json();
          const curYear = new Date().getFullYear();
          candidates = ((sData && sData.seasons) || [])
            .filter(function(s) { return s && s.season_id && s.season && s.season <= curYear; })
            .sort(function(a, b) { return b.season - a.season; });
        }
      } catch (e) {}
      if (!candidates.length) {
        candidates = [{ season_id: STL.config.MLS_SEASON_ID, season: 2026 }];
      }

      const isFinal = function(m) { return m.match_status === 'finalWhistle'; };
      const involves = function(m) {
        return String(m.home_team_three_letter_code) === 'STL' || String(m.away_team_three_letter_code) === 'STL';
      };
      const byDate = function(a, b) { return String(a.planned_kickoff_time).localeCompare(String(b.planned_kickoff_time)); };

      let picked = null;
      for (const s of candidates.slice(0, 3)) {
        const fetchComp = async function(comp) {
          const url = 'https://stats-api.mlssoccer.com/matches/seasons/' + s.season_id +
            '?competition_id=' + comp +
            '&match_date%5Bgte%5D=' + s.season + '-01-01&match_date%5Blte%5D=' + s.season + '-12-31' +
            '&per_page=1000&sort=planned_kickoff_time%3Aasc';
          const resp = await STL.api.fetchWithFallback(url);
          if (!resp.ok) return [];
          const data = await resp.json();
          return (data && data.schedule) || [];
        };
        const reg = await fetchComp('MLS-COM-000003');
        const stlReg = reg.filter(involves);
        if (!stlReg.length) continue;
        const po = await fetchComp('MLS-COM-000004').catch(function() { return []; });
        picked = { season: s.season, reg: stlReg, po: po.filter(involves) };
        break;
      }
      if (!picked) throw new Error('No CITY2 season data available');

      let wins = 0, losses = 0, ties = 0, points = 0;
      for (const m of picked.reg) {
        if (!isFinal(m)) continue;
        if (m.home_team_goals == null || m.away_team_goals == null) continue;
        const ours = m.home_team_three_letter_code === 'STL' ? m.home_team_goals : m.away_team_goals;
        const opps = m.home_team_three_letter_code === 'STL' ? m.away_team_goals : m.home_team_goals;
        if (ours > opps) { wins++; points += 3; }
        else if (ours < opps) { losses++; }
        else { ties++; points += 1; }
      }
      const fmtSide = function(m) {
        const home = m.home_team_three_letter_code === 'STL';
        return {
          home: home,
          opp: home ? m.away_team_three_letter_code : m.home_team_three_letter_code,
          ours: home ? m.home_team_goals : m.away_team_goals,
          opps: home ? m.away_team_goals : m.home_team_goals
        };
      };
      const fmtDate = function(m) { return STL.render.fmtSeasonStart(String(m.planned_kickoff_time).slice(0, 10)); };
      const all = picked.reg.concat(picked.po);
      let lastGame = null;
      const finals = all.filter(isFinal).sort(byDate);
      if (finals.length) {
        const m = finals[finals.length - 1];
        const s = fmtSide(m);
        const res = s.ours > s.opps ? 'W' : s.ours < s.opps ? 'L' : 'D';
        lastGame = res + ' ' + s.ours + '-' + s.opps + ' ' + (s.home ? 'vs' : '@') + ' ' + s.opp + ' · ' + fmtDate(m);
      }
      let nextGame = null;
      const upcoming = all.filter(function(m) { return !isFinal(m); }).sort(byDate);
      if (upcoming.length) {
        const m = upcoming[0];
        const s = fmtSide(m);
        nextGame = (s.home ? 'vs' : '@') + ' ' + s.opp + ' · ' + fmtDate(m);
        const tm = STL.utils.formatTimeStr(m.planned_kickoff_time);
        if (tm) nextGame += ' · ' + tm;
      }
      const data = {
        record: { wins: wins, losses: losses, ties: ties, points: points },
        lastGame: lastGame,
        nextGame: nextGame,
        season: String(picked.season),
        isFinal: finals.length > 0 && upcoming.length === 0
      };
      await STL.api.attachCity2Leaders(data);
      STL.api._affCache[aff.name] = data;
      try { localStorage.setItem(cacheKey, JSON.stringify({ data: data, expiry: Date.now() + ttlMs })); } catch (e) {}
    } catch (e) {
      if (!STL.api._affCache[aff.name]) {
        STL.api._affCache[aff.name] = { error: String(e.message || e) };
      }
    }
  },

  /* Asia baseball: NPB and KBO via server/prefetched JSON (with official
     box scores, splits, streaks, and team stats) plus live worker/API fallback. */

  fetchAsiaBaseball: async function(team, opts) {
    try {
      await STL.api.fetchNpb(team, opts);
    } catch (e) {
      STL.render.renderManual(team);
    }
  },

  _npbLast: null,
  _npbSched: null,

  fetchNpbSchedule: async function() {
    if (STL.api._npbSched) return STL.api._npbSched;
    try {
      const resp = await STL.api.fetchWithTimeout('data/npb-schedule.json', 5000);
      if (!resp.ok) return null;
      const data = await resp.json();
      STL.api._npbSched = data;
      return data;
    } catch (e) {
      return null;
    }
  },

  _deriveAsiaNextGame: function(sched, tzLabel) {
    if (!sched || !Array.isArray(sched.games) || !sched.games.length) return null;
    const nowMs = Date.now();
    const oppMap = sched.opponents || {};
    let pick = null;
    for (let i = 0; i < sched.games.length; i++) {
      const g = sched.games[i];
      if (!g || !g.date) continue;
      const tMs = g.datetime ? new Date(g.datetime).getTime() : new Date(g.date + 'T23:59:59+09:00').getTime();
      if (isFinite(tMs) && tMs > nowMs) {
        pick = g;
        break;
      }
    }
    if (!pick) return null;
    const oi = oppMap[pick.opp] || { abbr: pick.opp, name: pick.opp };
    const parts = pick.date.split('-');
    const localDt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    const dayStr = isFinite(localDt.getTime())
      ? localDt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
      : pick.date;
    let timeStr = '';
    const rawTime = pick.timeKst || pick.timeJst || '';
    if (rawTime) {
      const tm = String(rawTime).match(/^(\d{2}):(\d{2})$/);
      if (tm) {
        const hh = parseInt(tm[1], 10);
        timeStr = (hh % 12 || 12) + ':' + tm[2] + (hh >= 12 ? ' PM' : ' AM') + ' ' + tzLabel;
      }
    }
    const vs = pick.home ? 'vs ' : '@ ';
    const label = vs + (oi.name || pick.opp) + ' \u00B7 ' + dayStr + ' \u00B7 ' + (timeStr || 'Time TBA');
    const venueLine = [pick.note, pick.venue].filter(Boolean).join(' \u00B7 ');
    return {
      text: label,
      venue: venueLine,
      date: pick.date,
      datetime: pick.datetime || ''
    };
  },

  fetchNpbLastGame: async function(force) {
    const now = Date.now();
    if (!force && STL.api._npbLast && now - STL.api._npbLast.at < 15 * 60000) {
      return STL.api._npbLast.data;
    }
    let data = null;
    try {
      const apiResp = await STL.api.fetchWithTimeout('/api/npb-eagles' + (force ? '?refresh=1' : ''), 5500, { cache: 'no-store' });
      if (apiResp.ok) data = await apiResp.json();
    } catch (e) {}
    if (!data) {
      const resp = await STL.api.fetchWithTimeout('data/npb-lastgame.json', 5000);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      data = await resp.json();
    }
    STL.api._npbLast = { at: now, data: data };
    return data;
  },

  fetchNpb: async function(team, opts) {
    const force = !!(opts && opts.force);
    const snapKey = 'stl_npb_card_v1';
    if (!team._renderedOnce) {
      try {
        const snap = JSON.parse(localStorage.getItem(snapKey));
        if (snap && snap.data) {
          STL.render.renderAsiaCard(team, snap.data);
          team._renderedOnce = true;
        }
      } catch (e) {}
    }

    let pre = null;
    let npbSched = null;
    try {
      const res = await Promise.all([
        STL.api.fetchNpbLastGame(force).catch(function() { return null; }),
        STL.api.fetchNpbSchedule()
      ]);
      pre = res[0];
      npbSched = res[1];
    } catch (e) {}

    const cacheKey = 'npb_pl_standings';
    const ttlMs = 6 * 3600000;
    let us = null;
    try {
      let rows = null;
      if (!force) {
        try {
          const cached = JSON.parse(localStorage.getItem(cacheKey));
          if (cached && Date.now() < cached.expiry) rows = cached.data;
        } catch (e) {}
      }
      if (!rows) {
        const text = await STL.api.fetchTextWithTimeout('https://npb-result.ant-npb.workers.dev/api/pl', 5000);
        rows = JSON.parse(text);
        try { localStorage.setItem(cacheKey, JSON.stringify({ data: rows, expiry: Date.now() + ttlMs })); } catch (e) {}
      }
      us = (rows || []).find(r => r.name === team.npbName) || null;
    } catch (e) {}

    const preSt = pre && pre.standings ? Object.assign({}, pre.standings) : null;
    if (!preSt && !us) throw new Error('NPB data unavailable');

    const st = preSt || {
      wins: us.win, losses: us.lose, ties: us.draw,
      pct: us.pct != null ? String(us.pct).replace(/^0/, '') : '',
      rank: us.rank, leagueName: 'Pacific League',
      gb: us.gamesBehind, remaining: us.remainingGames
    };

    if (us) {
      if (st.wins == null) st.wins = us.win;
      if (st.losses == null) st.losses = us.lose;
      if (st.ties == null) st.ties = us.draw;
      if (!st.pct && us.pct != null) st.pct = String(us.pct).replace(/^0/, '');
      if (st.rank == null) st.rank = us.rank;
      if (st.remaining == null) st.remaining = us.remainingGames;
      if (!st.teamStats && us.avg != null && us.era != null) {
        st.teamStats = {
          avg: String(Number(us.avg).toFixed(3)).replace(/^0/, ''),
          era: Number(us.era).toFixed(2),
          hr: us.hr,
          runs: us.run,
          ra: us.ra
        };
      }
    }

    if (pre && pre.lastGame && pre.lastGame.text) st.lastGame = pre.lastGame;
    if (pre && pre.nextGame && pre.nextGame.text) st.nextGame = pre.nextGame;
    else {
      const derivedNpb = STL.api._deriveAsiaNextGame(npbSched, 'JST');
      if (derivedNpb) st.nextGame = derivedNpb;
    }
    STL.render.renderAsiaCard(team, st);
    team._renderedOnce = true;
    try { localStorage.setItem(snapKey, JSON.stringify({ data: st, at: Date.now() })); } catch (e) {}
  },

  _kboLast: null,
  _kboSched: null,

  fetchKboSchedule: async function() {
    if (STL.api._kboSched) return STL.api._kboSched;
    try {
      const resp = await STL.api.fetchWithTimeout('data/kbo-schedule.json', 5000);
      if (!resp.ok) return null;
      const data = await resp.json();
      STL.api._kboSched = data;
      return data;
    } catch (e) {
      return null;
    }
  },

  _deriveKboNextGame: function(sched) {
    if (!sched || !Array.isArray(sched.games) || !sched.games.length) return null;
    const nowMs = Date.now();
    const oppMap = sched.opponents || {};
    let pick = null;
    for (let i = 0; i < sched.games.length; i++) {
      const g = sched.games[i];
      if (!g || !g.date) continue;
      const tMs = g.datetime ? new Date(g.datetime).getTime() : new Date(g.date + 'T23:59:59+09:00').getTime();
      if (isFinite(tMs) && tMs > nowMs) {
        pick = g;
        break;
      }
    }
    if (!pick) return null;
    const oi = oppMap[pick.opp] || { abbr: pick.opp, name: pick.opp };
    const parts = pick.date.split('-');
    const localDt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    const dayStr = isFinite(localDt.getTime())
      ? localDt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
      : pick.date;
    let timeStr = '';
    if (pick.timeKst) {
      const tm = String(pick.timeKst).match(/^(\d{2}):(\d{2})$/);
      if (tm) {
        const hh = parseInt(tm[1], 10);
        timeStr = (hh % 12 || 12) + ':' + tm[2] + (hh >= 12 ? ' PM' : ' AM') + ' KST';
      }
    }
    const vs = pick.home ? 'vs ' : '@ ';
    const label = vs + (oi.name || pick.opp) + ' \u00B7 ' + dayStr + (timeStr ? ' \u00B7 ' + timeStr : '');
    const venueLine = [pick.note, pick.venue].filter(Boolean).join(' \u00B7 ');
    return {
      text: label,
      venue: venueLine,
      date: pick.date,
      datetime: pick.datetime || ''
    };
  },

  fetchKboLastGame: async function(force) {
    const now = Date.now();
    if (!force && STL.api._kboLast && now - STL.api._kboLast.at < 15 * 60000) {
      return STL.api._kboLast.data;
    }
    let data = null;
    try {
      const apiResp = await STL.api.fetchWithTimeout('/api/kbo-dinos' + (force ? '?refresh=1' : ''), 5500, { cache: 'no-store' });
      if (apiResp.ok) data = await apiResp.json();
    } catch (e) {}
    if (!data) {
      const resp = await STL.api.fetchWithTimeout('data/kbo-lastgame.json', 5000);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      data = await resp.json();
    }
    STL.api._kboLast = { at: now, data: data };
    return data;
  },

  fetchKboLive: async function(team, opts) {
    const force = !!(opts && opts.force);
    const snapKey = 'stl_kbo_card_v1';
    if (!team._renderedOnce) {
      try {
        const snap = JSON.parse(localStorage.getItem(snapKey));
        if (snap && snap.data) {
          STL.render.renderAsiaCard(team, snap.data);
          team._renderedOnce = true;
        }
      } catch (e) {}
    }

    let pre = null;
    let sched = null;
    try {
      const res = await Promise.all([
        STL.api.fetchKboLastGame(force).catch(function() { return null; }),
        STL.api.fetchKboSchedule()
      ]);
      pre = res[0];
      sched = res[1];
    } catch (e) {}
    const derivedNext = (!pre || !pre.nextGame || !pre.nextGame.text) ? STL.api._deriveKboNextGame(sched) : null;
    const attachLast = function(st) {
      if (pre && pre.lastGame && pre.lastGame.text) st.lastGame = pre.lastGame;
      if (pre && pre.nextGame && pre.nextGame.text) st.nextGame = pre.nextGame;
      else if (derivedNext) st.nextGame = derivedNext;
      return st;
    };
    if (pre && pre.standings && ((pre.standings.wins || 0) + (pre.standings.losses || 0) > 0)) {
      const cardData = attachLast(Object.assign({}, pre.standings));
      STL.render.renderAsiaCard(team, cardData);
      team._renderedOnce = true;
      try { localStorage.setItem(snapKey, JSON.stringify({ data: cardData, at: Date.now() })); } catch (e) {}
      return;
    }
    const cacheKey = 'kbo_standings_html';
    const ttlMs = 6 * 3600000;
    const fallback = function() {
      if (team.manualFallback) {
        STL.render.renderAsiaCard(team, attachLast(Object.assign({}, team.manualFallback)));
      } else {
        STL.render.renderManual(team);
      }
    };
    try {
      let html = null;
      if (!force) {
        try {
          const cached = JSON.parse(localStorage.getItem(cacheKey));
          if (cached && Date.now() < cached.expiry) html = cached.data;
        } catch (e) {}
      }
      if (!html) {
        html = await STL.api.fetchTextWithTimeout('https://eng.koreabaseball.com/Standings/TeamStandings.aspx', 5000);
        try { localStorage.setItem(cacheKey, JSON.stringify({ data: html, expiry: Date.now() + ttlMs })); } catch (e) {}
      }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const cells = doc.querySelectorAll('td[title="TEAM"]');
      let row = null;
      for (let i = 0; i < cells.length; i++) {
        if (cells[i].textContent.trim().toUpperCase() === team.kboName.toUpperCase()) {
          row = cells[i].parentElement;
          break;
        }
      }
      if (!row) throw new Error('team row not found');
      const val = function(title) {
        const c = row.querySelector('td[title="' + title + '"]');
        return c ? c.textContent.trim() : null;
      };
      const games = parseInt(val('GAMES')) || 0;
      const st = attachLast({
        wins: parseInt(val('W')), losses: parseInt(val('L')), ties: parseInt(val('D')) || 0,
        pct: val('PCT') ? String(val('PCT')).replace(/^0/, '') : '',
        rank: parseInt(val('RK')), leagueName: 'KBO League',
        gb: val('GB'), streak: val('STREAK'),
        remaining: games ? 144 - games : null
      });
      STL.render.renderAsiaCard(team, st);
      team._renderedOnce = true;
      try { localStorage.setItem(snapKey, JSON.stringify({ data: st, at: Date.now() })); } catch (e) {}
    } catch (e) {
      fallback();
    }
  },

  /* St. Louis Ambush (MASL) via /api/ambush with same-origin ambush.json
     and localStorage fallback. Supports dynamic live-game refresh TTL. */
  _ambushCache: null,

  fetchAmbushData: async function(force) {
    if (window.STL && STL.shared && STL.shared.fetchAmbush) {
      return STL.shared.fetchAmbush({ need: ['standings', 'schedule', 'boxscore', 'stats'], force: !!force });
    }
    const resp = await STL.api.fetchWithTimeout('data/ambush.json', 5000, { cache: 'no-store' });
    if (!resp || !resp.ok) throw new Error('HTTP ' + (resp ? resp.status : 'error'));
    return resp.json();
  },

  fetchAmbush: async function(team, opts) {
    const force = !!(opts && opts.force);
    const cacheKey = 'stl_ambush_v1';
    let painted = !!team._renderedOnce;
    if (!painted) {
      try {
        const cached = JSON.parse(localStorage.getItem(cacheKey));
        if (cached && cached.data && cached.data.ambushStanding) {
          STL.render.renderAmbushCard(team, cached.data);
          team._renderedOnce = true;
          painted = true;
          STL.api._notifyHeroPaint();
        }
      } catch (e) {}
    }
    try {
      const data = await STL.api.fetchAmbushData(force);
      if (!data || !data.ambushStanding) throw new Error('Ambush data unavailable');
      STL.render.renderAmbushCard(team, data);
      team._renderedOnce = true;
      team._lastFetchOk = true;
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ data: data, expiry: Date.now() + 6 * 3600000 }));
      } catch (e) {}
      STL.api._notifyHeroPaint();
    } catch (e) {
      team._lastFetchOk = painted;
      if (!painted) {
        STL.render.renderError(team, 'Failed to load Ambush data: ' + (e.message || 'network error'));
      }
      STL.api._notifyHeroPaint();
    }
  },

  /* OptimX Sports (Firestore REST API, CORS *) for SIUE Club Hockey.
     Paints from localStorage immediately and refreshes live seasons,
     opponents, and game schedule/results/venue metadata. */
  fetchOptimxHockey: async function(team) {
    const cacheKey = 'stl_optimx_' + team.cardClass + '_v1';
    const tid = team.id;
    const base = 'https://firestore.googleapis.com/v1/projects/optimx-sports/databases/(default)/documents';

    const unwrap = function(v) {
      if (!v || typeof v !== 'object') return v;
      if ('stringValue' in v) return v.stringValue;
      if ('integerValue' in v) return Number(v.integerValue);
      if ('doubleValue' in v) return Number(v.doubleValue);
      if ('booleanValue' in v) return v.booleanValue;
      if ('timestampValue' in v) return v.timestampValue;
      if ('nullValue' in v) return null;
      if ('referenceValue' in v) return v.referenceValue;
      if ('arrayValue' in v) return (v.arrayValue.values || []).map(unwrap);
      if ('mapValue' in v) {
        const o = {};
        const fields = v.mapValue.fields || {};
        for (const k in fields) o[k] = unwrap(fields[k]);
        return o;
      }
      return v;
    };
    const unwrapDoc = function(d) {
      const o = {};
      const fields = (d && d.fields) || {};
      for (const k in fields) o[k] = unwrap(fields[k]);
      return o;
    };

    const paintFromPayload = async function(payload, isEarlyCache) {
      const events = payload.events || [];
      const state = STL.api._computeTeamState(team, events);
      if (team._computedRecord) {
        team._computedRecord.points = (team._computedRecord.wins || 0) * 2 + (team._computedRecord.otLosses || 0);
      }
      if (state.lastEvent && payload.lastBox) {
        team._boxScoreData = payload.lastBox;
        team._lastGameEventId = state.lastEvent.id;
        team._boxScoreEventId = state.lastEvent.id;
      } else {
        team._boxScoreData = null;
      }
      const data = {
        team: {
          id: String(tid),
          standingSummary: '',
          record: {
            items: [{
              stats: [
                { name: 'wins', value: team._computedRecord ? team._computedRecord.wins : 0 },
                { name: 'losses', value: team._computedRecord ? team._computedRecord.losses : 0 },
                { name: 'otLosses', value: team._computedRecord ? (team._computedRecord.otLosses || 0) : 0 },
                { name: 'points', value: team._computedRecord ? team._computedRecord.points : 0 },
                { name: 'streak', value: team._computedStreak || 0 }
              ]
            }]
          }
        }
      };
      await STL.render.renderTeam(team, data, state.lastEvent, state.nextEvent, {
        skipNetwork: true,
        isEarlyCache: !!isEarlyCache
      });
    };

    let painted = !!team._renderedOnce;
    if (!painted) {
      try {
        const cached = JSON.parse(localStorage.getItem(cacheKey));
        if (cached && cached.data && Array.isArray(cached.data.events)) {
          await paintFromPayload(cached.data, true);
          team._renderedOnce = true;
          painted = true;
          STL.api._notifyHeroPaint();
        }
      } catch (e) {}
    }

    try {
      const [seasonsJson, oppsJson, gamesJson] = await Promise.all([
        STL.api.fetchWithTimeout(base + '/teams/' + tid + '/seasons?pageSize=20', 7000).then(function(r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        }),
        STL.api.fetchWithTimeout(base + '/teams/' + tid + '/opponents?pageSize=100', 7000).then(function(r) {
          return r.ok ? r.json() : { documents: [] };
        }).catch(function() { return { documents: [] }; }),
        STL.api.fetchWithTimeout(base + ':runQuery', 8000, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'games' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'teamId' },
                  op: 'EQUAL',
                  value: { stringValue: tid }
                }
              },
              limit: 250
            }
          })
        }).then(function(r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
      ]);

      const seasons = (seasonsJson.documents || []).map(unwrapDoc);
      const allGames = (Array.isArray(gamesJson) ? gamesJson : [])
        .filter(function(x) { return x && x.document; })
        .map(function(x) { return unwrapDoc(x.document); });

      // Resolve season names via pre-developed-seasons and pick latest season with games
      const preIds = Array.from(new Set(seasons.map(function(s) { return s.preDevelopedSeasonId; }).filter(Boolean)));
      const preNames = {};
      await Promise.all(preIds.map(function(pid) {
        return STL.api.fetchWithTimeout(base + '/pre-developed-seasons/' + pid, 5000)
          .then(function(r) { return r.ok ? r.json() : null; })
          .then(function(d) {
            if (d && d.fields) {
              const u = unwrapDoc(d);
              preNames[pid] = u.name || u.seasonName || '';
            }
          }).catch(function() {});
      }));

      const gameSeasons = {};
      allGames.forEach(function(g) { if (g.seasonId) gameSeasons[g.seasonId] = true; });
      const rankedSeasons = seasons
        .filter(function(s) { return gameSeasons[s.id]; })
        .map(function(s) {
          return {
            id: s.id,
            name: preNames[s.preDevelopedSeasonId] || '',
            created: s.timeCreated || ''
          };
        })
        .sort(function(a, b) {
          return b.name.localeCompare(a.name) || b.created.localeCompare(a.created);
        });
      const activeSeasonId = rankedSeasons.length ? rankedSeasons[0].id : null;
      const seasonGames = activeSeasonId
        ? allGames.filter(function(g) { return g.seasonId === activeSeasonId; })
        : allGames;

      const oppMap = {};
      (oppsJson.documents || []).forEach(function(d) {
        const u = unwrapDoc(d);
        if (u.id && u.name) oppMap[u.id] = u.name.trim();
      });

      const normOpp = function(raw) {
        return String(raw || 'Opponent')
          .replace(/\bMckendree\b/g, 'McKendree')
          .replace(/\s+/g, ' ')
          .trim();
      };
      const shortOpp = function(full) {
        return full
          .replace(/^University of /i, '')
          .replace(/\s+University$/i, '')
          .replace(/\s+Community College$/i, '')
          .trim() || full;
      };
      const abbrOpp = function(shortName) {
        const map = {
          'Saint Louis': 'SLU',
          'Illinois': 'ILL',
          'Illinois State': 'ILS',
          'Missouri': 'MIZ',
          'McKendree': 'MCK',
          'Loyola': 'LOY',
          'Maryville': 'MVL',
          'Lewis and Clark': 'LCCC',
          'Lewis': 'LEW',
          'Iowa': 'IOWA',
          'Arkansas': 'ARK',
          'Louisville': 'LOU',
          'Nebraska': 'NEB',
          'Bradley': 'BRAD',
          'Washington': 'WASHU',
          'University of Wisconsin-Milwaukee': 'UWM',
          'Wisconsin-Milwaukee': 'UWM',
          'Wisconsin Oshkosh': 'UWO',
          'Aurora': 'AUR',
          'Central Michigan': 'CMU',
          'Northern Michigan': 'NMU',
          'Oklahoma State': 'OKST',
          'Kentucky': 'UK',
          'Mississippi': 'MISS',
          'Vanderbilt': 'VAN',
          'Drury': 'DRU',
          'Roosevelt': 'ROOS',
          'Concordia': 'CUW'
        };
        if (map[shortName]) return map[shortName];
        const words = shortName.split(/\s+/).filter(Boolean);
        if (words.length >= 2) return words.map(function(w) { return w[0]; }).join('').toUpperCase().slice(0, 4);
        return shortName.slice(0, 4).toUpperCase();
      };

      const events = [];
      const gameMetaById = {};
      seasonGames.forEach(function(g) {
        if (!g || !g.timeOfGame) return;
        const stLow = String(g.status || '').toLowerCase();
        const isFinal = stLow === 'finished' || stLow === 'final';
        const isLive = stLow === 'live' || stLow === 'in_progress' || stLow === 'in progress';
        let rawOpp = (g.opponentId && oppMap[g.opponentId]) || '';
        if (!rawOpp && g.title) {
          const tm = String(g.title).match(/^Game vs (.+?) on \d{2}-\d{2}-\d{4}$/i);
          if (tm) rawOpp = tm[1];
        }
        const oppFull = normOpp(rawOpp || 'Opponent');
        const oppShort = shortOpp(oppFull);
        const oppAbbr = abbrOpp(oppShort);

        const parts = String(g.gameScore || '').split('-');
        const hs = parseInt(parts[0], 10);
        const as = parseInt(parts[1], 10);
        const hasScores = isFinite(hs) && isFinite(as);
        const ourScore = hasScores ? (g.homeGame ? hs : as) : 0;
        const oppScore = hasScores ? (g.homeGame ? as : hs) : 0;
        const detail = isFinal
          ? (g.shootout ? 'Final/SO' : (g.overtime ? 'Final/OT' : 'Final'))
          : (isLive ? 'In Progress' : 'Scheduled');

        const ourComp = {
          team: { id: String(tid), abbreviation: 'SIUE', displayName: 'SIUE Cougars' },
          homeAway: g.homeGame ? 'home' : 'away',
          score: (isFinal || isLive) && hasScores ? { displayValue: String(ourScore), value: ourScore } : null,
          winner: isFinal && g.winOrLoss === 'win'
        };
        const oppComp = {
          team: { id: String(g.opponentId || 'opp-' + oppAbbr), abbreviation: oppAbbr, displayName: oppShort },
          homeAway: g.homeGame ? 'away' : 'home',
          score: (isFinal || isLive) && hasScores ? { displayValue: String(oppScore), value: oppScore } : null,
          winner: isFinal && g.winOrLoss === 'loss'
        };
        const evId = g.id || ('optimx-' + g.timeOfGame);
        const venueName = g.venue ? normOpp(g.venue) : '';
        const ev = {
          id: evId,
          date: g.timeOfGame,
          competitions: [{
            date: g.timeOfGame,
            venue: venueName ? { fullName: venueName } : null,
            status: {
              type: {
                completed: isFinal,
                state: isFinal ? 'post' : (isLive ? 'in' : 'pre'),
                detail: detail
              }
            },
            competitors: g.homeGame ? [ourComp, oppComp] : [oppComp, ourComp]
          }]
        };
        events.push(ev);
        gameMetaById[evId] = {
          isHome: !!g.homeGame,
          ourScore: ourScore,
          oppScore: oppScore,
          oppAbbr: oppAbbr,
          oppName: oppShort,
          venue: venueName,
          attendance: g.attendance || 0
        };
      });

      const finishedSorted = events
        .filter(function(ev) { return ev.competitions[0].status.type.completed; })
        .sort(function(a, b) { return new Date(b.date) - new Date(a.date); });
      let lastBox = null;
      if (finishedSorted.length) {
        const lastEv = finishedSorted[0];
        const gm = gameMetaById[lastEv.id];
        if (gm) {
          const awaySide = gm.isHome
            ? { id: 'opp', abbr: gm.oppAbbr, name: gm.oppName, score: String(gm.oppScore) }
            : { id: String(tid), abbr: 'SIUE', name: 'SIUE Cougars', score: String(gm.ourScore) };
          const homeSide = gm.isHome
            ? { id: String(tid), abbr: 'SIUE', name: 'SIUE Cougars', score: String(gm.ourScore) }
            : { id: 'opp', abbr: gm.oppAbbr, name: gm.oppName, score: String(gm.oppScore) };
          const scoring = [];
          const infoBits = [];
          if (gm.venue) infoBits.push(gm.venue);
          if (gm.attendance > 0) infoBits.push('Att. ' + Number(gm.attendance).toLocaleString('en-US'));
          if (infoBits.length) {
            scoring.push({ period: 'Game Info', clock: 'Arena', text: infoBits.join(' · '), abbr: '', ours: false });
          }
          if (scoring.length) {
            lastBox = {
              eventId: lastEv.id,
              isLive: false,
              header: { away: awaySide, home: homeSide },
              parts: [],
              teamStats: [],
              scoring: scoring
            };
          }
        }
      }

      const payload = { events: events, lastBox: lastBox };
      await paintFromPayload(payload, false);
      team._renderedOnce = true;
      team._lastFetchOk = true;
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ data: payload, expiry: Date.now() + 6 * 3600000 }));
      } catch (e) {}
      STL.api._notifyHeroPaint();
    } catch (e) {
      team._lastFetchOk = painted;
      if (!painted) {
        STL.render.renderError(team, 'Failed to load SIUE Club Hockey data: ' + (e.message || 'network error'));
      }
      STL.api._notifyHeroPaint();
    }
  }
};
