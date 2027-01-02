#!/usr/bin/env python3
"""Build Sports/data/former-players.json with currently ACTIVE former St. Louis players.

Covers six St. Louis franchises using official public APIs (stdlib only):
  - St. Louis Cardinals (MLB Stats API: other 29 MLB 40-man rosters, verified MLB free
    agents, other MLB orgs' MiLB rosters, and verified 2026 Mexican/Winter/Ind leagues)
  - St. Louis Blues (NHL Web API player landing across NHL, NHL-IR, AHL, KHL, SHL,
    Liiga, NL, DEL, Czech Extraliga, Slovakia, ECHL — excluding Blues' own affiliate)
  - St. Louis CITY SC (ESPN MLS rosters + Wikipedia season roster cross-check + ESPN
    global soccer active athlete lookup)
  - St. Louis Battlehawks (2020/2023 XFL Wikipedia rosters + 2024-2026 UFL rosters
    matched against NFL, other UFL teams, and all 9 CFL rosters with position guards)
  - St. Louis Ambush (DigitalShift MASL across all historical seasons vs current MASL)
  - St. Louis Rams (1995-2015 STL era veterans verified active in NFL / CFL / UFL)

Strictly ACTIVE players only — retired players and players still in the same
St. Louis organization are excluded.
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
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

UA = {"User-Agent": "STLSportsLedger/1.0 (https://stljakeh.github.io)"}
DATA_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "data", "former-players.json"
)
AMBUSH_DATA_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "data", "ambush.json"
)
DS_BASE = "https://web.api.digitalshift.ca"
DS_CLIENT_ID = "f6f8a8f7-869b-457d-b9fb-14cc859f6e4d"

# Fallback verified 2020 & 2023 XFL Battlehawks alumni (used only if Wikipedia is unreachable)
XFL_BATTLEHAWKS_FALLBACK = {
    "jordan ta'amu": {"name": "Jordan Ta'amu", "years": ["2020"], "pos": "QB"},
    "taylor heinicke": {"name": "Taylor Heinicke", "years": ["2020"], "pos": "QB"},
    "lacale london": {"name": "LaCale London", "years": ["2023"], "pos": "DL"},
    "hakeem butler": {"name": "Hakeem Butler", "years": ["2023"], "pos": "WR"},
    "darrius shepherd": {"name": "Darrius Shepherd", "years": ["2023"], "pos": "WR"},
    "austin proehl": {"name": "Austin Proehl", "years": ["2023"], "pos": "WR"},
    "marcell ateman": {"name": "Marcell Ateman", "years": ["2023"], "pos": "WR"},
    "willie harvey": {"name": "Willie Harvey Jr.", "years": ["2023"], "pos": "LB"},
    "mike rose": {"name": "Mike Rose", "years": ["2023"], "pos": "LB"},
    "brian hill": {"name": "Brian Hill", "years": ["2023"], "pos": "RB"},
    "mataeo durant": {"name": "Mataeo Durant", "years": ["2023"], "pos": "RB"},
    "silas kelly": {"name": "Silas Kelly", "years": ["2023"], "pos": "LB"},
    "kenny robinson": {"name": "Kenny Robinson", "years": ["2020"], "pos": "DB"},
    "sterling hofrichter": {"name": "Sterling Hofrichter", "years": ["2023"], "pos": "P"},
    "freedom akinmoladun": {"name": "Freedom Akinmoladun", "years": ["2023"], "pos": "DL"},
    "kevin atkins": {"name": "Kevin Atkins", "years": ["2023"], "pos": "DL"},
    "travis feeney": {"name": "Travis Feeney", "years": ["2023"], "pos": "LB"},
    "lakiem williams": {"name": "Lakiem Williams", "years": ["2023"], "pos": "LB"},
    "jaryd jones-smith": {"name": "Jaryd Jones-Smith", "years": ["2023"], "pos": "OL"},
    "steven gonzalez": {"name": "Steven Gonzalez", "years": ["2023"], "pos": "OL"},
    "juwann bushell-beatty": {"name": "Juwann Bushell-Beatty", "years": ["2023"], "pos": "OL"},
    "casey sayles": {"name": "Casey Sayles", "years": ["2020"], "pos": "DL"},
    "dewayne hendrix": {"name": "Dewayne Hendrix", "years": ["2020"], "pos": "DL"},
    "de'mornay pierson-el": {"name": "De'Mornay Pierson-El", "years": ["2020"], "pos": "WR"},
    "aj mccarron": {"name": "AJ McCarron", "years": ["2023"], "pos": "QB"},
    "marcus lucas": {"name": "Marcus Lucas", "years": ["2020"], "pos": "TE"},
    "alonzo russell": {"name": "Alonzo Russell", "years": ["2020"], "pos": "WR"},
    "dallas warmack": {"name": "Dallas Warmack", "years": ["2023"], "pos": "OL"},
    "elijah hamilton": {"name": "Elijah Hamilton", "years": ["2023"], "pos": "DB"},
}

CFL_ROSTER_TEMPLATES = {
    "Template:BC Lions roster": ("BC Lions", "BC", "https://www.bclions.com/roster/"),
    "Template:Calgary Stampeders roster": ("Calgary Stampeders", "CGY", "https://www.stampeders.com/roster/"),
    "Template:Edmonton Elks roster": ("Edmonton Elks", "EDM", "https://www.goelks.com/roster/"),
    "Template:Saskatchewan Roughriders roster": ("Saskatchewan Roughriders", "SSK", "https://www.riderville.com/roster/"),
    "Template:Winnipeg Blue Bombers roster": ("Winnipeg Blue Bombers", "WPG", "https://www.bluebombers.com/roster/"),
    "Template:Hamilton Tiger-Cats roster": ("Hamilton Tiger-Cats", "HAM", "https://ticats.ca/roster/"),
    "Template:Toronto Argonauts roster": ("Toronto Argonauts", "TOR", "https://www.argonauts.ca/roster/"),
    "Template:Ottawa Redblacks roster": ("Ottawa Redblacks", "OTT", "https://www.ottawaredblacks.com/roster/"),
    "Template:Montreal Alouettes roster": ("Montreal Alouettes", "MTL", "https://en.montrealalouettes.com/roster/"),
}


def get_json(url, timeout=16, headers=None):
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


def get_text(url, timeout=16, headers=None):
    hdrs = dict(UA)
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return resp.read().decode("utf-8", "ignore")


def fetch_espn_retired_names(sport, slug, norm_fn=None):
    """Scan recent ESPN league transactions for newly retired players."""
    if norm_fn is None:
        norm_fn = norm_name
    retired = set()
    try:
        d = get_json(
            "https://site.api.espn.com/apis/site/v2/sports/%s/%s/transactions?limit=500&page=1"
            % (sport, slug),
            timeout=14,
        )
        for row in d.get("transactions") or []:
            desc = str(row.get("description") or "")
            if not re.search(r"\b(?:retir(?:e|ed|es|ing|ement)|reserve/retired)\b", desc, re.I):
                continue
            for m in re.finditer(
                r"\b(?:[A-Z]{1,4}\s+)?([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+){1,2})\s+(?:retired|announced\s+(?:his|her)\s+retirement|was\s+placed\s+on\s+the\s+reserve/retired)",
                desc,
            ):
                k = norm_fn(m.group(1))
                if k:
                    retired.add(k)
            ath = row.get("athlete") or {}
            if isinstance(ath, dict) and ath.get("displayName"):
                k = norm_fn(ath["displayName"])
                if k:
                    retired.add(k)
    except Exception:
        pass
    return retired


def wiki_batch_wikitext(titles):
    """Fetch wikitext for up to 50 Wikipedia pages in a single API request."""
    if not titles:
        return {}
    q = urllib.parse.urlencode(
        {
            "action": "query",
            "prop": "revisions",
            "rvprop": "content",
            "rvslots": "main",
            "format": "json",
            "titles": "|".join(titles),
        }
    )
    d = get_json("https://en.wikipedia.org/w/api.php?" + q, timeout=20)
    out = {}
    for pg in ((d.get("query") or {}).get("pages") or {}).values():
        title = pg.get("title") or ""
        revs = pg.get("revisions") or []
        wt = ((revs[0].get("slots") or {}).get("main") or {}).get("*") if revs else ""
        if title and wt:
            out[title] = wt
    return out


def fix_mojibake(s):
    """Repair occasional UTF-8-decoded-as-CP1252/Latin-1 strings from external APIs."""
    s = str(s or "")
    if any(ch in s for ch in ("Ã", "Å", "Ä", "â€")):
        for enc in ("cp1252", "latin1"):
            try:
                fixed = s.encode(enc).decode("utf-8")
                if fixed:
                    return fixed
            except Exception:
                continue
    return s


def norm_name(s):
    s = unicodedata.normalize("NFD", fix_mojibake(s))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[\u2018\u2019']", "'", s)
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


def norm_football_name(s):
    """Normalize football player name for cross-league matching (strips Jr/Sr/II/III & periods)."""
    s = norm_name(s)
    s = re.sub(r"\.", "", s)
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", "", s)
    return re.sub(r"\s+", " ", s).strip()


def football_pos_group(pos):
    p = re.sub(r"[^a-z]", "", str(pos or "").lower())
    if not p:
        return ""
    if p in ("qb", "quarterback", "quarterbacks"):
        return "QB"
    if p in ("rb", "fb", "hb", "runningback", "runningbacks", "fullback", "fullbacks"):
        return "RB"
    if p in ("wr", "sb", "receiver", "receivers", "widereceiver", "widereceivers"):
        return "WR"
    if p in ("te", "tightend", "tightends"):
        return "TE"
    if p in ("ol", "ot", "og", "c", "g", "t", "offensivelineman", "offensivelinemen", "offensiveline"):
        return "OL"
    if p in ("dl", "de", "dt", "nt", "edge", "defensivelineman", "defensivelinemen", "defensiveline"):
        return "DL"
    if p in ("lb", "ilb", "olb", "mlb", "linebacker", "linebackers"):
        return "LB"
    if p in ("db", "cb", "s", "fs", "ss", "saf", "defensiveback", "defensivebacks", "cornerback", "safety"):
        return "DB"
    if p in ("k", "pk", "p", "ls", "specialteams", "kicker", "punter", "longsnapper"):
        return "ST"
    return ""


def football_positions_compatible(pos_set_a, pos_b):
    """Guard against same-name collisions (e.g. LB Tre Watson vs TE Tre Watson)."""
    gb = football_pos_group(pos_b)
    ga_set = {football_pos_group(p) for p in pos_set_a if football_pos_group(p)}
    if not gb or not ga_set:
        return True
    if gb in ga_set:
        return True
    # Allow close/hybrid positional transitions without risking DL/LB same-name collisions
    compat = {
        "DL": {"DL"},
        "LB": {"LB"},
        "DB": {"DB"},
        "WR": {"WR", "TE", "RB"},
        "TE": {"TE", "WR"},
        "RB": {"RB", "WR"},
        "OL": {"OL"},
        "QB": {"QB"},
        "ST": {"ST"},
    }
    return any(gb in compat.get(ga, {ga}) for ga in ga_set)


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
    if yrs[-1] - yrs[0] <= len(yrs) + 1:
        return "%d–%d" % (yrs[0], yrs[-1])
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


def short_baseball_league(sport_name, league_name, parent_abbr=""):
    lg = str(league_name or "")
    sp = str(sport_name or "")
    lgl = lg.lower()
    if sp == "Major League Baseball":
        return "MLB"
    if sp in ("Triple-A", "Double-A", "High-A", "Single-A", "Rookie"):
        return "%s (%s)" % (sp, parent_abbr) if parent_abbr else sp
    if "mexican league" in lgl:
        return "LMB"
    if "dominicano" in lgl:
        return "LIDOM"
    if "venezuela" in lgl:
        return "LVBP"
    if "pacifico" in lgl:
        return "LMP"
    if "clemente" in lgl:
        return "LBPRC"
    if "atlantic league" in lgl:
        return "Atlantic League"
    if lg:
        return lg
    return sp or "Pro Baseball"


def format_mlb_stat_split(s, is_pitcher):
    if not s:
        return "", 0.0
    if is_pitcher:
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
        try:
            score = float(ip) + int(so) * 0.25 + int(sv) * 2
        except Exception:
            score = 10.0
        return " · ".join(bits), score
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
    try:
        score = int(gp) + int(hr) * 3
    except Exception:
        score = 10.0
    return " · ".join(bits), score


# ---------------------------------------------------------------------------
# 1. ST. LOUIS CARDINALS (MLB Stats API: MLB + MiLB + LMB + Winter + Ind)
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
        for yr, pids in ex.map(fetch_stl_season, range(2005, now_year + 1)):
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

    # Tier 1: All other 29 MLB 40-man rosters (strict precedence over winter ball)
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
                            "league": "MLB",
                            "sportId": 1,
                            "jersey": str(r.get("jerseyNumber") or ""),
                            "pos": (r.get("position") or {}).get("abbreviation") or "",
                            "freeAgent": False,
                            "lastClub": "",
                            "tierBonus": 140.0,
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

    # Tier 2: Verified active MLB Free Agents who played MLB in latest completed/active season.
    # Before Opening Day, MLB already returns a partial sports/1/players list for now_year
    # (omitting ~400 free agents) even though now_year has zero game stats yet.
    latest_mlb_yr = now_year
    try:
        probe = get_json(
            "https://statsapi.mlb.com/api/v1/stats?stats=season&group=hitting&season=%d&sportIds=1&limit=1"
            % now_year
        )
        has_cur_stats = bool(((probe.get("stats") or [{}])[0]).get("splits"))
        if not has_cur_stats:
            latest_mlb_yr = now_year - 1
    except Exception:
        latest_mlb_yr = now_year - 1

    all_season_map = {}
    for q_yr in sorted({latest_mlb_yr, now_year}):
        try:
            ppl = get_json(
                "https://statsapi.mlb.com/api/v1/sports/1/players?season=%d" % q_yr
            ).get("people") or []
            for p in ppl:
                if p.get("id") and p["id"] not in all_season_map:
                    all_season_map[p["id"]] = p
        except Exception:
            pass
    all_season_players = list(all_season_map.values())

    fa_candidates = []
    for p in all_season_players:
        pid = p.get("id")
        if pid in stl_hist and pid not in cur_stl and pid not in found and p.get("active") is True:
            ct_id = (p.get("currentTeam") or {}).get("id")
            fa_candidates.append((pid, p, ct_id))

    def verify_fa(item):
        pid, p, ct_id = item
        try:
            tx = get_json(
                "https://statsapi.mlb.com/api/v1/transactions?playerId=%d&startDate=%d-09-01&endDate=%d-12-31"
                % (pid, latest_mlb_yr, now_year)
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
                    return {
                        "pid": pid,
                        "name": p.get("fullName") or "",
                        "teamId": None,
                        "teamName": "Free Agent",
                        "teamAbbr": "FA",
                        "league": "MLB",
                        "sportId": 1,
                        "jersey": str(p.get("primaryNumber") or ""),
                        "pos": (p.get("primaryPosition") or {}).get("abbreviation") or "",
                        "freeAgent": True,
                        "lastClub": last_club,
                        "tierBonus": 90.0,
                    }
            if ct_id and ct_id != 138 and ct_id in team_by_id:
                last_club = team_by_id[ct_id].get("name") or ""
                return {
                    "pid": pid,
                    "name": p.get("fullName") or "",
                    "teamId": None,
                    "teamName": "Free Agent",
                    "teamAbbr": "FA",
                    "league": "MLB",
                    "sportId": 1,
                    "jersey": str(p.get("primaryNumber") or ""),
                    "pos": (p.get("primaryPosition") or {}).get("abbreviation") or "",
                    "freeAgent": True,
                    "lastClub": last_club,
                    "tierBonus": 90.0,
                }
        except Exception:
            pass
        return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(verify_fa, fa_candidates):
            if res:
                found[res["pid"]] = res

    # Tier 3: Other MLB orgs' MiLB (AAA/AA/A+/A/Rk) + Mexican/Winter/Ind active players
    rem_pids = sorted(pid for pid in stl_hist if pid not in cur_stl and pid not in found)
    extra_candidates = []
    extra_team_ids = set()
    for i in range(0, len(rem_pids), 80):
        chunk = ",".join(str(x) for x in rem_pids[i : i + 80])
        try:
            res = get_json(
                "https://statsapi.mlb.com/api/v1/people?personIds=%s&hydrate=currentTeam" % chunk
            )
            for p in res.get("people") or []:
                if p.get("active") is True:
                    ct = p.get("currentTeam") or {}
                    tid = ct.get("id")
                    if tid and tid != 138:
                        extra_candidates.append((p["id"], p, tid))
                        extra_team_ids.add(tid)
        except Exception:
            pass

    extra_team_map = {}
    tids_list = sorted(extra_team_ids)
    for i in range(0, len(tids_list), 40):
        chunk = ",".join(str(x) for x in tids_list[i : i + 40])
        try:
            res = get_json("https://statsapi.mlb.com/api/v1/teams?teamIds=%s" % chunk)
            for t in res.get("teams") or []:
                extra_team_map[t["id"]] = t
        except Exception:
            pass

    def verify_extra_cardinal(item):
        pid, p, tid = item
        t = extra_team_map.get(tid) or {}
        if not t:
            return None
        # Exclude anyone still in St. Louis Cardinals minor league organization
        if t.get("id") == 138 or t.get("parentOrgId") == 138:
            return None
        sp_obj = t.get("sport") or {}
        sp_id = sp_obj.get("id") or 1
        sp_name = sp_obj.get("name") or ""
        lg_name = (t.get("league") or {}).get("name") or ""
        parent_id = t.get("parentOrgId")
        parent_abbr = (team_by_id.get(parent_id) or {}).get("abbreviation") or ""
        pos = (p.get("primaryPosition") or {}).get("abbreviation") or ""
        is_pitcher = pos in ("P", "SP", "RP", "TWP")

        # Strictly verify the player actually played in latest_mlb_yr (or is on an affiliated MiLB roster with 2025-26 activity)
        stat_line = ""
        stat_score = 0.0
        stat_yr = str(latest_mlb_yr)
        played_recent = False
        check_sports = [sp_id]
        if sp_id != 1:
            check_sports.append(1)
        if sp_id not in (11, 1) and parent_id in team_by_id:
            check_sports.append(11)

        for check_sid in check_sports:
            try:
                st = get_json(
                    "https://statsapi.mlb.com/api/v1/people/%d/stats?stats=yearByYear&group=hitting,pitching&sportId=%d"
                    % (pid, check_sid)
                )
                for sg in st.get("stats") or []:
                    gname = ((sg.get("group") or {}).get("displayName") or "").lower()
                    if (is_pitcher and gname != "pitching") or (not is_pitcher and gname != "hitting"):
                        continue
                    splits = sg.get("splits") or []
                    cur_splits = [sp for sp in splits if str(sp.get("season")) == str(latest_mlb_yr)]
                    prev_splits = [sp for sp in splits if str(sp.get("season")) == str(latest_mlb_yr - 1)]
                    if cur_splits:
                        played_recent = True
                        tot = next((sp for sp in cur_splits if not sp.get("team")), cur_splits[-1])
                        if not stat_line:
                            stat_line, stat_score = format_mlb_stat_split(tot.get("stat") or {}, is_pitcher)
                            stat_yr = str(latest_mlb_yr)
                    elif prev_splits and parent_id in team_by_id:
                        # Affiliated MiLB player who may have been injured in latest_mlb_yr
                        played_recent = True
                        tot = next((sp for sp in prev_splits if not sp.get("team")), prev_splits[-1])
                        if not stat_line:
                            stat_line, stat_score = format_mlb_stat_split(tot.get("stat") or {}, is_pitcher)
                            stat_yr = str(latest_mlb_yr - 1)
            except Exception:
                continue
            if played_recent and stat_line:
                break

        if not played_recent:
            return None

        league_lbl = short_baseball_league(sp_name, lg_name, parent_abbr)
        tier_bonus = 55.0 if parent_id in team_by_id else 25.0
        return {
            "pid": pid,
            "name": p.get("fullName") or "",
            "teamId": tid,
            "teamName": t.get("name") or "",
            "teamAbbr": t.get("abbreviation") or parent_abbr or league_lbl[:4].upper(),
            "league": league_lbl,
            "sportId": sp_id,
            "jersey": str(p.get("primaryNumber") or ""),
            "pos": pos,
            "freeAgent": False,
            "lastClub": "",
            "tierBonus": tier_bonus,
            "preStatLine": stat_line,
            "preStatScore": stat_score,
            "preStatYr": stat_yr,
        }

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(verify_extra_cardinal, extra_candidates):
            if res:
                found[res["pid"]] = res

    # Batch hydrate all found players for bio + MLB latest season stats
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
        stat_line = info.get("preStatLine") or ""
        sort_score = float(info.get("preStatScore") or 0.0)
        stat_yr = info.get("preStatYr") or str(latest_mlb_yr)

        if info.get("sportId") == 1 or not stat_line:
            for st_grp in p.get("stats") or []:
                grp_name = ((st_grp.get("group") or {}).get("displayName") or "").lower()
                splits = st_grp.get("splits") or []
                if not splits:
                    continue
                if (is_pitcher and grp_name == "pitching") or (not is_pitcher and grp_name == "hitting"):
                    tot = next((sp for sp in splits if not sp.get("team")), splits[-1])
                    sl, sc = format_mlb_stat_split(tot.get("stat") or {}, is_pitcher)
                    if sl:
                        stat_line = sl
                        sort_score = sc
                        stat_yr = str(latest_mlb_yr)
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
                "currentLeague": info.get("league") or "MLB",
                "freeAgent": bool(info.get("freeAgent")),
                "lastClub": info.get("lastClub") or "",
                "position": pos,
                "jersey": info["jersey"] or str(p.get("primaryNumber") or ""),
                "age": age,
                "statSeason": stat_yr,
                "statLine": stat_line,
                "profileUrl": "https://www.mlb.com/player/%d" % pid,
                "sortScore": round(sort_score + info.get("tierBonus", 0.0) + len(stl_yrs) * 20, 1),
            }
        )

    # Tier 4: Former Cardinals active in NPB (live npb.jp roster scrape + confirmed offseason signings)
    # and KBO (confirmed alumni hydrated live from eng.koreabaseball.com + www.koreabaseball.com).
    npb_teams = [
        ("t", "Hanshin Tigers", "HAN"),
        ("db", "DeNA BayStars", "DB"),
        ("g", "Yomiuri Giants", "YOM"),
        ("d", "Chunichi Dragons", "CHU"),
        ("c", "Hiroshima Carp", "CAR"),
        ("s", "Yakult Swallows", "YAK"),
        ("h", "SoftBank Hawks", "SBH"),
        ("f", "Nippon-Ham Fighters", "NHF"),
        ("b", "Orix Buffaloes", "ORX"),
        ("l", "Seibu Lions", "SEI"),
        ("m", "Lotte Marines", "LOT"),
        ("e", "Rakuten Eagles", "RAK"),
    ]

    def _http_text(url, timeout=15):
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read().decode("utf-8", "ignore")

    def _strip_html(s):
        return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()

    def _parse_npb_player(npb_id, is_pitcher):
        url = "https://npb.jp/bis/eng/players/%s.html" % npb_id
        jersey, stat_yr, stat_line, stat_score = "", str(now_year), "", 0.0
        try:
            h = _http_text(url)
            txt = _strip_html(re.sub(r"<script.*?</script>|<style.*?</style>", "", h, flags=re.S))
            jm = re.search(r"season\s+(\d{1,3})\s+[A-Z]", txt)
            if jm:
                jersey = jm.group(1)
            for tbl in re.findall(r"<table[^>]*>(.*?)</table>", h, re.S):
                rows = [
                    [_strip_html(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
                    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S)
                ]
                if not rows:
                    continue
                hdr = [c.upper() for c in rows[0]]
                yr_rows = [r for r in rows[1:] if r and re.match(r"^20\d{2}$", r[0])]
                if not yr_rows:
                    continue
                last = yr_rows[-1]
                rmap = dict(zip(hdr, last))
                if not is_pitcher and "AVG" in rmap and "RBI" in rmap:
                    stat_yr = rmap["YEAR"]
                    avg = rmap.get("AVG", "")
                    hr = rmap.get("HR", "0")
                    rbi = rmap.get("RBI", "0")
                    obp = rmap.get("OBP")
                    slg = rmap.get("SLG")
                    gp = rmap.get("G", "0")
                    bits = []
                    if avg:
                        bits.append("%s AVG" % avg)
                    bits.append("%s HR" % hr)
                    bits.append("%s RBI" % rbi)
                    if obp and slg:
                        try:
                            ops = float(obp) + float(slg)
                            bits.append(("%.3f OPS" % ops).lstrip("0") if ops < 1 else "%.3f OPS" % ops)
                        except Exception:
                            pass
                    stat_line = " · ".join(bits)
                    try:
                        stat_score = int(gp) + int(hr) * 3
                    except Exception:
                        stat_score = 10.0
                    break
                if is_pitcher and "ERA" in rmap and "SO" in rmap:
                    stat_yr = rmap["YEAR"]
                    era = rmap.get("ERA", "")
                    w = rmap.get("W", "0")
                    l = rmap.get("L", "0")
                    sv = rmap.get("SV", "0")
                    ip = rmap.get("IP", "0")
                    so = rmap.get("SO", "0")
                    bits = ["%s ERA" % era] if era else []
                    bits.append("%s–%s" % (w, l))
                    try:
                        if int(sv) >= 5:
                            bits.append("%s SV" % sv)
                    except Exception:
                        pass
                    bits.append("%s IP" % ip)
                    bits.append("%s K" % so)
                    stat_line = " · ".join(bits)
                    try:
                        stat_score = float(ip.split()[0]) + int(so) * 0.25
                    except Exception:
                        stat_score = 10.0
                    break
        except Exception:
            pass
        return jersey, stat_yr, stat_line, stat_score, url

    def _parse_kbo_player(kbo_id, is_pitcher):
        kind_en = "PlayerInfoPitcher" if is_pitcher else "PlayerInfoHitter"
        kind_ko = "PitcherDetail" if is_pitcher else "HitterDetail"
        url_en = "https://eng.koreabaseball.com/Teams/%s/Summary.aspx?pcode=%s" % (kind_en, kbo_id)
        url_ko = "https://www.koreabaseball.com/Record/Player/%s/Basic.aspx?playerId=%s" % (kind_ko, kbo_id)
        jersey, stat_yr, stat_line, stat_score = "", str(now_year), "", 0.0
        try:
            hk = _http_text(url_ko)
            tk = _strip_html(re.sub(r"<script.*?</script>|<style.*?</style>", "", hk, flags=re.S))
            jm = re.search(r"No\.\s*(\d{1,3})", tk)
            if jm:
                jersey = jm.group(1)
        except Exception:
            pass
        try:
            he = _http_text(url_en)
            tables = []
            for tbl in re.findall(r"<table[^>]*>(.*?)</table>", he, re.S):
                rows = [
                    [_strip_html(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
                    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S)
                ]
                if rows:
                    tables.append(rows)
            if is_pitcher:
                cur_era = cur_g = cur_w = cur_l = cur_sv = cur_ip = cur_so = ""
                for rows in tables:
                    hdr = [c.upper() for c in rows[0]]
                    if len(rows) >= 2 and "YEAR" not in hdr and "ERA" in hdr and "IP" in hdr and "TEAM" in hdr:
                        rmap = dict(zip(hdr, rows[1]))
                        cur_era = rmap.get("ERA", "")
                        cur_g = rmap.get("G", "")
                        cur_w = rmap.get("W", "0")
                        cur_l = rmap.get("L", "0")
                        cur_sv = rmap.get("SV", "0")
                        cur_ip = rmap.get("IP", "0")
                    elif len(rows) >= 2 and "YEAR" not in hdr and "SO" in hdr and "WHIP" in hdr:
                        rmap = dict(zip(hdr, rows[1]))
                        cur_so = rmap.get("SO", "0")
                if cur_era and cur_era not in ("-", ""):
                    bits = ["%s ERA" % cur_era, "%s–%s" % (cur_w, cur_l)]
                    try:
                        if int(cur_sv) >= 5:
                            bits.append("%s SV" % cur_sv)
                    except Exception:
                        pass
                    bits.append("%s IP" % cur_ip)
                    bits.append("%s K" % cur_so)
                    stat_line = " · ".join(bits)
                    stat_yr = str(now_year)
                    try:
                        stat_score = float(str(cur_ip).split()[0]) + int(cur_so) * 0.25
                    except Exception:
                        stat_score = 10.0
                else:
                    # Fallback to latest career season row (e.g., player missed current year with injury)
                    for rows in tables:
                        hdr = [c.upper() for c in rows[0]]
                        if "YEAR" in hdr and "ERA" in hdr and "IP" in hdr:
                            yr_rows = [r for r in rows[1:] if r and re.match(r"^20\d{2}$", r[0])]
                            if yr_rows:
                                rmap = dict(zip(hdr, yr_rows[-1]))
                                stat_yr = rmap["YEAR"]
                                raw_ip = rmap.get("IP", "0")
                                try:
                                    # KBO career summary table stores IP as outs recorded
                                    outs = int(raw_ip)
                                    ip_s = "%d.%d" % (outs // 3, outs % 3)
                                except Exception:
                                    ip_s = raw_ip
                                stat_line = "%s ERA · %s–%s · %s IP · %s K" % (
                                    rmap.get("ERA", ""), rmap.get("W", "0"), rmap.get("L", "0"), ip_s, rmap.get("K", "0")
                                )
                                try:
                                    stat_score = float(ip_s) + int(rmap.get("K", "0")) * 0.25
                                except Exception:
                                    stat_score = 10.0
                            break
            else:
                h_map = {}
                for rows in tables:
                    hdr = [c.upper() for c in rows[0]]
                    if len(rows) >= 2 and "YEAR" not in hdr and "AVG" in hdr and "HR" in hdr and "RBI" in hdr and "TEAM" in hdr:
                        h_map.update(dict(zip(hdr, rows[1])))
                    elif len(rows) >= 2 and "YEAR" not in hdr and "OPS" in hdr and "SLG" in hdr:
                        h_map.update(dict(zip(hdr, rows[1])))
                avg = h_map.get("AVG", "")
                if avg and avg not in ("-", ""):
                    if avg.startswith("0."):
                        avg = avg[1:]
                    hr = h_map.get("HR", "0")
                    rbi = h_map.get("RBI", "0")
                    ops = h_map.get("OPS", "")
                    gp = h_map.get("G", "0")
                    bits = ["%s AVG" % avg, "%s HR" % hr, "%s RBI" % rbi]
                    if ops:
                        bits.append("%s OPS" % ops)
                    stat_line = " · ".join(bits)
                    stat_yr = str(now_year)
                    try:
                        stat_score = int(gp) + int(hr) * 3
                    except Exception:
                        stat_score = 10.0
        except Exception:
            pass
        return jersey, stat_yr, stat_line, stat_score, url_en

    # Map normalized Cardinals names -> MLB person_id (2005-2026 fullSeason)
    stl_name_to_pid = {}
    if stl_hist:
        all_stl_pids = sorted(stl_hist.keys())
        for i in range(0, len(all_stl_pids), 80):
            chunk = ",".join(str(x) for x in all_stl_pids[i : i + 80])
            try:
                res = get_json("https://statsapi.mlb.com/api/v1/people?personIds=%s" % chunk)
                for p in res.get("people") or []:
                    nk = norm_name(p.get("fullName"))
                    if nk and p.get("id") not in cur_stl:
                        stl_name_to_pid[nk] = (p["id"], p)
            except Exception:
                pass

    asian_added_pids = set()

    def _fetch_npb_roster(item):
        code, tname, abbr = item
        try:
            h = _http_text("https://npb.jp/bis/eng/teams/rst_%s.html" % code)
            return code, tname, abbr, re.findall(r"/bis/eng/players/(\d+)\.html[^>]*>([^<]+)</a>", h)
        except Exception:
            return code, tname, abbr, []

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        npb_rosters = list(ex.map(_fetch_npb_roster, npb_teams))

    npb_added_count = 0
    for code, tname, abbr, roster_rows in npb_rosters:
        for npb_id, raw_name in roster_rows:
            if "," in raw_name:
                last, first = [x.strip() for x in raw_name.split(",", 1)]
                full = first + " " + last
            else:
                full = raw_name.strip()
            hit = stl_name_to_pid.get(norm_name(full))
            if not hit:
                continue
            pid, p = hit
            if pid in cur_stl or pid in asian_added_pids:
                continue
            # Do not clobber an active non-FA MLB 40-man player on name collision
            if any(pl["id"] == ("mlb-%d" % pid) and not pl.get("freeAgent") for pl in players):
                continue
            pos = (p.get("primaryPosition") or {}).get("abbreviation") or ""
            is_pitcher = pos in ("P", "SP", "RP", "TWP")
            jersey, stat_yr, stat_line, stat_score, prof_url = _parse_npb_player(npb_id, is_pitcher)
            stl_yrs = sorted(stl_hist.get(pid) or [])
            age = p.get("currentAge") or calc_age(p.get("birthDate") or "")
            headshot = (
                "https://img.mlbstatic.com/mlb-photos/image/upload/"
                "d_people:generic:headshot:67:current.png/w_213,q_auto:best/v1/people/%d/headshot/67/current"
                % pid
            )
            # Drop any stale MLB Free Agent row for the same player
            players = [pl for pl in players if pl["id"] != ("mlb-%d" % pid)]
            asian_added_pids.add(pid)
            npb_added_count += 1
            players.append(
                {
                    "id": "npb-%d" % pid,
                    "name": p.get("fullName") or full,
                    "initials": initials_for(p.get("fullName") or full),
                    "headshot": headshot,
                    "formerTeamKey": "cardinals",
                    "formerTeam": "St. Louis Cardinals",
                    "formerTeamShort": "Cardinals",
                    "formerLeague": "MLB",
                    "teamClass": "team-cardinals",
                    "stlTenure": fmt_year_span(stl_yrs),
                    "stlLastYear": stl_yrs[-1] if stl_yrs else 0,
                    "stlSeasons": len(stl_yrs),
                    "currentTeam": tname,
                    "currentTeamAbbr": abbr,
                    "currentLeague": "NPB",
                    "freeAgent": False,
                    "lastClub": "",
                    "position": pos,
                    "jersey": jersey,
                    "age": age,
                    "statSeason": stat_yr,
                    "statLine": stat_line,
                    "profileUrl": prof_url,
                    "sortScore": round(stat_score + 75.0 + len(stl_yrs) * 20, 1),
                }
            )

    # Direct KBO English player directory auto-scanner (all 10 teams via ASP.NET PlayerSearch.aspx)
    kbo_teams = [
        ("SS", "Samsung Lions", "SAM"),
        ("KT", "KT Wiz", "KT"),
        ("HT", "Kia Tigers", "KIA"),
        ("LG", "LG Twins", "LG"),
        ("OB", "Doosan Bears", "DOO"),
        ("SK", "SSG Landers", "SSG"),
        ("LT", "Lotte Giants", "LOT"),
        ("NC", "NC Dinos", "NC"),
        ("HH", "Hanwha Eagles", "HAN"),
        ("WO", "Kiwoom Heroes", "KIW"),
    ]

    def _scan_kbo_rosters():
        search_url = "https://eng.koreabaseball.com/Teams/PlayerSearch.aspx"
        try:
            init_html = _http_text(search_url, timeout=18)
        except Exception:
            return []

        def _extract_hidden(field_name):
            m = re.search(
                r'name="%s"[^>]*value="([^"]*)"' % re.escape(field_name),
                init_html,
            )
            return html.unescape(m.group(1)) if m else ""

        vs = _extract_hidden("__VIEWSTATE")
        vsg = _extract_hidden("__VIEWSTATEGENERATOR")
        ev = _extract_hidden("__EVENTVALIDATION")
        if not vs or not ev:
            return []

        prefix = "ctl00$ctl00$ctl00$ctl00$cphContainer$cphContainer$cphContent$cphContent$"
        row_pat = re.compile(
            r"PlayerInfo(Hitter|Pitcher)/Summary\.aspx\?pcode=(\d+)[^>]*>([^<]+)<"
        )

        def _fetch_kbo_team(item):
            code, tname, abbr = item
            payload = urllib.parse.urlencode(
                {
                    "__EVENTTARGET": prefix + "lbtnSearch",
                    "__EVENTARGUMENT": "",
                    "__VIEWSTATE": vs,
                    "__VIEWSTATEGENERATOR": vsg,
                    "__EVENTVALIDATION": ev,
                    prefix + "hfTeam": code,
                    prefix + "hfPosition": "",
                }
            ).encode("utf-8")
            hdrs = dict(UA)
            hdrs.update(
                {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Referer": search_url,
                }
            )
            try:
                req = urllib.request.Request(search_url, data=payload, headers=hdrs, method="POST")
                with urllib.request.urlopen(req, timeout=18) as resp:
                    body = resp.read().decode("utf-8", "ignore")
                return code, tname, abbr, row_pat.findall(body)
            except Exception:
                return code, tname, abbr, []

        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
            return list(ex.map(_fetch_kbo_team, kbo_teams))

    kbo_added_count = 0
    for code, tname, abbr, roster_rows in _scan_kbo_rosters():
        for kind, pcode, raw_name in roster_rows:
            cleaned = html.unescape(raw_name).strip()
            parts = cleaned.split()
            candidates = []
            if len(parts) >= 2:
                # KBO English directory lists names as "LAST First" (e.g., "DEAN Austin", "KIM Kwang Hyun")
                candidates.append(" ".join(parts[1:] + [parts[0]]))
                candidates.append(" ".join(parts[-1:] + parts[:-1]))
            candidates.append(cleaned)
            hit = None
            full = cleaned
            for cand in candidates:
                h = stl_name_to_pid.get(norm_name(cand))
                if h:
                    hit = h
                    full = cand
                    break
            if not hit:
                continue
            pid, p = hit
            if pid in cur_stl or pid in asian_added_pids:
                continue
            # Do not clobber an active non-FA MLB 40-man player on name collision
            if any(pl["id"] == ("mlb-%d" % pid) and not pl.get("freeAgent") for pl in players):
                continue
            is_kbo_pitcher = kind == "Pitcher"
            pos = (p.get("primaryPosition") or {}).get("abbreviation") or ("P" if is_kbo_pitcher else "")
            jersey, stat_yr, stat_line, stat_score, prof_url = _parse_kbo_player(pcode, is_kbo_pitcher)
            stl_yrs = sorted(stl_hist.get(pid) or [])
            age = p.get("currentAge") or calc_age(p.get("birthDate") or "")
            headshot = (
                "https://img.mlbstatic.com/mlb-photos/image/upload/"
                "d_people:generic:headshot:67:current.png/w_213,q_auto:best/v1/people/%d/headshot/67/current"
                % pid
            )
            # Drop any stale MLB Free Agent row for the same player
            players = [pl for pl in players if pl["id"] != ("mlb-%d" % pid)]
            asian_added_pids.add(pid)
            kbo_added_count += 1
            players.append(
                {
                    "id": "kbo-%d" % pid,
                    "name": p.get("fullName") or full,
                    "initials": initials_for(p.get("fullName") or full),
                    "headshot": headshot,
                    "formerTeamKey": "cardinals",
                    "formerTeam": "St. Louis Cardinals",
                    "formerTeamShort": "Cardinals",
                    "formerLeague": "MLB",
                    "teamClass": "team-cardinals",
                    "stlTenure": fmt_year_span(stl_yrs),
                    "stlLastYear": stl_yrs[-1] if stl_yrs else 0,
                    "stlSeasons": len(stl_yrs),
                    "currentTeam": tname,
                    "currentTeamAbbr": abbr,
                    "currentLeague": "KBO",
                    "freeAgent": False,
                    "lastClub": "",
                    "position": pos,
                    "jersey": jersey,
                    "age": age,
                    "statSeason": stat_yr,
                    "statLine": stat_line,
                    "profileUrl": prof_url,
                    "sortScore": round(stat_score + 75.0 + len(stl_yrs) * 20, 1),
                }
            )

    # Fallback overrides for offseason KBO/NPB signings not yet published on official league rosters
    asian_overrides = [
        {"pid": 664942, "league": "KBO", "team": "Kia Tigers", "abbr": "KIA", "kboId": "54640", "pos": "P"},
        {"pid": 621573, "league": "KBO", "team": "LG Twins", "abbr": "LG", "kboId": "53123", "pos": "LF"},
        {"pid": 547942, "league": "KBO", "team": "SSG Landers", "abbr": "SSG", "kboId": "77829", "pos": "P"},
        {"pid": 663765, "league": "KBO", "team": "NC Dinos", "abbr": "NC", "pos": "P"},
        {"pid": 694363, "league": "NPB", "team": "Tokyo Yakult Swallows", "abbr": "YAK", "pos": "P"},
        {"pid": 676369, "league": "NPB", "team": "Yokohama DeNA BayStars", "abbr": "DB", "pos": "LF"},
    ]
    for ov in asian_overrides:
        pid = ov["pid"]
        if pid in cur_stl or pid in asian_added_pids:
            continue
        p = {}
        try:
            res = get_json("https://statsapi.mlb.com/api/v1/people?personIds=%d&hydrate=stats(group=[hitting,pitching],type=[season],season=%d)" % (pid, latest_mlb_yr))
            p = (res.get("people") or [{}])[0]
        except Exception:
            pass
        name = p.get("fullName") or ""
        if not name:
            continue
        pos = ov.get("pos") or (p.get("primaryPosition") or {}).get("abbreviation") or ""
        is_pitcher = pos in ("P", "SP", "RP", "TWP")
        stl_yrs = sorted(stl_hist.get(pid) or [])
        age = p.get("currentAge") or calc_age(p.get("birthDate") or "")
        jersey, stat_yr, stat_line, stat_score, prof_url = "", str(now_year), "", 0.0, "https://www.mlb.com/player/%d" % pid
        if ov["league"] == "KBO" and ov.get("kboId"):
            jersey, stat_yr, stat_line, stat_score, prof_url = _parse_kbo_player(ov["kboId"], is_pitcher)
        else:
            # Offseason NPB/KBO signing not yet on league roster: keep latest MLB line
            for st_grp in p.get("stats") or []:
                grp_name = ((st_grp.get("group") or {}).get("displayName") or "").lower()
                splits = st_grp.get("splits") or []
                if splits and ((is_pitcher and grp_name == "pitching") or (not is_pitcher and grp_name == "hitting")):
                    tot = next((sp for sp in splits if not sp.get("team")), splits[-1])
                    stat_line, stat_score = format_mlb_stat_split(tot.get("stat") or {}, is_pitcher)
                    stat_yr = str(latest_mlb_yr)
                    break
        headshot = (
            "https://img.mlbstatic.com/mlb-photos/image/upload/"
            "d_people:generic:headshot:67:current.png/w_213,q_auto:best/v1/people/%d/headshot/67/current"
            % pid
        )
        # Drop any stale MLB Free Agent row for the same player (e.g. Jared Shuster)
        players = [pl for pl in players if pl["id"] != ("mlb-%d" % pid)]
        asian_added_pids.add(pid)
        players.append(
            {
                "id": "%s-%d" % (ov["league"].lower(), pid),
                "name": name,
                "initials": initials_for(name),
                "headshot": headshot,
                "formerTeamKey": "cardinals",
                "formerTeam": "St. Louis Cardinals",
                "formerTeamShort": "Cardinals",
                "formerLeague": "MLB",
                "teamClass": "team-cardinals",
                "stlTenure": fmt_year_span(stl_yrs),
                "stlLastYear": stl_yrs[-1] if stl_yrs else 0,
                "stlSeasons": len(stl_yrs),
                "currentTeam": ov["team"],
                "currentTeamAbbr": ov["abbr"],
                "currentLeague": ov["league"],
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": jersey,
                "age": age,
                "statSeason": stat_yr,
                "statLine": stat_line,
                "profileUrl": prof_url,
                "sortScore": round(stat_score + 75.0 + len(stl_yrs) * 20, 1),
            }
        )

    # MLB Trade Rumors RSS matcher: auto-catch NPB/KBO signings & retirements for current Free Agents
    mlbtr_club_aliases = [
        # NPB (longest aliases first so full names match cleanly)
        ("yokohama dena baystars", "NPB", "Yokohama DeNA BayStars", "DB"),
        ("yokohama baystars", "NPB", "Yokohama DeNA BayStars", "DB"),
        ("dena baystars", "NPB", "Yokohama DeNA BayStars", "DB"),
        ("hanshin tigers", "NPB", "Hanshin Tigers", "HAN"),
        ("yomiuri giants", "NPB", "Yomiuri Giants", "YOM"),
        ("chunichi dragons", "NPB", "Chunichi Dragons", "CHU"),
        ("hiroshima toyo carp", "NPB", "Hiroshima Carp", "CAR"),
        ("hiroshima carp", "NPB", "Hiroshima Carp", "CAR"),
        ("tokyo yakult swallows", "NPB", "Tokyo Yakult Swallows", "YAK"),
        ("yakult swallows", "NPB", "Tokyo Yakult Swallows", "YAK"),
        ("fukuoka softbank hawks", "NPB", "SoftBank Hawks", "SBH"),
        ("softbank hawks", "NPB", "SoftBank Hawks", "SBH"),
        ("hokkaido nippon-ham fighters", "NPB", "Nippon-Ham Fighters", "NHF"),
        ("nippon-ham fighters", "NPB", "Nippon-Ham Fighters", "NHF"),
        ("orix buffaloes", "NPB", "Orix Buffaloes", "ORX"),
        ("saitama seibu lions", "NPB", "Seibu Lions", "SEI"),
        ("seibu lions", "NPB", "Seibu Lions", "SEI"),
        ("chiba lotte marines", "NPB", "Lotte Marines", "LOT"),
        ("lotte marines", "NPB", "Lotte Marines", "LOT"),
        ("tohoku rakuten golden eagles", "NPB", "Rakuten Eagles", "RAK"),
        ("rakuten golden eagles", "NPB", "Rakuten Eagles", "RAK"),
        ("rakuten eagles", "NPB", "Rakuten Eagles", "RAK"),
        # KBO
        ("samsung lions", "KBO", "Samsung Lions", "SAM"),
        ("kt wiz", "KBO", "KT Wiz", "KT"),
        ("kia tigers", "KBO", "Kia Tigers", "KIA"),
        ("lg twins", "KBO", "LG Twins", "LG"),
        ("doosan bears", "KBO", "Doosan Bears", "DOO"),
        ("ssg landers", "KBO", "SSG Landers", "SSG"),
        ("lotte giants", "KBO", "Lotte Giants", "LOT"),
        ("nc dinos", "KBO", "NC Dinos", "NC"),
        ("hanwha eagles", "KBO", "Hanwha Eagles", "HAN"),
        ("kiwoom heroes", "KBO", "Kiwoom Heroes", "KIW"),
    ]
    speculative_pat = re.compile(
        r"\b(?:reportedly interested|rumor|linked to|considering|in talks|eyeing|targeting|"
        r"could sign|might sign|may sign|could retire|might retire|may retire|expected to consider)\b"
    )
    sign_verb_pat = (
        r"(?:signs|re-signs|to sign|agrees to|finalizes|inks)"
        r"(?:\s+(?:a\s+)?(?:one|two|three|four|1|2|3|4)-year|\s+(?:a\s+)?minor league|\s+(?:a\s+)?major league|\s+(?:a\s+)?free agent)?"
        r"(?:\s+(?:deal|contract|terms))?"
    )

    def _apply_mlbtr_headlines(items, player_rows):
        fa_by_norm = {}
        for pl in player_rows:
            if pl["id"].startswith("mlb-") and pl.get("freeAgent"):
                nk = norm_name(pl.get("name"))
                if nk:
                    fa_by_norm[nk] = pl
        if not fa_by_norm:
            return player_rows, 0, 0

        signed_ids = set()
        retired_ids = set()
        for title, pub_year in items:
            nt = norm_name(html.unescape(title or ""))
            if not nt or speculative_pat.search(nt):
                continue

            for nk, pl in fa_by_norm.items():
                pid_key = pl["id"]
                if pid_key in signed_ids or pid_key in retired_ids:
                    continue
                if pub_year and pub_year < int(pl.get("stlLastYear") or 0):
                    continue
                name_pat = r"(?<!\w)%s(?!\w)" % re.escape(nk)
                if not re.search(name_pat, nt):
                    continue

                # 1. Unambiguous start-of-headline retirement
                if re.match(
                    r"^%s\s+(?:officially\s+)?(?:retires|announces retirement|to retire|is retiring|calling it a career)\b"
                    % name_pat,
                    nt,
                ) and not re.search(r"\b(?:coach|manager|front office|broadcast)\b", nt):
                    retired_ids.add(pid_key)
                    continue

                # 2. Unambiguous NPB/KBO signing ("Player signs with Club" or "Club signs Player")
                for alias, league, canon_team, abbr in mlbtr_club_aliases:
                    alias_pat = r"(?<!\w)%s(?!\w)" % re.escape(alias)
                    if not re.search(alias_pat, nt):
                        continue
                    p_first = re.search(
                        r"%s\s+%s(?:\s+with|\s+to)?\s+(?:the\s+|japan(?:'s|s)\s+|korea(?:'s|s)\s+|npb(?:'s|s)\s+|kbo(?:'s|s)\s+)?%s"
                        % (name_pat, sign_verb_pat, alias_pat),
                        nt,
                    )
                    c_first = re.search(
                        r"%s\s+(?:sign|re-sign|to sign|agree to (?:a )?(?:deal|contract|terms) with|finalize (?:a )?(?:deal|contract) with|ink)\s+(?:free agent\s+|former\s+cardinals?\s+|rhp\s+|lhp\s+|of\s+|inf\s+|c\s+)?%s"
                        % (alias_pat, name_pat),
                        nt,
                    )
                    if p_first or c_first:
                        pid_num = pid_key.split("-", 1)[1]
                        pl["id"] = "%s-%s" % (league.lower(), pid_num)
                        pl["currentLeague"] = league
                        pl["currentTeam"] = canon_team
                        pl["currentTeamAbbr"] = abbr
                        pl["freeAgent"] = False
                        pl["lastClub"] = ""
                        pl["sortScore"] = round(max(0.0, float(pl.get("sortScore") or 0.0) - 15.0), 1)
                        signed_ids.add(pid_key)
                        break

        if retired_ids:
            player_rows = [pl for pl in player_rows if pl["id"] not in retired_ids]
        return player_rows, len(signed_ids), len(retired_ids)

    def _fetch_mlbtr_items():
        feeds = [
            "https://www.mlbtraderumors.com/feed",
            "https://www.mlbtraderumors.com/st-louis-cardinals/feed",
        ]
        seen = set()
        out = []
        for url in feeds:
            try:
                raw_xml = _http_text(url, timeout=12)
                root = ET.fromstring(raw_xml)
                for item in root.findall(".//item"):
                    title = (item.findtext("title") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    key = link or title
                    if not title or key in seen:
                        continue
                    seen.add(key)
                    ym = re.search(r"\b(20\d{2})\b", pub)
                    pub_yr = int(ym.group(1)) if ym else 0
                    out.append((title, pub_yr))
            except Exception:
                continue
        return out

    mlbtr_items = _fetch_mlbtr_items()
    players, mlbtr_signed, mlbtr_retired = _apply_mlbtr_headlines(mlbtr_items, players)

    print(
        "  Cardinals active alumni: %d (auto-scan: NPB=%d, KBO=%d, MLBTR +%d signed / -%d retired)"
        % (len(players), npb_added_count, kbo_added_count, mlbtr_signed, mlbtr_retired)
    )
    return players


# ---------------------------------------------------------------------------
# 2. ST. LOUIS BLUES (NHL Web API: NHL + IR + AHL + KHL + SHL + NL + Europe)
# ---------------------------------------------------------------------------
def build_blues():
    print("Fetching Blues alumni worldwide via NHL Web API...")
    st = get_json("https://api-web.nhle.com/v1/standings/now")
    team_info = {}
    for t in st.get("standings") or []:
        ab = (t.get("teamAbbrev") or {}).get("default")
        nm = (t.get("teamName") or {}).get("default")
        if ab:
            team_info[ab] = fix_mojibake(nm or ab)

    stl_seasons_all = get_json("https://api-web.nhle.com/v1/roster-season/STL") or []
    cur_season = max(stl_seasons_all) if stl_seasons_all else 20262027
    hist_seasons = [s for s in stl_seasons_all if s >= 20052006]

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

    # Current STL NHL roster (exclude)
    cur_stl = set()
    try:
        d = get_json("https://api-web.nhle.com/v1/roster/STL/current")
        for grp in ("forwards", "defensemen", "goalies"):
            for p in d.get(grp) or []:
                cur_stl.add(p["id"])
    except Exception:
        pass

    # Also build quick map of current other-31 NHL rosters for exact current NHL placement
    other_teams = sorted(ab for ab in team_info if ab != "STL")
    nhl_roster_team = {}

    def fetch_nhl_roster_ids(ab):
        out = []
        try:
            d = get_json("https://api-web.nhle.com/v1/roster/%s/current" % ab)
            for grp in ("forwards", "defensemen", "goalies"):
                for p in d.get(grp) or []:
                    out.append((p["id"], ab))
        except Exception:
            pass
        return out

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for rows in ex.map(fetch_nhl_roster_ids, other_teams):
            for pid, ab in rows:
                nhl_roster_team[pid] = ab

    # Auto-detect recently retired NHL players whose Web API landing may lag
    nhl_retired_names = fetch_espn_retired_names("hockey", "nhl", norm_name)
    if nhl_retired_names:
        print("  NHL retirement transaction scan: %d recent name(s)" % len(nhl_retired_names))

    # Query player/{pid}/landing for every departed former Blue (catches NHL, IR, AHL, KHL, SHL, Liiga, NL, DEL, Czechia, ECHL!)
    cand_pids = sorted(pid for pid in stl_hist if pid not in cur_stl)
    season_label = "%d–%02d" % (cur_season // 10000, (cur_season % 10000) % 100)
    league_display = {
        "NHL": "NHL",
        "AHL": "AHL",
        "KHL": "KHL",
        "SHL": "SHL",
        "Liiga": "Liiga",
        "NL": "Swiss NL",
        "DEL": "DEL",
        "Czechia": "Czech Extraliga",
        "Slovakia": "Slovak Extraliga",
        "ECHL": "ECHL",
        "HockeyAllsvenskan": "Allsvenskan",
        "Champions HL": "DEL / CHL",
    }

    def format_hockey_stats(s, is_goalie):
        if not s:
            return "", 0.0
        gp = int(s.get("gamesPlayed") or 0)
        if is_goalie:
            w = int(s.get("wins") or 0)
            l = int(s.get("losses") or 0)
            otl = int(s.get("otLosses") or s.get("overtimeLosses") or 0)
            sv = s.get("savePctg") if s.get("savePctg") is not None else s.get("savePercentage")
            gaa = s.get("goalsAgainstAvg") if s.get("goalsAgainstAvg") is not None else s.get("goalsAgainstAverage")
            bits = ["%d GP" % gp]
            if w or l or otl:
                bits.append("%d–%d–%d" % (w, l, otl))
            if sv is not None:
                bits.append(("%.3f" % float(sv)).lstrip("0") + " SV%")
            if gaa is not None:
                bits.append("%.2f GAA" % float(gaa))
            return " · ".join(bits), gp * 2.0 + w * 3.0
        g = int(s.get("goals") or 0)
        a = int(s.get("assists") or 0)
        pts = int(s.get("points") or (g + a))
        return "%d GP · %d G · %d A · %d PTS" % (gp, g, a, pts), pts * 2.5 + gp

    def check_blue_landing(pid):
        try:
            d = get_json("https://api-web.nhle.com/v1/player/%d/landing" % pid)
        except Exception:
            return None

        fn = fix_mojibake((d.get("firstName") or {}).get("default") or "")
        ln = fix_mojibake((d.get("lastName") or {}).get("default") or "")
        name = (fn + " " + ln).strip()
        if not name:
            return None
        if norm_name(name) in nhl_retired_names:
            return None

        pos = d.get("position") or ""
        is_goalie = pos == "G"
        cur_ab = d.get("currentTeamAbbrev") or nhl_roster_team.get(pid) or ""
        is_nhl_active = bool(d.get("isActive")) and bool(cur_ab)

        # Exclude anyone whose current NHL contract is STL (including Springfield Thunderbirds assignees!)
        if cur_ab == "STL":
            return None

        stot = d.get("seasonTotals") or []
        cur_entries = [
            s
            for s in stot
            if s.get("season") == cur_season
            and s.get("gameTypeId") == 2
            and int(s.get("gamesPlayed") or 0) > 0
        ]

        # Exclude Springfield Thunderbirds (Blues' AHL affiliate) if their latest/only team is Springfield
        non_stl_entries = [
            s
            for s in cur_entries
            if "st. louis blues" not in fix_mojibake((s.get("teamName") or {}).get("default") or "").lower()
            and "springfield thunderbirds" not in fix_mojibake((s.get("teamName") or {}).get("default") or "").lower()
        ]

        chosen = None
        league = ""
        team_name = ""
        team_abbr = ""
        tier_bonus = 0.0

        def combine_hockey_rows(rows):
            if not rows:
                return None
            if len(rows) == 1:
                return rows[0]
            base = dict(rows[-1])
            gp = sum(int(r.get("gamesPlayed") or 0) for r in rows)
            base["gamesPlayed"] = gp
            if is_goalie:
                w = sum(int(r.get("wins") or 0) for r in rows)
                l = sum(int(r.get("losses") or 0) for r in rows)
                otl = sum(int(r.get("otLosses") or r.get("overtimeLosses") or 0) for r in rows)
                ga = sum(int(r.get("goalsAgainst") or 0) for r in rows)
                sa = sum(int(r.get("shotsAgainst") or 0) for r in rows)
                base["wins"] = w
                base["losses"] = l
                base["otLosses"] = otl
                if sa > 0:
                    base["savePctg"] = (sa - ga) / float(sa)
                # Weighted GAA by GP if timeOnIce isn't parsed
                if gp > 0:
                    gaa_sum = sum(float(r.get("goalsAgainstAvg") or 0) * int(r.get("gamesPlayed") or 0) for r in rows)
                    base["goalsAgainstAvg"] = gaa_sum / float(gp)
            else:
                g = sum(int(r.get("goals") or 0) for r in rows)
                a = sum(int(r.get("assists") or 0) for r in rows)
                base["goals"] = g
                base["assists"] = a
                base["points"] = g + a
            return base

        # Priority 1: On another NHL team's active roster right now
        if pid in nhl_roster_team:
            ab = nhl_roster_team[pid]
            league = "NHL"
            team_name = team_info.get(ab, ab)
            team_abbr = ab
            all_nhl_cur = [s for s in cur_entries if s.get("leagueAbbrev") == "NHL"]
            nhl_cur = [s for s in non_stl_entries if s.get("leagueAbbrev") == "NHL"]
            if all_nhl_cur:
                chosen = combine_hockey_rows(all_nhl_cur)
            elif nhl_cur:
                chosen = combine_hockey_rows(nhl_cur)
            else:
                chosen = non_stl_entries[-1] if non_stl_entries else None
            tier_bonus = 160.0
        # Priority 2: Played 2026-27 games in NHL or any pro league worldwide
        elif non_stl_entries:
            nhl_cur = [s for s in non_stl_entries if s.get("leagueAbbrev") == "NHL"]
            ahl_cur = [s for s in non_stl_entries if s.get("leagueAbbrev") == "AHL"]
            # If they played AHL most recently (e.g. sent down) vs NHL, prefer last entry unless currently on NHL roster
            if nhl_cur and not ahl_cur:
                chosen = combine_hockey_rows([s for s in cur_entries if s.get("leagueAbbrev") == "NHL"] or nhl_cur)
            else:
                # Prefer domestic/league stats over Champions HL if both exist
                reg_lg = [s for s in non_stl_entries if s.get("leagueAbbrev") != "Champions HL"]
                chosen = reg_lg[-1] if reg_lg else non_stl_entries[-1]
            raw_lg = chosen.get("leagueAbbrev") or "Pro Hockey"
            league = league_display.get(raw_lg, raw_lg)
            team_name = fix_mojibake((chosen.get("teamName") or {}).get("default") or "")
            if raw_lg == "NHL" and cur_ab and cur_ab in team_info:
                team_name = team_info[cur_ab]
                team_abbr = cur_ab
                tier_bonus = 140.0
            else:
                team_abbr = (raw_lg if raw_lg != "Champions HL" else "CHL")[:4].upper()
                tier_bonus = 70.0 if raw_lg == "AHL" else 40.0
        # Priority 3: Active NHL contract on another team (IR / LTIR)
        elif is_nhl_active and cur_ab in team_info:
            league = "NHL"
            team_name = team_info[cur_ab]
            team_abbr = cur_ab
            tier_bonus = 120.0
        else:
            return None

        stat_line, stat_score = format_hockey_stats(chosen, is_goalie)
        if not stat_line and league == "NHL":
            stat_line = "NHL Active / IR"

        h = stl_hist[pid]
        stl_seasons = sorted(h["seasons"])
        headshot = d.get("headshot") or ("https://assets.nhle.com/mugs/nhl/latest/%d.png" % pid)
        jersey = str(d.get("sweaterNumber") or "")
        age = calc_age(d.get("birthDate"))

        return {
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
            "currentTeam": team_name,
            "currentTeamAbbr": team_abbr,
            "currentLeague": league,
            "freeAgent": False,
            "lastClub": "",
            "position": pos,
            "jersey": jersey,
            "age": age,
            "statSeason": season_label,
            "statLine": stat_line,
            "profileUrl": "https://www.nhl.com/player/%d" % pid,
            "sortScore": round(tier_bonus + stat_score + h["gp"] * 0.35, 1),
        }

    players = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        for res in ex.map(check_blue_landing, cand_pids):
            if res:
                players.append(res)

    print("  Blues active alumni worldwide: %d" % len(players))
    return players


# ---------------------------------------------------------------------------
# 3. ST. LOUIS CITY SC (ESPN MLS + Wikipedia Season Cross-Check + Global Soccer)
# ---------------------------------------------------------------------------
def build_city_sc(now_year):
    print("Fetching CITY SC alumni via ESPN Soccer API + Wikipedia cross-check...")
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
    cur_city_names = set()
    cur_city_id_by_name = {}
    try:
        d = get_json(
            "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams/21812/roster"
        )
        for p in d.get("athletes") or []:
            pid = str(p.get("id") or "")
            nm = p.get("displayName") or ""
            nk = norm_name(nm)
            if pid:
                cur_city.add(pid)
            if nk:
                cur_city_names.add(nk)
                cur_city_id_by_name[nk] = pid
    except Exception:
        pass

    def match_city_hist_id(raw_name):
        """Match a player name from official CITY SC news to an ESPN athlete ID."""
        nk = norm_name(raw_name)
        if not nk:
            return None
        if nk in cur_city_id_by_name:
            return cur_city_id_by_name[nk]
        toks = frozenset(nk.split())
        for pid, info in city_hist.items():
            hk = norm_name(info.get("name"))
            if hk == nk:
                return pid
        # Order-insensitive match handles e.g. 'Sangbin Jeong' vs 'Jeong Sang-Bin'
        joined = "".join(sorted(nk.split()))
        for pid, info in city_hist.items():
            hk = norm_name(info.get("name"))
            htoks = frozenset(hk.split())
            if toks and htoks and (toks == htoks or "".join(sorted(hk.split())) == joined):
                return pid
            # Handle compressed Korean/compound given names (e.g. 'sangbin jeong' vs 'jeong sang bin')
            if len(toks) >= 2 and len(htoks) >= 2 and nk.replace(" ", "") in (
                hk.replace(" ", ""),
                "".join(reversed(hk.split())),
            ):
                return pid
        return None

    def infer_soccer_league_from_text(text, club_name=""):
        cl = (club_name or "").lower()
        mls_clubs = (
            "san jose earthquakes", "la galaxy", "lafc", "los angeles fc", "d.c. united",
            "minnesota united", "charlotte fc", "philadelphia union", "sporting kansas city",
            "austin fc", "columbus crew", "fc cincinnati", "seattle sounders", "portland timbers",
            "real salt lake", "colorado rapids", "fc dallas", "houston dynamo", "nashville sc",
            "atlanta united", "orlando city", "inter miami", "new york city", "red bull new york",
            "new york red bulls", "new england revolution", "chicago fire", "toronto fc",
            "cf montreal", "vancouver whitecaps", "san diego fc",
        )
        if any(mc in cl for mc in mls_clubs):
            return "MLS"
        tl = (text or "").lower()
        league_patterns = [
            (r"campeonato brasileiro s[eé]rie a|brazilian s[eé]rie a|brasileir[aã]o", "Brazilian Série A"),
            (r"2\.\s*bundesliga", "2. Bundesliga"),
            (r"\bbundesliga\b", "Bundesliga"),
            (r"premier league", "Premier League"),
            (r"efl championship|english championship", "EFL Championship"),
            (r"laliga\s*2|segunda divisi[oó]n", "LALIGA 2"),
            (r"\blaliga\b", "LALIGA"),
            (r"ligue\s*1", "Ligue 1"),
            (r"ligue\s*2", "Ligue 2"),
            (r"serie a", "Serie A"),
            (r"eredivisie", "Eredivisie"),
            (r"allsvenskan", "Swedish Allsvenskan"),
            (r"superligaen|danish superliga", "Danish Superliga"),
            (r"eliteserien", "Eliteserien"),
            (r"austrian bundesliga", "Austrian Bundesliga"),
            (r"liga mx", "Liga MX"),
            (r"usl championship", "USL Championship"),
            (r"usl league one", "USL League One"),
            (r"mls next pro", "MLS NEXT Pro"),
            (r"major league soccer|\bmls\b", "MLS"),
        ]
        for pat, lbl in league_patterns:
            if re.search(pat, tl):
                return lbl
        return "Pro Soccer"

    def club_abbr_from_name(club_name):
        words = [w for w in re.split(r"\s+", re.sub(r"\b(?:FC|SC|CF|AC|CD|FK|IS|SV|TSG|IF|BK|RB)\b", "", club_name or "", flags=re.I).strip()) if w]
        if not words:
            words = re.split(r"\s+", (club_name or "CLB").strip())
        if len(words) == 1:
            return words[0][:3].upper()
        return "".join(w[0] for w in words[:3]).upper()

    def parse_name_list_clause(clause):
        cleaned = re.sub(r",\s*who\b.*$", "", clause or "", flags=re.I)
        cleaned = re.sub(r"\([^)]*\)", "", cleaned)
        parts = re.split(r",\s*|\s+and\s+", cleaned)
        out = []
        for p in parts:
            nm = re.sub(r"^(?:the|defender|midfielder|forward|goalkeeper|winger|striker|left back|right back|center back|captain)\s+", "", p.strip(), flags=re.I)
            nm = nm.strip(" .;,:'\"")
            if nm and 2 <= len(nm.split()) <= 4 and re.match(r"^[A-Za-zÀ-ÿ' -]+$", nm):
                out.append(nm)
        return out

    # Auto-scan official stlcitysc.com roster + transactions news!
    official_roster_keys = set()
    official_roster_lastnames = set()
    try:
        r_html = get_text("https://www.stlcitysc.com/roster", timeout=16)
        for raw_json in re.findall(r'data-tracking-block-impression="(\{[^"]*?promo[^"]*?\})"', r_html):
            jm = re.search(r'"name"\s*:\s*"([^"]+)"', html.unescape(raw_json))
            if jm:
                nm = re.sub(r"^#\d+\s*", "", jm.group(1)).strip()
                nk = norm_name(nm)
                if nk:
                    official_roster_keys.add(nk)
                    # Also index compressed token form for 'Jeong Sangbin' / 'Sang-Bin Jeong'
                    official_roster_keys.add("".join(sorted(nk.split())))
                    toks = nk.split()
                    if toks:
                        official_roster_lastnames.add(toks[-1])
        if len(official_roster_keys) < 30:  # <15 players (2 keys each) -> ignore partial/changed markup
            official_roster_keys = set()
            official_roster_lastnames = set()
        else:
            print("  CITY SC official roster cross-check: %d active names" % (len(official_roster_keys) // 2))
    except Exception:
        pass

    auto_city_transfers = {}   # pid -> {date, club, abbr, league, name}
    auto_city_departed = {}    # pid -> {date, name}
    auto_city_retired = {}     # pid -> date
    auto_city_signed = {}      # pid -> date

    def scan_city_transactions():
        try:
            idx_html = get_text("https://www.stlcitysc.com/matchday/media/transactions", timeout=16)
        except Exception:
            return
        seen_urls = set()
        links = []
        for attrs, inner in re.findall(r"<a\b([^>]*)>(.*?)</a>", idx_html, re.I | re.S):
            hm = re.search(r'href="([^"]+)"', attrs, re.I)
            if not hm:
                continue
            href = hm.group(1)
            if "/news/" not in href or href.endswith("/index"):
                continue
            url = href if href.startswith("http") else "https://www.stlcitysc.com" + href
            key = url.rstrip("/")
            if key in seen_urls:
                continue
            seen_urls.add(key)
            tm = re.search(r'title="([^"]+)"', attrs, re.I)
            title = html.unescape(tm.group(1)).strip() if tm else re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", inner))).strip()
            if title:
                links.append((url, title))
        links = links[:25]

        def fetch_art(pair):
            url, title = pair
            try:
                ah = get_text(url, timeout=14)
                dm = re.search(r'"datePublished"\s*:\s*"([^"]+)"', ah, re.I)
                dt = dm.group(1)[:10] if dm else ""
                ps = [
                    re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", p))).strip()
                    for p in re.findall(r"<p[^>]*>(.*?)</p>", ah, re.I | re.S)
                ]
                body = " ".join(p for p in ps if len(p) > 40 and "skip to main" not in p.lower() and "window.fbappid" not in p.lower())
                return dt, title, body
            except Exception:
                return "", title, ""

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            articles = list(ex.map(fetch_art, links))

        for dt, title, body in articles:
            tl = title.lower()
            # Skip CITY2-only or international roster slot moves
            if "roster slot" in tl or "superdraft" in tl and "signs" not in tl:
                continue
            if re.search(r"\bst\.?\s*louis city2\b", tl) and "mls contract" not in tl:
                continue

            # 1) Permanent transfer or trade OUT to another club
            tr_m = re.search(
                r"St\.?\s*Louis\s+CITY\s+SC\s+(?:Transfers|Trades|Loans)\s+(?:(?:Brazilian|German|Danish|Swedish|Czech|South\s+African|Austrian|Canadian|American|English|French|Norwegian|Icelandic|Mexican|Argentine|Colombian|Venezuelan|MLS|U\.S\.|USMNT|International|Veteran|Young|Homegrown|Defender|Midfielder|Forward|Goalkeeper|Left Back|Right Back|Center Back|Winger|Striker)\s+)*([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' .-]+?)\s+to\s+(?:(?:Brazilian|German|Danish|Swedish|Czech|English|French|Austrian|Mexican|MLS|USL|Championship|Side|Club|Team)\s+)*([A-ZÀ-Ÿ][A-Za-zÀ-ÿ0-9' .&-]+?)(?:\s+in\s+Exchange|\s+on\s+Loan|\s+for\s+|\s*$)",
                title,
                re.I,
            )
            if tr_m:
                p_name = tr_m.group(1).strip()
                dest = tr_m.group(2).strip(" .,")
                is_loan = "loan" in tl and "transfer" not in tl
                if "city sc" not in dest.lower() and not is_loan and "international" not in p_name.lower():
                    pid = match_city_hist_id(p_name)
                    if pid:
                        prev = auto_city_transfers.get(pid)
                        if not prev or dt >= prev["date"]:
                            # Refine club name + league from body opening sentence
                            bm = re.search(
                                r"transferred[^.]{0,120}\bto\s+([A-ZÀ-Ÿ][^.]{2,60}?)(?:\s+of\s+([^.,]+)|\s+for\s+|\.)",
                                body,
                                re.I,
                            )
                            club_clean = dest
                            league_hint = body
                            if bm:
                                cand_club = bm.group(1).strip()
                                if 2 <= len(cand_club) <= 42:
                                    club_clean = cand_club
                                if bm.group(2):
                                    league_hint = bm.group(2) + " " + body
                            auto_city_transfers[pid] = {
                                "date": dt,
                                "name": city_hist[pid]["name"],
                                "club": club_clean,
                                "abbr": club_abbr_from_name(club_clean),
                                "league": infer_soccer_league_from_text(league_hint, club_clean),
                            }
                continue

            # 2) Annual Roster Decisions (declined options, retirements, out-of-contract)
            if "roster decisions" in tl:
                for dm_opt in re.finditer(
                    r"declined\s+the\s+20\d{2}(?:-\d{2})?\s+contract\s+options?\s+for\s+([^.]+)\.",
                    body,
                    re.I,
                ):
                    clause = dm_opt.group(1)
                    # Check retirement mention inside same sentence
                    ret_m = re.search(
                        r"([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' -]+?),?\s+who\s+(?:recently\s+)?announced\s+(?:his|her)\s+retirement",
                        clause,
                        re.I,
                    )
                    if ret_m:
                        rpid = match_city_hist_id(ret_m.group(1))
                        if rpid and dt >= auto_city_retired.get(rpid, ""):
                            auto_city_retired[rpid] = dt
                    for nm in parse_name_list_clause(clause):
                        pid = match_city_hist_id(nm)
                        if pid and dt >= auto_city_departed.get(pid, {}).get("date", ""):
                            auto_city_departed[pid] = {"date": dt, "name": city_hist[pid]["name"]}
                for oc_m in re.finditer(
                    r"(?:Forward|Midfielder|Defender|Goalkeeper)?\s*([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' -]+?)\s+is\s+out\s+of\s+contract",
                    body,
                    re.I,
                ):
                    pid = match_city_hist_id(oc_m.group(1))
                    if pid and dt >= auto_city_departed.get(pid, {}).get("date", ""):
                        auto_city_departed[pid] = {"date": dt, "name": city_hist[pid]["name"]}
                continue

            # 3) Mutual contract termination / waiver / release
            term_m = re.search(
                r"St\.?\s*Louis\s+CITY\s+SC\s+(?:and\s+([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' .-]+?)\s+Agree\s+to\s+Mutual\s+Contract\s+Termination|Waives\s+([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' .-]+))",
                title,
                re.I,
            )
            if term_m:
                p_name = (term_m.group(1) or term_m.group(2) or "").strip()
                pid = match_city_hist_id(p_name)
                if pid and dt >= auto_city_departed.get(pid, {}).get("date", ""):
                    auto_city_departed[pid] = {"date": dt, "name": city_hist[pid]["name"]}
                continue

            # 4) Individual retirement announcement
            if "retir" in tl:
                ret_h = re.search(r"([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' -]+?)\s+Announces?\s+Retirement", title, re.I)
                if ret_h:
                    pid = match_city_hist_id(ret_h.group(1))
                    if pid and dt >= auto_city_retired.get(pid, ""):
                        auto_city_retired[pid] = dt
                continue

            # 5) Signings / re-signings / acquisitions (prevents older departure articles from re-marking current players)
            sgn_m = re.search(
                r"St\.?\s*Louis\s+CITY\s+SC\s+(?:Signs|Re-Signs|Permanently\s+Acquires|Acquires)\s+(?:(?:Defender|Midfielder|Forward|Goalkeeper|Winger|Striker|Veteran|Homegrown|CITY2|Proven|MLS|U\.S\.|Canadian|Brazilian|German)\s+)*([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' .-]+?)(?:\s+to\s+|\s+from\s+|\s+on\s+|$)",
                title,
                re.I,
            )
            if sgn_m:
                pid = match_city_hist_id(sgn_m.group(1))
                if pid and dt >= auto_city_signed.get(pid, ""):
                    auto_city_signed[pid] = dt

    scan_city_transactions()
    if auto_city_transfers or auto_city_departed or auto_city_retired:
        print(
            "  CITY SC official tx scan: %d transfer(s), %d departure(s), %d retirement(s)"
            % (len(auto_city_transfers), len(auto_city_departed), len(auto_city_retired))
        )

    # Known departed IDs that ESPN's stale 21812 roster may still list;
    # removing them from cur_city lets mls_found / global_found immediately catch new clubs!
    known_stale_city_ids = {
        "319055", "289938", "338135", "288874", "385759", "297256", "422918", "392562", "203974",
    }
    for pid, tr in auto_city_transfers.items():
        if tr["date"] >= auto_city_signed.get(pid, ""):
            cur_city.discard(pid)
    for pid, dep in auto_city_departed.items():
        if dep["date"] >= auto_city_signed.get(pid, ""):
            cur_city.discard(pid)
    for pid, rdt in auto_city_retired.items():
        if rdt >= auto_city_signed.get(pid, ""):
            cur_city.discard(pid)
    for pid in known_stale_city_ids:
        cur_city.discard(pid)

    # Any ESPN 21812 athlete absent from the live official stlcitysc.com/roster is also unblocked.
    # Require the last name to be absent too so nicknames/middle names (Ben/Benjamin Lundt,
    # Chris/Christopher Durkin, Mbacke/Mamadou Fall) never trigger false departures.
    # Current CITY SC signings not yet reflected on stlcitysc.com/roster (e.g. SuperDraft picks)
    # must never be flagged as departed former players just because ESPN added them first.
    known_active_city_ids = {
        "231068",  # Andrew Samuels (2027 signing)
        "351662",  # Zack Lillington (2027 signing)
        "381750",  # Zach Zengue (permanently acquired Dec 2026)
    }
    roster_auto_departed_ids = set()
    if official_roster_keys:
        for pid in list(cur_city):
            if pid in known_active_city_ids:
                continue
            info = city_hist.get(pid) or {}
            yrs_info = info.get("years") or []
            if yrs_info and min(yrs_info) >= now_year:
                continue
            nk = norm_name(info.get("name") or "")
            if not nk:
                continue
            nk_sorted = "".join(sorted(nk.split()))
            last_tok = nk.split()[-1]
            if (
                nk not in official_roster_keys
                and nk_sorted not in official_roster_keys
                and last_tok not in official_roster_lastnames
            ):
                cur_city.discard(pid)
                roster_auto_departed_ids.add(pid)

    # Cross-check Wikipedia 2023-2026 CITY SC season pages for mid-season departures missed by ESPN season rosters (e.g. Isak Jensen)
    known_names = {norm_name(v["name"]) for v in city_hist.values()} | cur_city_names
    wiki_missing = {}
    try:
        wt_map = wiki_batch_wikitext(
            ["%d St. Louis City SC season" % yr for yr in range(2023, now_year + 1)]
        )
        for title, wt in wt_map.items():
            ym = re.search(r"(20\d{2})", title)
            yr = int(ym.group(1)) if ym else now_year
            for m in re.finditer(r"name\s*=\s*\[\[(?:[^|\]]+\|)?([^\]]+)\]\]", wt, re.I):
                nm = re.sub(r"\s*\([^)]*\)$", "", m.group(1)).strip()
                k = norm_name(nm)
                if k and k not in known_names:
                    wiki_missing.setdefault(k, {"name": nm, "years": []})["years"].append(yr)
    except Exception:
        pass

    def lookup_missing_city(item):
        k, info = item
        try:
            q = urllib.parse.urlencode(
                {"query": info["name"], "limit": 4, "type": "player", "sport": "soccer"}
            )
            res = get_json("https://site.web.api.espn.com/apis/common/v3/search?" + q)
            for it in res.get("items") or []:
                if norm_name(it.get("displayName")) == k and it.get("id"):
                    return str(it["id"]), info["name"], sorted(set(info["years"]))
        except Exception:
            pass
        return None

    if wiki_missing:
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            for hit in ex.map(lookup_missing_city, list(wiki_missing.items())):
                if hit:
                    pid, nm, yrs = hit
                    if pid not in city_hist and pid not in cur_city:
                        city_hist[pid] = {"name": nm, "years": yrs, "pos": ""}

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

    def soccer_names_match(a_name, h_name):
        na, nh = norm_name(a_name), norm_name(h_name)
        if not na or not nh:
            return False
        if na == nh or na in nh or nh in na:
            return True
        ta = set(na.split())
        th = set(nh.split())
        return bool(ta & th) and (na.split()[-1] == nh.split()[-1])

    def fetch_global_soccer(pid):
        try:
            d = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/%s"
                % pid
            )
            a = d.get("athlete") or {}
            tm = a.get("team") or {}
            # Do NOT require a.get("active") is True: on Jan 1 ESPN flips many active
            # global/MLS players to active=False during league rollover. Known retirees
            # are excluded via retired_city_ids below.
            if not tm.get("displayName") or str(tm.get("id")) == "21812":
                return None
            if "st. louis city" in str(tm.get("displayName") or "").lower():
                return None
            if not soccer_names_match(a.get("displayName"), city_hist[pid]["name"]):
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
        m = re.sub(r"^\d{4}(?:[-–]\d{2,4})?\s+", "", dn)
        m = re.sub(r"\s+Stats$", "", m, flags=re.I).strip()
        if m and m.lower() not in ("career", "season", "stats"):
            return m
        return fallback

    def soccer_stat_line(a_obj, pos=""):
        stats_summary = a_obj.get("statsSummary") or {}
        s_list = stats_summary.get("statistics") or []
        by_name = {
            (s.get("name") or "").lower(): s.get("displayValue")
            for s in s_list
            if s.get("displayValue") is not None
        }
        tot_app = None
        starts_sub = by_name.get("starts-subins")
        apps = by_name.get("appearances")
        if starts_sub:
            m = re.match(r"(\d+)\s*\((\d+)\)", str(starts_sub))
            if m:
                tot_app = int(m.group(1)) + int(m.group(2))
        elif apps and str(apps).isdigit():
            tot_app = int(apps)

        goals = by_name.get("totalgoals") or by_name.get("goals")
        assists = by_name.get("goalassists") or by_name.get("assists")
        saves = by_name.get("saves")

        def is_pos_num(v):
            try:
                return float(str(v).replace(",", "")) > 0
            except Exception:
                return False

        # Suppress empty 0-appearance stat shells when ESPN lacks match stats for a league/season
        if tot_app == 0 and not any(is_pos_num(x) for x in (goals, assists, saves)):
            return ""

        bits = []
        if tot_app is not None:
            bits.append("%d APP" % tot_app)
        elif starts_sub:
            bits.append("%s APP" % starts_sub)
        elif apps:
            bits.append("%s APP" % apps)

        if pos == "G" and saves is not None and saves != "":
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

    # Retired former CITY SC players whom ESPN may still list on prior clubs
    # (automatically augmented by the official stlcitysc.com transactions scanner above)
    retired_city_ids = {
        "319063",  # Michael Creek
        "233046",  # Joshua Yaro
        "217009",  # Tim Parker
    }
    for pid, rdt in auto_city_retired.items():
        if rdt >= auto_city_signed.get(pid, ""):
            retired_city_ids.add(pid)

    # Confirmed club transfers not yet reflected on ESPN's stale roster/profile.
    # Live official stlcitysc.com/matchday/media/transactions transfers are merged in
    # automatically, and once ESPN moves the player off their previous club in
    # mls_found / global_found, the live record automatically supersedes this override.
    city_club_overrides = {
        "150409": {
            "name": "João Klauss",
            "pos": "F",
            "jersey": "",
            "currentTeam": "Grêmio",
            "currentTeamAbbr": "GRE",
            "currentLeague": "Brazilian Série A",
            "years": [2023, 2024, 2025],
            "prevTeamIds": {"187"},  # LA Galaxy
            "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/150409.png",
        },
        "203974": {
            "name": "Rafael Santos",
            "pos": "D",
            "jersey": "",
            "currentTeam": "Vila Nova FC",
            "currentTeamAbbr": "VIL",
            "currentLeague": "Brazilian Série A",
            "years": [2026],
            "prevTeamIds": {"21812"},  # St. Louis CITY SC
            "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/203974.png",
        },
        "289938": {
            "name": "Tomáš Ostrák",
            "pos": "M",
            "jersey": "",
            "currentTeam": "SK Sigma Olomouc",
            "currentTeamAbbr": "OLO",
            "currentLeague": "Czech First League",
            "years": [2023, 2024, 2025, 2026],
            "prevTeamIds": {"21812"},  # St. Louis CITY SC
            "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/289938.png",
        },
    }
    for pid, tr in auto_city_transfers.items():
        if pid in retired_city_ids or tr["date"] < auto_city_signed.get(pid, ""):
            continue
        # Live ESPN MLS roster/global club match supersedes auto-parsed news article
        if pid in mls_found or pid in global_found:
            continue
        if pid not in city_club_overrides:
            h = city_hist.get(pid) or {}
            city_club_overrides[pid] = {
                "name": tr["name"],
                "pos": h.get("pos") or "",
                "jersey": "",
                "currentTeam": tr["club"],
                "currentTeamAbbr": tr["abbr"],
                "currentLeague": tr["league"],
                "years": list(h.get("years") or [now_year]),
                "prevTeamIds": {"21812"},
                "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/%s.png" % pid,
            }

    players = []
    for pid, (t, p) in mls_found.items():
        if pid in retired_city_ids or pid in city_club_overrides or pid in known_active_city_ids:
            continue
        h = city_hist[pid]
        yrs = sorted(set(h["years"]))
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
                "statLine": soccer_stat_line(a_prof, pos),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % pid,
                "sortScore": round(len(yrs) * 40 + 30, 1),
            }
        )

    for pid, a in global_found.items():
        if pid in retired_city_ids or pid in known_active_city_ids:
            continue
        ov = city_club_overrides.get(pid)
        if ov and str((a.get("team") or {}).get("id") or "") in ov.get("prevTeamIds", set()):
            continue
        h = city_hist[pid]
        yrs = sorted(set(h["years"]))
        tm = a.get("team") or {}
        league = parse_soccer_league(a, "Pro Soccer")
        name = a.get("displayName") or h["name"]
        pos = (a.get("position") or {}).get("abbreviation") or h["pos"]
        headshot = (a.get("headshot") or {}).get("href") or ""
        age = a.get("age") or calc_age(a.get("dateOfBirth"))
        club_name = tm.get("displayName") or ""
        if club_name.isupper() and len(club_name) > 5:
            club_name = club_name.title()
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
                "currentTeam": club_name,
                "currentTeamAbbr": tm.get("abbreviation") or "",
                "currentLeague": league,
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": str(a.get("jersey") or ""),
                "age": age,
                "statSeason": soccer_stat_season(a, now_year),
                "statLine": soccer_stat_line(a, pos),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % pid,
                "sortScore": round(len(yrs) * 35 + 10, 1),
            }
        )

    # Players officially departed from St. Louis CITY SC after the 2026 season
    # whom ESPN still lists on team 21812 (stale offseason roster). Automatically
    # augmented by official stlcitysc.com roster decisions & live /roster diff.
    # Once ESPN moves a player to a new club (mls_found or global_found), the live
    # club entry automatically supersedes this free-agent record.
    departed_free_agents = {
        "319055": {"name": "Kyle Hiebert", "pos": "D", "jersey": "", "league": "MLS", "years": [2023, 2024, 2025, 2026], "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/319055.png"},
        "338135": {"name": "Célio Pompeu", "pos": "M", "jersey": "", "league": "MLS", "years": [2023, 2024, 2025, 2026], "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/338135.png"},
        "288874": {"name": "Christian Olivares", "pos": "G", "jersey": "", "league": "MLS", "years": [2024, 2025, 2026], "headshot": ""},
        "385759": {"name": "Brendan McSorley", "pos": "F", "jersey": "", "league": "MLS", "years": [2024, 2025, 2026], "headshot": ""},
        "297256": {"name": "Jeong Sang-Bin", "pos": "F", "jersey": "77", "league": "MLS", "years": [2025, 2026], "headshot": ""},
        "422918": {"name": "Colin Welsh", "pos": "G", "jersey": "34", "league": "MLS NEXT Pro", "years": [2026], "headshot": ""},
        "392562": {"name": "Riley Lynch", "pos": "F", "jersey": "48", "league": "MLS NEXT Pro", "years": [2026], "headshot": ""},
    }
    for pid, dep in auto_city_departed.items():
        if pid in retired_city_ids or pid in city_club_overrides:
            continue
        if dep["date"] < auto_city_signed.get(pid, ""):
            continue
        if pid not in departed_free_agents:
            h = city_hist.get(pid) or {}
            departed_free_agents[pid] = {
                "name": dep["name"],
                "pos": h.get("pos") or "",
                "jersey": "",
                "league": "MLS",
                "years": list(h.get("years") or [now_year]),
                "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/%s.png" % pid,
            }
    for pid in roster_auto_departed_ids:
        if pid in retired_city_ids or pid in city_club_overrides or pid in departed_free_agents:
            continue
        h = city_hist.get(pid) or {}
        if h.get("name"):
            departed_free_agents[pid] = {
                "name": h["name"],
                "pos": h.get("pos") or "",
                "jersey": "",
                "league": "MLS",
                "years": list(h.get("years") or [now_year]),
                "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/%s.png" % pid,
            }
    fa_ids = [
        pid for pid in departed_free_agents
        if pid not in retired_city_ids and pid not in city_club_overrides
        and pid not in mls_found and pid not in global_found
    ]
    fa_profiles = {}
    if fa_ids:
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            for pid, a in ex.map(fetch_soccer_profile, fa_ids):
                if a:
                    fa_profiles[pid] = a

    for pid in fa_ids:
        meta = departed_free_agents[pid]
        h = city_hist.get(pid) or {}
        a_prof = fa_profiles.get(pid) or {}
        yrs = sorted(set((h.get("years") or []) + meta["years"]))
        name = meta["name"]
        pos = meta["pos"] or (a_prof.get("position") or {}).get("abbreviation") or h.get("pos") or ""
        headshot = (a_prof.get("headshot") or {}).get("href") or meta.get("headshot") or ""
        age = a_prof.get("age") or calc_age(a_prof.get("dateOfBirth"))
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
                "currentTeam": "Free Agent",
                "currentTeamAbbr": "FA",
                "currentLeague": meta["league"],
                "freeAgent": True,
                "lastClub": "St. Louis CITY SC",
                "position": pos,
                "jersey": str(meta["jersey"] or a_prof.get("jersey") or ""),
                "age": age,
                "statSeason": soccer_stat_season(a_prof, now_year),
                "statLine": soccer_stat_line(a_prof, pos),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % pid,
                "sortScore": round(len(yrs) * 35 + 15, 1),
            }
        )

    seen_override_ids = {p["id"].split("-", 1)[1] for p in players if "-" in p.get("id", "")}
    ov_ids = [pid for pid in city_club_overrides if pid not in seen_override_ids]
    ov_profiles = {}
    if ov_ids:
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
            for pid, a in ex.map(fetch_soccer_profile, ov_ids):
                if a:
                    ov_profiles[pid] = a

    for pid in ov_ids:
        ov = city_club_overrides[pid]
        h = city_hist.get(pid) or {}
        a_prof = ov_profiles.get(pid) or {}
        yrs = sorted(set((h.get("years") or []) + ov["years"]))
        name = ov["name"]
        pos = ov["pos"] or (a_prof.get("position") or {}).get("abbreviation") or h.get("pos") or ""
        headshot = (a_prof.get("headshot") or {}).get("href") or ov.get("headshot") or ""
        age = a_prof.get("age") or calc_age(a_prof.get("dateOfBirth"))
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
                "currentTeam": ov["currentTeam"],
                "currentTeamAbbr": ov["currentTeamAbbr"],
                "currentLeague": ov["currentLeague"],
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": str(ov.get("jersey") or ""),
                "age": age,
                "statSeason": soccer_stat_season(a_prof, now_year),
                "statLine": soccer_stat_line(a_prof, pos),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % pid,
                "sortScore": round(len(yrs) * 35 + 10, 1),
            }
        )

    print("  CITY SC active alumni: %d" % len(players))
    return players


# ---------------------------------------------------------------------------
# 3b. ST. LOUIS CITY2 (MLS NEXT Pro Stats API + ESPN Global Soccer)
# ---------------------------------------------------------------------------
def build_city2(now_year, existing_city_names=None):
    print("Fetching CITY2 alumni via MLS NEXT Pro API + ESPN Soccer...")
    comp = "MLS-COM-000003"
    team_id = "MLS-CLU-00001G"
    existing_city_names = set(existing_city_names or ())

    mlsnp_club_names = {
        "ATL": ("Atlanta United 2", "ATL2"),
        "ATX": ("Austin FC II", "ATX2"),
        "CAR": ("Carolina Core FC", "CCFC"),
        "CHT": ("Chattanooga FC", "CFC"),
        "CIN": ("FC Cincinnati 2", "CIN2"),
        "CLB": ("Columbus Crew 2", "CLB2"),
        "CLFC": ("Crown Legacy FC", "CLFC"),
        "COL": ("Colorado Rapids 2", "COL2"),
        "CT": ("Connecticut United FC", "CT"),
        "DAL": ("North Texas SC", "NTX"),
        "HOU": ("Houston Dynamo 2", "HOU2"),
        "KC": ("Sporting KC II", "SKC2"),
        "LA": ("Ventura County FC", "VCFC"),
        "LAFC": ("LAFC 2", "LAFC2"),
        "MIA": ("Inter Miami CF II", "MIA2"),
        "MIN": ("MNUFC2", "MIN2"),
        "NE": ("New England Revolution II", "NE2"),
        "NYC": ("New York City FC II", "NYC2"),
        "ORL": ("Orlando City B", "OCB"),
        "PHI": ("Philadelphia Union II", "PHI2"),
        "POR": ("Timbers2", "T2"),
        "RBNY": ("New York Red Bulls II", "NYRB2"),
        "SEA": ("Tacoma Defiance", "TAC"),
        "SJ": ("The Town FC", "TTFC"),
        "SLC": ("Real Monarchs", "RM"),
        "TOR": ("Toronto FC II", "TFC2"),
        "VAN": ("Whitecaps FC 2", "WFC2"),
    }

    # Folded clubs / known retirees to avoid stale ESPN matches
    skip_names = {
        "michael creek",
        "joshua yaro",
        "tim parker",
        "zach zengue",
        "zack lillington",
        "andrew samuels",
    }
    folded_club_substrings = ("reno 1868",)

    try:
        seasons = get_json(
            "https://stats-api.mlssoccer.com/competitions/%s/seasons" % comp
        ).get("seasons") or []
    except Exception as e:
        print("  WARN CITY2 seasons failed: %s" % e, file=sys.stderr)
        return []

    all_city2 = {}
    latest_mlsnp = {}
    latest_yr = 0

    for s in sorted(seasons, key=lambda x: x.get("season") or 0):
        yr = int(s.get("season") or 0)
        sid = s.get("season_id") or ""
        if not yr or not sid:
            continue
        rows = []
        token = None
        for _ in range(40):
            url = (
                "https://stats-api.mlssoccer.com/statistics/players/competitions/%s/seasons/%s?per_page=2000"
                % (comp, urllib.parse.quote(sid))
            )
            if token:
                url += "&page_token=" + urllib.parse.quote(token)
            try:
                d = get_json(url)
            except Exception:
                break
            batch = d.get("player_statistics") or []
            rows.extend(batch)
            token = d.get("next_page_token")
            if not token:
                break
        if not rows:
            continue
        latest_yr = max(latest_yr, yr)
        for r in rows:
            pid = r.get("player_id")
            if not pid:
                continue
            tid = r.get("team_id") or ""
            nm = " ".join(
                part for part in (r.get("player_first_name"), r.get("player_last_name")) if part
            ).strip()
            if tid == team_id:
                e = all_city2.setdefault(
                    pid,
                    {
                        "name": nm,
                        "years": [],
                        "apps": 0,
                        "goals": 0,
                        "assists": 0,
                        "gk": bool(r.get("goal_keeper")),
                    },
                )
                e["years"].append(yr)
                e["apps"] += int(r.get("matches_played") or 0)
                e["goals"] += int(r.get("goals") or 0)
                e["assists"] += int(r.get("assists") or 0)
            prev = latest_mlsnp.get(pid)
            if not prev or yr >= prev[0]:
                latest_mlsnp[pid] = (yr, tid, r.get("team_three_letter_code") or "", r)

    if not all_city2 or not latest_yr:
        return []

    # Exclude current St. Louis CITY SC first-team players
    cur_city_names = set()
    try:
        d = get_json(
            "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams/21812/roster"
        )
        for p in d.get("athletes") or []:
            nk = norm_name(p.get("displayName") or "")
            if nk:
                cur_city_names.add(nk)
    except Exception:
        pass

    latest_city2_pids = {
        pid for pid, (yr, tid, _, _) in latest_mlsnp.items()
        if yr == latest_yr and tid == team_id
    }

    candidates = []
    for pid, info in all_city2.items():
        nk = norm_name(info["name"])
        if not nk or pid in latest_city2_pids:
            continue
        if nk in cur_city_names or nk in existing_city_names or nk in skip_names:
            continue
        candidates.append((pid, info))

    def resolve_city2_cand(item):
        pid, info = item
        yrs = sorted(set(info["years"]))
        name = info["name"]
        # Priority 1: Active on another MLS NEXT Pro club in latest_yr
        ml = latest_mlsnp.get(pid)
        if ml and ml[0] == latest_yr and ml[1] != team_id:
            _, _, code, r = ml
            club_name, club_abbr = mlsnp_club_names.get(
                code, (r.get("team_short_name") or code, code)
            )
            apps = int(r.get("matches_played") or 0)
            goals = int(r.get("goals") or 0)
            assists = int(r.get("assists") or 0)
            pos = "G" if bool(r.get("goal_keeper")) else ""
            stat_line = "%d APP · %d G · %d A" % (apps, goals, assists) if apps else ""
            return {
                "id": "city2-mlsnp-%s" % pid,
                "name": name,
                "initials": initials_for(name),
                "headshot": "",
                "formerTeamKey": "city2",
                "formerTeam": "St. Louis CITY2",
                "formerTeamShort": "CITY2",
                "formerLeague": "MLS NEXT Pro",
                "teamClass": "team-city2",
                "stlTenure": fmt_year_span(yrs),
                "stlLastYear": yrs[-1] if yrs else 0,
                "stlSeasons": len(yrs),
                "currentTeam": club_name,
                "currentTeamAbbr": club_abbr,
                "currentLeague": "MLS NEXT Pro",
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": "",
                "age": None,
                "statSeason": str(latest_yr),
                "statLine": stat_line,
                "profileUrl": "https://www.mlsnextpro.com/stats/players/",
                "sortScore": round(len(yrs) * 35 + apps * 1.2 + goals * 3 + assists * 2, 1),
            }

        # Priority 2: ESPN Global Soccer search (USL, MLS, Europe, etc.)
        try:
            q = urllib.parse.urlencode(
                {"query": name, "limit": 5, "type": "player", "sport": "soccer"}
            )
            res = get_json("https://site.web.api.espn.com/apis/common/v3/search?" + q)
            espn_id = None
            for it in res.get("items") or []:
                if norm_name(it.get("displayName")) == norm_name(name) and it.get("id"):
                    espn_id = str(it["id"])
                    break
            if not espn_id:
                return None
            a = (
                get_json(
                    "https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/%s"
                    % espn_id
                ).get("athlete")
                or {}
            )
            tm = a.get("team") or {}
            club_name = (tm.get("displayName") or "").strip()
            cl_low = club_name.lower()
            if not club_name or "st. louis" in cl_low:
                return None
            if any(f in cl_low for f in folded_club_substrings):
                return None
            dn = str((a.get("statsSummary") or {}).get("displayName") or "").strip()
            lg_clean = re.sub(r"^\d{4}(?:[-–]\d{2,4})?\s+", "", dn)
            lg_clean = re.sub(r"\s+Stats$", "", lg_clean, flags=re.I).strip()
            if not lg_clean or lg_clean.lower() in ("career", "season", "stats"):
                lg_clean = "Pro Soccer"
            s_season_m = re.match(r"(\d{4}(?:[-–]\d{2,4})?)", dn)
            stat_season = s_season_m.group(1).replace("-", "–") if s_season_m else str(latest_yr)
            pos = (a.get("position") or {}).get("abbreviation") or ("G" if info["gk"] else "")
            headshot = (a.get("headshot") or {}).get("href") or ""
            age = a.get("age") or calc_age(a.get("dateOfBirth"))
            # Simple stat line from statsSummary
            s_list = (a.get("statsSummary") or {}).get("statistics") or []
            by_n = {(x.get("name") or "").lower(): x.get("displayValue") for x in s_list if x.get("displayValue") is not None}
            bits = []
            ss_val = by_n.get("starts-subins")
            if ss_val:
                mm = re.match(r"(\d+)\s*\((\d+)\)", str(ss_val))
                if mm and (int(mm.group(1)) + int(mm.group(2))) > 0:
                    bits.append("%d APP" % (int(mm.group(1)) + int(mm.group(2))))
            elif by_n.get("appearances") and str(by_n["appearances"]).isdigit() and int(by_n["appearances"]) > 0:
                bits.append("%s APP" % by_n["appearances"])
            if bits:
                if pos == "G" and by_n.get("saves") is not None:
                    bits.append("%s SV" % by_n["saves"])
                else:
                    if by_n.get("totalgoals") is not None:
                        bits.append("%s G" % by_n["totalgoals"])
                    if by_n.get("goalassists") is not None:
                        bits.append("%s A" % by_n["goalassists"])
            return {
                "id": "city2-soccer-%s" % espn_id,
                "name": a.get("displayName") or name,
                "initials": initials_for(a.get("displayName") or name),
                "headshot": headshot,
                "formerTeamKey": "city2",
                "formerTeam": "St. Louis CITY2",
                "formerTeamShort": "CITY2",
                "formerLeague": "MLS NEXT Pro",
                "teamClass": "team-city2",
                "stlTenure": fmt_year_span(yrs),
                "stlLastYear": yrs[-1] if yrs else 0,
                "stlSeasons": len(yrs),
                "currentTeam": club_name,
                "currentTeamAbbr": tm.get("abbreviation") or "",
                "currentLeague": lg_clean,
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": str(a.get("jersey") or ""),
                "age": age,
                "statSeason": stat_season,
                "statLine": " · ".join(bits),
                "profileUrl": "https://www.espn.com/soccer/player/_/id/%s" % espn_id,
                "sortScore": round(len(yrs) * 35 + 10, 1),
            }
        except Exception:
            return None

    players = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for res in ex.map(resolve_city2_cand, candidates):
            if res:
                players.append(res)

    print("  CITY2 active alumni: %d" % len(players))
    return players


# ---------------------------------------------------------------------------
# 4 & 5. ST. LOUIS BATTLEHAWKS (NFL + UFL + CFL) & ST. LOUIS RAMS (NFL/CFL/UFL)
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


def parse_xfl_wiki_roster(wt):
    """Parse {{XFLplayer|num|Name|...}} with section-derived positions from Wikipedia."""
    section_pos = {
        "quarterbacks": "QB",
        "running_backs": "RB",
        "running backs": "RB",
        "wide_receivers": "WR",
        "wide receivers": "WR",
        "tight_ends": "TE",
        "tight ends": "TE",
        "offensive_linemen": "OL",
        "offensive linemen": "OL",
        "defensive_linemen": "DL",
        "defensive linemen": "DL",
        "linebackers": "LB",
        "defensive_backs": "DB",
        "defensive backs": "DB",
        "special_teams": "ST",
        "special teams": "ST",
    }
    out = []
    cur_pos = ""
    for line in (wt or "").splitlines():
        sm = re.match(r"^\|\s*([a-zA-Z_ ]+?)\s*=", line)
        if sm:
            key = sm.group(1).strip().lower()
            cur_pos = section_pos.get(key, "")
        for pm in re.finditer(r"\{\{XFLplayer\|([^|]*)\|([^|}]+)", line, re.I):
            nm = pm.group(2).strip()
            if nm:
                out.append((nm, cur_pos))
    return out


def fetch_cfl_rosters():
    """Fetch all 9 active CFL rosters in one batched Wikipedia API call."""
    cfl_by_name = {}
    cfl_pos_abbr = {
        "quarterbacks": "QB",
        "running backs": "RB",
        "fullbacks": "FB",
        "receivers": "WR",
        "wide receivers": "WR",
        "offensive linemen": "OL",
        "defensive linemen": "DL",
        "linebackers": "LB",
        "defensive backs": "DB",
        "special teams": "ST",
    }
    try:
        wt_map = wiki_batch_wikitext(list(CFL_ROSTER_TEMPLATES.keys()))
    except Exception:
        return cfl_by_name

    for title, wt in wt_map.items():
        tname, abbr, url = CFL_ROSTER_TEMPLATES.get(title, (title, "CFL", "https://www.cfl.ca/players/"))
        cur_sec = ""
        for line in wt.splitlines():
            hm = re.search(r"'''([^']+)'''", line)
            if hm and "roster" not in hm.group(1).lower():
                cur_sec = hm.group(1).strip()
            sec_l = cur_sec.lower()
            # Exclude retired / suspended-rights lists so only genuinely active CFL players are listed
            if "retir" in sec_l or "suspend" in sec_l or "negotiation" in sec_l:
                continue
            for pm in re.finditer(r"\{\{CFL player\|([^|]*)\|([^|]*)\|([^}]+)\}\}", line, re.I):
                num = re.sub(r"&nbsp;|--", "", pm.group(1)).strip()
                raw_nm = pm.group(3).strip()
                lm = re.search(r"\[\[([^|\]]+)(?:\|([^\]]+))?\]\]", raw_nm)
                wiki_title = lm.group(1).strip() if lm else ""
                nm = (lm.group(2) or lm.group(1)).strip() if lm else re.sub(r"\[|\]", "", raw_nm).strip()
                nm = re.sub(r"\s*\([^)]*\)$", "", nm).strip()
                k = norm_football_name(nm)
                if not k:
                    continue
                pos = cfl_pos_abbr.get(sec_l, "")
                status_lbl = "CFL Active Roster"
                if "injured" in sec_l:
                    status_lbl = "CFL Injured List"
                elif "practice" in sec_l:
                    status_lbl = "CFL Practice Roster"
                cfl_by_name.setdefault(k, []).append(
                    {
                        "name": nm,
                        "wikiTitle": wiki_title,
                        "team": tname,
                        "abbr": abbr,
                        "url": url,
                        "jersey": num,
                        "pos": pos,
                        "statusLabel": status_lbl,
                    }
                )
    return cfl_by_name


def build_football_alumni(now_year):
    print("Fetching Battlehawks & St. Louis Rams alumni via UFL + ESPN NFL + CFL rosters...")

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
                        out.append((t, p, gname))
            return out
        except Exception:
            return []

    nfl_all = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for rows in ex.map(fetch_nfl_roster, nfl_teams):
            nfl_all.extend(rows)

    # Auto-detect recently retired NFL players whose ESPN roster status may lag
    nfl_retired_names = fetch_espn_retired_names("football", "nfl", norm_football_name)
    if nfl_retired_names:
        print("  NFL retirement transaction scan: %d recent name(s)" % len(nfl_retired_names))

    nfl_by_name = {}
    for t, p, gname in nfl_all:
        k = norm_football_name(p.get("displayName"))
        if k and k not in nfl_retired_names:
            nfl_by_name.setdefault(k, []).append((t, p, gname))

    # Fetch all 9 CFL rosters in one batched Wikipedia API call
    cfl_by_name = fetch_cfl_rosters()
    print("  Parsed CFL roster pool: %d unique names" % len(cfl_by_name))

    # --- Battlehawks (Wikipedia 2020/2023 + UFL API 2024-2026) ---
    bh_hist = {}
    try:
        bh_wiki = wiki_batch_wikitext(
            ["2020 St. Louis BattleHawks season", "2023 St. Louis Battlehawks season"]
        )
        for title, wt in bh_wiki.items():
            yr = "2020" if "2020" in title else "2023"
            for nm, pos in parse_xfl_wiki_roster(wt):
                k = norm_football_name(nm)
                if not k:
                    continue
                entry = bh_hist.setdefault(k, {"name": nm, "years": set(), "positions": set()})
                entry["years"].add(yr)
                if pos:
                    entry["positions"].add(pos)
    except Exception:
        pass

    # Merge fallback verified 2020/2023 names if Wikipedia failed
    if not bh_hist:
        for k, v in XFL_BATTLEHAWKS_FALLBACK.items():
            kn = norm_football_name(k)
            bh_hist[kn] = {
                "name": v["name"],
                "years": set(v["years"]),
                "positions": {v["pos"]} if v.get("pos") else set(),
            }

    ufl_rosters = get_json(
        "https://www.theufl.com/api/rosters?include=season&per_page=200"
    ).get("data") or []
    ufl_teams_raw = get_json("https://www.theufl.com/api/teams?per_page=50").get("data") or []
    ufl_teams = {}
    for t in ufl_teams_raw:
        nm = t.get("name") or t.get("short_name") or str(t["id"])
        words = [w for w in re.split(r"\s+", nm) if w]
        default_abbr = (words[0][:3] if words else "UFL").upper()
        ufl_teams[str(t["id"])] = {
            "name": nm,
            "abbr": (t.get("abbreviation") or default_abbr)[:4].upper(),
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

    # Collect ALL Battlehawks UFL rosters (including postseason so late-season signings are captured!)
    bh_rosters = []
    other_rosters_by_team = {}
    for r in ufl_rosters:
        stitle = (r.get("season") or {}).get("title") or ""
        tid = str(r.get("team_id") or "")
        sdate = (r.get("season") or {}).get("start_date") or ""
        if tid == "1":
            bh_rosters.append((sdate, r["id"], stitle))
        elif tid and tid != "9" and "Postseason" not in stitle:
            other_rosters_by_team.setdefault(tid, []).append((sdate, r["id"], stitle))

    # Latest non-postseason Battlehawks roster is the current active team
    bh_reg_rosters = [x for x in bh_rosters if "Postseason" not in x[2]]
    bh_reg_rosters.sort(key=lambda x: x[0])
    latest_bh_rid = bh_reg_rosters[-1][1] if bh_reg_rosters else None
    latest_ufl_year = ""
    if bh_reg_rosters:
        ym = re.search(r"(20\d{2})", bh_reg_rosters[-1][2])
        latest_ufl_year = ym.group(1) if ym else ""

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
                pos = pr.get("position") or p.get("position") or ""
                k = norm_football_name(nm)
                if not k:
                    continue
                if rid == latest_bh_rid:
                    cur_bh.add(k)
                else:
                    entry = bh_hist.setdefault(k, {"name": nm, "years": set(), "positions": set()})
                    if yr:
                        entry["years"].add(yr)
                    if pos:
                        entry["positions"].add(pos)

    battlehawks_players = []
    seen_bh = set()

    def is_nfl_practice_squad(p, gname):
        st = p.get("status") or {}
        st_type = str(st.get("type") or "").lower()
        st_name = str(st.get("name") or "").lower()
        return (
            "practice" in str(gname or "").lower()
            or st_type == "practice-squad"
            or "practice" in st_name
        )

    def fetch_nfl_stat_line(pid, pos, fallback="Active NFL Roster"):
        """Fetch accurate current-season NFL stats using ESPN's categorized /stats endpoint.

        Avoids column-name collisions (e.g., Rushing YDS vs Receiving YDS or Passing YDS vs Rushing YDS)
        that occur in /overview's flat labels array, and captures kick/punt returning production too.
        Returns (stat_season_str, stat_line_str).
        """
        def parse_num(v):
            s = str(v or "").replace(",", "").strip()
            if not s or s in ("-", "—", "--"):
                return None
            try:
                return float(s)
            except Exception:
                return None

        def is_nz(v):
            n = parse_num(v)
            if n is not None:
                return n != 0
            s = str(v or "").strip()
            return bool(s and s not in ("-", "—", "--", "0-0"))

        def fmt_int(n):
            return str(int(round(n)))

        def merge_cat_rows(labels, rows):
            """Pick combined row or sum multiple team rows for the same season."""
            if not rows:
                return []
            if len(rows) == 1:
                return [str(v).strip() for v in (rows[0].get("stats") or [])]
            tot_row = next((r for r in rows if not r.get("teamId") or str(r.get("teamSlug") or "").lower() == "tot"), None)
            if tot_row:
                return [str(v).strip() for v in (tot_row.get("stats") or [])]
            # Sum counting columns; keep last value for ratios/longs
            n_cols = len(labels)
            out = []
            for idx in range(n_cols):
                lbl = str(labels[idx] or "").strip().upper()
                vals = [str((r.get("stats") or [""] * n_cols)[idx]).strip() for r in rows if idx < len(r.get("stats") or [])]
                if lbl in ("AVG", "CMP%", "FG%", "RTG", "QBR", "LNG"):
                    out.append(vals[-1] if vals else "")
                elif "-" in (vals[0] if vals else ""):
                    # e.g., FG "12-14"
                    m_tot, a_tot = 0, 0
                    ok = True
                    for v in vals:
                        parts = v.split("-")
                        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                            m_tot += int(parts[0])
                            a_tot += int(parts[1])
                        else:
                            ok = False
                            break
                    out.append("%d-%d" % (m_tot, a_tot) if ok else (vals[-1] if vals else ""))
                else:
                    nums = [parse_num(v) for v in vals]
                    if any(x is not None for x in nums):
                        tot = sum(x for x in nums if x is not None)
                        out.append(str(tot if tot % 1 else int(tot)))
                    else:
                        out.append(vals[-1] if vals else "")
            return out

        def pair_unique(labels, vals):
            """First-occurrence dict for categories without duplicate needed keys."""
            d = {}
            for l, v in zip(labels, vals):
                k = str(l or "").strip().upper()
                if k and k not in d:
                    d[k] = str(v or "").strip()
            return d

        try:
            d = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/%s/stats"
                % pid
            )
            cats = d.get("categories") or []
            # Find the latest season year present across all categories (preferring current/recent season)
            years_seen = set()
            for c in cats:
                for st in c.get("statistics") or []:
                    yr = (st.get("season") or {}).get("year")
                    if yr:
                        years_seen.add(int(yr))
            if not years_seen:
                return str(now_year), fallback
            target_yr = max(years_seen)
            # Only display stats from current or immediately preceding NFL season
            if target_yr < now_year - 1:
                return str(now_year), fallback

            cat_data = {}
            gp_max = 0
            for c in cats:
                cname = str(c.get("name") or "").lower()
                labels = [str(l or "").strip().upper() for l in (c.get("labels") or [])]
                rows = [st for st in (c.get("statistics") or []) if (st.get("season") or {}).get("year") == target_yr]
                if not rows or not labels:
                    continue
                vals = merge_cat_rows(labels, rows)
                cat_data[cname] = (labels, vals)
                if labels and labels[0] == "GP" and vals:
                    gpn = parse_num(vals[0])
                    if gpn and int(gpn) > gp_max:
                        gp_max = int(gpn)

            bits = []

            # Kicking
            if pos in ("PK", "K") and "kicking" in cat_data:
                kmap = pair_unique(*cat_data["kicking"])
                if is_nz(kmap.get("FG")):
                    if gp_max:
                        bits.append("%d GP" % gp_max)
                    fg_str = "%s FG" % kmap["FG"]
                    if is_nz(kmap.get("FG%")):
                        fg_str += " (%s%%)" % kmap["FG%"]
                    bits.append(fg_str)
                    if is_nz(kmap.get("XPM")) or is_nz(kmap.get("XPA")):
                        bits.append("%s-%s XP" % (kmap.get("XPM", "0"), kmap.get("XPA", "0")))
                    if is_nz(kmap.get("PTS")):
                        bits.append("%s PTS" % kmap["PTS"])
                    return str(target_yr), " · ".join(bits)

            # Punting
            if pos == "P" and "punting" in cat_data:
                pmap = pair_unique(*cat_data["punting"])
                if is_nz(pmap.get("PUNTS")) or is_nz(pmap.get("NO")):
                    if gp_max:
                        bits.append("%d GP" % gp_max)
                    cnt = pmap.get("PUNTS") or pmap.get("NO")
                    bits.append("%s P" % cnt)
                    if is_nz(pmap.get("AVG")):
                        bits.append("%s AVG" % pmap["AVG"])
                    if is_nz(pmap.get("IN20")):
                        bits.append("%s IN20" % pmap["IN20"])
                    return str(target_yr), " · ".join(bits)

            # Passing (QBs or anyone with pass attempts)
            if "passing" in cat_data:
                pmap = pair_unique(*cat_data["passing"])
                if is_nz(pmap.get("ATT")):
                    if gp_max:
                        bits.append("%d GP" % gp_max)
                    bits.append("%s/%s" % (pmap.get("CMP", "0"), pmap["ATT"]))
                    bits.append("%s YDS" % pmap.get("YDS", "0"))
                    bits.append("%s TD" % pmap.get("TD", "0"))
                    if is_nz(pmap.get("INT")):
                        bits.append("%s INT" % pmap["INT"])
                    if "rushing" in cat_data:
                        rmap = pair_unique(*cat_data["rushing"])
                        if is_nz(rmap.get("TD")):
                            bits.append("%s RUSH TD" % rmap["TD"])
                    return str(target_yr), " · ".join(bits)

            # Parse Returning cleanly (PR block before KRFC, KR block at second ATT/YDS/TD)
            pr_att = pr_yds = pr_td = 0
            kr_att = kr_yds = kr_td = 0
            if "returning" in cat_data:
                r_lbls, r_vals = cat_data["returning"]
                att_idxs = [i for i, l in enumerate(r_lbls) if l == "ATT"]
                if len(att_idxs) >= 2:
                    i_pr, i_kr = att_idxs[0], att_idxs[1]
                    pr_att = parse_num(r_vals[i_pr]) or 0
                    pr_yds = parse_num(r_vals[i_pr + 1]) if i_pr + 1 < len(r_vals) else 0
                    pr_td = parse_num(r_vals[i_pr + 2]) if i_pr + 2 < len(r_vals) else 0
                    kr_att = parse_num(r_vals[i_kr]) or 0
                    kr_yds = parse_num(r_vals[i_kr + 1]) if i_kr + 1 < len(r_vals) else 0
                    kr_td = parse_num(r_vals[i_kr + 2]) if i_kr + 2 < len(r_vals) else 0
                elif len(att_idxs) == 1:
                    i_kr = att_idxs[0]
                    kr_att = parse_num(r_vals[i_kr]) or 0
                    kr_yds = parse_num(r_vals[i_kr + 1]) if i_kr + 1 < len(r_vals) else 0
                    kr_td = parse_num(r_vals[i_kr + 2]) if i_kr + 2 < len(r_vals) else 0

            # Offensive skill positions (Rushing + Receiving + Returning)
            is_def_pos = football_pos_group(pos) in ("DL", "LB", "DB")
            if not is_def_pos:
                if "rushing" in cat_data:
                    rmap = pair_unique(*cat_data["rushing"])
                    if is_nz(rmap.get("CAR")):
                        bits.append("%s CAR · %s YDS" % (rmap["CAR"], rmap.get("YDS", "0")))
                        if is_nz(rmap.get("TD")):
                            bits.append("%s RUSH TD" % rmap["TD"])
                if "receiving" in cat_data:
                    recmap = pair_unique(*cat_data["receiving"])
                    if is_nz(recmap.get("REC")):
                        bits.append("%s REC · %s YDS" % (recmap["REC"], recmap.get("YDS", "0")))
                        if is_nz(recmap.get("TD")):
                            bits.append("%s REC TD" % recmap["TD"])
                if kr_att > 0:
                    kr_s = "%s KR · %s YDS" % (fmt_int(kr_att), fmt_int(kr_yds or 0))
                    if kr_td and kr_td > 0:
                        kr_s += " · %s TD" % fmt_int(kr_td)
                    bits.append(kr_s)
                if pr_att > 0:
                    pr_s = "%s PR · %s YDS" % (fmt_int(pr_att), fmt_int(pr_yds or 0))
                    if pr_td and pr_td > 0:
                        pr_s += " · %s TD" % fmt_int(pr_td)
                    bits.append(pr_s)
                if bits:
                    if gp_max:
                        bits.insert(0, "%d GP" % gp_max)
                    return str(target_yr), " · ".join(bits)

            # Defense (plus kick/punt returns if a DB returns kicks like Sean Fresch)
            if "defensive" in cat_data:
                dmap = pair_unique(*cat_data["defensive"])
                if is_nz(dmap.get("TOT")) or is_nz(dmap.get("SACK")) or is_nz(dmap.get("INT")) or is_nz(dmap.get("PD")):
                    if gp_max:
                        bits.append("%d GP" % gp_max)
                    if is_nz(dmap.get("TOT")):
                        bits.append("%s TKL" % dmap["TOT"])
                    if is_nz(dmap.get("SACK")):
                        bits.append("%s SACK" % dmap["SACK"])
                    if is_nz(dmap.get("INT")):
                        bits.append("%s INT" % dmap["INT"])
                    if is_nz(dmap.get("PD")):
                        bits.append("%s PD" % dmap["PD"])
                    if is_nz(dmap.get("FF")):
                        bits.append("%s FF" % dmap["FF"])
                    if kr_att > 0:
                        bits.append("%s KR · %s YDS" % (fmt_int(kr_att), fmt_int(kr_yds or 0)))
                    if pr_att > 0:
                        bits.append("%s PR · %s YDS" % (fmt_int(pr_att), fmt_int(pr_yds or 0)))
                    return str(target_yr), " · ".join(bits)

            # Pure returner or GP-only appearance (e.g. OL / ST)
            if kr_att > 0 or pr_att > 0:
                if gp_max:
                    bits.append("%d GP" % gp_max)
                if kr_att > 0:
                    bits.append("%s KR · %s YDS" % (fmt_int(kr_att), fmt_int(kr_yds or 0)))
                if pr_att > 0:
                    bits.append("%s PR · %s YDS" % (fmt_int(pr_att), fmt_int(pr_yds or 0)))
                return str(target_yr), " · ".join(bits)

            if gp_max > 0:
                return str(target_yr), "%d GP" % gp_max
        except Exception:
            pass
        return str(now_year), fallback

    # 4a. Former Battlehawks active in the NFL right now (with position-group guard)
    for k, h in bh_hist.items():
        if k in nfl_by_name:
            for t, p, gname in nfl_by_name[k]:
                pos = (p.get("position") or {}).get("abbreviation") or ""
                if not football_positions_compatible(h["positions"], pos):
                    continue
                seen_bh.add(k)
                yrs = sorted(h["years"])
                headshot = (p.get("headshot") or {}).get("href") or ""
                pid = str(p.get("id") or k)
                is_ps = is_nfl_practice_squad(p, gname)
                fallback_lbl = "" if is_ps else "Active NFL Roster"
                stat_yr, stat_line = fetch_nfl_stat_line(pid, pos, fallback_lbl)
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
                        "practiceSquad": is_ps,
                        "freeAgent": False,
                        "lastClub": "",
                        "position": pos,
                        "jersey": str(p.get("jersey") or ""),
                        "age": p.get("age") or calc_age(p.get("dateOfBirth")),
                        "statSeason": stat_yr if stat_line else "",
                        "statLine": stat_line,
                        "profileUrl": "https://www.espn.com/nfl/player/_/id/%s" % pid,
                        "sortScore": round((115 if is_ps else 130) + len(yrs) * 20, 1),
                    }
                )
                break

    # 4b. Former Battlehawks active in the CFL right now (all 9 CFL teams)
    # Fetch Wikipedia Category:St. Louis Battlehawks players for exact article-title disambiguation
    # (prevents same-name collisions like CFL DT Mike Rose vs Battlehawks LB Mike Rose, AND catches mid-season signings!)
    bh_wiki_cat = set()
    try:
        cat_d = get_json(
            "https://en.wikipedia.org/w/api.php?action=query&list=categorymembers&cmtitle=Category:St._Louis_Battlehawks_players&cmlimit=500&format=json"
        )
        for m in (cat_d.get("query") or {}).get("categorymembers") or []:
            if m.get("title"):
                bh_wiki_cat.add(m["title"])
    except Exception:
        pass

    cfl_candidates = []
    for k, clist in cfl_by_name.items():
        if k in cur_bh or k in seen_bh:
            continue
        for c in clist:
            wt = c.get("wikiTitle") or ""
            in_cat = bool(wt and wt in bh_wiki_cat)
            in_hist = k in bh_hist
            if not in_cat and not in_hist:
                continue
            # If Wikipedia explicitly disambiguated this person and they are NOT in the Battlehawks category, skip!
            if bh_wiki_cat and wt and not in_cat and "(" in wt:
                continue
            if not in_cat and in_hist and not football_positions_compatible(bh_hist[k]["positions"], c["pos"]):
                continue
            cfl_candidates.append((k, c))
            break

    # Resolve Battlehawks years from Wikipedia infobox for any CFL match found via category but missing from final rosters
    need_years = [c["wikiTitle"] for k, c in cfl_candidates if k not in bh_hist and c.get("wikiTitle")]
    cat_years_map = {}
    if need_years:
        try:
            wt_map = wiki_batch_wikitext(need_years)
            for title, wt in wt_map.items():
                yrs_found = set()
                for m in re.finditer(r"(202\d)[^\n]{0,40}St\.\s*Louis\s*Battle[Hh]awks", wt):
                    yrs_found.add(m.group(1))
                for m in re.finditer(r"St\.\s*Louis\s*Battle[Hh]awks[^\n]{0,40}(202\d)", wt):
                    yrs_found.add(m.group(1))
                if yrs_found:
                    cat_years_map[title] = sorted(yrs_found)
        except Exception:
            pass

    for k, c in cfl_candidates:
        seen_bh.add(k)
        h = bh_hist.get(k) or {"years": set(), "positions": set()}
        yrs = sorted(set(h["years"]) | set(cat_years_map.get(c.get("wikiTitle") or "", [])))
        pos = c["pos"] or (sorted(h["positions"])[0] if h["positions"] else "")
        battlehawks_players.append(
            {
                "id": "bh-cfl-%s" % re.sub(r"\W+", "-", k),
                "name": c["name"],
                "initials": initials_for(c["name"]),
                "headshot": "",
                "formerTeamKey": "battlehawks",
                "formerTeam": "St. Louis Battlehawks",
                "formerTeamShort": "Battlehawks",
                "formerLeague": "UFL / XFL",
                "teamClass": "team-battlehawks",
                "stlTenure": fmt_year_span(yrs) or "XFL / UFL",
                "stlLastYear": int(yrs[-1]) if yrs else 2023,
                "stlSeasons": len(yrs) or 1,
                "currentTeam": c["team"],
                "currentTeamAbbr": c["abbr"],
                "currentLeague": "CFL",
                "freeAgent": False,
                "lastClub": "",
                "position": pos,
                "jersey": c["jersey"],
                "age": None,
                "statSeason": str(now_year),
                "statLine": c["statusLabel"],
                "profileUrl": c["url"],
                "sortScore": round(95 + (len(yrs) or 1) * 20, 1),
            }
        )

    # 4c. Former Battlehawks on OTHER UFL teams' current (latest_ufl_year) rosters
    other_current = {}
    for tid, rlist in other_rosters_by_team.items():
        rlist.sort(key=lambda x: x[0])
        # Use latest season matching latest_ufl_year (avoids folded teams' old rosters)
        cand = [x for x in rlist if latest_ufl_year and latest_ufl_year in x[2]]
        chosen = cand[-1] if cand else rlist[-1]
        other_current[tid] = chosen

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {ex.submit(fetch_ufl_roster, info[1]): (tid, info[2]) for tid, info in other_current.items()}
        for fut in concurrent.futures.as_completed(futs):
            tid, stitle = futs[fut]
            tm = ufl_teams.get(tid) or {"name": "UFL Team", "abbr": "UFL"}
            for pr in fut.result():
                p = pr.get("player") or {}
                nm = (p.get("full_name") or "").strip()
                k = norm_football_name(nm)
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
                            "sortScore": round(65 + len(yrs) * 20, 1),
                        }
                    )

    print("  Battlehawks active alumni (NFL + CFL + UFL): %d" % len(battlehawks_players))

    # --- St. Louis Rams (1995-2015 STL era) still active in NFL ---
    # Use debutYear <= 2015 (or 10+ accrued years) so unretired STL-era vets
    # like Aaron Donald (debut 2014, 10 accrued years after sitting out 2024-25)
    # are included; check_stl_ram verifies actual <=2015 St. Louis Rams tenure.
    vets = [
        (t, p, gname)
        for t, p, gname in nfl_all
        if ((p.get("experience") or {}).get("years") or 0) >= 10
        or (p.get("debutYear") and int(p["debutYear"]) <= 2015)
    ]

    # Also cross-check Wikipedia 2010-2015 St. Louis Rams rosters (catches OL/P/LS whose ESPN stats lack early years)
    wiki_rams = {}
    try:
        r_wt = wiki_batch_wikitext(["%d St. Louis Rams season" % yr for yr in range(2010, 2016)])
        for title, wt in r_wt.items():
            yr = int(re.search(r"(20\d{2})", title).group(1))
            m = re.search(r"={2,3}\s*(?:Final\s+)?Roster\s*={2,3}(.*?)(?:\n==[^=]|$)", wt, re.I | re.S)
            sec = m.group(1) if m else ""
            for pm in re.finditer(r"\{\{(?:NFLplayer|player)\|[^|]*\|([^|}]+)", sec, re.I):
                nm = pm.group(1).strip()
                wiki_rams.setdefault(norm_football_name(nm), set()).add(yr)
            for lm in re.finditer(r"\*\s*(?:\d+|--|\{\{[^}]+\}\})\s*\[\[(?:[^|\]]+\|)?([A-Z][^\]]+?)\]\]", sec):
                nm = re.sub(r"\s*\([^)]*\)$", "", lm.group(1)).strip()
                wiki_rams.setdefault(norm_football_name(nm), set()).add(yr)
    except Exception:
        pass

    def check_stl_ram(item):
        t, p, gname = item
        pid = p.get("id")
        if not pid:
            return None
        yrs = set(wiki_rams.get(norm_football_name(p.get("displayName")), set()))
        try:
            d = get_json(
                "https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/%s/stats"
                % pid
            )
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
        except Exception:
            pass
        if yrs:
            return (t, p, gname, sorted(yrs))
        return None

    rams_players = []
    seen_rams = set()
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(check_stl_ram, vets):
            if not res:
                continue
            t, p, gname, yrs = res
            pid = str(p.get("id"))
            if pid in seen_rams:
                continue
            seen_rams.add(pid)
            pos = (p.get("position") or {}).get("abbreviation") or ""
            exp = (p.get("experience") or {}).get("years")
            is_ps = is_nfl_practice_squad(p, gname)
            fallback_lbl = "" if is_ps else ("NFL Yr %s · Active Roster" % exp if exp else "Active NFL Roster")
            stat_yr, stat_line = fetch_nfl_stat_line(pid, pos, fallback_lbl)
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
                    "practiceSquad": is_ps,
                    "freeAgent": False,
                    "lastClub": "",
                    "position": pos,
                    "jersey": str(p.get("jersey") or ""),
                    "age": p.get("age") or calc_age(p.get("dateOfBirth")),
                    "statSeason": stat_yr if stat_line else "",
                    "statLine": stat_line,
                    "profileUrl": "https://www.espn.com/nfl/player/_/id/%s" % pid,
                    "sortScore": round((85 if is_ps else 100) + len(yrs) * 20, 1),
                }
            )

    # Also check St. Louis Rams 2010-2015 wiki alumni against active CFL rosters,
    # verifying the player's EXACT Wikipedia article is in Category:St. Louis Rams players
    # (prevents same-name collisions like BC Lions RB James Butler vs Rams S James Butler).
    rams_seen_names = {norm_football_name(p["name"]) for p in rams_players}
    rams_cfl_cands = []
    for k, yrs_set in wiki_rams.items():
        if k in rams_seen_names or k in nfl_retired_names or k not in cfl_by_name:
            continue
        for c in cfl_by_name[k]:
            if c.get("wikiTitle"):
                rams_cfl_cands.append((k, yrs_set, c))
                break

    if rams_cfl_cands:
        verified_rams_titles = set()
        try:
            q_titles = "|".join(c["wikiTitle"] for _, _, c in rams_cfl_cands[:50])
            cat_q = urllib.parse.urlencode(
                {
                    "action": "query",
                    "prop": "categories",
                    "clcategories": "Category:St. Louis Rams players",
                    "titles": q_titles,
                    "format": "json",
                }
            )
            cat_d = get_json("https://en.wikipedia.org/w/api.php?" + cat_q, timeout=14)
            for pg in ((cat_d.get("query") or {}).get("pages") or {}).values():
                cats = pg.get("categories") or []
                if any("st. louis rams players" in (ct.get("title") or "").lower() for ct in cats):
                    verified_rams_titles.add(pg.get("title"))
        except Exception:
            pass

        for k, yrs_set, c in rams_cfl_cands:
            if c.get("wikiTitle") not in verified_rams_titles:
                continue
            rams_seen_names.add(k)
            yrs = sorted(yrs_set)
            rams_players.append(
                {
                    "id": "rams-cfl-%s" % re.sub(r"\W+", "-", k),
                    "name": c["name"],
                    "initials": initials_for(c["name"]),
                    "headshot": "",
                    "formerTeamKey": "rams",
                    "formerTeam": "St. Louis Rams",
                    "formerTeamShort": "Rams",
                    "formerLeague": "NFL",
                    "teamClass": "team-rams",
                    "stlTenure": fmt_year_span(yrs),
                    "stlLastYear": yrs[-1] if yrs else 2015,
                    "stlSeasons": len(yrs),
                    "currentTeam": c["team"],
                    "currentTeamAbbr": c["abbr"],
                    "currentLeague": "CFL",
                    "freeAgent": False,
                    "lastClub": "",
                    "position": c["pos"],
                    "jersey": c["jersey"],
                    "age": None,
                    "statSeason": str(now_year),
                    "statLine": c["statusLabel"],
                    "profileUrl": c["url"],
                    "sortScore": round(65 + len(yrs) * 20, 1),
                }
            )

    print("  St. Louis Rams active alumni: %d" % len(rams_players))
    return battlehawks_players, rams_players


# ---------------------------------------------------------------------------
# 6. ST. LOUIS AMBUSH (MASL / DigitalShift API — ALL historical seasons)
# ---------------------------------------------------------------------------
def build_ambush():
    print("Fetching Ambush alumni across all MASL seasons via DigitalShift API...")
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
            timeout=14,
            headers={"Authorization": 'ticket="%s"' % ticket, "Accept": "application/json"},
        )

    def parse_roster_html(h):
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

    other_masl_teams = []
    seen_masl_tids = {680522}
    try:
        with open(AMBUSH_DATA_PATH, "r", encoding="utf-8") as f:
            amb_json = json.load(f)
        for st_row in amb_json.get("standings") or []:
            tid = st_row.get("teamId")
            if tid and int(tid) not in seen_masl_tids:
                seen_masl_tids.add(int(tid))
                other_masl_teams.append((int(tid), st_row.get("name") or "", st_row.get("abbr") or "MASL"))
    except Exception:
        pass

    # Live DigitalShift standings fallback/supplement so new or rebranded MASL teams
    # are always discovered automatically even if ambush.json is stale or absent.
    try:
        cur_st_html = ds_get("partials/stats/standings/table?league_id=192&season_id=%s" % cur_sid).get("content") or ""
        for tm_m in re.finditer(r'href="[^"]*/team/(\d+)[^"]*"[^>]*>(.*?)</a>', cur_st_html, re.I | re.S):
            tid = int(tm_m.group(1))
            if tid in seen_masl_tids:
                continue
            tname = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", tm_m.group(2)))).strip()
            if not tname or len(tname) < 3 or tname.isdigit():
                continue
            seen_masl_tids.add(tid)
            words = [w for w in re.split(r"\s+", tname) if w]
            abbr = ("".join(w[0] for w in words[:3]) if len(words) >= 2 else tname[:3]).upper()
            other_masl_teams.append((tid, tname, abbr))
    except Exception:
        pass
    if not other_masl_teams:
        return []

    try:
        cur_amb_list = parse_roster_html(
            ds_get("partials/stats/team/roster?team_id=680522").get("content") or ""
        )
        cur_amb = {p["key"] for p in cur_amb_list}
    except Exception:
        cur_amb = set()

    # Fetch ALL prior Ambush seasons (2014-2015 through last season) in parallel
    prior_seasons = [o for o in s_opts if o.get("id") != cur_sid]

    def fetch_prior_ambush(opt):
        sid = opt.get("id")
        sname = opt.get("name") or ""
        yr_m = re.match(r"(\d{4})-(\d{4})", sname)
        yr_lbl = ("%s–%s" % (yr_m.group(1), yr_m.group(2)[2:])) if yr_m else sname
        yr_end = int(yr_m.group(2)) if yr_m else (int(sname) if sname.isdigit() else 0)
        try:
            st_html = ds_get("partials/stats/standings/table?league_id=192&season_id=%s" % sid).get("content") or ""
            m = re.search(r"/team/(\d+)(?:(?!/team/).){0,300}Ambush", st_html, re.I | re.S)
            if not m:
                return []
            old_tid = m.group(1)
            r_html = ds_get("partials/stats/team/roster?team_id=%s" % old_tid).get("content") or ""
            return [(p, yr_lbl, yr_end) for p in parse_roster_html(r_html)]
        except Exception:
            return []

    amb_hist = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for rows in ex.map(fetch_prior_ambush, prior_seasons):
            for p, yr_lbl, yr_end in rows:
                entry = amb_hist.setdefault(p["key"], {"name": p["name"], "seasons": [], "lastYear": 0})
                entry["seasons"].append(yr_lbl)
                if yr_end > entry["lastYear"]:
                    entry["lastYear"] = yr_end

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
        city_names = {norm_name(p.get("name") or "") for p in all_players if p.get("formerTeamKey") == "city-sc"}
        c2 = build_city2(now_year, city_names)
        all_players.extend(c2)
        counts["city2"] = len(c2)
    except Exception as e:
        print("WARN city2 failed: %s" % e, file=sys.stderr)
        counts["city2"] = 0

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

    team_rank = {
        "cardinals": 0,
        "blues": 1,
        "city-sc": 2,
        "city2": 3,
        "battlehawks": 4,
        "ambush": 5,
        "rams": 6,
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
    tmp = DATA_PATH + ".%d.tmp" % os.getpid()
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.replace(tmp, DATA_PATH)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise

    print("Wrote %s (%d active former St. Louis players)" % (DATA_PATH, len(all_players)))
    print("Breakdown:", counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
