#!/usr/bin/env python3
"""Build Sports/data/former-players.json with currently ACTIVE former St. Louis players.

Covers six St. Louis franchises using official public APIs (stdlib only):
  - St. Louis Cardinals (MLB Stats API: other 29 MLB 40-man rosters + verified active 2026 MLB free agents)
  - St. Louis Blues (NHL Web API: other 31 NHL active rosters & current-season skaters/goalies)
  - St. Louis CITY SC (ESPN MLS rosters + ESPN global soccer active athlete lookup)
  - St. Louis Battlehawks (UFL API other teams' latest rosters + ESPN NFL active rosters)
  - St. Louis Ambush (DigitalShift MASL other teams' current rosters)
  - St. Louis Rams (ESPN NFL active rosters, 1995-2015 STL era veterans)

Strictly ACTIVE players only — retired players and players still on the same
St. Louis franchise are excluded.
"""
import concurrent.futures
import html
import json
import os
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timezone

UA = {"User-Agent": "stljakeh.github.io-former-players/1.0"}
DATA_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "data", "former-players.json"
)
AMBUSH_DATA_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "data", "ambush.json"
)
DS_BASE = "https://web.api.digitalshift.ca"
DS_CLIENT_ID = "f6f8a8f7-869b-457d-b9fb-14cc859f6e4d"

# Verified 2020 & 2023 XFL Battlehawks alumni (pre-2024 UFL API launch)
XFL_BATTLEHAWKS_ALUMNI = {
    "jordan ta'amu": {"name": "Jordan Ta'amu", "years": ["2020"]},
    "taylor heinicke": {"name": "Taylor Heinicke", "years": ["2020"]},
    "lacale london": {"name": "LaCale London", "years": ["2023"]},
    "hakeem butler": {"name": "Hakeem Butler", "years": ["2023"]},
    "darrius shepherd": {"name": "Darrius Shepherd", "years": ["2023"]},
    "austin proehl": {"name": "Austin Proehl", "years": ["2023"]},
    "marcell ateman": {"name": "Marcell Ateman", "years": ["2023"]},
    "willie harvey jr.": {"name": "Willie Harvey Jr.", "years": ["2023"]},
    "willie harvey": {"name": "Willie Harvey Jr.", "years": ["2023"]},
    "mike rose": {"name": "Mike Rose", "years": ["2023"]},
    "brian hill": {"name": "Brian Hill", "years": ["2023"]},
    "mateo durant": {"name": "Mateo Durant", "years": ["2023"]},
    "silas kelly": {"name": "Silas Kelly", "years": ["2023"]},
    "kenny robinson": {"name": "Kenny Robinson", "years": ["2020"]},
    "sterling hofrichter": {"name": "Sterling Hofrichter", "years": ["2023"]},
    "freedom akinmoladun": {"name": "Freedom Akinmoladun", "years": ["2023"]},
    "kevin atkins": {"name": "Kevin Atkins", "years": ["2023"]},
    "travis feeney": {"name": "Travis Feeney", "years": ["2023"]},
    "lakiem williams": {"name": "Lakiem Williams", "years": ["2023"]},
    "jaryd jones-smith": {"name": "Jaryd Jones-Smith", "years": ["2023"]},
    "steven gonzalez": {"name": "Steven Gonzalez", "years": ["2023"]},
    "juwann bushell-beatty": {"name": "Juwann Bushell-Beatty", "years": ["2023"]},
    "casey sayles": {"name": "Casey Sayles", "years": ["2020"]},
    "de'mornay pierson-el": {"name": "De'Mornay Pierson-El", "years": ["2020"]},
    "aj mccarron": {"name": "AJ McCarron", "years": ["2023"]},
    "marcus lucas": {"name": "Marcus Lucas", "years": ["2020"]},
    "alonzo russell": {"name": "Alonzo Russell", "years": ["2020"]},
    "dallas warmack": {"name": "Dallas Warmack", "years": ["2023"]},
    "elijah hamilton": {"name": "Elijah Hamilton", "years": ["2023"]},
}


def get_json(url, timeout=14, headers=None):
    hdrs = dict(UA)
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return json.loads(resp.read().decode("utf-8", "ignore"))


def post_json(url, payload, timeout=12):
    body = json.dumps(payload).encode("utf-8")
    hdrs = dict(UA)
    hdrs.update({"Content-Type": "application/json", "Accept": "application/json"})
    req = urllib.request.Request(url, data=body, headers=hdrs, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return json.loads(resp.read().decode("utf-8", "ignore"))


def norm_name(s):
    s = unicodedata.normalize("NFD", str(s or ""))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[\u2018\u2019']", "'", s)
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


def initials_for(name):
    parts = [p for p in str(name or "").strip().split() if p]
    if not parts:
        return "?"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


def calc_age(birth_iso):
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(birth_iso or ""))
    if not m:
        return None
    y, mo, dy = int(m.group(1)), int(m.group(2)), int(m.group(3))
    now = datetime.now(timezone.utc)
    age = now.year - y
    if (now.month, now.day) < (mo, dy):
        age -= 1
    return age


def fmt_year_span(years):
    yrs = sorted({int(y) for y in years if str(y).isdigit()})
    if not yrs:
        return ""
    if len(yrs) == 1:
        return str(yrs[0])
    # Compress consecutive runs into ranges (e.g. 2018-2019, 2021-2022 -> 2018–2022 if 1-yr gap? Keep crisp span)
    if yrs[-1] - yrs[0] <= len(yrs) + 1:
        return "%d–%d" % (yrs[0], yrs[-1])
    # Group non-adjacent stints (e.g., David Perron)
    runs = []
    start = prev = yrs[0]
    for y in yrs[1:]:
        if y <= prev + 1:
            prev = y
        else:
            runs.append("%d" % start if start == prev else "%d–%d" % (start, prev))
            start = prev = y
    runs.append("%d" % start if start == prev else "%d–%d" % (start, prev))
    return ", ".join(runs)


def fmt_nhl_span(seasons):
    # seasons like 20182019
    ss = sorted({int(s) for s in seasons})
    if not ss:
        return ""
    if len(ss) == 1:
        y = ss[0] // 10000
        return "%d–%02d" % (y, (y + 1) % 100)
    runs = []
    start = prev = ss[0]
    for s in ss[1:]:
        if (s // 10000) <= (prev // 10000) + 1:
            prev = s
        else:
            y0, y1 = start // 10000, prev % 10000
            runs.append("%d–%02d" % (y0, y1 % 100) if start == prev else "%d–%d" % (y0, y1))
            start = prev = s
    y0, y1 = start // 10000, prev % 10000
    runs.append("%d–%02d" % (y0, y1 % 100) if start == prev else "%d–%d" % (y0, y1))
    return ", ".join(runs)


# ---------------------------------------------------------------------------
# 1. ST. LOUIS CARDINALS (MLB Stats API)
# ---------------------------------------------------------------------------
def build_cardinals(now_year):
    print("Fetching Cardinals alumni via MLB Stats API...")
    stl_hist = {}

    def fetch_stl_season(yr):
        try:
            d = get_json(
                "https://statsapi.mlb.com/api/v1/teams/138/roster?rosterType=fullSeason&season=%d"
                % yr
            )
            return yr, [r["person"]["id"] for r in (d.get("roster") or []) if r.get("person")]
        except Exception:
            return yr, []

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for yr, pids in ex.map(fetch_stl_season, range(2008, now_year + 1)):
            for pid in pids:
                stl_hist.setdefault(pid, []).append(yr)

    # Current Cardinals 40-man roster (exclude)
    cur_stl = set()
    try:
        d = get_json("https://statsapi.mlb.com/api/v1/teams/138/roster?rosterType=40Man")
        for r in d.get("roster") or []:
            if r.get("person"):
                cur_stl.add(r["person"]["id"])
    except Exception:
        pass

    mlb_teams_raw = get_json("https://statsapi.mlb.com/api/v1/teams?sportId=1").get("teams") or []
    team_by_id = {t["id"]: t for t in mlb_teams_raw}

    # Fetch all other 29 MLB 40-man rosters
    def fetch_other_40(t):
        if t["id"] == 138:
            return []
        try:
            d = get_json(
                "https://statsapi.mlb.com/api/v1/teams/%d/roster?rosterType=40Man" % t["id"]
            )
            out = []
            for r in d.get("roster") or []:
                p = r.get("person") or {}
                pid = p.get("id")
                if pid in stl_hist and pid not in cur_stl:
                    out.append(
                        {
                            "pid": pid,
                            "name": p.get("fullName") or "",
                            "teamId": t["id"],
                            "teamName": t.get("name") or "",
                            "teamAbbr": t.get("abbreviation") or "",
                            "jersey": str(r.get("jerseyNumber") or ""),
                            "pos": (r.get("position") or {}).get("abbreviation") or "",
                            "freeAgent": False,
                            "lastClub": "",
                        }
                    )
            return out
        except Exception:
            return []

    found = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for rows in ex.map(fetch_other_40, mlb_teams_raw):
            for row in rows:
                found[row["pid"]] = row

    # Also find active MLB Free Agents who played MLB in the latest season
    latest_mlb_yr = now_year
    try:
        all_season_players = get_json(
            "https://statsapi.mlb.com/api/v1/sports/1/players?season=%d" % latest_mlb_yr
        ).get("people") or []
        if not all_season_players:
            latest_mlb_yr = now_year - 1
            all_season_players = get_json(
                "https://statsapi.mlb.com/api/v1/sports/1/players?season=%d" % latest_mlb_yr
            ).get("people") or []
    except Exception:
        all_season_players = []

    fa_candidates = []
    for p in all_season_players:
        pid = p.get("id")
        if pid in stl_hist and pid not in cur_stl and pid not in found and p.get("active") is True:
            ct_id = (p.get("currentTeam") or {}).get("id")
            fa_candidates.append((pid, p, ct_id))

    # Verify Free Agent status via late-season transactions (excludes retired & STL minor-leaguers)
    def verify_fa(item):
        pid, p, ct_id = item
        try:
            tx = get_json(
                "https://statsapi.mlb.com/api/v1/transactions?playerId=%d&startDate=%d-09-01&endDate=%d-12-31"
                % (pid, latest_mlb_yr, latest_mlb_yr)
            ).get("transactions") or []
            tx_sorted = sorted(tx, key=lambda x: x.get("date") or "")
            if tx_sorted:
                last_tx = tx_sorted[-1]
                tcode = str(last_tx.get("typeCode") or "").upper()
                tdesc = str(last_tx.get("typeDesc") or "").lower()
                if tcode == "RET" or "retir" in tdesc:
                    return None
                if "free agency" in tdesc or tcode in ("DFA", "REL", "NTR") or "release" in tdesc:
                    last_club = (team_by_id.get(ct_id) or {}).get("name") or ""
                    last_abbr = (team_by_id.get(ct_id) or {}).get("abbreviation") or ""
                    return {
                        "pid": pid,
                        "name": p.get("fullName") or "",
                        "teamId": None,
                        "teamName": "Free Agent",
                        "teamAbbr": "FA",
                        "jersey": str(p.get("primaryNumber") or ""),
                        "pos": (p.get("primaryPosition") or {}).get("abbreviation") or "",
                        "freeAgent": True,
                        "lastClub": last_club,
                        "lastClubAbbr": last_abbr,
                    }
            # If they played for another MLB club in latest_mlb_yr and are active (not STL org), check if signed/DFA
            if ct_id and ct_id != 138 and ct_id in team_by_id:
                last_club = team_by_id[ct_id].get("name") or ""
                last_abbr = team_by_id[ct_id].get("abbreviation") or ""
                return {
                    "pid": pid,
                    "name": p.get("fullName") or "",
                    "teamId": None,
                    "teamName": "Free Agent",
                    "teamAbbr": "FA",
                    "jersey": str(p.get("primaryNumber") or ""),
                    "pos": (p.get("primaryPosition") or {}).get("abbreviation") or "",
                    "freeAgent": True,
                    "lastClub": last_club,
                    "lastClubAbbr": last_abbr,
                }
        except Exception:
            pass
        return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(verify_fa, fa_candidates):
            if res:
                found[res["pid"]] = res

    # Batch hydrate people for bio + latest season stats (40 IDs per request)
    pids = sorted(found.keys())
    hydrated = {}
    for i in range(0, len(pids), 40):
        chunk = pids[i : i + 40]
        ids_str = ",".join(str(x) for x in chunk)
        try:
            d = get_json(
                "https://statsapi.mlb.com/api/v1/people?personIds=%s&hydrate=stats(group=[hitting,pitching],type=[season],season=%d)"
                % (ids_str, latest_mlb_yr)
            )
            for p in d.get("people") or []:
                hydrated[p["id"]] = p
        except Exception:
            pass

    players = []
    for pid in pids:
        info = found[pid]
        p = hydrated.get(pid) or {}
        if p and p.get("active") is False:
            continue
        pos = info["pos"] or (p.get("primaryPosition") or {}).get("abbreviation") or ""
        is_pitcher = pos in ("P", "SP", "RP", "TWP")
        stat_line = ""
        sort_score = 0.0
        for st_grp in p.get("stats") or []:
            grp_name = ((st_grp.get("group") or {}).get("displayName") or "").lower()
            splits = st_grp.get("splits") or []
            if not splits:
                continue
            # Prefer combined season total (no team field) or last split
            tot = next((sp for sp in splits if not sp.get("team")), splits[-1])
            s = tot.get("stat") or {}
            if is_pitcher and grp_name == "pitching":
                era = s.get("era")
                w = s.get("wins", 0)
                l = s.get("losses", 0)
                so = s.get("strikeOuts", 0)
                ip = s.get("inningsPitched", "0.0")
                sv = s.get("saves", 0)
                bits = ["%s ERA" % era] if era is not None else []
                bits.append("%s–%s" % (w, l))
                if sv and int(sv) >= 5:
                    bits.append("%s SV" % sv)
                bits.append("%s IP" % ip)
                bits.append("%s K" % so)
                stat_line = " · ".join(bits)
                try:
                    sort_score = float(ip) + int(so) * 0.25 + int(sv) * 2
                except Exception:
                    sort_score = 10.0
                break
            if not is_pitcher and grp_name == "hitting":
                avg = s.get("avg")
                hr = s.get("homeRuns", 0)
                rbi = s.get("rbi", 0)
                ops = s.get("ops")
                gp = s.get("gamesPlayed", 0)
                bits = []
                if avg is not None:
                    bits.append("%s AVG" % avg)
                bits.append("%s HR" % hr)
                bits.append("%s RBI" % rbi)
                if ops is not None:
                    bits.append("%s OPS" % ops)
                stat_line = " · ".join(bits)
                try:
                    sort_score = int(gp) + int(hr) * 3
                except Exception:
                    sort_score = 10.0
                break

        stl_yrs = sorted(stl_hist.get(pid) or [])
        birth_date = p.get("birthDate") or ""
        age = p.get("currentAge") or calc_age(birth_date)
        headshot = (
            "https://img.mlbstatic.com/mlb-photos/image/upload/"
            "d_people:generic:headshot:67:current.png/w_213,q_auto:best/v1/people/%d/headshot/67/current"
            % pid
        )
        players.append(
            {
                "id": "mlb-%d" % pid,
                "name": info["name"] or p.get("fullName") or "",
                "initials": initials_for(info["name"] or p.get("fullName")),
                "headshot": headshot,
                "formerTeamKey": "cardinals",
                "formerTeam": "St. Louis Cardinals",
                "formerTeamShort": "Cardinals",
                "formerLeague": "MLB",
                "teamClass": "team-cardinals",
                "stlTenure": fmt_year_span(stl_yrs),
                "stlLastYear": stl_yrs[-1] if stl_yrs else 0,
                "stlSeasons": len(stl_yrs),
                "currentTeam": info["teamName"],
                "currentTeamAbbr": info["teamAbbr"],
                "currentLeague": "MLB",
                "freeAgent": bool(info.get("freeAgent")),
                "lastClub": info.get("lastClub") or "",
                "position": pos,
                "jersey": info["jersey"] or str(p.get("primaryNumber") or ""),
                "age": age,
                "statSeason": str(latest_mlb_yr),
                "statLine": stat_line,
                "profileUrl": "https://www.mlb.com/player/%d" % pid,
                "sortScore": round(sort_score + len(stl_yrs) * 20, 1),
            }
        )

    print("  Cardinals active alumni: %d" % len(players))
    return players


# ---------------------------------------------------------------------------
# 2. ST. LOUIS BLUES (NHL Web API)
# ---------------------------------------------------------------------------
def build_blues():
    print("Fetching Blues alumni via NHL Web API...")
    st = get_json("https://api-web.nhle.com/v1/standings/now")
    team_info = {}
    for t in st.get("standings") or []:
        ab = (t.get("teamAbbrev") or {}).get("default")
        nm = (t.get("teamName") or {}).get("default")
        if ab:
            team_info[ab] = nm or ab

    stl_seasons_all = get_json("https://api-web.nhle.com/v1/roster-season/STL") or []
    cur_season = max(stl_seasons_all) if stl_seasons_all else 20262027
    hist_seasons = [s for s in stl_seasons_all if s >= 20062007]

    stl_hist = {}

    def fetch_stl_cs(s):
        try:
            d = get_json("https://api-web.nhle.com/v1/club-stats/STL/%d/2" % s)
            out = []
            for grp in ("skaters", "goalies"):
                for p in d.get(grp) or []:
                    out.append((p["playerId"], p.get("gamesPlayed", 0)))
            return s, out
        except Exception:
            return s, []

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for s, items in ex.map(fetch_stl_cs, hist_seasons):
            for pid, gp in items:
                entry = stl_hist.setdefault(pid, {"seasons": [], "gp": 0})
                entry["seasons"].append(s)
                entry["gp"] += int(gp or 0)

    # Current STL roster ONLY (so mid-season trades away from STL ARE included)
    cur_stl = set()
    try:
        d = get_json("https://api-web.nhle.com/v1/roster/STL/current")
        for grp in ("forwards", "defensemen", "goalies"):
            for p in d.get(grp) or []:
                cur_stl.add(p["id"])
    except Exception:
        pass

    other_teams = sorted(ab for ab in team_info if ab != "STL")

    def fetch_nhl_team(ab):
        roster_map = {}
        stats_map = {}
        try:
            d = get_json("https://api-web.nhle.com/v1/roster/%s/current" % ab)
            for grp in ("forwards", "defensemen", "goalies"):
                for p in d.get(grp) or []:
                    roster_map[p["id"]] = p
        except Exception:
            pass
        try:
            cs = get_json("https://api-web.nhle.com/v1/club-stats/%s/now" % ab)
            for p in cs.get("skaters") or []:
                stats_map[p["playerId"]] = ("skater", p)
            for p in cs.get("goalies") or []:
                stats_map[p["playerId"]] = ("goalie", p)
        except Exception:
            pass
        return ab, roster_map, stats_map

    active_roster = {}  # pid -> (ab, p_obj)
    active_stats = {}  # (ab, pid) -> (kind, s_obj)
    fallback_stats = {}  # pid -> (ab, kind, s_obj)

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for ab, rmap, smap in ex.map(fetch_nhl_team, other_teams):
            for pid, p in rmap.items():
                if pid in stl_hist and pid not in cur_stl:
                    active_roster[pid] = (ab, p)
            for pid, (kind, s) in smap.items():
                if pid in stl_hist and pid not in cur_stl:
                    active_stats[(ab, pid)] = (kind, s)
                    fallback_stats[pid] = (ab, kind, s)

    all_pids = sorted(set(active_roster.keys()) | set(fallback_stats.keys()))
    season_label = "%d–%02d" % (cur_season // 10000, (cur_season % 10000) % 100)
    players = []

    for pid in all_pids:
        if pid in active_roster:
            ab, p = active_roster[pid]
            fn = (p.get("firstName") or {}).get("default") or ""
            ln = (p.get("lastName") or {}).get("default") or ""
            name = (fn + " " + ln).strip()
            pos = p.get("positionCode") or ""
            jersey = str(p.get("sweaterNumber") or "")
            age = calc_age(p.get("birthDate"))
            headshot = p.get("headshot") or (
                "https://assets.nhle.com/mugs/nhl/latest/%d.png" % pid
            )
            st_pair = active_stats.get((ab, pid))
        else:
            ab, kind, s = fallback_stats[pid]
            fn = (s.get("firstName") or {}).get("default") or ""
            ln = (s.get("lastName") or {}).get("default") or ""
            name = (fn + " " + ln).strip()
            pos = "G" if kind == "goalie" else (s.get("positionCode") or "")
            jersey = ""
            age = None
            headshot = s.get("headshot") or (
                "https://assets.nhle.com/mugs/nhl/latest/%d.png" % pid
            )
            st_pair = (kind, s)

        stat_line = ""
        sort_score = 0.0
        if st_pair:
            kind, s = st_pair
            if kind == "goalie":
                gp = s.get("gamesPlayed", 0)
                w = s.get("wins", 0)
                l = s.get("losses", 0)
                otl = s.get("overtimeLosses", 0)
                sv = s.get("savePercentage")
                gaa = s.get("goalsAgainstAverage")
                bits = ["%d GP" % gp, "%d–%d–%d" % (w, l, otl)]
                if sv is not None:
                    bits.append(("%.3f" % sv).lstrip("0") + " SV%")
                if gaa is not None:
                    bits.append("%.2f GAA" % gaa)
                stat_line = " · ".join(bits)
                sort_score = gp * 2 + w * 3
            else:
                gp = s.get("gamesPlayed", 0)
                g = s.get("goals", 0)
                a = s.get("assists", 0)
                pts = s.get("points", 0)
                stat_line = "%d GP · %d G · %d A · %d PTS" % (gp, g, a, pts)
                sort_score = pts * 2.5 + gp

        h = stl_hist[pid]
        stl_seasons = sorted(h["seasons"])
        players.append(
            {
                "id": "nhl-%d" % pid,
                "name": name,
                "initials": initials_for(name),
                "headshot": headshot,
                "formerTeamKey": "blues",
                "formerTeam": "St. Louis Blues",
                "formerTeamShort": "Blues",
                "formerLeague": "NHL",
                "teamClass": "team-blues",
                "stlTenure": fmt_nhl_span(stl_seasons),
                "stlLastYear": (stl_seasons[-1] % 10000) if stl_seasons else 0,
                "stlSeasons": len(stl_seasons),
                "currentTeam": team_info.get(ab, ab),
                "currentTeamAbbr": ab,
                "currentLeague": "NHL",
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": jersey,
                "age": age,
                "statSeason": season_label,
                "statLine": stat_line,
                "profileUrl": "https://www.nhl.com/player/%d" % pid,
                "sortScore": round(sort_score + h["gp"] * 0.35, 1),
            }
        )

    print("  Blues active alumni: %d" % len(players))
    return players


# ---------------------------------------------------------------------------
# 3. ST. LOUIS CITY SC (ESPN MLS + Global Soccer)
# ---------------------------------------------------------------------------
def build_city_sc(now_year):
    print("Fetching CITY SC alumni via ESPN Soccer API...")
    city_hist = {}
    for yr in range(2023, now_year + 1):
        try:
            d = get_json(
                "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams/21812/roster?season=%d"
                % yr
            )
            for p in d.get("athletes") or []:
                pid = str(p.get("id") or "")
                if not pid:
                    continue
                entry = city_hist.setdefault(
                    pid,
                    {
                        "name": p.get("displayName") or "",
                        "years": [],
                        "pos": (p.get("position") or {}).get("abbreviation") or "",
                    },
                )
                entry["years"].append(yr)
        except Exception:
            pass

    cur_city = set()
    try:
        d = get_json(
            "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams/21812/roster"
        )
        for p in d.get("athletes") or []:
            cur_city.add(str(p.get("id") or ""))
    except Exception:
        pass

    # Check all 29 other MLS teams FIRST (prevents any global athlete-ID ambiguity)
    mls_teams_raw = get_json(
        "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams?limit=50"
    )
    mls_teams = [
        t["team"]
        for t in (
            (mls_teams_raw.get("sports") or [{}])[0]
            .get("leagues", [{}])[0]
            .get("teams")
            or []
        )
    ]

    def fetch_mls_roster(t):
        if str(t["id"]) == "21812":
            return []
        try:
            d = get_json(
                "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams/%s/roster"
                % t["id"]
            )
            out = []
            for p in d.get("athletes") or []:
                pid = str(p.get("id") or "")
                if pid in city_hist and pid not in cur_city:
                    out.append((pid, t, p))
            return out
        except Exception:
            return []

    mls_found = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for rows in ex.map(fetch_mls_roster, mls_teams):
            for pid, t, p in rows:
                mls_found[pid] = (t, p)

    # For remaining departed CITY SC IDs, query ESPN global soccer athlete profile
    remaining_ids = [
        pid for pid in city_hist if pid not in cur_city and pid not in mls_found
    ]

    def fetch_global_soccer(pid):
        try:
            d = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/%s"
                % pid
            )
            a = d.get("athlete") or {}
            tm = a.get("team") or {}
            if a.get("active") is not True:
                return None
            if not tm.get("displayName") or str(tm.get("id")) == "21812":
                return None
            # Verify name matches reasonably (guard against any rare ID reuse)
            if norm_name(a.get("displayName")) != norm_name(city_hist[pid]["name"]):
                return None
            return pid, a
        except Exception:
            return None

    global_found = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(fetch_global_soccer, remaining_ids):
            if res:
                global_found[res[0]] = res[1]

    # Hydrate MLS alumni too so they get live statsSummary
    mls_hydrated = {}

    def fetch_soccer_profile(pid):
        try:
            d = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/%s"
                % pid
            )
            return pid, d.get("athlete") or {}
        except Exception:
            return pid, {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for pid, a in ex.map(fetch_soccer_profile, list(mls_found.keys())):
            if a:
                mls_hydrated[pid] = a

    def parse_soccer_league(a_obj, fallback="Pro Soccer"):
        dn = str((a_obj.get("statsSummary") or {}).get("displayName") or "").strip()
        # e.g. "2026-27 2. Bundesliga Stats" -> "2. Bundesliga"
        m = re.sub(r"^\d{4}(?:[-–]\d{2,4})?\s+", "", dn)
        m = re.sub(r"\s+Stats$", "", m, flags=re.I).strip()
        if m and m.lower() not in ("career", "season"):
            return m
        return fallback

    def soccer_stat_line(a_obj):
        stats_summary = a_obj.get("statsSummary") or {}
        s_list = stats_summary.get("statistics") or []
        by_name = {
            (s.get("name") or "").lower(): s.get("displayValue")
            for s in s_list
            if s.get("displayValue") is not None
        }
        bits = []
        starts_sub = by_name.get("starts-subins")
        apps = by_name.get("appearances")
        if starts_sub:
            m = re.match(r"(\d+)\s*\((\d+)\)", str(starts_sub))
            if m:
                tot_app = int(m.group(1)) + int(m.group(2))
                bits.append("%d APP" % tot_app)
            else:
                bits.append("%s APP" % starts_sub)
        elif apps:
            bits.append("%s APP" % apps)
        goals = by_name.get("totalgoals") or by_name.get("goals")
        assists = by_name.get("goalassists") or by_name.get("assists")
        saves = by_name.get("saves")
        if saves is not None and saves != "":
            bits.append("%s SV" % saves)
            ga = by_name.get("goalsconceded")
            if ga is not None and ga != "":
                bits.append("%s GA" % ga)
        else:
            if goals is not None and goals != "":
                bits.append("%s G" % goals)
            if assists is not None and assists != "":
                bits.append("%s A" % assists)
        return " · ".join(bits)

    def soccer_stat_season(a_obj, default_yr):
        dn = str((a_obj.get("statsSummary") or {}).get("displayName") or "")
        m = re.match(r"(\d{4}(?:[-–]\d{2,4})?)", dn)
        return m.group(1).replace("-", "–") if m else str(default_yr)

    players = []
    for pid, (t, p) in mls_found.items():
        h = city_hist[pid]
        yrs = sorted(h["years"])
        a_prof = mls_hydrated.get(pid) or {}
        name = p.get("displayName") or h["name"]
        pos = (p.get("position") or {}).get("abbreviation") or h["pos"]
        if norm_name(name) == "jayden reid" and pos == "G":
            pos = "D"
        headshot = (p.get("headshot") or {}).get("href") or (a_prof.get("headshot") or {}).get("href") or ""
        age = p.get("age") or calc_age(p.get("dateOfBirth"))
        players.append(
            {
                "id": "mls-%s" % pid,
                "name": name,
                "initials": initials_for(name),
                "headshot": headshot,
                "formerTeamKey": "city-sc",
                "formerTeam": "St. Louis CITY SC",
                "formerTeamShort": "CITY SC",
                "formerLeague": "MLS",
                "teamClass": "team-city-sc",
                "stlTenure": fmt_year_span(yrs),
                "stlLastYear": yrs[-1] if yrs else 0,
                "stlSeasons": len(yrs),
                "currentTeam": t.get("displayName") or "",
                "currentTeamAbbr": t.get("abbreviation") or "",
                "currentLeague": "MLS",
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": str(p.get("jersey") or ""),
                "age": age,
                "statSeason": soccer_stat_season(a_prof, now_year),
                "statLine": soccer_stat_line(a_prof),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % pid,
                "sortScore": round(len(yrs) * 40 + 30, 1),
            }
        )

    for pid, a in global_found.items():
        h = city_hist[pid]
        yrs = sorted(h["years"])
        tm = a.get("team") or {}
        league = parse_soccer_league(a, "Pro Soccer")
        name = a.get("displayName") or h["name"]
        pos = (a.get("position") or {}).get("abbreviation") or h["pos"]
        headshot = (a.get("headshot") or {}).get("href") or ""
        age = a.get("age") or calc_age(a.get("dateOfBirth"))
        players.append(
            {
                "id": "soccer-%s" % pid,
                "name": name,
                "initials": initials_for(name),
                "headshot": headshot,
                "formerTeamKey": "city-sc",
                "formerTeam": "St. Louis CITY SC",
                "formerTeamShort": "CITY SC",
                "formerLeague": "MLS",
                "teamClass": "team-city-sc",
                "stlTenure": fmt_year_span(yrs),
                "stlLastYear": yrs[-1] if yrs else 0,
                "stlSeasons": len(yrs),
                "currentTeam": tm.get("displayName") or "",
                "currentTeamAbbr": tm.get("abbreviation") or "",
                "currentLeague": league,
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": str(a.get("jersey") or ""),
                "age": age,
                "statSeason": soccer_stat_season(a, now_year),
                "statLine": soccer_stat_line(a),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % pid,
                "sortScore": round(len(yrs) * 35 + 10, 1),
            }
        )

    print("  CITY SC active alumni: %d" % len(players))
    return players


# ---------------------------------------------------------------------------
# 4 & 5. ST. LOUIS BATTLEHAWKS (UFL + NFL) & ST. LOUIS RAMS (NFL)
# ---------------------------------------------------------------------------
def is_nfl_active_player(p):
    st = p.get("status") or {}
    st_type = str(st.get("type") or "").lower()
    st_name = str(st.get("name") or "").lower()
    if "retir" in st_type or "retir" in st_name:
        return False
    if st_type in ("inactive", "retired", "suspended", "waived"):
        return False
    return True


def build_football_alumni(now_year):
    print("Fetching Battlehawks & St. Louis Rams alumni via UFL + ESPN NFL APIs...")

    # Fetch all 32 NFL rosters once (reused for both Battlehawks & St. Louis Rams!)
    nfl_teams_raw = get_json(
        "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams?limit=40"
    )
    nfl_teams = [
        t["team"]
        for t in (
            (nfl_teams_raw.get("sports") or [{}])[0]
            .get("leagues", [{}])[0]
            .get("teams")
            or []
        )
    ]

    def fetch_nfl_roster(t):
        try:
            d = get_json(
                "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/%s/roster"
                % t["id"]
            )
            out = []
            for grp in d.get("athletes") or []:
                gname = str(grp.get("position") or "").lower()
                if "retired" in gname:
                    continue
                for p in grp.get("items") or []:
                    if is_nfl_active_player(p):
                        out.append((t, p))
            return out
        except Exception:
            return []

    nfl_all = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for rows in ex.map(fetch_nfl_roster, nfl_teams):
            nfl_all.extend(rows)

    nfl_by_name = {}
    for t, p in nfl_all:
        k = norm_name(p.get("displayName"))
        if k:
            nfl_by_name[k] = (t, p)

    # --- Battlehawks (UFL API + XFL 2020/2023 seed) ---
    ufl_rosters = get_json(
        "https://www.theufl.com/api/rosters?include=season&per_page=200"
    ).get("data") or []
    ufl_teams_raw = get_json("https://www.theufl.com/api/teams?per_page=50").get("data") or []
    ufl_teams = {}
    for t in ufl_teams_raw:
        ufl_teams[str(t["id"])] = {
            "name": t.get("name") or t.get("short_name") or str(t["id"]),
            "abbr": (t.get("abbreviation") or t.get("short_name") or "")[:4].upper(),
        }

    def fetch_ufl_roster(rid):
        try:
            d = get_json(
                "https://www.theufl.com/api/rosters/%s?include=visiblePlayerRosters.player,visiblePlayerRosters.player.photo"
                % rid
            )
            return (d.get("data") or {}).get("visible_player_rosters") or []
        except Exception:
            return []

    # Identify Battlehawks rosters by season
    bh_rosters = []
    other_latest = {}
    for r in ufl_rosters:
        stitle = (r.get("season") or {}).get("title") or ""
        if "Postseason" in stitle:
            continue
        tid = str(r.get("team_id") or "")
        sdate = (r.get("season") or {}).get("start_date") or ""
        if tid == "1":
            bh_rosters.append((sdate, r["id"], stitle))
        elif tid and tid != "9":
            if tid not in other_latest or sdate > other_latest[tid][0]:
                other_latest[tid] = (sdate, r["id"], stitle)

    bh_rosters.sort(key=lambda x: x[0])
    latest_bh_rid = bh_rosters[-1][1] if bh_rosters else None

    bh_hist = {}
    for k, v in XFL_BATTLEHAWKS_ALUMNI.items():
        bh_hist[norm_name(k)] = {"name": v["name"], "years": set(v["years"])}

    cur_bh = set()
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(fetch_ufl_roster, rid): (rid, stitle) for _, rid, stitle in bh_rosters}
        for fut in concurrent.futures.as_completed(futs):
            rid, stitle = futs[fut]
            yr_m = re.search(r"(20\d{2})", stitle)
            yr = yr_m.group(1) if yr_m else ""
            for pr in fut.result():
                p = pr.get("player") or {}
                nm = (p.get("full_name") or "").strip()
                k = norm_name(nm)
                if not k:
                    continue
                if rid == latest_bh_rid:
                    cur_bh.add(k)
                else:
                    entry = bh_hist.setdefault(k, {"name": nm, "years": set()})
                    if yr:
                        entry["years"].add(yr)

    battlehawks_players = []
    seen_bh = set()

    def fetch_nfl_stat_line(pid, pos, fallback="Active NFL Roster"):
        try:
            ov = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/%s/overview"
                % pid
            )
            st = ov.get("statistics") or {}
            labels = st.get("labels") or []
            splits = st.get("splits") or []
            reg = next(
                (sp for sp in splits if "regular" in str(sp.get("displayName") or "").lower()),
                splits[0] if splits else None,
            )
            if not reg or not labels:
                return fallback
            vals = reg.get("stats") or []
            by_lbl = {str(l).upper(): str(v).strip() for l, v in zip(labels, vals)}
            def has_val(k):
                v = by_lbl.get(k, "")
                return bool(v and v not in ("-", "—", "0", "0.0", "0-0"))
            if pos in ("PK", "K") and has_val("FG"):
                bits = ["%s FG" % by_lbl["FG"]]
                if has_val("FG%"):
                    bits.append("%s%%" % by_lbl["FG%"])
                if has_val("XPM") and has_val("XPA"):
                    bits.append("%s-%s XP" % (by_lbl["XPM"], by_lbl["XPA"]))
                if has_val("PTS"):
                    bits.append("%s PTS" % by_lbl["PTS"])
                return " · ".join(bits)
            if has_val("TOT"):
                bits = ["%s TKL" % by_lbl["TOT"]]
                if has_val("SACK"):
                    bits.append("%s SACK" % by_lbl["SACK"])
                if has_val("INT"):
                    bits.append("%s INT" % by_lbl["INT"])
                if has_val("PD"):
                    bits.append("%s PD" % by_lbl["PD"])
                return " · ".join(bits)
            if has_val("CAR") or has_val("REC"):
                bits = []
                if has_val("CAR"):
                    bits.append("%s CAR · %s YDS" % (by_lbl["CAR"], by_lbl.get("YDS", "0")))
                if has_val("REC"):
                    bits.append("%s REC" % by_lbl["REC"])
                if has_val("TD"):
                    bits.append("%s TD" % by_lbl["TD"])
                if bits:
                    return " · ".join(bits)
            if has_val("CMP") and has_val("ATT"):
                return "%s/%s · %s YDS · %s TD" % (
                    by_lbl["CMP"],
                    by_lbl["ATT"],
                    by_lbl.get("YDS", "0"),
                    by_lbl.get("TD", "0"),
                )
        except Exception:
            pass
        return fallback

    # 4a. Former Battlehawks active in the NFL right now
    for k, h in bh_hist.items():
        if k in nfl_by_name:
            t, p = nfl_by_name[k]
            seen_bh.add(k)
            yrs = sorted(h["years"])
            pos = (p.get("position") or {}).get("abbreviation") or ""
            headshot = (p.get("headshot") or {}).get("href") or ""
            pid = str(p.get("id") or k)
            battlehawks_players.append(
                {
                    "id": "bh-nfl-%s" % pid,
                    "name": p.get("displayName") or h["name"],
                    "initials": initials_for(p.get("displayName") or h["name"]),
                    "headshot": headshot,
                    "formerTeamKey": "battlehawks",
                    "formerTeam": "St. Louis Battlehawks",
                    "formerTeamShort": "Battlehawks",
                    "formerLeague": "UFL / XFL",
                    "teamClass": "team-battlehawks",
                    "stlTenure": fmt_year_span(yrs),
                    "stlLastYear": int(yrs[-1]) if yrs else 0,
                    "stlSeasons": len(yrs),
                    "currentTeam": t.get("displayName") or "",
                    "currentTeamAbbr": t.get("abbreviation") or "",
                    "currentLeague": "NFL",
                    "freeAgent": False,
                    "lastClub": "",
                    "position": pos,
                    "jersey": str(p.get("jersey") or ""),
                    "age": p.get("age") or calc_age(p.get("dateOfBirth")),
                    "statSeason": str(now_year),
                    "statLine": fetch_nfl_stat_line(pid, pos, "Active NFL Roster"),
                    "profileUrl": "https://www.espn.com/nfl/player/_/id/%s" % pid,
                    "sortScore": round(120 + len(yrs) * 20, 1),
                }
            )

    # 4b. Former Battlehawks on OTHER UFL teams' current rosters
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {ex.submit(fetch_ufl_roster, info[1]): (tid, info[2]) for tid, info in other_latest.items()}
        for fut in concurrent.futures.as_completed(futs):
            tid, stitle = futs[fut]
            tm = ufl_teams.get(tid) or {"name": "UFL Team", "abbr": "UFL"}
            for pr in fut.result():
                p = pr.get("player") or {}
                nm = (p.get("full_name") or "").strip()
                k = norm_name(nm)
                if k in bh_hist and k not in cur_bh and k not in seen_bh:
                    seen_bh.add(k)
                    h = bh_hist[k]
                    yrs = sorted(h["years"])
                    pos = pr.get("position") or p.get("position") or ""
                    jersey = str(pr.get("jersey_number") or p.get("jersey_number") or "")
                    photo = (p.get("photo") or {}).get("src") or ""
                    battlehawks_players.append(
                        {
                            "id": "bh-ufl-%s" % (p.get("id") or re.sub(r"\W+", "-", k)),
                            "name": nm,
                            "initials": initials_for(nm),
                            "headshot": photo,
                            "formerTeamKey": "battlehawks",
                            "formerTeam": "St. Louis Battlehawks",
                            "formerTeamShort": "Battlehawks",
                            "formerLeague": "UFL / XFL",
                            "teamClass": "team-battlehawks",
                            "stlTenure": fmt_year_span(yrs),
                            "stlLastYear": int(yrs[-1]) if yrs else 0,
                            "stlSeasons": len(yrs),
                            "currentTeam": tm["name"],
                            "currentTeamAbbr": tm["abbr"] or "UFL",
                            "currentLeague": "UFL",
                            "freeAgent": False,
                            "lastClub": "",
                            "position": pos,
                            "jersey": jersey,
                            "age": calc_age(p.get("birth_date")),
                            "statSeason": stitle[:4] if stitle else str(now_year),
                            "statLine": "%s UFL Roster" % (stitle[:4] if stitle else "Current"),
                            "profileUrl": "https://www.theufl.com/teams",
                            "sortScore": round(60 + len(yrs) * 20, 1),
                        }
                    )

    print("  Battlehawks active alumni: %d" % len(battlehawks_players))

    # --- St. Louis Rams (1995-2015 STL era) still active in NFL ---
    vets = [
        (t, p)
        for t, p in nfl_all
        if ((p.get("experience") or {}).get("years") or 0) >= 11
    ]

    def check_stl_ram(item):
        t, p = item
        pid = p.get("id")
        if not pid:
            return None
        try:
            d = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/%s/stats"
                % pid
            )
            yrs = set()
            for cat in d.get("categories") or []:
                for st in cat.get("statistics") or []:
                    yr = (st.get("season") or {}).get("year")
                    slug = str(st.get("teamSlug") or "").lower()
                    if yr and int(yr) <= 2015 and (str(st.get("teamId")) == "14" or "rams" in slug):
                        yrs.add(int(yr))
            if not yrs:
                o = get_json(
                    "https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/%s"
                    % pid
                )
                dr = (o.get("athlete") or {}).get("draft") or {}
                if dr.get("year") and int(dr["year"]) <= 2015 and "rams" in str(dr.get("displayText") or "").lower():
                    yrs.add(int(dr["year"]))
            if yrs:
                return (t, p, sorted(yrs))
        except Exception:
            pass
        return None

    rams_players = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(check_stl_ram, vets):
            if not res:
                continue
            t, p, yrs = res
            pid = str(p.get("id"))
            pos = (p.get("position") or {}).get("abbreviation") or ""
            exp = (p.get("experience") or {}).get("years")
            rams_players.append(
                {
                    "id": "rams-nfl-%s" % pid,
                    "name": p.get("displayName") or "",
                    "initials": initials_for(p.get("displayName")),
                    "headshot": (p.get("headshot") or {}).get("href") or "",
                    "formerTeamKey": "rams",
                    "formerTeam": "St. Louis Rams",
                    "formerTeamShort": "Rams",
                    "formerLeague": "NFL",
                    "teamClass": "team-rams",
                    "stlTenure": fmt_year_span(yrs),
                    "stlLastYear": yrs[-1] if yrs else 2015,
                    "stlSeasons": len(yrs),
                    "currentTeam": t.get("displayName") or "",
                    "currentTeamAbbr": t.get("abbreviation") or "",
                    "currentLeague": "NFL",
                    "freeAgent": False,
                    "lastClub": "",
                    "position": pos,
                    "jersey": str(p.get("jersey") or ""),
                    "age": p.get("age") or calc_age(p.get("dateOfBirth")),
                    "statSeason": str(now_year),
                    "statLine": "NFL Yr %s · Active Roster" % exp if exp else "Active NFL Roster",
                    "profileUrl": "https://www.espn.com/nfl/player/_/id/%s" % pid,
                    "sortScore": round(100 + len(yrs) * 20, 1),
                }
            )

    print("  St. Louis Rams active alumni: %d" % len(rams_players))
    return battlehawks_players, rams_players


# ---------------------------------------------------------------------------
# 6. ST. LOUIS AMBUSH (MASL / DigitalShift API)
# ---------------------------------------------------------------------------
def build_ambush():
    print("Fetching Ambush alumni via DigitalShift MASL API...")
    try:
        login = post_json(DS_BASE + "/login", {"client_service_id": DS_CLIENT_ID})
        ticket = (login.get("ticket") or {}).get("hash")
        if not ticket:
            return []
    except Exception:
        return []

    def ds_get(path):
        return get_json(
            DS_BASE + "/" + path.lstrip("/"),
            timeout=12,
            headers={"Authorization": 'ticket="%s"' % ticket, "Accept": "application/json"},
        )

    def parse_roster_html(h):
        # Extract photo map from li.col blocks if present
        photos = {}
        for m in re.finditer(r'<li[^>]*class="[^"]*\bcol\b[^"]*"[^>]*>(.*?)</li>', h or "", re.S | re.I):
            blk = m.group(1)
            img_m = re.search(r'<img[^>]+src="([^"]+)"', blk, re.I)
            nm_m = re.search(r'<a[^>]+href="[^"]*/bio[^"]*"[^>]*>(.*?)</a>', blk, re.S | re.I)
            if img_m and nm_m:
                nm = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", nm_m.group(1)))).strip()
                if nm:
                    photos[norm_name(nm)] = img_m.group(1)

        out = []
        seen = set()
        for tbl_m in re.finditer(r"<table[^>]*>(.*?)</table>", h or "", re.S | re.I):
            rows = []
            for tr_m in re.finditer(r"<tr[^>]*>(.*?)</tr>", tbl_m.group(1), re.S | re.I):
                cells = [
                    re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", c))).strip()
                    for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr_m.group(1), re.S | re.I)
                ]
                if cells:
                    rows.append(cells)
            if len(rows) < 2:
                continue
            hdrs = [c.lower() for c in rows[0]]
            if "name" not in hdrs or "pos" not in hdrs:
                continue
            idx = {c: i for i, c in enumerate(hdrs)}
            for r in rows[1:]:
                if len(r) <= max(idx["name"], idx["pos"]):
                    continue
                nm = r[idx["name"]].strip()
                k = norm_name(nm)
                if not k or k in seen:
                    continue
                seen.add(k)
                num = r[idx["#"]].strip() if "#" in idx and len(r) > idx["#"] else ""
                pos = r[idx["pos"]].strip().upper()
                bday = r[idx["birthdate"]].strip() if "birthdate" in idx and len(r) > idx["birthdate"] else ""
                out.append(
                    {
                        "name": nm,
                        "key": k,
                        "jersey": num,
                        "pos": pos,
                        "bday": bday,
                        "photo": photos.get(k, ""),
                    }
                )
            if out:
                break
        return out

    try:
        flt = ds_get("partials/stats/filters?type=team&id=680522")
        s_opts = (flt.get("season") or {}).get("options") or []
        cur_sid = (flt.get("season") or {}).get("selected_id") or 10904
        cur_sname = next((o.get("name") for o in s_opts if o.get("id") == cur_sid), "2026-2027")
    except Exception:
        return []

    # Current MASL teams from Sports/data/ambush.json
    other_masl_teams = []
    try:
        with open(AMBUSH_DATA_PATH, "r", encoding="utf-8") as f:
            amb_json = json.load(f)
        for st_row in amb_json.get("standings") or []:
            tid = st_row.get("teamId")
            if tid and int(tid) != 680522:
                other_masl_teams.append((int(tid), st_row.get("name") or "", st_row.get("abbr") or "MASL"))
    except Exception:
        return []

    # Current Ambush roster
    try:
        cur_amb_list = parse_roster_html(
            ds_get("partials/stats/team/roster?team_id=680522").get("content") or ""
        )
        cur_amb = {p["key"] for p in cur_amb_list}
    except Exception:
        cur_amb = set()

    # Historical Ambush rosters (up to 4 prior seasons)
    prior_seasons = [o for o in s_opts if o.get("id") != cur_sid][:4]
    amb_hist = {}

    for opt in prior_seasons:
        sid = opt.get("id")
        sname = opt.get("name") or ""
        yr_m = re.match(r"(\d{4})-(\d{4})", sname)
        yr_lbl = ("%s–%s" % (yr_m.group(1), yr_m.group(2)[2:])) if yr_m else sname
        yr_end = int(yr_m.group(2)) if yr_m else 0
        try:
            st_html = ds_get("partials/stats/standings/table?league_id=192&season_id=%s" % sid).get("content") or ""
            m = re.search(r"/team/(\d+)(?:(?!/team/).){0,300}Ambush", st_html, re.I | re.S)
            if not m:
                continue
            old_tid = m.group(1)
            r_html = ds_get("partials/stats/team/roster?team_id=%s" % old_tid).get("content") or ""
            for p in parse_roster_html(r_html):
                entry = amb_hist.setdefault(p["key"], {"name": p["name"], "seasons": [], "lastYear": 0})
                entry["seasons"].append(yr_lbl)
                if yr_end > entry["lastYear"]:
                    entry["lastYear"] = yr_end
        except Exception:
            continue

    players = []
    seen = set()

    def fetch_other_masl(item):
        tid, tname, abbr = item
        try:
            r_html = ds_get("partials/stats/team/roster?team_id=%d" % tid).get("content") or ""
            return tid, tname, abbr, parse_roster_html(r_html)
        except Exception:
            return tid, tname, abbr, []

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for tid, tname, abbr, rlist in ex.map(fetch_other_masl, other_masl_teams):
            for p in rlist:
                k = p["key"]
                if k in amb_hist and k not in cur_amb and k not in seen:
                    seen.add(k)
                    h = amb_hist[k]
                    seasons = sorted(set(h["seasons"]))
                    tenure = seasons[0] if len(seasons) == 1 else "%s–%s" % (seasons[0].split("–")[0], seasons[-1].split("–")[-1])
                    players.append(
                        {
                            "id": "masl-%s" % re.sub(r"\W+", "-", k),
                            "name": p["name"],
                            "initials": initials_for(p["name"]),
                            "headshot": p["photo"],
                            "formerTeamKey": "ambush",
                            "formerTeam": "St. Louis Ambush",
                            "formerTeamShort": "Ambush",
                            "formerLeague": "MASL",
                            "teamClass": "team-ambush",
                            "stlTenure": tenure,
                            "stlLastYear": h["lastYear"],
                            "stlSeasons": len(seasons),
                            "currentTeam": tname,
                            "currentTeamAbbr": abbr,
                            "currentLeague": "MASL",
                            "freeAgent": False,
                            "lastClub": "",
                            "position": p["pos"],
                            "jersey": p["jersey"],
                            "age": None,
                            "statSeason": cur_sname.replace("-", "–"),
                            "statLine": "%s MASL Active Roster" % cur_sname.replace("-", "–"),
                            "profileUrl": "https://www.maslsoccer.com/stats#/team-roster?team_id=%d" % tid,
                            "sortScore": round(40 + len(seasons) * 15, 1),
                        }
                    )

    print("  Ambush active alumni: %d" % len(players))
    return players


def main():
    now = datetime.now(timezone.utc)
    now_year = now.year
    all_players = []
    counts = {}

    builders = [
        ("cardinals", lambda: build_cardinals(now_year)),
        ("blues", build_blues),
        ("city-sc", lambda: build_city_sc(now_year)),
    ]

    for key, fn in builders:
        try:
            res = fn()
            all_players.extend(res)
            counts[key] = len(res)
        except Exception as e:
            print("WARN %s failed: %s" % (key, e), file=sys.stderr)
            counts[key] = 0

    try:
        bh, rams = build_football_alumni(now_year)
        all_players.extend(bh)
        all_players.extend(rams)
        counts["battlehawks"] = len(bh)
        counts["rams"] = len(rams)
    except Exception as e:
        print("WARN football failed: %s" % e, file=sys.stderr)
        counts["battlehawks"] = 0
        counts["rams"] = 0

    try:
        amb = build_ambush()
        all_players.extend(amb)
        counts["ambush"] = len(amb)
    except Exception as e:
        print("WARN ambush failed: %s" % e, file=sys.stderr)
        counts["ambush"] = 0

    # Sort primarily by former team priority, then prominence / recency, then name
    team_rank = {
        "cardinals": 0,
        "blues": 1,
        "city-sc": 2,
        "battlehawks": 3,
        "ambush": 4,
        "rams": 5,
    }
    all_players.sort(
        key=lambda x: (
            team_rank.get(x["formerTeamKey"], 9),
            1 if x.get("freeAgent") else 0,
            -(x.get("sortScore") or 0),
            x.get("name") or "",
        )
    )

    payload = {
        "generated_at": now.isoformat(),
        "total": len(all_players),
        "counts": counts,
        "players": all_players,
    }

    os.makedirs(os.path.dirname(DATA_PATH), exist_ok=True)
    with open(DATA_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print("Wrote %s (%d active former St. Louis players)" % (DATA_PATH, len(all_players)))
    print("Breakdown:", counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
