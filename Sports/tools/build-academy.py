#!/usr/bin/env python3
"""Fetch St. Louis CITY SC Academy records, fixtures, and scoring leaders.

Reads FootyAccess's server-rendered team page (no CORS headers) to get each
age group's record and latest/next match, then pulls top scorers for the
current season from FootyAccess's MLS NEXT goals API. Writes
Sports/data/city-academy.json.

Exit codes:
  0  wrote Sports/data/city-academy.json (even if scorer leaders were unavailable)
  1  could not fetch or parse the team page (leaves existing JSON untouched)
"""
from datetime import datetime, timezone
import json
import os
import re
import sys
import time
import urllib.request

TEAM = "St. Louis City SC"
PAGE_URL = "https://www.footyaccess.com/leagues/mls-next/teams/St.%20Louis%20City%20SC"
API_BASE = "https://footy-access-dev.onrender.com/api"
AGES = ("U14", "U16", "U17", "U19")
USER_AGENT = "stljakeh.github.io-academy/1.0"
OUTPUT_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "data", "city-academy.json"
)


def fetch_text(url, timeout=30, retries=2):
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status != 200:
                    raise RuntimeError(f"HTTP {resp.status}")
                return resp.read().decode("utf-8", "ignore")
        except Exception as err:
            last_err = err
            if attempt + 1 < retries:
                time.sleep(3)
    raise RuntimeError(f"GET {url} failed: {last_err}")


def extract_season(html):
    """Return (season_label, api_year) from page metadata, e.g. ('2026–27', 2027)."""
    match = re.search(r"MLS NEXT\s+(\d{4})[–-](\d{2})", html)
    if match:
        start_yr = int(match.group(1))
        end_short = int(match.group(2))
        end_yr = (start_yr // 100) * 100 + end_short
        if end_yr < start_yr:
            end_yr += 100
        return f"{start_yr}–{end_short:02d}", end_yr
    now = datetime.now(timezone.utc)
    end_yr = now.year if now.month <= 7 else now.year + 1
    return f"{end_yr - 1}–{end_yr % 100:02d}", end_yr


def next_flight_chunks(html):
    """Yield decoded Next.js flight payloads as Python dicts/lists."""
    decoder = json.JSONDecoder()
    chunks = {}
    for part in html.split("self.__next_f.push([1,")[1:]:
        try:
            raw, _ = decoder.raw_decode(part.strip())
        except Exception:
            continue
        if not isinstance(raw, str) or ":" not in raw:
            continue
        slot, body = raw.split(":", 1)
        try:
            chunks[slot] = json.loads(body)
        except Exception:
            continue
    return chunks


def resolve_ref(value, chunks, depth=0):
    """Resolve Next.js flight references like '$30:props:children:0:...'."""
    if depth > 6 or not isinstance(value, str) or not value.startswith("$"):
        return value
    parts = value[1:].split(":")
    cur = chunks.get(parts[0])
    for key in parts[1:]:
        if isinstance(cur, dict) and key in cur:
            cur = cur[key]
        elif isinstance(cur, list) and key.isdigit() and int(key) < len(cur):
            cur = cur[int(key)]
        else:
            return None
    return resolve_ref(cur, chunks, depth + 1)


def find_team_payload(obj):
    """Recursively locate the props dict holding per-age-group teams & games."""
    if isinstance(obj, dict):
        teams = obj.get("teams")
        if (
            isinstance(teams, list)
            and teams
            and all(isinstance(t, dict) and "age" in t for t in teams)
        ):
            return obj
        for val in obj.values():
            found = find_team_payload(val)
            if found:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = find_team_payload(item)
            if found:
                return found
    return None


def parse_day(day_str):
    if not day_str:
        return None
    for fmt in ("%b %d, %Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(day_str)[:12].strip(), fmt)
        except ValueError:
            continue
    return None


def format_match(game, chunks, include_score=True):
    game = resolve_ref(game, chunks)
    if not isinstance(game, dict):
        return None
    rival = resolve_ref(game.get("rival"), chunks)
    if not isinstance(rival, dict) or not rival.get("name"):
        return None
    about = str(game.get("about") or "").replace("\xa0", " ").lower()
    marker = "@" if about.startswith("away") else "vs"
    dt = parse_day(game.get("day"))
    day_label = f"{dt.strftime('%b')} {dt.day}" if dt else str(game.get("day") or "")
    own, their = game.get("own"), game.get("their")
    if include_score and own is not None and their is not None:
        res = str(game.get("how") or ("W" if own > their else "L" if own < their else "D"))
        return f"{res} {own}-{their} {marker} {rival['name']} · {day_label}"
    return f"{marker} {rival['name']} · {day_label}"


def serialize_game(game, age, chunks, is_final=True):
    game = resolve_ref(game, chunks)
    if not isinstance(game, dict):
        return None
    rival = resolve_ref(game.get("rival"), chunks)
    if not isinstance(rival, dict) or not rival.get("name"):
        return None
    dt = parse_day(game.get("day"))
    if not dt:
        return None
    about = str(game.get("about") or "").replace("\xa0", " ").strip()
    is_home = not about.lower().startswith("away")
    comp = about.split(",", 1)[1].strip() if "," in about else ""
    own, their = game.get("own"), game.get("their")
    has_score = is_final and own is not None and their is not None
    res = ""
    if has_score:
        res = str(game.get("how") or ("W" if own > their else "L" if own < their else "D"))
    to_path = str(game.get("to") or "").strip()
    url = f"https://www.footyaccess.com{to_path}" if to_path.startswith("/") else ""
    return {
        "id": str(game.get("id") or f"{age}-{dt.strftime('%Y-%m-%d')}-{rival['name']}"),
        "date": dt.strftime("%Y-%m-%d"),
        "age": age,
        "isHome": is_home,
        "opp": rival["name"],
        "isFinal": has_score,
        "ourScore": own if has_score else None,
        "oppScore": their if has_score else None,
        "result": res,
        "comp": comp,
        "url": url,
    }


def parse_page(html):
    chunks = next_flight_chunks(html)
    payload = None
    for root in chunks.values():
        payload = find_team_payload(root)
        if payload:
            break
    if not payload:
        raise RuntimeError("Could not find FootyAccess age-group teams payload on page")

    by_age = {t["age"]: t for t in payload.get("teams", []) if isinstance(t, dict) and t.get("age")}
    next_map = payload.get("next") or {}
    teams = {}

    for age in AGES:
        entry_raw = by_age.get(age)
        league = (entry_raw or {}).get("league")
        if not isinstance(league, dict):
            print(f"{age}: no league record on page", file=sys.stderr)
            continue
        wins = int(league["won"])
        draws = int(league["tied"])
        losses = int(league["lost"])
        games = [g for g in (entry_raw.get("games") or []) if isinstance(g, dict)]
        played_games = [g for g in games if g.get("own") is not None and g.get("their") is not None]
        played_games.sort(key=lambda g: parse_day(g.get("day")) or datetime.min)
        last_game = format_match(played_games[-1], chunks, include_score=True) if played_games else None
        next_raw = next_map.get(age)
        next_game = format_match(next_raw, chunks, include_score=False) if next_raw else None

        calendar_games = []
        seen_ids = set()
        for g in played_games:
            item = serialize_game(g, age, chunks, is_final=True)
            if item and item["id"] not in seen_ids:
                seen_ids.add(item["id"])
                calendar_games.append(item)
        for g in games:
            if g.get("own") is None or g.get("their") is None:
                item = serialize_game(g, age, chunks, is_final=False)
                if item and item["id"] not in seen_ids:
                    seen_ids.add(item["id"])
                    calendar_games.append(item)
        if next_raw:
            item = serialize_game(next_raw, age, chunks, is_final=False)
            if item and item["id"] not in seen_ids:
                seen_ids.add(item["id"])
                calendar_games.append(item)
        calendar_games.sort(key=lambda g: (g["date"], g["age"], g["id"]))

        teams[age] = {
            "record": {
                "wins": wins,
                "losses": losses,
                "ties": draws,
                "points": wins * 3 + draws,
            },
            "goalsFor": league.get("scored"),
            "goalsAgainst": league.get("conceded"),
            "played": league.get("played"),
            "lastGame": last_game,
            "nextGame": next_game,
            "games": calendar_games,
        }
        print(
            f"{age}: {wins}-{losses}-{draws} ({wins * 3 + draws} pts, "
            f"{league.get('played')} games, {len(calendar_games)} scheduled) | "
            f"last {last_game} | next {next_game}"
        )

    if not teams:
        raise RuntimeError("No valid age-group records parsed from FootyAccess page")
    return teams


def fetch_season_leaders(api_year):
    """Fetch top 3 current-season goal scorers for each age group."""
    leaders = {}
    for age in AGES:
        url = f"{API_BASE}/mls-next/stats/players/goals?ageGroup={age}&season={api_year}&limit=10000"
        try:
            payload = json.loads(fetch_text(url, timeout=90))
        except Exception as err:
            print(f"{age} leaders unavailable: {err}", file=sys.stderr)
            continue

        rows = []
        for player in ((payload.get("data") or {}).get("scorers") or []):
            if player.get("team") != TEAM:
                continue
            stats = player.get("stats") or {}
            goals = int(stats.get("goals") or 0)
            if goals <= 0:
                continue
            apps = int(stats.get("matchdaySelections") or 0)
            rows.append({
                "pos": player.get("position") or "",
                "name": player.get("name") or "",
                "line": f"{goals} G · {apps} apps",
                "yellow": int(stats.get("yellowCards") or 0),
                "red": int(stats.get("redCards") or 0),
                "_sort": (-goals, -apps, player.get("name") or ""),
            })
        rows.sort(key=lambda r: r["_sort"])
        leaders[age] = [{k: v for k, v in r.items() if k != "_sort"} for r in rows[:3]]
    return leaders


def write_json_atomic(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = f"{path}.{os.getpid()}.tmp"
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def main():
    html = fetch_text(PAGE_URL)
    season_label, api_year = extract_season(html)
    teams = parse_page(html)

    leaders = fetch_season_leaders(api_year)
    for age, rows in leaders.items():
        if age in teams:
            teams[age]["prospects"] = rows
        print(f"{age} leaders: " + ", ".join(f"{r['name']} ({r['line']})" for r in rows))

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "team": "St. Louis CITY SC Academy",
        "season": season_label,
        "prospectsNote": "season totals",
        "teams": teams,
    }
    write_json_atomic(OUTPUT_PATH, out)
    print(f"wrote {OUTPUT_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
