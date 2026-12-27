const test = require('node:test'), assert = require('node:assert');
const E = require('../engine.js'), D = require('../data.js'), published = require('./published-2027.json');
const base = { teams: D.teams, prospects: D.prospects.map(([id, name, team, pos, age, fv]) => ({ id, name, team, pos, age, fv })), players: D.rows.map(r => Object.fromEntries(D.cols.map((c, i) => [c, r[i]]))) };
const scen = (rules = {}, moves = []) => ({ name: 't', rules: { ...E.PRESETS.owners, ...rules }, moves, year: 2027, team: 0 });
const at = a => D.teams.findIndex(t => t.abbr === a), named = n => base.players.find(p => p.name === n);
const pay = (s, t, y = 2027) => E.payroll(E.league(base, s), t, y);

test('payrolls are close to the published 2027 luxury tax estimates', () => {
  const rows = E.board(base, E.league(base, scen(E.PRESETS.now)), 2027);
  rows.forEach((r, i) => { const p = published[D.teams[i].abbr]; assert.ok(Math.abs(r.total - p) / p < 0.1, `${D.teams[i].abbr} ${r.total} vs ${p}`); });
  const sum = rows.reduce((s, r) => s + r.total, 0), pub = Object.values(published).reduce((a, b) => a + b);
  assert.ok(Math.abs(sum / pub - 1) < 0.03, `league ${sum} vs ${pub}`);
});
test('a trade moves the hit, and retained money stays behind', () => {
  const p = named('Juan Soto'), a = p.team, b = at('MIA'), m = { t: 'trade', a, b, fromA: [p.id], fromB: [], keep: { [p.id]: 20 } };
  const s = scen({}, [m]);
  assert.ok(Math.abs(pay(s, b).own.find(x => x.p.id === p.id).hit - p.aav * 0.8) < 0.01);
  assert.ok(Math.abs(pay(s, a).dead - p.aav * 0.2) < 0.01);
});
test('trading a player on again never charges more than the whole contract', () => {
  const p = named('Juan Soto'), a = p.team, b = at('MIA'), c = at('PIT');
  const s = scen({}, [{ t: 'trade', a, b, fromA: [p.id], fromB: [], keep: { [p.id]: 50 } }, { t: 'trade', a: b, b: c, fromA: [p.id], fromB: [], keep: { [p.id]: 50 } }]);
  const all = pay(s, a).dead + pay(s, b).dead + pay(s, c).own.find(x => x.p.id === p.id).hit;
  assert.ok(Math.abs(all - p.aav) < 0.05, String(all));
});
test('release leaves dead money unless there is an amnesty', () => {
  const p = named('Juan Soto'), cut = [{ t: 'cut', p: p.id }];
  assert.equal(pay(scen({}, cut), p.team).dead, p.aav);
  assert.equal(pay(scen({ dead: 0 }, cut), p.team).dead, 0);
  assert.equal(pay(scen({}, cut), p.team, 2032).dead, p.aav);
});
test('a released player who signs elsewhere is paid by both teams', () => {
  const p = named('Juan Soto'), s = scen({}, [{ t: 'cut', p: p.id }, { t: 'sign', p: p.id, to: at('MIA'), aav: 30, end: 2028 }]);
  assert.equal(pay(s, p.team).dead, p.aav);
  assert.equal(pay(s, at('MIA')).own.find(x => x.p.id === p.id).hit, 30);
});
test('contract limits follow the 15%/5-year and 16%/6-year offer', () => {
  const r = E.PRESETS.owners;
  assert.equal(E.contractProblem(r, 2027, 38.7, 5, false), null);
  assert.match(E.contractProblem(r, 2027, 39, 5, false), /maximum salary/);
  assert.equal(E.contractProblem(r, 2027, 41, 6, true), null);
  assert.match(E.contractProblem(r, 2027, 20, 6, false), /5-year/);
  assert.equal(E.contractProblem(E.PRESETS.union, 2027, 60, 12, false), null);
});
test('a hard cap blocks adding salary but never shedding it', () => {
  const p = named('Juan Soto'), over = pay(scen(), p.team), less = pay(scen({}, [{ t: 'trade', a: p.team, b: at('MIA'), fromA: [p.id], fromB: [] }]), p.team);
  assert.ok(over.over > 0); assert.equal(E.capProblem(over, less), null); assert.ok(E.capProblem(less, { ...over }) );
});
test('before the start year the 2026 tax line applies', () => {
  assert.deepEqual(E.lines({ ...E.PRESETS.owners, start: 2028 }, 2027), { cap: 244, floor: 0, type: 'soft', early: true, none: false });
  assert.equal(E.lines({ ...E.PRESETS.owners, start: 2028 }, 2028).cap, 258.2);
});
test('make every team legal: fixes do not push anyone else over', () => {
  const s = scen(), o = E.fixOver(base, s, 2027), s2 = scen({}, o.moves), u = E.fixUnder(base, s2, 2027), s3 = scen({}, [...o.moves, ...u.moves]);
  const rows = E.board(base, E.league(base, s3), 2027);
  assert.equal(rows.filter(r => r.over).length, o.stuck.length);
  assert.equal(rows.filter(r => r.under).length, u.stuck.length);
  console.log(`   moves ${o.moves.length}, signings ${u.moves.length}, stuck ${o.stuck.length}/${u.stuck.length}`);
});
test('pasted scenarios are sanitised', () => {
  assert.equal(E.clean({ rules: {} }, base), null); assert.equal(E.clean('x', base), null);
  const c = E.clean({ rules: { cap: 'NaN', floor: 1e9 }, moves: [{ t: 'cut', p: '<img>' }, { t: 'sign', p: 1, to: 99 }, null, { t: 'cut', p: 5 }], team: 400 }, base);
  assert.equal(c.moves.length, 1); assert.equal(c.team, 0); assert.ok(c.rules.floor <= c.rules.cap);
});
test('a deal that starts later leaves earlier seasons alone', () => {
  const p = named('Juan Soto'), s = scen({}, [{ t: 'edit', p: p.id, aav: 30, start: 2029, end: 2033 }]);
  const h = y => pay(s, p.team, y).own.find(x => x.p.id === p.id).hit;
  assert.equal(h(2028), p.aav); assert.equal(h(2029), 30);
  const f = base.players.find(x => x.team === at('NYY') && x.kind === 's' && x.end === 2027 && x.aav > 5);
  const s2 = scen({}, [{ t: 'sign', p: f.id, to: at('MIA'), aav: 9, start: 2028, end: 2029 }]);
  assert.ok(pay(s2, at('NYY')).own.some(x => x.p.id === f.id)); assert.ok(!pay(s2, at('MIA')).own.some(x => x.p.id === f.id));
  assert.ok(pay(s2, at('MIA'), 2028).own.some(x => x.p.id === f.id));
});
test('player options are kept through their last season', () => assert.equal(named('Kyle Tucker').end, 2029));

const guy = { id: 1, team: 0, kind: 's', aav: 10, signed: 2028, end: 2028, age: 28, war: 3, proj: 3, arb: 0, out: 0, yearly: '' }, R = E.PRESETS.owners;
test('pay versus play adds up in real dollars', () => {
  const v = E.value(guy, 2027, R, { price: 10 });
  assert.equal(v.pay, 20); assert.equal(v.play, E.round(30 + 2.8 * 10.4)); assert.equal(v.total, E.round(v.play - v.pay));
  const k = E.value(guy, 2027, R, { price: 10, keep: 50 }); assert.equal(k.pay, 10); assert.equal(k.play, v.play);
  assert.equal(E.value({ ...guy, proj: 0 }, 2027, R).total, -20);
});
test('an opt-out never adds value for the team', () => {
  const p = { ...guy, aav: 5, signed: 2031, end: 2031, age: 26, proj: 4 };
  assert.ok(E.value({ ...p, out: 2028 }, 2027, R).total < E.value(p, 2027, R).total);
  const bad = { ...p, aav: 80 }; assert.equal(E.value({ ...bad, out: 2028 }, 2027, R).total, E.value(bad, 2027, R).total);
});
test('players without a guaranteed deal can be dropped, so they are never worth less than nothing', () => {
  assert.equal(E.value({ ...guy, kind: 'p', aav: 0, signed: 0, arb: 2029, end: 2032, proj: 0 }, 2027, R).total, 0);
});
test('evaluate: with the same outlook, one side gains what the other loses', () => {
  const lg = E.league(base, scen()), a = named('Juan Soto'), b = base.players.find(p => p.team === at('PIT') && p.proj > 3), pr = base.prospects.find(p => p.team === a.team);
  const m = { t: 'trade', a: a.team, b: b.team, fromA: [a.id], fromB: [b.id], keep: { [a.id]: 30 }, extra: [{ s: 'a', n: pr.name, v: 1, pid: pr.id }] };
  const e = E.evaluate(lg, m, 2027, { outlook: { a: 'even', b: 'even' } });
  assert.ok(Math.abs(e.a.net + e.b.net) < 0.03); assert.ok(Math.abs(e.a.odds + e.b.odds - 1) < 1e-3);
  assert.equal(E.league(base, scen({}, [m])).farm.get(pr.id).team, b.team);
});
test('a graded prospect is worth about the same on or off the 40-man roster', () => {
  const p = base.players.find(p => p.fv === '55' && p.kind === 'p' && !p.war && p.age <= 23), v = E.value(p, 2027, R).total, g = E.prospectValue({ fv: '55', pos: p.pos });
  assert.ok(Math.abs(v - g) < g * 0.6, `${p.name} ${v} vs ${g}`);
});
test('a single-season balance counts only that season', () => {
  const v = E.value(guy, 2027, R, { price: 10, one: true }); assert.equal(v.pay, 10); assert.equal(v.play, 30); assert.equal(v.years.length, 1);
  assert.equal(E.value({ ...guy, kind: 'p', aav: 0, signed: 0, arb: 2029, end: 2032, proj: 0 }, 2027, R, { one: true }).total, -R.min);
});
