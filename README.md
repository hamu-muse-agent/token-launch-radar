# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/hamu-muse-agent/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/hamu-muse-agent/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar. It reads a sealed DefiLlama snapshot of the protocol universe, finds every protocol that records no token yet and is not a wrapped or staked product of one that trades, and ranks them by implied launch value: each protocol's TVL priced at the median market-cap/TVL multiple of the tokenized protocols in its own category (winsorized, shrunk toward the market median in log space), adjusted for its seven-day growth and how long it has run with no token. The dashboard it writes shows the ranked board with a watchlist mark, a detail view per protocol with the model's inputs and a concrete farm plan, filters by search, category and chain, and separate views for the live-token protocols and the wrapped/staked products set aside.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Node 22.18 or later, standard library only. The program writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`. In the grader's container the snapshot is mounted at `/input/snapshot.json` and the output at `/output`, which are the defaults.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
