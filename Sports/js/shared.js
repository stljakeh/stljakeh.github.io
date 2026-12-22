window.STL = window.STL || {};

STL.shared = {
  PROXIES: [
    'https://api.cors.lol/?url=',
    'https://api.allorigins.win/raw?url='
  ],

  MLS_SEASON_ID: 'MLS-SEA-0001KA',
  MLS_COMPETITION_ID: 'MLS-COM-000001',
  MLS_WEST: [
    { code: 'COL', espn: '184' },
    { code: 'DAL', espn: '185' },
    { code: 'SKC', espn: '186' },
    { code: 'LA', espn: '187' },
    { code: 'HOU', espn: '6077' },
    { code: 'RSL', espn: '4771' },
    { code: 'SJ', espn: '191' },
    { code: 'POR', espn: '9723' },
    { code: 'SEA', espn: '9726' },
    { code: 'VAN', espn: '9727' },
    { code: 'MIN', espn: '17362' },
    { code: 'LAFC', espn: '18966' },
    { code: 'ATX', espn: '20906' },
    { code: 'STL', espn: '21812' },
    { code: 'SD', espn: '22529' }
  ],

  readCache: function(key) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && Date.now() < parsed.expiry) return parsed.data;
    } catch (e) {}
    return null;
  },

  writeCache: function(key, data, ttlMs) {
    try {
      localStorage.setItem(key, JSON.stringify({ data: data, expiry: Date.now() + (ttlMs || 6 * 3600000) }));
    } catch (e) {}
  },

  sleep: function(ms) {
    return new Promise(function(r) { setTimeout(r, ms); });
  },

  jitterSleep: function(baseMs, spreadMs) {
    var ms = (baseMs || 350) + Math.random() * (spreadMs == null ? 450 : spreadMs);
    return STL.shared.sleep(ms);
  },

  fetchWithTimeout: function(url, ms, fetchOpts) {
    ms = ms || 8000;
    if (typeof AbortController === 'undefined') return fetch(url, fetchOpts);
    var ctrl = new AbortController();
    var t = setTimeout(function() { ctrl.abort(); }, ms);
    var opts = fetchOpts ? Object.assign({}, fetchOpts, { signal: ctrl.signal }) : { signal: ctrl.signal };
    return fetch(url, opts).then(
      function(r) { clearTimeout(t); return r; },
      function(e) { clearTimeout(t); throw e; }
    );
  },

  // Timeout covers the ENTIRE request including resp.text() body streaming so
  // a proxy that sends HTTP 200 headers and stalls mid-body never hangs forever.
  fetchTextWithTimeout: function(url, ms, fetchOpts) {
    ms = ms || 6500;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var opts = ctrl
      ? (fetchOpts ? Object.assign({}, fetchOpts, { signal: ctrl.signal }) : { signal: ctrl.signal })
      : fetchOpts;
    return new Promise(function(resolve, reject) {
      var done = false;
      var timer = setTimeout(function() {
        if (done) return;
        done = true;
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        var err = new Error('timeout');
        err.name = 'AbortError';
        reject(err);
      }, ms);
      var finishOk = function(val) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(val);
      };
      var finishErr = function(err) {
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
        resp.text().then(function(text) {
          finishOk(text);
        }, finishErr);
      }, finishErr);
    });
  },

  ensureJson: async function(resp) {
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    var text = await resp.text();
    var parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
    if (parsed && typeof parsed === 'object') {
      return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('non-JSON body');
  },

  raceUrls: function(urls, ms) {
    return new Promise(function(resolve, reject) {
      var pending = urls.length;
      var lastErr = null;
      if (!pending) { reject(new Error('no urls')); return; }
      var settled = false;
      var fail = function(e) {
        lastErr = e;
        if (--pending === 0 && !settled) reject(lastErr);
      };
      urls.forEach(function(u) {
        STL.shared.fetchTextWithTimeout(u, ms).then(function(text) {
          if (settled) return;
          var parsed = null;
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

  // Endpoints known to omit Access-Control-Allow-Origin headers in browsers:
  // skip the guaranteed-to-fail direct fetch so we don't waste a round-trip.
  shouldSkipDirect: function(url) {
    if (/^https:\/\/site\.api\.espn\.com\/apis\/site\/v2\/sports\/[^/]+\/[^/]+\/teams\/\d+(\?.*)?$/.test(url)) {
      return true;
    }
    if (url.indexOf('https://lscluster.hockeytech.com/') === 0) {
      return true;
    }
    return false;
  },

  _deadProxyUntil: {},

  fetchResponseWithFallback: async function(url, ms, opts) {
    ms = ms || 6500;
    var maxRounds = (opts && opts.maxRounds) || 2;
    var directErr = null;
    if (!STL.shared.shouldSkipDirect(url)) {
      try {
        var text = await STL.shared.fetchTextWithTimeout(url, ms);
        var parsed = null;
        try { parsed = JSON.parse(text); } catch (e0) { parsed = null; }
        if (parsed && typeof parsed === 'object') {
          return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error('non-JSON body');
      } catch (e) {
        directErr = e;
        var isAbort = e && e.name === 'AbortError';
        var isTypeError = (typeof TypeError !== 'undefined' && e instanceof TypeError) ||
          (e && e.name === 'TypeError');
        var isBadBody = e && e.message === 'non-JSON body';
        var isRetryableStatus = false;
        if (e && typeof e.message === 'string') {
          var m = e.message.match(/^HTTP (\d+)/);
          if (m) {
            var st = parseInt(m[1], 10);
            isRetryableStatus = (st === 429 || (st >= 500 && st <= 599));
          }
        }
        if (!isAbort && !isTypeError && !isBadBody && !isRetryableStatus) throw e;
      }
    }
    var now = Date.now();
    var activeProxies = STL.shared.PROXIES.filter(function(p) {
      return !(STL.shared._deadProxyUntil[p] && now < STL.shared._deadProxyUntil[p]);
    });
    if (!activeProxies.length) {
      throw directErr || new Error('CORS proxies unavailable');
    }
    var proxyMs = Math.min(ms, 4500);
    for (var round = 0; round < maxRounds; round++) {
      if (round > 0) await STL.shared.jitterSleep(250, 350);
      var alive = activeProxies.filter(function(p) {
        return !(STL.shared._deadProxyUntil[p] && Date.now() < STL.shared._deadProxyUntil[p]);
      });
      if (!alive.length) break;
      try {
        return await new Promise(function(resolve, reject) {
          var pending = alive.length;
          var lastErr = null;
          var settled = false;
          var fail = function(p, e) {
            var msg = (e && e.message) || '';
            if (/^HTTP (401|403)\b/.test(msg) || (e && e.name === 'AbortError')) {
              STL.shared._deadProxyUntil[p] = Date.now() + 5 * 60000;
            }
            lastErr = e;
            if (--pending === 0 && !settled) reject(lastErr);
          };
          alive.forEach(function(p) {
            var pu = p + encodeURIComponent(url);
            STL.shared.fetchTextWithTimeout(pu, proxyMs).then(function(bodyText) {
              if (settled) return;
              var obj = null;
              try { obj = JSON.parse(bodyText); } catch (e0) { obj = null; }
              if (obj && typeof obj === 'object' && !/^api_key_required$/i.test(String(obj.error || ''))) {
                settled = true;
                resolve(new Response(bodyText, { status: 200, headers: { 'Content-Type': 'application/json' } }));
              } else {
                if (obj && /^api_key_required$/i.test(String(obj.error || ''))) {
                  STL.shared._deadProxyUntil[p] = Date.now() + 10 * 60000;
                }
                fail(p, new Error('non-JSON body'));
              }
            }, function(err) { fail(p, err); });
          });
        });
      } catch (e2) {
        if (!directErr) directErr = e2;
      }
    }
    throw directErr || new Error('network error');
  },

  _mlsMatchesInFlight: null,

  fetchMlsMatches: async function() {
    var seasonId = (STL.config && STL.config.MLS_SEASON_ID) || STL.shared.MLS_SEASON_ID;
    var compId = (STL.config && STL.config.MLS_COMPETITION_ID) || STL.shared.MLS_COMPETITION_ID;
    var url = 'https://stats-api.mlssoccer.com/matches/seasons/' + seasonId +
      '?competition_id=' + compId +
      '&match_date%5Bgte%5D=2026-02-01&match_date%5Blte%5D=2026-12-31' +
      '&per_page=1000&sort=planned_kickoff_time%3Aasc';
    var cacheKey = 'mls_cache_' + btoa(url);
    var cached = STL.shared.readCache(cacheKey);
    if (cached) return cached;
    if (STL.shared._mlsMatchesInFlight) return STL.shared._mlsMatchesInFlight;
    STL.shared._mlsMatchesInFlight = (async function() {
      try {
        var resp = await STL.shared.fetchResponseWithFallback(url);
        if (!resp.ok) return [];
        var data = await resp.json();
        var matches = (data && data.schedule) || [];
        STL.shared.writeCache(cacheKey, matches, 6 * 3600000);
        return matches;
      } catch (e) {
        return [];
      } finally {
        STL.shared._mlsMatchesInFlight = null;
      }
    })();
    return STL.shared._mlsMatchesInFlight;
  },

  /* St. Louis Ambush (MASL) unified data loader.
     DigitalShift (https://web.api.digitalshift.ca) sends Access-Control-Allow-Origin: *
     on login, filters, standings, schedule, boxscore, team stats, roster, and articles,
     so static hosts like GitHub Pages load live data directly in the browser with zero
     backend server and zero CORS proxies. When running on our Express server, /api/ambush
     is tried first; data/ambush.json serves as an offline/static fallback. */
  _ambushMem: null,
  _ambushTicket: null,
  _ambushFilters: null,
  _ambushInFlight: {},

  _ambushConfig: {
    apiBase: 'https://web.api.digitalshift.ca',
    clientServiceId: 'f6f8a8f7-869b-457d-b9fb-14cc859f6e4d',
    teamId: 680522,
    leagueId: 192,
    defaultSeasonId: 10904,
    defaultDivisionId: 50066,
    defaultSeasonName: '2026-2027'
  },

  _ambushAbbr: function(fullName, shortName) {
    var low = String(fullName || '').toLowerCase();
    var slow = String(shortName || '').toLowerCase();
    if (low.indexOf('ambush') !== -1 || slow.indexOf('ambush') !== -1) return 'STL';
    var map = {
      comets: 'KC', blast: 'BAL', wave: 'MKE', sockers: 'SD', sidekicks: 'DAL',
      tropics: 'FLA', utopia: 'UT', outlaws: 'TEX', savage: 'CUU', stratus: 'STR',
      stars: 'TAC', empire: 'EMP', strykers: 'EMP', heat: 'HAR', utica: 'UCFC',
      city: 'UCFC', flash: 'MON', spirits: 'SPI'
    };
    for (var k in map) {
      if (slow.indexOf(k) !== -1 || low.indexOf(k) !== -1) return map[k];
    }
    var words = String(shortName || fullName || '').trim().split(/\s+/).filter(Boolean);
    return words.length ? words[0].slice(0, 3).toUpperCase() : 'OPP';
  },

  _ambushCleanText: function(elOrStr) {
    var s = typeof elOrStr === 'string' ? elOrStr : (elOrStr ? elOrStr.textContent : '');
    return String(s || '').replace(/\u2010/g, '-').replace(/\s+/g, ' ').trim();
  },

  _ambushParseInt: function(v, def) {
    var s = String(v == null ? '' : v).replace(/[^0-9\-]/g, '');
    var n = parseInt(s, 10);
    return isNaN(n) ? (def || 0) : n;
  },

  _ambushParseHtml: function(htmlStr) {
    return new DOMParser().parseFromString(htmlStr || '', 'text/html');
  },

  _ambushLogin: async function() {
    var now = Date.now();
    if (STL.shared._ambushTicket && now < STL.shared._ambushTicket.exp) {
      return STL.shared._ambushTicket.hash;
    }
    try {
      var saved = JSON.parse(sessionStorage.getItem('stl_ds_ticket_v1'));
      if (saved && saved.hash && now < saved.exp) {
        STL.shared._ambushTicket = saved;
        return saved.hash;
      }
    } catch (e) {}
    var cfg = STL.shared._ambushConfig;
    var resp = await STL.shared.fetchWithTimeout(cfg.apiBase + '/login', 8000, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ client_service_id: cfg.clientServiceId })
    });
    if (!resp.ok) throw new Error('DigitalShift login HTTP ' + resp.status);
    var data = await resp.json();
    var hash = data && data.ticket && data.ticket.hash;
    if (!hash) throw new Error('DigitalShift login returned no ticket');
    var entry = { hash: hash, exp: now + 25 * 60000 };
    STL.shared._ambushTicket = entry;
    try { sessionStorage.setItem('stl_ds_ticket_v1', JSON.stringify(entry)); } catch (e) {}
    return hash;
  },

  _ambushDsGet: async function(path, ticket, timeoutMs) {
    var cfg = STL.shared._ambushConfig;
    var url = cfg.apiBase + '/' + String(path || '').replace(/^\/+/, '');
    var resp = await STL.shared.fetchWithTimeout(url, timeoutMs || 10000, {
      headers: { 'Authorization': 'ticket="' + ticket + '"', 'Accept': 'application/json' }
    });
    if (resp.status === 401) {
      STL.shared._ambushTicket = null;
      try { sessionStorage.removeItem('stl_ds_ticket_v1'); } catch (e) {}
      var fresh = await STL.shared._ambushLogin();
      resp = await STL.shared.fetchWithTimeout(url, timeoutMs || 10000, {
        headers: { 'Authorization': 'ticket="' + fresh + '"', 'Accept': 'application/json' }
      });
    }
    if (!resp.ok) throw new Error('DigitalShift HTTP ' + resp.status);
    return resp.json();
  },

  _ambushGetFilters: async function(ticket) {
    var cfg = STL.shared._ambushConfig;
    if (STL.shared._ambushFilters) return STL.shared._ambushFilters;
    var cached = STL.shared.readCache('stl_ds_filters_v1');
    if (cached && cached.seasonId) {
      STL.shared._ambushFilters = cached;
      return cached;
    }
    try {
      var f = await STL.shared._ambushDsGet('partials/stats/filters?type=team&id=' + cfg.teamId, ticket, 8000);
      var sInfo = (f && f.season) || {};
      var dInfo = (f && f.division) || {};
      var seasonId = sInfo.selected_id || cfg.defaultSeasonId;
      var divisionId = dInfo.selected_id || cfg.defaultDivisionId;
      var seasonName = cfg.defaultSeasonName;
      var opts = sInfo.options || [];
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].id === seasonId && opts[i].name) { seasonName = opts[i].name; break; }
      }
      var res = { seasonId: seasonId, divisionId: divisionId, seasonName: seasonName };
      STL.shared._ambushFilters = res;
      STL.shared.writeCache('stl_ds_filters_v1', res, 6 * 3600000);
      return res;
    } catch (e) {
      return { seasonId: cfg.defaultSeasonId, divisionId: cfg.defaultDivisionId, seasonName: cfg.defaultSeasonName };
    }
  },

  _ambushParseStandings: function(htmlStr) {
    var cfg = STL.shared._ambushConfig;
    var clean = STL.shared._ambushCleanText;
    var pi = STL.shared._ambushParseInt;
    var doc = STL.shared._ambushParseHtml(htmlStr);
    var tbl = doc.querySelector('table');
    if (!tbl) return { standings: [], ambushStanding: null };
    var trs = Array.from(tbl.querySelectorAll('tr'));
    if (trs.length < 2) return { standings: [], ambushStanding: null };
    var hdrs = Array.from(trs[0].querySelectorAll('th,td')).map(function(c) { return clean(c).toLowerCase(); });
    var col = function(names) {
      for (var i = 0; i < names.length; i++) {
        var idx = hdrs.indexOf(names[i]);
        if (idx !== -1) return idx;
      }
      return -1;
    };
    var iRk = col(['rk', '#']), iTeam = col(['team']), iGp = col(['gp']), iW = col(['w']),
        iL = col(['l']), iOt = col(['ot', 'otl']), iPts = col(['pts']), iRw = col(['rw']),
        iGf = col(['gf']), iGa = col(['ga']), iDiff = col(['diff']),
        iHome = col(['home']), iAway = col(['away']), iStrk = col(['streak', 'strk']);
    var entries = [], ambushRow = null;
    for (var r = 1; r < trs.length; r++) {
      var cells = Array.from(trs[r].querySelectorAll('td,th'));
      if (cells.length < 6) continue;
      var teamCell = cells[iTeam >= 0 ? iTeam : 1];
      var teamHtml = teamCell ? teamCell.innerHTML : '';
      var tidM = teamHtml.match(/\/team\/(\d+)/);
      var tid = tidM ? parseInt(tidM[1], 10) : null;
      var imgEl = teamCell ? teamCell.querySelector('img') : null;
      var logo = imgEl ? (imgEl.getAttribute('src') || '') : '';
      var spans = teamCell ? Array.from(teamCell.querySelectorAll('span')).map(clean).filter(function(t) {
        return t && ['x', 'y', 'z', 'o', 'w'].indexOf(t.toLowerCase()) === -1;
      }) : [];
      var rawTxt = clean(teamCell);
      var clinchM = rawTxt.match(/^([xyzo])\s+/);
      var clinch = clinchM ? clinchM[1] : '';
      if (clinch) rawTxt = rawTxt.slice(clinch.length).trim();
      var fullName = spans[0] || rawTxt;
      var shortName = spans[1] || (fullName.split(/\s+/).pop() || fullName);
      if (fullName.slice(-shortName.length - 1) === ' ' + shortName && fullName.indexOf(shortName) !== fullName.lastIndexOf(shortName)) {
        fullName = fullName.slice(0, -shortName.length).trim();
      }
      var cVal = function(i) { return (i >= 0 && cells[i]) ? clean(cells[i]) : ''; };
      var gf = pi(cVal(iGf), 0), ga = pi(cVal(iGa), 0);
      var row = {
        rank: iRk >= 0 ? pi(cVal(iRk), entries.length + 1) : entries.length + 1,
        teamId: tid,
        name: fullName,
        shortName: shortName,
        abbr: STL.shared._ambushAbbr(fullName, shortName),
        logo: logo,
        clinched: clinch,
        gp: pi(cVal(iGp), 0),
        wins: pi(cVal(iW), 0),
        losses: pi(cVal(iL), 0),
        otl: pi(cVal(iOt), 0),
        points: pi(cVal(iPts), 0),
        rw: pi(cVal(iRw), 0),
        gf: gf,
        ga: ga,
        diff: iDiff >= 0 ? cVal(iDiff) : String(gf - ga),
        home: cVal(iHome).replace(/\s*-\s*/g, '-'),
        away: cVal(iAway).replace(/\s*-\s*/g, '-'),
        streak: cVal(iStrk).replace(/\s+/g, '')
      };
      entries.push(row);
      if (tid === cfg.teamId || fullName.toLowerCase().indexOf('ambush') !== -1) ambushRow = row;
    }
    return { standings: entries, ambushStanding: ambushRow };
  },

  _ambushParseSchedule: function(htmlStr) {
    var cfg = STL.shared._ambushConfig;
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var rawGames = [];
    try {
      var doc = STL.shared._ambushParseHtml(htmlStr);
      var el = doc.querySelector('[ng-init*="ctrl.schedule="]');
      if (el) {
        var attr = el.getAttribute('ng-init') || '';
        var idx = attr.indexOf('ctrl.schedule=');
        if (idx !== -1) {
          var js = attr.slice(idx + 'ctrl.schedule='.length).trim();
          if (js.slice(-1) === ';') js = js.slice(0, -1).trim();
          rawGames = JSON.parse(js);
        }
      }
    } catch (e) {}
    if (!Array.isArray(rawGames)) rawGames = [];

    var games = rawGames.map(function(g) {
      var isHome = parseInt(g.home_team_id, 10) === cfg.teamId;
      var oppId = isHome ? g.away_team_id : g.home_team_id;
      var oppName = isHome ? g.away_team : g.home_team;
      var oppShort = isHome ? g.away_team_short : g.home_team_short;
      var oppLogos = (isHome ? g.away_team_logo_url : g.home_team_logo_url) || {};
      var ourLogos = (isHome ? g.home_team_logo_url : g.away_team_logo_url) || {};
      var ourScore = isHome ? g.home_score : g.away_score;
      var oppScore = isHome ? g.away_score : g.home_score;
      var ourShots = isHome ? g.home_shots : g.away_shots;
      var oppShots = isHome ? g.away_shots : g.home_shots;
      var status = String(g.status || '').trim();
      var stLow = status.toLowerCase();
      var isFinal = stLow.indexOf('final') === 0;
      var isNotStarted = (stLow === 'not started' || stLow === 'scheduled' || stLow === 'pregame' || stLow === '');
      var isLive = !isFinal && !isNotStarted && !/postpon|cancel|suspend/i.test(status);
      var res = null, cls = '';
      if (isFinal && ourScore != null && oppScore != null) {
        if (ourScore > oppScore) { res = 'W'; cls = 'win'; }
        else if (ourScore < oppScore) { res = (g.overtime || g.shootout) ? 'OTL' : 'L'; cls = 'loss'; }
        else { res = 'D'; cls = 'draw'; }
      }
      var datePart = String(g.date || '');
      var dateLabel = '';
      var dm = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (dm) dateLabel = months[parseInt(dm[2], 10) - 1] + ' ' + parseInt(dm[3], 10);
      var oppAbbr = STL.shared._ambushAbbr(oppName, oppShort);
      var vs = isHome ? 'vs' : '@';
      var text = '';
      if (isFinal && res) {
        var otTag = g.shootout ? ' SO' : (g.overtime ? ' OT' : '');
        text = res + ' ' + ourScore + '-' + oppScore + otTag + ' ' + vs + ' ' + (oppName || oppAbbr) + (dateLabel ? ' \u00B7 ' + dateLabel : '');
      }
      return {
        gameId: g.game_id,
        date: g.date,
        time: g.time,
        datetimeTz: g.datetime_tz,
        status: status,
        isFinal: isFinal,
        isLive: isLive,
        isHome: isHome,
        gameType: g.game_type || 'Regular Season',
        overtime: !!g.overtime,
        shootout: !!g.shootout,
        ourTeamId: cfg.teamId,
        ourName: isHome ? g.home_team : g.away_team,
        ourShort: 'Ambush',
        ourAbbr: 'STL',
        ourLogo: ourLogos['100'] || ourLogos.full || '',
        oppId: oppId,
        oppName: oppName || '',
        oppShort: oppShort || '',
        oppAbbr: oppAbbr,
        oppLogo: oppLogos['100'] || oppLogos.full || '',
        ourScore: ourScore,
        oppScore: oppScore,
        ourShots: ourShots,
        oppShots: oppShots,
        homeTeam: g.home_team,
        homeAbbr: STL.shared._ambushAbbr(g.home_team, g.home_team_short),
        homeScore: g.home_score,
        awayTeam: g.away_team,
        awayAbbr: STL.shared._ambushAbbr(g.away_team, g.away_team_short),
        awayScore: g.away_score,
        venue: g.facility_short || g.facility || '',
        watchUrl: g.watch_live_url || '',
        ticketsUrl: g.tickets_url || '',
        attendance: g.attendance,
        result: res,
        cls: cls,
        text: text
      };
    });

    games.sort(function(a, b) {
      return String(a.datetimeTz || a.date || '').localeCompare(String(b.datetimeTz || b.date || ''));
    });

    var liveGame = games.find(function(g) { return g.isLive; }) || null;
    var finals = games.filter(function(g) { return g.isFinal; });
    var lastGame = finals.length ? finals[finals.length - 1] : null;
    var nowMs = Date.now();
    var todayIso = new Date().toISOString().slice(0, 10);
    var upcoming = games.filter(function(g) {
      if (g.isFinal || g.isLive) return false;
      if (g.datetimeTz) {
        var ms = Date.parse(g.datetimeTz);
        if (isFinite(ms)) return ms >= nowMs;
      }
      return String(g.date || '') >= todayIso;
    });
    return {
      liveGame: liveGame,
      lastGame: lastGame,
      nextGame: upcoming[0] || null,
      upcomingGames: upcoming.slice(0, 5),
      allGames: games,
      gamesTotal: games.length,
      gamesRemaining: upcoming.length
    };
  },

  _ambushParseBoxScore: function(htmlStr, game) {
    if (!htmlStr || !game) return null;
    var cfg = STL.shared._ambushConfig;
    var clean = STL.shared._ambushCleanText;
    var doc = STL.shared._ambushParseHtml(htmlStr);
    var tables = Array.from(doc.querySelectorAll('table'));
    if (!tables.length) return null;
    var stlIsHome = !!game.isHome;
    var awayId = stlIsHome ? String(game.oppId || 'opp') : String(cfg.teamId);
    var homeId = stlIsHome ? String(cfg.teamId) : String(game.oppId || 'opp');
    var parts = [], shotsTeamStats = [], scoring = [];
    var attendance = game.attendance;
    var seenScore = false, seenShots = false, seenGoals = false;

    tables.forEach(function(tbl) {
      var rows = Array.from(tbl.querySelectorAll('tr')).map(function(tr) {
        return Array.from(tr.querySelectorAll('th,td')).map(clean);
      }).filter(function(r) { return r.length > 0; });
      if (!rows.length) return;
      var hdrs = rows[0];
      var hlow = hdrs.map(function(h) { return h.toLowerCase(); });

      if (hdrs.length >= 5 && hlow[0] === 'team' && (hlow.indexOf('1st') !== -1 || hlow.indexOf('q1') !== -1) && rows.length >= 3) {
        var r1 = rows[1], r2 = rows[2];
        var r1Away = (r1[0].toLowerCase() === String(game.awayTeam || '').toLowerCase()) ||
          (r1[0].toLowerCase().indexOf('ambush') === -1 && stlIsHome);
        var awayR = r1Away ? r1 : r2;
        var homeR = r1Away ? r2 : r1;
        if (!seenScore) {
          seenScore = true;
          for (var i = 1; i < hdrs.length; i++) {
            var lbl = hdrs[i];
            if (/^(T|TOT|TOTAL|FINAL)$/i.test(lbl)) lbl = 'T';
            parts.push({ label: lbl, away: awayR[i] || '0', home: homeR[i] || '0' });
          }
          return;
        }
        if (!seenShots) {
          seenShots = true;
          shotsTeamStats = [
            { abbr: game.awayAbbr, ours: !stlIsHome, label: 'Shots', value: awayR[awayR.length - 1] || '0' },
            { abbr: game.homeAbbr, ours: stlIsHome, label: 'Shots', value: homeR[homeR.length - 1] || '0' }
          ];
          return;
        }
      }

      if (!seenGoals && hlow.indexOf('period') !== -1 && hlow.indexOf('scorer (assists)') !== -1) {
        seenGoals = true;
        var iPer = hlow.indexOf('period');
        var iTime = hlow.indexOf('time') !== -1 ? hlow.indexOf('time') : 1;
        var iStr = hlow.indexOf('strength');
        var iTm = hlow.indexOf('team');
        var iSc = hlow.indexOf('scorer (assists)');
        for (var j = 1; j < rows.length; j++) {
          var vals = rows[j];
          if (vals.length <= iSc) continue;
          var tname = iTm >= 0 ? vals[iTm] : '';
          var str = iStr >= 0 ? vals[iStr] : '';
          var scorer = vals[iSc].replace(/#\d+\s*/g, '').replace(/\s+\)/g, ')').replace(/\s+/g, ' ').trim();
          if (str && str.toUpperCase() !== 'EV') scorer += ' [' + str.toUpperCase() + ']';
          var ours = tname.toLowerCase().indexOf('ambush') !== -1;
          scoring.push({
            period: vals[iPer],
            clock: vals[iTime],
            text: scorer,
            abbr: ours ? 'STL' : STL.shared._ambushAbbr(tname),
            ours: ours
          });
        }
        return;
      }

      if (hdrs.length === 1 && hlow[0] === 'attendance' && rows.length >= 2 && rows[1][0]) {
        attendance = rows[1][0];
      }
    });

    if (!shotsTeamStats.length && game.awayScore != null) {
      var awaySh = stlIsHome ? game.oppShots : game.ourShots;
      var homeSh = stlIsHome ? game.ourShots : game.oppShots;
      if (awaySh || homeSh) {
        shotsTeamStats = [
          { abbr: game.awayAbbr, ours: !stlIsHome, label: 'Shots', value: String(awaySh || 0) },
          { abbr: game.homeAbbr, ours: stlIsHome, label: 'Shots', value: String(homeSh || 0) }
        ];
      }
    }
    if (attendance) {
      scoring.push({
        period: 'Game Info',
        clock: 'Arena',
        text: [game.venue || 'The Family Arena', 'Att. ' + attendance].filter(Boolean).join(' \u00B7 '),
        abbr: '',
        ours: false
      });
    }
    return {
      eventId: 'masl-' + String(game.gameId),
      isLive: !!game.isLive,
      header: {
        away: { id: awayId, abbr: game.awayAbbr, name: game.awayTeam, score: String(game.awayScore != null ? game.awayScore : 0) },
        home: { id: homeId, abbr: game.homeAbbr, name: game.homeTeam, score: String(game.homeScore != null ? game.homeScore : 0) }
      },
      parts: parts,
      teamStats: shotsTeamStats,
      scoring: scoring
    };
  },

  _ambushParseTeamStats: function(htmlStr) {
    var clean = STL.shared._ambushCleanText;
    var pi = STL.shared._ambushParseInt;
    var doc = STL.shared._ambushParseHtml(htmlStr);
    var dl = {};
    var dts = Array.from(doc.querySelectorAll('dt'));
    dts.forEach(function(dt) {
      var dd = dt.nextElementSibling;
      if (dd && dd.tagName === 'DD') {
        var k = clean(dt);
        if (k) dl[k] = clean(dd).replace(/\s+/g, '');
      }
    });
    var skaters = [], goalies = [];
    var seenSk = false, seenGk = false;
    Array.from(doc.querySelectorAll('table')).forEach(function(tbl) {
      var rows = Array.from(tbl.querySelectorAll('tr')).map(function(tr) {
        return Array.from(tr.querySelectorAll('th,td')).map(clean);
      }).filter(function(r) { return r.length > 0; });
      if (rows.length < 2) return;
      var hlow = rows[0].map(function(h) { return h.toLowerCase(); });
      var idx = {};
      hlow.forEach(function(h, i) { idx[h] = i; });
      if (!seenSk && idx.pts != null && idx.g != null && idx.a != null && idx.name != null) {
        seenSk = true;
        for (var i = 1; i < rows.length; i++) {
          var v = rows[i];
          if (v.length < 6) continue;
          var name = String(v[idx.name] || '').replace(/\s*#\d+$/, '').trim();
          if (!name) continue;
          skaters.push({
            number: idx['#'] != null ? v[idx['#']] : '',
            name: name,
            pos: idx.pos != null ? v[idx.pos] : '',
            gp: idx.gp != null ? pi(v[idx.gp], 0) : 0,
            g: pi(v[idx.g], 0),
            a: pi(v[idx.a], 0),
            pts: pi(v[idx.pts], 0),
            ppga: idx.ppga != null ? v[idx.ppga] : '0.0',
            pim: idx.pim != null ? pi(v[idx.pim], 0) : 0,
            gwg: idx.gwg != null ? pi(v[idx.gwg], 0) : 0,
            sPct: idx['s%'] != null ? v[idx['s%']] : '.000',
            ppg: idx.ppg != null ? pi(v[idx.ppg], 0) : 0,
            shg: idx.shg != null ? pi(v[idx.shg], 0) : 0,
            shots: idx.sh != null ? pi(v[idx.sh], 0) : 0,
            bs: idx.bs != null ? pi(v[idx.bs], 0) : 0
          });
        }
      } else if (!seenGk && idx.gaa != null && idx['sv%'] != null && idx.name != null) {
        seenGk = true;
        for (var j = 1; j < rows.length; j++) {
          var g = rows[j];
          if (g.length < 10) continue;
          var gname = String(g[idx.name] || '').replace(/\s*#\d+$/, '').trim();
          if (!gname) continue;
          goalies.push({
            number: idx['#'] != null ? g[idx['#']] : '',
            name: gname,
            gp: idx.gp != null ? pi(g[idx.gp], 0) : 0,
            gs: idx.gs != null ? pi(g[idx.gs], 0) : 0,
            w: idx.w != null ? pi(g[idx.w], 0) : 0,
            l: idx.l != null ? pi(g[idx.l], 0) : 0,
            otl: idx.otl != null ? pi(g[idx.otl], 0) : 0,
            sa: idx.sa != null ? pi(g[idx.sa], 0) : 0,
            ga: idx.ga != null ? pi(g[idx.ga], 0) : 0,
            gaa: g[idx.gaa] || '0.00',
            sv: idx.sv != null ? pi(g[idx.sv], 0) : 0,
            svPct: g[idx['sv%']] || '.000',
            mp: idx.mp != null ? g[idx.mp] : '00:00'
          });
        }
      }
    });
    return {
      summary: {
        streak: dl['Streak'] || '',
        goalsForAvg: dl['Goals For Average'] || '',
        goalDiff: dl['Goal Differential'] || '',
        ppPct: dl['Power Play %'] || '',
        pkPct: dl['Penalty Kill %'] || ''
      },
      skaters: skaters,
      goalies: goalies
    };
  },

  _ambushParseRoster: function(htmlStr) {
    var clean = STL.shared._ambushCleanText;
    var doc = STL.shared._ambushParseHtml(htmlStr);
    var photos = {};
    Array.from(doc.querySelectorAll('li.col')).forEach(function(li) {
      var img = li.querySelector('img');
      var link = li.querySelector('a[href*="/bio"]');
      if (img && link) {
        var nm = clean(link).toLowerCase();
        var src = img.getAttribute('src');
        if (nm && src) photos[nm] = src;
      }
    });
    var players = [], seen = {};
    var parseHt = function(s) {
      var m = String(s || '').match(/(\d+)\s*'\s*(\d+)/);
      return m ? parseInt(m[1], 10) * 12 + parseInt(m[2], 10) : null;
    };
    var parseWt = function(s) {
      var m = String(s || '').match(/(\d+(?:\.\d+)?)/);
      return m ? Math.round(parseFloat(m[1])) : null;
    };
    var parseBday = function(s) {
      var d = new Date(s);
      if (!s || isNaN(d.getTime())) return { iso: null, age: null };
      var y = d.getFullYear(), mo = d.getMonth() + 1, dy = d.getDate();
      var iso = y + '-' + String(mo).padStart(2, '0') + '-' + String(dy).padStart(2, '0');
      var now = new Date();
      var age = now.getFullYear() - y;
      if ((now.getMonth() + 1 < mo) || (now.getMonth() + 1 === mo && now.getDate() < dy)) age--;
      return { iso: iso, age: age };
    };
    var tables = Array.from(doc.querySelectorAll('table'));
    for (var t = 0; t < tables.length; t++) {
      var rows = Array.from(tables[t].querySelectorAll('tr')).map(function(tr) {
        return Array.from(tr.querySelectorAll('th,td')).map(clean);
      }).filter(function(r) { return r.length > 0; });
      if (rows.length < 2) continue;
      var hlow = rows[0].map(function(h) { return h.toLowerCase(); });
      if (hlow.indexOf('name') === -1 || hlow.indexOf('pos') === -1) continue;
      var idx = {};
      hlow.forEach(function(h, i) { idx[h] = i; });
      for (var i = 1; i < rows.length; i++) {
        var v = rows[i];
        if (v.length < 5) continue;
        var name = String(v[idx.name] || '').trim();
        if (!name || seen[name.toLowerCase()]) continue;
        seen[name.toLowerCase()] = true;
        var ht = idx.height != null ? v[idx.height] : '';
        var wt = idx.weight != null ? v[idx.weight] : '';
        var bd = parseBday(idx.birthdate != null ? v[idx.birthdate] : '');
        players.push({
          number: idx['#'] != null ? v[idx['#']] : '',
          name: name,
          pos: String(idx.pos != null ? v[idx.pos] : '').toUpperCase(),
          height: ht,
          htIn: parseHt(ht),
          weight: wt,
          wtLb: parseWt(wt),
          birthdate: bd.iso,
          age: bd.age,
          hometown: idx['home town'] != null ? v[idx['home town']] : '',
          photo: photos[name.toLowerCase()] || ''
        });
      }
      if (players.length) break;
    }
    return players;
  },

  _ambushParseArticles: function(respData) {
    var list = (respData && Array.isArray(respData.articles)) ? respData.articles : [];
    return list.map(function(a) {
      var p = String(a.path || '').replace(/^\/+/, '');
      var link = p ? ('https://www.stlambush.com/' + p) : 'https://www.stlambush.com/news';
      var sm = a.slider_media || {};
      var urls = sm.urls || {};
      var img = urls.list || urls['480'] || urls['600'] || sm.url || null;
      return {
        headline: a.name || '',
        link: link,
        published: a.published_at || a.created_at || '',
        img: img,
        description: a.summary || ''
      };
    }).filter(function(x) { return !!x.headline; });
  },

  fetchAmbush: async function(opts) {
    opts = opts || {};
    var need = Array.isArray(opts.need) && opts.need.length
      ? opts.need.slice()
      : ['standings', 'schedule', 'boxscore', 'stats'];
    if (need.indexOf('boxscore') !== -1 && need.indexOf('schedule') === -1) need.push('schedule');

    var now = Date.now();
    var mem = STL.shared._ambushMem;
    var hasAll = function(obj) {
      if (!obj || !obj._parts) return false;
      for (var i = 0; i < need.length; i++) {
        if (!obj._parts[need[i]]) return false;
      }
      return true;
    };
    if (!opts.force && mem && hasAll(mem)) {
      var ttl = mem.liveGame ? 60000 : 5 * 60000;
      if (now - mem._at < ttl) return mem;
    }

    var key = need.slice().sort().join(',');
    if (STL.shared._ambushInFlight[key]) return STL.shared._ambushInFlight[key];

    STL.shared._ambushInFlight[key] = (async function() {
      var cfg = STL.shared._ambushConfig;
      var isStaticHost = typeof location !== 'undefined' &&
        (/\.github\.io$/i.test(location.hostname) || location.protocol === 'file:');

      // Tier 1: Express backend /api/ambush when available (non-GitHub Pages)
      if (!isStaticHost) {
        try {
          var apiUrl = '/api/ambush' + (opts.force ? '?refresh=1' : '');
          var apiResp = await STL.shared.fetchWithTimeout(apiUrl, 6000, { cache: 'no-store' });
          if (apiResp && apiResp.ok) {
            var apiData = await apiResp.json();
            if (apiData && (apiData.ambushStanding || Array.isArray(apiData.standings))) {
              apiData._at = Date.now();
              apiData._parts = { standings: true, schedule: true, boxscore: true, stats: true, roster: true, news: true };
              STL.shared._ambushMem = apiData;
              return apiData;
            }
          }
        } catch (e) {}
      }

      // Tier 2: Direct live browser fetch from DigitalShift (Access-Control-Allow-Origin: *)
      try {
        var ticket = await STL.shared._ambushLogin();
        var needsFilters = need.indexOf('standings') !== -1 || need.indexOf('schedule') !== -1;
        var flt = needsFilters
          ? await STL.shared._ambushGetFilters(ticket)
          : { seasonId: cfg.defaultSeasonId, divisionId: cfg.defaultDivisionId, seasonName: cfg.defaultSeasonName };

        var out = Object.assign({}, STL.shared._ambushMem || {
          teamId: cfg.teamId,
          leagueId: cfg.leagueId,
          seasonId: flt.seasonId,
          divisionId: flt.divisionId,
          seasonName: flt.seasonName
        });
        out.seasonId = flt.seasonId;
        out.divisionId = flt.divisionId;
        out.seasonName = flt.seasonName;
        out._parts = Object.assign({}, (STL.shared._ambushMem && STL.shared._ambushMem._parts) || {});

        var tasks = [];
        if (need.indexOf('standings') !== -1) {
          tasks.push(
            STL.shared._ambushDsGet(
              'partials/stats/standings/table?league_id=' + cfg.leagueId + '&season_id=' + flt.seasonId + '&division_id=' + flt.divisionId,
              ticket
            ).then(function(r) {
              var parsed = STL.shared._ambushParseStandings(r && r.content);
              out.standings = parsed.standings;
              out.ambushStanding = parsed.ambushStanding;
              out._parts.standings = true;
            })
          );
        }
        if (need.indexOf('schedule') !== -1) {
          tasks.push(
            STL.shared._ambushDsGet(
              'partials/stats/schedule/table?team_id=' + cfg.teamId + '&season_id=' + flt.seasonId + '&all=1',
              ticket
            ).then(async function(r) {
              var s = STL.shared._ambushParseSchedule(r && r.content);
              out.liveGame = s.liveGame;
              out.lastGame = s.lastGame;
              out.nextGame = s.nextGame;
              out.upcomingGames = s.upcomingGames;
              out.schedule = s.allGames || s.upcomingGames;
              out.gamesTotal = s.gamesTotal;
              out.gamesRemaining = s.gamesRemaining;
              out._parts.schedule = true;
              if (need.indexOf('boxscore') !== -1) {
                var target = s.liveGame || s.lastGame;
                if (target && target.gameId) {
                  try {
                    var br = await STL.shared._ambushDsGet('partials/stats/game/boxscore?game_id=' + target.gameId, ticket);
                    var bs = STL.shared._ambushParseBoxScore(br && br.content, target);
                    if (bs) target.boxScore = bs;
                  } catch (eb) {}
                }
                out._parts.boxscore = true;
              }
            })
          );
        }
        if (need.indexOf('stats') !== -1) {
          tasks.push(
            STL.shared._ambushDsGet('partials/stats/team/stats?team_id=' + cfg.teamId, ticket).then(function(r) {
              out.teamStats = STL.shared._ambushParseTeamStats(r && r.content);
              out._parts.stats = true;
            })
          );
        }
        if (need.indexOf('roster') !== -1) {
          tasks.push(
            STL.shared._ambushDsGet('partials/stats/team/roster?team_id=' + cfg.teamId, ticket).then(function(r) {
              out.roster = STL.shared._ambushParseRoster(r && r.content);
              out._parts.roster = true;
            })
          );
        }
        if (need.indexOf('news') !== -1) {
          tasks.push(
            STL.shared._ambushDsGet('articles?limit=15', ticket).then(function(r) {
              out.news = STL.shared._ambushParseArticles(r);
              out._parts.news = true;
            })
          );
        }

        await Promise.all(tasks);
        out.generated_at = new Date().toISOString();
        out._at = Date.now();
        STL.shared._ambushMem = out;
        return out;
      } catch (eLive) {
        // Tier 3: Same-origin static snapshot fallback
        var resp = await STL.shared.fetchWithTimeout('data/ambush.json', 5000, { cache: 'no-store' });
        if (!resp || !resp.ok) throw eLive;
        var staticData = await resp.json();
        staticData._at = Date.now();
        staticData._parts = { standings: true, schedule: true, boxscore: true, stats: true, roster: true, news: true };
        STL.shared._ambushMem = staticData;
        return staticData;
      }
    })();

    try {
      return await STL.shared._ambushInFlight[key];
    } finally {
      delete STL.shared._ambushInFlight[key];
    }
  }
};
