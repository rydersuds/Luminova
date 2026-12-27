// Rebuilds data.js from MLB's public stats API plus contracts.csv and adjustments.csv.
//   node --use-env-proxy scripts/build-data.js
// contracts.csv columns: id (MLB player id), team, player, kind (s signed, a arbitration, p pre-arbitration), aav ($M),
//   signed (last signed season), end (last season of team control), arb (first arbitration season),
//   out (season after which the player can opt out), yearly (cap hits from 2027 when they differ, joined with |), off40
const fs = require('fs'), path = require('path');
const API = 'https://statsapi.mlb.com/api/v1', SEASON = 2026, NEXT = 2027;
const dir = path.join(__dirname, '..');
const get = async u => { const r = await fetch(API + u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const r1 = n => Math.round(n * 10) / 10;
const DIV = { 'American League East': 'AL East', 'American League Central': 'AL Central', 'American League West': 'AL West', 'National League East': 'NL East', 'National League Central': 'NL Central', 'National League West': 'NL West' };

(async () => {
  const teams = (await get(`/teams?sportId=1&season=${SEASON}`)).teams
    .map(t => ({ mlb: t.id, abbr: t.abbreviation, name: t.name, short: t.teamName, div: DIV[t.division.name] })).sort((a, b) => a.name.localeCompare(b.name));
  const war = new Map(), played = new Map(), last = new Map();
  for (const g of ['hitting', 'pitching']) {
    for (const s of (await get(`/stats?stats=sabermetrics&group=${g}&season=${SEASON}&sportId=1&playerPool=ALL&limit=3000`)).stats[0].splits) {
      last.set(s.player.id, s.team?.id); war.set(s.player.id, (war.get(s.player.id) || 0) + (s.stat.war || 0)); played.set(s.player.id, s.player.fullName);
    }
  }
  // 2027 projection: 2026, 2025 and 2024 WAR weighted 5/4/3, pulled toward a bench player's 0.2.
  // Seasons before a player's debut don't count.
  const before = {};
  for (const y of [SEASON - 1, SEASON - 2]) {
    before[y] = new Map();
    for (const g of ['hitting', 'pitching']) for (const s of (await get(`/stats?stats=sabermetrics&group=${g}&season=${y}&sportId=1&playerPool=ALL&limit=3000`)).stats[0].splits) before[y].set(s.player.id, (before[y].get(s.player.id) || 0) + (s.stat.war || 0));
  }
  const project = p => {
    const debut = p.mlbDebutDate ? +p.mlbDebutDate.slice(0, 4) : 9999; let sum = 0.2 * 2, w = 2;
    for (const [y, k] of [[SEASON, 5], [SEASON - 1, 4], [SEASON - 2, 3]]) if (y >= debut) { sum += k * ((y === SEASON ? war : before[y]).get(p.id) || 0); w += k; }
    return Math.max(0, r1(sum / w));
  };
  const service = debut => { if (!debut) return 0; const [y, m] = debut.split('-').map(Number); return Math.max(0, NEXT - y - (m > 5 ? 0.5 : 0)); };
  const make = (p, team, pos) => ({ id: p.id, name: p.fullName, team, pos, age: p.currentAge || 25, war: r1(war.get(p.id) || 0), svc: service(p.mlbDebutDate), proj: project(p) });

  const players = [];
  await Promise.all(teams.map(async (t, i) => {
    for (const x of (await get(`/teams/${t.mlb}/roster?rosterType=40Man&hydrate=person`)).roster) players.push(make(x.person, i, x.position.abbreviation));
  }));

  const csv = f => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').slice(1).map(l => l.split(',').map(x => x.trim())) : [];
  const at = abbr => teams.findIndex(t => t.abbr === abbr), byId = new Map(players.map(p => [p.id, p]));
  teams.forEach(t => { t.adj = []; });
  for (const [abbr, season, amount, note] of csv('adjustments.csv')) teams[at(abbr)].adj.push({ y: +season, a: +amount, n: note });
  const notes = [];
  for (const [id, abbr, name, kind, aav, signed, end, arb, out, yearly] of csv('contracts.csv')) {
    const p = byId.get(+id);
    if (!p) { // still owed money, but not on anybody's 40-man roster
      if (kind === 's') for (let y = NEXT; y <= +signed; y++) teams[at(abbr)].adj.push({ y, a: +aav, n: name + ' (not on the 40-man roster)' });
      notes.push(`not on a roster: ${name} (${abbr})`); continue;
    }
    if (p.team !== at(abbr)) notes.push(`${name}: contract listed with ${abbr}, roster says ${teams[p.team].abbr}`);
    Object.assign(p, { kind, aav: +aav, signed: +signed, end: +end, arb: +arb, out: +out, yearly });
  }
  for (const p of players) {
    if (!p.kind) { p.est = 1; p.kind = p.svc >= 6 ? 's' : p.svc >= 3 ? 'a' : 'p'; }
    if (p.kind === 'a' && !p.aav) p.est = 1;
    if (p.kind === 's' && !p.aav) { p.est = 1; p.aav = r1(Math.max(1.5, Math.max(0, p.war) * 6)); p.signed = NEXT; }
    if (!p.end) p.end = p.kind === 's' ? NEXT : NEXT + Math.max(1, Math.ceil(6 - p.svc)) - 1;
    if (!p.svc && !p.war && p.kind === 's' && p.aav >= 3) p.proj = r1(p.aav / 11); // no MLB record yet: what the contract implies
    if (!p.arb) p.arb = NEXT + (p.kind === 'a' ? -Math.min(2, Math.floor(p.svc - 3)) : Math.max(1, Math.ceil(3 - p.svc)));
  }

  // Free agents: appeared in the majors in 2026 and are on nobody's 40-man roster now.
  const have = new Set(players.map(p => p.id)), loose = [...played.keys()].filter(id => !have.has(id));
  for (let i = 0; i < loose.length; i += 100) {
    for (const p of (await get(`/people?personIds=${loose.slice(i, i + 100).join(',')}`)).people) {
      const x = make(p, -1, p.primaryPosition?.abbreviation || 'P');
      if (x.svc >= 5 || x.war >= 0.5) players.push({ ...x, kind: 'f', aav: 0, end: 0, from: teams.findIndex(t => t.mlb === last.get(p.id)) });
    }
  }
  players.sort((a, b) => a.team - b.team || b.aav - a.aav || b.war - a.war);
  const cols = ['id', 'name', 'team', 'pos', 'age', 'war', 'kind', 'aav', 'signed', 'end', 'arb', 'out', 'yearly', 'est', 'from', 'proj'];
  const out = { asOf: new Date().toISOString().slice(0, 10), source: 'FanGraphs RosterResource', teams, cols, rows: players.map(p => cols.map(c => p[c] ?? 0)) };
  fs.writeFileSync(path.join(dir, 'data.js'), 'const CAP_DATA=' + JSON.stringify(out).replace(/\],\[/g, '],\n[').replace(/</g, '\\u003c') + ';\nif(typeof module==="object")module.exports=CAP_DATA;\n');
  console.log(`${players.length} players, ${players.filter(p => p.team >= 0 && !p.est).length} with sourced pay, ${notes.length} notes`);
  notes.forEach(n => console.log('  ' + n));
})().catch(e => { console.error(e); process.exit(1); });
