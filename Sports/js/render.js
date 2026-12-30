window.STL = window.STL || {};

STL.render = {

  trendArrowHtml: function(trend) {
    if (!trend || !trend.headNote) return '';
    const cls = trend.dir === 'up' ? 'trend-up' : 'trend-down';
    const esc = STL.utils.escHtml;
    return '<span class="trend-arrow ' + cls + '" title="' + esc(trend.title) + '" aria-label="' + esc(trend.title) + '">' + esc(trend.headNote) + '</span>';
  },

  trendInlineHtml: function(trend) {
    if (!trend || !trend.rowNote) return '';
    const cls = trend.dir === 'up' ? 'trend-up' : 'trend-down';
    const esc = STL.utils.escHtml;
    return ' <span class="trend-inline ' + cls + '" title="' + esc(trend.title) + '">' + esc(trend.rowNote) + '</span>';
  },

  isOthersMode: function() {
    return !!document.getElementById('logoGrid');
  },

  calendarLinkHtml: function(team) {
    if (!document.getElementById('scheduleCalendar') || !team || !team.cardClass) return '';
    if (team.manual || team.optimx) return '';
    const esc = STL.utils.escHtml;
    return '<button type="button" class="cal-card-link-btn" onclick="STL.calendar && STL.calendar.focusTeam(\'' + esc(team.cardClass) + '\')">Calendar</button>';
  },

  selectOtherTeam: function(cardClass, opts) {
    if (!STL.render.isOthersMode()) return;
    const prev = window._selectedOtherTeam || null;
    let next = cardClass || null;
    if (next && next === prev && !(opts && opts.force)) {
      next = null;
    }
    if (next) {
      const targetTile = document.getElementById('logoTile-' + next);
      const targetCard = document.getElementById('card-' + next);
      if (!targetTile || !targetCard || targetCard.classList.contains('idle-hidden')) {
        next = null;
      }
    }
    window._selectedOtherTeam = next;

    const logoGrid = document.getElementById('logoGrid');
    if (logoGrid) {
      logoGrid.querySelectorAll('.logo-tile').forEach(function(tile) {
        const active = tile.dataset.card === next;
        tile.classList.toggle('active', active);
        tile.setAttribute('aria-expanded', active ? 'true' : 'false');
      });
    }

    const grid = document.getElementById('cardGrid');
    let selectedCard = null;
    if (grid) {
      grid.querySelectorAll('.teamcard').forEach(function(card) {
        const sel = !!(next && card.id === 'card-' + next && !card.classList.contains('idle-hidden'));
        card.classList.toggle('other-selected', sel);
        card.classList.toggle('open', sel);
        const btn = card.querySelector('.details-btn');
        if (btn) btn.textContent = sel ? '\u2013 close' : '+ details';
        if (sel) selectedCard = card;
      });
    }

    const promptEl = document.getElementById('otherPrompt');
    if (promptEl) {
      promptEl.style.display = next ? 'none' : '';
    }

    if (selectedCard) {
      if (window.STL && STL.dashboard && STL.dashboard.updateCountdowns) {
        STL.dashboard.updateCountdowns();
      }
      if (!(opts && opts.skipScroll)) {
        requestAnimationFrame(function() {
          const rect = selectedCard.getBoundingClientRect();
          if (rect.top > window.innerHeight - 110 || rect.top < 0) {
            selectedCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        });
      }
    }
  },

  _readTileSnaps: function() {
    try {
      const raw = JSON.parse(localStorage.getItem('stl_tile_snap_v1'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch (e) { return {}; }
  },

  _writeTileSnap: function(cardClass, snap) {
    try {
      const all = STL.render._readTileSnaps();
      all[cardClass] = snap;
      localStorage.setItem('stl_tile_snap_v1', JSON.stringify(all));
    } catch (e) {}
  },

  syncOtherTile: function(team, recText, statusClass) {
    if (!STL.render.isOthersMode()) return;
    const tile = document.getElementById('logoTile-' + team.cardClass);
    if (!tile) return;
    const isLive = String(statusClass || '').includes('status-live');
    const isOffseason = String(statusClass || '').includes('status-offseason');
    tile.classList.toggle('is-live', isLive);
    tile.classList.toggle('is-offseason', isOffseason);
    const liveBadge = document.getElementById('tileLive-' + team.cardClass);
    if (liveBadge) liveBadge.style.display = isLive ? '' : 'none';
    const recEl = document.getElementById('tileRec-' + team.cardClass);
    const compact = recText ? String(recText).replace(/\s*\([^)]*\)\s*$/, '').trim() : '';
    if (recEl) {
      recEl.textContent = compact || '\u2014';
    }
    if (compact || statusClass) {
      STL.render._writeTileSnap(team.cardClass, {
        rec: compact,
        live: isLive,
        offseason: isOffseason,
        at: Date.now()
      });
    }
  },

  buildCards: function(teams) {
    const grid = document.getElementById('cardGrid');
    const logoGrid = document.getElementById('logoGrid');
    const othersMode = STL.render.isOthersMode();
    const snaps = othersMode ? STL.render._readTileSnaps() : {};
    grid.innerHTML = '';
    if (logoGrid) logoGrid.innerHTML = '';
    const list = teams || STL.dashboard.teamList();
    const esc = STL.utils.escHtml;
    list.forEach(t => {
      if (othersMode && logoGrid) {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'logo-tile team-' + t.cardClass;
        tile.id = 'logoTile-' + t.cardClass;
        tile.dataset.card = t.cardClass;
        tile.setAttribute('aria-expanded', 'false');
        tile.setAttribute('aria-controls', 'card-' + t.cardClass);
        const snap = snaps[t.cardClass] || null;
        const snapLive = !!(snap && snap.live && snap.at && Date.now() - snap.at < 15 * 60000);
        if (snapLive) tile.classList.add('is-live');
        if (snap && snap.offseason) tile.classList.add('is-offseason');
        const tileName = t.tileName || t.heroName || t.name;
        const tileSub = t.tileSub || t.league;
        const logoUrl = t.logo ? STL.utils.safeUrl(t.logo) : '';
        const initRec = (snap && snap.rec) ? esc(snap.rec) : '&mdash;';
        const initLiveStyle = snapLive ? '' : ' style="display:none"';
        tile.innerHTML =
          '<span class="logo-tile-inner">' +
            '<span class="logo-tile-live" id="tileLive-' + esc(t.cardClass) + '"' + initLiveStyle + '>LIVE</span>' +
            '<span class="logo-tile-crest">' +
              (logoUrl && logoUrl !== '#'
                ? '<img src="' + esc(logoUrl) + '" alt="' + esc(t.name) + '" width="34" height="34" decoding="async" referrerpolicy="no-referrer">'
                : '') +
              '<span class="logo-tile-fallback"' + (logoUrl && logoUrl !== '#' ? ' style="display:none"' : '') + '>' + esc(t.icon || '') + '</span>' +
            '</span>' +
            '<span class="logo-tile-name">' + esc(tileName) + '</span>' +
            '<span class="logo-tile-sub">' + esc(tileSub) + '</span>' +
            '<span class="logo-tile-rec" id="tileRec-' + esc(t.cardClass) + '">' + initRec + '</span>' +
          '</span>';
        const img = tile.querySelector('img');
        const fb = tile.querySelector('.logo-tile-fallback');
        if (img && fb) {
          img.addEventListener('error', function() {
            img.style.display = 'none';
            fb.style.display = '';
          });
        }
        tile.addEventListener('click', function() {
          STL.render.selectOtherTeam(t.cardClass);
        });
        logoGrid.appendChild(tile);
      }

      const art = document.createElement('article');
      art.className = 'teamcard team-' + t.cardClass;
      art.id = 'card-' + t.cardClass;
      art.innerHTML =
        '<div class="tmain">' +
          '<div class="trow1">' +
            '<div>' +
              '<div class="tname">' + t.name + '</div>' +
              '<div class="tleague">' + t.league + (t.leagueFull && t.leagueFull !== t.league ? ' &middot; ' + t.leagueFull : '') + '</div>' +
            '</div>' +
            '<div class="trecord" id="headSub-' + t.cardClass + '">&mdash;</div>' +
          '</div>' +
          '<div class="tsub" id="headNext-' + t.cardClass + '"></div>' +
          '<span class="tstatus ' + t.statusClass + '" id="badge-' + t.cardClass + '">' + t.statusText + '</span><br>' +
          '<button class="details-btn" data-card="' + t.cardClass + '">+ details</button>' +
        '<div class="tbody" id="body-' + t.cardClass + '">' +
          '<div class="stat-row">' +
            '<span class="stat-label">Record</span>' +
            '<span class="stat-value" id="record-' + t.cardClass + '">&mdash;</span>' +
          '</div>' +
          '<div class="stat-row" id="pointsRow-' + t.cardClass + '" style="display:none">' +
            '<span class="stat-label">Points</span>' +
            '<span class="stat-value" id="points-' + t.cardClass + '"></span>' +
          '</div>' +
          '<div class="stat-row" id="standingRow-' + t.cardClass + '" style="display:none">' +
            '<span class="stat-label">Standing</span>' +
            '<span class="stat-value" id="standing-' + t.cardClass + '"></span>' +
          '</div>' +
          '<div class="stat-row" id="splitsRow-' + t.cardClass + '" style="display:none">' +
            '<span class="stat-label">Home / Away</span>' +
            '<span class="stat-value" id="splits-' + t.cardClass + '"></span>' +
          '</div>' +
          '<div class="stat-row" id="teamStatsRow-' + t.cardClass + '" style="display:none">' +
            '<span class="stat-label">Team Line</span>' +
            '<span class="stat-value" id="teamStats-' + t.cardClass + '"></span>' +
          '</div>' +
          '<div class="stat-row" id="streakRow-' + t.cardClass + '" style="display:none">' +
            '<span class="stat-label">Streak</span>' +
            '<span class="stat-value" id="streak-' + t.cardClass + '"></span>' +
          '</div>' +
          '<div class="stat-row">' +
            '<span class="stat-label">Last Game</span>' +
            '<span class="stat-value" id="lastGame-' + t.cardClass + '">&mdash;</span>' +
          '</div>' +
          '<div id="boxScore-' + t.cardClass + '"></div>' +
          '<div id="nextGame-' + t.cardClass + '"></div>' +
          '<div class="countdown-timer" id="countdown-' + t.cardClass + '" data-target="" style="display:none"></div>' +
          '<div class="live-banner" id="liveBanner-' + t.cardClass + '" style="display:none">' +
            '<span class="live-badge">LIVE</span>' +
            '<span class="live-score" id="liveScore-' + t.cardClass + '"></span>' +
            '<div class="live-info" id="liveInfo-' + t.cardClass + '"></div>' +
          '</div>' +
          '<div id="capContainer-' + t.cardClass + '" style="display:none">' +
            '<button class="cap-toggle" onclick="STL.toggle.cap(this,\'' + t.cardClass + '\')">' +
              '<span class="cap-toggle-icon">&#9654;</span> Cap' +
            '</button>' +
            '<div class="cap-panel" id="capPanel-' + t.cardClass + '"></div>' +
          '</div>' +
          '<div id="affContainer-' + t.cardClass + '" style="display:none">' +
            '<button class="aff-toggle" onclick="STL.toggle.aff(this,\'' + t.cardClass + '\')">' +
              '<span class="aff-toggle-icon">&#9654;</span> <span id="affLabel-' + t.cardClass + '">Affiliates</span>' +
            '</button>' +
            '<div class="aff-panel" id="affPanel-' + t.cardClass + '"></div>' +
          '</div>' +
          '<div class="links" id="links-' + t.cardClass + '"></div>' +
        '</div></div>';
      grid.appendChild(art);
    });
    grid.querySelectorAll('.details-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        if (STL.render.isOthersMode()) {
          STL.render.selectOtherTeam(null);
          return;
        }
        const card = btn.closest('.teamcard');
        card.classList.toggle('open');
        btn.textContent = card.classList.contains('open') ? '\u2013 close' : '+ details';
      });
    });
    if (othersMode && window._selectedOtherTeam) {
      STL.render.selectOtherTeam(window._selectedOtherTeam, { force: true, skipScroll: true });
    }
  },

  renderError: function(team, msg) {
    const body = document.getElementById('body-' + team.cardClass);
    if (body) body.innerHTML = '<div class="error-msg">' + STL.utils.escHtml(msg) + '</div>';
  },

  renderNextGameHtml: function(team, ev, comp, st, vs, opponent, isLive) {
    const esc = STL.utils.escHtml;
    const dateStrFull = STL.utils.formatDateStr(comp.date, true);
    const timeStr = STL.utils.formatTimeStr(comp.date);
    const venue = comp.venue ? esc(comp.venue.fullName) : '';
    const broadcasts = comp.broadcasts && comp.broadcasts.length > 0
      ? esc([...new Set(comp.broadcasts.map(b => b.media ? b.media.shortName : '').filter(Boolean))].join(', '))
      : '';
    const label = isLive ? 'In Progress' : 'Next Game';
    let detailHtml = '';
    if (isLive && st.detail) {
      const dc = comp.status.displayClock;
      const clock = dc && dc !== '0:00' ? ' (' + esc(dc) + ')' : '';
      detailHtml = '<div style="color:var(--card-mute);font-size:0.75rem;margin-top:2px;">' + esc(st.detail) + clock + '</div>';
    }
    let winHtml = '';
    if (team._winProb !== undefined) {
      const wp = team._winProb;
      const color = wp > 60 ? '#4caf50' : wp > 40 ? '#ff9800' : '#f44336';
      winHtml = '<div style="font-size:0.75rem;margin-top:3px;color:' + (isLive ? color : 'var(--card-mute)') + ';">' + (isLive ? 'Live Win' : 'Win') + ': ' + esc(wp) + '%</div>';
    }
    let lineupHtml = '';
    const ld = team._lineupData;
    if (ld) {
      let rows = '';
      if (ld.sport === 'baseball') {
        rows = ld.batters.map(b =>
          '<div class="lineup-row"><span class="order">' + esc(b.batOrder) + '.</span><span class="pos">' + esc(b.position) + '</span><span class="name">' + esc(b.name) + '</span></div>'
        ).join('');
        if (ld.startingPitcher) {
          rows += '<div class="sp-label">SP: ' + esc(ld.startingPitcher.name) + (ld.startingPitcher.throws ? ' (' + esc(ld.startingPitcher.throws) + ')' : '') + '</div>';
        }
      } else if (ld.sport === 'soccer') {
        const formLabel = ld.formation ? ' &middot; ' + esc(ld.formation) : '';
        rows = '<div class="lineup-header">Starting XI' + formLabel + '</div>';
        rows += ld.starters.map(s =>
          '<div class="lineup-row"><span class="pos">' + esc(s.position) + '</span><span class="name">' + esc(s.name) + '</span></div>'
        ).join('');
      } else if (ld.sport === 'hockey') {
        rows = '<div class="lineup-header">Lineup</div>';
        if (ld.forwards.length) {
          rows += '<div class="lineup-row"><span class="pos">F:</span><span class="name">' + esc(ld.forwards.map(f => f.name).join(', ')) + '</span></div>';
        }
        if (ld.defensemen.length) {
          rows += '<div class="lineup-row"><span class="pos">D:</span><span class="name">' + esc(ld.defensemen.map(d => d.name).join(', ')) + '</span></div>';
        }
        if (ld.startingGoalie) {
          rows += '<div class="lineup-row"><span class="pos">G:</span><span class="name">' + esc(ld.startingGoalie.name) + '</span></div>';
        } else if (ld.goalies.length) {
          rows += '<div class="lineup-row"><span class="pos">G:</span><span class="name">' + esc(ld.goalies.map(g => g.name).join(', ')) + '</span></div>';
        }
      }
      lineupHtml =
        '<button class="lineup-toggle" onclick="STL.toggle.lineup(this,\'' + esc(team.cardClass) + '\')">' +
          '<span class="lineup-toggle-icon">&#9654;</span> Lineup' +
        '</button>' +
        '<div class="lineup-panel">' + rows + '</div>';
    }
    return (
      '<div class="next-game">' +
        '<div class="next-game-label">' + label + '</div>' +
        '<div class="next-game-detail">' + [esc(vs) + ' ' + esc(opponent.team.displayName), esc(dateStrFull), esc(timeStr)].filter(Boolean).join(' &middot; ') + '</div>' +
        detailHtml +
        (venue ? '<div style="color:var(--card-mute);font-size:0.75rem;margin-top:2px;">' + venue + (broadcasts ? ' &middot; ' + broadcasts : '') + '</div>' : '') +
        winHtml +
        lineupHtml +
      '</div>'
    );
  },

  renderEventComp: function(team, ev, isLast) {
    const esc = STL.utils.escHtml;
    const comp = ev.competitions[0];
    const st = comp.status.type;
    const homeAway = comp.competitors.find(c => String(c.team.id) === String(team.id));
    const opponent = comp.competitors.find(c => String(c.team.id) !== String(team.id));
    if (!homeAway || !opponent) return {};
    const isHome = homeAway.homeAway === 'home';
    const vs = isHome ? 'vs' : '@';
    const oppAbbr = esc(opponent.team.abbreviation);
    const result = {};

    if (st.completed === true || st.state === 'post') {
      const ourScore = esc(homeAway.score ? homeAway.score.displayValue : '?');
      const oppScore = esc(opponent.score ? opponent.score.displayValue : '?');
      const won = homeAway.winner === true;
      const lost = opponent.winner === true;
      const resultChar = won ? 'W' : lost ? 'L' : 'D';
      const resultClass = won ? 'win' : lost ? 'loss' : 'draw';
      const dateLabel = esc(STL.utils.formatDateStr(comp.date));
      const dateBit = dateLabel ? ' &middot; ' + dateLabel : '';
      result.lastGameHtml = '<span class="stat-value ' + resultClass + '">' + resultChar + ' ' + ourScore + '-' + oppScore + ' ' + vs + ' ' + oppAbbr + dateBit + '</span>';
    } else if (st.state === 'in') {
      const comps = team._liveScoreData || comp.competitors;
      const ha = comps.find(c => String(c.team.id) === String(team.id));
      const opp = comps.find(c => String(c.team.id) !== String(team.id));
      const ourScore = esc(STL.utils.getScoreDisplay(ha));
      const oppScore = esc(STL.utils.getScoreDisplay(opp));
      if (!team._liveEvent) {
        team._liveEvent = ev;
        team._liveScoreData = comps;
        team._liveStatus = st;
      }
      if (isLast) {
        const detail = st.detail ? ' &middot; ' + esc(st.detail) : '';
        result.lastGameHtml = '<span class="stat-value win">' + ourScore + '-' + oppScore + ' ' + vs + ' ' + oppAbbr + detail + '</span>';
      } else {
        result.nextGameHtml = STL.render.renderNextGameHtml(team, ev, comp, st, vs, opponent, true);
      }
      result.statusText = 'Live';
      result.statusClass = 'status-live';
    } else if (!isLast) {
      result.nextGameHtml = STL.render.renderNextGameHtml(team, ev, comp, st, vs, opponent, false);
    }
    return result;
  },

  renderBoxScore: function(team) {
    const esc = STL.utils.escHtml;
    const live = (team._liveStatus && team._liveStatus.type && team._liveStatus.type.state === 'in') || !!(team._liveEvent);
    let bs = null;
    if (live) {
      bs = team._liveBoxScore && team._liveBoxScore.isLive ? team._liveBoxScore : null;
    } else if (team._boxScoreData && team._boxScoreData.isLive !== true &&
        team._lastGameEventId != null && team._boxScoreEventId === team._lastGameEventId) {
      bs = team._boxScoreData;
    }
    if (!bs) return null;
    const isLive = !!bs.isLive;
    const stlIsAway = bs.header.away.id === String(team.id);
    const away = bs.header.away;
    const home = bs.header.home;

    const stlSpan = function(side, text) {
      const isStl = (stlIsAway && side === 'away') || (!stlIsAway && side === 'home');
      return isStl ? '<span class="bs-stl">' + esc(text) + '</span>' : esc(text);
    };

    let html = '';
    const statusLabel = isLive ? 'LIVE' : 'FINAL';
    html += '<div class="bs-head">' + statusLabel + ' &middot; ' +
      stlSpan('away', away.abbr + ' ' + away.score) + ' - ' + stlSpan('home', home.score + ' ' + home.abbr) + '</div>';

    if (bs.parts.length) {
      const head = bs.parts.map(p => '<th>' + esc(p.label) + '</th>').join('');
      const homeCells = bs.parts.map(p => '<td>' + esc(p.home) + '</td>').join('');
      const awayCells = bs.parts.map(p => '<td>' + esc(p.away) + '</td>').join('');
      html += '<table class="bs-parts"><thead><tr><th></th>' + head + '</tr></thead><tbody>' +
        '<tr class="' + (stlIsAway ? 'bs-ours' : '') + '"><td>' + esc(away.abbr) + '</td>' + awayCells + '</tr>' +
        '<tr class="' + (!stlIsAway ? 'bs-ours' : '') + '"><td>' + esc(home.abbr) + '</td>' + homeCells + '</tr>' +
        '</tbody></table>';
    }

    if (bs.teamStats.length) {
      html += '<div class="bs-stats">' + bs.teamStats.map(function(s) {
        return '<span class="' + (s.ours ? 'bs-stat-ours' : '') + '">' + esc(s.label) + ': ' + esc(s.abbr) + ' ' + esc(s.value) + '</span>';
      }).join(' &nbsp;&middot;&nbsp; ') + '</div>';
    }

    if (bs.scoring.length) {
      const groups = [];
      bs.scoring.forEach(function(s) {
        let g = null;
        for (let i = 0; i < groups.length; i++) {
          if (groups[i].period === s.period) { g = groups[i]; break; }
        }
        if (!g) {
          g = { period: s.period, rows: [] };
          groups.push(g);
        }
        g.rows.push(s);
      });
      html += '<div class="bs-scoring">';
      groups.forEach(function(g) {
        html += '<div class="lineup-header">' + esc(g.period || 'Scoring') + '</div>';
        g.rows.forEach(function(r) {
          html += '<div class="bs-row' + (r.ours ? ' ours' : '') + '">' +
            '<span class="bs-clock">' + (r.clock ? esc(r.clock) : '') + '</span>' +
            '<span class="bs-scorer">' + esc(r.text) + '</span>' +
            '<span class="bs-abbr">' + esc(r.abbr) + '</span>' +
          '</div>';
        });
      });
      html += '</div>';
    }

    return html;
  },

  renderTeam: async function(team, data, schedLastEvent, schedNextEvent, opts) {
    const body = document.getElementById('body-' + team.cardClass);
    const badge = document.getElementById('badge-' + team.cardClass);
    if (!body) return;

    const t = data.team;
    const headSub = document.getElementById('headSub-' + team.cardClass);
    const record = t.record && t.record.items ? t.record.items[0] : null;
    const statsArr = record ? (record.stats || []) : [];
    let standingSummary = team.standingOverride || t.standingSummary || '';

    const apiWins = STL.utils.findStat(statsArr, 'wins') || 0;
    const apiLosses = STL.utils.findStat(statsArr, 'losses') || 0;
    const apiTies = STL.utils.findStat(statsArr, 'ties') || 0;
    const apiPts = STL.utils.findStat(statsArr, 'points');
    const rc = team._computedRecord;
    const rcGames = rc ? ((rc.wins || 0) + (rc.losses || 0) + (rc.ties || 0) + (rc.otLosses || 0)) : 0;
    // Offseason: the computed record is empty (no games in ESPN's schedule),
    // so prefer the pinned previous-season final, else the API record —
    // otherwise the card would wrongly show 0-0 instead of e.g. 77-85.
    const prev = (rcGames === 0 && !team.calendarYearRecord) ? team._prevFinal : null;
    const useComputed = rcGames > 0 || (!!team.calendarYearRecord && !!team._calendarYearReady);
    if (!standingSummary && prev && prev.standing) {
      standingSummary = prev.standing;
    }
    standingSummary = standingSummary.replace(/\bNL Cent\b/, 'NL Central');
    let fifaRankShift = null;
    if (team.fifaCode) {
      const fifaLive = (window._fifaRankings && window._fifaRankings[String(team.fifaCode).toUpperCase()]) || null;
      const fifaInfo = fifaLive || (t.fifaRank ? { rank: t.fifaRank, prevRank: t.fifaPrevRank, pts: t.fifaPoints } : null);
      if (fifaInfo && fifaInfo.rank) {
        standingSummary = fifaInfo.rank + STL.utils.suffix(fifaInfo.rank) + ' in FIFA World Ranking';
        if (fifaInfo.prevRank && fifaInfo.prevRank !== fifaInfo.rank) {
          fifaRankShift = { delta: fifaInfo.prevRank - fifaInfo.rank, curr: fifaInfo.rank, prev: fifaInfo.prevRank };
        }
      } else if (!/FIFA/i.test(standingSummary)) {
        standingSummary = '';
      }
    }
    const wins = prev ? prev.record.wins : (useComputed ? rc.wins : apiWins);
    const losses = prev ? prev.record.losses : (useComputed ? rc.losses : apiLosses);
    const ties = prev ? (prev.record.ties || 0) : (useComputed ? rc.ties : apiTies);
    const otLosses = STL.utils.findStat(statsArr, 'otLosses') || 0;
    // Hockey is W-L-OTL, but the API 'losses' stat bundles OT losses in,
    // while the computed record (api.js) already splits detected OT losses
    // out into rc.otLosses. Back out any OTL still bundled in the loss
    // count so the OT loss is not counted twice (was showing 2-3-1).
    let regLosses = losses;
    let dispOtl = otLosses;
    if (team.sport === 'hockey') {
      const detectedOtl = (rc && rc.otLosses) || 0;
      dispOtl = Math.max(detectedOtl, otLosses);
      regLosses = Math.max(0, losses - Math.max(0, dispOtl - detectedOtl));
    }
    const pts = rc && rc.points !== undefined ? rc.points : apiPts;
    const streakVal = (team._computedStreak !== undefined && rcGames > 0)
      ? team._computedStreak
      : (prev && prev.streak != null ? prev.streak : STL.utils.findStat(statsArr, 'streak'));

    let usedRawMlsFallback = false;
    if (standingSummary.includes('in MLS') && team.sport === 'soccer') {
      if (rc && window._mlsConfTeams && window._mlsConfTeams.length) {
        var adjusted = window._mlsConfTeams.map(function(t) { return { id: t.id, pts: t.id === String(team.id) ? rc.points : t.pts }; });
        adjusted.sort(function(a, b) { return b.pts - a.pts || a.id.localeCompare(b.id); });
        var confRank = adjusted.findIndex(function(t) { return t.id === String(team.id); }) + 1;
        standingSummary = confRank + STL.utils.suffix(confRank) + ' in Western Conference';
      } else {
        usedRawMlsFallback = true;
        standingSummary = standingSummary.replace('in MLS', 'in Western Conference');
      }
    }

    let recordStr;
    if (team.sport === 'hockey') {
      recordStr = wins + '-' + regLosses + '-' + dispOtl;
    } else if (team.sport === 'soccer') {
      recordStr = wins + '-' + losses + '-' + ties;
    } else {
      recordStr = wins + '-' + losses;
    }
    const totalDecisions = wins + (team.sport === 'hockey' ? regLosses : losses) + ties + (team.sport === 'hockey' ? dispOtl : 0);
    if (totalDecisions > 0) {
      const winPct = (wins / totalDecisions).toFixed(3).replace(/^0/, '');
      recordStr += ' (' + winPct + ')';
    }

    const teamNextEvent = t.nextEvent && t.nextEvent[0];
    let lastGameEvent = null;
    let upcomingEvent = null;

    if (schedLastEvent) {
      lastGameEvent = schedLastEvent;
    } else if (teamNextEvent) {
      const st = teamNextEvent.competitions[0].status.type;
      if (st.completed === true || st.state === 'post') {
        lastGameEvent = teamNextEvent;
      }
    }

    if (schedNextEvent) {
      upcomingEvent = schedNextEvent;
    } else if (teamNextEvent) {
      const st = teamNextEvent.competitions[0].status.type;
      const tMs = teamNextEvent.date ? Date.parse(teamNextEvent.date) : NaN;
      const stalePast = st.state !== 'in' && isFinite(tMs) && Date.now() - tMs > 5 * 3600000;
      if (!(st.completed === true || st.state === 'post' || st.name === 'STATUS_FINAL_PENDING' || stalePast)) {
        upcomingEvent = teamNextEvent;
      }
    }
    if (!upcomingEvent && team.nextGameFallback && team.nextGameFallback.date) {
      const fbMs = Date.parse(team.nextGameFallback.date);
      if (isFinite(fbMs) && fbMs > Date.now() - 5 * 3600000) {
        upcomingEvent = team.nextGameFallback;
      }
    }

    let streakStr = '', streakClass = '';
    if (streakVal !== null && streakVal !== undefined) {
      const abs = Math.abs(streakVal);
      if (streakVal > 0) { streakStr = 'Won ' + abs; streakClass = 'win'; }
      else if (streakVal < 0) { streakStr = 'Lost ' + abs; streakClass = 'loss'; }
    }
    if (!streakStr && team._computedStreak === undefined && lastGameEvent) {
      const comp = lastGameEvent.competitions?.[0];
      if (comp) {
        const homeAway = comp.competitors?.find(c => String(c.team.id) === String(team.id));
        const opponent = comp.competitors?.find(c => String(c.team.id) !== String(team.id));
        if (homeAway && opponent && (comp.status?.type?.completed === true || comp.status?.type?.state === 'post')) {
          if (homeAway.winner === true) {
            streakStr = 'Won 1';
            streakClass = 'win';
          } else if (opponent.winner === true) {
            streakStr = 'Lost 1';
            streakClass = 'loss';
          } else {
            streakStr = 'Drew 1';
            streakClass = 'draw';
          }
        }
      }
    }

    if (!(opts && opts.skipNetwork) && upcomingEvent && !upcomingEvent.synthetic && STL.utils.isGameDay(upcomingEvent)) {
      await STL.api.fetchLineup(team, upcomingEvent);
    }

    let lastGameHtml = '';
    let nextGameHtml = '';
    const computedStatus = STL.utils.determineStatus(team, lastGameEvent, upcomingEvent, teamNextEvent);
    let statusText = computedStatus.text;
    let statusClass = computedStatus.className;

    if (lastGameEvent) {
      var r = STL.render.renderEventComp(team, lastGameEvent, true);
      if (r.lastGameHtml) lastGameHtml = r.lastGameHtml;
      if (r.nextGameHtml) nextGameHtml = r.nextGameHtml;
      if (r.statusText) { statusText = r.statusText; statusClass = r.statusClass; }
    }
    if (upcomingEvent) {
      var r = STL.render.renderEventComp(team, upcomingEvent, false);
      if (r.lastGameHtml) lastGameHtml = r.lastGameHtml;
      if (r.nextGameHtml) nextGameHtml = r.nextGameHtml;
      if (r.statusText) { statusText = r.statusText; statusClass = r.statusClass; }
    }

    let seasonRate = null;
    if (totalDecisions > 0) {
      if (team.sport === 'soccer') seasonRate = (wins * 3 + ties) / (totalDecisions * 3);
      else if (team.sport === 'hockey') seasonRate = (wins * 2 + dispOtl) / (totalDecisions * 2);
      else seasonRate = (wins + 0.5 * ties) / totalDecisions;
    }
    let mlsRankShift = null;
    if (team.sport === 'soccer' && team.leagueSlug === 'usa.1' && !usedRawMlsFallback) {
      const currMlsRank = STL.utils.parseStandingRank(standingSummary);
      const prevMlsRank = window._mlsPrevRanks && window._mlsPrevRanks[String(team.id)];
      if (currMlsRank && prevMlsRank && prevMlsRank !== currMlsRank) {
        mlsRankShift = { delta: prevMlsRank - currMlsRank, curr: currMlsRank, prev: prevMlsRank };
      }
    }
    const recentInput = (rcGames > 0 && Array.isArray(team._computedRecent) && team._computedRecent.length)
      ? team._computedRecent
      : (prev && prev.lastTen ? prev.lastTen : null);
    const trend = STL.utils.computeTeamTrend({
      cardClass: team.cardClass,
      sport: team.sport,
      standing: standingSummary,
      rankShift: mlsRankShift || fifaRankShift,
      skipSnapshot: !!(opts && opts.isEarlyCache) || usedRawMlsFallback,
      seasonRate: seasonRate,
      gp: totalDecisions,
      recent: recentInput,
      streak: streakVal
    });

    document.getElementById('record-' + team.cardClass).textContent = recordStr;
    if (headSub) {
      const arrow = STL.render.trendArrowHtml(trend);
      headSub.innerHTML = STL.utils.escHtml(recordStr) + (arrow ? ' ' + arrow : '');
    }
    const headNext = document.getElementById('headNext-' + team.cardClass);

    const pointsRow = document.getElementById('pointsRow-' + team.cardClass);
    const pointsEl = document.getElementById('points-' + team.cardClass);
    const showPoints = (team.sport === 'hockey' || (team.sport === 'soccer' && !team.isNationalTeam)) && pts !== null;
    if (showPoints) {
      pointsRow.style.display = '';
      pointsEl.textContent = Math.round(pts);
    } else {
      pointsRow.style.display = 'none';
    }

    const standingRow = document.getElementById('standingRow-' + team.cardClass);
    const standingEl = document.getElementById('standing-' + team.cardClass);
    if (standingSummary) {
      standingRow.style.display = '';
      standingEl.innerHTML = STL.utils.escHtml(standingSummary) + STL.render.trendInlineHtml(trend);
    } else {
      standingRow.style.display = 'none';
    }

    const splitsRow = document.getElementById('splitsRow-' + team.cardClass);
    const splitsEl = document.getElementById('splits-' + team.cardClass);
    if (splitsRow && splitsEl) {
      const fmtSplit = function(s) {
        if (team.sport === 'hockey') return s.wins + '-' + s.losses + '-' + (s.otLosses || 0);
        if (team.sport === 'soccer') return s.wins + '-' + s.losses + '-' + (s.ties || 0);
        return s.ties > 0 ? (s.wins + '-' + s.losses + '-' + s.ties) : (s.wins + '-' + s.losses);
      };
      let homeSplit = '', awaySplit = '';
      const cs = team._computedSplits;
      const csGames = cs
        ? (cs.home.wins + cs.home.losses + cs.home.ties + cs.home.otLosses +
           cs.away.wins + cs.away.losses + cs.away.ties + cs.away.otLosses)
        : 0;
      if (rcGames > 0 && csGames > 0) {
        homeSplit = fmtSplit(cs.home);
        awaySplit = fmtSplit(cs.away);
      } else if (prev && prev.splits && (prev.splits.home || prev.splits.away)) {
        homeSplit = prev.splits.home || '';
        awaySplit = prev.splits.away || '';
      } else if (totalDecisions > 0 && t.record && t.record.items) {
        const homeItem = t.record.items.find(function(it) { return it.type === 'home' || it.name === 'home'; });
        const roadItem = t.record.items.find(function(it) { return it.type === 'road' || it.type === 'away' || it.name === 'road' || it.name === 'away'; });
        if (homeItem && homeItem.summary) homeSplit = homeItem.summary;
        if (roadItem && roadItem.summary) awaySplit = roadItem.summary;
      }
      const splitBits = [];
      if (homeSplit) splitBits.push('H ' + homeSplit);
      if (awaySplit) splitBits.push('A ' + awaySplit);
      if (splitBits.length) {
        splitsRow.style.display = '';
        splitsEl.textContent = splitBits.join(' · ');
      } else {
        splitsRow.style.display = 'none';
      }
    }

    const streakRow = document.getElementById('streakRow-' + team.cardClass);
    const streakEl = document.getElementById('streak-' + team.cardClass);
    if (streakStr) {
      streakRow.style.display = '';
      streakEl.textContent = streakStr;
      streakEl.className = 'stat-value ' + streakClass;
    } else {
      streakRow.style.display = 'none';
    }

    if (!lastGameHtml && prev && prev.lastGame) {
      lastGameHtml = '<span class="stat-value ' + STL.utils.escHtml(prev.lastGame.cls) + '">' + STL.utils.escHtml(prev.lastGame.text) + ' · Final ' + STL.utils.escHtml(prev.season) + '</span>';
    }

    const lastGameEl = document.getElementById('lastGame-' + team.cardClass);
    lastGameEl.innerHTML = lastGameHtml || '<span style="color:var(--card-mute);">N/A</span>';

    const nextGameEl = document.getElementById('nextGame-' + team.cardClass);
    if (nextGameHtml) {
      nextGameEl.innerHTML = nextGameHtml;
      if (team._lineupData && window._lineupOpen && window._lineupOpen[team.cardClass]) {
        const toggle = nextGameEl.querySelector('.lineup-toggle');
        if (toggle) {
          toggle.classList.add('open');
          toggle.nextElementSibling.classList.add('open');
        }
      }
    } else if (lastGameHtml) {
      nextGameEl.innerHTML = '';
    } else {
      nextGameEl.innerHTML = '<div class="empty-msg">No upcoming games scheduled</div>';
    }

    if (headNext) {
      if (upcomingEvent) {
        const c = upcomingEvent.competitions?.[0];
        const opp = c?.competitors?.find(x => String(x.team.id) !== String(team.id));
        const ha = c?.competitors?.find(x => String(x.team.id) === String(team.id));
        const vs = ha && ha.homeAway === 'home' ? 'vs' : '@';
        const headDate = STL.utils.formatDateStr(upcomingEvent.date);
        headNext.textContent = 'Next: ' + vs + ' ' + (opp ? (opp.team.abbreviation || opp.team.displayName) : '') + (headDate ? ' · ' + headDate : '');
      } else if (lastGameEvent) {
        headNext.textContent = standingSummary || '';
      } else headNext.textContent = '';
      team._upcomingEvent = upcomingEvent || null;
    }

    const timerEl = document.getElementById('countdown-' + team.cardClass);
    if (timerEl) {
      const targetOk = upcomingEvent && upcomingEvent.date && isFinite(new Date(upcomingEvent.date));
      if (targetOk && !(upcomingEvent.competitions?.[0]?.status?.type?.state === 'in')) {
        timerEl.dataset.target = upcomingEvent.date;
        timerEl.style.display = '';
      } else {
        timerEl.dataset.target = '';
        timerEl.style.display = 'none';
      }
    }

    const linksEl = document.getElementById('links-' + team.cardClass);
    if (linksEl) {
      linksEl.innerHTML = team.links.map(l => '<a href="' + STL.utils.escHtml(STL.utils.safeUrl(l.href)) + '" target="_blank" rel="noopener">' + STL.utils.escHtml(l.text) + '</a>').join('') +
        STL.render.calendarLinkHtml(team);
    }

    const banner = document.getElementById('liveBanner-' + team.cardClass);
    const scoreEl = document.getElementById('liveScore-' + team.cardClass);
    const infoEl = document.getElementById('liveInfo-' + team.cardClass);
    if (banner && scoreEl && infoEl) {
      const liveState = team._liveStatus?.type?.state || team._liveEvent?.competitions?.[0]?.status?.type?.state;
      if (liveState === 'in') {
        const comps = team._liveScoreData || team._liveEvent.competitions[0].competitors;
        const ha = comps.find(c => String(c.team.id) === String(team.id));
        const opp = comps.find(c => String(c.team.id) !== String(team.id));
        if (ha && opp) {
          banner.style.display = 'flex';
          scoreEl.textContent = STL.utils.getScoreDisplay(ha) + '-' + STL.utils.getScoreDisplay(opp);
          const isHome = ha.homeAway === 'home';
          const st = team._liveStatus || team._liveEvent.competitions[0].status;
          const dc = st.displayClock;
          const clock = dc && dc !== '0:00' ? ' (' + dc + ')' : '';
          infoEl.innerHTML = (isHome ? 'vs' : '@') + ' ' + STL.utils.escHtml(opp.team.abbreviation) + '<br>' + STL.utils.escHtml(st.type?.detail || '') + STL.utils.escHtml(clock);
        } else {
          banner.style.display = 'none';
        }
      } else {
        banner.style.display = 'none';
      }
    }

    const boxScoreEl = document.getElementById('boxScore-' + team.cardClass);
    if (boxScoreEl) {
      if (!lastGameEvent && prev && prev.boxScore) {
        team._boxScoreData = prev.boxScore;
        team._lastGameEventId = prev.boxScore.eventId;
        team._boxScoreEventId = prev.boxScore.eventId;
      }
      const bsHtml = STL.render.renderBoxScore(team);
      boxScoreEl.innerHTML = bsHtml ? '<div class="boxscore-body">' + bsHtml + '</div>' : '';
    }

    const capContainer = document.getElementById('capContainer-' + team.cardClass);
    const capPanel = document.getElementById('capPanel-' + team.cardClass);
    if (team.cardClass === 'blues') {
      capContainer.style.display = '';
      if (window._capOpen && window._capOpen['blues'] && capPanel && !capPanel.querySelector('iframe')) {
        capPanel.innerHTML = '<div style="position:relative;width:100%;height:100%;"><iframe height="400" width="100%" style="border-radius:15px;filter:invert(1) hue-rotate(180deg);" frameborder="0" loading="lazy" src="https://puckpedia.com/e/team/st-louis-blues/type2" title="St. Louis Blues Compact Cap Summary"></iframe></div>';
      }
    } else {
      capContainer.style.display = 'none';
    }

    STL.render.renderAffShell(team);

    if (badge) {
      badge.textContent = statusText;
      badge.className = 'tstatus ' + statusClass;
    }
    STL.render.syncOtherTile(team, recordStr, statusClass);
  },

  renderManual: function(team) {
    const body = document.getElementById('body-' + team.cardClass);
    if (!body) return;
    const iconEl = document.querySelector('#card-' + team.cardClass + ' .team-icon');
    if (iconEl && !iconEl.querySelector('img')) iconEl.textContent = team.icon;
    const badge = document.getElementById('badge-' + team.cardClass);
    if (badge) { badge.textContent = 'Follow'; badge.className = 'tstatus status-active'; }
    STL.render.syncOtherTile(team, '', 'status-active');
    document.getElementById('record-' + team.cardClass).innerHTML = '<span style="color:var(--card-mute);">live scores coming soon</span>';
    const lg = document.getElementById('lastGame-' + team.cardClass);
    if (lg && lg.parentElement) lg.parentElement.style.display = 'none';
    const ng = document.getElementById('nextGame-' + team.cardClass);
    if (ng) ng.innerHTML = '';
    const linksEl = document.getElementById('links-' + team.cardClass);
    if (linksEl) linksEl.innerHTML = team.links.map(l => '<a href="' + STL.utils.escHtml(STL.utils.safeUrl(l.href)) + '" target="_blank" rel="noopener">' + STL.utils.escHtml(l.text) + '</a>').join('');
  },

  /* NPB/KBO cards: record, standing, splits, team line, streak, last game,
     and full inning-by-inning box score when available. */

  renderAsiaCard: function(team, st) {
    const esc = STL.utils.escHtml;
    const body = document.getElementById('body-' + team.cardClass);
    if (!body) return;
    const iconEl = document.querySelector('#card-' + team.cardClass + ' .team-icon');
    if (iconEl) {
      if (team.logo) {
        iconEl.innerHTML = '<img src="' + esc(STL.utils.safeUrl(team.logo)) + '" alt="' + esc(team.name) + '" loading="lazy" onerror="this.parentNode.textContent=\'' + esc(team.icon) + '\'">';
      } else {
        iconEl.textContent = team.icon;
      }
    }
    const w = st.wins != null ? st.wins : '?';
    const l = st.losses != null ? st.losses : '?';
    const t = st.ties != null ? st.ties : 0;
    let rec = w + '-' + l + '-' + t;
    if (st.pct) rec += ' (' + st.pct + ')';
    document.getElementById('record-' + team.cardClass).textContent = rec;
    const wNum = Number(st.wins), lNum = Number(st.losses), tNum = Number(st.ties || 0);
    const gpAsia = (isFinite(wNum) && isFinite(lNum)) ? (wNum + lNum + (isFinite(tNum) ? tNum : 0)) : 0;
    const asiaRate = gpAsia > 0 ? (wNum + 0.5 * (isFinite(tNum) ? tNum : 0)) / gpAsia : null;
    let asiaStreak = null;
    if (st.streak) {
      const sStr = String(st.streak).trim();
      const sm1 = sStr.match(/^(W|L|Won|Lost)\s*(\d+)$/i);
      const sm2 = !sm1 ? sStr.match(/^(\d+)\s*(W|L)$/i) : null;
      if (sm1) asiaStreak = (/^W/i.test(sm1[1]) ? 1 : -1) * parseInt(sm1[2], 10);
      else if (sm2) asiaStreak = (/^W/i.test(sm2[2]) ? 1 : -1) * parseInt(sm2[1], 10);
    }
    const asiaTrend = STL.utils.computeTeamTrend({
      cardClass: team.cardClass,
      sport: team.sport,
      rank: st.rank != null ? parseInt(st.rank, 10) : null,
      seasonRate: asiaRate,
      gp: gpAsia,
      streak: asiaStreak
    });
    // Collapsed card header: show the record (and standing) like renderTeam
    // does — otherwise the header stays "—" with an empty sub-line.
    const headSub = document.getElementById('headSub-' + team.cardClass);
    if (headSub) {
      const arrow = STL.render.trendArrowHtml(asiaTrend);
      headSub.innerHTML = esc(rec) + (arrow ? ' ' + arrow : '');
    }
    const headNext = document.getElementById('headNext-' + team.cardClass);
    if (headNext) {
      let hn = '';
      if (st.rank != null) {
        hn = st.rank + STL.utils.suffix(parseInt(st.rank)) + ' in ' + (st.leagueName || team.league);
        if (st.gb != null && String(st.gb) !== '-' && String(st.gb) !== '0' && String(st.gb) !== '0.0') {
          hn += ' · ' + st.gb + ' GB';
        }
      }
      headNext.textContent = hn;
    }
    const standingRow = document.getElementById('standingRow-' + team.cardClass);
    const standingEl = document.getElementById('standing-' + team.cardClass);
    if (st.rank != null) {
      standingRow.style.display = '';
      let s = esc(st.rank + STL.utils.suffix(parseInt(st.rank)) + ' in ' + (st.leagueName || team.league));
      if (st.gb != null && String(st.gb) !== '-' && String(st.gb) !== '0' && String(st.gb) !== '0.0') {
        s += ' · ' + esc(st.gb) + ' GB';
      }
      s += STL.render.trendInlineHtml(asiaTrend);
      if (st.note) s += '<br><span style="color:var(--card-mute);font-weight:400;">' + esc(st.note) + '</span>';
      standingEl.innerHTML = s;
    } else {
      standingRow.style.display = 'none';
    }
    const splitsRow = document.getElementById('splitsRow-' + team.cardClass);
    const splitsEl = document.getElementById('splits-' + team.cardClass);
    if (splitsRow && splitsEl) {
      const splitBits = [];
      if (st.home) splitBits.push('H ' + st.home);
      if (st.away) splitBits.push('A ' + st.away);
      if (splitBits.length) {
        splitsRow.style.display = '';
        splitsEl.textContent = splitBits.join(' · ');
      } else {
        splitsRow.style.display = 'none';
      }
    }
    const tsRow = document.getElementById('teamStatsRow-' + team.cardClass);
    const tsEl = document.getElementById('teamStats-' + team.cardClass);
    if (tsRow && tsEl) {
      const ts = st.teamStats;
      if (ts && (ts.avg || ts.era || ts.hr != null)) {
        const parts = [];
        if (ts.avg) parts.push('AVG ' + ts.avg);
        if (ts.era) parts.push('ERA ' + ts.era);
        if (ts.hr != null) parts.push(ts.hr + ' HR');
        if (ts.runs != null && ts.ra != null) parts.push(ts.runs + ' R / ' + ts.ra + ' RA');
        tsRow.style.display = '';
        tsEl.textContent = parts.join(' · ');
      } else {
        tsRow.style.display = 'none';
      }
    }
    const streakRow = document.getElementById('streakRow-' + team.cardClass);
    const streakEl = document.getElementById('streak-' + team.cardClass);
    if (streakRow && st.streak) {
      streakRow.style.display = '';
      streakEl.textContent = st.streak;
      const ch = String(st.streak).charAt(0).toUpperCase();
      streakEl.className = 'stat-value ' + (ch === 'W' ? 'win' : ch === 'L' ? 'loss' : 'draw');
    } else if (streakRow) {
      streakRow.style.display = 'none';
    }
    const lg = document.getElementById('lastGame-' + team.cardClass);
    if (lg && lg.parentElement) {
      if (st.lastGame && st.lastGame.text) {
        lg.parentElement.style.display = '';
        lg.innerHTML = '<span class="stat-value ' + esc(st.lastGame.cls || '') + '">' + esc(st.lastGame.text) + '</span>';
      } else {
        lg.parentElement.style.display = 'none';
      }
    }
    const boxScoreEl = document.getElementById('boxScore-' + team.cardClass);
    if (boxScoreEl) {
      if (st.lastGame && st.lastGame.boxScore) {
        team._boxScoreData = st.lastGame.boxScore;
        team._lastGameEventId = st.lastGame.boxScore.eventId;
        team._boxScoreEventId = st.lastGame.boxScore.eventId;
        const bsHtml = STL.render.renderBoxScore(team);
        boxScoreEl.innerHTML = bsHtml ? '<div class="boxscore-body">' + bsHtml + '</div>' : '';
      } else {
        boxScoreEl.innerHTML = '';
      }
    }
    const ng = document.getElementById('nextGame-' + team.cardClass);
    if (ng) {
      if (st.nextGame && st.nextGame.text) {
        ng.innerHTML =
          '<div class="next-game">' +
            '<div class="next-game-label">Next Game</div>' +
            '<div class="next-game-detail">' + esc(st.nextGame.text) + '</div>' +
            (st.nextGame.venue ? '<div style="color:var(--card-mute);font-size:0.75rem;margin-top:2px;">' + esc(st.nextGame.venue) + '</div>' : '') +
          '</div>';
      } else {
        ng.innerHTML = '';
      }
    }
    const linksEl = document.getElementById('links-' + team.cardClass);
    if (linksEl) linksEl.innerHTML = team.links.map(x => '<a href="' + esc(STL.utils.safeUrl(x.href)) + '" target="_blank" rel="noopener">' + esc(x.text) + '</a>').join('') + STL.render.calendarLinkHtml(team);
    const badge = document.getElementById('badge-' + team.cardClass);
    if (badge) {
      const active = st.remaining == null || parseInt(st.remaining) > 0;
      badge.textContent = active ? 'Active' : 'Offseason';
      badge.className = 'tstatus ' + (active ? 'status-active' : 'status-offseason');
      STL.render.syncOtherTile(team, rec, badge.className);
    } else {
      STL.render.syncOtherTile(team, rec, 'status-active');
    }
  },

  renderAmbushCard: function(team, data) {
    const esc = STL.utils.escHtml;
    const body = document.getElementById('body-' + team.cardClass);
    if (!body || !data) return;

    const std = data.ambushStanding || {};
    const ts = (data.teamStats && data.teamStats.summary) || {};
    const liveGame = data.liveGame || null;
    const lastGame = data.lastGame || null;
    const nextGame = data.nextGame || null;

    const w = std.wins != null ? std.wins : 0;
    const l = std.losses != null ? std.losses : 0;
    const otl = std.otl != null ? std.otl : 0;
    const gp = std.gp != null ? std.gp : (w + l + otl);
    let rec = w + '-' + l + '-' + otl;
    if (gp > 0) {
      rec += ' (' + (w / gp).toFixed(3).replace(/^0/, '') + ')';
    }

    const rkNum = parseInt(std.rank, 10);
    let standingStr = '';
    if (isFinite(rkNum) && rkNum > 0) {
      standingStr = rkNum + STL.utils.suffix(rkNum) + ' in MASL';
    }
    const standingFull = [
      standingStr,
      (std.gf != null && std.ga != null) ? (std.gf + ' GF / ' + std.ga + ' GA' + (std.diff ? ' (' + std.diff + ' GD)' : '')) : ''
    ].filter(Boolean).join(' · ');

    const rawAmbushStreak = String(std.streak || ts.streak || '').trim();
    let ambushStreak = null;
    const am1 = rawAmbushStreak.match(/^(W|L|OTL|OT)\s*(\d+)$/i);
    const am2 = !am1 ? rawAmbushStreak.match(/^(\d+)\s*(W|L|OTL|OT)$/i) : null;
    if (am1) ambushStreak = (/^W/i.test(am1[1]) ? 1 : -1) * parseInt(am1[2], 10);
    else if (am2) ambushStreak = (/^W/i.test(am2[2]) ? 1 : -1) * parseInt(am2[1], 10);

    let ambushRecent = [];
    if (Array.isArray(data.schedule) && data.schedule.length) {
      ambushRecent = data.schedule
        .filter(function(g) { return g && g.isFinal && g.result && !/preseason/i.test(g.gameType || ''); })
        .sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); })
        .map(function(g) { return g.result; });
    } else if (lastGame && lastGame.isFinal && lastGame.result) {
      ambushRecent = [lastGame.result];
    }
    const ambushRate = gp > 0 ? (std.points != null ? (std.points / (gp * 3)) : ((w * 3 + otl) / (gp * 3))) : null;
    const ambushTrend = STL.utils.computeTeamTrend({
      cardClass: team.cardClass,
      sport: 'soccer',
      isMasl: true,
      rank: (isFinite(rkNum) && rkNum > 0) ? rkNum : null,
      seasonRate: ambushRate,
      gp: gp,
      recent: ambushRecent,
      streak: ambushStreak
    });

    const headSub = document.getElementById('headSub-' + team.cardClass);
    if (headSub) {
      const arrow = STL.render.trendArrowHtml(ambushTrend);
      headSub.innerHTML = esc(rec) + (arrow ? ' ' + arrow : '');
    }
    document.getElementById('record-' + team.cardClass).textContent = rec;

    const pointsRow = document.getElementById('pointsRow-' + team.cardClass);
    const pointsEl = document.getElementById('points-' + team.cardClass);
    if (pointsRow && pointsEl) {
      if (std.points != null) {
        pointsRow.style.display = '';
        pointsEl.textContent = std.points;
      } else {
        pointsRow.style.display = 'none';
      }
    }

    const standingRow = document.getElementById('standingRow-' + team.cardClass);
    const standingEl = document.getElementById('standing-' + team.cardClass);
    if (standingRow && standingEl) {
      if (standingFull) {
        standingRow.style.display = '';
        standingEl.innerHTML = esc(standingFull) + STL.render.trendInlineHtml(ambushTrend);
      } else {
        standingRow.style.display = 'none';
      }
    }

    const splitsRow = document.getElementById('splitsRow-' + team.cardClass);
    const splitsEl = document.getElementById('splits-' + team.cardClass);
    if (splitsRow && splitsEl) {
      const splitBits = [];
      if (std.home) splitBits.push('H ' + std.home);
      if (std.away) splitBits.push('A ' + std.away);
      if (splitBits.length) {
        splitsRow.style.display = '';
        splitsEl.textContent = splitBits.join(' · ');
      } else {
        splitsRow.style.display = 'none';
      }
    }

    const tsRow = document.getElementById('teamStatsRow-' + team.cardClass);
    const tsEl = document.getElementById('teamStats-' + team.cardClass);
    if (tsRow && tsEl) {
      const bits = [];
      if (ts.ppPct) bits.push('PP ' + ts.ppPct);
      if (ts.pkPct) bits.push('PK ' + ts.pkPct);
      if (ts.goalsForAvg) bits.push(ts.goalsForAvg + ' GF/G');
      if (bits.length) {
        tsRow.style.display = '';
        tsEl.textContent = bits.join(' · ');
      } else {
        tsRow.style.display = 'none';
      }
    }

    const streakRow = document.getElementById('streakRow-' + team.cardClass);
    const streakEl = document.getElementById('streak-' + team.cardClass);
    if (streakRow && streakEl) {
      let sTxt = '';
      let sCls = '';
      const rawStreak = String(std.streak || ts.streak || '').trim();
      const m1 = rawStreak.match(/^(W|L|OTL|OT|D)\s*(\d+)$/i);
      const m2 = !m1 ? rawStreak.match(/^(\d+)\s*(W|L|OTL|OT|D)$/i) : null;
      if (m1) {
        const kind = m1[1].toUpperCase(), num = m1[2];
        if (kind === 'W') { sTxt = 'Won ' + num; sCls = 'win'; }
        else if (kind === 'L') { sTxt = 'Lost ' + num; sCls = 'loss'; }
        else if (kind === 'OTL' || kind === 'OT') { sTxt = 'OTL ' + num; sCls = 'loss'; }
        else { sTxt = 'Drew ' + num; sCls = 'draw'; }
      } else if (m2) {
        const num = m2[1], kind = m2[2].toUpperCase();
        if (kind === 'W') { sTxt = 'Won ' + num; sCls = 'win'; }
        else if (kind === 'L') { sTxt = 'Lost ' + num; sCls = 'loss'; }
        else { sTxt = rawStreak; sCls = 'draw'; }
      } else if (rawStreak && rawStreak !== '-') {
        sTxt = rawStreak;
        sCls = /^W/i.test(rawStreak) ? 'win' : /^L/i.test(rawStreak) ? 'loss' : 'draw';
      }
      if (sTxt) {
        streakRow.style.display = '';
        streakEl.textContent = sTxt;
        streakEl.className = 'stat-value ' + sCls;
      } else {
        streakRow.style.display = 'none';
      }
    }

    // Live state wiring for Hero & live banner
    team._liveEvent = null;
    team._liveScoreData = null;
    team._liveStatus = null;
    team._liveBoxScore = null;
    if (liveGame) {
      const ourComp = {
        team: { id: String(team.id), abbreviation: 'STL', displayName: team.name },
        homeAway: liveGame.isHome ? 'home' : 'away',
        score: String(liveGame.ourScore != null ? liveGame.ourScore : 0)
      };
      const oppComp = {
        team: { id: String(liveGame.oppId || 'opp'), abbreviation: liveGame.oppAbbr || 'OPP', displayName: liveGame.oppName || 'Opponent' },
        homeAway: liveGame.isHome ? 'away' : 'home',
        score: String(liveGame.oppScore != null ? liveGame.oppScore : 0)
      };
      team._liveScoreData = [ourComp, oppComp];
      team._liveStatus = { displayClock: '', type: { state: 'in', detail: liveGame.status || 'In Progress' } };
      team._liveEvent = {
        id: 'masl-' + liveGame.gameId,
        date: liveGame.datetimeTz || liveGame.date,
        competitions: [{ competitors: team._liveScoreData, status: team._liveStatus }]
      };
      if (liveGame.boxScore) {
        team._liveBoxScore = liveGame.boxScore;
      }
    }

    const lastGameEl = document.getElementById('lastGame-' + team.cardClass);
    if (lastGameEl) {
      if (liveGame) {
        const vs = liveGame.isHome ? 'vs' : '@';
        lastGameEl.innerHTML = '<span class="stat-value win">' +
          esc(liveGame.ourScore) + '-' + esc(liveGame.oppScore) + ' ' + vs + ' ' + esc(liveGame.oppAbbr || liveGame.oppShort) +
          (liveGame.status ? ' &middot; ' + esc(liveGame.status) : '') + '</span>';
      } else if (lastGame && lastGame.text) {
        lastGameEl.innerHTML = '<span class="stat-value ' + esc(lastGame.cls || '') + '">' + esc(lastGame.text) + '</span>';
      } else {
        lastGameEl.innerHTML = '<span style="color:var(--card-mute);">N/A</span>';
      }
    }

    const boxScoreEl = document.getElementById('boxScore-' + team.cardClass);
    if (boxScoreEl) {
      if (liveGame && liveGame.boxScore) {
        const bsHtml = STL.render.renderBoxScore(team);
        boxScoreEl.innerHTML = bsHtml ? '<div class="boxscore-body">' + bsHtml + '</div>' : '';
      } else if (!liveGame && lastGame && lastGame.boxScore) {
        team._boxScoreData = lastGame.boxScore;
        team._lastGameEventId = lastGame.boxScore.eventId;
        team._boxScoreEventId = lastGame.boxScore.eventId;
        const bsHtml = STL.render.renderBoxScore(team);
        boxScoreEl.innerHTML = bsHtml ? '<div class="boxscore-body">' + bsHtml + '</div>' : '';
      } else {
        boxScoreEl.innerHTML = '';
      }
    }

    const nextIso = nextGame ? (nextGame.datetimeTz || nextGame.date) : null;
    team._upcomingEvent = nextIso ? { date: nextIso } : null;

    const headNext = document.getElementById('headNext-' + team.cardClass);
    if (headNext) {
      if (liveGame) {
        const vs = liveGame.isHome ? 'vs' : '@';
        headNext.textContent = 'LIVE: ' + vs + ' ' + (liveGame.oppAbbr || liveGame.oppShort) + ' (' + liveGame.ourScore + '-' + liveGame.oppScore + ')';
      } else if (nextGame) {
        const vs = nextGame.isHome ? 'vs' : '@';
        const dStr = STL.utils.formatDateStr(nextIso);
        headNext.textContent = 'Next: ' + vs + ' ' + (nextGame.oppShort || nextGame.oppName || nextGame.oppAbbr) + (dStr ? ' · ' + dStr : '');
      } else {
        headNext.textContent = standingStr || '';
      }
    }

    const nextGameEl = document.getElementById('nextGame-' + team.cardClass);
    if (nextGameEl) {
      const targetGame = liveGame || nextGame;
      if (targetGame) {
        const vs = targetGame.isHome ? 'vs' : '@';
        const iso = targetGame.datetimeTz || targetGame.date;
        const dateFull = STL.utils.formatDateStr(iso, true);
        const timeFull = STL.utils.formatTimeStr(iso);
        const remNote = (!liveGame && data.gamesRemaining != null && data.gamesTotal)
          ? (data.gamesRemaining + ' of ' + data.gamesTotal + ' games remaining')
          : '';
        const metaParts = [targetGame.venue, remNote].filter(Boolean);
        nextGameEl.innerHTML =
          '<div class="next-game">' +
            '<div class="next-game-label">' + (liveGame ? 'In Progress' : 'Next Game') + '</div>' +
            '<div class="next-game-detail">' + [esc(vs + ' ' + (targetGame.oppName || targetGame.oppShort)), esc(dateFull), esc(timeFull)].filter(Boolean).join(' &middot; ') + '</div>' +
            (liveGame && liveGame.status ? '<div style="color:var(--card-mute);font-size:0.75rem;margin-top:2px;">' + esc(liveGame.status) + '</div>' : '') +
            (metaParts.length ? '<div style="color:var(--card-mute);font-size:0.75rem;margin-top:2px;">' + esc(metaParts.join(' · ')) + '</div>' : '') +
          '</div>';
      } else {
        nextGameEl.innerHTML = '<div class="empty-msg">No upcoming games scheduled</div>';
      }
    }

    const timerEl = document.getElementById('countdown-' + team.cardClass);
    if (timerEl) {
      if (!liveGame && nextIso && isFinite(new Date(nextIso))) {
        timerEl.dataset.target = nextIso;
        timerEl.style.display = '';
      } else {
        timerEl.dataset.target = '';
        timerEl.style.display = 'none';
      }
    }

    const banner = document.getElementById('liveBanner-' + team.cardClass);
    const scoreEl = document.getElementById('liveScore-' + team.cardClass);
    const infoEl = document.getElementById('liveInfo-' + team.cardClass);
    if (banner && scoreEl && infoEl) {
      if (liveGame) {
        banner.style.display = 'flex';
        scoreEl.textContent = String(liveGame.ourScore ?? 0) + '-' + String(liveGame.oppScore ?? 0);
        const vs = liveGame.isHome ? 'vs' : '@';
        infoEl.innerHTML = vs + ' ' + esc(liveGame.oppAbbr || liveGame.oppShort) + '<br>' + esc(liveGame.status || 'Live');
      } else {
        banner.style.display = 'none';
      }
    }

    const linksEl = document.getElementById('links-' + team.cardClass);
    if (linksEl) {
      const links = (team.links || []).map(function(l) {
        if (l.text === 'Watch' && (liveGame || nextGame) && (liveGame || nextGame).watchUrl) {
          return { text: l.text, href: (liveGame || nextGame).watchUrl };
        }
        if (l.text === 'Tickets' && nextGame && nextGame.ticketsUrl) {
          return { text: l.text, href: nextGame.ticketsUrl };
        }
        return l;
      });
      linksEl.innerHTML = links.map(l => '<a href="' + esc(STL.utils.safeUrl(l.href)) + '" target="_blank" rel="noopener">' + esc(l.text) + '</a>').join('') +
        STL.render.calendarLinkHtml(team);
    }

    const badge = document.getElementById('badge-' + team.cardClass);
    if (badge) {
      if (liveGame) {
        badge.textContent = 'Live';
        badge.className = 'tstatus status-live';
      } else if (nextGame) {
        const daysUntil = nextIso ? (new Date(nextIso).getTime() - Date.now()) / 86400000 : 0;
        const isPlayoff = /playoff|postseason|semifinal|final/i.test(String(nextGame.gameType || ''));
        if (isPlayoff) {
          badge.textContent = 'Playoffs';
          badge.className = 'tstatus status-playoffs';
        } else if (daysUntil > 21 && gp === 0) {
          badge.textContent = 'Offseason';
          badge.className = 'tstatus status-offseason';
        } else {
          badge.textContent = 'Active';
          badge.className = 'tstatus status-active';
        }
      } else {
        const hasRem = data.gamesRemaining != null && Number(data.gamesRemaining) > 0;
        badge.textContent = hasRem ? 'Active' : 'Offseason';
        badge.className = 'tstatus ' + (hasRem ? 'status-active' : 'status-offseason');
      }
    }
    STL.render.syncOtherTile(team, rec, badge ? badge.className : 'status-active');
  },

  renderPslCard: function(team) {
    const esc = STL.utils.escHtml;
    const body = document.getElementById('body-' + team.cardClass);
    if (!body) return;

    const sched = team.pslSchedule || {};
    const games = Array.isArray(sched.games) ? sched.games : [];
    const oppMap = sched.opponents || {};
    const oppInfo = function(code) {
      return oppMap[code] || { abbr: code, name: code };
    };
    const parseLocalNoon = function(isoDate) {
      const p = String(isoDate || '').split('-');
      if (p.length !== 3) return null;
      return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10), 12, 0, 0);
    };
    const fmtFullDate = function(isoDate) {
      const d = parseLocalNoon(isoDate);
      if (!d || !isFinite(d)) return '';
      return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    };
    const fmtShortDate = function(isoDate) {
      const d = parseLocalNoon(isoDate);
      if (!d || !isFinite(d)) return '';
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    };
    const fmtRange = function(startIso, endIso) {
      const s = parseLocalNoon(startIso);
      const e = parseLocalNoon(endIso);
      if (!s || !e) return '';
      const sm = s.toLocaleDateString('en-US', { month: 'short' });
      const em = e.toLocaleDateString('en-US', { month: 'short' });
      if (startIso === endIso) return sm + ' ' + s.getDate();
      if (sm === em) return sm + ' ' + s.getDate() + '\u2013' + e.getDate();
      return sm + ' ' + s.getDate() + ' \u2013 ' + em + ' ' + e.getDate();
    };

    const now = new Date();
    const todayIso = now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0');

    let homeCount = 0;
    let awayCount = 0;
    let nextGame = null;
    let homeOpener = null;
    const series = [];
    games.forEach(function(g) {
      if (g.home) homeCount++;
      else awayCount++;
      if (!nextGame && g.date >= todayIso) nextGame = g;
      if (!homeOpener && g.home) homeOpener = g;
      const last = series.length ? series[series.length - 1] : null;
      if (last && last.opp === g.opp && last.home === g.home) {
        const prevD = parseLocalNoon(last.end);
        const curD = parseLocalNoon(g.date);
        const gap = (prevD && curD) ? Math.round((curD - prevD) / 86400000) : 99;
        if (gap <= 1) {
          last.end = g.date;
          last.count++;
          if (g.note && !last.note) last.note = g.note;
          return;
        }
      }
      series.push({
        start: g.date,
        end: g.date,
        opp: g.opp,
        home: !!g.home,
        count: 1,
        note: g.note || ''
      });
    });

    const headSub = document.getElementById('headSub-' + team.cardClass);
    if (headSub) headSub.textContent = '2027 Season';

    const recordEl = document.getElementById('record-' + team.cardClass);
    if (recordEl) recordEl.textContent = 'Inaugural 2027 (0-0)';

    const pointsRow = document.getElementById('pointsRow-' + team.cardClass);
    if (pointsRow) pointsRow.style.display = 'none';

    const standingRow = document.getElementById('standingRow-' + team.cardClass);
    const standingEl = document.getElementById('standing-' + team.cardClass);
    if (standingRow && standingEl) {
      standingRow.style.display = '';
      standingEl.textContent = (sched.season || '2027 Inaugural Season') + ' \u00B7 6 teams';
    }

    const splitsRow = document.getElementById('splitsRow-' + team.cardClass);
    const splitsEl = document.getElementById('splits-' + team.cardClass);
    if (splitsRow && splitsEl && games.length) {
      splitsRow.style.display = '';
      splitsEl.textContent = homeCount + ' Home \u00B7 ' + awayCount + ' Away';
    }

    const tsRow = document.getElementById('teamStatsRow-' + team.cardClass);
    if (tsRow) tsRow.style.display = 'none';

    const streakRow = document.getElementById('streakRow-' + team.cardClass);
    if (streakRow) streakRow.style.display = 'none';

    const lg = document.getElementById('lastGame-' + team.cardClass);
    if (lg && lg.parentElement) lg.parentElement.style.display = 'none';

    const boxScoreEl = document.getElementById('boxScore-' + team.cardClass);
    if (boxScoreEl) boxScoreEl.innerHTML = '';

    const headNext = document.getElementById('headNext-' + team.cardClass);
    if (headNext) {
      if (nextGame) {
        const vs = nextGame.home ? 'vs' : '@';
        headNext.textContent = 'Next: ' + vs + ' ' + oppInfo(nextGame.opp).abbr + ' \u00B7 ' + fmtShortDate(nextGame.date);
      } else {
        headNext.textContent = sched.season || '2027 Inaugural Season';
      }
    }

    const nextIso = nextGame ? (nextGame.datetime || (nextGame.date + 'T19:00:00-05:00')) : null;
    team._upcomingEvent = nextIso ? { date: nextIso } : null;

    const nextGameEl = document.getElementById('nextGame-' + team.cardClass);
    if (nextGameEl) {
      if (nextGame) {
        const vs = nextGame.home ? 'vs' : '@';
        const label = nextGame.note || 'Next Game';
        const subBits = [];
        if (homeOpener && homeOpener.date !== nextGame.date) {
          subBits.push('Home Opener: vs ' + oppInfo(homeOpener.opp).name + ' (' + fmtRange(homeOpener.date, homeOpener.date) + ')');
        }
        if (sched.homeVenue) subBits.push(sched.homeVenue);
        if (sched.ticketsNote) subBits.push(sched.ticketsNote);
        nextGameEl.innerHTML =
          '<div class="next-game">' +
            '<div class="next-game-label">' + esc(label) + '</div>' +
            '<div class="next-game-detail">' + esc(vs + ' ' + oppInfo(nextGame.opp).name) + ' &middot; ' + esc(fmtFullDate(nextGame.date)) + '</div>' +
            (subBits.length ? '<div style="color:var(--card-mute);font-size:0.75rem;margin-top:2px;">' + esc(subBits.join(' \u00B7 ')) + '</div>' : '') +
          '</div>';
      } else {
        nextGameEl.innerHTML = '<div class="empty-msg">2027 schedule complete</div>';
      }
    }

    const timerEl = document.getElementById('countdown-' + team.cardClass);
    if (timerEl) {
      if (nextIso && isFinite(new Date(nextIso))) {
        timerEl.dataset.target = nextIso;
        timerEl.style.display = '';
        if (window.STL && STL.dashboard && STL.dashboard.updateCountdowns) {
          STL.dashboard.updateCountdowns();
        }
      } else {
        timerEl.dataset.target = '';
        timerEl.style.display = 'none';
      }
    }

    const banner = document.getElementById('liveBanner-' + team.cardClass);
    if (banner) banner.style.display = 'none';

    const capContainer = document.getElementById('capContainer-' + team.cardClass);
    if (capContainer) capContainer.style.display = 'none';

    const affContainer = document.getElementById('affContainer-' + team.cardClass);
    const affLabel = document.getElementById('affLabel-' + team.cardClass);
    const affPanel = document.getElementById('affPanel-' + team.cardClass);
    if (affContainer && affPanel && series.length) {
      affContainer.style.display = '';
      if (affLabel) affLabel.textContent = '2027 Schedule (' + games.length + ' games)';
      affPanel.innerHTML = series.map(function(s) {
        const vs = s.home ? 'vs' : '@';
        const opp = oppInfo(s.opp);
        const tag = (s.home ? 'HOME' : 'AWAY') + ' \u00B7 ' + s.count + 'G';
        return '<div class="aff-row">' +
          '<div class="aff-top">' +
            '<span class="aff-name">' + esc(fmtRange(s.start, s.end)) + ' &middot; ' + esc(vs + ' ' + opp.name) + '</span>' +
            '<span class="aff-level">' + esc(tag) + '</span>' +
          '</div>' +
          (s.note ? '<div class="aff-sub">' + esc(s.note) + '</div>' : '') +
        '</div>';
      }).join('');
      if (window._affOpen && window._affOpen[team.cardClass]) {
        const toggle = affContainer.querySelector('.aff-toggle');
        if (toggle) { toggle.classList.add('open'); affPanel.classList.add('open'); }
      }
    }

    const linksEl = document.getElementById('links-' + team.cardClass);
    if (linksEl) {
      linksEl.innerHTML = (team.links || []).map(function(l) {
        return '<a href="' + esc(STL.utils.safeUrl(l.href)) + '" target="_blank" rel="noopener">' + esc(l.text) + '</a>';
      }).join('') + STL.render.calendarLinkHtml(team);
    }

    const badge = document.getElementById('badge-' + team.cardClass);
    let statusClass = 'status-offseason';
    let statusText = 'Offseason';
    if (nextGame) {
      const nextDt = parseLocalNoon(nextGame.date);
      const daysUntil = nextDt ? (nextDt.getTime() - now.getTime()) / 86400000 : 999;
      if (daysUntil <= 14) {
        statusClass = 'status-active';
        statusText = 'Active';
      }
    }
    if (badge) {
      badge.textContent = statusText;
      badge.className = 'tstatus ' + statusClass;
    }
    STL.render.syncOtherTile(team, '2027', statusClass);
  },

  /* Affiliates dropdown: static rows render with the parent card; live
     record + prospects fill in when STL.api.fetchAffiliates resolves. */

  renderAffShell: function(team) {
    const key = STL.utils.affKey(team.cardClass);
    const container = document.getElementById('affContainer-' + team.cardClass);
    const panel = document.getElementById('affPanel-' + team.cardClass);
    const label = document.getElementById('affLabel-' + team.cardClass);
    if (!key || !container || !panel) return;
    const list = (STL.config.AFFILIATES && STL.config.AFFILIATES[key]) || [];
    if (!list.length) { container.style.display = 'none'; return; }
    container.style.display = '';
    if (label) label.textContent = key === 'cardinals' ? 'Farm System' : key === 'city-sc' ? 'CITY2/Academy' : 'Affiliates';
    panel.innerHTML = list.map(a => STL.render.affRowHtml(team.cardClass, a)).join('');
    if (window._affOpen && window._affOpen[team.cardClass]) {
      const toggle = container.querySelector('.aff-toggle');
      if (toggle) { toggle.classList.add('open'); panel.classList.add('open'); }
    }
  },

  affRowHtml: function(cardClass, aff) {
    const esc = STL.utils.escHtml;
    const cached = STL.api._affCache && STL.api._affCache[aff.name];
    let sub = '<span style="color:var(--card-mute);">tap to load record + prospects</span>';
    let gamesHtml = '';
    if (cached) {
      if (cached.error) {
        sub = '<span style="color:var(--card-mute);">live data unavailable</span>';
      } else if (cached.record) {
        const r = cached.record;
        const games = (r.wins || 0) + (r.losses || 0);
        if (games === 0) {
          sub = '<span style="color:var(--card-mute);">live data unavailable</span>';
        } else {
          let rec;
          if (r.ties != null && r.points != null && r.otl == null && r.pct === undefined) {
            rec = (r.wins || 0) + '-' + (r.losses || 0) + '-' + (r.ties || 0) + ' (' + (r.points || 0) + ' pts)';
          } else if (r.pct !== undefined && r.otl === undefined) {
            rec = (r.wins || 0) + '-' + (r.losses || 0) + (r.pct ? ' (' + r.pct + ')' : '');
          } else {
            rec = (r.wins || 0) + '-' + (r.losses || 0) + '-' + (r.otl || 0) +
              (r.sol ? '-' + r.sol : '') + ' (' + (r.points || 0) + ' pts)';
          }
          if (cached.isFinal && (cached.season || cached.seasonName)) {
            const tag = cached.season || String(cached.seasonName).replace(' Regular Season', '');
            rec += ' · Final ' + tag;
          }
          let recHtml = esc(rec);
          if (cached.standing) {
            recHtml += '<br><span style="color:var(--card-mute);font-weight:400;">' + esc(cached.standing) + '</span>';
          }
          if (cached.goals && cached.goals.gf != null && cached.goals.ga != null) {
            const gd = cached.goals.gf - cached.goals.ga;
            recHtml += '<br><span style="color:var(--card-mute);font-weight:400;">' +
              esc(cached.goals.gf) + ' GF &middot; ' + esc(cached.goals.ga) + ' GA (' + esc(gd > 0 ? '+' + gd : String(gd)) + ' GD)</span>';
          }
          sub = '<span class="aff-rec">' + recHtml + '</span>';
        }
      } else if (cached.note) {
        sub = '<span style="color:var(--card-mute);">' + esc(cached.note) + '</span>';
      } else if (cached.seasonStart) {
        sub = '<span style="color:var(--card-mute);">season begins ' + esc(STL.render.fmtSeasonStart(cached.seasonStart)) + '</span>';
      }
      if (cached.lastGame) gamesHtml += '<div class="aff-game">Last: ' + esc(cached.lastGame) + '</div>';
      if (cached.nextGame) gamesHtml += '<div class="aff-game">Next: ' + esc(cached.nextGame) + '</div>';
    }
    let pros = '';
    if (cached && cached.prospects && cached.prospects.length) {
      const pSeason = cached.prospectSeason || cached.season;
      let prosLabel = cached.prospectLabel || 'Rising prospects';
      if (!cached.prospectLabel && pSeason && (cached.isFinal || pSeason !== STL.api.milbSeasonYear())) {
        prosLabel = 'Top performers · ' + pSeason;
      } else if (!cached.prospectLabel && cached.isFinal && cached.seasonName) {
        prosLabel = 'Top performers · ' + String(cached.seasonName).replace(' Regular Season', '');
      }
      const cardsHtml = function(p) {
        const y = p.yellow || 0;
        const r = p.red || 0;
        if (!y && !r) return '';
        const sq = function(kind, n) {
          if (n > 4) {
            return '<i class="card-sq ' + kind + '"></i>' +
              '<span class="card-n">&times;' + n + '</span>';
          }
          return new Array(n + 1).join('<i class="card-sq ' + kind + '"></i>');
        };
        const label = y + ' yellow, ' + r + ' red';
        return '<span class="card-marks" role="img" aria-label="' + esc(label) + '" title="' + esc(label) + '">' +
          (y ? sq('y', y) : '') + (r ? sq('r', r) : '') + '</span>';
      };
      pros = '<div class="prospects">' +
        '<div class="prospects-label">' + esc(prosLabel) + '</div>' +
        cached.prospects.map(p =>
          '<div class="prospect-row">' + (p.pos ? '<span class="pos">' + esc(p.pos) + '</span>' : '') +
          '<span class="name">' + esc(p.name) + '</span>' +
          '<span class="pline">' + esc(p.line) + cardsHtml(p) + '</span></div>'
        ).join('') + '</div>';
    }
    return '<div class="aff-row" id="aff-' + esc(cardClass) + '-' + esc(aff.name.replace(/[^a-z0-9]/gi, '')) + '">' +
      '<div class="aff-top"><span class="aff-name">' + esc(aff.name) + '</span>' +
      '<span class="aff-level">' + esc(aff.level) + '</span></div>' +
      '<div class="aff-sub">' + sub + ' &middot; <a href="' + esc(STL.utils.safeUrl(aff.site)) + '" target="_blank" rel="noopener">site</a></div>' +
      gamesHtml + pros + '</div>';
  },

  fmtSeasonStart: function(iso) {
    try {
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      const parts = String(iso).split('-');
      return months[parseInt(parts[1]) - 1] + ' ' + parseInt(parts[2]);
    } catch (e) { return String(iso); }
  },

  refreshAffPanel: function(cardClass) {
    const key = STL.utils.affKey(cardClass);
    if (!key) return;
    const panel = document.getElementById('affPanel-' + cardClass);
    if (!panel || !panel.classList.contains('open')) {
      // Still refresh underlying HTML so it is current on next open.
      const team = STL.dashboard.teamList().find(t => t.cardClass === cardClass) ||
        STL.config.TEAMS.find(t => t.cardClass === cardClass);
      if (!team) return;
      const list = (STL.config.AFFILIATES && STL.config.AFFILIATES[key]) || [];
      panel.innerHTML = list.map(a => STL.render.affRowHtml(cardClass, a)).join('');
      return;
    }
    const team = STL.dashboard.teamList().find(t => t.cardClass === cardClass) ||
      STL.config.TEAMS.find(t => t.cardClass === cardClass);
    if (!team) return;
    const list = (STL.config.AFFILIATES && STL.config.AFFILIATES[STL.utils.affKey(cardClass)]) || [];
    panel.innerHTML = list.map(a => STL.render.affRowHtml(cardClass, a)).join('');
  },
};
