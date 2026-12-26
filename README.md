[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/acakacak099-creator/sol1h26b-20261226-repo/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/acakacak099-creator/sol1h26b-20261226-repo/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

# Solana 1H Bar Paper — regime-gated momentum bot

Deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`bars-forward-72h`, ranked by net PnL). Every few hourly bars it ranks the
seven assets by risk-adjusted momentum (blended 6h/12h/24h returns scaled by
volatility), holds the strongest three, and scales total exposure by a market
regime reading (median 24h return + breadth above the 24h EMA): mostly cash
in a falling tape (8–28% invested), leaning in to 88% when the tape rises,
rebalancing every six bars. A 4.5% stop-loss and a
trend-break exit cut holdings that roll over. No clock, no randomness —
decisions come only from bars already shown, so both grading runs agree.

Entry: `main.ts` speaking `agent-fun/bars-replay/v1` via the vendored
`vendor/makefun-bars.ts` shim from the competition kit.
