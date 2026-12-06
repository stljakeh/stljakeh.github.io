# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The site owner, checking in daily as a personal St. Louis sports fan and tracker across desktop and mobile.

## Product Purpose

Deliver both fast daily scorekeeping and deep franchise reference in one place: checking live St. Louis game scores and standings in seconds, and exploring team rosters, player stats, news, and coaching history (including the All-Time Longest Tenured St. Louis Coaches leaderboard).

## Positioning

A focused, personal St. Louis Sports Ledger pairing live multi-league game data with curated local sports history across Cardinals, Blues, Battlehawks, St. Louis CITY SC, Ambush, national squads, and past St. Louis franchises—without third-party ad clutter or bloat.

## Operating Context

Dual hosting environment: serves as static files on GitHub Pages (`stljakeh.github.io`) and locally or in cloud preview via Node/Express (`server.js`). Data arrives from external sports APIs and pre-fetched JSON snapshots in `Sports/data/` maintained by `Sports/tools/` and `Sports/js/api.js`.

## Capabilities and Constraints

- Multi-page static-first HTML/CSS/JS web app (`index.html`, `Sports/dashboard.html`, `Sports/standings.html`, `Sports/rosters.html`, `Sports/stats.html`, `Sports/coaches.html`, `Sports/news.html`, `Sports/others.html`, `Sports/34-0.html`, `Sports/FPR.html`).
- **GitHub Pages compatibility is mandatory**: every page and UI update must continue working as static files without requiring server-side rendering or custom backend-only routes to function.
- **Data feeds are untouched**: existing API fetch logic (`Sports/js/api.js`), prefetch JSON snapshots (`Sports/data/`), and scraper/builder scripts (`Sports/tools/`) must not be altered or broken by design work.

## Brand Commitments

- Brand name: **St. Louis Sports Ledger** (`ST. LOUIS Sports Ledger`).
- Preserves an authentic, editorial sports-ledger identity and established St. Louis team names and records.

## Evidence on Hand

- Core pages: `index.html`, `Sports/dashboard.html`, `Sports/standings.html`, `Sports/rosters.html`, `Sports/stats.html`, `Sports/coaches.html`, `Sports/news.html`, `Sports/others.html`, `Sports/34-0.html`, `Sports/FPR.html`
- Styles & scripts: `Sports/css/theme.css`, `Sports/css/dashboard.css`, `Sports/css/nav.css`, `Sports/js/shared.js`, `Sports/js/render.js`, `Sports/js/api.js`, `Sports/js/config.js`
- Data directory (read-only/untouched): `Sports/data/`

## Product Principles

1. **Scores and standings at a glance**: surface live and recent results cleanly for quick daily check-ins.
2. **History and depth on demand**: give rosters, player stats, transactions, and multi-era coaching tenures clear structure and room to breathe.
3. **Static-first portability**: design changes must run cleanly on GitHub Pages static hosting as well as the local Express server.
4. **Never disrupt live data feeds**: treat API contracts, JSON files, and data scripts as immutable during UI work.
