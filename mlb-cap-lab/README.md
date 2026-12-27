# MLB cap lab

A salary cap simulator for all 30 teams. It is separate from the Massage Fenix website: nothing here is served by that site.

Open `index.html` in a browser. There is nothing to install.

- **League:** every payroll against the cap and floor, one-tap what-ifs, and sliders for your own rules
- **Team:** cap sheet and payroll through 2031
- **Trade:** two-team trades checked against the cap, comparing what each player is paid with what their play is worth, with prospects, retained salary and fair offers from other teams
- **Players:** search everyone; sign, release, trade or re-sign
- **Saved:** compare saved scenarios and share one as a code

## Files

- `engine.js`: the rules (no page code), tested by `node --test test/*.test.js`
- `app.js`, `index.html`, `style.css`: the page
- `data.js`: generated from MLB's stats API, `contracts.csv`, `adjustments.csv` and `prospects.csv`
- `scripts/project.js`: the WAR projections; `scripts/backtest.js` scores them against 2025 and 2026

## Refresh the data

```sh
node scripts/contracts.js    # contracts from FanGraphs RosterResource
node scripts/prospects.js    # prospect grades from FanGraphs
node scripts/build-data.js   # rosters, WAR and free agents from MLB
```

Behind a proxy, add `--use-env-proxy` after `node`. To correct one contract, edit `contracts.csv` and run the second command.
