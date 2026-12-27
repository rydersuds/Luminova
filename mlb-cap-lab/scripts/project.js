// Projects next season's WAR from up to three seasons: a WAR rate, regressed, times expected playing time.
// hist[year] = { h: { pt: plate appearances, war }, p: { pt: innings, gs, g, war } }
const W = [5, 4, 3];
const P = { hReg: 500, pReg: 90, hBase: 1.2 / 600, sBase: 1.6 / 170, rBase: 0.35 / 60, hFull: 600, sFull: 165, rFull: 62, recent: 0.55 };

function age(a) { return a <= 25 ? 1.07 : a <= 27 ? 1.03 : a <= 30 ? 0.97 : a <= 33 ? 0.92 : 0.86; }

function part(hist, year, kind, base, reg, full) {
  let pt = 0, war = 0, seen = 0, played = 0, best = 0;
  W.forEach((k, i) => {
    const s = hist[year - 1 - i]?.[kind]; const k1 = k / W[0];
    if (!s) return;
    pt += s.pt * k1; war += s.war * k1; best = Math.max(best, s.pt); played += s.pt * k; seen += k;
  });
  if (!pt) return { war: 0, rate: 0, pt: 0 };
  const rate = (war + base * reg) / (pt + reg);
  // Expected playing time: the weighted average, pulled up toward the best recent season so one injury isn't a decline.
  const avg = played / seen, exp = Math.min(full, avg * P.recent + Math.min(best, full) * (1 - P.recent));
  return { war: rate * exp, rate, pt: exp };
}

function project(hist, year, ageThen) {
  const last = [1, 2, 3].map(i => hist[year - i]?.p).find(Boolean), start = last && last.g && last.gs / last.g > 0.5;
  const h = part(hist, year, 'h', P.hBase, P.hReg, P.hFull), p = part(hist, year, 'p', start ? P.sBase : P.rBase, start ? P.pReg : 45, start ? P.sFull : P.rFull);
  const w = (h.pt >= 30 || !p.pt ? h.war : 0) + p.war;
  return w > 0 ? w * age(ageThen) : w;
}
// Weighted WAR alone (5/4/3), counting only seasons since the debut.
function simple(hist, year) {
  const first = Math.min(...Object.keys(hist).map(Number)); let s = 0.4, w = 2;
  W.forEach((k, i) => { const y = year - 1 - i; if (y >= first) { s += k * ((hist[y]?.h?.war || 0) + (hist[y]?.p?.war || 0)); w += k; } });
  return Math.max(0, s / w);
}
// The average of the two did best across 2025 and 2026 in backtest.js.
const forecast = (hist, year, a) => (Math.max(0, project(hist, year, a)) + simple(hist, year)) / 2;

// Seasons from MLB's stats API as { playerId: hist }.
async function history(get, years) {
  const H = new Map();
  await Promise.all(years.flatMap(y => ['hitting', 'pitching'].map(async g => {
    const k = g[0], q = t => get(`/stats?stats=${t}&group=${g}&season=${y}&sportId=1&playerPool=ALL&limit=3000`).then(r => r.stats[0].splits);
    const [season, war] = await Promise.all([q('season'), q('sabermetrics')]);
    for (const s of season) {
      if (!H.has(s.player.id)) H.set(s.player.id, {});
      const o = H.get(s.player.id), ip = +s.stat.inningsPitched || 0, c = ((o[y] ??= {})[k] ??= { pt: 0, g: 0, gs: 0, war: 0 });
      c.pt += k === 'h' ? s.stat.plateAppearances : Math.floor(ip) + (ip % 1) * 10 / 3; c.g += s.stat.gamesPlayed || 0; c.gs += s.stat.gamesStarted || 0;
    }
    for (const s of war) { const c = H.get(s.player.id)?.[y]?.[k]; if (c) c.war += s.stat.war || 0; }
  })));
  for (const o of H.values()) for (const y in o) if (o[y].h && o[y].p && o[y].h.pt < 30 && o[y].p.pt > 5) delete o[y].h; // pitchers batting
  return H;
}
module.exports = { project, simple, forecast, history };
