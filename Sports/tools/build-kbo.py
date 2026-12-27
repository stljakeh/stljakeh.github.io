#!/usr/bin/env python3
"""Prefetch the NC Dinos' last game, box score, and KBO standings server-side.

Sources:
1. Primary last-game walk: www.ncdinos.com/api/game/getMajorGameScheduleMonth.do
2. Fallback / Box Score enrichment:
   https://eng.koreabaseball.com/Schedule/Scoreboard.aspx?searchDate=YYYY-MM-DD
3. Official KBO Standings & Team Batting/Pitching stats:
   https://eng.koreabaseball.com/Standings/TeamStandings.aspx

Writes Sports/data/kbo-lastgame.json, which the dashboard reads same-origin.
Stdlib only. On total failure writes NOTHING and exits nonzero.
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

API = "https://www.ncdinos.com/api/game/getMajorGameScheduleMonth.do"
SCOREBOARD_URL = "https://eng.koreabaseball.com/Schedule/Scoreboard.aspx?searchDate={date}"
STANDINGS_URL = "https://eng.koreabaseball.com/Standings/TeamStandings.aspx"
UA = {"User-Agent": "stljakeh.github.io-kbo/1.0",
      "Content-Type": "application/json; charset=utf-8"}
GET_UA = {"User-Agent": "stljakeh.github.io-kbo/1.0"}

MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
              "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

CODE_NAMES = {
    "NC": "NC Dinos",
    "HH": "Hanwha Eagles",
    "HANWHA": "Hanwha Eagles",
    "HT": "Kia Tigers",
    "KIA": "Kia Tigers",
    "LG": "LG Twins",
    "OB": "Doosan Bears",
    "DOOSAN": "Doosan Bears",
    "SK": "SSG Landers",
    "SSG": "SSG Landers",
    "KT": "KT Wiz",
    "LT": "Lotte Giants",
    "LOTTE": "Lotte Giants",
    "SS": "Samsung Lions",
    "SAMSUNG": "Samsung Lions",
    "WO": "Kiwoom Heroes",
    "KIWOOM": "Kiwoom Heroes",
}

TEAM_ABBR = {
    "NC": "NC",
    "HH": "HAN",
    "HANWHA": "HAN",
    "HT": "KIA",
    "KIA": "KIA",
    "LG": "LG",
    "OB": "DOO",
    "DOOSAN": "DOO",
    "SK": "SSG",
    "SSG": "SSG",
    "KT": "KT",
    "LT": "LOT",
    "LOTTE": "LOT",
    "SS": "SAM",
    "SAMSUNG": "SAM",
    "WO": "KIW",
    "KIWOOM": "KIW",
}

MAX_STEPS_BACK = 12
FRESH_DAYS = 7
RETRY_SLEEPS = (5, 15, 30)


def strip_tags(s):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()


def to_int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def http_get(url, timeout=30):
    req = urllib.request.Request(url, headers=GET_UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return resp.read().decode("utf-8", "ignore")


def fetch_standings():
    """Current-season NC row + team stats from official KBO standings page."""
    html = http_get(STANDINGS_URL, timeout=30)
    st = None
    team_stats = None

    for m in re.finditer(r"<tr[^>]*>(.*?)</tr>", html, re.S):
        cells = [strip_tags(c)
                 for c in re.findall(r"<t[dh][^>]*>(.*?)</t[hd]>", m.group(1), re.S)]
        if len(cells) >= 11 and cells[1].upper() == "NC" and cells[2].isdigit():
            rk, games, w, l, d = (to_int(cells[i]) for i in (0, 2, 3, 4, 5))
            pct = (cells[6] or "").lstrip("0")
            st = {
                "wins": w, "losses": l, "ties": d,
                "pct": pct if pct.startswith(".") or not pct else pct,
                "rank": rk, "leagueName": "KBO League",
                "gb": None if cells[7] in ("-", "0", "0.0") else cells[7],
                "streak": cells[8] or None,
                "home": cells[9] or None,
                "away": cells[10] or None,
                "remaining": max(0, 144 - games) if games else None,
            }
        elif len(cells) == 7 and cells[1].upper() == "NC" and "." in cells[2]:
            avg = cells[2].lstrip("0")
            if not avg.startswith("."):
                avg = "." + avg
            team_stats = {
                "avg": avg,
                "era": cells[3],
                "runs": to_int(cells[4]),
                "ra": to_int(cells[5]),
                "hr": to_int(cells[6]),
            }

    if not st:
        raise RuntimeError("NC row not found")
    if team_stats:
        st["teamStats"] = team_stats
    return st


def post_month(year, month):
    body = json.dumps({"year": "%04d" % year, "month": "%02d" % month,
                       "ncOnly": True}).encode("utf-8")
    last_err = None
    for attempt, sleep_s in [(0, 0)] + [(i + 1, s) for i, s in enumerate(RETRY_SLEEPS)]:
        if sleep_s:
            time.sleep(sleep_s)
        try:
            req = urllib.request.Request(API, data=body, headers=UA)
            with urllib.request.urlopen(req, timeout=20) as resp:
                if resp.status != 200:
                    raise RuntimeError("HTTP %d" % resp.status)
                data = json.loads(resp.read().decode("utf-8", "ignore"))
            if str(data.get("resultCode")) != "200":
                raise RuntimeError("resultCode %r" % (data.get("resultCode"),))
            return (data.get("data") or {}).get("gameList") or []
        except Exception as e:
            last_err = e
            if not _retryable(e) or attempt == len(RETRY_SLEEPS):
                raise
            print("month %04d-%02d: attempt %d: %s (retrying)" % (
                year, month, attempt + 1, e), file=sys.stderr)
    raise last_err


def _retryable(e):
    msg = str(e)
    if msg.startswith("resultCode"):
        return False
    if isinstance(e, urllib.error.HTTPError):
        return e.code == 429 or 500 <= e.code <= 599
    if isinstance(e, RuntimeError):
        m = re.match(r"HTTP (\d+)", msg)
        if m:
            st = int(m.group(1))
            return st == 429 or 500 <= st <= 599
        return False
    return isinstance(e, (urllib.error.URLError, TimeoutError, ConnectionError))


def is_final(g):
    if (g.get("gameStatus") or "").upper() != "END":
        return False
    if str(g.get("gameFlag") or "0") == "1":
        return False
    if g.get("gameCancelName"):
        return False
    return True


def game_key_date(g):
    for src in (g.get("gameDate"), (g.get("gmKey") or "")[:8]):
        try:
            s = str(src)
            if len(s) == 8 and s.isdigit():
                return "%s-%s-%s" % (s[:4], s[4:6], s[6:8])
        except (TypeError, ValueError):
            continue
    return None


def parse_kbo_scoreboard_date(date_iso):
    """Fetch & parse NC Dinos game + linescore from eng.koreabaseball.com Scoreboard."""
    if not date_iso:
        return None
    url = SCOREBOARD_URL.format(date=date_iso)
    try:
        html = http_get(url, timeout=20)
    except Exception as e:
        print("scoreboard %s: %s" % (date_iso, e), file=sys.stderr)
        return None

    # Split into individual game blocks starting at <div class="scoreboard_time">
    blocks = html.split('<div class="scoreboard_time">')
    for blk in blocks[1:]:
        end_idx = blk.find('<!--//tbl_common -->')
        if end_idx != -1:
            blk = blk[:end_idx]
        teams = re.findall(r'<span class="team_name">([^<]+)</span>', blk)
        scores = re.findall(r'<span class="team_score"[^>]*>\s*(?:<span[^>]*>)?([^<]+)(?:</span>)?\s*</span>', blk)
        state_m = re.search(r'lblGameState_\d+[^>]*>([^<]+)<', blk)
        if len(teams) < 2 or len(scores) < 2:
            continue
        away_name = teams[0].strip().upper()
        home_name = teams[1].strip().upper()
        if away_name != "NC" and home_name != "NC":
            continue
        state = (state_m.group(1).strip() if state_m else "").upper()
        if state and "FINAL" not in state and "END" not in state:
            continue
        try:
            away_score = int(scores[0].strip())
            home_score = int(scores[1].strip())
        except ValueError:
            continue

        nc_home = home_name == "NC"
        ours = home_score if nc_home else away_score
        opp_runs = away_score if nc_home else home_score
        opp_key = away_name if nc_home else home_name
        opp_full = CODE_NAMES.get(opp_key, opp_key.title())
        opp_abbr = TEAM_ABBR.get(opp_key, opp_key[:3].upper())
        away_abbr = "NC" if not nc_home else opp_abbr
        home_abbr = "NC" if nc_home else opp_abbr
        away_id = "dinos" if not nc_home else "opp"
        home_id = "dinos" if nc_home else "opp"

        if ours > opp_runs:
            res, cls = "W", "win"
        elif ours < opp_runs:
            res, cls = "L", "loss"
        else:
            res, cls = "D", "draw"

        y, m, d = date_iso.split("-")
        date_label = "%s %d" % (MONTH_ABBR[int(m) - 1], int(d))
        text = "%s %d-%d %s %s \u00b7 %s" % (
            res, ours, opp_runs, "vs" if nc_home else "@", opp_full, date_label)

        # Linescore table
        parts = []
        team_stats = []
        tbl_m = re.search(r'<table[^>]*summary="scoreboard"[^>]*>(.*?)</table>', blk, re.S)
        if tbl_m:
            tbody_m = re.search(r'<tbody>(.*?)</tbody>', tbl_m.group(1), re.S)
            if tbody_m:
                trs = re.findall(r'<tr>(.*?)</tr>', tbody_m.group(1), re.S)
                if len(trs) >= 2:
                    def parse_line_tr(tr_html):
                        cells = [strip_tags(c) for c in re.findall(r'<td[^>]*>(.*?)</td>', tr_html, re.S)]
                        # Last 4 cells are R, H, E, B
                        if len(cells) >= 13:
                            inn = cells[:-4]
                            r, h, e = cells[-4], cells[-3], cells[-2]
                            return inn, r, h, e
                        return [], "", "", ""
                    a_inn, a_r, a_h, a_e = parse_line_tr(trs[0])
                    h_inn, h_r, h_h, h_e = parse_line_tr(trs[1])
                    # Trim trailing unused extra innings ('-' on both sides)
                    max_inn = max(len(a_inn), len(h_inn))
                    last_played = 9
                    for idx in range(max_inn):
                        av = a_inn[idx] if idx < len(a_inn) else "-"
                        hv = h_inn[idx] if idx < len(h_inn) else "-"
                        if av not in ("-", "") or hv not in ("-", ""):
                            last_played = max(last_played, idx + 1)
                    for idx in range(min(last_played, max_inn)):
                        av = a_inn[idx] if idx < len(a_inn) else ""
                        hv = h_inn[idx] if idx < len(h_inn) else ""
                        parts.append({"label": str(idx + 1), "away": av, "home": hv})
                    parts.append({"label": "T", "away": str(away_score), "home": str(home_score)})
                    team_stats = [
                        {"abbr": away_abbr, "ours": away_id == "dinos", "label": "R-H-E", "value": "%s-%s-%s" % (a_r, a_h, a_e)},
                        {"abbr": home_abbr, "ours": home_id == "dinos", "label": "R-H-E", "value": "%s-%s-%s" % (h_r, h_h, h_e)},
                    ]

        # Venue + pitching decisions
        scoring = []
        loc_m = re.search(r'<div class="scoreboard_local">(.*?)</div>', blk, re.S)
        if loc_m:
            loc_html = loc_m.group(1)
            for tag_cls, lbl in (("local_w", "W"), ("local_l", "L"), ("local_s", "SV")):
                pm = re.search(r"class=['\"]%s['\"][^>]*>([^<]+)<" % tag_cls, loc_html)
                if pm:
                    pname = re.sub(r'^[WLS]:\s*', '', pm.group(1).strip())
                    ours = (lbl in ("W", "SV") and res == "W") or (lbl == "L" and res == "L")
                    scoring.append({
                        "period": "Pitching Decisions",
                        "clock": lbl,
                        "text": pname,
                        "abbr": "NC" if ours else opp_abbr,
                        "ours": ours,
                    })
            tm_m = re.search(r'class=["\']local_time["\'][^>]*>([^<]+)<', loc_html)
            if tm_m:
                scoring.append({
                    "period": "Game Info",
                    "clock": "Park",
                    "text": strip_tags(tm_m.group(1)).title(),
                    "abbr": "",
                    "ours": False,
                })

        box_score = None
        if parts or scoring:
            box_score = {
                "eventId": "kbo-" + date_iso,
                "isLive": False,
                "header": {
                    "away": {"id": away_id, "abbr": away_abbr, "name": CODE_NAMES.get(away_name, away_name), "score": str(away_score)},
                    "home": {"id": home_id, "abbr": home_abbr, "name": CODE_NAMES.get(home_name, home_name), "score": str(home_score)},
                },
                "parts": parts,
                "teamStats": team_stats,
                "scoring": scoring,
            }

        return {
            "date": date_iso,
            "season": y,
            "text": text,
            "cls": cls,
            "box": url,
            "boxScore": box_score,
        }
    return None


def extract_known_date(dest):
    try:
        with open(dest, encoding="utf-8") as f:
            prev = json.load(f)
    except (OSError, ValueError):
        return None
    lg = prev.get("lastGame") or {}
    if lg.get("date") and re.match(r"^\d{4}-\d{2}-\d{2}$", lg["date"]):
        return lg["date"]
    season = prev.get("season")
    txt = lg.get("text") or ""
    m = re.search(r"\b([A-Z][a-z]{2})\s+(\d{1,2})\b", txt)
    if season and m and m.group(1) in MONTH_ABBR:
        mo = MONTH_ABBR.index(m.group(1)) + 1
        dy = int(m.group(2))
        return "%s-%02d-%02d" % (season, mo, dy)
    return None


def main():
    dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data",
                        "kbo-lastgame.json")
    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    games = []

    for _ in range(MAX_STEPS_BACK):
        try:
            raw = post_month(year, month)
            month_games = [g for g in raw if is_final(g)]
            print("month %04d-%02d: %d games, %d finals" % (
                year, month, len(raw), len(month_games)))
        except Exception as e:
            print("month %04d-%02d: %s" % (year, month, e), file=sys.stderr)
            month_games = []
            # If ncdinos.com returns 403/blocks requests, stop walking 12 months
            if isinstance(e, urllib.error.HTTPError) and e.code in (401, 403):
                break
        if month_games:
            games = month_games
            break
        month -= 1
        if month == 0:
            year -= 1
            month = 12

    standings = None
    try:
        st = fetch_standings()
        if st and (st["wins"] + st["losses"] > 0):
            standings = st
    except Exception as e:
        print("standings: %s" % e, file=sys.stderr)

    last_game_obj = None
    season = None

    if games:
        dated = [(game_key_date(g) or "", g) for g in games]
        dated.sort(key=lambda t: t[0])
        date_iso, g = dated[-1]
        nc_home = (g.get("homeCode") or "").upper() == "NC"
        try:
            home_runs = int(g.get("homeScore"))
            away_runs = int(g.get("awayScore"))
        except (TypeError, ValueError):
            print("unparseable score", file=sys.stderr)
            return 1
        ours = home_runs if nc_home else away_runs
        opp_runs = away_runs if nc_home else home_runs
        opp_code = (g.get("awayCode") if nc_home else g.get("homeCode")) or ""
        opp_name = CODE_NAMES.get(opp_code.upper(), opp_code or "opp")
        if ours > opp_runs:
            res, cls = "W", "win"
        elif ours < opp_runs:
            res, cls = "L", "loss"
        else:
            res, cls = "D", "draw"
        if date_iso:
            y, m, d = date_iso.split("-")
            date_label = "%s %d" % (MONTH_ABBR[int(m) - 1], int(d))
            season = y
        else:
            date_label = "?"
        text = "%s %d-%d %s %s \u00b7 %s" % (
            res, ours, opp_runs, "vs" if nc_home else "@", opp_name, date_label)
        last_game_obj = {"text": text, "cls": cls, "date": date_iso}
        sb = parse_kbo_scoreboard_date(date_iso) if date_iso else None
        if sb:
            last_game_obj["box"] = sb["box"]
            if sb.get("boxScore"):
                last_game_obj["boxScore"] = sb["boxScore"]
    else:
        # Fallback to official eng.koreabaseball.com Scoreboard.aspx
        # Walk recent 7 days first if in-season, else check last known date on disk.
        candidates = []
        if not standings or standings.get("remaining") != 0:
            for d_back in range(0, 8):
                candidates.append((now - timedelta(days=d_back)).strftime("%Y-%m-%d"))
        known_dt = extract_known_date(dest)
        if known_dt and known_dt not in candidates:
            candidates.append(known_dt)
        for cand in candidates:
            sb = parse_kbo_scoreboard_date(cand)
            if sb:
                season = sb["season"]
                last_game_obj = {
                    "text": sb["text"],
                    "cls": sb["cls"],
                    "date": sb["date"],
                    "box": sb["box"],
                }
                if sb.get("boxScore"):
                    last_game_obj["boxScore"] = sb["boxScore"]
                break

    if not last_game_obj:
        # Preserve existing fresh JSON if walk failed temporarily
        try:
            with open(dest, encoding="utf-8") as f:
                out = json.load(f)
            if (out.get("lastGame") or {}).get("text"):
                age_days = (now - datetime.fromisoformat(out["generated_at"])).days
                if age_days <= FRESH_DAYS:
                    if standings:
                        out["standings"] = standings
                    out["generated_at"] = now.isoformat()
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
                    print("kept last-good with refreshed standings")
                    return 0
        except Exception:
            pass
        return 1

    out = {
        "generated_at": now.isoformat(),
        "team": "NC Dinos",
        "season": season,
        "lastGame": last_game_obj,
    }
    if standings:
        out["standings"] = standings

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
    print("wrote", dest, "->", last_game_obj["text"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
