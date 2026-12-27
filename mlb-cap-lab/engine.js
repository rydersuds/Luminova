/* Cap Lab rules engine. Pure functions, no DOM. All money is in $ millions.
   A scenario is { rules, moves }; the league is always the base data with the moves replayed on top,
   so undo is simply "drop the last move". */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.CapEngine = make();
})(typeof self !== 'undefined' ? self : this, function () {
  const FIRST = 2027, LAST = 2032, ACTIVE = 26, RESERVES = 2.5, TAX_2027 = 244, WAR_PRICE = 12 /* $M per projected win, from this winter's free-agent deals */, NO_CAP = 900;
  const FA = -1; // team index of a free agent

  // type: hard = nobody may go over; soft = over the line costs tax.
  const PRESETS = {
    owners: { name: "Owners' latest offer", type: 'hard', cap: 258.2, floor: 180.2, start: 2027, growth: 4, maxPct: 15, homePct: 16, maxYears: 5, homeYears: 6, min: 1, tax: 0, benefits: 20.2, dead: 100 },
    may: { name: "Owners' first offer (May)", type: 'hard', cap: 245.3, floor: 171.2, start: 2027, growth: 4, maxPct: 15, homePct: 16, maxYears: 5, homeYears: 6, min: 1, tax: 0, benefits: 20.2, dead: 100 },
    union: { name: "Players' offer (no cap)", type: 'soft', cap: 300, floor: 150, start: 2027, growth: 5, maxPct: 0, homePct: 0, maxYears: 0, homeYears: 0, min: 1.5, tax: 50, benefits: 20.2, dead: 100 },
    now: { name: '2026 luxury tax rules', type: 'soft', cap: 244, floor: 0, start: 2027, growth: 0, maxPct: 0, homePct: 0, maxYears: 0, homeYears: 0, min: 0.78, tax: 50, benefits: 20.2, dead: 100 },
  };

  const round = n => Math.round(n * 100) / 100;

  // Lines in force in a season. Before the start year the 2026 luxury tax line carries on.
  function lines(rules, year) {
    if (year < rules.start) return { cap: TAX_2027, floor: 0, type: 'soft', early: true, none: false };
    const g = Math.pow(1 + rules.growth / 100, year - rules.start);
    return { cap: rules.cap >= NO_CAP ? NO_CAP : round(rules.cap * g), floor: round(rules.floor * g), type: rules.type, early: false, none: rules.cap >= NO_CAP };
  }

  // Cap hit of a player in a season, or 0 once the contract / team control has run out.
  // kind: s signed, a arbitration, p pre-arbitration, f free agent
  // The player as things stand in a season: a deal that starts later leaves the earlier one in place until then.
  const at = (p, year) => !p.start || year >= p.start ? p : p.prev ? at(p.prev, year) : { ...p, team: FA };
  // Available to sign in a season: no club, or the contract has run out by then.
  const free = (p, year) => { const x = at(p, year); return x.team === FA || year > x.end; };

  // signed = last season of the signed deal; between then and `end` the team still controls the player.
  function hit(p, year, rules) {
    if (p.team === FA || year > p.end) return 0;
    if (p.kind === 's' && year <= p.signed) return Math.max(p.yearly ? +p.yearly.split('|')[year - FIRST] || p.aav : p.aav, rules.min);
    if (year < p.arb) return rules.min;
    if (p.aav && p.kind !== 'p') return round(Math.max(rules.min, p.aav * Math.pow(1.35, year - Math.max(FIRST, p.kind === 's' ? p.signed : FIRST))));
    const step = Math.min(2, year - p.arb);
    return round(Math.max(rules.min, [1.4, 2.4, 3.6][step] * Math.max(0, p.war) + [1.2, 1.8, 2.4][step]));
  }

  const market = (p, rules) => {
    return round(Math.max(rules.min, (p.proj ?? Math.max(0, p.war)) * WAR_PRICE));
  };

  // ---------- trade value ----------
  // Expected wins in a season: the 2027 projection moved along an aging curve.
  function wins(p, year) {
    let w = p.proj ?? Math.max(0, p.war);
    for (let y = FIRST; y < year; y++) { const age = p.age + (y - FIRST) + 1; w += age <= 25 ? w * 0.07 : age <= 27 ? w * 0.03 : age <= 30 ? -0.2 : -0.5; }
    return Math.max(0, w);
  }

  // How much a club cares about wins now (contending) or later (rebuilding). Only play is weighted; pay is always real dollars.
  const OUTLOOK = { now: [1.3, 1.15, 1, 0.9, 0.8, 0.7], even: [1], later: [0.6, 0.8, 1, 1.1, 1.15, 1.2] };
  const weigh = (o, n) => { const l = OUTLOOK[o] || OUTLOOK.even; return l[Math.min(n, l.length - 1)]; };
  const missBy = w => Math.min(1.8, 0.8 + 0.6 * w); // typical miss of a one-year projection, from scripts/backtest.js

  // What a player is paid and what their play is worth over the rest of the club's control,
  // or in that one season with o.one.
  // o.price: $M per win; o.outlook: now, even or later; o.keep: % of pay the old club covers.
  function value(p, year, rules, o = {}) {
    const x = at(p, year), all = [];
    if (free(p, year)) return { total: 0, pay: 0, play: 0, sd: 0, years: [], all };
    const price = o.price ?? WAR_PRICE, share = (1 - (x.paid || 0)) * (1 - (o.keep || 0) / 100);
    for (let y = year; y <= (o.one ? year : x.end); y++) {
      const war = wins(x, y);
      all.push({ y, war, per: price * Math.pow(1 + rules.growth / 100, y - year) * weigh(o.outlook, y - year), pay: hit(x, y, rules) * share });
    }
    all.forEach(z => { z.play = z.war * z.per; });
    // Seasons that aren't guaranteed can be dropped when they'd cost more than they return.
    while (!o.one && all.length && !(x.kind === 's' && all[all.length - 1].y <= x.signed) && all[all.length - 1].play < all[all.length - 1].pay) all.pop();
    const net = l => l.reduce((s, z) => s + z.play - z.pay, 0);
    // With an opt-out, assume the player leaves if the rest is a bargain for the club and stays if it isn't.
    const early = x.out >= year ? all.filter(z => z.y <= x.out) : all, years = net(all.slice(early.length)) > 0 ? early : all;
    const pay = round(years.reduce((s, z) => s + z.pay, 0)), play = round(years.reduce((s, z) => s + z.play, 0));
    // Part of a miss is misjudging the player (lasts all contract), part is one season's luck.
    const sd = Math.hypot(years.reduce((s, z) => s + 0.65 * missBy(z.war) * z.per, 0), Math.sqrt(years.reduce((s, z) => s + (0.76 * missBy(z.war) * z.per) ** 2, 0)));
    return { total: round(play - pay), pay, play, sd, years, all, leaves: years.length < all.length ? x.out : 0 };
  }

  // Dollar value of a prospect grade: midpoints of FanGraphs' 2018 study (45 and below from its writers' rules of thumb), at $9M a win then.
  const GRADES = { 80: [130, 95], 70: [110, 73], 65: [66, 63], 60: [57, 47], 55: [42, 28], 50: [24, 17], '45+': [11, 9], 45: [6, 5], '40+': [4, 3], 40: [2, 1.5] };
  const prospectValue = (pr, o = {}) => round((GRADES[pr.fv] || [1, 1])[pr.pos === 'P' || /HP|RP|SP/.test(pr.pos) ? 1 : 0] * (o.price ?? WAR_PRICE) / 9 * (o.outlook === 'now' ? 0.8 : o.outlook === 'later' ? 1.15 : 1));

  // Both clubs' view of a deal. o.outlook = { a, b }.
  function evaluate(lg, m, year, o) {
    const view = outlook => {
      const v = id => { const x = value(lg.byId.get(id), year, lg.rules, { price: o.price, one: o.one, outlook, keep: m.keep?.[id] }); return { id, v: x.total, pay: x.pay, play: x.play, sd: x.sd, years: x.years, leaves: x.leaves }; };
      const extra = s => (m.extra || []).filter(e => e.s === s).map(e => { const pr = lg.farm.get(e.pid), w = pr ? prospectValue(pr, { price: o.price, outlook }) : e.v; return { pid: e.pid, n: e.n, v: w, pay: 0, play: w, sd: e.n === 'Cash' ? 0 : w * 0.9, years: [] }; });
      return { a: [...m.fromA.map(v), ...extra('a')], b: [...m.fromB.map(v), ...extra('b')] };
    };
    const sum = (l, k) => round(l.reduce((s, z) => s + z[k], 0)), A = view(o.outlook.a), B = view(o.outlook.b);
    const side = (gets, gives) => {
      const net = round(sum(gets, 'v') - sum(gives, 'v')), sd = Math.sqrt([...gets, ...gives].reduce((s, z) => s + z.sd ** 2, 0));
      return { gets, gives, net, pay: [sum(gets, 'pay'), sum(gives, 'pay')], play: [sum(gets, 'play'), sum(gives, 'play')], odds: sd ? phi(net / sd) : net > 0 ? 1 : net < 0 ? 0 : 0.5 };
    };
    const a = side(A.b, A.a), b = side(B.a, B.b);
    const slack = Math.max(o.one ? 3 : 5, Math.max(...[...A.a, ...A.b].map(z => Math.abs(z.v)), 0) * 0.1), win = x => x.net > slack, lose = x => x.net < -slack;
    const verdict = win(a) && win(b) ? 'both' : lose(a) && lose(b) ? 'neither' : !win(a) && !win(b) && !lose(a) && !lose(b) ? 'fair' : a.net > b.net ? 'a' : 'b';
    return { a, b, slack, verdict, gap: round((a.net - b.net) / 2) };
  }
  // Chance a normal variable is below z.
  function phi(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }

  function league(base, scenario) {
    const players = new Map(base.players.map(p => [p.id, { ...p }]));
    const farm = new Map((base.prospects || []).map(p => [p.id, { ...p }]));
    const charges = []; // money a team owes for someone who is no longer there
    const charge = (p, team, share, why) => {
      if (share > 0 && team !== FA) charges.push({ team, share: share / 100, why, player: { ...p, team } });
    };
    const send = (id, to, keep) => {
      const p = players.get(id);
      if (!p || p.team === FA || p.team === to) return;
      charge(p, p.team, (keep || 0) * (1 - (p.paid || 0)), 'retained');
      p.paid = 1 - (1 - (p.paid || 0)) * (1 - (keep || 0) / 100);
      if (p.prev?.team === p.team) p.prev = { ...p.prev, team: to };
      p.team = to; p.moved = true;
    };
    for (const m of scenario.moves) {
      const p = players.get(m.p);
      const later = m.start > FIRST && p ? { start: m.start, prev: p.team === FA ? null : { ...p } } : { start: 0, prev: null };
      if (m.t === 'trade') {
        m.fromA.forEach(id => { if (players.get(id)?.team === m.a) send(id, m.b, m.keep?.[id]); });
        for (const e of m.extra || []) { const f = farm.get(e.pid), [x, y] = e.s === 'a' ? [m.a, m.b] : [m.b, m.a]; if (f && f.team === x) f.team = y; }
        m.fromB.forEach(id => { if (players.get(id)?.team === m.b) send(id, m.a, m.keep?.[id]); });
      } else if (m.t === 'cut' && p) {
        charge(p, p.team, scenario.rules.dead * (1 - (p.paid || 0)), 'released');
        Object.assign(p, { start: 0, prev: null, from: p.team, team: FA, kind: 'f', moved: true, paid: 0 });
      } else if (m.t === 'sign' && p) {
        Object.assign(p, { ...later, team: m.to, kind: 's', aav: m.aav, signed: m.end, end: m.end, out: 0, yearly: '', moved: true, paid: 0, est: 0 });
      } else if (m.t === 'add') {
        players.set(m.p, { id: m.p, name: m.name, pos: m.pos, age: m.age, war: m.war, kind: 's', team: m.to, start: m.start || 0, prev: null, aav: m.aav, signed: m.end, end: m.end, moved: true });
      } else if (m.t === 'proj' && p) {
        p.proj = m.proj; if (p.prev) p.prev.proj = m.proj;
      } else if (m.t === 'edit' && p) {
        Object.assign(p, { ...later, kind: 's', aav: m.aav, signed: m.end, end: Math.max(m.end, m.t === 'edit' && p.signed < p.end ? p.end : 0), out: 0, yearly: '', moved: true, est: 0 });
      }
    }
    return { players: [...players.values()], byId: players, farm, charges, teams: base.teams, rules: scenario.rules };
  }

  // Payroll of one team in one season: 26 paid jobs (open ones at the minimum), the rest of the
  // 40-man as one flat charge, money already owed between clubs, what is owed to departed players, and the benefits charge.
  function payroll(lg, team, year) {
    const r = lg.rules;
    const own = lg.players.map(p => at(p, year)).filter(p => p.team === team && year <= p.end)
      .map(p => ({ p, hit: round(hit(p, year, r) * (1 - (p.paid || 0))), full: hit(p, year, r) }))
      .sort((a, b) => b.full - a.full || b.p.war - a.p.war);
    let roster = 0;
    own.forEach((x, i) => {
      x.reserve = i >= ACTIVE && x.full <= r.min;
      if (x.reserve) x.hit = 0;
      roster += x.hit;
    });
    const open = Math.max(0, ACTIVE - own.length);
    const gone = lg.charges.filter(c => c.team === team).map(c => ({ ...c, hit: round(hit(c.player, year, r) * c.share) })).filter(c => c.hit > 0);
    const dead = gone.reduce((s, c) => s + c.hit, 0);
    const adj = (lg.teams[team].adj || []).filter(a => a.y === year), adjust = round(adj.reduce((s, a) => s + a.a, 0));
    const total = round(roster + open * r.min + dead + adjust + RESERVES + r.benefits);
    const l = lines(r, year);
    const over = Math.max(0, round(total - l.cap)), under = Math.max(0, round(l.floor - total));
    return {
      team, year, own, open, gone, adj, dead: round(dead), total, over, under, room: round(l.cap - total),
      status: over ? 'over' : under ? 'under' : 'ok', tax: l.type === 'soft' ? round(over * (r.tax / 100)) : 0, lines: l,
    };
  }

  const board = (base, lg, year) => base.teams.map((_, i) => payroll(lg, i, year));

  function summary(rows) {
    const add = k => round(rows.reduce((s, r) => s + r[k], 0));
    return { over: rows.filter(r => r.over).length, under: rows.filter(r => r.under).length, shed: add('over'), spend: add('under'), total: add('total'), tax: add('tax') };
  }

  // Why a contract offer breaks the rules, or null. `home` = re-signing with the club he last played for.
  function contractProblem(rules, year, aav, years, home) {
    if (!(aav > 0) || !(years >= 1)) return 'Enter a salary and a number of years.';
    if (aav < rules.min) return `Below the $${rules.min}M minimum salary.`;
    if (year < rules.start) return null;
    const pct = home ? rules.homePct : rules.maxPct, max = home ? rules.homeYears : rules.maxYears;
    const limit = round(lines(rules, year).cap * pct / 100);
    if (pct && aav > limit) return `Over the maximum salary of $${limit.toFixed(1)}M (${pct}% of the cap).`;
    if (max && years > max) return `Longer than the ${max}-year maximum.`;
    return null;
  }

  // A move is blocked when a hard cap is in force and it leaves a team over the cap AND higher than before.
  function capProblem(before, after) {
    return after.lines.type === 'hard' && after.over > 0 && after.total > before.total + 0.005
      ? `${after.over.toFixed(1)}` : null;
  }

  // Contracts leave over-cap teams (worst value first) for the clubs furthest below the floor, then most room.
  function fixOver(base, scenario, year, only) {
    const moves = [];
    const now = () => league(base, { ...scenario, moves: [...scenario.moves, ...moves] });
    const stuck = [];
    const teams = only == null ? base.teams.map((_, i) => i) : [only];
    for (const t of teams) {
      for (let n = 0; n < 40; n++) {
        const lg = now(), me = payroll(lg, t, year);
        if (!me.over) break;
        const others = board(base, lg, year).filter(r => r.team !== t && r.room > 0);
        const cost = x => x.hit - (x.p.proj ?? Math.max(0, x.p.war)) * WAR_PRICE;
        const cands = me.own.filter(x => x.hit > lg.rules.min + 0.5).sort((a, b) => {
          const fa = a.hit >= me.over, fb = b.hit >= me.over; // prefer one contract that solves it
          return fa !== fb ? (fa ? -1 : 1) : cost(b) - cost(a);
        });
        let done = false;
        for (const c of cands) {
          const dest = others.filter(o => o.room >= c.hit).sort((a, b) => (b.under - a.under) || (b.room - a.room))[0];
          if (!dest) continue;
          moves.push({ t: 'trade', a: t, b: dest.team, fromA: [c.p.id], fromB: [], auto: true });
          done = true; break;
        }
        if (!done) { stuck.push(t); break; }
      }
    }
    return { moves, stuck };
  }

  // Under-floor teams sign the best free agents left, one-year deals at market price, until they reach the floor.
  function fixUnder(base, scenario, year) {
    const moves = [], stuck = [];
    const now = () => league(base, { ...scenario, moves: [...scenario.moves, ...moves] });
    for (let n = 0; n < 200; n++) {
      const lg = now();
      const need = board(base, lg, year).filter(r => r.under && !stuck.includes(r.team)).sort((a, b) => b.under - a.under)[0];
      if (!need) break;
      const top = lines(lg.rules, year);
      const limit = lg.rules.maxPct ? top.cap * lg.rules.maxPct / 100 : Infinity;
      const pick = lg.players.filter(p => free(p, year))
        .map(p => ({ p, ask: Math.min(limit, market(p, lg.rules)) }))
        .filter(x => x.ask > lg.rules.min + 1 && x.ask <= need.room).sort((a, b) => b.ask - a.ask)[0];
      if (!pick) { stuck.push(need.team); continue; }
      moves.push({ t: 'sign', p: pick.p.id, to: need.team, aav: Math.floor(pick.ask * 10) / 10, start: year, end: year, auto: true });
    }
    return { moves, stuck };
  }

  // Accepts anything (pasted codes, old saves) and returns a safe scenario or null.
  function clean(raw, base) {
    if (!raw || typeof raw !== 'object' || !raw.rules || !Array.isArray(raw.moves)) return null;
    const num = (v, d, lo, hi) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, +v)) : d);
    const d = PRESETS.owners, r = raw.rules, n = base.teams.length;
    const rules = {
      name: String(r.name || 'Custom rules').slice(0, 60), type: r.type === 'soft' ? 'soft' : 'hard',
      cap: num(r.cap, d.cap, 50, 900), floor: num(r.floor, d.floor, 0, 900), start: Math.round(num(r.start, d.start, FIRST, LAST)),
      growth: num(r.growth, d.growth, 0, 20), maxPct: num(r.maxPct, d.maxPct, 0, 100), homePct: num(r.homePct, d.homePct, 0, 100),
      maxYears: Math.round(num(r.maxYears, d.maxYears, 0, 15)), homeYears: Math.round(num(r.homeYears, d.homeYears, 0, 15)),
      min: num(r.min, d.min, 0.1, 10), tax: num(r.tax, 0, 0, 300), benefits: num(r.benefits, d.benefits, 0, 60), dead: num(r.dead, d.dead, 0, 100),
    };
    rules.floor = Math.min(rules.floor, rules.cap);
    const team = v => Number.isInteger(v) && v >= 0 && v < n;
    const id = v => Number.isInteger(v);
    const pay = m => ({ aav: num(m.aav, 1, 0, 200), start: Math.round(num(m.start, FIRST, FIRST, LAST)), end: Math.round(num(m.end, FIRST, FIRST, 2050)) });
    const moves = raw.moves.slice(0, 600).map(m => {
      if (!m) return null;
      const g = { ...(Number.isFinite(m.g) ? { g: m.g } : {}), ...(m.auto ? { auto: true } : {}) };
      if (m.t === 'trade' && team(m.a) && team(m.b) && Array.isArray(m.fromA) && Array.isArray(m.fromB)) {
        const keep = {};
        for (const k in m.keep || {}) if (id(+k)) keep[k] = num(m.keep[k], 0, 0, 100);
        return { t: 'trade', a: m.a, b: m.b, fromA: m.fromA.filter(id), fromB: m.fromB.filter(id), keep, ...(Array.isArray(m.extra) ? { extra: m.extra.slice(0, 12).filter(e => e && (e.s === 'a' || e.s === 'b')).map(e => ({ s: e.s, n: String(e.n || 'Prospect').slice(0, 40), v: num(e.v, 0, 0, 300), ...(id(e.pid) ? { pid: e.pid } : {}) })) } : {}), ...g };
      }
      if (m.t === 'proj' && id(m.p)) return { t: 'proj', p: m.p, proj: num(m.proj, 0, 0, 15), ...g };
      if (m.t === 'cut' && id(m.p)) return { t: 'cut', p: m.p, ...g };
      if (m.t === 'sign' && id(m.p) && team(m.to)) return { t: 'sign', p: m.p, to: m.to, ...pay(m), ...g };
      if (m.t === 'edit' && id(m.p)) return { t: 'edit', p: m.p, ...pay(m), ...g };
      if (m.t === 'add' && id(m.p) && team(m.to)) return { t: 'add', p: m.p, name: String(m.name || 'New player').slice(0, 40), pos: String(m.pos || 'DH').slice(0, 3), age: num(m.age, 27, 16, 50), war: num(m.war, 0, -5, 15), to: m.to, ...pay(m), ...g };
      return null;
    }).filter(Boolean);
    return { name: String(raw.name || 'My scenario').slice(0, 60), rules, moves, year: Math.round(num(raw.year, FIRST, FIRST, LAST)), team: team(raw.team) ? raw.team : 0 };
  }

  return { at, free, wins, value, prospectValue, evaluate, WAR_PRICE, FIRST, LAST, ACTIVE, RESERVES, FA, PRESETS, lines, hit, market, league, payroll, board, summary, contractProblem, capProblem, fixOver, fixUnder, clean, round };
});
