#!/usr/bin/env python3
"""Build Sports/data/mls-coaching-carousel.json from Wikipedia MLS coaching changes tables.

Stdlib only. Pulls the current MLS season page (plus the previous season's
in-season moves so interim spells resolve back to the last permanent coach and
still-open vacancies remain listed), resolves previous clubs via Wikipedia
infoboxes + verified overrides, resolves club crests via ESPN APIs, and writes
Sports/data/mls-coaching-carousel.json atomically.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_PATH = ROOT / "data" / "mls-coaching-carousel.json"

UA = "stl-sports-dashboard/1.0 (https://github.com/stljakeh/stljakeh.github.io)"
TIMEOUT = 20
RETRIES = 3

WP_API = "https://en.wikipedia.org/w/api.php"
ESPN_MLS_TEAMS = "https://site.api.espn.com/apis/site/v2/sports/soccer/usa.1/teams?limit=50"
ESPN_SEARCH = "https://site.web.api.espn.com/apis/search/v2"

# Short display labels matching the Almanac carousel layout.
CLUB_SHORT = {
    "Orlando City SC": "Orlando",
    "CF Montréal": "Montréal",
    "Columbus Crew": "Columbus",
    "Philadelphia Union": "Philadelphia",
    "Austin FC": "Austin",
    "Inter Miami CF": "Miami",
    "Portland Timbers": "Portland",
    "Sporting Kansas City": "Kansas",
    "Los Angeles FC": "LAFC",
    "New York City FC": "NYCFC",
    "D.C. United": "D.C.",
    "Toronto FC": "Toronto",
    "St. Louis City SC": "St. Louis",
    "St. Louis CITY SC": "St. Louis",
    "LA Galaxy": "LA Galaxy",
    "Atlanta United FC": "Atlanta",
    "Charlotte FC": "Charlotte",
    "Chicago Fire FC": "Chicago",
    "Colorado Rapids": "Colorado",
    "FC Cincinnati": "Cincinnati",
    "FC Dallas": "Dallas",
    "Houston Dynamo FC": "Houston",
    "Minnesota United FC": "Minnesota",
    "Nashville SC": "Nashville",
    "New England Revolution": "New England",
    "New York Red Bulls": "NY Red Bulls",
    "Real Salt Lake": "Salt Lake",
    "San Diego FC": "San Diego",
    "San Jose Earthquakes": "San Jose",
    "Seattle Sounders FC": "Seattle",
    "Vancouver Whitecaps FC": "Vancouver",
}

# Verified previous clubs for coaches where Wikipedia infoboxes omit assistant
# or B-team roles, or where a different club was their true immediate prior role.
PREV_CLUB_OVERRIDES = {
    "andre jardine": "Shabab Al Ahli",
    "juan guerra": "Houston Dynamo FC",
    "ryan richter": "Philadelphia Union II",
    "jim curtin": "Philadelphia Union",
    "kily gonzalez": "Platense",
    "marti cifuentes": "Leicester City",
    "dick schreuder": "NEC Nijmegen",
    "wilfried nancy": "Celtic",
    "lee johnson": "Lommel SK",
    "oscar pareja": "Orlando City SC",
}

# Verified logo overrides (e.g. clubs missing/404 on ESPN's soccer CDN or B-teams).
LOGO_OVERRIDES = {
    "shabab al ahli": "https://upload.wikimedia.org/wikipedia/en/0/02/Shabab_Al_Ahli_logo.svg",
    "philadelphia union ii": "https://a.espncdn.com/i/teamlogos/soccer/500/18445.png",
    "club america": "https://a.espncdn.com/i/teamlogos/soccer/500/227.png",
    "platense": "https://a.espncdn.com/i/teamlogos/soccer/500/7764.png",
    "leicester city": "https://a.espncdn.com/i/teamlogos/soccer/500/375.png",
    "nec nijmegen": "https://a.espncdn.com/i/teamlogos/soccer/500/147.png",
    "celtic": "https://a.espncdn.com/i/teamlogos/soccer/500/256.png",
    "lommel sk": "https://a.espncdn.com/i/teamlogos/soccer/500/22269.png",
    "sparta prague": "https://a.espncdn.com/i/teamlogos/soccer/500/433.png",
}

# Display name aliases so Wikipedia club names match ESPN cleanly.
TEAM_DISPLAY_OVERRIDES = {
    "Los Angeles FC": "LAFC",
    "AC Sparta Prague": "Sparta Prague",
    "Club Atlético Platense": "Platense",
    "Leicester City F.C.": "Leicester City",
    "NEC Nijmegen": "NEC Nijmegen",
    "Celtic F.C.": "Celtic",
    "Lommel S.K.": "Lommel SK",
    "Shabab Al Ahli Club": "Shabab Al Ahli",
}


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
    return s


def http_get(url: str, accept: str = "application/json") -> bytes:
    last_err: Exception | None = None
    for attempt in range(RETRIES):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": UA, "Accept": accept}
            )
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                return resp.read()
        except Exception as err:
            last_err = err
            if attempt < RETRIES - 1:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET failed for {url}: {last_err}")


def fetch_json(url: str) -> dict:
    return json.loads(http_get(url).decode("utf-8"))


def url_is_ok(url: str) -> bool:
    if not url:
        return False
    try:
        req = urllib.request.Request(
            url, headers={"User-Agent": UA}, method="HEAD"
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def wp_get_wikitext(title: str) -> str | None:
    params = urllib.parse.urlencode(
        {
            "action": "query",
            "redirects": "1",
            "titles": title,
            "prop": "revisions",
            "rvprop": "content",
            "rvslots": "main",
            "format": "json",
        }
    )
    data = fetch_json(f"{WP_API}?{params}")
    pages = data.get("query", {}).get("pages", {})
    if not pages:
        return None
    page = next(iter(pages.values()))
    if "missing" in page:
        return None
    revs = page.get("revisions") or []
    if not revs:
        return None
    return revs[0].get("slots", {}).get("main", {}).get("*") or ""


def strip_refs_and_comments(text: str) -> str:
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"<ref[^>]*/>", "", text, flags=re.I)
    text = re.sub(r"<ref\b[^>]*>.*?</ref>", "", text, flags=re.I | re.S)
    # Remove {{efn|...}} footnote templates (handling simple nesting).
    for _ in range(3):
        new_text = re.sub(r"\{\{\s*(?:efn|note|refn)\s*\|[^{}]*\}\}", "", text, flags=re.I)
        if new_text == text:
            break
        text = new_text
    return text


def split_top_level(text: str, sep: str) -> list[str]:
    """Split text on `sep` only outside [[...]] and {{...}}."""
    parts: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(text)
    brack = 0
    brace = 0
    slen = len(sep)
    while i < n:
        if text[i : i + 2] == "[[":
            brack += 1
            buf.append("[[")
            i += 2
            continue
        if text[i : i + 2] == "]]" and brack > 0:
            brack -= 1
            buf.append("]]")
            i += 2
            continue
        if text[i : i + 2] == "{{":
            brace += 1
            buf.append("{{")
            i += 2
            continue
        if text[i : i + 2] == "}}" and brace > 0:
            brace -= 1
            buf.append("}}")
            i += 2
            continue
        if brack == 0 and brace == 0 and text[i : i + slen] == sep:
            parts.append("".join(buf))
            buf = []
            i += slen
            continue
        buf.append(text[i])
        i += 1
    parts.append("".join(buf))
    return parts


def parse_wiki_cell(raw: str) -> tuple[str, str]:
    """Return (display_text, wiki_title) from a MediaWiki table cell."""
    wiki_title = ""
    # Strip leading cell attributes (e.g. rowspan="2" | ...)
    attr_split = split_top_level(raw, "|")
    if len(attr_split) > 1 and re.search(r"(rowspan|colspan|style|align|class)\s*=", attr_split[0], re.I):
        raw = "|".join(attr_split[1:])

    # Detect {{sortname|First|Last|...|dab=...}}
    sn = re.search(r"\{\{\s*sortname\s*\|([^}]+)\}\}", raw, re.I)
    if sn:
        args = [a.strip() for a in sn.group(1).split("|")]
        pos_args = [a for a in args if "=" not in a]
        named = {}
        for a in args:
            if "=" in a:
                k, v = a.split("=", 1)
                named[k.strip().lower()] = v.strip()
        first = pos_args[0] if len(pos_args) >= 1 else ""
        last = pos_args[1] if len(pos_args) >= 2 else ""
        display = f"{first} {last}".strip()
        if "dab" in named and named["dab"]:
            wiki_title = f"{display} ({named['dab']})"
        elif len(pos_args) >= 3 and pos_args[2]:
            wiki_title = pos_args[2]
        else:
            wiki_title = display
        # Preserve trailing parentheticals like (interim)
        cleaned = re.sub(r"\{\{\s*sortname\s*\|[^}]+\}\}", display, raw, flags=re.I)
    else:
        cleaned = raw
        # Grab first [[Target|Label]] or [[Target]]
        lk = re.search(r"\[\[([^|\]]+)(?:\|([^\]]+))?\]\]", cleaned)
        if lk:
            wiki_title = lk.group(1).strip()

    # Strip remaining templates like {{flagicon|USA}}, {{dts|...}}
    cleaned = re.sub(r"\{\{\s*(?:flagicon|flag|nowrap|nbsp)[^}]*\}\}", " ", cleaned, flags=re.I)
    # Replace [[Target|Label]] -> Label, [[Target]] -> Target
    cleaned = re.sub(r"\[\[(?:[^|\]]+\|)?([^\]]+)\]\]", r"\1", cleaned)
    # Strip any leftover templates
    for _ in range(3):
        next_c = re.sub(r"\{\{[^{}]*\}\}", "", cleaned)
        if next_c == cleaned:
            break
        cleaned = next_c
    # Strip wiki italics/bold and HTML tags
    cleaned = re.sub(r"''+", "", cleaned)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html.unescape(cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned, wiki_title


def parse_coaching_table(wikitext: str, season: int) -> list[dict]:
    m = re.search(
        r"===+[^=\n]*(?:coach|manag)[^=\n]*===+(.*?)(?=\n==|\Z)",
        wikitext,
        re.S | re.I,
    )
    if not m:
        return []
    section = strip_refs_and_comments(m.group(1))
    tm = re.search(r"\{\|[^\n]*class=\"[^\"]*wikitable[^\"]*\"(.*?)\|\}", section, re.S | re.I)
    if not tm:
        return []

    table_body = tm.group(1)
    # Split table rows on lines starting with |-
    raw_rows = re.split(r"(?m)^\|-[^\n]*\n?", table_body)

    headers: list[str] = []
    # active_spans[col_idx] = (remaining_rows, (text, wiki_title))
    active_spans: dict[int, tuple[int, tuple[str, str]]] = {}
    parsed_rows: list[dict] = []

    for rtext in raw_rows:
        rtext = rtext.strip()
        if not rtext:
            continue

        # Header row
        if not headers and rtext.startswith("!"):
            h_cells: list[str] = []
            for line in rtext.splitlines():
                line = line.strip()
                if line.startswith("!"):
                    line = line[1:]
                for part in split_top_level(line, "!!"):
                    txt, _ = parse_wiki_cell(part)
                    h_cells.append(txt.lower())
            headers = h_cells
            continue

        if not headers:
            continue

        # Extract raw cells from row lines
        raw_cells: list[str] = []
        for line in rtext.splitlines():
            ls = line.strip()
            if not ls or ls.startswith("!"):
                continue
            if ls.startswith("|"):
                ls = ls[1:]
                for part in split_top_level(ls, "||"):
                    raw_cells.append(part.strip())
            elif raw_cells:
                raw_cells[-1] += " " + ls

        if not raw_cells:
            continue

        ncols = len(headers)
        row_vals: list[tuple[str, str] | None] = [None] * ncols
        next_spans: dict[int, tuple[int, tuple[str, str]]] = {}

        # Place active rowspans first
        for cidx, (rem, val) in active_spans.items():
            if cidx < ncols:
                row_vals[cidx] = val
                if rem > 1:
                    next_spans[cidx] = (rem - 1, val)

        col = 0
        for rc in raw_cells:
            while col < ncols and row_vals[col] is not None:
                col += 1
            if col >= ncols:
                break

            rowspan = 1
            colspan = 1
            head_part = split_top_level(rc, "|")[0]
            if len(split_top_level(rc, "|")) > 1:
                rs = re.search(r"rowspan\s*=\s*\"?(\d+)\"?", head_part, re.I)
                cs = re.search(r"colspan\s*=\s*\"?(\d+)\"?", head_part, re.I)
                if rs:
                    rowspan = max(1, int(rs.group(1)))
                if cs:
                    colspan = max(1, int(cs.group(1)))

            val = parse_wiki_cell(rc)
            for k in range(colspan):
                if col + k < ncols:
                    row_vals[col + k] = val
                    if rowspan > 1:
                        next_spans[col + k] = (rowspan - 1, val)
            col += colspan

        active_spans = next_spans

        def get_col(*keys: str) -> tuple[str, str]:
            for idx, h in enumerate(headers):
                if any(k in h for k in keys) and row_vals[idx] is not None:
                    return row_vals[idx]  # type: ignore[return-value]
            return ("", "")

        team, team_wiki = get_col("team", "club")
        out_coach, out_wiki = get_col("outgoing", "depart")
        manner, _ = get_col("manner", "reason")
        vacancy_date, _ = get_col("vacancy", "date of dep")
        pos, _ = get_col("position")
        in_coach, in_wiki = get_col("incoming", "appoint")
        appt_date, _ = get_col("appointment")

        if not team or not out_coach:
            continue

        parsed_rows.append(
            {
                "season": season,
                "team": team,
                "teamWiki": team_wiki,
                "outCoach": out_coach,
                "outWiki": out_wiki,
                "manner": manner,
                "vacancyDate": vacancy_date,
                "position": pos,
                "inCoach": in_coach,
                "inWiki": in_wiki,
                "apptDate": appt_date,
            }
        )

    return parsed_rows


def is_interim(name: str) -> bool:
    return bool(re.search(r"\b(interim|caretaker)\b", name or "", re.I))


def clean_coach_name(name: str) -> str:
    s = re.sub(r"\s*\([^)]*(?:interim|caretaker)[^)]*\)\s*", " ", name or "", flags=re.I)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def collapse_carousel_moves(rows: list[dict]) -> list[dict]:
    """Combine in-season previous year + current year rows, collapsing interim bridges."""
    moves: list[dict] = []
    # Map normalized club -> (index of open move, normalized interim coach name)
    open_by_club: dict[str, tuple[int, str]] = {}

    for r in rows:
        club_key = norm(r["team"])
        out_raw = r["outCoach"]
        in_raw = r["inCoach"]
        out_int = is_interim(out_raw)
        in_int = is_interim(in_raw)
        in_blank = not in_raw or in_raw.lower() in {"tbd", "tba", "vacant", "—", "-", "n/a"}

        out_clean = clean_coach_name(out_raw)
        in_raw_clean = clean_coach_name(in_raw) if not in_blank else ""
        in_clean = "" if (in_int or in_blank) else in_raw_clean

        # Close an open interim bridge even if Wikipedia omitted "(interim)" on the follow-up row.
        if club_key in open_by_club:
            open_idx, open_interim_key = open_by_club[club_key]
            out_matches_interim = bool(open_interim_key) and norm(out_clean) == open_interim_key
            if out_int or out_matches_interim:
                mv = moves[open_idx]
                if not in_int and not in_blank:
                    mv["inCoach"] = in_clean
                    mv["inWiki"] = r["inWiki"] or in_clean
                    mv["date"] = r["apptDate"] or r["vacancyDate"]
                    mv["open"] = False
                    del open_by_club[club_key]
                else:
                    mv["date"] = r["apptDate"] or r["vacancyDate"] or mv["date"]
                    if in_int and in_raw_clean:
                        open_by_club[club_key] = (open_idx, norm(in_raw_clean))
                continue

        # New coaching departure
        mv = {
            "newTeam": r["team"],
            "outCoach": out_clean,
            "outWiki": r["outWiki"] or out_clean,
            "inCoach": in_clean if in_clean else "TBD",
            "inWiki": "" if not in_clean else (r["inWiki"] or in_clean),
            "date": r["apptDate"] if in_clean else r["vacancyDate"],
            "open": not bool(in_clean),
            "season": r["season"],
        }
        moves.append(mv)
        if mv["open"]:
            open_by_club[club_key] = (len(moves) - 1, norm(in_raw_clean) if in_int else "")
        elif club_key in open_by_club:
            # New permanent hire supersedes an older unclosed interim record
            del open_by_club[club_key]

    return moves


def clean_club_name(raw: str) -> str:
    lk = re.search(r"\[\[(?:[^|\]]+\|)?([^\]]+)\]\]", raw)
    s = lk.group(1) if lk else raw
    s = re.sub(r"\([^)]*\)", "", s)
    s = re.sub(r"''+", "", s)
    s = html.unescape(re.sub(r"\s+", " ", s)).strip(" →->*")
    return TEAM_DISPLAY_OVERRIDES.get(s, s)


def lookup_prev_club_wp(wiki_title: str, new_team: str) -> str:
    if not wiki_title:
        return ""
    try:
        text = wp_get_wikitext(wiki_title)
    except Exception:
        return ""
    if not text:
        return ""

    entries: list[tuple[int, str]] = []
    for m in re.finditer(r"^\|\s*manager_?clubs(\d+)\s*=\s*(.+)$", text, re.M | re.I):
        idx = int(m.group(1))
        val = m.group(2).strip()
        if not val:
            continue
        entries.append((idx, val))
    if not entries:
        return ""

    entries.sort(key=lambda x: x[0])
    new_key = norm(new_team)

    # Walk backwards to find the most recent distinct club before the new MLS club.
    for _, raw in reversed(entries):
        if re.search(r"\b(interim|caretaker|assistant|youth|academy|u\d{2})\b", raw, re.I):
            continue
        club = clean_club_name(raw)
        if not club:
            continue
        ck = norm(club)
        if ck == new_key or (len(new_key) >= 4 and (new_key in ck or ck in new_key)):
            continue
        # Also skip bare national youth squads
        if re.search(r"\bU-?\d{2}\b", club):
            continue
        return club
    return ""


def load_espn_mls_teams() -> dict[str, tuple[str, str]]:
    """Return map normalized_name -> (displayName, logoUrl)."""
    result: dict[str, tuple[str, str]] = {}
    data = fetch_json(ESPN_MLS_TEAMS)
    leagues = (data.get("sports") or [{}])[0].get("leagues") or [{}]
    for entry in leagues[0].get("teams") or []:
        t = entry.get("team") or {}
        dname = t.get("displayName") or ""
        short = t.get("shortDisplayName") or ""
        nick = t.get("name") or ""
        logos = t.get("logos") or []
        href = logos[0].get("href") if logos else ""
        if not href and t.get("id"):
            href = f"https://a.espncdn.com/i/teamlogos/soccer/500/{t['id']}.png"
        for alias in (dname, short, nick, t.get("abbreviation") or ""):
            if alias:
                result[norm(alias)] = (TEAM_DISPLAY_OVERRIDES.get(dname, dname), href)
    return result


def resolve_club_logo(club_name: str, mls_map: dict[str, tuple[str, str]], cache: dict[str, str]) -> str:
    key = norm(club_name)
    if not key:
        return ""
    if key in cache:
        return cache[key]
    if key in LOGO_OVERRIDES:
        cache[key] = LOGO_OVERRIDES[key]
        return cache[key]
    if key in mls_map:
        cache[key] = mls_map[key][1]
        return cache[key]
    # Try ESPN search API for non-MLS clubs worldwide.
    try:
        q = urllib.parse.urlencode({"limit": "8", "type": "team", "query": club_name})
        data = fetch_json(f"{ESPN_SEARCH}?{q}")
        best_url = ""
        for res in data.get("results") or []:
            for c in res.get("contents") or []:
                if c.get("sport") != "soccer":
                    continue
                img = (c.get("image") or {}).get("default") or ""
                if not img:
                    continue
                cname = norm(c.get("displayName") or "")
                # Skip B/II/women's squads unless specifically requested
                if " ii" in cname and " ii" not in key:
                    continue
                if "women" in cname and "women" not in key:
                    continue
                if cname == key or key in cname or cname in key:
                    if url_is_ok(img):
                        best_url = img
                        break
            if best_url:
                break
        if best_url:
            cache[key] = best_url
            return best_url
    except Exception:
        pass
    cache[key] = ""
    return ""


def parse_sort_date(date_str: str) -> dt.date:
    s = re.sub(r"\s+", " ", (date_str or "")).strip()
    for fmt in ("%B %d, %Y", "%d %B %Y", "%b %d, %Y"):
        try:
            return dt.datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return dt.date.min


def detect_season_pair() -> tuple[int, int, str, str]:
    """Find the latest MLS season Wikipedia page with a Coaching changes table."""
    year = dt.datetime.now(dt.timezone.utc).year
    candidates = [year + 1, year, year - 1]
    curr_year = None
    curr_text = None
    for y in candidates:
        t = wp_get_wikitext(f"{y} Major League Soccer season")
        if t and re.search(r"===+[^=\n]*(?:coach|manag)[^=\n]*===+", t, re.I):
            curr_year = y
            curr_text = t
            break
    if curr_year is None or curr_text is None:
        raise RuntimeError("Could not find current MLS season coaching changes table on Wikipedia")

    prev_year = curr_year - 1
    prev_text = wp_get_wikitext(f"{prev_year} Major League Soccer season") or ""
    return prev_year, curr_year, prev_text, curr_text


def load_existing_moves() -> dict[str, dict]:
    if not OUT_PATH.exists():
        return {}
    try:
        data = json.loads(OUT_PATH.read_text(encoding="utf-8"))
        out: dict[str, dict] = {}
        for m in data.get("moves") or []:
            k = f"{norm(m.get('newTeam', ''))}|{norm(m.get('inCoach', ''))}"
            out[k] = m
        return out
    except Exception:
        return {}


def main() -> int:
    prev_year, curr_year, prev_text, curr_text = detect_season_pair()
    prev_rows_all = parse_coaching_table(prev_text, prev_year) if prev_text else []
    # Keep only in-season moves from the previous season (drop prior winter's pre-season hires).
    prev_in_season = [
        r for r in prev_rows_all if "pre-season" not in (r.get("position") or "").lower()
    ]
    curr_rows = parse_coaching_table(curr_text, curr_year)

    combined_rows = prev_in_season + curr_rows
    if not combined_rows:
        raise RuntimeError(f"Parsed 0 coaching change rows for {prev_year}/{curr_year}")

    collapsed = collapse_carousel_moves(combined_rows)
    mls_map = load_espn_mls_teams()
    existing = load_existing_moves()
    logo_cache: dict[str, str] = {}

    # Track outgoing coaches in this carousel so intra-MLS swaps resolve automatically.
    out_coach_club: dict[str, str] = {}
    for mv in collapsed:
        ok = norm(mv["outCoach"])
        if ok:
            out_coach_club[ok] = TEAM_DISPLAY_OVERRIDES.get(mv["newTeam"], mv["newTeam"])

    output_moves: list[dict] = []
    for mv in collapsed:
        raw_new = mv["newTeam"]
        new_display = TEAM_DISPLAY_OVERRIDES.get(raw_new, raw_new)
        new_key = norm(raw_new)
        club_short = CLUB_SHORT.get(raw_new) or CLUB_SHORT.get(new_display) or new_display
        new_logo = resolve_club_logo(raw_new, mls_map, logo_cache)

        in_coach = mv["inCoach"]
        prev_team = ""
        prev_logo = ""
        if not mv["open"]:
            in_key = norm(in_coach)
            ek = f"{norm(new_display)}|{in_key}"
            if in_key in out_coach_club and norm(out_coach_club[in_key]) != new_key:
                prev_team = out_coach_club[in_key]
            elif in_key in PREV_CLUB_OVERRIDES:
                prev_team = PREV_CLUB_OVERRIDES[in_key]
            else:
                prev_team = lookup_prev_club_wp(mv["inWiki"], new_display)
                if not prev_team and ek in existing:
                    prev_team = existing[ek].get("prevTeam", "")

            if prev_team:
                prev_team = TEAM_DISPLAY_OVERRIDES.get(prev_team, prev_team)
                prev_logo = resolve_club_logo(prev_team, mls_map, logo_cache)
                if not prev_logo and ek in existing and norm(existing[ek].get("prevTeam", "")) == norm(prev_team):
                    prev_logo = existing[ek].get("prevLogo", "")

        output_moves.append(
            {
                "club": club_short,
                "newTeam": new_display,
                "newLogo": new_logo,
                "outCoach": mv["outCoach"],
                "inCoach": in_coach,
                "prevTeam": prev_team,
                "prevLogo": prev_logo,
                "date": mv["date"],
                "open": bool(mv["open"]),
            }
        )

    # Sort open seats first, then newest appointments first.
    output_moves.sort(key=lambda m: (0 if m["open"] else 1, -parse_sort_date(m["date"]).toordinal(), m["club"]))

    payload = {
        "generated_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "season": f"{prev_year}–{curr_year}",
        "cycle_label": f"MLS {prev_year}–{str(curr_year)[-2:]} Coaching Carousel",
        "source": f"Wikipedia ({prev_year} & {curr_year} Major League Soccer season)",
        "moves": output_moves,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".mls-carousel-", suffix=".json", dir=str(OUT_PATH.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp_name, OUT_PATH)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise

    print(f"Wrote {len(output_moves)} moves to {OUT_PATH} ({payload['season']})")
    for m in output_moves:
        print(f"  {m['club']:13s} | {m['outCoach']:20s} -> {m['inCoach']:18s} | from={m['prevTeam'] or '-':22s} | logo={'ok' if m['prevLogo'] or m['open'] else 'MISSING'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
