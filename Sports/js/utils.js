window.STL = window.STL || {};

STL.utils = {

  escHtml: function(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  safeUrl: function(raw) {
    if (!raw) return '#';
    var href = String(raw).trim();
    if (href.charAt(0) === '/' || href.indexOf('./') === 0 || href.indexOf('../') === 0) return href;
    try {
      var parsed = new URL(href, window.location.href);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    } catch (e) {}
    return '#';
  },

  suffix: function(n) {
    const s = ['th','st','nd','rd'], v = n % 100;
    return s[(v - 20) % 10] || s[v] || s[0];
  },

  // Maps a card class to its AFFILIATES config key (null = no affiliates).
  affKey: function(cardClass) {
    if (cardClass === 'cardinals' || cardClass === 'blues' || cardClass === 'city-sc') return cardClass;
    return null;
  },

  // Invalid/missing input yields '' (never the literal "Invalid Date"),
  // so bad dates simply don't show up instead of rendering as errors.
  formatDateStr: function(dateStr, showYear) {
    if (dateStr == null || dateStr === '') return '';
    const d = new Date(dateStr);
    if (!isFinite(d)) return '';
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (showYear) opts.year = 'numeric';
    return d.toLocaleDateString('en-US', opts);
  },

  formatTimeStr: function(dateStr) {
    if (dateStr == null || dateStr === '') return '';
    const d = new Date(dateStr);
    if (!isFinite(d)) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  },

  isGameDay: function(event) {
    if (!event || !event.date) return false;
    const d = new Date(event.date);
    const now = new Date();
    return d.getFullYear() === now.getFullYear() &&
           d.getMonth() === now.getMonth() &&
           d.getDate() === now.getDate();
  },

  getScoreDisplay: function(competitor) {
    if (!competitor || competitor.score == null) return '0';
    if (typeof competitor.score === 'string') return competitor.score;
    if (typeof competitor.score === 'number') return String(competitor.score);
    if (competitor.score.displayValue != null) return competitor.score.displayValue;
    return String(competitor.score.value ?? '0');
  },

  findStat: function(stats, name) {
    const s = stats.find(s => s.name === name);
    return s ? s.value : null;
  },

  findStatValue: function(categories, catName, statName) {
    const cat = categories.find(c => c.name === catName);
    if (!cat) return 0;
    const s = cat.stats.find(s => s.name === statName);
    return s ? (s.value ?? 0) : 0;
  },

  determineStatus: function(team, lastGameEvent, upcomingEvent, teamNextEvent) {
    if (!upcomingEvent) {
      return { text: 'Offseason', className: 'status-offseason' };
    }
    const daysUntilNext = (new Date(upcomingEvent.date).getTime() - Date.now()) / 86400000;
    if (daysUntilNext > 14) {
      return { text: 'Offseason', className: 'status-offseason' };
    }
    const st = upcomingEvent.competitions?.[0]?.seasonType;
    if (st && st.name && st.name.toLowerCase().includes('playoff')) {
      return { text: 'Playoffs', className: 'status-playoffs' };
    }
    return { text: 'Active', className: 'status-active' };
  },

  parseStandingRank: function(text) {
    if (text == null || text === '') return null;
    if (typeof text === 'number' && isFinite(text) && text > 0) return Math.round(text);
    const m = String(text).trim().match(/^(\d+)(?:st|nd|rd|th)?\b/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return (isFinite(n) && n > 0) ? n : null;
  },

  trackStandingShift: function(cardClass, currRank, skipSave) {
    if (!cardClass || !currRank || currRank <= 0) return null;
    const key = 'stl_standing_snap_v1';
    let store = {};
    try {
      const raw = JSON.parse(localStorage.getItem(key));
      if (raw && typeof raw === 'object') store = raw;
    } catch (e) {}
    const cur = store[cardClass];
    const now = Date.now();
    const maxAgeMs = 7 * 86400000;
    if (!cur || !cur.rank) {
      if (!skipSave) {
        store[cardClass] = { rank: currRank, prevRank: null, changedAt: 0 };
        try { localStorage.setItem(key, JSON.stringify(store)); } catch (e) {}
      }
      return null;
    }
    if (cur.rank !== currRank) {
      const prevRank = cur.rank;
      if (!skipSave) {
        store[cardClass] = { rank: currRank, prevRank: prevRank, changedAt: now };
        try { localStorage.setItem(key, JSON.stringify(store)); } catch (e) {}
      }
      return { delta: prevRank - currRank, curr: currRank, prev: prevRank };
    }
    if (cur.prevRank && cur.prevRank !== currRank && cur.changedAt && (now - cur.changedAt < maxAgeMs)) {
      return { delta: cur.prevRank - currRank, curr: currRank, prev: cur.prevRank };
    }
    return null;
  },

  computeTeamTrend: function(opts) {
    const sport = opts.sport || '';
    const isMasl = !!opts.isMasl;
    const currRank = opts.rank != null ? opts.rank : STL.utils.parseStandingRank(opts.standing);
    const snapShift = (!opts.rankShift && currRank)
      ? STL.utils.trackStandingShift(opts.cardClass, currRank, !!opts.skipSnapshot)
      : null;
    const rankShift = (opts.rankShift && opts.rankShift.delta) ? opts.rankShift : snapShift;

    if (rankShift && rankShift.delta !== 0) {
      const up = rankShift.delta > 0;
      const abs = Math.abs(rankShift.delta);
      const sym = up ? '▲' : '▼';
      const title = (up ? 'Up ' : 'Down ') + abs + ' spot' + (abs > 1 ? 's' : '') + ' in standings' +
        (rankShift.prev && rankShift.curr
          ? ' (from ' + rankShift.prev + STL.utils.suffix(rankShift.prev) + ' to ' + rankShift.curr + STL.utils.suffix(rankShift.curr) + ')'
          : '');
      return {
        dir: up ? 'up' : 'down',
        sym: sym,
        headNote: sym + abs,
        rowNote: sym + abs,
        title: title
      };
    }

    const rateOfCounts = function(w, l, t, otl) {
      const n = w + l + t + otl;
      if (!n) return null;
      if (isMasl) return (w * 3 + otl) / (n * 3);
      if (sport === 'soccer') return (w * 3 + t) / (n * 3);
      if (sport === 'hockey') return (w * 2 + otl) / (n * 2);
      return (w + 0.5 * t) / n;
    };

    const tally = function(list) {
      let w = 0, l = 0, t = 0, otl = 0;
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        if (r === 'W') w++;
        else if (r === 'OTL') otl++;
        else if (r === 'D' || r === 'T') t++;
        else if (r === 'L') l++;
      }
      return { w: w, l: l, t: t, otl: otl };
    };

    const fmtRec = function(c) {
      if (sport === 'hockey' || isMasl) return c.w + '-' + c.l + '-' + c.otl;
      if (sport === 'soccer') return c.w + '-' + c.l + '-' + c.t;
      return c.t > 0 ? (c.w + '-' + c.l + '-' + c.t) : (c.w + '-' + c.l);
    };

    const seasonRate = opts.seasonRate;
    const gp = opts.gp || 0;
    const streak = opts.streak;

    if (opts.recent && !Array.isArray(opts.recent) && opts.recent.wins != null && seasonRate != null) {
      const rw = opts.recent.wins || 0, rl = opts.recent.losses || 0, rt = opts.recent.ties || 0;
      const rRate = rateOfCounts(rw, rl, rt, 0);
      if (rRate != null && Math.abs(rRate - seasonRate) >= 0.03) {
        const up = rRate > seasonRate;
        const sym = up ? '▲' : '▼';
        const lbl = opts.recent.label || ('L' + (rw + rl + rt));
        const rStr = rw + '-' + rl + (rt ? '-' + rt : '');
        return {
          dir: up ? 'up' : 'down',
          sym: sym,
          headNote: sym,
          rowNote: sym + ' ' + lbl + ' ' + rStr,
          title: (up ? 'Trending up: ' : 'Trending down: ') + lbl + ' ' + rStr + ' vs season pace'
        };
      }
    }

    if (Array.isArray(opts.recent) && opts.recent.length >= 3 && seasonRate != null) {
      const l5 = opts.recent.slice(0, 5);
      const c5 = tally(l5);
      const r5 = rateOfCounts(c5.w, c5.l, c5.t, c5.otl);
      if (r5 != null && Math.abs(r5 - seasonRate) >= 0.03) {
        const up = r5 > seasonRate;
        const sym = up ? '▲' : '▼';
        const recStr = fmtRec(c5);
        return {
          dir: up ? 'up' : 'down',
          sym: sym,
          headNote: sym,
          rowNote: sym + ' L' + l5.length + ' ' + recStr,
          title: (up ? 'Trending up: ' : 'Trending down: ') + recStr + ' in last ' + l5.length + ' vs season pace'
        };
      }
      const l3 = opts.recent.slice(0, 3);
      const c3 = tally(l3);
      const r3 = rateOfCounts(c3.w, c3.l, c3.t, c3.otl);
      if (r3 != null && Math.abs(r3 - seasonRate) >= 0.05) {
        const up = r3 > seasonRate;
        const sym = up ? '▲' : '▼';
        const recStr = fmtRec(c3);
        return {
          dir: up ? 'up' : 'down',
          sym: sym,
          headNote: sym,
          rowNote: sym + ' L' + l3.length + ' ' + recStr,
          title: (up ? 'Trending up: ' : 'Trending down: ') + recStr + ' in last ' + l3.length + ' vs season pace'
        };
      }
    }

    if (streak != null && streak !== 0 && (Math.abs(streak) >= 2 || (gp > 0 && gp <= 2))) {
      const up = streak > 0;
      const sym = up ? '▲' : '▼';
      const sTag = (up ? 'W' : 'L') + Math.abs(streak);
      return {
        dir: up ? 'up' : 'down',
        sym: sym,
        headNote: sym,
        rowNote: sym + ' ' + sTag,
        title: (up ? 'Trending up: ' : 'Trending down: ') + Math.abs(streak) + '-game ' + (up ? 'win' : 'loss') + ' streak'
      };
    }

    return { dir: 'flat', sym: '', headNote: '', rowNote: '', title: '' };
  }
};
