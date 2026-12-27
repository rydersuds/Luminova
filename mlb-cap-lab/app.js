{
  const E = CapEngine, $ = id => document.getElementById(id), DATA = CAP_DATA;
  const base = { teams: DATA.teams, prospects: DATA.prospects.map(([id, name, team, pos, age, fv, eta]) => ({ id, name, team, pos, age, fv, eta })), players: DATA.rows.map(r => Object.fromEntries(DATA.cols.map((c, i) => [c, r[i]]))) };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const M = (n, d = 1) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(d) + 'M';
  const big = n => n >= 1000 ? '$' + (n / 1000).toFixed(2) + ' billion' : '$' + Math.round(n) + ' million';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const team = i => base.teams[i];
  const VIEWS = ['league', 'team', 'trade', 'players', 'saved'];

  // ---------- state ----------
  const KEY = 'capLab.v1', SAVES = 'capLab.saves.v1';
  const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
  const fresh = () => ({ name: 'My scenario', rules: { ...E.PRESETS.owners }, moves: [], year: E.FIRST, team: Math.max(0, base.teams.findIndex(t => t.abbr === 'LAD')) });
  let S = E.clean(read(KEY), base) || fresh();
  let saves = (read(SAVES) || []).map(s => ({ id: String(s.id), at: +s.at || 0, s: E.clean(s.s, base) })).filter(x => x.s);
  let past = [], future = [], lg, rows, shown = 60;
  let T = { a: S.team, b: S.team === 0 ? 1 : 0, pa: new Set(), pb: new Set(), keep: {}, extra: [] };
  const VK = 'capLab.value.v2', V = { price: E.WAR_PRICE, a: 'even', b: 'even' }, F = { a: '', b: '' };
  { const v = read(VK); if (v && v.price >= 4 && v.price <= 15) V.price = +v.price; }

  const change = (fn, msg) => { // everything undoable goes through here
    past.push(JSON.stringify(S)); if (past.length > 100) past.shift(); future = [];
    fn(); draw(); if (msg) toast(msg);
  };
  let tt; const toast = m => { $('toast').textContent = m; $('toast').classList.add('on'); clearTimeout(tt); tt = setTimeout(() => $('toast').classList.remove('on'), 4200); };
  const setRules = (r) => { S.rules = { ...S.rules, ...r }; if (S.rules.floor > S.rules.cap) S.rules.floor = S.rules.cap; };

  // ---------- shared bits ----------
  const capWord = l => l.type === 'hard' ? 'cap' : 'tax line';
  const gap = r => r.over ? `<span class="gap o">${M(r.over)} <span class="w">over</span></span>`
    : r.under ? `<span class="gap u">${M(r.under)} <span class="w">short</span></span>` : `<span class="gap">${r.lines.none ? '' : M(r.room) + ' <span class="w">room</span>'}</span>`;
  const scale = rs => Math.max(...rs.map(r => Math.max(r.total, r.lines.none ? r.lines.floor : r.lines.cap))) * 1.04;
  const track = (r, max) => `<span class="track"><i class="${r.status}" style="width:${r.total / max * 100}%"></i>${r.lines.none ? '' : `<u style="left:${r.lines.cap / max * 100}%"></u>`}${r.lines.floor ? `<u class="f" style="left:${r.lines.floor / max * 100}%"></u>` : ''}</span>`;
  const kindTag = p => p.kind === 'a' ? 'arbitration' : p.kind === 'p' ? 'pre-arb' : '';
  const tags = p => [kindTag(p), p.out ? `can leave after ${p.out}` : '', p.est ? 'estimate' : ''].filter(Boolean).map(t => `<span class="tag">${t}</span>`).join('');

  // ---------- league ----------
  function drawLeague() {
    const s = E.summary(rows), l = rows[0].lines, w = capWord(l), n = S.rules.start > S.year;
    $('finding').textContent = l.none ? `No cap, ${s.under ? plural(s.under, 'team') + ' under the floor' : 'and nobody under the floor'}` : s.over || s.under
      ? `${s.over ? plural(s.over, 'team') + ` over the ${w}` : `Nobody is over the ${w}`}${l.floor ? `, ${s.under ? plural(s.under, 'team') + ' under the floor' : 'nobody under the floor'}` : ''}`
      : 'Every team fits the rules';
    const bits = [];
    if (n) bits.push(`These rules start in ${S.rules.start}, so ${S.year} still uses the $244M luxury tax line.`);
    if (s.shed) bits.push(l.type === 'hard' ? `Over-cap teams would have to shed ${big(s.shed)}.` : `They would owe ${big(s.tax)} in tax.`);
    if (s.spend) bits.push(`Teams under the floor would have to add ${big(s.spend)}.`);
    if (S.year > E.FIRST) bits.push(`${S.year} counts players already under team control, with open jobs at the minimum.`);
    $('findsub').textContent = bits.join(' ');
    const max = scale(rows), sort = $('sort').value;
    const order = rows.map((r, i) => ({ r, t: team(i), i }));
    order.sort((a, b) => sort === 'name' ? a.t.name.localeCompare(b.t.name) : sort === 'room' ? b.r.room - a.r.room
      : sort === 'div' ? a.t.div.localeCompare(b.t.div) || b.r.total - a.r.total : b.r.total - a.r.total);
    let dv = '';
    $('rows').innerHTML = `<div class="axis" aria-hidden="true"><b></b><div>${l.floor ? `<span class="flr" style="left:${l.floor / max * 100}%">Floor<br>${M(l.floor)}</span>` : ''}${l.none ? '' : `<span class="cap" style="left:${l.cap / max * 100}%">${l.type === 'hard' ? 'Cap' : 'Tax line'}<br>${M(l.cap)}</span>`}</div></div>`
      + order.map(({ r, t, i }) => (sort === 'div' && t.div !== dv ? `<div class="dv">${dv = t.div}</div>` : '')
        + `<button class="row" data-team="${i}" title="Open the ${esc(t.name)} cap sheet"><b><span class="full">${esc(t.short)}</span><span class="abbr">${t.abbr}</span></b>${track(r, max)}<span class="num">${Math.round(r.total)}</span>${gap(r)}</button>`).join('');
  }

  const biggest = () => rows.reduce((a, r) => r.total > a.total ? r : a);
  const grouped = moves => { const g = Date.now(); return moves.map(m => ({ ...m, g })); };
  function legalize(only) {
    const o = E.fixOver(base, S, S.year, only);
    const next = { ...S, moves: [...S.moves, ...o.moves] };
    const u = only == null ? E.fixUnder(base, next, S.year) : { moves: [], stuck: [] };
    const all = grouped([...o.moves, ...u.moves]);
    if (!all.length) return toast(only == null ? 'Nothing to fix, or no team has room to help.' : 'No other team has room for these contracts.');
    const stuck = o.stuck.length + u.stuck.length;
    change(() => S.moves.push(...all), `${plural(o.moves.length, 'contract')} moved, ${plural(u.moves.length, 'free agent')} signed.${stuck ? ` ${plural(stuck, 'team')} still outside the lines.` : ''}`);
  }
  const IDEAS = [
    ['Make every team legal', 'Over-cap teams give away their worst contracts. Under-floor teams sign the best free agents.', () => legalize()],
    [() => `Break up the ${team(biggest().team).short}`, 'Move contracts until the biggest payroll fits under the cap.', () => legalize(biggest().team)],
    ['A much tighter cap: $200M', 'Same rules, but the ceiling drops to $200M and the floor to $140M.', () => change(() => setRules({ name: 'Tight cap', type: 'hard', cap: 200, floor: 140 }), 'Cap set to $200M, floor to $140M.')],
    ['A generous cap: $300M', 'Would any big spender still have to cut?', () => change(() => setRules({ name: 'Generous cap', type: 'hard', cap: 300, floor: 180 }), 'Cap set to $300M, floor to $180M.')],
    ['A floor with no cap', 'Everyone must spend $180M and nobody is stopped at the top.', () => change(() => setRules({ name: 'Floor only', type: 'soft', cap: 900, floor: 180.2, tax: 0, maxPct: 0, homePct: 0, maxYears: 0, homeYears: 0 }), 'Cap removed, floor set to $180.2M.')],
    ['Amnesty releases', 'Teams can release anyone and owe nothing against the cap.', () => change(() => setRules({ dead: 0 }), 'Released players no longer count.')],
    ['Ohtani counts at $70M', "Ignore the deferred-money discount on Shohei Ohtani's contract.", () => {
      const p = lg.players.find(x => x.name === 'Shohei Ohtani'); if (!p) return;
      change(() => S.moves.push({ t: 'edit', p: p.id, aav: 70, start: E.FIRST, end: Math.max(p.end, 2033) }), 'Ohtani now counts at $70M a year.');
    }],
    ['Wait until 2028', "Follow the owners' timetable and look at who is already committed.", () => change(() => { setRules({ start: 2028 }); S.year = 2028; }, 'Rules start in 2028. Showing 2028.')],
  ];
  $('ideas').onclick = e => { const b = e.target.closest('button'); if (b) { IDEAS[b.dataset.i][2](); window.scrollTo({ top: 0 }); } };

  const FIELDS = [
    ['type', 'Kind of limit', 'select', [['hard', 'Hard cap: nobody may go over'], ['soft', 'Soft line: going over costs tax']]],
    ['cap', 'Cap or tax line', 100, 500, 0.1, v => v >= 900 ? 'None' : M(v)], ['floor', 'Floor', 0, 300, 0.1, v => v ? M(v) : 'None'],
    ['growth', 'Yearly growth', 0, 12, 0.5, v => v + '%'], ['start', 'First season', E.FIRST, 2030, 1, v => v],
    ['maxPct', 'Maximum salary, share of cap', 0, 40, 1, v => v ? v + '%' : 'None'], ['maxYears', 'Longest new contract', 0, 15, 1, v => v ? plural(v, 'year') : 'No limit'],
    ['homePct', 'Maximum salary, staying put', 0, 40, 1, v => v ? v + '%' : 'None'], ['homeYears', 'Longest contract, staying put', 0, 15, 1, v => v ? plural(v, 'year') : 'No limit'],
    ['min', 'Minimum salary', 0.5, 3, 0.01, v => M(v, 2)], ['tax', 'Tax on each dollar over (soft line only)', 0, 150, 5, v => v + '%'],
    ['dead', 'Share still owed on released players', 0, 100, 5, v => v + '%'], ['benefits', 'Benefits charged to every team', 0, 30, 0.5, v => M(v)],
  ];
  $('rules').innerHTML = FIELDS.map(([k, name, a, b, step]) => a === 'select'
    ? `<label>${name}<select id="r-${k}">${b.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`
    : `<label for="r-${k}"><span>${name}<output id="o-${k}"></output></span><input type="range" id="r-${k}" min="${a}" max="${b}" step="${step}"></label>`).join('');
  $('rules').onsubmit = e => e.preventDefault();
  let dragging = null;
  $('rules').oninput = e => {
    const k = e.target.id.slice(2);
    if (dragging !== k) { past.push(JSON.stringify(S)); future = []; dragging = k; }
    S.rules.name = 'Custom rules'; setRules({ [k]: k === 'type' ? e.target.value : +e.target.value }); draw();
  };
  $('rules').onchange = () => { dragging = null; };
  function drawRules() {
    for (const [k, , a, , , f] of FIELDS) { $('r-' + k).value = S.rules[k]; if (a !== 'select') $('o-' + k).textContent = f(S.rules[k]); }
    const id = Object.keys(E.PRESETS).find(k => Object.keys(E.PRESETS[k]).every(x => E.PRESETS[k][x] === S.rules[x]));
    $('preset').innerHTML = Object.entries(E.PRESETS).map(([k, r]) => `<option value="${k}">${esc(r.name)}</option>`).join('') + (id ? '' : `<option value="" selected>${esc(S.rules.name === E.PRESETS.owners.name ? 'Custom rules' : S.rules.name)}</option>`);
    if (id) $('preset').value = id;
    $('rulenote').textContent = {
      owners: 'The owners offered a $258.2M cap and $180.2M floor starting in 2028. This applies them to 2027 rosters so you can see the effect now. Set First season to 2028 to follow their timetable.',
      may: 'The opening offer from May 2026: a $245.3M cap and $171.2M floor from 2027.',
      union: 'The players reject a cap. They proposed a $300M tax line rising $15M a year (shown here as 5%) and a tax on low spenders, shown here as a $150M floor.',
      now: 'What happens if nothing changes: a $244M tax line and no floor. The real tax rate depends on how far and how often a team goes over; this uses one rate.',
    }[id] || 'Your own rules. Pick a preset at the top to go back.';
  }

  // ---------- team ----------
  function yearRows(t, years, label) {
    const rs = years.map(y => E.payroll(lg, t, y)), max = scale(rs);
    return rs.map(r => `<div class="yr${r.year === S.year ? ' on' : ''}"><b>${label ? label(r) : r.year}</b>${track(r, max)}<span class="num">${Math.round(r.total)}</span>${gap(r)}</div>`).join('');
  }
  const link = p => `<button class="link" data-p="${p.id}">${esc(p.name)}</button>`;
  function drawTeam() {
    const r = rows[S.team], t = team(S.team), w = capWord(r.lines);
    $('tname').textContent = t.name;
    $('tstats').innerHTML = [[M(r.total), `${S.year} payroll`], ...(r.lines.none ? [] : [[M(Math.abs(r.room)), r.room < 0 ? `over the ${w}` : `under the ${w}`]]),
      ...(r.under ? [[M(r.under), 'short of the floor']] : []), ...(r.tax ? [[M(r.tax), 'tax owed']] : []), ...(r.dead ? [[M(r.dead), 'owed to departed players']] : []), [r.own.length, `under contract${r.open ? `, ${r.open} jobs open` : ''}`]]
      .map(([a, b]) => `<div><strong>${a}</strong><span>${b}</span></div>`).join('');
    $('tyears').innerHTML = yearRows(S.team, [2027, 2028, 2029, 2030, 2031]);
    const worth = x => E.wins(x.p, S.year) * V.price;
    const yrs = [0, 1, 2, 3, 4].map(n => S.year + n).filter(y => y <= E.LAST).map(y => { const o = E.payroll(lg, S.team, y).own, k = Math.pow(1 + S.rules.growth / 100, y - S.year); return { y, pay: o.reduce((a, x) => a + x.hit, 0), play: o.reduce((a, x) => a + E.wins(x.p, y) * V.price * k, 0) }; });
    const over = r.own.filter(x => x.hit - worth(x) >= 1);
    $('tbal').innerHTML = `<p class="lead">${over.length ? `${plural(over.length, 'player')} overpaid in ${S.year}, by ${sv(over.reduce((a, x) => a + x.hit - worth(x), 0))} combined.` : `Nobody is overpaid in ${S.year}.`} Balance for everyone under contract, play worth minus pay:</p>${byYear(yrs)}`;
    $('tfix').disabled = !r.over;
    $('tsheet').innerHTML = `<table class="sheet"><thead><tr><th>Player</th><th class="m">Pos</th><th class="r m">Age</th><th class="r">Paid</th><th class="r">Play worth</th><th class="r">${S.year} balance</th><th class="r m">Through</th></tr></thead><tbody>`
      + r.own.map(x => `<tr><td>${link(x.p)}${tags(x.p)}</td><td class="m">${x.p.pos}</td><td class="r m">${x.p.age}</td><td class="r">${x.reserve ? 'reserve' : M(x.hit, 2)}</td><td class="r">${M(worth(x))}</td><td class="r">${x.reserve ? '' : wordTag(worth(x) - x.hit)}</td><td class="r m">${x.p.end}</td></tr>`).join('')
      + r.gone.map(c => `<tr><td>${esc(c.player.name)}<span class="tag">${c.why}</span></td><td class="m">${c.player.pos}</td><td class="m"></td><td class="r">${M(c.hit, 2)}</td><td class="r"></td><td class="r">${wordTag(-c.hit)}</td><td class="r m">${c.player.end}</td></tr>`).join('')
      + r.adj.map(a => `<tr><td>${esc(a.n)}</td><td class="m"></td><td class="m"></td><td class="r">${M(a.a, 2)}</td><td class="r"></td><td class="r"></td><td class="r m">${a.y}</td></tr>`).join('')
      + `</tbody><tfoot>${r.open ? `<tr><td colspan="7">${plural(r.open, 'open job')} at the minimum: ${M(r.open * S.rules.min, 2)}</td></tr>` : ''}<tr><td colspan="7">Rest of the 40-man roster: ${M(E.RESERVES, 2)}. Benefits charge: ${M(S.rules.benefits, 2)}</td></tr><tr><td colspan="7">Total: ${M(r.total, 2)}</td></tr></tfoot></table>`;
  }

  // ---------- trade ----------
  const tradeMove = () => ({ t: 'trade', a: T.a, b: T.b, fromA: [...T.pa], fromB: [...T.pb], keep: Object.fromEntries(Object.entries(T.keep).filter(([k, v]) => v && (T.pa.has(+k) || T.pb.has(+k)))), extra: T.extra });
  function tradeCheck() {
    const after = E.league(base, { ...S, moves: [...S.moves, tradeMove()] });
    const res = [T.a, T.b].map(t => ({ t, b: rows[t], a: E.payroll(after, t, S.year) }));
    return { res, bad: res.filter(x => E.capProblem(x.b, x.a)) };
  }
  function drawTrade(listsToo = true) {
    for (const [k, t] of [['pa', T.a], ['pb', T.b]]) for (const id of T[k]) if (!lg.byId.has(id) || E.at(lg.byId.get(id), S.year).team !== t) T[k].delete(id);
    const any = T.pa.size + T.pb.size + T.extra.length, { res, bad } = tradeCheck();
    $('verdict').textContent = !any ? 'Tick players on either side to build a deal.'
      : bad.length ? `Not allowed: it leaves ${bad.map(x => `the ${team(x.t).short} ${M(x.a.over)} over the cap`).join(' and ')} with a higher payroll.`
        : 'This trade works. ' + res.map(x => { const d = x.a.total - x.b.total; return `${team(x.t).short} ${Math.abs(d) < 0.05 ? 'stay level' : (d > 0 ? 'add ' : 'save ') + M(Math.abs(d))}`; }).join(', ') + '.';
    $('dotrade').disabled = !any || !!bad.length;
    const all = res.flatMap(x => [x.b, x.a]), max = scale(all);
    $('tradebars').innerHTML = res.map(x => ['now', 'after'].map((n, i) => { const r = i ? x.a : x.b; return `<div class="yr"><b>${team(x.t).abbr} ${n}</b>${track(r, max)}<span class="num">${Math.round(r.total)}</span>${gap(r)}</div>`; }).join('')).join('');
    drawValue(any);
    if (!listsToo) return;
    for (const k of ['a', 'b']) $('pick-' + k).textContent = team(T[k]).name;
    $('sides').innerHTML = ['a', 'b'].map(s => {
      const t = T[s], set = T['p' + s], farm = [...lg.farm.values()].filter(x => x.team === t).sort((x, y) => pv(y) - pv(x));
      return `<div><div class="split"><h3>${esc(team(t).short)} send</h3><button data-pick="${s}">Change team</button></div><label>Find a player<input id="find-${s}" type="search" autocomplete="off" value="${esc(F[s])}"></label><div class="plist" id="list-${s}">`
        + rows[t].own.map(x => { const v = val(x.p), z = v.all[0]; return `<label class="pick" data-n="${esc(plain(x.p.name))}"><input type="checkbox" id="pk-${x.p.id}" data-s="${s}" value="${x.p.id}"${set.has(x.p.id) ? ' checked' : ''}><span>${esc(x.p.name)} <span class="tag">${x.p.pos}, through ${x.p.end}</span></span><span class="pv"><span>paid <b>${M(x.hit)}</b></span><span class="tag">play worth ${sv(E.wins(x.p, S.year) * V.price)}</span></span></label>`
          + (set.has(x.p.id) && x.hit > 1 ? `<label class="keep">${team(t).abbr} keep paying<select data-keep="${x.p.id}">${[0, 10, 20, 25, 30, 40, 50].map(k => `<option value="${k}"${(T.keep[x.p.id] || 0) === k ? ' selected' : ''}>${k}%</option>`).join('')}</select></label>` : ''); }).join('')
        + `<h4>Prospects</h4>` + farm.map(x => `<label class="pick" data-n="${esc(plain(x.name))}"><input type="checkbox" id="px-${x.id}" data-s="${s}" data-x="${x.id}"${T.extra.some(e => e.pid === x.id) ? ' checked' : ''}><span>${esc(x.name)} <span class="tag">${x.pos}, age ${x.age}, grade ${x.fv}</span></span><span class="pv"><b>${sv(pv(x))}</b></span></label>`).join('')
        + T.extra.map((e, i) => e.pid == null && e.s === s ? `<div class="pick"><span></span><span>${esc(e.n)}, ${sv(e.v)}</span><button data-rx="${i}">Remove</button></div>` : '').join('')
        + `</div><details class="xadd"><summary>Add a pick, cash or someone not listed</summary><form data-s="${s}"><div class="two"><label>What<select id="x-kind-${s}">${EXTRAS.map(([n, v]) => `<option value="${v}">${n}</option>`).join('')}</select></label><label>Value, $M<input id="x-val-${s}" type="number" min="0" max="300" step="0.5" value="${EXTRAS[0][1]}"></label></div><button>Add to the ${esc(team(t).short)} side</button></form></details></div>`;
    }).join('');
    filterLists();
  }
  const plain = n => n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const filterLists = () => { for (const s of ['a', 'b']) for (const el of $('list-' + s).querySelectorAll('[data-n]')) el.hidden = !!F[s] && !el.dataset.n.includes(plain(F[s].trim())); };
  $('sides').oninput = e => { if (e.target.id.startsWith('find-')) { F[e.target.id.slice(5)] = e.target.value; filterLists(); } };
  // Switching a side keeps the other side's picks. Choosing the other team's club swaps the two.
  const setTeam = (k, t) => {
    const o = k === 'a' ? 'b' : 'a'; if (t === T[k]) return;
    if (t === T[o]) return swapSides();
    T[k] = t; T['p' + k].clear(); T.extra = T.extra.filter(x => x.s !== k); F[k] = '';
  };
  const swapSides = () => { T = { a: T.b, b: T.a, pa: T.pb, pb: T.pa, keep: T.keep, extra: T.extra.map(e => ({ ...e, s: e.s === 'a' ? 'b' : 'a' })) }; [V.a, V.b] = [V.b, V.a]; [F.a, F.b] = [F.b, F.a]; };
  $('swap').onclick = () => { swapSides(); drawTrade(); };
  for (const k of ['a', 'b']) $('pick-' + k).onclick = () => pickTeam(k === 'a' ? 'First team' : 'Second team', T[k], t => { setTeam(k, t); drawTrade(); });
  $('sides').onclick = e => {
    const k = e.target.dataset.pick; if (k) $('pick-' + k).click();
    if (e.target.dataset.rx) { T.extra.splice(+e.target.dataset.rx, 1); drawTrade(); }
  };

  // ---------- pay versus play ----------
  const EXTRAS = [['Top-100 prospect', 25], ['Draft pick, first round', 12], ['Lottery ticket', 2], ['Cash', 5]]; // rough, editable starting points
  const TIMES = [['now', 'Contending: next two seasons matter most'], ['even', 'In between'], ['later', 'Rebuilding: later seasons matter most']];
  const val = (p, o = {}) => E.value(p, S.year, S.rules, { price: V.price, ...o });
  const tv = p => val(p).total, pv = pr => E.prospectValue(pr, { price: V.price });
  const sv = n => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(Math.abs(n) < 10 ? 1 : 0) + 'M';
  const word = d => Math.abs(d) < 1 ? 'fair pay' : `${sv(Math.abs(d))} ${d > 0 ? 'bargain' : 'overpaid'}`;
  const wordTag = d => `<b class="wd${d <= -1 ? ' bad' : d >= 1 ? ' low' : ''}">${word(d)}</b>`;
  // One season's balance: what the play is worth that year minus the pay.
  const signed = d => Math.abs(d) < 0.05 ? 'even' : (d > 0 ? '+' : '-') + sv(Math.abs(d));
  const byYear = l => `<div class="by">${l.map(z => { const d = z.play - z.pay; return `<span>${z.y} <b class="${d <= -1 ? 'bad' : d >= 1 ? 'low' : ''}">${signed(d)}</b></span>`; }).join('')}</div>`;
  // Two bars on one scale: what a player is paid and what the play is worth.
  const duo = (pay, play, max) => `<div class="duo"><span>Paid</span><span class="db"><i class="dpay" style="width:${pay / max * 100}%"></i></span><b>${sv(pay)}</b><span>Play worth</span><span class="db"><i class="dplay" style="width:${play / max * 100}%"></i></span><b>${sv(play)}</b></div>`;
  const evalTrade = () => E.evaluate(lg, tradeMove(), S.year, { price: V.price, outlook: { a: V.a, b: V.b } });
  function drawValue(any) {
    const A = team(T.a), B = team(T.b), ev = evalTrade(), who = { a: A, b: B };
    $('vo-price').textContent = M(V.price); $('v-price').value = V.price;
    for (const k of ['a', 'b']) { $('vl-' + k).textContent = who[k].name + ' are'; $('v-' + k).innerHTML = TIMES.map(([d, n]) => `<option value="${d}"${V[k] === d ? ' selected' : ''}>${n}</option>`).join(''); }
    $('vhead').textContent = !any ? 'Pay versus play' : ev.verdict === 'fair' ? 'A fair trade' : ev.verdict === 'both' ? 'Both teams come out ahead' : ev.verdict === 'neither' ? 'Both teams come out behind' : `The ${who[ev.verdict].short} win this trade`;
    const up = ev.a.odds >= ev.b.odds ? 'a' : 'b', pct = Math.min(95, Math.max(5, Math.round(ev[up].odds * 20) * 5));
    $('vsub').textContent = !any ? 'Pick players below to compare what each one is paid with what their play is worth.'
      : `The ${A.short} come out ${sv(Math.abs(ev.a.net))} ${ev.a.net < 0 ? 'behind' : 'ahead'}, the ${B.short} ${sv(Math.abs(ev.b.net))} ${ev.b.net < 0 ? 'behind' : 'ahead'}. Projections miss, so call it ${pct === 80 || pct === 85 ? "an" : "a"} ${pct}% chance the ${who[up].short} end up better off.`;
    const top = Math.max(1, ...['a', 'b'].flatMap(k => [...ev[k].gets, ...ev[k].gives].flatMap(z => [z.pay, z.play])));
    const item = z => {
      const pr = lg.farm.get(z.pid), p = z.id != null && E.at(lg.byId.get(z.id), S.year), n = z.years.length;
      const sub = p ? n ? `${plural(n, 'season')}, through ${z.years[n - 1].y}. ${z.years[0].war.toFixed(1)} wins in ${S.year}.${z.leaves ? ' Likely to opt out then.' : ''}` : 'Not worth a roster spot at this pay.' : pr ? `${pr.pos}, age ${pr.age}, grade ${pr.fv}. Prospects cost almost nothing against the cap.` : '';
      return `<div class="vi"><div class="vt"><span>${p ? `<button class="link" data-p="${z.id}">${esc(p.name)}</button>` : `<b>${esc(z.n)}</b>`}</span>${p ? wordTag(z.v) : `<b class="low">${sv(z.v)} value</b>`}</div>${p ? duo(z.pay, z.play, top) : duo(0, z.play, top)}<p class="lead">${sub}</p>${n > 1 ? byYear(z.years) : ''}</div>`;
    };
    $('vsides').innerHTML = !any ? '' : ['a', 'b'].map(k => {
      const x = ev[k], line = (n, i) => `<div class="tot"><span>${n}</span><span>paid ${sv(x.pay[i])}</span><span>play worth ${sv(x.play[i])}</span></div>`;
      return `<div><h3>${esc(who[k].name)} get</h3>${x.gets.length ? x.gets.map(item).join('') : '<p class="lead">Nothing yet</p>'}<div class="sum">${line('Coming in', 0)}${line('Going out', 1)}<div class="tot net"><span>Overall</span><span></span><span>${sv(Math.abs(x.net))} ${x.net < 0 ? 'behind' : 'ahead'}</span></div></div></div>`;
    }).join('');
    // Season by season for the first team; the second team's changes are the mirror image.
    let yrs = '';
    if (T.pa.size + T.pb.size) {
      const after = E.league(base, { ...S, moves: [...S.moves, tradeMove()] }), w = (l, y) => l.reduce((s, z) => s + (z.years.find(q => q.y === y)?.war || 0), 0);
      yrs = `<h3>Season by season for the ${esc(A.short)}</h3><p class="lead">The ${esc(B.short)} get the opposite. Balance is play worth minus pay for the players in the deal, so a minus means overpaying that season.${ev.a.gets.concat(ev.a.gives).some(z => z.id == null) ? ' Prospects, picks and cash are left out.' : ''}</p><table><thead><tr><th>Season</th><th class="r">Expected wins</th><th class="r">Payroll</th><th class="r">Balance</th></tr></thead><tbody>${[0, 1, 2, 3, 4].map(n => S.year + n).filter(y => y <= E.LAST).map(y => {
        const d = w(ev.a.gets, y) - w(ev.a.gives, y), c = E.payroll(after, T.a, y).total - E.payroll(lg, T.a, y).total;
        const bal = l => l.reduce((t, z) => { const q = z.years.find(q => q.y === y); return t + (q ? q.play - q.pay : 0); }, 0), e = bal(ev.a.gets) - bal(ev.a.gives);
        return `<tr><td>${y}</td><td class="r">${Math.abs(d) < 0.05 ? 'same' : (d > 0 ? '+' : '-') + Math.abs(d).toFixed(1)}</td><td class="r">${Math.abs(c) < 0.05 ? 'same' : (c > 0 ? '+' : '-') + M(Math.abs(c))}</td><td class="r"><b class="${e <= -1 ? 'bad' : e >= 1 ? 'low' : ''}">${signed(e)}</b></td></tr>`;
      }).join('')}</tbody></table>`;
    }
    $('vyears').innerHTML = yrs;
    let out = '';
    if (any && (ev.verdict === 'a' || ev.verdict === 'b')) { // the side that is ahead adds about half the difference
      const k = ev.verdict, t = T[k], need = Math.abs(ev.gap), near = l => l.filter(x => x.v > 1 && Math.abs(x.v - need) <= Math.max(5, need * 0.3)).sort((x, y) => Math.abs(x.v - need) - Math.abs(y.v - need)).slice(0, 3);
      const pl = near(rows[t].own.filter(x => !T['p' + k].has(x.p.id)).map(x => ({ id: x.p.id, n: x.p.name, v: tv(x.p) })));
      const pr = near([...lg.farm.values()].filter(x => x.team === t && !T.extra.some(e => e.pid === x.id)).map(x => ({ pid: x.id, n: `${x.name} (prospect)`, v: pv(x) })));
      out = `<h3>To close the gap, the ${esc(who[k].short)} could add</h3><div class="acts">${[...pl, ...pr].map(x => `<button data-even="${x.id ?? ''}" data-pid="${x.pid ?? ''}">${esc(x.n)}, ${sv(x.v)}</button>`).join('') || `<p class="lead">Nobody close to ${sv(need)}. Try two smaller pieces.</p>`}</div>`;
    } else if (T.pa.size && !T.pb.size && !T.extra.some(e => e.s === 'b')) out = '';
    // With only one side filled in, look around the league for a match.
    if (T.pa.size && !T.pb.size && !T.extra.some(e => e.s === 'b')) {
      const need = -ev.a.net, m = tradeMove(), found = [];
      for (let t = 0; t < base.teams.length; t++) {
        if (t === T.a) continue;
        const c = [...rows[t].own.map(x => ({ t, id: x.p.id, n: x.p.name, v: tv(x.p) })), ...[...lg.farm.values()].filter(x => x.team === t).map(x => ({ t, pid: x.id, n: x.name, v: pv(x) }))]
          .map(x => ({ ...x, d: Math.abs(x.v - need) })).filter(x => x.d <= Math.max(4, Math.abs(need) * 0.12) && Math.abs(x.v) > 1).sort((x, y) => x.d - y.d);
        for (const x of c.slice(0, 3)) {
          const mm = { ...m, b: t, fromB: x.id != null ? [x.id] : [], extra: x.pid != null ? [...T.extra, { s: 'b', n: x.n, v: x.v, pid: x.pid }] : T.extra }, af = E.league(base, { ...S, moves: [...S.moves, mm] });
          if (![T.a, t].some(q => E.capProblem(rows[q], E.payroll(af, q, S.year)))) { found.push(x); break; }
        }
      }
      found.sort((x, y) => x.d - y.d);
      out = `<h3>Fair offers from around the league</h3><p class="lead">Each one is close in value and fits the cap. Tap to load it.</p><div class="acts">${found.slice(0, 8).map(x => `<button data-t="${x.t}" data-even="${x.id ?? ''}" data-pid="${x.pid ?? ''}">${team(x.t).abbr}: ${esc(x.n)}, ${sv(x.v)}</button>`).join('') || '<p class="lead">No one-for-one match fits. Add pieces by hand below.</p>'}</div>`;
    }
    $('veven').innerHTML = out;
  }
  const addProspect = (k, id) => { const x = lg.farm.get(id); if (x && !T.extra.some(e => e.pid === id)) T.extra.push({ s: k, n: x.name, v: pv(x), pid: id }); };
  $('veven').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const k = b.dataset.t ? 'b' : evalTrade().verdict;
    if (b.dataset.t) setTeam('b', +b.dataset.t);
    if (b.dataset.even) T['p' + k].add(+b.dataset.even); else addProspect(k, +b.dataset.pid);
    drawTrade();
  };
  $('v-price').oninput = e => { V.price = +e.target.value; write(VK, { price: V.price }); drawTrade(); };
  $('v-a').onchange = e => { V.a = e.target.value; drawTrade(false); };
  $('v-b').onchange = e => { V.b = e.target.value; drawTrade(false); };
  $('sides').onsubmit = e => {
    e.preventDefault(); const k = e.target.dataset.s, sel = $('x-kind-' + k), v = +$('x-val-' + k).value;
    if (v > 0) { T.extra.push({ s: k, n: sel.selectedOptions[0].textContent, v: Math.min(300, v) }); drawTrade(); }
  };
  $('tclear').onclick = () => { T.pa.clear(); T.pb.clear(); T.keep = {}; T.extra = []; drawTrade(); };
  $('rand').onclick = () => { // a random deal that is fair, legal and worth arguing about
    const all = rows.flatMap(r => r.own.map(x => ({ id: x.p.id, t: r.team, v: tv(x.p) }))).filter(x => x.v >= 12), any = l => l[Math.floor(Math.random() * l.length)];
    const old = { ...T };
    for (let i = 0; i < 400; i++) {
      const x = any(all), y = any(all); if (!x || x.t === y.t) continue;
      const lead = Math.abs(x.v - y.v), z = lead > 6 && any(all.filter(q => q.t === (x.v < y.v ? x.t : y.t) && q.id !== x.id && q.id !== y.id && Math.abs(q.v - lead) < 5));
      if (lead > 6 && !z) continue;
      T = { a: x.t, b: y.t, pa: new Set([x.id]), pb: new Set([y.id]), keep: {}, extra: [] };
      if (z) (z.t === T.a ? T.pa : T.pb).add(z.id);
      if (evalTrade().verdict === 'fair' && !tradeCheck().bad.length) return drawTrade();
    }
    T = old; drawTrade(); toast('No fair trade turned up. Try again.');
  };

  $('sides').onchange = e => {
    const el = e.target, scroll = ['a', 'b'].map(s => $('list-' + s).scrollTop);
    if (el.id.startsWith('x-')) { if (el.id.startsWith('x-kind')) $(el.id.replace('kind', 'val')).value = el.value; return; }
    if (el.id.startsWith('find-')) return;
    if (el.dataset.x) { const id = +el.dataset.x; el.checked ? addProspect(el.dataset.s, id) : (T.extra = T.extra.filter(x => x.pid !== id)); }
    else if (el.dataset.keep) { T.keep[el.dataset.keep] = +el.value; return drawTrade(false); }
    else if (el.dataset.s) { const set = T['p' + el.dataset.s]; el.checked ? set.add(+el.value) : set.delete(+el.value); }
    const id = el.id; drawTrade(); if (el.dataset.s) ['a', 'b'].forEach((s, i) => { $('list-' + s).scrollTop = scroll[i]; }); if (id) $(id)?.focus({ preventScroll: true });
  };
  $('dotrade').onclick = () => { const m = tradeMove(); change(() => { S.moves.push(m); T.pa.clear(); T.pb.clear(); T.keep = {}; T.extra = []; }, 'Trade made. Undo takes it back.'); };

  // ---------- players ----------
  function drawPlayers() {
    const q = $('q').value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), ft = $('fteam').value, fp = $('fpos').value, so = $('fsort').value;
    const hits = new Map(rows.flatMap(r => r.own.map(x => [x.p.id, x.hit])));
    const cost = p => E.free(p, S.year) ? E.market(p, S.rules) : hits.get(p.id) || 0;
    const free = p => E.free(p, S.year), club = p => free(p) ? E.FA : p.team;
    let list = lg.players.map(p => E.at(p, S.year)).filter(p => (ft === '' || club(p) === +ft) && (!fp || p.pos === fp) && (!q || p.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(q)));
    if (['tv', 'low', 'ytv', 'ylow'].includes(so)) list = list.filter(p => !free(p));
    const play = p => E.wins(p, S.year) * V.price, bal = p => play(p) - cost(p), tvs = new Map(list.map(p => [p.id, tv(p)]));
    const key = { hit: cost, play, tv: p => tvs.get(p.id), low: p => -tvs.get(p.id), ytv: p => bal(p), ylow: p => -bal(p) }[so], whole = so === 'tv' || so === 'low';
    list.sort((a, b) => key(b) - key(a));
    $('pcount').textContent = `${plural(list.length, 'player')}. Paid and play worth are for ${S.year}, with a win priced at ${M(V.price)}. Whole contract adds up every season left.`;
    $('plist').innerHTML = `<table class="sheet"><thead><tr><th>Player</th><th>Team</th><th class="m">Pos</th><th class="r m">Age</th><th class="r">Paid</th><th class="r">Play worth</th><th class="r${whole ? ' m' : ''}">${S.year} balance</th><th class="r m">Through</th><th class="r${whole ? '' : ' m'}">Whole contract</th></tr></thead><tbody>`
      + list.slice(0, shown).map(p => `<tr><td>${link(p)}${tags(p)}</td><td>${free(p) ? 'Free' : team(p.team).abbr}</td><td class="m">${p.pos}</td><td class="r m">${p.age}</td><td class="r">${free(p) ? 'asks ' : ''}${M(cost(p))}</td><td class="r">${M(play(p))}</td><td class="r${whole ? ' m' : ''}">${free(p) ? '' : wordTag(bal(p))}</td><td class="r m">${free(p) ? '' : p.end}</td><td class="r${whole ? '' : ' m'}">${free(p) ? '' : wordTag(tvs.get(p.id))}</td></tr>`).join('') + '</tbody></table>';
    $('more').hidden = list.length <= shown;
  }
  $('more').onclick = () => { shown += 100; drawPlayers(); };
  for (const id of ['q', 'fteam', 'fpos', 'fsort']) $(id).oninput = () => { shown = 60; drawPlayers(); };

  // ---------- player dialog ----------
  const teamOpts = (sel, skip) => base.teams.map((t, i) => i === skip ? '' : `<option value="${i}"${i === sel ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
  const dlg = $('dlg');
  function pickTeam(title, now, done) { // all 30 clubs at once, by division, with their cap position
    const divs = [...new Set(base.teams.map(t => t.div))].sort();
    $('dbody').innerHTML = `<div class="dh"><h3 id="dtitle">${title}</h3><button type="button" data-x>Close</button></div>${divs.map(d => `<h4>${d}</h4><div class="grid30">${base.teams.map((t, i) => t.div !== d ? '' : `<button type="button" data-go="${i}"${i === now ? ' aria-current="true"' : ''} aria-label="${esc(t.name)}"><b>${t.abbr}</b><span class="${rows[i].over ? 'bad' : rows[i].under ? 'low' : ''}">${rows[i].over ? sv(rows[i].over) + ' over' : rows[i].under ? sv(rows[i].under) + ' short' : rows[i].lines.none ? '' : sv(rows[i].room) + ' room'}</span></button>`).join('')}</div>`).join('')}`;
    dlg.querySelector('[data-x]').onclick = () => dlg.close();
    dlg.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => { dlg.close(); done(+b.dataset.go); }; });
    dlg.showModal(); dlg.querySelector('[aria-current]')?.focus();
  }
  const tryMove = (m, t) => { // cap verdict for one team
    const after = E.payroll(E.league(base, { ...S, moves: [...S.moves, m] }), t, S.year);
    return { after, over: E.capProblem(rows[t], after) };
  };
  function openPlayer(id) {
    const p = E.at(lg.byId.get(id), S.year), free = E.free(p, S.year), r = S.rules;
    const last = p.team === E.FA ? p.from ?? -1 : p.team;
    const top = home => { const pct = home ? r.homePct : r.maxPct; return pct && S.year >= r.start ? Math.floor(E.lines(r, S.year).cap * pct / 10) / 10 : Infinity; };
    const ask = Math.min(top(!free), free ? E.market(p, r) : Math.max(p.aav, r.min));
    $('dbody').innerHTML = `<div class="dh"><div><h3 id="dtitle">${esc(p.name)}</h3><p class="lead">${p.pos}, age ${p.age}, ${p.war.toFixed(1)} WAR in 2026. ${free ? `Free agent${S.year > E.FIRST ? ` in ${S.year}` : ''}` : esc(team(p.team).name)}${p.est ? '. Pay is an estimate' : ''}</p></div><button type="button" data-x>Close</button></div>`
      + (free ? '' : (() => {
        const v = val(p), l = v.all.slice(0, 15), top = Math.max(1, ...l.flatMap(z => [z.pay, z.play])), cut = v.leaves;
        return `<div class="headline">${wordTag(v.total)}<span>Paid ${sv(v.pay)} for play worth ${sv(v.play)}${v.years.length ? `, ${v.years[0].y === v.years[v.years.length - 1].y ? v.years[0].y : v.years[0].y + ' to ' + v.years[v.years.length - 1].y}` : ''}${v.years.length > 1 ? `. That averages ${Math.abs(v.total / v.years.length) < 1 ? 'fair pay' : word(v.total / v.years.length) + ' a year'}` : ''}</span></div>${cut ? `<p class="lead">Likely to opt out after ${cut}, so later seasons aren't counted.</p>` : ''}<div class="ys">${l.map(z => `<div class="${cut && z.y > cut ? 'off' : ''}"><p><b>${z.y}</b>${wordTag(z.play - z.pay)}</p>${duo(z.pay, z.play, top)}</div>`).join('')}</div>`;
      })())
      + `<form id="f-sign"><b>${free ? 'Sign this player' : 'Give a new contract'}</b><div class="two">${free ? `<label>Team<select id="s-team">${teamOpts(S.team)}</select></label>` : ''}<label>Salary per year, $M<input id="s-aav" type="number" inputmode="decimal" step="0.1" min="0" value="${ask.toFixed(1)}"></label><label>Years from ${S.year}<input id="s-yrs" type="number" inputmode="numeric" min="1" max="15" value="${free ? 1 : Math.max(1, Math.min(r.homeYears || 15, p.end - S.year + 1))}"></label></div><p class="err" id="s-err" role="status"></p><button class="go">${free ? 'Sign' : 'Change contract'}</button></form>`
      + (free ? '' : `<form id="f-move"><b>Trade this player</b><div class="two"><label>To<select id="m-team">${teamOpts(-1, p.team)}</select></label><label>${team(p.team).abbr} keep paying, %<input id="m-keep" type="number" inputmode="numeric" min="0" max="100" value="0"></label></div><p class="err" id="m-err" role="status"></p><button class="go">Trade</button></form>
        <form id="f-proj"><b>What if they play better or worse?</b><div class="two"><label>Expected 2027 WAR<input id="p-war" type="number" inputmode="decimal" min="0" max="15" step="0.1" value="${(p.proj ?? p.war).toFixed(1)}"></label></div><button>Use this projection</button></form>
        <form id="f-cut"><b>Release</b><p class="lead">${r.dead ? `${team(p.team).abbr} still owe ${r.dead}% of the cap hit until ${p.end}.` : 'Under these rules a released player costs nothing.'}</p><button>Release</button></form>`);
    const done = (m, msg) => { dlg.close(); change(() => S.moves.push(m), msg); };
    dlg.querySelector('[data-x]').onclick = () => dlg.close();
    const offer = () => ({ aav: +$('s-aav').value, yrs: Math.round(+$('s-yrs').value), to: free ? +$('s-team').value : p.team });
    const checkSign = () => {
      const o = offer(), home = o.to === last || !free;
      let err = E.contractProblem(r, S.year, o.aav, o.yrs, home);
      const m = free ? { t: 'sign', p: id, to: o.to, aav: o.aav, start: S.year, end: S.year + o.yrs - 1 } : { t: 'edit', p: id, aav: o.aav, start: S.year, end: S.year + o.yrs - 1 };
      if (!err) { const c = tryMove(m, o.to); if (c.over) err = `The ${team(o.to).short} would be $${c.over}M over the cap.`; }
      $('s-err').textContent = err || ''; dlg.querySelector('#f-sign .go').disabled = !!err; return err ? null : m;
    };
    $('f-sign').oninput = checkSign; checkSign();
    $('f-sign').onsubmit = e => { e.preventDefault(); const m = checkSign(); if (m) done(m, free ? `${p.name} signed with the ${team(m.to).short}.` : `${p.name} has a new contract.`); };
    if (free) return dlg.showModal();
    const mv = () => { const to = +$('m-team').value; return { t: 'trade', a: p.team, b: to, fromA: [id], fromB: [], keep: { [id]: Math.min(100, Math.max(0, +$('m-keep').value || 0)) } }; };
    const checkMove = () => { const m = mv(), c = tryMove(m, m.b); $('m-err').textContent = c.over ? `The ${team(m.b).short} would be $${c.over}M over the cap.` : ''; dlg.querySelector('#f-move .go').disabled = !!c.over; return c.over ? null : m; };
    $('f-move').oninput = checkMove; checkMove();
    $('f-move').onsubmit = e => { e.preventDefault(); const m = checkMove(); if (m) done(m, `${p.name} traded to the ${team(m.b).short}.`); };
    $('f-proj').onsubmit = e => { e.preventDefault(); done({ t: 'proj', p: id, proj: Math.min(15, Math.max(0, +$('p-war').value || 0)) }, `${p.name}'s projection changed.`); };
    $('f-cut').onsubmit = e => { e.preventDefault(); done({ t: 'cut', p: id }, `${p.name} released.`); };
    dlg.showModal();
  }
  $('tadd').onclick = () => {
    $('dbody').innerHTML = `<div class="dh"><h3 id="dtitle">Add a player to the ${esc(team(S.team).short)}</h3><button type="button" data-x>Close</button></div><p class="lead">For prospects, players from overseas, or anyone you make up.</p>
      <form id="f-add"><label>Name<input id="a-name" maxlength="40" required></label><div class="two"><label>Position<select id="a-pos">${POS.map(x => `<option>${x}</option>`).join('')}</select></label><label>Age<input id="a-age" type="number" min="16" max="50" value="25"></label><label>Salary per year, $M<input id="a-aav" type="number" step="0.1" min="0" value="10"></label><label>Years from ${S.year}<input id="a-yrs" type="number" min="1" max="15" value="3"></label></div><p class="err" id="a-err" role="status"></p><button class="go">Add player</button></form>`;
    dlg.querySelector('[data-x]').onclick = () => dlg.close();
    $('f-add').onsubmit = e => {
      e.preventDefault();
      const aav = +$('a-aav').value, yrs = Math.round(+$('a-yrs').value), name = $('a-name').value.trim();
      const m = { t: 'add', p: -Date.now(), name, pos: $('a-pos').value, age: +$('a-age').value || 25, war: 0, to: S.team, aav, start: S.year, end: S.year + yrs - 1 };
      const c = tryMove(m, S.team), err = !name ? 'Enter a name.' : E.contractProblem(S.rules, S.year, aav, yrs, false) || (c.over ? `This puts the team $${c.over}M over the cap.` : '');
      if (err) return void ($('a-err').textContent = err);
      dlg.close(); change(() => S.moves.push(m), `${name} added.`);
    };
    dlg.showModal();
  };
  dlg.onclick = e => { if (e.target === dlg) dlg.close(); };

  // ---------- saved ----------
  let store = null; // synced storage when the host page offers it, otherwise this browser
  const persist = async (x, gone) => {
    const ok = write(SAVES, saves);
    if (store) { try { gone ? await store.doc(x.id).delete() : await store.doc(x.id).set({ at: x.at, json: JSON.stringify(x.s) }); return 'Saved to your account.'; } catch { /* fall through to local */ } }
    return ok ? 'Saved in this browser.' : "This browser won't store it. Use the scenario code below to keep it.";
  };
  (async () => {
    try {
      if (!window.claude?.use) return;
      const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
      const me = db && user && await user.id(); if (!me) return;
      store = db.collection('data/users/' + me);
      const snap = await store.get(), ids = new Set();
      for (const d of snap.docs) { ids.add(d.id); let s = null; try { s = E.clean(JSON.parse(d.data().json), base); } catch { /* skip unreadable */ } if (s) { saves = saves.filter(x => x.id !== d.id); saves.push({ id: d.id, at: +d.data().at || 0, s }); } }
      saves.sort((a, b) => b.at - a.at); drawSaved();
    } catch { store = null; }
  })();
  $('saveform').onsubmit = async e => {
    e.preventDefault(); S.name = $('sname').value.trim() || 'My scenario';
    const x = { id: 's' + Date.now(), at: Date.now(), s: JSON.parse(JSON.stringify(S)) };
    saves.unshift(x); drawSaved(); $('savenote').textContent = await persist(x);
  };
  const moveText = m => {
    const nm = id => esc(lg.byId.get(id)?.name || 'Unknown player'), sh = i => esc(team(i).short), k = id => m.keep?.[id] ? ` (${m.keep[id]}% paid by the old team)` : '';
    if (m.t === 'trade') { const side = (ids, s) => [...ids.map(i => nm(i) + k(i)), ...(m.extra || []).filter(e => e.s === s).map(e => `${esc(e.n)} (${sv(e.v)})`)].join(', '), A = side(m.fromA, 'a'), B = side(m.fromB, 'b'); return [A && `${sh(m.a)} send ${A} to the ${sh(m.b)}`, B && `${sh(m.b)} send ${B} to the ${sh(m.a)}`].filter(Boolean).join('; ') + '.'; }
    if (m.t === 'proj') return `${nm(m.p)} is projected for ${m.proj.toFixed(1)} WAR in 2027.`;
    if (m.t === 'cut') return `${nm(m.p)} is released.`;
    if (m.t === 'sign') return `${sh(m.to)} sign ${nm(m.p)} at ${M(m.aav)} a year, ${m.start === m.end ? m.end : m.start + ' to ' + m.end}.`;
    if (m.t === 'edit') return `${nm(m.p)}'s contract becomes ${M(m.aav)} a year through ${m.end}.`;
    return `${sh(m.to)} add ${esc(m.name)} at ${M(m.aav)} a year through ${m.end}.`;
  };
  function drawSaved() {
    if (document.activeElement !== $('sname')) $('sname').value = S.name;
    $('moves').innerHTML = S.moves.map(m => `<li>${moveText(m)}</li>`).join('');
    const line = (s, x) => {
      const rs = E.board(base, E.league(base, s), s.year), u = E.summary(rs), l = rs[0].lines;
      return `<tr><td class="name">${x ? esc(s.name) : 'Current scenario'}<br><span class="tag" style="margin:0">${esc(s.rules.name)}, ${s.year}</span></td><td class="r">${l.none ? 'None' : M(l.cap)}</td><td class="r">${l.floor ? M(l.floor) : 'None'}</td><td class="r">${u.over}</td><td class="r">${u.under}</td><td class="r">${M(u.shed, 0)}</td><td class="r">${M(u.spend, 0)}</td><td class="r">${s.moves.length}</td><td>${x ? `<button data-open="${esc(x.id)}">Open</button> <button data-del="${esc(x.id)}">Delete</button>` : ''}</td></tr>`;
    };
    $('compare').innerHTML = `<div class="scroll"><table><thead><tr><th>Scenario</th><th class="r">Cap</th><th class="r">Floor</th><th class="r">Teams over</th><th class="r">Teams under</th><th class="r">To shed</th><th class="r">To add</th><th class="r">Moves</th><th></th></tr></thead><tbody>${line(S)}${saves.map(x => line(x.s, x)).join('')}</tbody></table></div>`;
  }
  $('compare').onclick = async e => {
    const o = e.target.dataset.open, d = e.target.dataset.del;
    if (o) { const x = saves.find(x => x.id === o); change(() => { S = JSON.parse(JSON.stringify(x.s)); }, `Opened ${x.s.name}.`); }
    if (d) {
      if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'Really delete?'; return; }
      const x = saves.find(x => x.id === d); saves = saves.filter(y => y !== x); drawSaved(); await persist(x, true); $('savenote').textContent = `${x.s.name} deleted.`;
    }
  };
  const enc = s => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(s))));
  $('copy').onclick = async () => {
    $('code').value = enc(S);
    try { await navigator.clipboard.writeText($('code').value); $('codenote').textContent = 'Copied.'; } catch { $('code').select(); $('codenote').textContent = 'Select the code above and copy it.'; }
  };
  $('load').onclick = () => {
    let s = null;
    try { s = E.clean(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob($('code').value.trim()), c => c.charCodeAt(0)))), base); } catch { /* bad code */ }
    if (!s) return void ($('codenote').textContent = "That code doesn't work. Check that you pasted all of it.");
    change(() => { S = s; }, `Opened ${s.name}.`); $('codenote').textContent = ''; location.hash = 'league';
  };

  // ---------- frame ----------
  const view = () => { const h = location.hash.slice(1); return VIEWS.includes(h) ? h : 'league'; };
  function draw() {
    lg = E.league(base, S); rows = E.board(base, lg, S.year);
    const v = view();
    for (const x of VIEWS) { $('v-' + x).hidden = x !== v; const a = document.querySelector(`nav a[href="#${x}"]`); x === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); }
    $('year').value = S.year; $('undo').disabled = !past.length; $('redo').disabled = !future.length; $('reset').disabled = !S.moves.length;
    drawRules();
    if (v === 'league') { drawLeague(); $('ideas').innerHTML = IDEAS.map(([n, d], i) => `<button data-i="${i}"><b>${esc(typeof n === 'function' ? n() : n)}</b><span>${d}</span></button>`).join(''); }
    if (v === 'team') drawTeam();
    if (v === 'trade') drawTrade();
    if (v === 'players') drawPlayers();
    if (v === 'saved') drawSaved();
    write(KEY, S);
  }
  const POS = [...new Set(base.players.map(p => p.pos))].sort();
  $('year').innerHTML = [2027, 2028, 2029, 2030, 2031].map(y => `<option>${y}</option>`).join('');
  $('fteam').innerHTML = `<option value="">All</option><option value="-1">Free agents</option>` + teamOpts(-1);
  $('fpos').innerHTML = '<option value="">All</option>' + POS.map(p => `<option>${p}</option>`).join('');
  const src = base.players.filter(p => p.team >= 0), known = src.filter(p => !p.est).length;
  $('sources').innerHTML = `<ul>
    <li>Rosters, ages and 2026 WAR: MLB's public stats service, ${esc(DATA.asOf)}. ${src.length} players on 40-man rosters and ${base.players.length - src.length} unsigned free agents.</li>
    <li>Contracts: ${known ? `${known} players have contract details or salary projections from ${esc(DATA.source || 'contracts.csv')}. The other ${src.length - known} are marked as estimates` : 'every salary is an estimate'}, worked out from service time and WAR. Click any player to correct the contract.</li>
    <li>Pay versus play: this app's own model. Wins come from 2024 to 2026 WAR, playing time and an aging curve, priced at about what this winter's free agents cost. Tested on 2025 and 2026, it missed by about 12% less than repeating the previous season, but a regular's projection is still typically off by 1.8 WAR.</li>
    <li>Prospects: FanGraphs grades, ${base.prospects.length} players not yet on a 40-man roster. Eight teams have 2027 lists; the rest are from 2026. Dollar values are midpoints of FanGraphs' 2018 study, scaled up to today's prices.</li>
    <li>Cap and floor: the owners' and players' offers as reported by MLB.com, ESPN, AP and CBS Sports through December 2026. Nothing has been agreed. How teams would get under the cap is not settled either, so the app doesn't guess at a phase-in.</li>
    <li>Payroll is the 26 highest-paid players by average annual value, $2.5M for the rest of the 40-man roster, money owed to or by other teams, and a $20.2M benefits charge. Player options and opt-outs are assumed to be played out; team options are not counted. The 4% cap growth, later arbitration raises and full charge for released players are this app's assumptions.</li></ul>`;
  $('preset').onchange = e => { if (e.target.value) change(() => { S.rules = { ...E.PRESETS[e.target.value] }; }); };
  $('year').onchange = e => change(() => { S.year = +e.target.value; });
  const goTeam = t => { S.team = (t + base.teams.length) % base.teams.length; draw(); };
  $('tname').onclick = () => pickTeam('Choose a team', S.team, goTeam);
  $('tprev').onclick = () => goTeam(S.team - 1);
  $('tnext').onclick = () => goTeam(S.team + 1);
  $('ttrade').onclick = () => { setTeam('a', S.team); location.hash = 'trade'; };
  addEventListener('keydown', e => { // arrow keys flip through teams on the Team view
    if (view() !== 'team' || dlg.open || e.altKey || e.ctrlKey || e.metaKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') goTeam(S.team - 1); if (e.key === 'ArrowRight') goTeam(S.team + 1);
  });
  $('sort').onchange = drawLeague;
  $('tfix').onclick = () => legalize(S.team);
  $('undo').onclick = () => { future.push(JSON.stringify(S)); S = JSON.parse(past.pop()); draw(); };
  $('redo').onclick = () => { past.push(JSON.stringify(S)); S = JSON.parse(future.pop()); draw(); };
  $('reset').onclick = () => change(() => { S.moves = []; }, 'All moves cleared. Undo brings them back.');
  document.addEventListener('click', e => {
    const p = e.target.closest('[data-p]'), t = e.target.closest('.row[data-team]');
    if (p) openPlayer(+p.dataset.p);
    if (t) { S.team = +t.dataset.team; location.hash = 'team'; }
  });
  addEventListener('hashchange', () => { draw(); scrollTo(0, 0); });
  const hot = window.claude?.hot;
  hot?.snapshot?.(() => ({ S, past: past.slice(-20) }));
  const start = d => { const s = E.clean(d?.S, base); if (s) { S = s; past = Array.isArray(d.past) ? d.past : []; } draw(); };
  hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
}
