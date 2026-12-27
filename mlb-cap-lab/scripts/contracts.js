// Reads RosterResource payroll pages (FanGraphs) and writes contracts.csv and adjustments.csv.
//   node --use-env-proxy scripts/contracts.js [folder with already-downloaded <team>.html pages]
const fs = require('fs'), path = require('path');
const NEXT = 2027, dir = path.join(__dirname, '..'), cache = process.argv[2];
const SLUGS = { LAA: 'angels', BAL: 'orioles', BOS: 'red-sox', CWS: 'white-sox', CLE: 'guardians', DET: 'tigers', KC: 'royals', MIN: 'twins', NYY: 'yankees', ATH: 'athletics', SEA: 'mariners', TB: 'rays', TEX: 'rangers', TOR: 'blue-jays', AZ: 'diamondbacks', ATL: 'braves', CHC: 'cubs', CIN: 'reds', COL: 'rockies', MIA: 'marlins', HOU: 'astros', LAD: 'dodgers', MIL: 'brewers', WSH: 'nationals', NYM: 'mets', PHI: 'phillies', PIT: 'pirates', STL: 'cardinals', SD: 'padres', SF: 'giants' };
const m = n => Math.round(n / 1e4) / 100, q = s => String(s ?? '').replace(/[,\n]/g, ' ');

(async () => {
  const out = [], adj = [], check = {};
  for (const [abbr, slug] of Object.entries(SLUGS)) {
    const page = cache ? fs.readFileSync(path.join(cache, slug + '.html'), 'utf8')
      : await (await fetch(`https://www.fangraphs.com/roster-resource/payroll/${slug}`)).text();
    const data = JSON.parse(page.match(/__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)[1]).props.pageProps.dehydratedState.queries[0].state.data;
    const sum = data.dataOverall.find(o => o.Season === NEXT);
    check[abbr] = m(sum.estLuxuryTaxPayroll);
    if (sum.TotalReachedIncentives) adj.push([abbr, NEXT, m(sum.TotalReachedIncentives), 'Incentives'].join(','));
    for (const c of data.dataContract) {
      const s = c.contractSummary, years = c.contractYears.filter(y => y.Season >= NEXT).sort((a, b) => a.Season - b.Season)
        .filter((y, _, all) => !(/^FREE AGENT/.test(y.Type) && all.some(z => z.Season === y.Season && !/^FREE AGENT/.test(z.Type)))); // a pending option lists both outcomes
      const hits = []; let signed = 0, end = 0, arb = 0, out1 = 0, proj = 0;
      for (const y of years) {
        const t = y.Type || '';
        if (/^FREE AGENT/.test(t)) break;
        if (/^(CLUB|MUTUAL|VESTING)/.test(t) && y.Status !== 'EXERCISED') break; // team options are not counted
        if (/^(PLAYER OPTION|OPT OUT)/.test(t) && !out1) out1 = y.Season - 1;
        const n = t.match(/^ARB (\d)/);
        if (n && !arb) arb = y.Season - (+n[1] - 1);
        if (/^ARB/.test(t)) { if (y.Season === NEXT) proj = y.ArbSalaryProjection || y.AAV || 0; }
        else if (!/^PRE-?ARB/i.test(t) && y.AAV) { signed = y.Season; hits[y.Season - NEXT] = m(y.AAV); }
        end = y.Season;
      }
      if (!end) continue;
      const vary = new Set(hits.filter(Boolean)).size > 1;
      out.push([s.MLBAMID, abbr, q(s.playerName), signed ? 's' : proj || arb && arb <= NEXT ? 'a' : 'p', signed ? hits.find(Boolean) : m(proj), signed, end, arb, out1, vary ? Array.from(hits, h => h || 0).join('|') : '', s.payrollType === 'not40man' ? 1 : 0].join(','));
    }
    for (const x of data.dataOtherPaymentsLuxuryTax) if (x.Season >= NEXT) adj.push([abbr, x.Season, m(x.PaymentAmount), q(x.PaymentDescription)].join(','));
  }
  fs.writeFileSync(path.join(dir, 'contracts.csv'), 'id,team,player,kind,aav,signed,end,arb,out,yearly,off40\n' + out.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'adjustments.csv'), 'team,season,amount,note\n' + adj.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'test', 'published-2027.json'), JSON.stringify(check, null, 1) + '\n');
  console.log(`${out.length} contracts, ${adj.length} adjustments`);
})().catch(e => { console.error(e); process.exit(1); });
