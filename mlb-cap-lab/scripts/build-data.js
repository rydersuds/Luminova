// Rebuilds data.js from MLB's public stats API plus contracts.csv and adjustments.csv.
//   node --use-env-proxy scripts/build-data.js
// contracts.csv columns: id (MLB player id), team, player, kind (s signed, a arbitration, p pre-arbitration), aav ($M),
//   signed (last signed season), end (last season of team control), arb (first arbitration season),
//   out (season after which the player can opt out), yearly (cap hits from 2027 when they differ, joined with |), off40
const fs = require('fs'), path = require('path'), { history, forecast } = require('./project.js'), { prospectValue, WAR_PRICE } = require('../engine.js');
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
  const H = await history(get, [SEASON, SEASON - 1, SEASON - 2]);
  const proj = p => H.has(p.id) ? Math.round(forecast(H.get(p.id), NEXT, p.currentAge || 27) * 100) / 100 : 0;
  const service = debut => { if (!debut) return 0; const [y, m] = debut.split('-').map(Number); return Math.max(0, NEXT - y - (m > 5 ? 0.5 : 0)); };
  const make = (p, team, pos) => ({ id: p.id, name: p.fullName, team, pos, age: p.currentAge || 25, war: r1(war.get(p.id) || 0), svc: service(p.mlbDebutDate), proj: proj(p) });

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
    if (!p.svc && !p.war && p.kind === 's' && p.aav >= 3 && !(p.proj > 0)) p.proj = r1(p.aav / WAR_PRICE); // no MLB record yet: what the contract implies
    if (!p.arb) p.arb = NEXT + (p.kind === 'a' ? -Math.min(2, Math.floor(p.svc - 3)) : Math.max(1, Math.ceil(3 - p.svc)));
  }

  // Prospects: FanGraphs grades from prospects.csv, placed with the club MLB lists them under now.
  const norm = n => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\b(jr|sr|ii|iii)\b/g, '').replace(/[^a-z]/g, '');
  const org = new Map((await get(`/teams?sportIds=1,11,12,13,14,16&season=${SEASON}`)).teams.map(t => [t.id, t.parentOrgId || t.id]));
  const farm = new Map();
  for (const s of [16, 14, 13, 12, 11]) for (const p of (await get(`/sports/${s}/players?season=${SEASON}`)).people) farm.set(p.id, p);
  const byName = new Map(); for (const p of [...farm.values(), ...players.map(p => ({ id: p.id, fullName: p.name, currentAge: p.age }))]) { const k = norm(p.fullName); byName.set(k, [...(byName.get(k) || []), p]); }
  // A graded prospect already on a 40-man roster gets the WAR that makes six cheap seasons worth the same as the grade.
  const fromGrade = (fv, pos) => (prospectValue({ fv, pos }) + 20) / (6 * WAR_PRICE * 1.3);
  const prospects = [], rostered = new Map(players.map(p => [p.id, p])), taken = new Set();
  for (const [name, abbr, pos, age, fv, eta] of csv('prospects.csv')) {
    const near = (byName.get(norm(name)) || []).map(p => ({ p, d: Math.abs((p.currentAge ?? 22) - +age) })).filter(x => x.d < 2.5).sort((a, b) => a.d - b.d)[0]?.p;
    if (near && taken.has(near.id)) continue; if (near) taken.add(near.id);
    const p = near && rostered.get(near.id);
    if (p) {
      const h = H.get(p.id) || {}, pt = Object.values(h).reduce((s, y) => s + (y.h?.pt || 0) + (y.p?.pt || 0) * 3.5, 0), w = Math.min(1, pt / 600);
      if (w < 1) { p.proj = Math.round((w * p.proj + (1 - w) * fromGrade(fv, pos)) * 100) / 100; p.fv = fv; }
      continue;
    }
    const t = near?.currentTeam && teams.findIndex(x => x.mlb === org.get(near.currentTeam.id));
    if (near && H.has(near.id)) { if (Object.values(H.get(near.id)).some(y => (y.h?.pt || 0) > 130 || (y.p?.pt || 0) > 50)) continue; } // no longer a prospect
    prospects.push([near ? near.id : 9e6 + prospects.length, name, t >= 0 ? t : at(abbr), pos, Math.round(near?.currentAge ?? +age), fv, +eta || 0]);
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
  const cols = ['id', 'name', 'team', 'pos', 'age', 'war', 'kind', 'aav', 'signed', 'end', 'arb', 'out', 'yearly', 'est', 'from', 'proj', 'fv'];
  const out = { asOf: new Date().toISOString().slice(0, 10), source: 'FanGraphs RosterResource', teams, prospects, cols, rows: players.map(p => cols.map(c => p[c] ?? 0)) };
  fs.writeFileSync(path.join(dir, 'data.js'), 'const CAP_DATA=' + JSON.stringify(out).replace(/\],\[/g, '],\n[').replace(/</g, '\\u003c') + ';\nif(typeof module==="object")module.exports=CAP_DATA;\n');
  console.log(`${players.length} players, ${players.filter(p => p.team >= 0 && !p.est).length} with sourced pay, ${notes.length} notes`);
  notes.forEach(n => console.log('  ' + n));
})().catch(e => { console.error(e); process.exit(1); });
