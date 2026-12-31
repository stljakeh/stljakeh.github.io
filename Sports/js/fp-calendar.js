window.STL = window.STL || {};

(function() {
  var MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  var TEAM_META = [
    { key: 'all',         label: 'All',         short: 'ALL', teamClass: '' },
    { key: 'cardinals',   label: 'Cardinals',   short: 'STL', teamClass: 'team-cardinals' },
    { key: 'blues',       label: 'Blues',       short: 'BLU', teamClass: 'team-blues' },
    { key: 'city-sc',     label: 'CITY SC',     short: 'CTY', teamClass: 'team-city-sc' },
    { key: 'battlehawks', label: 'Battlehawks', short: 'BH',  teamClass: 'team-battlehawks' },
    { key: 'rams',        label: 'Rams',        short: 'RAM', teamClass: 'team-rams' }
  ];

  var TEAM_SHORT = {};
  var TEAM_CLASS = {};
  TEAM_META.forEach(function(m) {
    TEAM_SHORT[m.key] = m.short;
    TEAM_CLASS[m.key] = m.teamClass;
  });

  function pad2(n) { return String(n).padStart(2, '0'); }

  function toLocalIso(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function normStr(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function parseIsoLocal(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10), 12, 0, 0);
  }

  function fmtHeading(iso) {
    var d = parseIsoLocal(iso);
    if (!d || !isFinite(d)) return iso;
    return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }

  function resultClass(r) {
    var u = String(r || '').toUpperCase();
    if (u === 'W') return 'win';
    if (u === 'L' || u === 'OTL' || u === 'SOL') return 'loss';
    return 'draw';
  }

  function fmtTime(dtStr) {
    if (!dtStr) return '';
    if (window.STL && STL.utils && STL.utils.formatTimeStr) return STL.utils.formatTimeStr(dtStr);
    var d = new Date(dtStr);
    if (!isFinite(d)) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  }

  function escHtml(s) {
    return (window.STL && STL.utils && STL.utils.escHtml) ? STL.utils.escHtml(s) : String(s || '');
  }

  function safeUrl(u) {
    return (window.STL && STL.utils && STL.utils.safeUrl) ? STL.utils.safeUrl(u) : (u || '#');
  }

  // Verified US streaming options by league (official platforms only)
  var STREAM_INFO = {
    'LIDOM': { label: 'YouTube (@LidomTV)', url: 'https://www.youtube.com/@LidomTV' },
    'LMP': { label: 'YouTube (@LMPBanamex)', url: 'https://www.youtube.com/@LMPBanamex' },
    'LVBP': { label: 'BeisbolPlay', url: 'https://www.beisbolplay.com' },
    'LBPRC': { label: 'ViX', url: 'https://www.vix.com' },
    'LMB': { label: 'Jonr\u00F3n.TV', url: 'https://www.jonron.tv' },
    'MLB': { label: 'YouTube', url: 'https://www.youtube.com/mlb' },
    'KBO': { label: 'SOOP (free)', url: 'https://www.sooplive.com' },
    'NPB': { label: 'Pacific League TV', url: 'https://tv.pacificleague.jp' },
    'NHL': { label: 'ESPN+ / RSN', url: 'https://www.espn.com/watch/' },
    'NFL': { label: 'NFL+ / Live TV', url: 'https://www.nfl.com/plus/' },
    'MLS': { label: 'Apple TV', url: 'https://tv.apple.com' },
    'Eredivisie': { label: 'ESPN+', url: 'https://www.espn.com/watch/' },
    'LALIGA 2': { label: 'ESPN+', url: 'https://www.espn.com/watch/' },
    'SPFL Premiership': { label: 'Paramount+', url: 'https://www.paramountplus.com' },
    '2. Bundesliga': { label: 'Bundesliga YouTube', url: 'https://www.youtube.com/@bundesliga' },
    'Ligue 1': { label: 'beIN SPORTS / Fubo', url: 'https://www.fubo.tv' },
    'Brazil Serie A': { label: 'Fanatiz', url: 'https://www.fanatiz.com' },
    'Brazilian S\u00E9rie A': { label: 'Fanatiz', url: 'https://www.fanatiz.com' },
    'Austrian Bundesliga': { label: 'Check local listings', url: '' },
    'South African Premiership': { label: 'SuperSport (no US stream)', url: '' }
  };

  function ytChannel(handle) {
    return {
      label: 'YouTube (@' + handle + ')',
      url: 'https://www.youtube.com/@' + encodeURIComponent(handle)
    };
  }

  var TEAM_YOUTUBE = {
    'LIDOM': {
      'AGU': 'ÁguilasCibaeñasoficial',
      'ESC': 'escogidotv',
      'EST': 'EstrellasBaseballClub',
      'GIG': 'GigantesCibao',
      'LIC': 'TigresDelLicey1',
      'TOR': 'torosdeleste'
    },
    'LMP': {
      'CUL': 'TomaterosdeCuliacánOficial',
      'GSV': 'algodonerosdeguasave872',
      'HER': 'ClubNaranjeros',
      'JAL': 'CharrosdeJaliscoBeisbol',
      'MAZ': 'venadosdemazatlanoficial',
      'MOC': 'CañerosDeLosMochis-e6n',
      'MXC': 'aguilasdemxli',
      'NAV': 'MayosdeNavojoaOficial',
      'OBR': 'Yaquis-TV'
    },
    'MLB': {
      'ATH': 'athletics', 'OAK': 'athletics',
      'ATL': 'braves',
      'AZ': 'dbacks', 'ARI': 'dbacks',
      'BAL': 'orioles',
      'BOS': 'redsox',
      'CHC': 'cubs',
      'CIN': 'cincinnatireds',
      'CLE': 'clevelandguardians',
      'COL': 'rockies',
      'CWS': 'whitesox', 'CHW': 'whitesox',
      'DET': 'tigers',
      'HOU': 'astros',
      'KC': 'kcroyals',
      'LAA': 'angels',
      'LAD': 'dodgers',
      'MIA': 'marlins',
      'MIL': 'brewers',
      'MIN': 'Twins',
      'NYM': 'mets',
      'NYY': 'yankees',
      'PHI': 'phillies',
      'PIT': 'pirates',
      'SD': 'padres',
      'SEA': 'mariners',
      'SF': 'sfgiants',
      'STL': 'Cardinals',
      'TB': 'Rays',
      'TEX': 'texasrangers',
      'TOR': 'bluejays',
      'WSH': 'nationals', 'WAS': 'nationals'
    }
  };

  function teamYoutubeStream(e) {
    if (!e) return null;
    var lg = String(e.lg || '').trim();
    var map = TEAM_YOUTUBE[lg];
    if (!map) return null;
    var club = String(e.c || '').trim().toUpperCase();
    var opp = String(e.o || '').trim().toUpperCase();
    // Winter league broadcasts belong to the home club; MLB clubs carry their own games.
    var code = ((lg === 'LIDOM' || lg === 'LMP') && e.h === 0 && opp) ? opp : club;
    var handle = map[code];
    if (handle) return ytChannel(handle);
    return null;
  }

  function youtubeUrlForEntry(e) {
    var teamSt = teamYoutubeStream(e);
    if (teamSt) return teamSt.url;
    var lg = String((e && e.lg) || '').trim();
    if (lg === 'LIDOM') return 'https://www.youtube.com/@LidomTV';
    if (lg === 'LMP') return 'https://www.youtube.com/@LMPBanamex';
    return 'https://www.youtube.com/mlb';
  }

  function urlForBroadcast(brText, lg, e) {
    var s = String(brText || '').toLowerCase();
    if (s.indexOf('mlb.tv') !== -1) return youtubeUrlForEntry(e || { lg: lg });
    if (s.indexOf('apple tv') !== -1) return 'https://tv.apple.com';
    if (s.indexOf('espn+') !== -1 || /\bespn\b|\babc\b/.test(s)) return 'https://www.espn.com/watch/';
    if (s.indexOf('prime video') !== -1) return 'https://www.amazon.com/gp/video/sports';
    if (s.indexOf('peacock') !== -1 || /\bnbc\b/.test(s)) return 'https://www.peacocktv.com';
    if (s.indexOf('paramount') !== -1 || /\bcbs\b/.test(s)) return 'https://www.paramountplus.com';
    if (s.indexOf('netflix') !== -1) return 'https://www.netflix.com';
    if (/\btnt\b|\btbs\b|\btrutv\b|\bmax\b/.test(s)) return 'https://www.max.com';
    var teamSt = teamYoutubeStream(e);
    if (teamSt) return teamSt.url;
    var info = STREAM_INFO[lg];
    return info ? info.url : '';
  }

  function resolveStream(e) {
    var br = String((e && e.br) || '').trim();
    var lg = String((e && e.lg) || '').trim();
    var teamSt = teamYoutubeStream(e);
    if (br) {
      var ytLabel = teamSt ? teamSt.label : 'YouTube';
      var brLabel = /\bmlb\.tv\b/i.test(br) ? br.replace(/\bMLB\.TV\b/gi, ytLabel) : br;
      return { label: brLabel, url: urlForBroadcast(br, lg, e) };
    }
    if (teamSt) {
      return teamSt;
    }
    if (STREAM_INFO[lg]) {
      var info = STREAM_INFO[lg];
      return { label: info.label, url: info.url };
    }
    return null;
  }

  STL.fpCalendar = {
    _root: null,
    _completedEntries: [],
    _playerClub: {},
    _playerClubs: {},
    _entries: [],
    _playersById: {},
    _generatedAt: '',
    _loaded: false,
    _loadPromise: null,
    _refreshing: false,
    _refreshTimer: null,
    _pollCount: 0,
    _userPickedDate: false,
    _activeTeam: 'all',
    _activeLeague: 'all',
    _view: 'month',
    _hlOnly: false,
    _query: '',
    _year: new Date().getFullYear(),
    _month: new Date().getMonth(),
    _selectedDate: toLocalIso(new Date()),

    _rebuildEntries: function() {
      var finals = STL.fpCalendar._completedEntries || [];
      var pmap = STL.fpCalendar._playersById || {};
      var pClub = STL.fpCalendar._playerClub || {};
      var pClubs = STL.fpCalendar._playerClubs || {};
      var rawUp = STL.fpCalendar._rawUpcoming || {};
      var seen = {};
      var fallbackTeam = {};
      var merged = [];

      for (var i = 0; i < finals.length; i++) {
        var fe = finals[i];
        merged.push(fe);
        if (fe.p && fe.d) seen[fe.p + '|' + fe.d + '|' + (fe.lg || '')] = true;
        if (fe.p && fe.t && !fallbackTeam[fe.p]) fallbackTeam[fe.p] = fe.t;
      }

      var pidSet = {};
      Object.keys(pClub).forEach(function(id) { pidSet[id] = true; });
      Object.keys(pClubs).forEach(function(id) { pidSet[id] = true; });
      var pids = Object.keys(pidSet);
      for (var j = 0; j < pids.length; j++) {
        var pid = pids[j];
        var clubKeys = Array.isArray(pClubs[pid]) && pClubs[pid].length
          ? pClubs[pid]
          : (pClub[pid] ? [pClub[pid]] : []);
        var t = (pmap[pid] && pmap[pid].formerTeamKey) || fallbackTeam[pid] || '';
        if (!t || !clubKeys.length) continue;
        for (var cIdx = 0; cIdx < clubKeys.length; cIdx++) {
          var ck = clubKeys[cIdx];
          var games = rawUp[ck];
          if (!Array.isArray(games) || !games.length) continue;
          for (var k = 0; k < games.length; k++) {
            var g = games[k];
            if (!g || !g.d) continue;
            var lgKey = g.lg || '';
            if (seen[pid + '|' + g.d + '|' + lgKey]) continue;
            seen[pid + '|' + g.d + '|' + lgKey] = true;
            merged.push({
              d: g.d,
              dt: g.dt || '',
              p: pid,
              t: t,
              c: g.c || '',
              h: g.h ? 1 : 0,
              o: g.o || '',
              r: '',
              sc: '',
              s: '',
              hl: 0,
              u: g.u || '',
              lg: lgKey,
              br: g.br || '',
              up: 1
            });
          }
        }
      }

      STL.fpCalendar._entries = merged;
    },

    setPlayers: function(players) {
      var map = {};
      (players || []).forEach(function(p) {
        if (p && p.id) map[p.id] = p;
      });
      STL.fpCalendar._playersById = map;
      if (STL.fpCalendar._loaded) {
        STL.fpCalendar._rebuildEntries();
        if (STL.fpCalendar._root) STL.fpCalendar.render();
      }
    },

    mount: function(rootEl) {
      if (!rootEl) return;
      STL.fpCalendar._root = rootEl;
      if (STL.fpCalendar._loaded) {
        STL.fpCalendar.render();
        return;
      }
      rootEl.innerHTML = '<div class="fp-cal-card"><div class="fp-cal-empty">Loading former player game logs &amp; schedules...</div></div>';
      STL.fpCalendar.load();
    },

    _applyPayload: function(data, preserveView) {
      STL.fpCalendar._completedEntries = Array.isArray(data.entries) ? data.entries : [];
      STL.fpCalendar._playerClub = (data.playerClub && typeof data.playerClub === 'object') ? data.playerClub : {};
      STL.fpCalendar._playerClubs = (data.playerClubs && typeof data.playerClubs === 'object') ? data.playerClubs : {};
      STL.fpCalendar._rawUpcoming = (data.upcoming && typeof data.upcoming === 'object') ? data.upcoming : {};
      STL.fpCalendar._generatedAt = data.generated_at || '';
      STL.fpCalendar._refreshing = !!data.refreshing;
      STL.fpCalendar._rebuildEntries();
      STL.fpCalendar._loaded = true;
      if (!preserveView) STL.fpCalendar._ensureUsefulMonth();
      STL.fpCalendar.render();
    },

    _schedulePollIfRefreshing: function(data, prevGenAt) {
      if (STL.fpCalendar._refreshTimer) {
        clearTimeout(STL.fpCalendar._refreshTimer);
        STL.fpCalendar._refreshTimer = null;
      }
      if (!data || !data.refreshing) {
        STL.fpCalendar._pollCount = 0;
        return;
      }
      if (STL.fpCalendar._pollCount >= 4) {
        STL.fpCalendar._refreshing = false;
        STL.fpCalendar.render();
        return;
      }
      STL.fpCalendar._pollCount += 1;
      STL.fpCalendar._refreshTimer = setTimeout(async function() {
        STL.fpCalendar._refreshTimer = null;
        try {
          var resp = await fetch('/api/former-players-calendar', { cache: 'no-store' });
          if (!resp || !resp.ok) return;
          var next = await resp.json();
          if (next && Array.isArray(next.entries)) {
            var changed = (next.generated_at || '') !== (prevGenAt || '');
            if (changed || !next.refreshing) {
              STL.fpCalendar._applyPayload(next, true);
              if (next.refreshing) STL.fpCalendar._schedulePollIfRefreshing(next, next.generated_at || '');
              else STL.fpCalendar._pollCount = 0;
            } else {
              STL.fpCalendar._schedulePollIfRefreshing(next, prevGenAt);
            }
          }
        } catch (e) {}
      }, 10000);
    },

    load: function(forceRefresh) {
      if (!forceRefresh && STL.fpCalendar._loadPromise) return STL.fpCalendar._loadPromise;
      if (forceRefresh && STL.fpCalendar._refreshTimer) {
        clearTimeout(STL.fpCalendar._refreshTimer);
        STL.fpCalendar._refreshTimer = null;
      }
      var preserveView = !!forceRefresh || (STL.fpCalendar._loaded && STL.fpCalendar._userPickedDate);
      var prevGenAt = STL.fpCalendar._generatedAt || '';
      var isStaticHost = typeof location !== 'undefined' &&
        (/\.github\.io$/i.test(location.hostname) || location.protocol === 'file:');

      var p = (async function() {
        if (forceRefresh && STL.fpCalendar._loaded) {
          STL.fpCalendar._refreshing = true;
          STL.fpCalendar.render();
        }
        try {
          var data = null;
          if (!isStaticHost) {
            try {
              var apiUrl = '/api/former-players-calendar' + (forceRefresh ? '?refresh=1' : '');
              var apiResp = await fetch(apiUrl, { cache: 'no-store' });
              if (apiResp && apiResp.ok) {
                data = await apiResp.json();
              }
            } catch (eApi) {}
          }
          if (!data || !Array.isArray(data.entries)) {
            var staticUrl = 'data/former-players-calendar.json' + (forceRefresh ? ('?t=' + Date.now()) : '');
            var resp = await fetch(staticUrl, { cache: 'no-store' });
            if (!resp || !resp.ok) throw new Error('HTTP ' + (resp ? resp.status : 0));
            data = await resp.json();
          }
          STL.fpCalendar._applyPayload(data, preserveView);
          if (!isStaticHost) {
            STL.fpCalendar._schedulePollIfRefreshing(data, prevGenAt || data.generated_at || '');
          }
        } catch (err) {
          STL.fpCalendar._refreshing = false;
          if (STL.fpCalendar._loaded) {
            STL.fpCalendar.render();
          } else if (STL.fpCalendar._root) {
            STL.fpCalendar._root.innerHTML =
              '<div class="fp-cal-card"><div class="fp-cal-empty">Unable to load former player game logs right now.</div></div>';
          }
        }
      })();
      STL.fpCalendar._loadPromise = p;
      return p;
    },

    _filteredEntries: function(ignoreTeam, ignoreLeague) {
      var sel = ignoreTeam ? 'all' : STL.fpCalendar._activeTeam;
      var selLg = ignoreLeague ? 'all' : STL.fpCalendar._activeLeague;
      var hlOnly = STL.fpCalendar._hlOnly;
      var q = normStr(STL.fpCalendar._query.trim());
      var pmap = STL.fpCalendar._playersById;
      return STL.fpCalendar._entries.filter(function(e) {
        if (sel !== 'all' && e.t !== sel) return false;
        if (selLg !== 'all' && String(e.lg || '') !== selLg) return false;
        if (hlOnly && (e.up || !e.hl)) return false;
        if (q) {
          var p = pmap[e.p] || {};
          var stInfo = resolveStream(e);
          var hay = normStr([p.name, p.position, e.c, e.o, e.lg, e.s, e.br, stInfo ? stInfo.label : '', e.up ? 'upcoming scheduled stream watch' : '', p.currentTeam].join(' '));
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      });
    },

    _monthKeys: function(entries) {
      var set = {};
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].d) set[entries[i].d.slice(0, 7)] = true;
      }
      return Object.keys(set).sort();
    },

    _ensureUsefulMonth: function() {
      var list = STL.fpCalendar._filteredEntries(false);
      var todayIso = toLocalIso(new Date());
      var todayMk = todayIso.slice(0, 7);
      var mk = STL.fpCalendar._year + '-' + pad2(STL.fpCalendar._month + 1);
      var curDates = list.filter(function(e) { return e.d.slice(0, 7) === mk; });
      if (curDates.length) {
        var selOk = curDates.some(function(e) { return e.d === STL.fpCalendar._selectedDate; });
        if (!selOk) {
          var pick = curDates.find(function(e) { return e.d >= todayIso; }) || curDates[0];
          STL.fpCalendar._selectedDate = pick.d;
        }
        return;
      }
      var keys = STL.fpCalendar._monthKeys(list);
      if (!keys.length) return;
      var target = keys.indexOf(todayMk) !== -1
        ? todayMk
        : (keys.find(function(k) { return k > todayMk; }) || keys[keys.length - 1]);
      var parts = target.split('-');
      STL.fpCalendar._year = parseInt(parts[0], 10);
      STL.fpCalendar._month = parseInt(parts[1], 10) - 1;
      var targetDates = list.filter(function(e) { return e.d.slice(0, 7) === target; }).sort(function(a, b) {
        return a.d < b.d ? -1 : (a.d > b.d ? 1 : 0);
      });
      if (targetDates.length) {
        var tPick = (target === todayMk)
          ? (targetDates.find(function(e) { return e.d === todayIso; }) || targetDates.find(function(e) { return e.d > todayIso; }) || targetDates[targetDates.length - 1])
          : targetDates[0];
        STL.fpCalendar._selectedDate = tPick.d;
      }
    },

    _summarizeRecord: function(entries) {
      var w = 0, l = 0, d = 0, finals = 0, upcoming = 0, hl = 0;
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (e.up) {
          upcoming++;
          continue;
        }
        finals++;
        if (e.hl) hl++;
        var r = String(e.r || '').toUpperCase();
        if (r === 'W') w++;
        else if (r === 'L' || r === 'OTL' || r === 'SOL') l++;
        else if (r === 'D' || r === 'T') d++;
      }
      return { w: w, l: l, d: d, finals: finals, upcoming: upcoming, hl: hl };
    },

    _renderRow: function(e) {
      var p = STL.fpCalendar._playersById[e.p] || {};
      var name = p.name || e.p;
      var initials = p.initials || name.split(/\s+/).map(function(w) { return w[0]; }).join('').slice(0, 2).toUpperCase();
      var tc = TEAM_CLASS[e.t] || '';
      var teamLabel = TEAM_SHORT[e.t] || e.t.toUpperCase();
      var vs = e.h ? 'vs' : '@';
      var link = e.u ? safeUrl(e.u) : (p.profileUrl ? safeUrl(p.profileUrl) : '');
      var isUp = !!e.up;

      var avatar = '<div class="fp-log-avatar' + (p.headshot ? '' : ' is-fallback') + '">' +
        (p.headshot ? '<img src="' + escHtml(p.headshot) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '') +
        '<div class="fp-mono" aria-hidden="true">' + escHtml(initials) + '</div>' +
      '</div>';

      var rightHtml = '';
      var statHtml = '';
      if (isUp) {
        var timeStr = fmtTime(e.dt);
        var dtMs = e.dt ? new Date(e.dt).getTime() : NaN;
        var nowMs = Date.now();
        var isFinalPending = isFinite(dtMs) && (nowMs - dtMs) > 4 * 3600000;
        var isInProgress = isFinite(dtMs) && !isFinalPending && nowMs >= dtMs;
        var upStatus = isFinalPending
          ? 'Final pending'
          : (isInProgress ? 'In progress' : ('Upcoming &middot; ' + (e.h ? 'Home' : 'Away')));
        var linkLabel = e.u ? (isFinalPending ? 'Box' : (isInProgress ? 'Live' : 'Preview')) : 'Profile';
        var stInfo = resolveStream(e);
        var streamHtml = '';
        if (stInfo && stInfo.label) {
          if (stInfo.url) {
            streamHtml = '<div class="fp-log-stream">Stream: <a href="' + escHtml(safeUrl(stInfo.url)) + '" target="_blank" rel="noopener">' + escHtml(stInfo.label) + ' &#8599;</a></div>';
          } else {
            streamHtml = '<div class="fp-log-stream is-plain">' + escHtml(stInfo.label) + '</div>';
          }
        }
        statHtml = '<div class="fp-log-stat is-up">' + upStatus + '</div>' + streamHtml;
        rightHtml =
          (timeStr ? '<div class="fp-log-time">' + escHtml(timeStr) + '</div>' : '<div class="fp-log-time">TBD</div>') +
          '<div class="fp-log-matchup">' + escHtml(e.c + ' ' + vs + ' ' + e.o) + '</div>' +
          (link ? '<a class="fp-log-link" href="' + escHtml(link) + '" target="_blank" rel="noopener">' + linkLabel + ' &rarr;</a>' : '');
      } else {
        var resCls = resultClass(e.r);
        var resLabel = [e.r, e.sc].filter(Boolean).join(' ');
        var fLinkLabel = e.u ? 'Box' : 'Profile';
        statHtml = '<div class="fp-log-stat">' + escHtml(e.s || 'Played') + '</div>';
        rightHtml =
          (resLabel ? '<div class="fp-log-res ' + resCls + '">' + escHtml(resLabel) + '</div>' : '') +
          '<div class="fp-log-matchup">' + escHtml(e.c + ' ' + vs + ' ' + e.o) + '</div>' +
          (link ? '<a class="fp-log-link" href="' + escHtml(link) + '" target="_blank" rel="noopener">' + fLinkLabel + ' &rarr;</a>' : '');
      }

      return '<div class="fp-log-row ' + escHtml(tc) + (e.hl ? ' is-hl' : '') + (isUp ? ' is-upcoming' : '') + '">' +
        avatar +
        '<div class="fp-log-main">' +
          '<div class="fp-log-kicker">' +
            '<span class="dot" aria-hidden="true"></span>' +
            '<span>' + escHtml(teamLabel) + '</span>' +
            '<span>&middot;</span>' +
            '<span>' + escHtml(e.lg || '') + '</span>' +
            (p.position ? '<span>&middot;</span><span>' + escHtml(p.position) + '</span>' : '') +
          '</div>' +
          '<div class="fp-log-name">' + escHtml(name) +
            (!isUp && e.hl ? '<span class="fp-log-star" title="Standout game" aria-label="Standout game">&#9733;</span>' : '') +
          '</div>' +
          statHtml +
        '</div>' +
        '<div class="fp-log-right">' + rightHtml + '</div>' +
      '</div>';
    },

    _sortFinals: function(arr) {
      return arr.slice().sort(function(a, b) {
        return (b.hl - a.hl) || String(a.t).localeCompare(String(b.t));
      });
    },

    _sortUpcoming: function(arr) {
      return arr.slice().sort(function(a, b) {
        var ta = a.dt ? new Date(a.dt).getTime() : 0;
        var tb = b.dt ? new Date(b.dt).getTime() : 0;
        if (ta !== tb) return ta - tb;
        return String(a.t).localeCompare(String(b.t));
      });
    },

    _wireAvatarFallbacks: function(root) {
      var imgs = root.querySelectorAll('.fp-log-avatar img');
      for (var i = 0; i < imgs.length; i++) {
        (function(img) {
          if (img.complete && img.naturalWidth === 0) img.parentNode.classList.add('is-fallback');
          img.addEventListener('error', function() {
            if (img.parentNode) img.parentNode.classList.add('is-fallback');
          });
        })(imgs[i]);
      }
    },

    render: function() {
      var root = STL.fpCalendar._root;
      if (!root || !STL.fpCalendar._loaded) return;

      var y = STL.fpCalendar._year;
      var m = STL.fpCalendar._month;
      var mk = y + '-' + pad2(m + 1);
      var todayIso = toLocalIso(new Date());
      var isThisMonth = todayIso.slice(0, 7) === mk;

      var allNoTeam = STL.fpCalendar._filteredEntries(true, false);
      var teamCounts = { all: allNoTeam.length };
      allNoTeam.forEach(function(e) { teamCounts[e.t] = (teamCounts[e.t] || 0) + 1; });

      var allNoLeague = STL.fpCalendar._filteredEntries(false, true);
      var leagueCounts = {};
      allNoLeague.forEach(function(e) {
        var lg = String(e.lg || '').trim();
        if (lg) leagueCounts[lg] = (leagueCounts[lg] || 0) + 1;
      });
      var lgOrder = ['LIDOM', 'LBPRC', 'LVBP', 'LMP', 'MLB', 'LMB', 'KBO', 'NPB', 'NHL', 'MLS', 'NFL'];
      var lgKeys = Object.keys(leagueCounts).sort(function(a, b) {
        var ia = lgOrder.indexOf(a);
        var ib = lgOrder.indexOf(b);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return leagueCounts[b] - leagueCounts[a] || a.localeCompare(b);
      });
      if (STL.fpCalendar._activeLeague !== 'all' && !leagueCounts[STL.fpCalendar._activeLeague]) {
        STL.fpCalendar._activeLeague = 'all';
      }

      var filtered = STL.fpCalendar._filteredEntries(false, false);
      var monthEntries = filtered.filter(function(e) { return e.d.slice(0, 7) === mk; });
      var byDate = {};
      monthEntries.forEach(function(e) {
        if (!byDate[e.d]) byDate[e.d] = [];
        byDate[e.d].push(e);
      });

      var rec = STL.fpCalendar._summarizeRecord(monthEntries);
      var recParts = [];
      if (rec.finals > 0) {
        recParts.push(rec.finals + (rec.finals === 1 ? ' final' : ' finals'));
        var rStr = rec.d > 0 ? (rec.w + '-' + rec.l + '-' + rec.d) : (rec.w + '-' + rec.l);
        recParts.push('Teams ' + rStr);
        if (rec.hl > 0) recParts.push(rec.hl + ' standout');
      }
      if (rec.upcoming > 0) {
        recParts.push(rec.upcoming + ' upcoming');
      }
      if (!recParts.length) recParts.push('0 games');

      var legendParts = [];
      if (rec.finals > 0 || !rec.upcoming) legendParts.push('&#9733; Highlight game');
      if (rec.upcoming > 0) legendParts.push('Dashed = upcoming');

      var tabsHtml = TEAM_META.filter(function(tm) {
        return tm.key === 'all' || STL.fpCalendar._entries.some(function(e) { return e.t === tm.key; });
      }).map(function(tm) {
        var active = STL.fpCalendar._activeTeam === tm.key;
        return '<button type="button" class="fp-cal-team-btn ' + escHtml(tm.teamClass) + (active ? ' active' : '') + '" data-fp-team="' + escHtml(tm.key) + '">' +
          (tm.teamClass ? '<span class="dot" aria-hidden="true"></span>' : '') +
          '<span>' + escHtml(tm.label) + '</span>' +
          '<span class="cnt">' + (teamCounts[tm.key] || 0) + '</span>' +
        '</button>';
      }).join('');

      var bodyHtml = '';
      if (STL.fpCalendar._view === 'month') {
        var firstDow = new Date(y, m, 1).getDay();
        var daysInMonth = new Date(y, m + 1, 0).getDate();
        var wdHtml = WEEKDAYS.map(function(w) { return '<div class="fp-cal-wd">' + w + '</div>'; }).join('');
        var cells = '';
        for (var p = 0; p < firstDow; p++) cells += '<div class="fp-cal-pad" aria-hidden="true"></div>';
        for (var day = 1; day <= daysInMonth; day++) {
          var iso = y + '-' + pad2(m + 1) + '-' + pad2(day);
          var list = byDate[iso] || [];
          var daySum = STL.fpCalendar._summarizeRecord(list);
          var hasHl = daySum.hl > 0;
          var cls = ['fp-cal-day'];
          if (daySum.finals > 0) cls.push('has-games');
          else if (daySum.upcoming > 0) cls.push('has-upcoming');
          if (daySum.finals > 0 && daySum.upcoming > 0) cls.push('has-mixed');
          if (iso === todayIso) cls.push('is-today');
          if (iso === STL.fpCalendar._selectedDate) cls.push('is-selected');

          var tagsHtml = '';
          var dotsHtml = '';
          var sumHtml = '';
          if (list.length) {
            var perTeam = {};
            list.forEach(function(e) { perTeam[e.t] = (perTeam[e.t] || 0) + 1; });
            var tk = Object.keys(perTeam).sort(function(a, b) { return perTeam[b] - perTeam[a]; });
            tagsHtml = '<div class="fp-cal-day-tags">' +
              tk.slice(0, 3).map(function(t) {
                return '<div class="fp-cal-day-tag ' + escHtml(TEAM_CLASS[t] || '') + '"><span>' + escHtml(TEAM_SHORT[t] || t) + '</span><span>' + perTeam[t] + '</span></div>';
              }).join('') +
            '</div>';
            dotsHtml = '<div class="fp-cal-day-dots">' +
              tk.slice(0, 4).map(function(t) {
                return '<span class="fp-cal-day-dot ' + escHtml(TEAM_CLASS[t] || '') + '"></span>';
              }).join('') +
            '</div>';
            if (STL.fpCalendar._activeTeam !== 'all' && daySum.finals > 0) {
              var rtxt = daySum.d > 0 ? (daySum.w + '-' + daySum.l + '-' + daySum.d) : (daySum.w + '-' + daySum.l);
              sumHtml = '<div class="fp-cal-day-summary">' + rtxt + (daySum.upcoming > 0 ? (' · +' + daySum.upcoming) : '') + '</div>';
            } else if (daySum.finals > 0 && daySum.upcoming > 0) {
              sumHtml = '<div class="fp-cal-day-summary">' + daySum.finals + 'F · ' + daySum.upcoming + 'U</div>';
            } else if (daySum.finals > 0) {
              sumHtml = '<div class="fp-cal-day-summary">' + daySum.finals + ' G</div>';
            } else {
              sumHtml = '<div class="fp-cal-day-summary is-up">' + daySum.upcoming + ' UP</div>';
            }
          }

          var ariaBits = [MONTHS[m] + ' ' + day];
          if (daySum.finals > 0) ariaBits.push(daySum.finals + (daySum.finals === 1 ? ' final' : ' finals'));
          if (daySum.upcoming > 0) ariaBits.push(daySum.upcoming + ' upcoming');
          if (!list.length) ariaBits.push('no alumni games');

          cells += '<button type="button" class="' + cls.join(' ') + '" data-fp-date="' + iso + '" aria-label="' + escHtml(ariaBits.join(', ')) + '">' +
            '<div class="fp-cal-day-top">' +
              '<span class="fp-cal-num">' + day + '</span>' +
              (hasHl ? '<span class="fp-cal-hl-dot" aria-hidden="true">&#9733;</span>' : '') +
            '</div>' +
            tagsHtml +
            dotsHtml +
            sumHtml +
          '</button>';
        }

        bodyHtml += '<div class="fp-cal-weekdays" aria-hidden="true">' + wdHtml + '</div>' +
          '<div class="fp-cal-grid">' + cells + '</div>';

        // Selected day agenda
        if (!monthEntries.length) {
          bodyHtml += STL.fpCalendar._renderEmptyJump(filtered, mk);
        } else {
          var selIso = STL.fpCalendar._selectedDate;
          if (selIso.slice(0, 7) !== mk) {
            selIso = monthEntries[0].d;
            STL.fpCalendar._selectedDate = selIso;
          }
          var selList = byDate[selIso] || [];
          var selFinals = STL.fpCalendar._sortFinals(selList.filter(function(e) { return !e.up; }));
          var selUp = STL.fpCalendar._sortUpcoming(selList.filter(function(e) { return !!e.up; }));
          var sr = STL.fpCalendar._summarizeRecord(selList);
          var srParts = [];
          if (sr.finals > 0) {
            srParts.push(sr.finals + (sr.finals === 1 ? ' final' : ' finals'));
            srParts.push(sr.d > 0 ? (sr.w + '-' + sr.l + '-' + sr.d) : (sr.w + '-' + sr.l));
          }
          if (sr.upcoming > 0) {
            srParts.push(sr.upcoming + ' upcoming');
          }
          var srTxt = srParts.join(' \u00B7 ');

          var agendaBody = '';
          if (!selList.length) {
            agendaBody = '<div class="fp-cal-empty" style="padding:10px 4px 2px;">No former St. Louis player games on this date.</div>';
          } else if (selFinals.length && selUp.length) {
            agendaBody = '<div class="fp-cal-agenda-sub">Final &amp; Stats</div>' +
              selFinals.map(STL.fpCalendar._renderRow).join('') +
              '<div class="fp-cal-agenda-sub">Upcoming</div>' +
              selUp.map(STL.fpCalendar._renderRow).join('');
          } else if (selFinals.length) {
            agendaBody = selFinals.map(STL.fpCalendar._renderRow).join('');
          } else {
            agendaBody = selUp.map(STL.fpCalendar._renderRow).join('');
          }

          bodyHtml += '<div class="fp-cal-agenda">' +
            '<div class="fp-cal-agenda-head">' +
              '<div class="fp-cal-agenda-title">' + escHtml(fmtHeading(selIso)) + '</div>' +
              (srTxt ? '<div class="fp-cal-agenda-meta">' + escHtml(srTxt) + '</div>' : '') +
            '</div>' +
            agendaBody +
          '</div>';
        }
      } else {
        if (!monthEntries.length) {
          bodyHtml += STL.fpCalendar._renderEmptyJump(filtered, mk);
        } else {
          var upDays = Object.keys(byDate).filter(function(dk) {
            return byDate[dk].some(function(e) { return !!e.up; });
          }).sort();
          var finalDays = Object.keys(byDate).filter(function(dk) {
            return byDate[dk].some(function(e) { return !e.up; });
          }).sort().reverse();

          var renderDayGroup = function(dk, rows, labelSuffix) {
            var dr = STL.fpCalendar._summarizeRecord(rows);
            var hBits = [fmtHeading(dk)];
            if (dr.finals > 0) hBits.push(dr.finals + (dr.finals === 1 ? ' final' : ' finals') + ' (' + (dr.d > 0 ? dr.w + '-' + dr.l + '-' + dr.d : dr.w + '-' + dr.l) + ')');
            else if (dr.upcoming > 0) hBits.push(dr.upcoming + ' upcoming');
            if (labelSuffix) hBits.push(labelSuffix);
            return '<div class="fp-cal-list-grp">' +
              '<div class="fp-cal-list-day' + (dr.finals === 0 ? ' is-up' : '') + '">' + escHtml(hBits.join(' \u00B7 ')) + '</div>' +
              rows.map(STL.fpCalendar._renderRow).join('') +
            '</div>';
          };

          var listHtml = '';
          if (upDays.length) {
            if (finalDays.length) listHtml += '<div class="fp-cal-agenda-sub" style="margin-top:4px;">Upcoming</div>';
            listHtml += upDays.map(function(dk) {
              return renderDayGroup(dk, STL.fpCalendar._sortUpcoming(byDate[dk].filter(function(e) { return !!e.up; })));
            }).join('');
          }
          if (finalDays.length) {
            if (upDays.length) listHtml += '<div class="fp-cal-agenda-sub" style="margin-top:16px;">Final &amp; Stats</div>';
            listHtml += finalDays.map(function(dk) {
              return renderDayGroup(dk, STL.fpCalendar._sortFinals(byDate[dk].filter(function(e) { return !e.up; })));
            }).join('');
          }
          bodyHtml += listHtml;
        }
      }

      var genStr = '';
      if (STL.fpCalendar._generatedAt) {
        var gd = new Date(STL.fpCalendar._generatedAt);
        if (isFinite(gd)) {
          genStr = 'Updated ' + gd.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
        }
      }
      if (STL.fpCalendar._refreshing) {
        genStr = (genStr ? genStr + ' · ' : '') + 'Checking for completed games...';
      }

      root.innerHTML =
        '<div class="fp-cal-card">' +
          '<div class="fp-cal-top">' +
            '<div>' +
              '<div class="fp-cal-title">Alumni Game Calendar</div>' +
              '<div class="fp-cal-sub">Daily stats, team results &amp; upcoming schedules</div>' +
            '</div>' +
            '<div class="fp-cal-controls-r">' +
              '<div class="fp-cal-view-switch" role="tablist" aria-label="Calendar view">' +
                '<button type="button" role="tab" aria-selected="' + (STL.fpCalendar._view === 'month' ? 'true' : 'false') + '" class="fp-cal-view-btn' + (STL.fpCalendar._view === 'month' ? ' active' : '') + '" data-fp-view="month">Month</button>' +
                '<button type="button" role="tab" aria-selected="' + (STL.fpCalendar._view === 'list' ? 'true' : 'false') + '" class="fp-cal-view-btn' + (STL.fpCalendar._view === 'list' ? ' active' : '') + '" data-fp-view="list">List</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="fp-cal-teams" role="tablist" aria-label="Filter calendar by former St. Louis team">' + tabsHtml + '</div>' +
          (lgKeys.length > 1
            ? '<div class="fp-cal-leagues" role="tablist" aria-label="Filter calendar by league">' +
                '<button type="button" class="fp-cal-lg-btn' + (STL.fpCalendar._activeLeague === 'all' ? ' active' : '') + '" data-fp-lg="all">All Leagues</button>' +
                lgKeys.map(function(lg) {
                  var act = STL.fpCalendar._activeLeague === lg;
                  return '<button type="button" class="fp-cal-lg-btn' + (act ? ' active' : '') + '" data-fp-lg="' + escHtml(lg) + '">' + escHtml(lg) + ' <span class="cnt">' + leagueCounts[lg] + '</span></button>';
                }).join('') +
              '</div>'
            : '') +
          '<div class="fp-cal-filter-row">' +
            '<input type="search" class="fp-cal-search" id="fpCalSearch" placeholder="Filter by player, club, league, or stat..." value="' + escHtml(STL.fpCalendar._query) + '" aria-label="Filter alumni calendar">' +
            '<label class="fp-cal-hl-toggle"><input type="checkbox" id="fpCalHlCheck"' + (STL.fpCalendar._hlOnly ? ' checked' : '') + '><span>&#9733; Standouts only</span></label>' +
          '</div>' +
          '<div class="fp-cal-nav">' +
            '<button type="button" class="fp-cal-nav-btn" data-fp-step="-1" aria-label="Previous month">&lsaquo;</button>' +
            '<div class="fp-cal-month">' + escHtml(MONTHS[m] + ' ' + y) + '</div>' +
            '<div class="fp-cal-nav-grp">' +
              '<button type="button" class="fp-cal-today-btn" data-fp-today="1"' + (isThisMonth ? ' disabled' : '') + '>Today</button>' +
              '<button type="button" class="fp-cal-nav-btn" data-fp-step="1" aria-label="Next month">&rsaquo;</button>' +
            '</div>' +
          '</div>' +
          '<div class="fp-cal-meta">' +
            '<span>' + escHtml(recParts.join(' \u00B7 ')) + '</span>' +
            '<span>' + legendParts.join(' &middot; ') + '</span>' +
          '</div>' +
          bodyHtml +
          '<div class="fp-cal-foot">Includes completed game logs, upcoming schedules, and US streaming info across MLB (team YouTube), Winter Leagues (LIDOM/LMP team YouTube, LVBP on BeisbolPlay), LMB (Jonr&oacute;n.TV), KBO (SOOP), NHL, MLS &amp; global soccer, and NFL.' + (genStr ? ' &middot; ' + escHtml(genStr) : '') + '</div>' +
        '</div>';

      STL.fpCalendar._wireAvatarFallbacks(root);
      STL.fpCalendar._bindHandlers(root);
    },

    _renderEmptyJump: function(filtered, mk) {
      var keys = STL.fpCalendar._monthKeys(filtered);
      var prevKey = null, nextKey = null;
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] < mk) prevKey = keys[i];
        else if (keys[i] > mk && !nextKey) nextKey = keys[i];
      }
      var btns = '';
      if (prevKey) {
        var pp = prevKey.split('-');
        var pc = filtered.filter(function(e) { return e.d.slice(0, 7) === prevKey; }).length;
        btns += '<button type="button" class="fp-cal-jump-btn" data-fp-jump="' + escHtml(prevKey) + '">&larr; ' + escHtml(MONTHS_SHORT[parseInt(pp[1], 10) - 1] + ' ' + pp[0] + ' (' + pc + ')') + '</button>';
      }
      if (nextKey) {
        var np = nextKey.split('-');
        var nc = filtered.filter(function(e) { return e.d.slice(0, 7) === nextKey; }).length;
        btns += '<button type="button" class="fp-cal-jump-btn" data-fp-jump="' + escHtml(nextKey) + '">' + escHtml(MONTHS_SHORT[parseInt(np[1], 10) - 1] + ' ' + np[0] + ' (' + nc + ')') + ' &rarr;</button>';
      }
      return '<div class="fp-cal-empty">No alumni games scheduled or logged for this filter in ' + escHtml(MONTHS[STL.fpCalendar._month] + ' ' + STL.fpCalendar._year) + '.' +
        (btns ? '<div class="fp-cal-jumps">' + btns + '</div>' : '') +
      '</div>';
    },

    _bindHandlers: function(root) {
      root.querySelectorAll('[data-fp-team]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.fpCalendar._activeTeam = btn.getAttribute('data-fp-team') || 'all';
          STL.fpCalendar._activeLeague = 'all';
          STL.fpCalendar._ensureUsefulMonth();
          STL.fpCalendar.render();
        });
      });
      root.querySelectorAll('[data-fp-lg]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.fpCalendar._activeLeague = btn.getAttribute('data-fp-lg') || 'all';
          STL.fpCalendar._ensureUsefulMonth();
          STL.fpCalendar.render();
        });
      });
      root.querySelectorAll('[data-fp-view]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.fpCalendar._view = btn.getAttribute('data-fp-view') === 'list' ? 'list' : 'month';
          STL.fpCalendar.render();
        });
      });
      root.querySelectorAll('[data-fp-step]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.fpCalendar._userPickedDate = true;
          var d = new Date(STL.fpCalendar._year, STL.fpCalendar._month + parseInt(btn.getAttribute('data-fp-step'), 10), 1);
          STL.fpCalendar._year = d.getFullYear();
          STL.fpCalendar._month = d.getMonth();
          var mk = STL.fpCalendar._year + '-' + pad2(STL.fpCalendar._month + 1);
          var list = STL.fpCalendar._filteredEntries(false).filter(function(e) { return e.d.slice(0, 7) === mk; });
          STL.fpCalendar._selectedDate = list.length ? list[0].d : (mk + '-01');
          STL.fpCalendar.render();
        });
      });
      var todayBtn = root.querySelector('[data-fp-today]');
      if (todayBtn) {
        todayBtn.addEventListener('click', function() {
          STL.fpCalendar._userPickedDate = true;
          var now = new Date();
          STL.fpCalendar._year = now.getFullYear();
          STL.fpCalendar._month = now.getMonth();
          STL.fpCalendar._selectedDate = toLocalIso(now);
          STL.fpCalendar.render();
        });
      }
      root.querySelectorAll('[data-fp-date]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.fpCalendar._userPickedDate = true;
          STL.fpCalendar._selectedDate = btn.getAttribute('data-fp-date');
          STL.fpCalendar.render();
        });
      });
      root.querySelectorAll('[data-fp-jump]').forEach(function(btn) {
        btn.addEventListener('click', function() {
          STL.fpCalendar._userPickedDate = true;
          var mk = btn.getAttribute('data-fp-jump');
          var parts = mk.split('-');
          STL.fpCalendar._year = parseInt(parts[0], 10);
          STL.fpCalendar._month = parseInt(parts[1], 10) - 1;
          var list = STL.fpCalendar._filteredEntries(false).filter(function(e) { return e.d.slice(0, 7) === mk; });
          if (list.length) STL.fpCalendar._selectedDate = list[0].d;
          STL.fpCalendar.render();
        });
      });
      var hlChk = root.querySelector('#fpCalHlCheck');
      if (hlChk) {
        hlChk.addEventListener('change', function() {
          STL.fpCalendar._hlOnly = !!hlChk.checked;
          STL.fpCalendar.render();
        });
      }
      var sInput = root.querySelector('#fpCalSearch');
      if (sInput) {
        sInput.addEventListener('input', function() {
          var pos = sInput.selectionStart;
          STL.fpCalendar._query = sInput.value || '';
          STL.fpCalendar.render();
          var next = root.querySelector('#fpCalSearch');
          if (next) {
            next.focus();
            try { next.setSelectionRange(pos, pos); } catch (e) {}
          }
        });
      }
    }
  };
})();
