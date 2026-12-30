window.STL = window.STL || {};

STL.config = {
  // MLS season id is per-season; next year's comes from mlssoccer.com's currentSeasonSportecId.
  MLS_SEASON_ID: 'MLS-SEA-0001KA',
  MLS_COMPETITION_ID: 'MLS-COM-000001',
  // Western Conference: MLS three-letter code -> ESPN team id. Codes verified 2026-09-25 (LAG = 'LA').
  MLSWEST: [
    { code: 'COL', espn: '184' },
    { code: 'DAL', espn: '185' },
    { code: 'SKC', espn: '186' },
    { code: 'LA', espn: '187' },
    { code: 'HOU', espn: '6077' },
    { code: 'RSL', espn: '4771' },
    { code: 'SJ', espn: '191' },
    { code: 'POR', espn: '9723' },
    { code: 'SEA', espn: '9726' },
    { code: 'VAN', espn: '9727' },
    { code: 'MIN', espn: '17362' },
    { code: 'LAFC', espn: '18966' },
    { code: 'ATX', espn: '20906' },
    { code: 'STL', espn: '21812' },
    { code: 'SD', espn: '22529' }
  ],

  TEAMS: [
    {
      id: '24',
      name: 'St. Louis Cardinals',
      heroName: 'Cardinals',
      tileName: 'Cardinals',
      tileSub: 'MLB',
      league: 'MLB',
      leagueFull: 'National League Central',
      sport: 'baseball',
      leagueSlug: 'mlb',
      cardClass: 'cardinals',
      icon: 'STL',
      logo: 'https://a.espncdn.com/i/teamlogos/mlb/500/stl.png',
      // MLB Stats API team id (ESPN id 24 != MLBAM id). Used to pin the
      // previous season's final record while ESPN's schedule is empty.
      mlbamId: 138,
      links: [
        { text: 'Official Site', href: 'https://www.mlb.com/cardinals' },
        { text: 'Schedule', href: 'https://www.mlb.com/cardinals/schedule' },
        { text: 'Tickets', href: 'https://www.mlb.com/cardinals/tickets' },
      ]
    },
    {
      id: '19',
      name: 'St. Louis Blues',
      heroName: 'Blues',
      tileName: 'Blues',
      tileSub: 'NHL',
      league: 'NHL',
      leagueFull: 'Central Division',
      sport: 'hockey',
      leagueSlug: 'nhl',
      cardClass: 'blues',
      icon: 'STL',
      logo: 'https://a.espncdn.com/i/teamlogos/nhl/500/stl.png',
      links: [
        { text: 'Official Site', href: 'https://www.nhl.com/blues' },
        { text: 'Schedule', href: 'https://www.nhl.com/blues/schedule' },
        { text: 'Tickets', href: 'https://www.nhl.com/blues/tickets' },
      ]
    },
    {
      id: '21812',
      name: 'St. Louis CITY sc',
      heroName: 'CITY SC',
      tileName: 'CITY SC',
      tileSub: 'MLS',
      noThe: true,
      league: 'MLS',
      leagueFull: 'Western Conference',
      sport: 'soccer',
      leagueSlug: 'usa.1',
      cardClass: 'city-sc',
      icon: 'CITY',
      logo: 'https://a.espncdn.com/i/teamlogos/soccer/500/21812.png',
      links: [
        { text: 'Official Site', href: 'https://www.stlcitysc.com' },
        { text: 'Schedule', href: 'https://www.stlcitysc.com/schedule' },
        { text: 'Tickets', href: 'https://www.stlcitysc.com/tickets' },
        { text: 'Datavizer', href: 'https://www.soccerdatavizer.com' },
      ]
    },
    {
      id: '112651',
      name: 'St. Louis Battlehawks',
      heroName: 'Battlehawks',
      tileName: 'Battlehawks',
      tileSub: 'UFL',
      league: 'UFL',
      leagueFull: 'UFL',
      sport: 'football',
      leagueSlug: 'ufl',
      cardClass: 'battlehawks',
      icon: 'STL',
      logo: 'https://a.espncdn.com/i/teamlogos/ufl/500/stl.png',
      standingOverride: '2nd in UFL',
      nextGameFallback: {
        id: 'ufl-2027-opener-tba',
        synthetic: true,
        date: '2027-03-27T18:00:00Z',
        name: 'TBA at St. Louis Battlehawks',
        shortName: 'TBA @ STL',
        competitions: [{
          date: '2027-03-27T18:00:00Z',
          venue: { fullName: "The Dome at America's Center" },
          broadcasts: [],
          status: {
            displayClock: '0:00',
            type: { state: 'pre', completed: false, name: 'STATUS_SCHEDULED', detail: 'Sat, Mar 27 · 1:00 PM CT' }
          },
          competitors: [
            { homeAway: 'home', team: { id: '112651', displayName: 'St. Louis Battlehawks', abbreviation: 'STL' } },
            { homeAway: 'away', team: { id: 'tba', displayName: 'TBA', abbreviation: 'TBA' } }
          ]
        }]
      },
      links: [
        { text: 'Official Site', href: 'https://www.theufl.com/teams/st-louis' },
        { text: 'Schedule', href: 'https://www.theufl.com/teams/st-louis/schedule' },
        { text: 'Tickets', href: 'https://www.theufl.com/teams/st-louis/tickets' },
      ]
    },
    {
      id: '680522',
      name: 'St. Louis Ambush',
      heroName: 'Ambush',
      tileName: 'Ambush',
      tileSub: 'MASL',
      league: 'MASL',
      leagueFull: 'Major Arena Soccer League',
      sport: 'soccer',
      leagueSlug: 'masl',
      cardClass: 'ambush',
      icon: 'STL',
      logo: 'https://digitalshift-stats.us-lax-1.linodeobjects.com/bfbdcb2a-4f27-40fd-8e9d-0c31cbc1b1f6/team-logo_url-84288-ambush-1606244017657345008-100.png',
      masl: true,
      links: [
        { text: 'Official Site', href: 'https://www.stlambush.com' },
        { text: 'Schedule', href: 'https://www.stlambush.com/stats#/team-schedule?team_id=680522' },
        { text: 'Watch', href: 'https://www.si.com/si-tv' },
        { text: 'Tickets', href: 'https://www.ticketmaster.com/st-louis-ambush-tickets/artist/1146720' },
      ]
    },
    {
      id: 'gateway-gold',
      name: 'St. Louis Gateway Gold',
      heroName: 'Gateway Gold',
      tileName: 'Gateway Gold',
      tileSub: 'PSL',
      league: 'PSL',
      leagueFull: 'Professional Softball League',
      sport: 'softball',
      leagueSlug: 'psl',
      cardClass: 'gateway-gold',
      icon: 'GOLD',
      logo: 'https://images.squarespace-cdn.com/content/v1/694a0b976fff547e7f29a0d4/95e3dfb6-54dd-45b3-ab2d-b3607ea95ef5/St.Louis+Gateway+Gold.png?format=500w',
      psl: true,
      pslSchedule: {
        season: '2027 Inaugural Season',
        homeVenue: 'St. Louis (Venue TBA)',
        ticketsNote: 'Tickets on sale in January',
        opponents: {
          KC:  { abbr: 'KC',  name: 'Kansas City Diamonds' },
          ATL: { abbr: 'ATL', name: 'Atlanta Smoke' },
          BIR: { abbr: 'BIR', name: 'Birmingham Iron' },
          KNX: { abbr: 'KNX', name: 'Knoxville Miracle' },
          FLA: { abbr: 'FLA', name: 'Florida Vibe' }
        },
        games: [
          { date: '2027-06-10', opp: 'KC',  home: false, note: 'Season Opener' },
          { date: '2027-06-11', opp: 'KC',  home: false },
          { date: '2027-06-12', opp: 'KC',  home: false },
          { date: '2027-06-13', opp: 'KC',  home: false },
          { date: '2027-06-16', opp: 'ATL', home: true,  note: 'Home Opener' },
          { date: '2027-06-17', opp: 'ATL', home: true },
          { date: '2027-06-18', opp: 'ATL', home: true },
          { date: '2027-06-19', opp: 'ATL', home: true },
          { date: '2027-06-26', opp: 'BIR', home: false },
          { date: '2027-06-27', opp: 'BIR', home: false },
          { date: '2027-06-28', opp: 'BIR', home: false },
          { date: '2027-06-29', opp: 'BIR', home: false },
          { date: '2027-07-01', opp: 'ATL', home: false },
          { date: '2027-07-02', opp: 'ATL', home: false },
          { date: '2027-07-03', opp: 'ATL', home: false },
          { date: '2027-07-04', opp: 'ATL', home: false },
          { date: '2027-07-05', opp: 'KNX', home: true },
          { date: '2027-07-06', opp: 'KNX', home: true },
          { date: '2027-07-07', opp: 'KNX', home: true },
          { date: '2027-07-08', opp: 'KNX', home: true },
          { date: '2027-07-10', opp: 'FLA', home: false },
          { date: '2027-07-11', opp: 'FLA', home: false },
          { date: '2027-07-12', opp: 'FLA', home: false },
          { date: '2027-07-14', opp: 'BIR', home: false },
          { date: '2027-07-15', opp: 'BIR', home: false },
          { date: '2027-07-16', opp: 'BIR', home: false },
          { date: '2027-07-18', opp: 'KNX', home: false },
          { date: '2027-07-19', opp: 'KNX', home: false },
          { date: '2027-07-20', opp: 'KNX', home: false },
          { date: '2027-07-21', opp: 'KNX', home: false },
          { date: '2027-07-23', opp: 'FLA', home: true },
          { date: '2027-07-24', opp: 'FLA', home: true },
          { date: '2027-07-25', opp: 'FLA', home: true },
          { date: '2027-07-26', opp: 'FLA', home: true },
          { date: '2027-07-28', opp: 'BIR', home: true },
          { date: '2027-07-29', opp: 'BIR', home: true },
          { date: '2027-07-30', opp: 'BIR', home: true },
          { date: '2027-07-31', opp: 'BIR', home: true },
          { date: '2027-08-04', opp: 'KC',  home: true },
          { date: '2027-08-05', opp: 'KC',  home: true },
          { date: '2027-08-06', opp: 'KC',  home: true },
          { date: '2027-08-07', opp: 'KC',  home: true }
        ]
      },
      links: [
        { text: 'Official Site', href: 'https://stlouisgatewaygold.com' },
        { text: 'Instagram', href: 'https://www.instagram.com/thestlouisgatewaygold/' },
      ]
    }
  ],

  // Farm-system affiliates shown as dropdowns on the parent card.
  // MiLB live data: MLB Stats API (statsapi.mlb.com), ids hardcoded
  // (verified 2026-09-30). hydrate=record goes empty in the offseason, so
  // the record comes from schedule-last-final with a standings fallback
  // (see STL.api.fetchMilbAffiliate).
  // AHL/ECHL live data: HockeyTech LeagueStat, prefetched server-side to
  // Sports/data/blues-affiliates.json (see STL.api.fetchAffPrefetch) with a
  // CORS-proxy live fallback (see STL.api.HT).
  // CITY2 live data: MLS official stats API (stats-api.mlssoccer.com,
  // CORS *, same feed family as the MLS standings override — see
  // STL.api.fetchMlsnpAffiliate). Academy records, last/next game and season
  // scoring leaders are prefetched server-side from FootyAccess (see
  // STL.api.fetchAcademyAffiliate) — no manual blocks needed.
  // (format mirrors the live affiliate cache: record {wins,losses,ties},
  // lastGame/nextGame strings).
  AFFILIATES: {
    cardinals: [
      { name: 'Memphis Redbirds', level: 'AAA', id: 235, leagueId: 117, sportId: 11, site: 'https://www.milb.com/memphis' },
      { name: 'Springfield Cardinals', level: 'AA', id: 440, leagueId: 109, sportId: 12, site: 'https://www.milb.com/springfield' },
      { name: 'Peoria Chiefs', level: 'High-A', id: 443, leagueId: 118, sportId: 13, site: 'https://www.milb.com/peoria' },
      { name: 'Palm Beach Cardinals', level: 'Single-A', id: 279, leagueId: 123, sportId: 14, site: 'https://www.milb.com/palm-beach' },
      { name: 'FCL Cardinals', level: 'Rookie', id: 1370, leagueId: 124, sportId: 16, site: 'https://www.milb.com/florida-complex-league' },
    ],
    blues: [
      { name: 'Springfield Thunderbirds', level: 'AHL', league: 'ahl', site: 'https://www.springfieldthunderbirds.com' },
      { name: 'Worcester Railers', level: 'ECHL', league: 'echl', site: 'https://railershc.com' },
    ],
    'city-sc': [
      { name: 'CITY2', level: 'MLSNP', mlsnp: true, site: 'https://www.stlcitysc.com' },
      { name: 'CITY U19', level: 'MLS NEXT', academy: 'U19', site: 'https://www.footyaccess.com/leagues/mls-next/teams/St.%20Louis%20City%20SC' },
      { name: 'CITY U17', level: 'MLS NEXT', academy: 'U17', site: 'https://www.footyaccess.com/leagues/mls-next/teams/St.%20Louis%20City%20SC' },
      { name: 'CITY U16', level: 'MLS NEXT', academy: 'U16', site: 'https://www.footyaccess.com/leagues/mls-next/teams/St.%20Louis%20City%20SC' },
      { name: 'CITY U14', level: 'MLS NEXT', academy: 'U14', site: 'https://www.footyaccess.com/leagues/mls-next/teams/St.%20Louis%20City%20SC' },
    ]
  },

  // Second page ("others.html"). Same card schema as TEAMS.
  // IDs verified via espn.com team pages 2026-09-30 except where noted.
  // KBO/NPB have no ESPN endpoints — NPB via npb-result API, KBO via live
  // scrape of eng.koreabaseball.com with a manualFallback seed.
  OTHER_TEAMS: [
    {
      id: '23',
      name: 'Pittsburgh Steelers',
      heroName: 'Steelers',
      tileName: 'Steelers',
      tileSub: 'NFL',
      league: 'NFL',
      leagueFull: 'AFC North',
      sport: 'football',
      leagueSlug: 'nfl',
      cardClass: 'steelers',
      icon: 'PIT',
      logo: 'https://a.espncdn.com/i/teamlogos/nfl/500/pit.png',
      links: [
        { text: 'Official Site', href: 'https://www.steelers.com' },
        { text: 'Schedule', href: 'https://www.steelers.com/schedule' },
        { text: 'Tickets', href: 'https://www.steelers.com/tickets' },
      ]
    },
    {
      id: '132',
      name: 'Bayern Munich',
      tileName: 'Bayern',
      tileSub: 'Bundesliga',
      noThe: true,
      league: 'Bundesliga',
      leagueFull: 'German Bundesliga',
      sport: 'soccer',
      leagueSlug: 'ger.1',
      cardClass: 'bayern',
      icon: 'FCB',
      logo: 'https://a.espncdn.com/i/teamlogos/soccer/500/132.png',
      links: [
        { text: 'Official Site', href: 'https://fcbayern.com' },
        { text: 'Schedule', href: 'https://fcbayern.com/en/matches/profis/schedule' },
        { text: 'Tickets', href: 'https://fcbayern.com/en/tickets' },
      ]
    },
    {
      id: '393',
      name: 'Nottingham Forest',
      tileName: 'Forest',
      tileSub: 'EPL',
      noThe: true,
      league: 'EPL',
      leagueFull: 'English Premier League',
      sport: 'soccer',
      leagueSlug: 'eng.1',
      cardClass: 'forest',
      icon: 'NFO',
      logo: 'https://a.espncdn.com/i/teamlogos/soccer/500/393.png',
      links: [
        { text: 'Official Site', href: 'https://www.nottinghamforest.co.uk' },
        { text: 'Schedule', href: 'https://www.nottinghamforest.co.uk/fixtures' },
        { text: 'Tickets', href: 'https://www.nottinghamforest.co.uk/tickets' },
      ]
    },
    {
      id: '7108',
      name: 'Nagoya Grampus',
      tileName: 'Grampus',
      tileSub: 'J1 League',
      noThe: true,
      league: 'J1 League',
      leagueFull: 'Japanese J1 League',
      sport: 'soccer',
      leagueSlug: 'jpn.1',
      cardClass: 'grampus',
      icon: 'NAG',
      logo: 'https://assets.football-logos.cc/logos/japan/512x512/nagoya-grampus.627e921e.png',
      links: [
        { text: 'Official Site', href: 'https://nagoya-grampus.jp' },
        { text: 'Schedule', href: 'https://nagoya-grampus.jp/match' },
        { text: 'Tickets', href: 'https://nagoya-grampus.jp/ticket' },
      ]
    },
    {
      id: '22028',
      name: 'Al Kholood',
      tileName: 'Al Kholood',
      tileSub: 'SPL',
      noThe: true,
      league: 'SPL',
      leagueFull: 'Saudi Pro League',
      sport: 'soccer',
      leagueSlug: 'ksa.1',
      cardClass: 'kholood',
      icon: 'KHO',
      logo: 'https://a.espncdn.com/i/teamlogos/soccer/500/22028.png',
      links: [
        { text: 'Official Site', href: 'https://www.spl.com.sa/en/teams/3111/al-kholood/overview' },
        { text: 'Schedule', href: 'https://www.espn.com/soccer/team/fixtures/_/id/22028/al-kholood' },
        { text: 'Table', href: 'https://www.espn.com/soccer/table/_/league/ksa.1' },
      ]
    },
    {
      id: '660',
      name: 'USMNT',
      tileName: 'USMNT',
      tileSub: 'USA',
      league: 'International',
      leagueFull: "US Men's National Team",
      sport: 'soccer',
      leagueSlug: 'all',
      isNationalTeam: true,
      calendarYearRecord: true,
      fifaCode: 'USA',
      cardClass: 'usmnt',
      icon: 'USA',
      logo: 'https://a.espncdn.com/i/teamlogos/countries/500/usa.png',
      links: [
        { text: 'Official Site', href: 'https://www.ussoccer.com/mens-national-team' },
        { text: 'Schedule', href: 'https://www.ussoccer.com/mens-national-team/schedule' },
        { text: 'Tickets', href: 'https://www.ussoccer.com/tickets' },
      ]
    },
    {
      id: '481',
      name: 'DFB',
      tileName: 'DFB',
      tileSub: 'Germany',
      league: 'International',
      leagueFull: "Germany Men's National Team",
      sport: 'soccer',
      leagueSlug: 'all',
      isNationalTeam: true,
      calendarYearRecord: true,
      fifaCode: 'GER',
      cardClass: 'germany',
      icon: 'GER',
      logo: 'https://a.espncdn.com/i/teamlogos/countries/500/ger.png',
      links: [
        { text: 'Official Site', href: 'https://www.dfb.de/en/national-teams/mens-national-team' },
        { text: 'Schedule', href: 'https://www.dfb.de/en/national-teams/mens-national-team/matches' },
        { text: 'Tickets', href: 'https://tickets.dfb.de' },
      ]
    },
    {
      id: '2565',
      name: 'SIUE Cougars',
      tileName: 'SIUE',
      tileSub: 'MBB',
      league: "NCAA Men's Basketball",
      leagueFull: 'OVC',
      sport: 'basketball',
      leagueSlug: 'mens-college-basketball',
      cardClass: 'cougars',
      icon: 'SIUE',
      logo: 'https://a.espncdn.com/i/teamlogos/ncaa/500/2565.png',
      links: [
        { text: 'Official Site', href: 'https://www.siuecougars.com/sports/mens-basketball' },
        { text: 'Schedule', href: 'https://www.siuecougars.com/sports/mens-basketball/schedule' },
        { text: 'Roster', href: 'https://www.siuecougars.com/sports/mens-basketball/roster' },
      ]
    },
    {
      id: '17412',
      name: 'SIUE Cougars',
      tileName: 'SIUE',
      tileSub: 'Soccer',
      league: "NCAA Men's Soccer",
      leagueFull: 'OVC',
      sport: 'soccer',
      leagueSlug: 'usa.ncaa.m.1',
      cardClass: 'cougars-soccer',
      icon: 'SIUE',
      logo: 'https://a.espncdn.com/i/teamlogos/ncaa/500/2565.png',
      links: [
        { text: 'Official Site', href: 'https://www.siuecougars.com/sports/mens-soccer' },
        { text: 'Schedule', href: 'https://www.siuecougars.com/sports/mens-soccer/schedule' },
        { text: 'Roster', href: 'https://www.siuecougars.com/sports/mens-soccer/roster' },
      ]
    },
    {
      id: 'k7jKWoy8UrOryizZ23iuaJJCzZJ3',
      name: 'SIUE Cougars',
      heroName: 'SIUE Club Hockey',
      tileName: 'SIUE',
      tileSub: 'Hockey',
      noThe: true,
      league: 'ACHA Club Hockey',
      leagueFull: 'MACHA',
      sport: 'hockey',
      leagueSlug: 'acha',
      cardClass: 'cougars-hockey',
      icon: 'SIUE',
      logo: 'https://firebasestorage.googleapis.com/v0/b/optimx-sports.appspot.com/o/teams%2Fk7jKWoy8UrOryizZ23iuaJJCzZJ3%2FteamLogo_512_1600x900.png?alt=media&token=c78f38c9-ca09-41f5-9cea-f4e2fe52b528',
      optimx: true,
      links: [
        { text: 'Official Site', href: 'https://www.siuecougarshockey.com' },
        { text: 'Schedule', href: 'https://www.siuecougarshockey.com/schedule/upcoming' },
        { text: 'Roster', href: 'https://www.siuecougarshockey.com/roster' },
        { text: 'Stats', href: 'https://www.siuecougarshockey.com/teamstats' },
      ]
    },
    {
      id: 'dinos',
      name: 'NC Dinos',
      tileName: 'NC Dinos',
      tileSub: 'KBO',
      league: 'KBO',
      leagueFull: 'KBO League',
      sport: 'baseball',
      leagueSlug: 'kbo',
      cardClass: 'dinos',
      icon: 'NC',
      logo: 'https://logotyp.us/file/nc-dinos.svg',
      kbo: true,
      kboName: 'NC',
      // Fallback seed if the prefetched KBO data & live scrape are unreachable.
      manualFallback: {
        wins: 64, losses: 78, ties: 2, pct: '.451',
        rank: 8, leagueName: 'KBO League', gb: '27.5', streak: 'W1',
        remaining: 0,
        note: '2026 Final · official KBO'
      },
      links: [
        { text: 'Official Site', href: 'https://www.ncdinos.com' },
        { text: 'Stats', href: 'https://mykbostats.com/teams/9-NC-Dinos' },
        { text: 'Standings', href: 'https://eng.koreabaseball.com/Standings/TeamStandings.aspx' },
      ]
    },
    {
      id: 'eagles-npb',
      name: 'Rakuten Eagles',
      tileName: 'Rakuten',
      tileSub: 'NPB',
      league: 'NPB',
      leagueFull: 'Pacific League',
      sport: 'baseball',
      leagueSlug: 'npb',
      cardClass: 'rakuten',
      icon: 'RAK',
      logo: 'https://commons.wikimedia.org/wiki/Special:FilePath/Rakuten%20eagles%202024%20logo.svg',
      npbName: '楽天',
      links: [
        { text: 'Official Site', href: 'https://www.rakuteneagles.jp/en' },
        { text: 'Schedule', href: 'https://npb.jp/en/scores' },
        { text: 'Stats', href: 'https://npb.jp/en/stats' },
      ]
    }
  ]
};
