#!/usr/bin/env python3
"""Prefetch ESPN team + schedule payloads server-side (GitHub Action).

Browsers increasingly can't rely on live ESPN fetches (the bare team
endpoint sends no CORS headers; public CORS proxies are flaky and
rate-limited). This fetches every dashboard/others team up front and writes
Sports/data/espn-prefetch.json, which the dashboard reads same-origin to
paint instantly — live fetches then revalidate behind it on the refresh cycle.

Payloads are trimmed to exactly the fields the render path reads (mirrors
STL.api.trimEspnTeam/trimEspnEvent in Sports/js/api.js):
  team: {record, standingSummary, nextEvent[]}
  events: [{id, date, seasonType?, name?,
            competitions: [{status, competitors, venue?, broadcasts?,
                            odds?, seasonType?}]}]
  competitors: [{team: {id, abbreviation, displayName}, homeAway,
                 score, winner}]

Stdlib only. Teams that fail are omitted (their cards load live as before).
Writes NOTHING and exits nonzero when zero teams succeed.
"""
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

BASE = "https://site.api.espn.com/apis/site/v2/sports"
UA = {"User-Agent": "stljakeh.github.io-espn/1.0"}
# (cardClass, sport, leagueSlug, espnId) — mirrors STL.config TEAMS +
# OTHER_TEAMS, minus the non-ESPN entries (KBO/NPB).
TEAMS = [
    ("cardinals", "baseball", "mlb", "24"),
    ("blues", "hockey", "nhl", "19"),
    ("city-sc", "soccer", "usa.1", "21812"),
    ("battlehawks", "football", "ufl", "112651"),
    ("steelers", "football", "nfl", "23"),
    ("bayern", "soccer", "ger.1", "132"),
    ("forest", "soccer", "eng.1", "393"),
    ("grampus", "soccer", "jpn.1", "7108"),
    ("kholood", "soccer", "ksa.1", "22028"),
    ("usmnt", "soccer", "all", "660"),
    ("germany", "soccer", "all", "481"),
    ("cougars", "basketball", "mens-college-basketball", "2565"),
    ("cougars-soccer", "soccer", "usa.ncaa.m.1", "17412"),
]

FIFA_CODES = {"usmnt": "USA", "germany": "GER"}


def ordinal_suffix(n):
    v = n % 100
    if 11 <= v <= 13:
        return "th"
    return {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")


def get_fifa_rankings():
    url = "https://api.fifa.com/api/v3/fifarankings/rankings/live?gender=1&sportType=0&language=en"
    try:
        data = get(url)
        out = {}
        for r in (data.get("Results") or []):
            code = str(r.get("IdCountry") or "").upper()
            rank = r.get("Rank")
            if code and rank:
                out[code] = {
                    "rank": int(rank),
                    "prevRank": int(r["PrevRank"]) if r.get("PrevRank") is not None else None,
                    "pts": float(r["TotalPoints"]) if r.get("TotalPoints") is not None else None,
                }
        return out
    except Exception:
        return {}


def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return json.loads(resp.read().decode("utf-8", "ignore"))


def trim_competitor(x):
    t = x.get("team") or {}
    return {
        "team": {"id": t.get("id"), "abbreviation": t.get("abbreviation"),
                 "displayName": t.get("displayName")},
        "homeAway": x.get("homeAway"),
        "score": x.get("score"),
        "winner": x.get("winner") is True,
    }


def trim_event(e):
    comps = e.get("competitions") or []
    if not comps or not isinstance(comps[0], dict):
        return None
    c = comps[0]
    tc = {"status": c.get("status"),
          "competitors": [trim_competitor(x) for x in (c.get("competitors") or [])]}
    for k in ("venue", "broadcasts", "odds", "seasonType"):
        if c.get(k):
            tc[k] = c[k]
    out = {"id": e.get("id"), "date": e.get("date"), "competitions": [tc]}
    if e.get("seasonType"):
        out["seasonType"] = e["seasonType"]
    if isinstance(e.get("season"), dict) and e["season"].get("displayName"):
        out["season"] = {"displayName": e["season"]["displayName"]}
    if e.get("name"):
        out["name"] = e["name"]
    return out


def trim_team(t):
    if not t:
        return None
    out = {
        "record": t.get("record"),
        "standingSummary": t.get("standingSummary") or "",
        "nextEvent": [e for e in
                      (trim_event(x) for x in (t.get("nextEvent") or [])) if e],
    }
    if t.get("fifaRank") is not None:
        out["fifaRank"] = t.get("fifaRank")
    if t.get("fifaPrevRank") is not None:
        out["fifaPrevRank"] = t.get("fifaPrevRank")
    if t.get("fifaPoints") is not None:
        out["fifaPoints"] = t.get("fifaPoints")
    return out


def main():
    out = {"generated_at": datetime.now(timezone.utc).isoformat(), "teams": {}}
    failed = []
    fifa_map = get_fifa_rankings()
    for card_class, sport, slug, tid in TEAMS:
        base = "%s/%s/%s/teams/%s" % (BASE, sport, slug, tid)
        try:
            team = (get(base).get("team") or {})
            events = get(base + "/schedule").get("events") or []
            if sport == "soccer":
                seen = {str(e.get("id")) for e in events if e.get("id")}
                fix_urls = [base + "/schedule?fixture=true"]
                if card_class not in FIFA_CODES and slug not in ("all", "usa.ncaa.m.1"):
                    fix_urls.append("%s/soccer/all/teams/%s/schedule?fixture=true" % (BASE, tid))
                for fu in fix_urls:
                    try:
                        fix = get(fu).get("events") or []
                        for fe in fix:
                            fid = fe.get("id")
                            if fid and str(fid) not in seen:
                                events.append(fe)
                                seen.add(str(fid))
                    except Exception:
                        pass
            if card_class in FIFA_CODES:
                f = fifa_map.get(FIFA_CODES[card_class])
                if f:
                    team["fifaRank"] = f["rank"]
                    team["fifaPrevRank"] = f["prevRank"]
                    team["fifaPoints"] = f["pts"]
                    team["standingSummary"] = "%d%s in FIFA World Ranking" % (f["rank"], ordinal_suffix(f["rank"]))
                else:
                    team["standingSummary"] = ""
            out["teams"][card_class] = {
                "team": trim_team(team),
                "events": [e for e in (trim_event(x) for x in events) if e],
            }
            print("%-15s team+schedule ok (%d events)" % (card_class, len(events)))
        except Exception as e:
            failed.append(card_class)
            print("%-15s FAIL %s" % (card_class, e), file=sys.stderr)
    if not out["teams"]:
        print("zero teams succeeded", file=sys.stderr)
        return 1
    dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data",
                        "espn-prefetch.json")
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp_dest = dest + ".%d.tmp" % os.getpid()
    try:
        with open(tmp_dest, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp_dest, dest)
    except Exception:
        if os.path.exists(tmp_dest):
            os.remove(tmp_dest)
        raise
    meta = os.path.join(os.path.dirname(dest), "espn-prefetch-meta.json")
    tmp_meta = meta + ".%d.tmp" % os.getpid()
    try:
        with open(tmp_meta, "w", encoding="utf-8") as f:
            json.dump({"generated_at": out["generated_at"]}, f)
            f.write("\n")
        os.replace(tmp_meta, meta)
    except Exception:
        if os.path.exists(tmp_meta):
            os.remove(tmp_meta)
        raise
    size_kb = os.path.getsize(dest) // 1024
    print("wrote %s (%d KB, %d/%d teams%s)" % (
        dest, size_kb, len(out["teams"]), len(TEAMS),
        "" if not failed else ", failed: " + ",".join(failed)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
