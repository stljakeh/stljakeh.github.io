#!/usr/bin/env python3
"""Build daily game-log + upcoming schedule snapshot for active former St. Louis players.

Sources (all public, official):
- Cardinals alumni (MLB): statsapi.mlb.com 2026 gameLog + 2027 upcoming team schedules
- Blues alumni (NHL): api-web.nhle.com 2026-27 player game-log + club-schedule-season (final + future)
- CITY SC alumni (MLS & global soccer): site.web.api.espn.com soccer gamelog + fixture=true upcoming
- Battlehawks & Rams alumni (NFL): site.web.api.espn.com 2026 NFL gamelog + team upcoming schedule

Writes compact JSON to Sports/data/former-players-calendar.json.
Stdlib only.
"""
import concurrent.futures
import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

UA = {"User-Agent": "stljakeh.github.io-fpcal/1.0"}
STL_TZ = ZoneInfo("America/Chicago")

MLB_SEASON = "2026"
MLB_NEXT_SEASON = "2027"
NHL_SEASON = "20262027"
NFL_SEASON = "2026"
MIN_SOCCER_DATE = "2026-01-01"

ROOT = os.path.dirname(os.path.abspath(__file__))
FP_PATH = os.path.join(ROOT, "..", "data", "former-players.json")
OUT_PATH = os.path.join(ROOT, "..", "data", "former-players-calendar.json")


def fetch_json(url, timeout=15):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        if r.status != 200:
            raise RuntimeError("HTTP %d" % r.status)
        return json.loads(r.read().decode("utf-8", "ignore"))


def to_stl_date(iso_str):
    if not iso_str:
        return ""
    s = str(iso_str).strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return s
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(STL_TZ).strftime("%Y-%m-%d")
    except Exception:
        return s[:10]


def normalize_espn_score(score_str, result):
    if not score_str:
        return ""
    m = re.match(r"^\s*(\d+)\s*[-–]\s*(\d+)\s*$", str(score_str))
    if not m:
        return str(score_str).strip()
    a, b = int(m.group(1)), int(m.group(2))
    if result == "L" and a > b:
        return "%d-%d" % (b, a)
    if result == "W" and a < b:
        return "%d-%d" % (b, a)
    return "%d-%d" % (a, b)


def to_num(v):
    try:
        return float(str(v).replace(",", "").strip())
    except (TypeError, ValueError):
        return 0.0


def to_int(v):
    try:
        return int(float(str(v).replace(",", "").strip()))
    except (TypeError, ValueError):
        return 0


def format_mlb_hitting_summary(st):
    ab = to_int(st.get("atBats"))
    h = to_int(st.get("hits"))
    hr = to_int(st.get("homeRuns"))
    rbi = to_int(st.get("rbi"))
    r = to_int(st.get("runs"))
    bb = to_int(st.get("baseOnBalls"))
    so = to_int(st.get("strikeOuts"))
    sb = to_int(st.get("stolenBases"))
    dbl = to_int(st.get("doubles"))
    trp = to_int(st.get("triples"))
    parts = ["%d-%d" % (h, ab)]
    if hr:
        parts.append("%d HR" % hr if hr > 1 else "HR")
    if trp:
        parts.append("%d 3B" % trp if trp > 1 else "3B")
    if dbl:
        parts.append("%d 2B" % dbl if dbl > 1 else "2B")
    if rbi:
        parts.append("%d RBI" % rbi)
    if r:
        parts.append("%d R" % r if r > 1 else "R")
    if bb:
        parts.append("%d BB" % bb if bb > 1 else "BB")
    if sb:
        parts.append("%d SB" % sb if sb > 1 else "SB")
    if so and h == 0 and not bb:
        parts.append("%d K" % so if so > 1 else "K")
    hl = 1 if (hr >= 1 or h >= 3 or rbi >= 3 or sb >= 2) else 0
    return " · ".join(parts), hl


def format_mlb_pitching_summary(st):
    ip = str(st.get("inningsPitched") or "0.0")
    er = to_int(st.get("earnedRuns"))
    h = to_int(st.get("hits"))
    so = to_int(st.get("strikeOuts"))
    bb = to_int(st.get("baseOnBalls"))
    sv = to_int(st.get("saves"))
    hld = to_int(st.get("holds"))
    w = to_int(st.get("wins"))
    l = to_int(st.get("losses"))
    parts = []
    if w:
        parts.append("W")
    elif l:
        parts.append("L")
    if sv:
        parts.append("SV")
    elif hld:
        parts.append("HLD")
    parts.append("%s IP" % ip)
    parts.append("%d H" % h)
    parts.append("%d ER" % er)
    parts.append("%d K" % so)
    if bb:
        parts.append("%d BB" % bb)
    ip_f = to_num(ip)
    hl = 1 if (sv >= 1 or so >= 7 or (ip_f >= 6.0 and er <= 2)) else 0
    return " · ".join(parts), hl


WINTER_LEAGUES = {"LIDOM", "LVBP", "LMP", "LBPRC"}
IND_LEAGUES = {"LMB", "Atlantic League"}


def mlb_sport_id_for_league(lg):
    s = str(lg or "").strip()
    if s in WINTER_LEAGUES:
        return 17
    if s in IND_LEAGUES:
        return 23
    if s.startswith("Triple-A"):
        return 11
    if s.startswith("Double-A"):
        return 12
    if s.startswith("High-A"):
        return 13
    if s.startswith("Single-A"):
        return 14
    if s.startswith("Rookie"):
        return 16
    return 1


def fetch_mlb_teams():
    by_name = {}
    by_abbr = {}
    for spid in (1, 11, 16, 17, 23):
        try:
            data = fetch_json("https://statsapi.mlb.com/api/v1/teams?sportId=%d" % spid, timeout=12)
            for t in data.get("teams") or []:
                nm = t.get("name") or ""
                ab = t.get("abbreviation") or nm
                tid = t.get("id")
                if nm and nm not in by_name:
                    by_name[nm] = ab
                if spid == 1 and ab and tid:
                    by_abbr[ab.upper()] = tid
        except Exception:
            continue
    return by_name, by_abbr


def normalize_winter_league_label(raw_name, fallback=""):
    s = str(raw_name or "").lower()
    if "dominican" in s or "lidom" in s:
        return "LIDOM"
    if "venezuela" in s or "lvbp" in s:
        return "LVBP"
    if "pacifico" in s or "pacífico" in s or "lmp" in s:
        return "LMP"
    if "roberto clemente" in s or "puerto rico" in s or "lbprc" in s:
        return "LBPRC"
    return fallback or str(raw_name or "Winter")


def _fetch_mlb_gamelog_for_sport(p, spid, lg_label):
    pid = p["id"].split("-", 1)[1]
    is_pitcher = str(p.get("position") or "").upper() in ("P", "SP", "RP", "CP", "RHP", "LHP", "TWP")
    groups = ["pitching", "hitting"] if is_pitcher else ["hitting"]
    entries = []
    win_meta = None
    best_win_date = ""
    for grp in groups:
        if spid == 1:
            url = "https://statsapi.mlb.com/api/v1/people/%s/stats?stats=gameLog&season=%s&group=%s&gameType=R" % (
                pid, MLB_SEASON, grp
            )
        else:
            url = "https://statsapi.mlb.com/api/v1/people/%s/stats?stats=gameLog&season=%s&group=%s&sportId=%d" % (
                pid, MLB_SEASON, grp, spid
            )
        try:
            data = fetch_json(url, timeout=14)
        except Exception:
            continue
        stats_arr = data.get("stats") or []
        if not stats_arr:
            continue
        splits = stats_arr[0].get("splits") or []
        if grp == "hitting" and is_pitcher and len(splits) > 0:
            splits = [s for s in splits if to_int((s.get("stat") or {}).get("plateAppearances")) > 0]
        for s in splits:
            dt = s.get("date") or ""
            if not dt:
                continue
            st = s.get("stat") or {}
            if grp == "pitching":
                sline, hl = format_mlb_pitching_summary(st)
            else:
                sline, hl = format_mlb_hitting_summary(st)
            game_pk = (s.get("game") or {}).get("gamePk")
            team_info = s.get("team") or {}
            opp_info = s.get("opponent") or {}
            raw_lg = (s.get("league") or {}).get("name") or ""
            row_lg = normalize_winter_league_label(raw_lg, lg_label) if spid == 17 else (lg_label if spid != 1 else "MLB")
            if spid == 17 and team_info.get("id") and dt >= best_win_date:
                best_win_date = dt
                win_meta = {
                    "id": team_info.get("id"),
                    "name": team_info.get("name") or "",
                    "abbr": (p.get("currentTeamAbbr") or team_info.get("abbreviation") or "") if lg_label in WINTER_LEAGUES else (team_info.get("abbreviation") or ""),
                    "lg": row_lg,
                }
            is_home = bool(s.get("isHome"))
            is_win = s.get("isWin")
            res = "W" if is_win is True else ("L" if is_win is False else "")
            entries.append({
                "_gamePk": game_pk,
                "_teamId": team_info.get("id"),
                "d": dt,
                "p": p["id"],
                "t": p["formerTeamKey"],
                "c": team_info.get("name") or p.get("currentTeam") or "",
                "h": 1 if is_home else 0,
                "o": opp_info.get("name") or "",
                "r": res,
                "sc": "",
                "s": sline,
                "hl": hl,
                "u": ("https://www.mlb.com/gameday/%s" % game_pk) if game_pk else "",
                "lg": row_lg,
            })
        if grp == "pitching" and entries:
            break
    return entries, win_meta


def fetch_mlb_player(p):
    is_fa = bool(p.get("freeAgent"))
    lg_label = str(p.get("currentLeague") or "MLB").strip()
    spid = mlb_sport_id_for_league(lg_label)
    entries = []
    win_meta = None

    # Primary league game logs (skip MLB/MiLB primary query only for pure free agents)
    if not is_fa:
        prim_entries, prim_win = _fetch_mlb_gamelog_for_sport(p, spid, lg_label)
        entries.extend(prim_entries)
        if prim_win:
            win_meta = prim_win

    # Dual-league check: ALWAYS check Winter Leagues (sportId=17) for every mlb-* player
    # including MLB/MiLB/LMB players and free agents (e.g. Arenado in LBPRC, Ozuna in LIDOM).
    if is_fa or spid != 17:
        w_entries, w_meta = _fetch_mlb_gamelog_for_sport(p, 17, "Winter")
        if w_entries:
            entries.extend(w_entries)
        if w_meta:
            win_meta = w_meta

    return entries, win_meta


def enrich_mlb_scores(entries, team_abbr_map):
    game_pks = sorted({e["_gamePk"] for e in entries if e.get("_gamePk")})
    score_map = {}
    for i in range(0, len(game_pks), 150):
        chunk = ",".join(str(x) for x in game_pks[i:i + 150])
        url = "https://statsapi.mlb.com/api/v1/schedule?gamePks=%s" % chunk
        try:
            data = fetch_json(url, timeout=20)
        except Exception as e:
            print("MLB schedule batch warn:", e, file=sys.stderr)
            continue
        for dt_blk in data.get("dates") or []:
            for gm in dt_blk.get("games") or []:
                pk = gm.get("gamePk")
                teams = gm.get("teams") or {}
                home = teams.get("home") or {}
                away = teams.get("away") or {}
                if pk and home.get("score") is not None and away.get("score") is not None:
                    score_map[pk] = {
                        "hId": (home.get("team") or {}).get("id"),
                        "aId": (away.get("team") or {}).get("id"),
                        "hScore": int(home["score"]),
                        "aScore": int(away["score"]),
                    }
    for e in entries:
        pk = e.pop("_gamePk", None)
        tid = e.pop("_teamId", None)
        if e["c"] in team_abbr_map:
            e["c"] = team_abbr_map[e["c"]]
        if e["o"] in team_abbr_map:
            e["o"] = team_abbr_map[e["o"]]
        sc = score_map.get(pk)
        if sc:
            if tid == sc["hId"]:
                e["sc"] = "%d-%d" % (sc["hScore"], sc["aScore"])
            elif tid == sc["aId"]:
                e["sc"] = "%d-%d" % (sc["aScore"], sc["hScore"])
            elif e["h"]:
                e["sc"] = "%d-%d" % (sc["hScore"], sc["aScore"])
            else:
                e["sc"] = "%d-%d" % (sc["aScore"], sc["hScore"])


def _extract_mlb_broadcasts(gm):
    b_list = gm.get("broadcasts") or []
    names = []
    for b in b_list:
        if not isinstance(b, dict):
            continue
        btype = str(b.get("type") or "").upper()
        if btype and btype != "TV":
            continue
        nm = str(b.get("name") or b.get("callSign") or "").strip()
        if nm and nm not in names:
            names.append(nm)
    return ", ".join(names[:3])


def _extract_espn_broadcasts(comp):
    b_list = comp.get("broadcasts") or []
    names = []
    for b in b_list:
        if not isinstance(b, dict):
            continue
        nm = ""
        media = b.get("media") or {}
        if isinstance(media, dict):
            nm = str(media.get("shortName") or "").strip()
        if not nm:
            raw_names = b.get("names") or []
            if isinstance(raw_names, list) and raw_names:
                nm = str(raw_names[0] or "").strip()
        if nm and nm not in names:
            names.append(nm)
    return ", ".join(names[:3])


def fetch_mlb_upcoming(team_id, abbr, name_to_abbr):
    url = "https://statsapi.mlb.com/api/v1/schedule?sportId=1&season=%s&gameType=R&teamId=%d&hydrate=broadcasts(all)" % (
        MLB_NEXT_SEASON, team_id
    )
    try:
        data = fetch_json(url, timeout=14)
    except Exception:
        return []
    out = []
    seen = set()
    for blk in data.get("dates") or []:
        for gm in blk.get("games") or []:
            pk = gm.get("gamePk")
            if pk in seen:
                continue
            seen.add(pk)
            teams = gm.get("teams") or {}
            ht = (teams.get("home") or {}).get("team") or {}
            at = (teams.get("away") or {}).get("team") or {}
            is_home = 1 if ht.get("id") == team_id else 0
            opp_name = (at if is_home else ht).get("name") or ""
            opp_abbr = name_to_abbr.get(opp_name, opp_name[:3].upper())
            gd_iso = gm.get("gameDate") or ""
            d_local = gm.get("officialDate") or to_stl_date(gd_iso)
            item = {
                "d": d_local,
                "dt": gd_iso,
                "c": abbr,
                "h": is_home,
                "o": opp_abbr,
                "lg": "MLB",
                "u": ("https://www.mlb.com/gameday/%s" % pk) if pk else "",
            }
            br = _extract_mlb_broadcasts(gm)
            if br:
                item["br"] = br
            out.append(item)
    return out


def fetch_winter_upcoming(team_id, abbr, lg_label, name_to_abbr):
    today_iso = datetime.now(STL_TZ).strftime("%Y-%m-%d")
    end_iso = "%s-02-15" % MLB_NEXT_SEASON
    url = "https://statsapi.mlb.com/api/v1/schedule?sportId=17&teamId=%s&startDate=%s&endDate=%s&hydrate=broadcasts(all)" % (
        team_id, today_iso, end_iso
    )
    try:
        data = fetch_json(url, timeout=14)
    except Exception:
        return []
    out = []
    seen = set()
    for blk in data.get("dates") or []:
        for gm in blk.get("games") or []:
            st_abs = str((gm.get("status") or {}).get("abstractGameState") or "")
            if st_abs == "Final":
                continue
            pk = gm.get("gamePk")
            if pk in seen:
                continue
            seen.add(pk)
            teams = gm.get("teams") or {}
            ht = (teams.get("home") or {}).get("team") or {}
            at = (teams.get("away") or {}).get("team") or {}
            is_home = 1 if ht.get("id") == team_id else 0
            opp_name = (at if is_home else ht).get("name") or ""
            opp_abbr = name_to_abbr.get(opp_name, opp_name[:3].upper())
            us_name = (ht if is_home else at).get("name") or ""
            us_abbr = abbr or name_to_abbr.get(us_name, us_name[:3].upper())
            gd_iso = gm.get("gameDate") or ""
            d_local = gm.get("officialDate") or to_stl_date(gd_iso)
            item = {
                "d": d_local,
                "dt": gd_iso,
                "c": us_abbr,
                "h": is_home,
                "o": opp_abbr,
                "lg": lg_label,
                "u": ("https://www.mlb.com/gameday/%s" % pk) if pk else "",
            }
            br = _extract_mlb_broadcasts(gm)
            if br:
                item["br"] = br
            out.append(item)
    return out


def fetch_nhl_schedule(abbr):
    url = "https://api-web.nhle.com/v1/club-schedule-season/%s/%s" % (abbr, NHL_SEASON)
    try:
        data = fetch_json(url, timeout=14)
    except Exception:
        return {}, []
    finals = {}
    upcoming = []
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for g in data.get("games") or []:
        gid = g.get("id")
        st = g.get("gameState") or ""
        ht = g.get("homeTeam") or {}
        at = g.get("awayTeam") or {}
        link = ("https://www.nhl.com" + g["gameCenterLink"]) if g.get("gameCenterLink") else ""
        if st in ("OFF", "FINAL"):
            ot = ((g.get("gameOutcome") or {}).get("lastPeriodType") or "").upper()
            finals[gid] = {
                "hAbbr": ht.get("abbrev") or "",
                "aAbbr": at.get("abbrev") or "",
                "hScore": ht.get("score"),
                "aScore": at.get("score"),
                "ot": ot,
                "link": link,
            }
        elif st in ("FUT", "PRE", "LIVE", "CRIT"):
            # Only regular season (gameType 2)
            if g.get("gameType") != 2:
                continue
            start_utc = g.get("startTimeUTC") or ""
            if st == "FUT" and start_utc and start_utc < now_iso:
                continue
            is_home = 1 if ht.get("abbrev") == abbr else 0
            opp_abbr = (at if is_home else ht).get("abbrev") or ""
            d_local = to_stl_date(start_utc) if start_utc else (g.get("gameDate") or "")
            tv_all = g.get("tvBroadcasts") or []
            us_nets = []
            nat_nets = []
            for tb in tv_all:
                if not isinstance(tb, dict):
                    continue
                net = str(tb.get("network") or "").strip()
                if not net:
                    continue
                cc = str(tb.get("countryCode") or "").upper()
                mkt = str(tb.get("market") or "").upper()
                if cc == "US":
                    if net not in us_nets:
                        us_nets.append(net)
                elif mkt == "N" and net not in nat_nets:
                    nat_nets.append(net)
            br_list = us_nets[:3] if us_nets else nat_nets[:2]
            item = {
                "d": d_local,
                "dt": start_utc,
                "c": abbr,
                "h": is_home,
                "o": opp_abbr,
                "lg": "NHL",
                "u": link,
            }
            if br_list:
                item["br"] = ", ".join(br_list)
            upcoming.append(item)
    return finals, upcoming


def fetch_nhl_player(p):
    pid = p["id"].split("-", 1)[1]
    url = "https://api-web.nhle.com/v1/player/%s/game-log/%s/2" % (pid, NHL_SEASON)
    try:
        data = fetch_json(url, timeout=14)
    except Exception:
        return [], set()
    gl = data.get("gameLog") or []
    is_goalie = str(p.get("position") or "").upper() == "G"
    abbrs = set()
    rows = []
    for g in gl:
        dt = g.get("gameDate") or ""
        if not dt:
            continue
        ta = g.get("teamAbbrev") or p.get("currentTeamAbbr") or ""
        if ta:
            abbrs.add(ta)
        opp_name = (g.get("opponentCommonName") or {}).get("default") or g.get("opponentAbbrev") or ""
        opp = g.get("opponentAbbrev") or opp_name
        is_home = 1 if g.get("homeRoadFlag") == "H" else 0
        if is_goalie:
            sa = to_int(g.get("shotsAgainst"))
            ga = to_int(g.get("goalsAgainst"))
            sv = max(0, sa - ga)
            svpct = g.get("savePctg")
            so = to_int(g.get("shutouts"))
            dec = str(g.get("decision") or "").upper()
            toi = g.get("toi") or ""
            parts = []
            if dec:
                parts.append(dec)
            if so:
                parts.append("SO")
            parts.append("%d/%d SV" % (sv, sa))
            if svpct is not None:
                parts.append(("%.3f" % float(svpct)).lstrip("0") + " SV%")
            if toi:
                parts.append(toi + " TOI")
            hl = 1 if (so >= 1 or (svpct is not None and float(svpct) >= 0.925 and sa >= 20)) else 0
            sline = " · ".join(parts)
        else:
            goals = to_int(g.get("goals"))
            assists = to_int(g.get("assists"))
            pts = to_int(g.get("points"))
            pm = to_int(g.get("plusMinus"))
            sog = to_int(g.get("shots"))
            pim = to_int(g.get("pim"))
            ppg = to_int(g.get("powerPlayGoals"))
            gwg = to_int(g.get("gameWinningGoals"))
            toi = g.get("toi") or ""
            pm_s = ("+%d" % pm) if pm > 0 else str(pm)
            parts = ["%d G" % goals, "%d A" % assists, "%d P" % pts, pm_s, "%d SOG" % sog]
            if ppg:
                parts.append("%d PPG" % ppg)
            if gwg:
                parts.append("GWG")
            if pim:
                parts.append("%d PIM" % pim)
            if toi:
                parts.append(toi + " TOI")
            hl = 1 if (pts >= 2 or gwg >= 1) else 0
            sline = " · ".join(parts)
        rows.append({
            "_gameId": g.get("gameId"),
            "d": dt,
            "p": p["id"],
            "t": p["formerTeamKey"],
            "c": ta,
            "h": is_home,
            "o": opp,
            "r": "",
            "sc": "",
            "s": sline,
            "hl": hl,
            "u": "",
            "lg": "NHL",
        })
    return rows, abbrs


def enrich_nhl_scores(entries, sched_by_abbr):
    for e in entries:
        gid = e.pop("_gameId", None)
        sc = (sched_by_abbr.get(e["c"]) or {}).get(gid)
        if not sc:
            continue
        is_home = (e["c"] == sc["hAbbr"])
        ours = sc["hScore"] if is_home else sc["aScore"]
        theirs = sc["aScore"] if is_home else sc["hScore"]
        if ours is not None and theirs is not None:
            e["sc"] = "%d-%d" % (ours, theirs)
            if ours > theirs:
                e["r"] = "W"
            elif ours < theirs:
                if sc["ot"] == "OT":
                    e["r"] = "OTL"
                elif sc["ot"] == "SO":
                    e["r"] = "SOL"
                else:
                    e["r"] = "L"
            else:
                e["r"] = "T"
        if sc["link"]:
            e["u"] = sc["link"]


def fetch_nfl_player(p):
    aid = p["id"].rsplit("-", 1)[1]
    url = "https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/%s/gamelog?season=%s" % (
        aid, NFL_SEASON
    )
    try:
        data = fetch_json(url, timeout=14)
    except Exception:
        return []
    labels = [str(x).strip().upper() for x in (data.get("labels") or [])]
    events_meta = data.get("events") or {}
    if not events_meta:
        return []

    stat_by_eid = {}
    for st in data.get("seasonTypes") or []:
        if "post" in str(st.get("displayName") or "").lower():
            continue
        for cat in st.get("categories") or []:
            for ev in cat.get("events") or []:
                eid = str(ev.get("eventId") or "")
                if eid and eid not in stat_by_eid:
                    stat_by_eid[eid] = ev.get("stats") or []

    pos = str(p.get("position") or "").upper()
    rows = []
    for eid, meta in events_meta.items():
        if str(meta.get("seasonType") or "") == "1":
            continue
        gdate = to_stl_date(meta.get("gameDate") or "")
        if not gdate:
            continue
        res = str(meta.get("gameResult") or "").upper()
        sc = normalize_espn_score(meta.get("score") or "", res)
        at_vs = meta.get("atVs") or "@"
        is_home = 1 if at_vs == "vs" else 0
        opp = (meta.get("opponent") or {}).get("abbreviation") or ""
        team_abbr = (meta.get("team") or {}).get("abbreviation") or p.get("currentTeamAbbr") or ""
        vals = stat_by_eid.get(str(eid)) or []

        pairs = list(zip(labels, vals))
        parts = []
        hl = 0

        if pos == "QB" and "CMP" in labels:
            m = {}
            for lb, vl in pairs:
                key = lb if lb not in m else (lb + "_2")
                m[key] = str(vl)
            cmp_ = m.get("CMP", "0")
            att = m.get("ATT", "0")
            pyds = m.get("YDS", "0")
            ptd = to_int(m.get("TD"))
            pint = to_int(m.get("INT"))
            parts.append("%s/%s, %s YDS" % (cmp_, att, pyds))
            if ptd:
                parts.append("%d TD" % ptd)
            if pint:
                parts.append("%d INT" % pint)
            c_yds = to_int(m.get("YDS_2"))
            c_td = to_int(m.get("TD_2"))
            if c_yds or c_td:
                parts.append("%d RUSH YDS" % c_yds)
            if c_td:
                parts.append("%d RUSH TD" % c_td)
            hl = 1 if (ptd >= 2 or to_int(pyds) >= 225 or c_td >= 1) else 0
        elif pos in ("K", "PK") and "FG" in labels:
            m = dict(pairs)
            fg = m.get("FG", "0/0")
            xp = m.get("XP", "0/0")
            pts = to_int(m.get("PTS"))
            lng = m.get("LNG", "")
            parts.append("FG %s" % fg)
            parts.append("XP %s" % xp)
            parts.append("%d PTS" % pts)
            if lng and to_int(lng) >= 50:
                parts.append("LNG %s" % lng)
            hl = 1 if (pts >= 10 or to_int(lng) >= 50) else 0
        elif "CAR" in labels and "REC" in labels:
            m = {}
            for lb, vl in pairs:
                key = lb if lb not in m else (lb + "_2")
                m[key] = str(vl)
            car = to_int(m.get("CAR"))
            ryds = to_int(m.get("YDS"))
            rtd = to_int(m.get("TD"))
            rec = to_int(m.get("REC"))
            rec_yds = to_int(m.get("YDS_2"))
            rec_td = to_int(m.get("TD_2"))
            if car or ryds or rtd:
                parts.append("%d CAR, %d YDS" % (car, ryds))
                if rtd:
                    parts.append("%d TD" % rtd)
            if rec or rec_yds or rec_td:
                parts.append("%d REC, %d YDS" % (rec, rec_yds))
                if rec_td:
                    parts.append("%d REC TD" % rec_td)
            if not parts:
                parts.append("Played (no rush/rec)")
            hl = 1 if (rtd + rec_td >= 1 or ryds + rec_yds >= 75) else 0
        elif "TOT" in labels:
            m = dict(pairs)
            tot = to_int(m.get("TOT"))
            solo = to_int(m.get("SOLO"))
            sack = to_num(m.get("SACK"))
            itc = to_int(m.get("INT"))
            pd = to_int(m.get("PD"))
            ff = to_int(m.get("FF"))
            if tot:
                parts.append("%d TKL (%d solo)" % (tot, solo))
            if sack:
                parts.append("%g SACK" % sack)
            if itc:
                parts.append("%d INT" % itc)
            if pd:
                parts.append("%d PD" % pd)
            if ff:
                parts.append("%d FF" % ff)
            if not parts:
                parts.append("0 TKL")
            hl = 1 if (sack >= 1 or itc >= 1 or ff >= 1 or tot >= 8) else 0
        else:
            parts.append("Played")

        link = ""
        for lk in meta.get("links") or []:
            if "desktop" in (lk.get("rel") or []):
                link = lk.get("href") or ""
                break

        rows.append({
            "d": gdate,
            "p": p["id"],
            "t": p["formerTeamKey"],
            "c": team_abbr,
            "h": is_home,
            "o": opp,
            "r": res,
            "sc": sc,
            "s": " · ".join(parts),
            "hl": hl,
            "u": link,
            "lg": "NFL",
        })
    return rows


def fetch_nfl_upcoming(team_abbr):
    url = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/%s/schedule?season=%s" % (
        team_abbr.lower(), NFL_SEASON
    )
    try:
        data = fetch_json(url, timeout=12)
    except Exception:
        return []
    out = []
    for ev in data.get("events") or []:
        comp = (ev.get("competitions") or [{}])[0]
        state = ((comp.get("status") or {}).get("type") or {}).get("state") or ""
        if state != "pre":
            continue
        comps = comp.get("competitors") or []
        us = next((c for c in comps if (c.get("team") or {}).get("abbreviation", "").upper() == team_abbr.upper()), None)
        opp = next((c for c in comps if (c.get("team") or {}).get("abbreviation", "").upper() != team_abbr.upper()), None)
        if not us or not opp:
            continue
        dt_iso = comp.get("date") or ev.get("date") or ""
        link = ""
        for lk in ev.get("links") or []:
            if "desktop" in (lk.get("rel") or []) and lk.get("href"):
                link = lk["href"]
                break
        item = {
            "d": to_stl_date(dt_iso),
            "dt": dt_iso,
            "c": team_abbr.upper(),
            "h": 1 if us.get("homeAway") == "home" else 0,
            "o": (opp.get("team") or {}).get("abbreviation") or "",
            "lg": "NFL",
            "u": link,
        }
        br = _extract_espn_broadcasts(comp)
        if br:
            item["br"] = br
        out.append(item)
    return out


def fetch_soccer_player(p):
    aid = p["id"].split("-", 1)[1]
    url = "https://site.web.api.espn.com/apis/common/v3/sports/soccer/all/athletes/%s/gamelog" % aid
    try:
        data = fetch_json(url, timeout=14)
    except Exception:
        return [], None
    labels = [str(x).strip().upper() for x in (data.get("labels") or [])]
    events_meta = data.get("events") or {}
    if not events_meta:
        return [], None
    stat_by_eid = {}
    for st in data.get("seasonTypes") or []:
        for cat in st.get("categories") or []:
            for ev in cat.get("events") or []:
                eid = str(ev.get("eventId") or "")
                if eid and eid not in stat_by_eid:
                    stat_by_eid[eid] = ev.get("stats") or []

    rows = []
    club_meta = None
    best_date = ""
    for eid, meta in events_meta.items():
        gdate = to_stl_date(meta.get("gameDate") or "")
        if not gdate:
            continue
        # Extract league slug + team id from the player's most recent game
        if gdate >= best_date:
            team_obj = meta.get("team") or {}
            tid = str(team_obj.get("id") or "")
            tabbr = team_obj.get("abbreviation") or p.get("currentTeamAbbr") or ""
            slug = ""
            for lk in (meta.get("opponent") or {}).get("links") or []:
                m = re.search(r"/league/([a-z0-9._-]+)", lk.get("href") or "")
                if m:
                    slug = m.group(1)
                    break
            if not slug:
                for lk in team_obj.get("links") or []:
                    m = re.search(r"/league/([a-z0-9._-]+)", lk.get("href") or "")
                    if m:
                        slug = m.group(1)
                        break
            if tid and slug:
                best_date = gdate
                club_meta = {"id": tid, "abbr": tabbr, "slug": slug, "lg": meta.get("leagueAbbreviation") or meta.get("leagueName") or p.get("currentLeague") or "Soccer"}

        if gdate < MIN_SOCCER_DATE:
            continue
        res = str(meta.get("gameResult") or "").upper()
        sc = normalize_espn_score(meta.get("score") or "", res)
        is_home = 1 if (meta.get("atVs") or "@") == "vs" else 0
        opp = (meta.get("opponent") or {}).get("abbreviation") or (meta.get("opponent") or {}).get("displayName") or ""
        team_abbr = (meta.get("team") or {}).get("abbreviation") or p.get("currentTeamAbbr") or ""
        lg = meta.get("leagueAbbreviation") or meta.get("leagueName") or p.get("currentLeague") or "Soccer"
        vals = stat_by_eid.get(str(eid)) or []
        m = dict(zip(labels, vals))
        g = to_int(m.get("G"))
        a = to_int(m.get("A"))
        sh = to_int(m.get("SHOT"))
        sog = to_int(m.get("SOG"))
        yc = to_int(m.get("YC"))
        rc = to_int(m.get("RC"))
        sv = to_int(m.get("SV"))
        ga = to_int(m.get("GA"))
        parts = []
        if str(p.get("position") or "").upper() == "GK" and ("SV" in labels or "GA" in labels):
            parts.append("%d SV" % sv)
            parts.append("%d GA" % ga)
            if ga == 0:
                parts.append("CS")
            hl = 1 if (ga == 0 and sv >= 2) or sv >= 5 else 0
        else:
            parts.append("%d G" % g)
            parts.append("%d A" % a)
            if sh:
                parts.append("%d SH (%d SOG)" % (sh, sog) if sog else "%d SH" % sh)
            if yc:
                parts.append("YC")
            if rc:
                parts.append("RC")
            hl = 1 if (g >= 1 or a >= 1) else 0

        link = ""
        for lk in meta.get("links") or []:
            if "desktop" in (lk.get("rel") or []):
                link = lk.get("href") or ""
                break

        rows.append({
            "d": gdate,
            "p": p["id"],
            "t": p["formerTeamKey"],
            "c": team_abbr,
            "h": is_home,
            "o": opp,
            "r": res,
            "sc": sc,
            "s": " · ".join(parts),
            "hl": hl,
            "u": link,
            "lg": lg,
        })
    return rows, club_meta


def fetch_soccer_upcoming(slug, team_id, abbr, default_lg):
    url = "https://site.api.espn.com/apis/site/v2/sports/soccer/%s/teams/%s/schedule?fixture=true" % (
        slug, team_id
    )
    try:
        data = fetch_json(url, timeout=12)
    except Exception:
        return []
    out = []
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for ev in data.get("events") or []:
        comp = (ev.get("competitions") or [{}])[0]
        dt_iso = comp.get("date") or ev.get("date") or ""
        if dt_iso and dt_iso < now_iso:
            continue
        comps = comp.get("competitors") or []
        us = next((c for c in comps if str((c.get("team") or {}).get("id") or "") == str(team_id)), None)
        opp = next((c for c in comps if str((c.get("team") or {}).get("id") or "") != str(team_id)), None)
        if not us or not opp:
            continue
        opp_t = opp.get("team") or {}
        opp_abbr = opp_t.get("abbreviation") or opp_t.get("shortDisplayName") or opp_t.get("displayName") or ""
        lg = (ev.get("league") or {}).get("abbreviation") or (ev.get("seasonType") or {}).get("name") or default_lg
        if len(lg) > 22:
            lg = default_lg
        link = ""
        for lk in ev.get("links") or []:
            if "desktop" in (lk.get("rel") or []) and lk.get("href"):
                link = lk["href"]
                break
        item = {
            "d": to_stl_date(dt_iso),
            "dt": dt_iso,
            "c": abbr or (us.get("team") or {}).get("abbreviation") or "",
            "h": 1 if us.get("homeAway") == "home" else 0,
            "o": opp_abbr,
            "lg": lg,
            "u": link,
        }
        br = _extract_espn_broadcasts(comp)
        if br:
            item["br"] = br
        out.append(item)
    return out


def fetch_kbo_player(p):
    prof_url = str(p.get("profileUrl") or "")
    m = re.search(r"pcode=(\d+)", prof_url)
    if not m:
        return []
    is_pitcher = str(p.get("position") or "").upper() in ("P", "SP", "RP", "CP", "RHP", "LHP", "TWP")
    try:
        req = urllib.request.Request(prof_url, headers=UA)
        with urllib.request.urlopen(req, timeout=15) as r:
            html = r.read().decode("utf-8", "ignore")
    except Exception:
        return []
    def strip_tags(s):
        return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()
    season_yr = str(p.get("statSeason") or datetime.now(timezone.utc).year)
    if not re.match(r"^20\d{2}$", season_yr):
        season_yr = str(datetime.now(timezone.utc).year)
    entries = []
    for tbl in re.findall(r"<table[^>]*>(.*?)</table>", html, re.S):
        rows = [
            [strip_tags(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S)
        ]
        if len(rows) < 2:
            continue
        hdr = [c.upper() for c in rows[0]]
        if hdr[0] != "DATE" or "OPP" not in hdr:
            continue
        for row in rows[1:]:
            if len(row) < len(hdr) or "NO DATA" in row[0].upper():
                continue
            rmap = dict(zip(hdr, row))
            dm = re.match(r"^(\d{2})\.(\d{2})$", rmap.get("DATE", ""))
            if not dm:
                continue
            gdate = "%s-%s-%s" % (season_yr, dm.group(1), dm.group(2))
            opp = rmap.get("OPP", "")
            if is_pitcher:
                res = rmap.get("RES", "").upper()
                if res not in ("W", "L", "SV", "HLD"):
                    res = ""
                ip = rmap.get("IP", "0")
                h = rmap.get("H", "0")
                er = rmap.get("ER", "0")
                so = rmap.get("SO", "0")
                bb = rmap.get("BB", "0")
                parts = []
                if res in ("W", "L", "SV", "HLD"):
                    parts.append(res)
                parts.extend(["%s IP" % ip, "%s H" % h, "%s ER" % er, "%s K" % so])
                if to_int(bb):
                    parts.append("%s BB" % bb)
                hl = 1 if (res in ("W", "SV") and to_int(er) <= 2 and to_num(ip.split()[0]) >= 6.0) or to_int(so) >= 7 else 0
                entries.append({
                    "d": gdate,
                    "p": p["id"],
                    "t": p["formerTeamKey"],
                    "c": p.get("currentTeamAbbr") or "",
                    "h": 0,
                    "o": opp,
                    "r": "W" if res == "W" else ("L" if res == "L" else ""),
                    "sc": "",
                    "s": " · ".join(parts),
                    "hl": hl,
                    "u": prof_url,
                    "lg": "KBO",
                })
            else:
                ab = to_int(rmap.get("AB"))
                h = to_int(rmap.get("H"))
                hr = to_int(rmap.get("HR"))
                dbl = to_int(rmap.get("2B"))
                trp = to_int(rmap.get("3B"))
                rbi = to_int(rmap.get("RBI"))
                r = to_int(rmap.get("R"))
                bb = to_int(rmap.get("BB"))
                sb = to_int(rmap.get("SB"))
                so = to_int(rmap.get("SO"))
                parts = ["%d-%d" % (h, ab)]
                if hr:
                    parts.append("%d HR" % hr if hr > 1 else "HR")
                if trp:
                    parts.append("%d 3B" % trp if trp > 1 else "3B")
                if dbl:
                    parts.append("%d 2B" % dbl if dbl > 1 else "2B")
                if rbi:
                    parts.append("%d RBI" % rbi)
                if r:
                    parts.append("%d R" % r if r > 1 else "R")
                if bb:
                    parts.append("%d BB" % bb if bb > 1 else "BB")
                if sb:
                    parts.append("%d SB" % sb if sb > 1 else "SB")
                if so and h == 0 and not bb:
                    parts.append("%d K" % so if so > 1 else "K")
                hl = 1 if (hr >= 1 or h >= 3 or rbi >= 3 or sb >= 2) else 0
                entries.append({
                    "d": gdate,
                    "p": p["id"],
                    "t": p["formerTeamKey"],
                    "c": p.get("currentTeamAbbr") or "",
                    "h": 0,
                    "o": opp,
                    "r": "",
                    "sc": "",
                    "s": " · ".join(parts),
                    "hl": hl,
                    "u": prof_url,
                    "lg": "KBO",
                })
        break
    return entries


def main():
    with open(FP_PATH, encoding="utf-8") as f:
        fp = json.load(f)
    players = fp.get("players") or []

    mlb_players = [
        p for p in players
        if p.get("id", "").startswith("mlb-")
    ]
    nhl_players = [p for p in players if p.get("id", "").startswith("nhl-")]
    nfl_players = [p for p in players if p.get("id", "").startswith(("bh-nfl-", "rams-nfl-"))]
    soccer_players = [p for p in players if p.get("id", "").startswith("soccer-")]
    kbo_players = [p for p in players if p.get("id", "").startswith("kbo-")]

    print("Fetching game logs: MLB/MiLB/WIN/LMB=%d, NHL=%d, NFL=%d, Soccer=%d, KBO=%d" % (
        len(mlb_players), len(nhl_players), len(nfl_players), len(soccer_players), len(kbo_players)
    ))

    mlb_entries = []
    win_club_by_player = {}
    nhl_entries = []
    nhl_abbrs = set()
    nfl_entries = []
    soccer_entries = []
    kbo_entries = []
    soccer_club_by_player = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        f_mlb = [(p, ex.submit(fetch_mlb_player, p)) for p in mlb_players]
        f_nhl = [ex.submit(fetch_nhl_player, p) for p in nhl_players]
        f_nfl = [ex.submit(fetch_nfl_player, p) for p in nfl_players]
        f_soc = [(p, ex.submit(fetch_soccer_player, p)) for p in soccer_players]
        f_kbo = [ex.submit(fetch_kbo_player, p) for p in kbo_players]

        for p, fut in f_mlb:
            rows, wmeta = fut.result()
            mlb_entries.extend(rows)
            if wmeta:
                win_club_by_player[p["id"]] = wmeta
        for fut in f_nhl:
            rows, abbrs = fut.result()
            nhl_entries.extend(rows)
            nhl_abbrs.update(abbrs)
        for fut in f_nfl:
            nfl_entries.extend(fut.result())
        for p, fut in f_soc:
            rows, cmeta = fut.result()
            soccer_entries.extend(rows)
            if cmeta:
                soccer_club_by_player[p["id"]] = cmeta
        for fut in f_kbo:
            kbo_entries.extend(fut.result())

    # Enrich MLB scores + map team abbreviations
    mlb_name_to_abbr, mlb_abbr_to_id = fetch_mlb_teams()
    enrich_mlb_scores(mlb_entries, mlb_name_to_abbr)

    # Enrich NHL scores AND gather upcoming club schedules (multi-club per player)
    sched_by_abbr = {}
    upcoming = {}
    player_club = {}
    player_clubs = {}

    def add_player_club(pid, ck):
        if not pid or not ck:
            return
        if pid not in player_club:
            player_club[pid] = ck
        arr = player_clubs.setdefault(pid, [])
        if ck not in arr:
            arr.append(ck)

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {a: ex.submit(fetch_nhl_schedule, a) for a in sorted(nhl_abbrs)}
        for a, fut in futs.items():
            finals, up = fut.result()
            sched_by_abbr[a] = finals
            if up:
                upcoming["NHL:" + a] = up
    enrich_nhl_scores(nhl_entries, sched_by_abbr)

    # Map players -> current club key for upcoming schedules
    for p in nhl_players:
        ab = str(p.get("currentTeamAbbr") or "").upper()
        if ab and ("NHL:" + ab) in upcoming:
            add_player_club(p["id"], "NHL:" + ab)

    # NFL upcoming schedules (for active non-practice-squad players)
    nfl_abbrs = sorted({
        str(p.get("currentTeamAbbr") or "").upper()
        for p in nfl_players
        if p.get("currentTeamAbbr") and not p.get("practiceSquad")
    })
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {a: ex.submit(fetch_nfl_upcoming, a) for a in nfl_abbrs}
        for a, fut in futs.items():
            up = fut.result()
            if up:
                upcoming["NFL:" + a] = up
    for p in nfl_players:
        if p.get("practiceSquad"):
            continue
        ab = str(p.get("currentTeamAbbr") or "").upper()
        if ab and ("NFL:" + ab) in upcoming:
            add_player_club(p["id"], "NFL:" + ab)

    # MLB 2027 upcoming schedules (for signed MLB players)
    mlb_active_abbrs = sorted({
        str(p.get("currentTeamAbbr") or "").upper()
        for p in mlb_players
        if (not p.get("freeAgent")) and p.get("currentLeague") == "MLB" and p.get("currentTeamAbbr") and str(p.get("currentTeamAbbr")).upper() in mlb_abbr_to_id
    })
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {a: ex.submit(fetch_mlb_upcoming, mlb_abbr_to_id[a], a, mlb_name_to_abbr) for a in mlb_active_abbrs}
        for a, fut in futs.items():
            up = fut.result()
            if up:
                upcoming["MLB:" + a] = up
    for p in mlb_players:
        if p.get("freeAgent") or p.get("currentLeague") != "MLB":
            continue
        ab = str(p.get("currentTeamAbbr") or "").upper()
        if ab and ("MLB:" + ab) in upcoming:
            add_player_club(p["id"], "MLB:" + ab)

    # Winter League upcoming schedules (LIDOM, LVBP, LMP, LBPRC — active right now!)
    win_clubs = {}
    for pid, wm in win_club_by_player.items():
        ck = "WIN:%s" % wm["id"]
        if not wm.get("abbr") and wm.get("name") in mlb_name_to_abbr:
            wm["abbr"] = mlb_name_to_abbr[wm["name"]]
        win_clubs[ck] = wm
    if win_clubs:
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
            futs = {
                ck: ex.submit(fetch_winter_upcoming, wm["id"], wm["abbr"], wm["lg"], mlb_name_to_abbr)
                for ck, wm in win_clubs.items()
            }
            for ck, fut in futs.items():
                up = fut.result()
                if up:
                    upcoming[ck] = up
        for pid, wm in win_club_by_player.items():
            ck = "WIN:%s" % wm["id"]
            if ck in upcoming:
                add_player_club(pid, ck)

    # Confirmed soccer club transfers not yet reflected in ESPN gamelogs
    soccer_club_overrides = {
        "soccer-150409": {
            "id": "6273",
            "abbr": "GRE",
            "slug": "bra.1",
            "lg": "Brazilian Série A",
            "prevTeamIds": {"187"},
        },
    }
    for pid, ov in soccer_club_overrides.items():
        if not any(p.get("id") == pid for p in soccer_players):
            continue
        cur = soccer_club_by_player.get(pid)
        if not cur or str(cur.get("id") or "") in ov.get("prevTeamIds", set()):
            soccer_club_by_player[pid] = {
                "id": ov["id"],
                "abbr": ov["abbr"],
                "slug": ov["slug"],
                "lg": ov["lg"],
            }

    # Soccer upcoming schedules (unique club slug+id)
    soc_clubs = {}
    for pid, cm in soccer_club_by_player.items():
        ckey = "SOC:%s:%s" % (cm["slug"], cm["id"])
        soc_clubs[ckey] = cm
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {
            ck: ex.submit(fetch_soccer_upcoming, cm["slug"], cm["id"], cm["abbr"], cm["lg"])
            for ck, cm in soc_clubs.items()
        }
        for ck, fut in futs.items():
            up = fut.result()
            if up:
                upcoming[ck] = up
    for pid, cm in soccer_club_by_player.items():
        ck = "SOC:%s:%s" % (cm["slug"], cm["id"])
        if ck in upcoming:
            add_player_club(pid, ck)

    all_entries = mlb_entries + nhl_entries + nfl_entries + soccer_entries + kbo_entries
    seen = set()
    deduped = []
    for e in all_entries:
        k = (e["p"], e["d"], e["lg"], e["s"])
        if k in seen:
            continue
        seen.add(k)
        deduped.append(e)
    deduped.sort(key=lambda e: (e["d"], e["t"], -e["hl"], e["p"]), reverse=True)

    counts = {}
    for e in deduped:
        counts[e["t"]] = counts.get(e["t"], 0) + 1

    # Track dual-league / winter stints for players whose primary record is not that winter league
    winter_by_player = {}
    for pid, wm in win_club_by_player.items():
        winter_by_player[pid] = {
            "team": wm.get("name") or wm.get("abbr") or "",
            "abbr": wm.get("abbr") or "",
            "league": wm.get("lg") or "Winter",
        }

    up_games_total = sum(len(v) for v in upcoming.values())
    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "totalEntries": len(deduped),
        "countsByTeam": counts,
        "playersWithLogs": len({e["p"] for e in deduped}),
        "upcomingClubs": len(upcoming),
        "upcomingClubGames": up_games_total,
        "playerClub": player_club,
        "playerClubs": player_clubs,
        "winterByPlayer": winter_by_player,
        "upcoming": upcoming,
        "entries": deduped,
    }

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    tmp = OUT_PATH + ".%d.tmp" % os.getpid()
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
        os.replace(tmp, OUT_PATH)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise

    size_kb = os.path.getsize(OUT_PATH) / 1024.0
    print("Wrote %s: %d finals + %d upcoming club games across %d clubs / %d mapped players (%.1f KB)" % (
        OUT_PATH, len(deduped), up_games_total, len(upcoming), len(player_club), size_kb
    ))
    print("By former team (finals):", counts)
    print("Upcoming clubs by league:", {
        "NHL": sum(1 for k in upcoming if k.startswith("NHL:")),
        "NFL": sum(1 for k in upcoming if k.startswith("NFL:")),
        "MLB": sum(1 for k in upcoming if k.startswith("MLB:")),
        "SOC": sum(1 for k in upcoming if k.startswith("SOC:")),
    })
    return 0


if __name__ == "__main__":
    sys.exit(main())
