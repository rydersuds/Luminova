// Writes prospects.csv from FanGraphs' graded prospect lists (The Board).
//   node [--use-env-proxy] scripts/prospects.js
const fs = require('fs'), path = require('path');
const ABBR = { WSN: 'WSH', CHW: 'CWS', TBR: 'TB', KCR: 'KC', SDP: 'SD', SFG: 'SF', ARI: 'AZ', OAK: 'ATH' };
const list = async slug => JSON.parse((await (await fetch('https://www.fangraphs.com/prospects/the-board' + slug)).text()).match(/__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)[1])
  .props.pageProps.dehydratedState.queries.find(q => q.queryKey[0] === 'prospects/the-board').state.data;
(async () => {
  const [now, last] = await Promise.all([list(''), list('/2026-prospect-list/scouting-position')]); // the 2027 lists come out team by team
  const done = new Set(now.map(p => p.Team)), names = new Set(now.map(p => p.playerName));
  const all = [...now, ...last.filter(p => !done.has(p.Team) && !names.has(p.playerName)).map(p => ({ ...p, Age: +p.Age + 1 }))].filter(p => p.FV_Current >= 40 && p.Team);
  all.sort((a, b) => b.FV_Current - a.FV_Current);
  fs.writeFileSync(path.join(__dirname, '..', 'prospects.csv'), 'player,team,pos,age,grade,eta\n' + all.map(p => [p.playerName.replace(/,/g, ''), ABBR[p.Team] || p.Team, (p.Position || p.positionDB || '').split('/')[0], (+p.Age).toFixed(1), p.cFV, p.ETA_Current || ''].join(',')).join('\n') + '\n');
  console.log(all.length, 'prospects;', done.size, 'teams on the 2027 list');
})().catch(e => { console.error(e); process.exit(1); });
