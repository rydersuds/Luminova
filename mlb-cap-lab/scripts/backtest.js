// How close would the projections have come? node [--use-env-proxy] scripts/backtest.js
const { project, simple, forecast, history } = require('./project.js');
const get = async u => (await fetch('https://statsapi.mlb.com/api/v1' + u)).json();
(async () => {
  const H = await history(get, [2022, 2023, 2024, 2025, 2026]);
  const war = (o, y) => (o[y]?.h?.war || 0) + (o[y]?.p?.war || 0), pt = o => (o?.h?.pt || 0) + (o?.p?.pt || 0) * 3;
  for (const y of [2025, 2026]) {
    const pool = [...H.values()].filter(o => o[y] && pt(o[y - 1]) + pt(o[y - 2]) + pt(o[y - 3]) >= 250);
    const miss = f => Math.sqrt(pool.reduce((s, o) => s + (f(o) - war(o, y)) ** 2, 0) / pool.length).toFixed(3);
    console.log(y, pool.length, 'players. Typical miss in WAR: last year repeated', miss(o => war(o, y - 1)), '| weighted', miss(o => simple(o, y)), '| playing time', miss(o => Math.max(0, project(o, y, 28))), '| used here', miss(o => forecast(o, y, 28)));
  }
})();
