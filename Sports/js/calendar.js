window.STL = window.STL || {};

(function() {
  var MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  var SHORT_TAG = {
    cardinals: 'STL',
    blues: 'BLU',
    'city-sc': 'CTY',
    'city-academy': 'ACD',
    battlehawks: 'BH',
    ambush: 'AMB',
    'gateway-gold': 'GG',
    steelers: 'PIT',
    bayern: 'FCB',
    forest: 'NFO',
    grampus: 'NAG',
    kholood: 'KHO',
    usmnt: 'USA',
    germany: 'GER',
    cougars: 'MBB',
    'cougars-soccer': 'MSOC',
    'cougars-hockey': 'ACH',
    dinos: 'NC',
    rakuten: 'RAK'
  };

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toLocalIso(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseIsoDateLocal(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10), 12, 0, 0);
  }

  function formatMonthKey(y, m0) {
    return y + '-' + pad2(m0 + 1);
  }

  function parseMonthKey(key) {
    var p = String(key || '').split('-');
    return { y: parseInt(p[0], 10), m: parseInt(p[1], 10) - 1 };
  }

  function formatMonthLabel(y, m0) {
    return MONTHS[m0] + ' ' + y;
  }

  function formatAgendaHeading(iso) {
    var d = parseIsoDateLocal(iso);
    if (!d || !isFinite(d)) return iso;
    return d.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function formatTimeShort(isoStr) {
    if (!isoStr) return '';
    var d = new Date(isoStr);
    if (!isFinite(d)) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function formatTimeWithTz(isoStr) {
    if (!isoStr) return '';
    var d = new Date(isoStr);
    if (!isFinite(d)) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  }

  function scoreValue(s) {
    if (s == null) return '';
    if (typeof s === 'string' || typeof s === 'number') return String(s);
    if (s.displayValue != null) return String(s.displayValue);
    if (s.value != null) return String(s.value);
    return '';
  }

  function oppShortFallback(opp) {
    if (!opp) return 'OPP';
    if (opp.abbreviation) return String(opp.abbreviation).toUpperCase().slice(0, 4);
    var nm = String(opp.displayName || '').trim();
    if (!nm) return 'OPP';
    return nm.split(/\s+/)[0].slice(0, 3).toUpperCase();
  }

  function isOvertimeDetail(comp) {
    try {
      var t = (comp && comp.status && comp.status.type) || {};
      var hay = [t.detail, t.shortDetail, t.altDetail].filter(Boolean).join(' ');
      return /(^|[\/\s])(OT|SO)\b|shootout/i.test(hay);
    } catch (e) {
      return false;
    }
  }

  function teamLabelForTab(t) {
    return t.tileName || t.heroName || t.name;
  }

  function streamUrlFor(text, teamClass) {
    var s = String(text || '').toLowerCase();
    if (s.indexOf('mlb.tv') !== -1) return 'https://www.mlb.com/live-stream-games';
    if (s.indexOf('apple tv') !== -1) return 'https://tv.apple.com';
    if (s.indexOf('espn+') !== -1 || /\bespn\b|\babc\b/.test(s)) return 'https://www.espn.com/watch/';
    if (s.indexOf('prime video') !== -1) return 'https://www.amazon.com/gp/video/sports';
    if (s.indexOf('peacock') !== -1 || /\bnbc\b/.test(s)) return 'https://www.peacocktv.com';
    if (s.indexOf('paramount') !== -1 || /\bcbs\b/.test(s)) return 'https://www.paramountplus.com';
    if (s.indexOf('netflix') !== -1) return 'https://www.netflix.com';
    if (/\btnt\b|\btbs\b|\btrutv\b|\bmax\b/.test(s)) return 'https://www.max.com';
    if (s.indexOf('soop') !== -1) return 'https://www.sooplive.com';
    if (s.indexOf('pacific league tv') !== -1) return 'https://tv.pacificleague.jp';
    if (s.indexOf('masl') !== -1 || teamClass === 'ambush') return 'https://www.maslsoccer.com';
    if (teamClass === 'cardinals') return 'https://www.mlb.com/live-stream-games';
    return '';
  }

  function normalizeEspnEvents(team, events) {
    if (!Array.isArray(events) || !events.length) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (!ev || !ev.competitions || !ev.competitions[0]) continue;
      var evId = ev.id != null ? String(ev.id) : (String(ev.date || '') + '-' + i);
      if (seen[evId]) continue;
      seen[evId] = true;
      var comp = ev.competitions[0];
      var comps = comp.competitors || [];
      var ha = comps.find(function(c) { return c.team && String(c.team.id) === String(team.id); });
      var opp = comps.find(function(c) { return c.team && String(c.team.id) !== String(team.id); });
      if (!ha || !opp) continue;
      var dtRaw = comp.date || ev.date;
      var d = new Date(dtRaw);
      if (!isFinite(d)) continue;
      var st = (comp.status && comp.status.type) || {};
      var state = st.state || 'pre';
      var isFinal = st.completed === true || state === 'post';
      var isLive = state === 'in';
      var rawDetail = String(st.shortDetail || st.detail || '').trim();
      var isTbdTime = !isFinal && !isLive && (
        /\bTB[AD]\b/i.test(rawDetail) ||
        comp.timeValid === false ||
        ev.timeValid === false
      );
      var iso = (isTbdTime && /^\d{4}-\d{2}-\d{2}/.test(String(dtRaw || '')))
        ? String(dtRaw).slice(0, 10)
        : toLocalIso(d);
      var isHome = ha.homeAway === 'home';
      var ourScore = scoreValue(ha.score);
      var oppScore = scoreValue(opp.score);
      var result = '';
      var resultCls = '';
      if (isFinal && ourScore !== '' && oppScore !== '') {
        if (ha.winner === true) {
          result = 'W';
          resultCls = 'win';
        } else if (opp.winner === true) {
          var isOt = team.sport === 'hockey' && isOvertimeDetail(comp);
          result = isOt ? 'OTL' : 'L';
          resultCls = 'loss';
        } else {
          result = 'D';
          resultCls = 'draw';
        }
      }
      var broadcasts = '';
      if (Array.isArray(comp.broadcasts) && comp.broadcasts.length) {
        var bNames = [];
        comp.broadcasts.forEach(function(b) {
          var nm = (b && b.media && b.media.shortName) || (b && Array.isArray(b.names) ? b.names[0] : '');
          if (nm && bNames.indexOf(nm) === -1) bNames.push(nm);
        });
        broadcasts = bNames.slice(0, 2).join(', ');
      }
      var venue = comp.venue && (comp.venue.fullName || comp.venue.shortName) ? String(comp.venue.fullName || comp.venue.shortName) : '';
      var seasonName = (ev.seasonType && ev.seasonType.name) || (comp.seasonType && comp.seasonType.name) || '';
      var sClean = String(seasonName || '').replace(/^\d{4}(?:-\d{2,4})?\s+/, '').trim();
      var compDisp = ((ev.season && ev.season.displayName) || '').replace(/^\d{4}(?:-\d{2,4})?\s+/, '').trim();
      var isCupOrFriendly = /playoff|postseason|semifinal|final|cup|round one|knockout|friendly|quarterfinal|round of \d+|third round|fourth round|fifth round|league phase|group stage|champions league|europa league|conference league/i.test(sClean + ' ' + compDisp);
      var note = '';
      if (isCupOrFriendly && !/regular season/i.test(sClean)) {
        if (compDisp && compDisp !== team.leagueFull && compDisp !== team.league && compDisp !== sClean) {
          note = sClean ? (compDisp + ' \u00B7 ' + sClean) : compDisp;
        } else {
          note = sClean || compDisp;
        }
      }

      out.push({
        id: team.cardClass + '-' + evId,
        teamClass: team.cardClass,
        teamName: teamLabelForTab(team),
        shortTag: SHORT_TAG[team.cardClass] || team.icon || teamLabelForTab(team).slice(0, 3).toUpperCase(),
        league: team.league,
        date: iso,
        datetime: isTbdTime ? '' : dtRaw,
        hasTime: !isTbdTime,
        isHome: isHome,
        oppAbbr: oppShortFallback(opp.team),
        oppName: (opp.team && (opp.team.displayName || opp.team.shortDisplayName)) || oppShortFallback(opp.team),
        isFinal: isFinal,
        isLive: isLive,
        statusDetail: isTbdTime ? 'Time TBA' : (st.shortDetail || st.detail || ''),
        ourScore: ourScore,
        oppScore: oppScore,
        result: result,
        resultCls: resultCls,
        venue: venue,
        broadcasts: broadcasts,
        note: note
      });
    }
    return out;
  }

  function normalizePslGames(team) {
    var sched = team.pslSchedule || {};
    var games = Array.isArray(sched.games) ? sched.games : [];
    var oppMap = sched.opponents || {};
    return games.map(function(g, i) {
      var oi = oppMap[g.opp] || { abbr: g.opp, name: g.opp };
      var subNote = g.note || '';
      var venue = g.home ? (sched.homeVenue || 'St. Louis (Venue TBA)') : ('at ' + oi.name);
      return {
        id: team.cardClass + '-' + g.date + '-' + i,
        teamClass: team.cardClass,
        teamName: teamLabelForTab(team),
        shortTag: SHORT_TAG[team.cardClass] || 'GG',
        league: team.league,
        date: g.date,
        datetime: g.datetime || '',
        hasTime: !!g.datetime,
        isHome: !!g.home,
        oppAbbr: String(oi.abbr || g.opp).toUpperCase(),
        oppName: oi.name || g.opp,
        isFinal: false,
        isLive: false,
        statusDetail: g.datetime ? '' : 'Time TBA',
        ourScore: '',
        oppScore: '',
        result: '',
        resultCls: '',
        venue: venue,
        broadcasts: '',
        note: subNote
      };
    });
  }

  function formatKstShort(hhmm) {
    var m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
    if (!m) return '';
    var h = parseInt(m[1], 10);
    var mn = m[2];
    var ap = h >= 12 ? 'p' : 'a';
    var h12 = h % 12 || 12;
    return h12 + ':' + mn + ap;
  }

  function formatAsiaTimeLong(hhmm, tz) {
    var m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
    if (!m) return '';
    var h = parseInt(m[1], 10);
    var mn = m[2];
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    return h12 + ':' + mn + ' ' + ap + ' ' + tz;
  }

  function normalizeAsiaScheduleGames(team, data, tzLabel) {
    if (!data || !Array.isArray(data.games)) return [];
    var oppMap = data.opponents || {};
    return data.games.map(function(g, i) {
      var oi = oppMap[g.opp] || { abbr: g.opp, name: g.opp };
      var timeLocal = g.timeKst || g.timeJst || '';
      var hasTime = !!(g.datetime && timeLocal);
      return {
        id: team.cardClass + '-' + g.date + '-' + i,
        teamClass: team.cardClass,
        teamName: teamLabelForTab(team),
        shortTag: SHORT_TAG[team.cardClass] || (team.icon || 'NPB'),
        league: team.league,
        date: g.date,
        datetime: g.datetime || '',
        timeLocal: timeLocal,
        timeTz: tzLabel,
        hasTime: hasTime,
        isHome: !!g.home,
        oppAbbr: String(oi.abbr || g.opp).toUpperCase(),
        oppName: oi.name || g.opp,
        isFinal: false,
        isLive: false,
        statusDetail: hasTime ? '' : 'Time TBA',
        ourScore: '',
        oppScore: '',
        result: '',
        resultCls: '',
        venue: g.venue || (g.home ? (data.homeVenue || '') : ''),
        broadcasts: tzLabel === 'KST' ? 'SOOP (free)' : (tzLabel === 'JST' ? 'Pacific League TV' : ''),
        note: g.note || ''
      };
    });
  }

  function normalizeMlsSprintGames(team, data) {
    if (!data || !Array.isArray(data.games)) return [];
    return data.games.map(function(g, i) {
      var d = new Date(g.datetime);
      if (!isFinite(d)) return null;
      var iso = toLocalIso(d);
      return {
        id: team.cardClass + '-sprint-' + String(g.id || i),
        teamClass: team.cardClass,
        teamName: teamLabelForTab(team),
        shortTag: SHORT_TAG[team.cardClass] || 'CTY',
        league: team.league,
        date: iso,
        datetime: g.datetime,
        hasTime: true,
        isHome: !!g.home,
        oppAbbr: String(g.opp || 'OPP').toUpperCase().slice(0, 4),
        oppName: g.oppName || g.oppShort || g.opp || 'Opponent',
        isFinal: false,
        isLive: false,
        statusDetail: '',
        ourScore: '',
        oppScore: '',
        result: '',
        resultCls: '',
        venue: g.venue || (g.home ? (data.homeVenue || 'Energizer Park') : ''),
        broadcasts: g.broadcasts || '',
        note: g.note || '2027 Sprint Season'
      };
    }).filter(Boolean);
  }

  var ACADEMY_OPP_ABBR = {
    'st. louis scott gallagher': 'SLSG',
    'chicago fire fc': 'CHI',
    'minnesota united fc': 'MIN',
    'sporting kansas city': 'SKC',
    'sporting city': 'SPC',
    'bavarian united sc': 'BAV',
    'chicago fc united': 'CFU',
    'lou fusz athletic': 'LFA',
    'indiana fire academy': 'IND',
    'michigan wolves': 'MIW',
    'columbus crew': 'CLB',
    'fc cincinnati': 'CIN',
    'kansas city athletics': 'KCA',
    'varda': 'VRD',
    'sockers fc': 'SCK'
  };

  function academyOppAbbr(name) {
    var clean = String(name || '').trim();
    if (!clean) return 'OPP';
    var known = ACADEMY_OPP_ABBR[clean.toLowerCase()];
    if (known) return known;
    var words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return words.slice(0, 4).map(function(w) { return w[0]; }).join('').toUpperCase();
    }
    return clean.slice(0, 4).toUpperCase();
  }

  function normalizeAcademyGames(team, data) {
    if (!data || !data.teams || typeof data.teams !== 'object') return [];
    var out = [];
    Object.keys(data.teams).forEach(function(age) {
      var group = data.teams[age];
      if (!group || !Array.isArray(group.games)) return;
      group.games.forEach(function(g, idx) {
        if (!g || !g.date) return;
        var isFinal = !!g.isFinal;
        var res = String(g.result || '').toUpperCase();
        var cls = res === 'W' ? 'win' : (res === 'L' ? 'loss' : (res === 'D' ? 'draw' : ''));
        var noteBits = [g.age || age];
        if (g.comp) noteBits.push(g.comp);
        out.push({
          id: team.cardClass + '-' + String(g.id || (age + '-' + g.date + '-' + idx)),
          teamClass: team.cardClass,
          teamName: teamLabelForTab(team),
          shortTag: g.age || age || 'ACD',
          league: team.league,
          date: g.date,
          datetime: '',
          hasTime: false,
          isHome: !!g.isHome,
          oppAbbr: academyOppAbbr(g.opp),
          oppName: g.opp || 'Opponent',
          isFinal: isFinal,
          isLive: false,
          statusDetail: isFinal ? 'Final' : 'Time TBA',
          ourScore: g.ourScore != null ? String(g.ourScore) : '',
          oppScore: g.oppScore != null ? String(g.oppScore) : '',
          result: res,
          resultCls: cls,
          venue: '',
          broadcasts: '',
          note: noteBits.join(' \u00B7 ')
        });
      });
    });
    return out;
  }

  function mergeGamesByDate(baseGames, extraGames) {
    var base = Array.isArray(baseGames) ? baseGames : [];
    var extra = Array.isArray(extraGames) ? extraGames : [];
    if (!extra.length) return base;
    var baseDates = {};
    for (var i = 0; i < base.length; i++) {
      if (base[i] && base[i].date) baseDates[base[i].date] = true;
    }
    var out = base.slice();
    for (var j = 0; j < extra.length; j++) {
      var eg = extra[j];
      if (!eg || !eg.date || baseDates[eg.date]) continue;
      out.push(eg);
    }
    return out;
  }

  function normalizeAmbushGames(team, data) {
    if (!data || typeof data !== 'object') return [];
    var raw = [];
    if (Array.isArray(data.schedule) && data.schedule.length) {
      raw = data.schedule;
    } else {
      var seenIds = {};
      var add = function(g) {
        if (!g) return;
        var k = String(g.gameId || g.date || '');
        if (!k || seenIds[k]) return;
        seenIds[k] = true;
        raw.push(g);
      };
      add(data.lastGame);
      add(data.liveGame);
      add(data.nextGame);
      (data.upcomingGames || []).forEach(add);
    }
    return raw.map(function(g, idx) {
      var iso = String(g.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
        if (g.datetimeTz) {
          var dFallback = new Date(g.datetimeTz);
          if (isFinite(dFallback)) iso = toLocalIso(dFallback);
        }
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
      var isFinal = !!g.isFinal;
      var isLive = !!g.isLive;
      var res = g.result || '';
      var cls = g.cls || (res === 'W' ? 'win' : (res === 'L' || res === 'OTL') ? 'loss' : res === 'D' ? 'draw' : '');
      var note = (g.gameType && !/regular season/i.test(g.gameType)) ? g.gameType : '';
      return {
        id: team.cardClass + '-' + String(g.gameId || idx),
        teamClass: team.cardClass,
        teamName: teamLabelForTab(team),
        shortTag: SHORT_TAG[team.cardClass] || 'AMB',
        league: team.league,
        date: iso,
        datetime: g.datetimeTz || '',
        hasTime: !!g.datetimeTz,
        isHome: !!g.isHome,
        oppAbbr: String(g.oppAbbr || g.oppShort || 'OPP').toUpperCase().slice(0, 4),
        oppName: g.oppName || g.oppShort || g.oppAbbr || 'Opponent',
        isFinal: isFinal,
        isLive: isLive,
        statusDetail: g.status || '',
        ourScore: g.ourScore != null ? String(g.ourScore) : '',
        oppScore: g.oppScore != null ? String(g.oppScore) : '',
        result: res,
        resultCls: cls,
        venue: g.venue || '',
        broadcasts: 'MASLtv / Yahoo Sports',
        note: note
      };
    }).filter(Boolean);
  }

  function collectEspnEventsFromEntry(entry) {
    var evs = Array.isArray(entry && entry.events) ? entry.events.slice() : [];
    var nextEvs = (entry && entry.team && Array.isArray(entry.team.nextEvent)) ? entry.team.nextEvent : [];
    if (!nextEvs.length) return evs;
    var seen = {};
    for (var i = 0; i < evs.length; i++) {
      if (evs[i] && evs[i].id != null) seen[String(evs[i].id)] = true;
    }
    for (var j = 0; j < nextEvs.length; j++) {
      var ne = nextEvs[j];
      if (!ne || !ne.competitions || !ne.competitions[0]) continue;
      if (ne.id != null && seen[String(ne.id)]) continue;
      if (ne.id != null) seen[String(ne.id)] = true;
      evs.push(ne);
    }
    return evs;
  }

  function mergeGamesById(baseGames, extraGames) {
    var base = Array.isArray(baseGames) ? baseGames : [];
    var extra = Array.isArray(extraGames) ? extraGames : [];
    if (!extra.length) return base;
    if (!base.length) return extra.slice();
    var seen = {};
    for (var i = 0; i < base.length; i++) {
      if (base[i] && base[i].id) seen[base[i].id] = true;
    }
    var out = base.slice();
    for (var j = 0; j < extra.length; j++) {
      if (extra[j] && extra[j].id && !seen[extra[j].id]) {
        seen[extra[j].id] = true;
        out.push(extra[j]);
      }
    }
    return out;
  }

  STL.calendar = {
    _root: null,
    _scope: 'dashboard',
    _teams: [],
    _gamesByTeam: {},
    _gamesUpdatedAt: {},
    _selectedTeam: 'all',
    _view: 'month',
    _year: new Date().getFullYear(),
    _month: new Date().getMonth(),
    _selectedDate: toLocalIso(new Date()),
    _userInteracted: false,
    _prefetchPromise: null,
    _ambushFullPromise: null,
    _ambushFullLoaded: false,
    _ambushFullCount: 0,
    _kboSchedulePromise: null,
    _kboScheduleMeta: null,
    _npbSchedulePromise: null,
    _npbScheduleMeta: null,
    _citySprintPromise: null,
    _citySprintGames: null,
    _citySprintMeta: null,
    _cityAcademyPromise: null,
    _cityAcademyMeta: null,
    _inited: false,

    _getTeamsForScope: function() {
      var cfg = window.STL && STL.config;
      if (!cfg) return [];
      var list = STL.calendar._scope === 'others' ? (cfg.OTHER_TEAMS || []) : (cfg.TEAMS || []);
      var filtered = list.filter(function(t) {
        return t && !t.manual && !t.optimx;
      });
      if (STL.calendar._scope === 'dashboard') {
        filtered.unshift({
          cardClass: 'city-academy',
          name: 'CITY Academy',
          tileName: 'Academy',
          league: 'MLS NEXT',
          sport: 'soccer',
          academy: true
        });
      }
      return filtered;
    },

    init: function() {
      var root = document.getElementById('scheduleCalendar');
      if (!root) return;
      STL.calendar._root = root;
      STL.calendar._scope = root.getAttribute('data-scope') === 'others' ? 'others' : 'dashboard';
      STL.calendar._teams = STL.calendar._getTeamsForScope();
      STL.calendar._gamesByTeam = {};
      STL.calendar._gamesUpdatedAt = {};
      STL.calendar._userInteracted = false;
      var now = new Date();
      STL.calendar._year = now.getFullYear();
      STL.calendar._month = now.getMonth();
      STL.calendar._selectedDate = toLocalIso(now);

      // Load synchronous sources immediately (PSL + localStorage caches)
      STL.calendar._collectSyncGames();
      STL.calendar._ensureUsefulDefaultMonth();
      STL.calendar.render();
      STL.calendar._inited = true;

      // Enrich asynchronously with espn-prefetch.json, KBO/NPB schedules, CITY SC 2027 Sprint Season, and Ambush full schedule
      STL.calendar._loadPrefetch();
      STL.calendar._loadKboSchedule();
      STL.calendar._loadNpbSchedule();
      STL.calendar._loadCitySprintSchedule();
      STL.calendar._loadCityAcademySchedule();
      STL.calendar._loadAmbushFull();
    },

    _collectTeamSyncGames: function(t) {
      if (!t) return false;
      if (t.psl) {
        STL.calendar._gamesByTeam[t.cardClass] = normalizePslGames(t);
        return true;
      }
      if (t.masl) {
        var mem = (window.STL && STL.shared && STL.shared._ambushMem) || null;
        if (!mem) {
          try {
            var ac = JSON.parse(localStorage.getItem('stl_ambush_v1'));
            if (ac && ac.data) mem = ac.data;
          } catch (e) {}
        }
        if (mem) {
          var ag = normalizeAmbushGames(t, mem);
          if (ag.length && (!STL.calendar._gamesByTeam[t.cardClass] || ag.length >= STL.calendar._gamesByTeam[t.cardClass].length)) {
            STL.calendar._gamesByTeam[t.cardClass] = ag;
            return true;
          }
        }
        return false;
      }
      if (t.kbo || t.npbName) return false;
      if (window.STL && STL.api && STL.api.readEspnCache) {
        var c = STL.api.readEspnCache(t, true);
        var rawEvents = collectEspnEventsFromEntry(c);
        if (rawEvents.length) {
          var norm = normalizeEspnEvents(t, rawEvents);
          if (t.cardClass === 'city-sc' && STL.calendar._citySprintGames) {
            norm = mergeGamesByDate(norm, STL.calendar._citySprintGames);
          }
          STL.calendar._gamesByTeam[t.cardClass] = norm;
          STL.calendar._gamesUpdatedAt[t.cardClass] = c.eventsAt || c.teamAt || Date.now();
          return true;
        } else if (t.cardClass === 'city-sc' && STL.calendar._citySprintGames && !STL.calendar._gamesByTeam[t.cardClass]) {
          STL.calendar._gamesByTeam[t.cardClass] = STL.calendar._citySprintGames.slice();
          return true;
        }
      }
      return false;
    },

    _collectSyncGames: function() {
      var teams = STL.calendar._teams;
      for (var i = 0; i < teams.length; i++) {
        STL.calendar._collectTeamSyncGames(teams[i]);
      }
    },

    _loadPrefetch: function() {
      if (STL.calendar._prefetchPromise) return STL.calendar._prefetchPromise;
      STL.calendar._prefetchPromise = (async function() {
        try {
          var data = null;
          if (window.STL && STL.api && STL.api.staleBundle) {
            data = await STL.api.staleBundle();
          }
          if (!data || !data.teams) {
            var resp = await fetch('data/espn-prefetch.json', { cache: 'no-store' });
            if (resp && resp.ok) data = await resp.json();
          }
          if (!data || !data.teams) return;
          var preAt = data.generated_at ? (Date.parse(data.generated_at) || 0) : 0;
          var changed = false;
          STL.calendar._teams.forEach(function(t) {
            if (t.psl || t.masl || t.kbo || t.npbName) return;
            var entry = data.teams[t.cardClass];
            var rawEvents = collectEspnEventsFromEntry(entry);
            if (!rawEvents.length) return;
            var existing = STL.calendar._gamesByTeam[t.cardClass] || [];
            var cacheAt = STL.calendar._gamesUpdatedAt[t.cardClass] || 0;
            var nextGames = normalizeEspnEvents(t, rawEvents);
            if (t.cardClass === 'city-sc' && STL.calendar._citySprintGames) {
              nextGames = mergeGamesByDate(nextGames, STL.calendar._citySprintGames);
            }
            if (!existing.length || (preAt > cacheAt && nextGames.length >= existing.length)) {
              STL.calendar._gamesByTeam[t.cardClass] = nextGames;
              STL.calendar._gamesUpdatedAt[t.cardClass] = preAt || cacheAt;
              changed = true;
            } else {
              var merged = mergeGamesById(existing, nextGames);
              if (merged.length > existing.length) {
                STL.calendar._gamesByTeam[t.cardClass] = merged;
                changed = true;
              }
            }
          });
          if (changed && STL.calendar._inited) {
            if (!STL.calendar._userInteracted) STL.calendar._ensureUsefulDefaultMonth();
            STL.calendar.render();
          }
        } catch (e) {}
      })();
      return STL.calendar._prefetchPromise;
    },

    _loadAmbushFull: function() {
      var ambushTeam = STL.calendar._teams.find(function(t) { return !!t.masl; });
      if (!ambushTeam || STL.calendar._ambushFullLoaded || STL.calendar._ambushFullPromise) return;
      STL.calendar._ambushFullPromise = (async function() {
        // First try local snapshot data/ambush.json if nothing loaded yet
        if (!STL.calendar._gamesByTeam[ambushTeam.cardClass]) {
          try {
            var r0 = await fetch('data/ambush.json', { cache: 'no-store' });
            if (r0 && r0.ok) {
              var j0 = await r0.json();
              var g0 = normalizeAmbushGames(ambushTeam, j0);
              if (g0.length) {
                STL.calendar._gamesByTeam[ambushTeam.cardClass] = g0;
                if (STL.calendar._inited) STL.calendar.render();
              }
            }
          } catch (e) {}
        }
        // Check if shared mem already has full schedule
        var mem = window.STL && STL.shared && STL.shared._ambushMem;
        if (mem && Array.isArray(mem.schedule) && mem.schedule.length) {
          STL.calendar._gamesByTeam[ambushTeam.cardClass] = normalizeAmbushGames(ambushTeam, mem);
          STL.calendar._ambushFullLoaded = true;
          if (STL.calendar._inited) STL.calendar.render();
          return;
        }
        // Fetch full season schedule directly from DigitalShift (CORS *)
        try {
          if (window.STL && STL.shared && STL.shared._ambushLogin && STL.shared._ambushDsGet && STL.shared._ambushParseSchedule) {
            var cfg = STL.shared._ambushConfig;
            var ticket = await STL.shared._ambushLogin();
            var flt = await STL.shared._ambushGetFilters(ticket);
            var res = await STL.shared._ambushDsGet(
              'partials/stats/schedule/table?team_id=' + cfg.teamId + '&season_id=' + flt.seasonId + '&all=1',
              ticket,
              9000
            );
            var parsed = STL.shared._ambushParseSchedule(res && res.content);
            var all = parsed && (parsed.allGames || parsed.upcomingGames);
            if (Array.isArray(all) && all.length) {
              var norm = normalizeAmbushGames(ambushTeam, { schedule: all });
              if (norm.length) {
                STL.calendar._gamesByTeam[ambushTeam.cardClass] = norm;
                STL.calendar._ambushFullLoaded = true;
                if (STL.calendar._inited) STL.calendar.render();
              }
            }
          }
        } catch (e) {}
      })();
    },

    _loadKboSchedule: function() {
      var kboTeam = STL.calendar._teams.find(function(t) { return !!t.kbo; });
      if (!kboTeam || STL.calendar._kboSchedulePromise) return STL.calendar._kboSchedulePromise;
      STL.calendar._kboSchedulePromise = (async function() {
        try {
          var resp = await fetch('data/kbo-schedule.json', { cache: 'no-store' });
          if (!resp || !resp.ok) return;
          var data = await resp.json();
          var games = normalizeAsiaScheduleGames(kboTeam, data, 'KST');
          if (games.length) {
            STL.calendar._gamesByTeam[kboTeam.cardClass] = games;
            STL.calendar._kboScheduleMeta = {
              season: data.season || '',
              scheduleNote: data.scheduleNote || '',
              homeVenue: data.homeVenue || ''
            };
            if (STL.calendar._inited) STL.calendar.render();
          }
        } catch (e) {}
      })();
      return STL.calendar._kboSchedulePromise;
    },

    _loadNpbSchedule: function() {
      var npbTeam = STL.calendar._teams.find(function(t) { return !!t.npbName; });
      if (!npbTeam || STL.calendar._npbSchedulePromise) return STL.calendar._npbSchedulePromise;
      STL.calendar._npbSchedulePromise = (async function() {
        try {
          var resp = await fetch('data/npb-schedule.json', { cache: 'no-store' });
          if (!resp || !resp.ok) return;
          var data = await resp.json();
          var games = normalizeAsiaScheduleGames(npbTeam, data, 'JST');
          if (games.length) {
            STL.calendar._gamesByTeam[npbTeam.cardClass] = games;
            STL.calendar._npbScheduleMeta = {
              season: data.season || '',
              scheduleNote: data.scheduleNote || '',
              homeVenue: data.homeVenue || ''
            };
            if (STL.calendar._inited) STL.calendar.render();
          }
        } catch (e) {}
      })();
      return STL.calendar._npbSchedulePromise;
    },

    _loadCitySprintSchedule: function() {
      var cityTeam = STL.calendar._teams.find(function(t) { return t && t.cardClass === 'city-sc'; });
      if (!cityTeam || STL.calendar._citySprintPromise) return STL.calendar._citySprintPromise;
      STL.calendar._citySprintPromise = (async function() {
        try {
          var resp = await fetch('data/city-sprint-2027.json', { cache: 'no-store' });
          if (!resp || !resp.ok) return;
          var data = await resp.json();
          var games = normalizeMlsSprintGames(cityTeam, data);
          if (games.length) {
            STL.calendar._citySprintGames = games;
            STL.calendar._citySprintMeta = {
              season: data.season || '2027 Sprint Season',
              scheduleNote: data.scheduleNote || '',
              homeVenue: data.homeVenue || 'Energizer Park'
            };
            var existing = STL.calendar._gamesByTeam[cityTeam.cardClass] || [];
            STL.calendar._gamesByTeam[cityTeam.cardClass] = mergeGamesByDate(existing, games);
            if (STL.calendar._inited) STL.calendar.render();
          }
        } catch (e) {}
      })();
      return STL.calendar._citySprintPromise;
    },

    _loadCityAcademySchedule: function() {
      var acadTeam = STL.calendar._teams.find(function(t) { return t && t.academy; });
      if (!acadTeam || STL.calendar._cityAcademyPromise) return STL.calendar._cityAcademyPromise;
      STL.calendar._cityAcademyPromise = (async function() {
        try {
          var resp = await fetch('data/city-academy.json', { cache: 'no-store' });
          if (!resp || !resp.ok) return;
          var data = await resp.json();
          var games = normalizeAcademyGames(acadTeam, data);
          if (games.length) {
            STL.calendar._gamesByTeam[acadTeam.cardClass] = games;
            STL.calendar._cityAcademyMeta = {
              season: data.season || ''
            };
            if (STL.calendar._inited) STL.calendar.render();
          }
        } catch (e) {}
      })();
      return STL.calendar._cityAcademyPromise;
    },

    syncTeam: function(team) {
      if (!STL.calendar._inited || !team) return;
      var matched = STL.calendar._teams.find(function(t) { return t && t.cardClass === team.cardClass; });
      if (!matched) return;
      if (STL.calendar._collectTeamSyncGames(matched)) {
        if (!STL.calendar._userInteracted) STL.calendar._ensureUsefulDefaultMonth();
        STL.calendar.render();
      }
    },

    sync: function() {
      if (!STL.calendar._inited) return;
      STL.calendar._collectSyncGames();
      if (!STL.calendar._userInteracted) STL.calendar._ensureUsefulDefaultMonth();
      STL.calendar.render();
    },

    _filteredGames: function() {
      var sel = STL.calendar._selectedTeam;
      var out = [];
      var nowMs = Date.now();
      STL.calendar._teams.forEach(function(t) {
        if (sel === 'all' && t.academy) return;
        if (sel !== 'all' && t.cardClass !== sel) return;
        var list = STL.calendar._gamesByTeam[t.cardClass] || [];
        for (var i = 0; i < list.length; i++) out.push(list[i]);
        if (t.nextGameFallback && t.nextGameFallback.date) {
          var fbMs = Date.parse(t.nextGameFallback.date);
          var hasFutureReal = list.some(function(g) {
            if (!g || g.isFinal) return false;
            var gMs = g.datetime ? Date.parse(g.datetime) : Date.parse(g.date + 'T23:59:59');
            return isFinite(gMs) && gMs >= nowMs - 5 * 3600000;
          });
          if (!hasFutureReal && isFinite(fbMs) && fbMs > nowMs - 5 * 3600000) {
            var fbGames = normalizeEspnEvents(t, [t.nextGameFallback]);
            for (var j = 0; j < fbGames.length; j++) {
              if (!fbGames[j].note) fbGames[j].note = 'Home Opener';
              out.push(fbGames[j]);
            }
          }
        }
      });
      out.sort(function(a, b) {
        var ka = a.datetime || (a.date + 'T23:59:59');
        var kb = b.datetime || (b.date + 'T23:59:59');
        return ka.localeCompare(kb) || a.teamName.localeCompare(b.teamName);
      });
      return out;
    },

    _getMonthKeys: function(games) {
      var set = {};
      for (var i = 0; i < games.length; i++) {
        if (games[i].date) set[games[i].date.slice(0, 7)] = true;
      }
      return Object.keys(set).sort();
    },

    _monthGameCount: function(games, monthKey) {
      var n = 0;
      for (var i = 0; i < games.length; i++) {
        if (games[i].date && games[i].date.slice(0, 7) === monthKey) n++;
      }
      return n;
    },

    _nearestMonthKeyFor: function(games) {
      var keys = STL.calendar._getMonthKeys(games);
      if (!keys.length) return null;
      var todayIso = toLocalIso(new Date());
      var thisMonth = todayIso.slice(0, 7);
      if (keys.indexOf(thisMonth) !== -1) return thisMonth;
      // Prefer the earliest upcoming month with games
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] > thisMonth) return keys[i];
      }
      // Otherwise most recent past month
      return keys[keys.length - 1];
    },

    _ensureUsefulDefaultMonth: function() {
      var games = STL.calendar._filteredGames();
      if (!games.length) return;
      var curKey = formatMonthKey(STL.calendar._year, STL.calendar._month);
      if (STL.calendar._monthGameCount(games, curKey) > 0) return;
      var near = STL.calendar._nearestMonthKeyFor(games);
      if (near) {
        var p = parseMonthKey(near);
        STL.calendar._year = p.y;
        STL.calendar._month = p.m;
        var first = games.find(function(g) { return g.date.slice(0, 7) === near; });
        if (first) STL.calendar._selectedDate = first.date;
      }
    },

    selectTeam: function(cardClass) {
      STL.calendar._userInteracted = true;
      STL.calendar._selectedTeam = cardClass || 'all';
      var games = STL.calendar._filteredGames();
      var curKey = formatMonthKey(STL.calendar._year, STL.calendar._month);
      if (STL.calendar._monthGameCount(games, curKey) === 0) {
        var near = STL.calendar._nearestMonthKeyFor(games);
        if (near) {
          var p = parseMonthKey(near);
          STL.calendar._year = p.y;
          STL.calendar._month = p.m;
          var todayIso = toLocalIso(new Date());
          var firstInMonth = games.find(function(g) { return g.date.slice(0, 7) === near && g.date >= todayIso; }) ||
            games.find(function(g) { return g.date.slice(0, 7) === near; });
          if (firstInMonth) STL.calendar._selectedDate = firstInMonth.date;
        }
      } else {
        // Keep current month, select today if it has a game else first upcoming game in month
        var todayIso2 = toLocalIso(new Date());
        var monthGames = games.filter(function(g) { return g.date.slice(0, 7) === curKey; });
        var hasOnSelected = monthGames.some(function(g) { return g.date === STL.calendar._selectedDate; });
        if (!hasOnSelected && monthGames.length) {
          var pick = monthGames.find(function(g) { return g.date >= todayIso2; }) || monthGames[0];
          STL.calendar._selectedDate = pick.date;
        }
      }
      STL.calendar.render();
    },

    focusTeam: function(cardClass) {
      if (!STL.calendar._inited || !STL.calendar._root) return;
      STL.calendar.selectTeam(cardClass);
      requestAnimationFrame(function() {
        STL.calendar._root.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },

    setView: function(view) {
      STL.calendar._userInteracted = true;
      STL.calendar._view = view === 'list' ? 'list' : 'month';
      STL.calendar.render();
    },

    stepMonth: function(delta) {
      STL.calendar._userInteracted = true;
      var d = new Date(STL.calendar._year, STL.calendar._month + delta, 1);
      STL.calendar._year = d.getFullYear();
      STL.calendar._month = d.getMonth();
      var mk = formatMonthKey(STL.calendar._year, STL.calendar._month);
      var todayIso = toLocalIso(new Date());
      if (todayIso.slice(0, 7) === mk) {
        STL.calendar._selectedDate = todayIso;
      } else {
        var monthGames = STL.calendar._filteredGames().filter(function(g) { return g.date.slice(0, 7) === mk; });
        STL.calendar._selectedDate = monthGames.length ? monthGames[0].date : (mk + '-01');
      }
      STL.calendar.render();
    },

    goToday: function() {
      STL.calendar._userInteracted = true;
      var now = new Date();
      STL.calendar._year = now.getFullYear();
      STL.calendar._month = now.getMonth();
      STL.calendar._selectedDate = toLocalIso(now);
      STL.calendar.render();
    },

    jumpToMonthKey: function(mk) {
      STL.calendar._userInteracted = true;
      var p = parseMonthKey(mk);
      if (!isFinite(p.y) || !isFinite(p.m)) return;
      STL.calendar._year = p.y;
      STL.calendar._month = p.m;
      var monthGames = STL.calendar._filteredGames().filter(function(g) { return g.date.slice(0, 7) === mk; });
      if (monthGames.length) STL.calendar._selectedDate = monthGames[0].date;
      STL.calendar.render();
    },

    selectDay: function(iso) {
      STL.calendar._userInteracted = true;
      STL.calendar._selectedDate = iso;
      STL.calendar.render();
    },

    _renderGameRow: function(g, esc, opts) {
      var isSingle = opts && opts.single;
      var haCls = g.isHome ? 'home' : 'away';
      var haLabel = g.isHome ? 'Home' : 'Away';
      var vs = g.isHome ? 'vs' : '@';
      var kickerParts = [];
      if (!isSingle) {
        kickerParts.push('<span class="cal-team-swatch" style="width:7px;height:7px;" aria-hidden="true"></span><strong>' + esc(g.teamName) + '</strong>');
        kickerParts.push('<span>&middot;</span><span>' + esc(g.league) + '</span>');
        kickerParts.push('<span>&middot;</span>');
      }
      kickerParts.push('<span class="cal-ha-tag ' + haCls + '">' + haLabel + '</span>');
      if (g.note) {
        kickerParts.push('<span>&middot;</span><span>' + esc(g.note) + '</span>');
      }

      var subParts = [];
      if (g.venue) subParts.push(esc(g.venue));
      if (g.broadcasts) {
        var sUrl = !g.isFinal ? streamUrlFor(g.broadcasts, g.teamClass) : '';
        if (sUrl) {
          subParts.push('<a class="cal-stream-link" href="' + esc(sUrl) + '" target="_blank" rel="noopener">' + esc(g.broadcasts) + ' &#8599;</a>');
        } else {
          subParts.push(esc(g.broadcasts));
        }
      }
      if (g.isLive && g.statusDetail) subParts.push(esc(g.statusDetail));

      var rightHtml = '';
      if (g.isLive) {
        var liveScore = (g.ourScore !== '' && g.oppScore !== '') ? (g.ourScore + '\u2013' + g.oppScore) : 'Live';
        rightHtml = '<div class="cal-game-result live">LIVE ' + esc(liveScore) + '</div>' +
          (g.statusDetail ? '<div class="cal-game-date-sm">' + esc(g.statusDetail) + '</div>' : '');
      } else if (g.isFinal && g.result) {
        var finalScore = g.result + ' ' + g.ourScore + '\u2013' + g.oppScore;
        rightHtml = '<div class="cal-game-result ' + esc(g.resultCls) + '">' + esc(finalScore) + '</div>' +
          '<div class="cal-game-date-sm">Final</div>';
      } else if (g.hasTime && g.datetime) {
        rightHtml = '<div class="cal-game-time">' + esc(formatTimeWithTz(g.datetime)) + '</div>' +
          (g.timeLocal ? '<div class="cal-game-date-sm">' + esc(formatAsiaTimeLong(g.timeLocal, g.timeTz || 'KST')) + '</div>' : '');
      } else {
        rightHtml = '<div class="cal-game-time" style="color:var(--card-mute);">' + esc(g.statusDetail || 'TBA') + '</div>';
      }

      return '<div class="cal-game-row team-' + esc(g.teamClass) + '">' +
        '<div class="cal-game-main">' +
          '<div class="cal-game-kicker">' + kickerParts.join(' ') + '</div>' +
          '<div class="cal-game-matchup">' + esc(vs + ' ' + g.oppName) + '</div>' +
          (subParts.length ? '<div class="cal-game-sub">' + subParts.join(' \u00B7 ') + '</div>' : '') +
        '</div>' +
        '<div class="cal-game-right">' + rightHtml + '</div>' +
      '</div>';
    },

    _renderEmptyJumpHtml: function(allFiltered, monthKey, esc, msg) {
      var keys = STL.calendar._getMonthKeys(allFiltered);
      var prevKey = null;
      var nextKey = null;
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] < monthKey) prevKey = keys[i];
        else if (keys[i] > monthKey && !nextKey) nextKey = keys[i];
      }
      var btns = '';
      if (prevKey) {
        var pp = parseMonthKey(prevKey);
        var pc = STL.calendar._monthGameCount(allFiltered, prevKey);
        btns += '<button type="button" class="cal-jump-btn" data-jump="' + esc(prevKey) + '">&larr; ' +
          esc(MONTHS_SHORT[pp.m] + ' ' + pp.y + ' (' + pc + ')') + '</button>';
      }
      if (nextKey) {
        var np = parseMonthKey(nextKey);
        var nc = STL.calendar._monthGameCount(allFiltered, nextKey);
        btns += '<button type="button" class="cal-jump-btn" data-jump="' + esc(nextKey) + '">' +
          esc(MONTHS_SHORT[np.m] + ' ' + np.y + ' (' + nc + ')') + ' &rarr;</button>';
      }
      return '<div class="cal-empty">' + esc(msg) +
        (btns ? '<div class="cal-jump-row">' + btns + '</div>' : '') +
      '</div>';
    },

    render: function() {
      var root = STL.calendar._root;
      if (!root) return;
      var esc = (window.STL && STL.utils && STL.utils.escHtml) ? STL.utils.escHtml : function(s) { return String(s || ''); };
      var teams = STL.calendar._teams;
      var sel = STL.calendar._selectedTeam;
      var isSingle = sel !== 'all';
      var activeTeamObj = isSingle ? teams.find(function(t) { return t.cardClass === sel; }) : null;
      var allFiltered = STL.calendar._filteredGames();
      var y = STL.calendar._year;
      var m = STL.calendar._month;
      var monthKey = formatMonthKey(y, m);
      var todayIso = toLocalIso(new Date());
      var isThisMonth = todayIso.slice(0, 7) === monthKey;

      var monthGames = allFiltered.filter(function(g) { return g.date.slice(0, 7) === monthKey; });
      var byDate = {};
      var homeCount = 0;
      var awayCount = 0;
      var wCount = 0;
      var lCount = 0;
      var tCount = 0;
      var otlCount = 0;
      monthGames.forEach(function(g) {
        if (!byDate[g.date]) byDate[g.date] = [];
        byDate[g.date].push(g);
        if (g.isHome) homeCount++;
        else awayCount++;
        if (g.isFinal) {
          if (g.result === 'W') wCount++;
          else if (g.result === 'L') lCount++;
          else if (g.result === 'OTL') otlCount++;
          else if (g.result === 'D') tCount++;
        }
      });

      var subtitle = isSingle && activeTeamObj
        ? (activeTeamObj.league +
            (activeTeamObj.psl && activeTeamObj.pslSchedule && activeTeamObj.pslSchedule.season ? ' \u00B7 ' + activeTeamObj.pslSchedule.season : '') +
            (activeTeamObj.kbo && STL.calendar._kboScheduleMeta && STL.calendar._kboScheduleMeta.season ? ' \u00B7 ' + STL.calendar._kboScheduleMeta.season : '') +
            (activeTeamObj.npbName && STL.calendar._npbScheduleMeta && STL.calendar._npbScheduleMeta.season ? ' \u00B7 ' + STL.calendar._npbScheduleMeta.season : '') +
            (activeTeamObj.academy && STL.calendar._cityAcademyMeta && STL.calendar._cityAcademyMeta.season ? ' \u00B7 ' + STL.calendar._cityAcademyMeta.season : ''))
        : (STL.calendar._scope === 'others' ? 'All tracked teams' : 'All St. Louis teams');

      // Team filter strip
      var tabsHtml = '<button type="button" class="cal-team-btn cal-team-all' + (sel === 'all' ? ' active' : '') + '" data-team="all">All</button>';
      teams.forEach(function(t) {
        var active = sel === t.cardClass;
        tabsHtml += '<button type="button" class="cal-team-btn team-' + esc(t.cardClass) + (active ? ' active' : '') + '" data-team="' + esc(t.cardClass) + '">' +
          '<span class="cal-team-swatch" aria-hidden="true"></span>' +
          esc(teamLabelForTab(t)) +
        '</button>';
      });

      // Summary line
      var summaryBits = [];
      if (monthGames.length) {
        summaryBits.push(monthGames.length + (monthGames.length === 1 ? ' game' : ' games'));
        if (isSingle) {
          summaryBits.push(homeCount + ' Home');
          summaryBits.push(awayCount + ' Away');
        }
        var finalsN = wCount + lCount + otlCount + tCount;
        if (isSingle && finalsN > 0) {
          var recBit = (activeTeamObj && activeTeamObj.sport === 'hockey')
            ? (wCount + '-' + lCount + '-' + otlCount)
            : (tCount > 0 ? (wCount + '-' + lCount + '-' + tCount) : (wCount + '-' + lCount));
          summaryBits.push(recBit + ' in ' + MONTHS_SHORT[m]);
        }
      } else {
        summaryBits.push('No games scheduled');
      }

      var legendHtml = isSingle
        ? '<div class="cal-legend">' +
            '<span class="cal-legend-item"><span class="cal-legend-box home" aria-hidden="true"></span>Home</span>' +
            '<span class="cal-legend-item"><span class="cal-legend-box away" aria-hidden="true"></span>Away</span>' +
          '</div>'
        : '';

      // Body: Month Grid or List Agenda
      var bodyHtml = '';
      if (STL.calendar._view === 'month') {
        var firstDow = new Date(y, m, 1).getDay();
        var daysInMonth = new Date(y, m + 1, 0).getDate();
        var wdHtml = WEEKDAYS.map(function(w) { return '<div class="cal-weekday">' + w + '</div>'; }).join('');
        var cells = '';
        for (var p = 0; p < firstDow; p++) {
          cells += '<div class="cal-day-pad" aria-hidden="true"></div>';
        }
        for (var day = 1; day <= daysInMonth; day++) {
          var iso = y + '-' + pad2(m + 1) + '-' + pad2(day);
          var dg = byDate[iso] || [];
          var classes = ['cal-day'];
          if (iso === todayIso) classes.push('is-today');
          if (iso === STL.calendar._selectedDate) classes.push('is-selected');

          var innerHtml = '<span class="cal-day-num">' + day + '</span>';
          var aria = MONTHS[m] + ' ' + day + ', ' + y + (dg.length ? (', ' + dg.length + (dg.length === 1 ? ' game' : ' games')) : ', no games');

          if (isSingle && dg.length === 1) {
            var g0 = dg[0];
            classes.push(g0.isHome ? 'single-home' : 'single-away');
            var subLine = '';
            if (g0.isLive) subLine = 'LIVE';
            else if (g0.isFinal && g0.result) subLine = g0.result + ' ' + g0.ourScore + '-' + g0.oppScore;
            else if (g0.timeLocal) subLine = formatKstShort(g0.timeLocal) + ' ' + (g0.timeTz || 'KST');
            else if (g0.hasTime && g0.datetime) subLine = formatTimeShort(g0.datetime).replace(/\s+(AM|PM)/, function(_, ap) { return ap[0].toLowerCase(); });
            innerHtml += '<div class="cal-single-opp">' +
              '<span class="cal-single-code">' + esc(g0.oppAbbr) + '</span>' +
              (subLine ? '<span class="cal-single-sub">' + esc(subLine) + '</span>' : '') +
            '</div>';
            aria += ': ' + (g0.isHome ? 'vs ' : '@ ') + g0.oppName;
          } else if (dg.length > 0) {
            if (isSingle) {
              // Doubleheader or multi-age-group matchday
              classes.push(dg[0].isHome ? 'single-home' : 'single-away');
              var multiLbl = (activeTeamObj && activeTeamObj.academy) ? (dg.length + ' GMS') : (dg.length + 'G DH');
              innerHtml += '<div class="cal-single-opp">' +
                '<span class="cal-single-code">' + esc(dg[0].oppAbbr) + '</span>' +
                '<span class="cal-single-sub">' + esc(multiLbl) + '</span>' +
              '</div>';
            } else {
              var shown = dg.slice(0, 3);
              innerHtml += '<div class="cal-tags">' +
                shown.map(function(gx) {
                  return '<div class="cal-tag team-' + esc(gx.teamClass) + '">' +
                    '<span class="cal-tag-bar" aria-hidden="true"></span>' +
                    '<span class="cal-tag-txt">' + esc(gx.shortTag) + '</span>' +
                  '</div>';
                }).join('') +
                (dg.length > 3 ? '<div class="cal-tag-more">+' + (dg.length - 3) + '</div>' : '') +
              '</div>';
            }
          }

          cells += '<button type="button" class="' + classes.join(' ') + '" data-date="' + iso + '" aria-label="' + esc(aria) + '">' + innerHtml + '</button>';
        }

        bodyHtml += '<div class="cal-weekdays" aria-hidden="true">' + wdHtml + '</div>' +
          '<div class="cal-grid">' + cells + '</div>';

        // Selected day agenda below grid
        if (monthGames.length === 0) {
          var who = (isSingle && activeTeamObj) ? teamLabelForTab(activeTeamObj) : 'any tracked team';
          bodyHtml += '<div class="cal-agenda">' +
            STL.calendar._renderEmptyJumpHtml(allFiltered, monthKey, esc, 'No games for ' + who + ' in ' + formatMonthLabel(y, m) + '.') +
          '</div>';
        } else {
          var selDate = STL.calendar._selectedDate;
          if (selDate.slice(0, 7) !== monthKey) {
            selDate = monthGames[0].date;
            STL.calendar._selectedDate = selDate;
          }
          var selGames = byDate[selDate] || [];
          bodyHtml += '<div class="cal-agenda">' +
            '<div class="cal-agenda-head">' +
              '<div class="cal-agenda-title">' + esc(formatAgendaHeading(selDate)) + '</div>' +
              (selGames.length ? '<div class="cal-agenda-count">' + selGames.length + (selGames.length === 1 ? ' game' : ' games') + '</div>' : '') +
            '</div>' +
            (selGames.length
              ? selGames.map(function(gx) { return STL.calendar._renderGameRow(gx, esc, { single: isSingle }); }).join('')
              : '<div class="cal-empty" style="padding:10px 4px 2px;">Off day &mdash; tap a highlighted date to inspect a matchup.</div>') +
          '</div>';
        }
      } else {
        // List View
        if (monthGames.length === 0) {
          var whoList = (isSingle && activeTeamObj) ? teamLabelForTab(activeTeamObj) : 'any tracked team';
          bodyHtml += STL.calendar._renderEmptyJumpHtml(allFiltered, monthKey, esc, 'No games for ' + whoList + ' in ' + formatMonthLabel(y, m) + '.');
        } else {
          var dateKeys = Object.keys(byDate).sort();
          bodyHtml += '<div class="cal-list">' +
            dateKeys.map(function(dk) {
              return '<div class="cal-list-group">' +
                '<div class="cal-list-day' + (dk === todayIso ? ' is-today' : '') + '">' + esc(formatAgendaHeading(dk)) + (dk === todayIso ? ' &middot; Today' : '') + '</div>' +
                byDate[dk].map(function(gx) { return STL.calendar._renderGameRow(gx, esc, { single: isSingle }); }).join('') +
              '</div>';
            }).join('') +
          '</div>';
        }
      }

      var footerNote = '';
      if (activeTeamObj && activeTeamObj.psl && activeTeamObj.pslSchedule) {
        var bits = [];
        if (activeTeamObj.pslSchedule.homeVenue) bits.push(activeTeamObj.pslSchedule.homeVenue);
        if (activeTeamObj.pslSchedule.ticketsNote) bits.push(activeTeamObj.pslSchedule.ticketsNote);
        if (bits.length) footerNote = '<div class="cal-note">' + esc(bits.join(' \u00B7 ')) + '</div>';
      } else if (activeTeamObj && activeTeamObj.kbo && STL.calendar._kboScheduleMeta && STL.calendar._kboScheduleMeta.scheduleNote) {
        footerNote = '<div class="cal-note">' + esc(STL.calendar._kboScheduleMeta.scheduleNote) + '</div>';
      } else if (activeTeamObj && activeTeamObj.npbName && STL.calendar._npbScheduleMeta && STL.calendar._npbScheduleMeta.scheduleNote) {
        footerNote = '<div class="cal-note">' + esc(STL.calendar._npbScheduleMeta.scheduleNote) + '</div>';
      } else if (activeTeamObj && activeTeamObj.cardClass === 'city-sc' && STL.calendar._citySprintMeta && STL.calendar._citySprintMeta.scheduleNote && monthKey >= '2027-02' && monthKey <= '2027-05') {
        footerNote = '<div class="cal-note">' + esc(STL.calendar._citySprintMeta.scheduleNote) + '</div>';
      }

      root.innerHTML =
        '<div class="cal-card">' +
          '<div class="cal-top">' +
            '<div class="cal-title-wrap">' +
              '<div class="cal-title">Schedule Calendar</div>' +
              '<div class="cal-subtitle">' + esc(subtitle) + '</div>' +
            '</div>' +
            '<div class="cal-view-switch" role="tablist" aria-label="Schedule view">' +
              '<button type="button" role="tab" aria-selected="' + (STL.calendar._view === 'month' ? 'true' : 'false') + '" class="cal-view-btn' + (STL.calendar._view === 'month' ? ' active' : '') + '" data-view="month">Month</button>' +
              '<button type="button" role="tab" aria-selected="' + (STL.calendar._view === 'list' ? 'true' : 'false') + '" class="cal-view-btn' + (STL.calendar._view === 'list' ? ' active' : '') + '" data-view="list">List</button>' +
            '</div>' +
          '</div>' +
          '<div class="cal-teams" role="tablist" aria-label="Filter schedule by team">' + tabsHtml + '</div>' +
          '<div class="cal-nav">' +
            '<button type="button" class="cal-nav-btn" data-step="-1" aria-label="Previous month">&lsaquo;</button>' +
            '<div class="cal-month-heading">' + esc(formatMonthLabel(y, m)) + '</div>' +
            '<div class="cal-nav-group">' +
              '<button type="button" class="cal-today-btn" data-today="1"' + (isThisMonth ? ' disabled' : '') + '>Today</button>' +
              '<button type="button" class="cal-nav-btn" data-step="1" aria-label="Next month">&rsaquo;</button>' +
            '</div>' +
          '</div>' +
          '<div class="cal-meta">' +
            '<span>' + esc(summaryBits.join(' \u00B7 ')) + '</span>' +
            legendHtml +
          '</div>' +
          bodyHtml +
          footerNote +
        '</div>';

      // Bind handlers
      root.querySelectorAll('[data-team]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.calendar.selectTeam(btn.getAttribute('data-team'));
        });
      });
      root.querySelectorAll('[data-view]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.calendar.setView(btn.getAttribute('data-view'));
        });
      });
      root.querySelectorAll('[data-step]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.calendar.stepMonth(parseInt(btn.getAttribute('data-step'), 10));
        });
      });
      var todayBtn = root.querySelector('[data-today]');
      if (todayBtn) {
        todayBtn.addEventListener('click', function() {
          STL.calendar.goToday();
        });
      }
      root.querySelectorAll('[data-date]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.calendar.selectDay(btn.getAttribute('data-date'));
        });
      });
      root.querySelectorAll('[data-jump]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.calendar.jumpToMonthKey(btn.getAttribute('data-jump'));
        });
      });
    }
  };
})();
