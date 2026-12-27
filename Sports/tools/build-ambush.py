#!/usr/bin/env python3
"""Fetch live St. Louis Ambush (MASL) data from DigitalShift + official RSS.

Sources:
- DigitalShift Stats API (https://web.api.digitalshift.ca)
  - team_id=680522, league_id=192
  - filters, standings/table, schedule/table (&all=1), game/boxscore,
    team/stats, team/roster
- Official St. Louis Ambush News RSS (https://www.stlambush.com/news.rss)

Stdlib only. On total failure writes nothing and exits non-zero.
"""
import html as html_mod
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime

API_BASE = "https://web.api.digitalshift.ca"
CLIENT_SERVICE_ID = "f6f8a8f7-869b-457d-b9fb-14cc859f6e4d"
TEAM_ID = 680522
LEAGUE_ID = 192
NEWS_RSS_URL = "https://www.stlambush.com/news.rss"
UA = {"User-Agent": "stljakeh.github.io-ambush/1.0"}

MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
              "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
WEEKDAY_ABBR = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

TEAM_ABBR_MAP = {
    "ambush": "STL",
    "comets": "KC",
    "blast": "BAL",
    "wave": "MKE",
    "sockers": "SD",
    "sidekicks": "DAL",
    "tropics": "FLA",
    "utopia": "UT",
    "outlaws": "TEX",
    "savage": "CUU",
    "stratus": "STR",
    "stars": "TAC",
    "empire": "EMP",
    "heat": "HAR",
    "utica": "UCFC",
    "city": "UCFC",
    "flash": "MON",
}


def strip_tags(s):
    txt = re.sub(r"<[^>]+>", " ", s or "")
    txt = html_mod.unescape(txt)
    return re.sub(r"\s+", " ", txt).strip()


def clean_cell(s):
    txt = strip_tags(s)
    txt = txt.replace("\u2010", "-").replace("&hyphen;", "-")
    return re.sub(r"\s*-\s*", "-", txt).strip() if " - " in txt else txt


def login_ticket():
    payload = json.dumps({"client_service_id": CLIENT_SERVICE_ID}).encode("utf-8")
    req = urllib.request.Request(
        API_BASE + "/login",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            **UA,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    ticket = (data.get("ticket") or {}).get("hash")
    if not ticket:
        raise RuntimeError("DigitalShift login returned no ticket")
    return ticket


def ds_get(path, ticket, timeout=15):
    url = API_BASE + "/" + path.lstrip("/")
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": 'ticket="%s"' % ticket,
            "Accept": "application/json",
            **UA,
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def team_abbr(full_name, short_name=""):
    low = (full_name or "").lower()
    slow = (short_name or "").lower()
    if "ambush" in low or "ambush" in slow:
        return "STL"
    for k, v in TEAM_ABBR_MAP.items():
        if k in slow or k in low:
            return v
    words = [w for w in re.split(r"\s+", (short_name or full_name or "").strip()) if w]
    if words:
        return words[0][:3].upper()
    return "OPP"


def parse_tables(html_str):
    out = []
    for tbl in re.findall(r"<table[^>]*>(.*?)</table>", html_str or "", re.S):
        rows = []
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.S):
            cells = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)
            if cells:
                rows.append((tr, cells))
        if rows:
            out.append(rows)
    return out


def parse_int(val, default=0):
    s = re.sub(r"[^0-9\-]", "", str(val or ""))
    try:
        return int(s)
    except Exception:
        return default


def parse_float(val, default=0.0):
    s = re.sub(r"[^0-9.\-]", "", str(val or ""))
    try:
        return float(s)
    except Exception:
        return default


def parse_standings(standings_html):
    tables = parse_tables(standings_html)
    if not tables:
        return [], None
    rows = tables[0]
    headers = [strip_tags(c).lower() for c in rows[0][1]]

    def col_idx(names):
        for n in names:
            if n in headers:
                return headers.index(n)
        return -1

    i_rk = col_idx(["rk", "#"])
    i_team = col_idx(["team"])
    i_gp = col_idx(["gp"])
    i_w = col_idx(["w"])
    i_l = col_idx(["l"])
    i_ot = col_idx(["ot", "otl"])
    i_pts = col_idx(["pts"])
    i_rw = col_idx(["rw"])
    i_gf = col_idx(["gf"])
    i_ga = col_idx(["ga"])
    i_diff = col_idx(["diff"])
    i_home = col_idx(["home"])
    i_away = col_idx(["away"])
    i_strk = col_idx(["streak", "strk"])

    entries = []
    ambush_row = None
    for tr_raw, cells_raw in rows[1:]:
        cells = [strip_tags(c) for c in cells_raw]
        if len(cells) < 6:
            continue
        team_cell_html = cells_raw[i_team] if i_team >= 0 else cells_raw[1]
        tid_m = re.search(r"/team/(\d+)", team_cell_html)
        tid = int(tid_m.group(1)) if tid_m else None
        logo_m = re.search(r'<img[^>]+src="([^"]+)"', team_cell_html)
        logo = html_mod.unescape(logo_m.group(1)) if logo_m else ""

        span_texts = [strip_tags(x) for x in re.findall(r"<span[^>]*>(.*?)</span>", team_cell_html, re.S)]
        span_texts = [t for t in span_texts if t and t.lower() not in ("x", "y", "z", "o", "w")]
        raw_team_txt = strip_tags(team_cell_html)
        clinch_m = re.match(r"^([xyzo])\s+", raw_team_txt)
        clinch = clinch_m.group(1) if clinch_m else ""
        if clinch:
            raw_team_txt = raw_team_txt[len(clinch):].strip()

        full_name = span_texts[0] if span_texts else raw_team_txt
        short_name = span_texts[1] if len(span_texts) > 1 else full_name.split()[-1]
        if full_name.endswith(" " + short_name) and full_name.count(short_name) > 1:
            full_name = full_name[:-len(short_name)].strip()

        rk = parse_int(cells[i_rk], len(entries) + 1) if i_rk >= 0 else len(entries) + 1
        gp = parse_int(cells[i_gp]) if i_gp >= 0 else 0
        w = parse_int(cells[i_w]) if i_w >= 0 else 0
        l = parse_int(cells[i_l]) if i_l >= 0 else 0
        otl = parse_int(cells[i_ot]) if i_ot >= 0 else 0
        pts = parse_int(cells[i_pts]) if i_pts >= 0 else 0
        rw = parse_int(cells[i_rw]) if i_rw >= 0 else 0
        gf = parse_int(cells[i_gf]) if i_gf >= 0 else 0
        ga = parse_int(cells[i_ga]) if i_ga >= 0 else 0
        diff_str = cells[i_diff] if i_diff >= 0 else str(gf - ga)
        home_split = clean_cell(cells[i_home]) if i_home >= 0 else ""
        away_split = clean_cell(cells[i_away]) if i_away >= 0 else ""
        streak_raw = cells[i_strk] if i_strk >= 0 else ""
        streak = re.sub(r"\s+", "", streak_raw)

        row = {
            "rank": rk,
            "teamId": tid,
            "name": full_name,
            "shortName": short_name,
            "abbr": team_abbr(full_name, short_name),
            "logo": logo,
            "clinched": clinch,
            "gp": gp,
            "wins": w,
            "losses": l,
            "otl": otl,
            "points": pts,
            "rw": rw,
            "gf": gf,
            "ga": ga,
            "diff": diff_str,
            "home": home_split,
            "away": away_split,
            "streak": streak,
        }
        entries.append(row)
        if tid == TEAM_ID or "ambush" in full_name.lower():
            ambush_row = row

    return entries, ambush_row


def format_short_date(iso_str):
    if not iso_str:
        return ""
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        # DigitalShift datetime_tz is UTC; convert to US Central (-6 / local date fallback)
        # Keep YYYY-MM-DD from original date if provided separately; this formats dt.
        return "%s %d" % (MONTH_ABBR[dt.month - 1], dt.day)
    except Exception:
        return ""


def parse_schedule_json(schedule_html):
    m = re.search(r'ng-init="ctrl\.schedule=(\[.*?\])"', schedule_html or "", re.S)
    if not m:
        return []
    raw_json = html_mod.unescape(m.group(1))
    try:
        return json.loads(raw_json)
    except Exception:
        return []


def summarize_game(g):
    is_home = int(g.get("home_team_id") or 0) == TEAM_ID
    opp_id = g.get("away_team_id") if is_home else g.get("home_team_id")
    opp_name = g.get("away_team") if is_home else g.get("home_team")
    opp_short = g.get("away_team_short") if is_home else g.get("home_team_short")
    opp_logos = (g.get("away_team_logo_url") if is_home else g.get("home_team_logo_url")) or {}
    our_logos = (g.get("home_team_logo_url") if is_home else g.get("away_team_logo_url")) or {}

    our_score = g.get("home_score") if is_home else g.get("away_score")
    opp_score = g.get("away_score") if is_home else g.get("home_score")
    our_shots = g.get("home_shots") if is_home else g.get("away_shots")
    opp_shots = g.get("away_shots") if is_home else g.get("home_shots")

    status = str(g.get("status") or "").strip()
    is_final = status.lower().startswith("final")
    is_not_started = status.lower() in ("not started", "scheduled", "pregame", "")
    is_live = (not is_final) and (not is_not_started) and not re.search(r"postpon|cancel|suspend", status, re.I)

    res = None
    cls = ""
    if is_final and our_score is not None and opp_score is not None:
        if our_score > opp_score:
            res, cls = "W", "win"
        elif our_score < opp_score:
            res = "OTL" if (g.get("overtime") or g.get("shootout")) else "L"
            cls = "loss"
        else:
            res, cls = "D", "draw"

    date_part = g.get("date") or ""
    date_label = ""
    if re.match(r"^\d{4}-\d{2}-\d{2}$", date_part):
        _, mo, dy = date_part.split("-")
        date_label = "%s %d" % (MONTH_ABBR[int(mo) - 1], int(dy))

    opp_abbr = team_abbr(opp_name, opp_short)
    vs = "vs" if is_home else "@"
    text = ""
    if is_final and res:
        ot_tag = " SO" if g.get("shootout") else (" OT" if g.get("overtime") else "")
        res_word = "W" if res == "W" else ("OTL" if res == "OTL" else ("L" if res == "L" else "D"))
        text = "%s %d-%d%s %s %s" % (res_word, our_score, opp_score, ot_tag, vs, opp_name or opp_abbr)
        if date_label:
            text += " \u00b7 " + date_label

    return {
        "gameId": g.get("game_id"),
        "date": g.get("date"),
        "time": g.get("time"),
        "datetimeTz": g.get("datetime_tz"),
        "status": status,
        "isFinal": is_final,
        "isLive": is_live,
        "isHome": is_home,
        "gameType": g.get("game_type") or "Regular Season",
        "overtime": bool(g.get("overtime")),
        "shootout": bool(g.get("shootout")),
        "ourTeamId": TEAM_ID,
        "ourName": g.get("home_team") if is_home else g.get("away_team"),
        "ourShort": "Ambush",
        "ourAbbr": "STL",
        "ourLogo": our_logos.get("100") or our_logos.get("full") or "",
        "oppId": opp_id,
        "oppName": opp_name or "",
        "oppShort": opp_short or "",
        "oppAbbr": opp_abbr,
        "oppLogo": opp_logos.get("100") or opp_logos.get("full") or "",
        "ourScore": our_score,
        "oppScore": opp_score,
        "ourShots": our_shots,
        "oppShots": opp_shots,
        "homeTeam": g.get("home_team"),
        "homeAbbr": team_abbr(g.get("home_team"), g.get("home_team_short")),
        "homeScore": g.get("home_score"),
        "awayTeam": g.get("away_team"),
        "awayAbbr": team_abbr(g.get("away_team"), g.get("away_team_short")),
        "awayScore": g.get("away_score"),
        "venue": g.get("facility_short") or g.get("facility") or "",
        "watchUrl": g.get("watch_live_url") or "",
        "ticketsUrl": g.get("tickets_url") or "",
        "attendance": g.get("attendance"),
        "result": res,
        "cls": cls,
        "text": text,
    }


def parse_box_score(box_html, game_summary):
    tables = parse_tables(box_html)
    if not tables or not game_summary:
        return None

    away_name = game_summary["awayTeam"]
    home_name = game_summary["homeTeam"]
    away_abbr = game_summary["awayAbbr"]
    home_abbr = game_summary["homeAbbr"]
    stl_is_home = game_summary["isHome"]
    away_id = str(TEAM_ID) if not stl_is_home else str(game_summary["oppId"] or "opp")
    home_id = str(TEAM_ID) if stl_is_home else str(game_summary["oppId"] or "opp")

    parts = []
    shots_team_stats = []
    scoring = []
    attendance = game_summary.get("attendance")

    # Table 0: Period scoring (['Team', '1st', '2nd', '3rd', '4th', ... 'T'])
    # Table 1: Period shots (['Team', '1st', '2nd', '3rd', '4th', ... 'T'])
    seen_scoring_tbl = False
    seen_shots_tbl = False
    seen_goals_tbl = False

    for rows in tables:
        hdrs = [strip_tags(c) for c in rows[0][1]]
        hlow = [h.lower() for h in hdrs]

        # Period table (scoring first, shots second)
        if len(hdrs) >= 5 and hlow[0] == "team" and ("1st" in hlow or "q1" in hlow) and len(rows) >= 3:
            if not seen_scoring_tbl:
                seen_scoring_tbl = True
                r1 = [strip_tags(c) for c in rows[1][1]]
                r2 = [strip_tags(c) for c in rows[2][1]]
                r1_is_away = (r1[0].lower() == (away_name or "").lower()) or ("ambush" not in r1[0].lower() and stl_is_home)
                away_r, home_r = (r1, r2) if r1_is_away else (r2, r1)
                for idx in range(1, len(hdrs)):
                    lbl = hdrs[idx]
                    if lbl.upper() in ("T", "TOT", "TOTAL", "FINAL"):
                        lbl = "T"
                    parts.append({
                        "label": lbl,
                        "away": away_r[idx] if idx < len(away_r) else "0",
                        "home": home_r[idx] if idx < len(home_r) else "0",
                    })
                continue
            elif not seen_shots_tbl:
                seen_shots_tbl = True
                r1 = [strip_tags(c) for c in rows[1][1]]
                r2 = [strip_tags(c) for c in rows[2][1]]
                r1_is_away = (r1[0].lower() == (away_name or "").lower()) or ("ambush" not in r1[0].lower() and stl_is_home)
                away_r, home_r = (r1, r2) if r1_is_away else (r2, r1)
                shots_team_stats = [
                    {"abbr": away_abbr, "ours": not stl_is_home, "label": "Shots", "value": away_r[-1]},
                    {"abbr": home_abbr, "ours": stl_is_home, "label": "Shots", "value": home_r[-1]},
                ]
                continue

        # Scoring plays table
        if not seen_goals_tbl and "period" in hlow and "scorer (assists)" in hlow:
            seen_goals_tbl = True
            i_per = hlow.index("period")
            i_time = hlow.index("time") if "time" in hlow else 1
            i_str = hlow.index("strength") if "strength" in hlow else -1
            i_tm = hlow.index("team") if "team" in hlow else -1
            i_sc = hlow.index("scorer (assists)")
            for _, rcells in rows[1:]:
                vals = [strip_tags(c) for c in rcells]
                if len(vals) <= i_sc:
                    continue
                per = vals[i_per]
                clk = vals[i_time]
                strength = vals[i_str] if i_str >= 0 else ""
                tname = vals[i_tm] if i_tm >= 0 else ""
                scorer = re.sub(r"#\d+\s+", "", vals[i_sc])
                scorer = re.sub(r"\s+\)", ")", scorer)
                scorer = re.sub(r"\s+", " ", scorer).strip()
                if strength and strength.upper() != "EV":
                    scorer = "%s [%s]" % (scorer, strength.upper())
                ours = "ambush" in tname.lower()
                abbr = "STL" if ours else team_abbr(tname)
                scoring.append({
                    "period": per,
                    "clock": clk,
                    "text": scorer,
                    "abbr": abbr,
                    "ours": ours,
                })
            continue

        if len(hdrs) == 1 and hdrs[0].lower() == "attendance" and len(rows) >= 2:
            att_txt = strip_tags(rows[1][1][0])
            if att_txt:
                attendance = att_txt

    if not shots_team_stats and game_summary.get("awayScore") is not None:
        away_sh = game_summary.get("oppShots") if stl_is_home else game_summary.get("ourShots")
        home_sh = game_summary.get("ourShots") if stl_is_home else game_summary.get("oppShots")
        if away_sh or home_sh:
            shots_team_stats = [
                {"abbr": away_abbr, "ours": not stl_is_home, "label": "Shots", "value": str(away_sh or 0)},
                {"abbr": home_abbr, "ours": stl_is_home, "label": "Shots", "value": str(home_sh or 0)},
            ]

    if attendance:
        bits = [game_summary.get("venue") or "The Family Arena", "Att. %s" % attendance]
        scoring.append({
            "period": "Game Info",
            "clock": "Arena",
            "text": " \u00b7 ".join([b for b in bits if b]),
            "abbr": "",
            "ours": False,
        })

    return {
        "eventId": "masl-" + str(game_summary["gameId"]),
        "isLive": bool(game_summary["isLive"]),
        "header": {
            "away": {
                "id": away_id,
                "abbr": away_abbr,
                "name": away_name,
                "score": str(game_summary.get("awayScore") if game_summary.get("awayScore") is not None else 0),
            },
            "home": {
                "id": home_id,
                "abbr": home_abbr,
                "name": home_name,
                "score": str(game_summary.get("homeScore") if game_summary.get("homeScore") is not None else 0),
            },
        },
        "parts": parts,
        "teamStats": shots_team_stats,
        "scoring": scoring,
    }


def parse_team_stats(stats_html):
    dl_stats = {}
    for dt_m, dd_m in re.findall(r"<dt[^>]*>(.*?)</dt>\s*<dd[^>]*>(.*?)</dd>", stats_html or "", re.S):
        k = strip_tags(dt_m)
        v = strip_tags(dd_m).replace(" ", "")
        if k:
            dl_stats[k] = v

    tables = parse_tables(stats_html)
    skaters = []
    goalies = []
    seen_sk = False
    seen_gk = False

    for rows in tables:
        hdrs = [strip_tags(c) for c in rows[0][1]]
        hlow = [h.lower() for h in hdrs]
        if not seen_sk and "pts" in hlow and "g" in hlow and "a" in hlow:
            seen_sk = True
            idx = {h: i for i, h in enumerate(hlow)}
            for _, rcells in rows[1:]:
                vals = [strip_tags(c) for c in rcells]
                if len(vals) < 6:
                    continue
                raw_name = vals[idx["name"]]
                name = re.sub(r"\s*#\d+$", "", raw_name).strip()
                if not name:
                    continue
                skaters.append({
                    "number": vals[idx["#"]] if "#" in idx else "",
                    "name": name,
                    "pos": vals[idx["pos"]] if "pos" in idx else "",
                    "gp": parse_int(vals[idx["gp"]]) if "gp" in idx else 0,
                    "g": parse_int(vals[idx["g"]]),
                    "a": parse_int(vals[idx["a"]]),
                    "pts": parse_int(vals[idx["pts"]]),
                    "ppga": vals[idx["ppga"]] if "ppga" in idx else "0.0",
                    "pim": parse_int(vals[idx["pim"]]) if "pim" in idx else 0,
                    "gwg": parse_int(vals[idx["gwg"]]) if "gwg" in idx else 0,
                    "sPct": vals[idx["s%"]] if "s%" in idx else ".000",
                    "ppg": parse_int(vals[idx["ppg"]]) if "ppg" in idx else 0,
                    "shg": parse_int(vals[idx["shg"]]) if "shg" in idx else 0,
                    "shots": parse_int(vals[idx["sh"]]) if "sh" in idx else 0,
                    "bs": parse_int(vals[idx["bs"]]) if "bs" in idx else 0,
                })
        elif not seen_gk and "gaa" in hlow and "sv%" in hlow:
            seen_gk = True
            idx = {h: i for i, h in enumerate(hlow)}
            for _, rcells in rows[1:]:
                vals = [strip_tags(c) for c in rcells]
                if len(vals) < 10:
                    continue
                raw_name = vals[idx["name"]]
                name = re.sub(r"\s*#\d+$", "", raw_name).strip()
                if not name:
                    continue
                goalies.append({
                    "number": vals[idx["#"]] if "#" in idx else "",
                    "name": name,
                    "gp": parse_int(vals[idx["gp"]]) if "gp" in idx else 0,
                    "gs": parse_int(vals[idx["gs"]]) if "gs" in idx else 0,
                    "w": parse_int(vals[idx["w"]]) if "w" in idx else 0,
                    "l": parse_int(vals[idx["l"]]) if "l" in idx else 0,
                    "otl": parse_int(vals[idx["otl"]]) if "otl" in idx else 0,
                    "sa": parse_int(vals[idx["sa"]]) if "sa" in idx else 0,
                    "ga": parse_int(vals[idx["ga"]]) if "ga" in idx else 0,
                    "gaa": vals[idx["gaa"]] if "gaa" in idx else "0.00",
                    "sv": parse_int(vals[idx["sv"]]) if "sv" in idx else 0,
                    "svPct": vals[idx["sv%"]] if "sv%" in idx else ".000",
                    "mp": vals[idx["mp"]] if "mp" in idx else "00:00",
                })

    return {
        "summary": {
            "streak": dl_stats.get("Streak", ""),
            "goalsForAvg": dl_stats.get("Goals For Average", ""),
            "goalDiff": dl_stats.get("Goal Differential", ""),
            "ppPct": dl_stats.get("Power Play %", ""),
            "pkPct": dl_stats.get("Penalty Kill %", ""),
        },
        "skaters": skaters,
        "goalies": goalies,
    }


def parse_height_in(ht_str):
    m = re.search(r"(\d+)\s*'\s*(\d+)", str(ht_str or ""))
    if not m:
        return None
    return int(m.group(1)) * 12 + int(m.group(2))


def parse_weight_lb(wt_str):
    m = re.search(r"(\d+(?:\.\d+)?)", str(wt_str or ""))
    if not m:
        return None
    return int(round(float(m.group(1))))


def parse_birthdate_iso(bstr):
    txt = (bstr or "").strip()
    if not txt:
        return None, None
    for fmt in ("%b %d, %Y", "%B %d, %Y", "%Y-%m-%d"):
        try:
            bd = datetime.strptime(txt, fmt).date()
            today = date.today()
            age = today.year - bd.year - ((today.month, today.day) < (bd.month, bd.day))
            return bd.isoformat(), age
        except Exception:
            pass
    return None, None


def parse_roster(roster_html):
    # Photo map from full card view
    photos = {}
    for card in re.findall(r'<li[^>]*class="[^"]*\bcol\b[^"]*"[^>]*>(.*?)</li>', roster_html or "", re.S):
        img_m = re.search(r'<img[^>]+src="([^"]+)"', card)
        name_m = re.search(r'player/\d+/bio[^>]*>(.*?)</a>', card, re.S)
        if img_m and name_m:
            nm = strip_tags(name_m.group(1)).lower()
            src = html_mod.unescape(img_m.group(1))
            if nm and src:
                photos[nm] = src

    tables = parse_tables(roster_html)
    players = []
    seen = set()
    for rows in tables:
        hdrs = [strip_tags(c).lower() for c in rows[0][1]]
        if "name" not in hdrs or "pos" not in hdrs:
            continue
        idx = {h: i for i, h in enumerate(hdrs)}
        for _, rcells in rows[1:]:
            vals = [strip_tags(c) for c in rcells]
            if len(vals) < 5:
                continue
            name = vals[idx["name"]].strip()
            if not name or name.lower() in seen:
                continue
            seen.add(name.lower())
            num = vals[idx["#"]] if "#" in idx else ""
            pos = vals[idx["pos"]] if "pos" in idx else ""
            ht = vals[idx["height"]] if "height" in idx else ""
            wt = vals[idx["weight"]] if "weight" in idx else ""
            braw = vals[idx["birthdate"]] if "birthdate" in idx else ""
            hometown = vals[idx["home town"]] if "home town" in idx else ""
            biso, age = parse_birthdate_iso(braw)
            players.append({
                "number": num,
                "name": name,
                "pos": pos.upper(),
                "height": ht,
                "htIn": parse_height_in(ht),
                "weight": wt,
                "wtLb": parse_weight_lb(wt),
                "birthdate": biso,
                "age": age,
                "hometown": hometown,
                "photo": photos.get(name.lower(), ""),
            })
        if players:
            break
    return players


def fetch_news(limit=15):
    try:
        req = urllib.request.Request(NEWS_RSS_URL, headers=UA)
        with urllib.request.urlopen(req, timeout=12) as resp:
            xml_bytes = resp.read()
        root = ET.fromstring(xml_bytes)
        ns = {"content": "http://purl.org/rss/1.0/modules/content/"}
        items = []
        for item in root.findall("./channel/item")[:limit]:
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            if link.startswith("http://www.stlambush.com"):
                link = "https://" + link[7:]
            pub_raw = (item.findtext("pubDate") or "").strip()
            pub_iso = pub_raw
            try:
                pub_iso = parsedate_to_datetime(pub_raw).astimezone(timezone.utc).isoformat()
            except Exception:
                pass
            enc = item.find("enclosure")
            img = enc.attrib.get("url") if enc is not None else ""
            raw_body = item.findtext("content:encoded", default="", namespaces=ns) or item.findtext("description") or ""
            desc = strip_tags(raw_body)
            if len(desc) > 240:
                desc = desc[:237].rsplit(" ", 1)[0] + "..."
            if title:
                items.append({
                    "headline": title,
                    "link": link or "https://www.stlambush.com/news",
                    "published": pub_iso,
                    "img": img or None,
                    "description": desc,
                })
        return items
    except Exception as e:
        print("ambush news rss warning:", e, file=sys.stderr)
        return []


def main():
    ticket = login_ticket()
    filters = ds_get("partials/stats/filters?type=team&id=%d" % TEAM_ID, ticket)
    season_info = filters.get("season") or {}
    div_info = filters.get("division") or {}
    season_id = season_info.get("selected_id")
    division_id = div_info.get("selected_id")
    season_name = ""
    for opt in season_info.get("options") or []:
        if opt.get("id") == season_id:
            season_name = opt.get("name") or ""
            break
    if not season_name:
        season_name = "2026-2027"

    std_resp = ds_get(
        "partials/stats/standings/table?league_id=%d&season_id=%s&division_id=%s"
        % (LEAGUE_ID, season_id, division_id),
        ticket,
    )
    standings, ambush_std = parse_standings(std_resp.get("content", ""))

    sched_resp = ds_get(
        "partials/stats/schedule/table?team_id=%d&season_id=%s&all=1"
        % (TEAM_ID, season_id),
        ticket,
    )
    raw_games = parse_schedule_json(sched_resp.get("content", ""))
    games = [summarize_game(g) for g in raw_games]
    games.sort(key=lambda x: str(x.get("datetimeTz") or x.get("date") or ""))

    live_game = next((g for g in games if g["isLive"]), None)
    finals = [g for g in games if g["isFinal"]]
    last_game = finals[-1] if finals else None

    now_utc = datetime.now(timezone.utc)
    upcoming = []
    for g in games:
        if g["isFinal"] or g["isLive"]:
            continue
        dt_str = g.get("datetimeTz")
        if dt_str:
            try:
                if datetime.fromisoformat(dt_str.replace("Z", "+00:00")) >= now_utc:
                    upcoming.append(g)
                    continue
            except Exception:
                pass
        if (g.get("date") or "") >= now_utc.strftime("%Y-%m-%d"):
            upcoming.append(g)
    next_game = upcoming[0] if upcoming else None

    box_target = live_game or last_game
    if box_target and box_target.get("gameId"):
        box_resp = ds_get(
            "partials/stats/game/boxscore?game_id=%s" % box_target["gameId"],
            ticket,
        )
        bs = parse_box_score(box_resp.get("content", ""), box_target)
        if bs:
            box_target["boxScore"] = bs

    stats_resp = ds_get("partials/stats/team/stats?team_id=%d" % TEAM_ID, ticket)
    team_stats = parse_team_stats(stats_resp.get("content", ""))

    roster_resp = ds_get("partials/stats/team/roster?team_id=%d" % TEAM_ID, ticket)
    roster = parse_roster(roster_resp.get("content", ""))

    news = fetch_news(limit=15)

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "teamId": TEAM_ID,
        "leagueId": LEAGUE_ID,
        "seasonId": season_id,
        "divisionId": division_id,
        "seasonName": season_name,
        "ambushStanding": ambush_std,
        "standings": standings,
        "teamStats": team_stats,
        "liveGame": live_game,
        "lastGame": last_game,
        "nextGame": next_game,
        "upcomingGames": upcoming[:5],
        "gamesTotal": len(games),
        "gamesRemaining": len(upcoming),
        "roster": roster,
        "news": news,
    }

    dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "ambush.json")
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".%d.tmp" % os.getpid()
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp, dest)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise

    print("wrote", dest, "standings=", len(standings), "roster=", len(roster), "news=", len(news))
    return 0


if __name__ == "__main__":
    sys.exit(main())
