#!/usr/bin/env python3
"""Prefetch the Rakuten Eagles' last game, box score, streak, and standings.

npb.jp sends no CORS headers, so browsers can't scrape the official team
calendar, box score, or standings pages directly. This scrapes npb.jp (and
optionally merges team offense/pitching stats from npb-result worker) and
writes Sports/data/npb-lastgame.json, which the dashboard reads same-origin.

Sources:
- Calendar: https://npb.jp/bis/eng/teams/calendar_e_{MM}.html (+ _index.html)
- Box score: https://npb.jp/bis/eng/{YYYY}/games/s{YYYYMMDD...}.html
- Official Pacific League standings: https://npb.jp/bis/eng/{YYYY}/stats/std_p.html
- Team batting/pitching splits (optional): https://npb-result.ant-npb.workers.dev/api/pl

Stdlib only. On total failure (no finals anywhere) writes NOTHING and exits
nonzero, so the last good data persists.
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone

BASE = "https://npb.jp"
TEAM_PAGE = BASE + "/bis/eng/teams/calendar_e_{}.html"
STANDINGS_URL = BASE + "/bis/eng/{year}/stats/std_p.html"
NPB_WORKER_URL = "https://npb-result.ant-npb.workers.dev/api/pl"
MONTHS = ["index", "10", "09", "08", "07", "06", "05", "04", "03"]
UA = {"User-Agent": "stljakeh.github.io-npb/1.0"}
MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
              "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
# Stadiums that mean a Rakuten home game.
HOME_MARKS = ("rakuten", "miyagi", "sendai", "mobile", "kobo")

# Calendar score-cell / box-score team names -> display names & abbreviations.
ABBR_NAMES = {
    "T": "Hanshin Tigers",
    "DB": "DeNA BayStars",
    "G": "Yomiuri Giants",
    "D": "Chunichi Dragons",
    "C": "Hiroshima Carp",
    "S": "Yakult Swallows",
    "H": "SoftBank Hawks",
    "F": "Nippon-Ham Fighters",
    "B": "Orix Buffaloes",
    "L": "Seibu Lions",
    "M": "Lotte Marines",
    "E": "Rakuten Eagles",
}

TEAM_ABBRS = {
    "rakuten": "RAK",
    "softbank": "SBH",
    "nippon-ham": "NHF",
    "seibu": "SEI",
    "orix": "ORX",
    "lotte": "LOT",
    "hanshin": "HAN",
    "yomiuri": "YOM",
    "dena": "DB",
    "carp": "CAR",
    "hiroshima": "CAR",
    "chunichi": "CHU",
    "yakult": "YAK",
}


def get(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return resp.read().decode("utf-8", "ignore")


def strip_tags(s):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()


def clean_abbr(name, fallback_abbr=""):
    low = (name or "").strip().lower()
    for key, code in TEAM_ABBRS.items():
        if key in low:
            return code
    if fallback_abbr:
        return fallback_abbr
    return (name or "OPP")[:3].upper()


def parse_month(html):
    """Return list of decided games parsed from a calendar_e HTML page."""
    out = []
    cells = re.findall(r'teschedule[^>]*>(.*?)</td>', html, re.S)
    for c in cells:
        dm = re.search(r'teschedate[^0-9]*([0-9]+)', c)
        sm = re.search(r'tescore[^>]*><a href="([^"]+)">([^<]+)</a>', c)
        rm = re.search(r'terslt[^A-Z]*([A-Z]+)', c)
        if not (dm and sm and rm):
            continue
        vm = re.search(r'testdm[^A-Za-z(]*\(([^)]+)\)', c)
        venue = vm.group(1).strip() if vm else ""
        m = re.match(r'\s*([A-Z]+)\s+(\d+)\s*-\s*(\d+)\s+([A-Z]+)\s*', sm.group(2))
        if not m:
            continue
        abbr_a, runs_a, runs_b, abbr_b = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4)
        if abbr_a == "E":
            ours, opp_runs, opp_abbr = runs_a, runs_b, abbr_b
            e_first = True
        elif abbr_b == "E":
            ours, opp_runs, opp_abbr = runs_b, runs_a, abbr_a
            e_first = False
        else:
            continue
        vl = venue.lower()
        if venue and any(mark in vl for mark in HOME_MARKS):
            home = True
        elif venue:
            home = False
        else:
            home = e_first
        res = rm.group(1)
        date_iso = None
        season = None
        lm = re.search(r'/(\d{4})/games/s(\d{4})(\d{2})(\d{2})', sm.group(1))
        if lm:
            season = lm.group(1)
            date_iso = "%s-%s-%s" % (lm.group(2), lm.group(3), lm.group(4))
        out.append({
            "date": date_iso,
            "day": int(dm.group(1)),
            "ours": ours,
            "opp_runs": opp_runs,
            "opp": opp_abbr,
            "home": home,
            "venue": venue,
            "result": res,
            "box": urllib.parse.urljoin(BASE + "/", sm.group(1)),
            "season": season,
        })
    return out


def compute_streak(games_desc):
    """Compute streak string like 'W2', 'L1', 'D1' from games sorted oldest->newest."""
    decided = [g for g in games_desc if g.get("result") in ("W", "L", "D")]
    if not decided:
        return None
    last_res = decided[-1]["result"]
    count = 0
    for g in reversed(decided):
        if g["result"] == last_res:
            count += 1
        else:
            break
    return "%s%d" % (last_res, count)


def parse_box_score(box_url, last_game_meta):
    """Scrape linescore, R/H/E, and pitching decisions from npb.jp box score."""
    try:
        html = get(box_url, timeout=20)
    except Exception as e:
        print("box score fetch error: %s" % e, file=sys.stderr)
        return None

    res_block = re.search(r'id="gmdivresult"[^>]*>(.*?)</div>', html, re.S)
    if not res_block:
        return None

    trs = re.findall(r'<tr[^>]*>(.*?)</tr>', res_block.group(1), re.S)
    team_rows = []
    for tr in trs:
        if 'gmscoreteam' not in tr:
            continue
        tds = re.findall(r'<td([^>]*)>(.*?)</td>', tr, re.S)
        name = ""
        innings = []
        after_dash = []
        seen_dash = False
        for attrs, raw_val in tds:
            if 'gmscoreteam' in attrs:
                name = strip_tags(raw_val)
                continue
            if 'gmscspan' in attrs:
                continue
            val = strip_tags(raw_val)
            if val == "-":
                seen_dash = True
                continue
            if seen_dash:
                after_dash.append(val)
            else:
                innings.append(val)
        if name and len(after_dash) >= 3:
            team_rows.append({
                "name": name,
                "innings": innings,
                "R": after_dash[0],
                "H": after_dash[1],
                "E": after_dash[2],
            })

    if len(team_rows) != 2:
        return None

    # In NPB linescores: top row is away (top of inning), bottom row is home.
    away_row, home_row = team_rows[0], team_rows[1]
    rak_is_home = "rakuten" in home_row["name"].lower() or last_game_meta.get("home")
    opp_abbr_fallback = last_game_meta.get("opp") or "OPP"
    away_abbr = "RAK" if not rak_is_home else clean_abbr(away_row["name"], opp_abbr_fallback)
    home_abbr = "RAK" if rak_is_home else clean_abbr(home_row["name"], opp_abbr_fallback)

    away_id = "eagles-npb" if not rak_is_home else "opp"
    home_id = "eagles-npb" if rak_is_home else "opp"

    n_inn = max(len(away_row["innings"]), len(home_row["innings"]))
    parts = []
    for i in range(n_inn):
        av = away_row["innings"][i] if i < len(away_row["innings"]) else ""
        hv = home_row["innings"][i] if i < len(home_row["innings"]) else ""
        parts.append({"label": str(i + 1), "away": av, "home": hv})
    parts.append({"label": "T", "away": away_row["R"], "home": home_row["R"]})

    team_stats = [
        {
            "abbr": away_abbr,
            "ours": away_id == "eagles-npb",
            "label": "R-H-E",
            "value": "%s-%s-%s" % (away_row["R"], away_row["H"], away_row["E"]),
        },
        {
            "abbr": home_abbr,
            "ours": home_id == "eagles-npb",
            "label": "R-H-E",
            "value": "%s-%s-%s" % (home_row["R"], home_row["H"], home_row["E"]),
        },
    ]

    opp_clean_abbr = home_abbr if not rak_is_home else away_abbr
    scoring = []
    pit_block = re.search(r'id="gmdivpit"[^>]*>(.*?)</div>', html, re.S)
    if pit_block:
        for tr in re.findall(r'<tr[^>]*>(.*?)</tr>', pit_block.group(1), re.S):
            cells = [strip_tags(c) for c in re.findall(r'<td[^>]*>(.*?)</td>', tr, re.S)]
            if len(cells) >= 2 and cells[0] and cells[1]:
                lbl = cells[0].rstrip(":").strip().upper()
                val = re.sub(r'\s+', ' ', cells[1]).replace("( ", "(").replace(" )", ")").replace(" - ", "-")
                # Mark Rakuten pitcher line as ours when matching result
                is_win = last_game_meta.get("result") == "W"
                is_loss = last_game_meta.get("result") == "L"
                ours = (lbl in ("WP", "SV") and is_win) or (lbl == "LP" and is_loss)
                scoring.append({
                    "period": "Pitching Decisions",
                    "clock": lbl,
                    "text": val,
                    "abbr": "RAK" if ours else opp_clean_abbr,
                    "ours": ours,
                })

    # Optional venue / game duration / attendance summary
    info_block = re.search(r'id="gmdivinfo"[^>]*>(.*?)</div>', html, re.S)
    if info_block:
        tds = [strip_tags(c) for c in re.findall(r'<td[^>]*>(.*?)</td>', info_block.group(1), re.S)]
        if tds:
            venue_txt = tds[0]
            meta_txt = tds[1] if len(tds) > 1 else ""
            att_m = re.search(r'Att\.\s*-\s*([\d,]+)', meta_txt)
            dur_m = re.search(r'T\s*-\s*([\d:]+)', meta_txt)
            bits = [b for b in [venue_txt, ("Time " + dur_m.group(1)) if dur_m else "", ("Att. " + att_m.group(1)) if att_m else ""] if b]
            if bits:
                scoring.append({
                    "period": "Game Info",
                    "clock": "Park",
                    "text": " · ".join(bits),
                    "abbr": "",
                    "ours": False,
                })

    ev_id = "npb-" + (last_game_meta.get("date") or "last")
    return {
        "eventId": ev_id,
        "isLive": False,
        "header": {
            "away": {"id": away_id, "abbr": away_abbr, "name": away_row["name"], "score": away_row["R"]},
            "home": {"id": home_id, "abbr": home_abbr, "name": home_row["name"], "score": home_row["R"]},
        },
        "parts": parts,
        "teamStats": team_stats,
        "scoring": scoring,
    }


def fetch_official_standings(season):
    """Fetch official Pacific League standings row for Rakuten from npb.jp."""
    if not season:
        return None
    url = STANDINGS_URL.format(year=season)
    html = get(url, timeout=20)
    rows = []
    for m in re.finditer(r'<tr[^>]*>(.*?)</tr>', html, re.S):
        cells = [strip_tags(c) for c in re.findall(r'<t[hd][^>]*>(.*?)</t[hd]>', m.group(1), re.S)]
        if len(cells) >= 9 and cells[0] != "Team" and cells[1].isdigit() and cells[2].isdigit():
            rows.append(cells)
            if len(rows) == 6:
                break
    for idx, cells in enumerate(rows, start=1):
        if "rakuten" in cells[0].lower() or "eagles" in cells[0].lower():
            g = int(cells[1])
            w = int(cells[2])
            l = int(cells[3])
            t = int(cells[4])
            pct = cells[5]
            gb = cells[6]
            home = cells[7]
            road = re.sub(r'\s*\([^)]*\)', '', cells[8]).strip()
            return {
                "wins": w,
                "losses": l,
                "ties": t,
                "pct": pct,
                "rank": idx,
                "leagueName": "Pacific League",
                "gb": None if gb in ("--", "-", "0", "0.0") else gb,
                "remaining": max(0, 143 - g),
                "home": home,
                "away": road,
            }
    return None


def fetch_worker_team_stats():
    """Optional team batting/pitching totals (AVG, ERA, HR, R/RA) from npb-result worker."""
    try:
        raw = get(NPB_WORKER_URL, timeout=10)
        rows = json.loads(raw)
        us = next((r for r in rows if r.get("name") == "楽天"), None)
        if not us:
            return None
        avg = ("%.3f" % float(us["avg"])).lstrip("0") if us.get("avg") is not None else None
        era = "%.2f" % float(us["era"]) if us.get("era") is not None else None
        hr = int(us["hr"]) if us.get("hr") is not None else None
        runs = int(us["run"]) if us.get("run") is not None else None
        ra = int(us["ra"]) if us.get("ra") is not None else None
        return {
            "avg": avg,
            "era": era,
            "hr": hr,
            "runs": runs,
            "ra": ra,
            "wins": us.get("win"),
            "losses": us.get("lose"),
            "ties": us.get("draw"),
            "pct": ("%.3f" % float(us["pct"])).lstrip("0") if us.get("pct") is not None else None,
            "rank": us.get("rank"),
            "remaining": us.get("remainingGames"),
        }
    except Exception:
        return None


def main():
    all_games = []
    seen_keys = set()
    # Check current month first; walk back across months until we have at least
    # the latest month's decided games + enough prior games for streak.
    found_latest_month = False
    for key in MONTHS:
        try:
            html = get(TEAM_PAGE.format(key))
        except Exception as e:
            print("month %s: %s" % (key, e), file=sys.stderr)
            continue
        month_games = [g for g in parse_month(html) if g["result"] in ("W", "L", "D")]
        if not month_games:
            continue
        for g in month_games:
            gk = g.get("date") or (g.get("box") or str(g.get("day")))
            if gk not in seen_keys:
                seen_keys.add(gk)
                all_games.append(g)
        found_latest_month = True
        # Once we have >= 6 games or hit an earlier month after finding latest, we can stop
        if len(all_games) >= 6:
            break

    if not found_latest_month or not all_games:
        print("no finals found in any month", file=sys.stderr)
        return 1

    all_games.sort(key=lambda g: (g["date"] or "", g["day"]))
    g = all_games[-1]
    streak = compute_streak(all_games)
    cls = "win" if g["result"] == "W" else ("loss" if g["result"] == "L" else "draw")
    if g["date"]:
        y, m, d = g["date"].split("-")
        date_label = "%s %d" % (MONTH_ABBR[int(m) - 1], int(d))
    else:
        date_label = "day %d" % g["day"]
    opp_name = ABBR_NAMES.get(g["opp"], g["opp"])
    text = "%s %d-%d %s %s \u00b7 %s" % (
        g["result"], g["ours"], g["opp_runs"],
        "vs" if g["home"] else "@", opp_name, date_label)

    last_game = {"text": text, "cls": cls, "box": g["box"], "date": g["date"]}
    bs = parse_box_score(g["box"], g)
    if bs:
        last_game["boxScore"] = bs

    season = g["season"] or str(datetime.now(timezone.utc).year)
    standings = None
    try:
        standings = fetch_official_standings(season)
    except Exception as e:
        print("standings: %s" % e, file=sys.stderr)

    worker = fetch_worker_team_stats()
    if not standings and worker and worker.get("wins") is not None:
        standings = {
            "wins": worker["wins"],
            "losses": worker["losses"],
            "ties": worker["ties"],
            "pct": worker["pct"],
            "rank": worker["rank"],
            "leagueName": "Pacific League",
            "remaining": worker["remaining"],
        }
    if standings:
        if streak:
            standings["streak"] = streak
        if worker and worker.get("avg") and worker.get("era"):
            standings["teamStats"] = {
                "avg": worker["avg"],
                "era": worker["era"],
                "hr": worker["hr"],
                "runs": worker["runs"],
                "ra": worker["ra"],
            }

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "team": "Rakuten Eagles",
        "season": season,
        "lastGame": last_game,
    }
    if standings:
        out["standings"] = standings

    dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data",
                        "npb-lastgame.json")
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
    print("wrote", dest, "->", text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
