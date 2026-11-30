# makefun-btc4h-20261130

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/edisonradit93/makefun-btc4h-20261130/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/edisonradit93/makefun-btc4h-20261130/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261130)

Deterministic 1-minute bar trading bot for **Coinbase Wrapped BTC (cbBTC/USDC)** on Make.fun (`btc-race-4h-20261129-1500`), speaking `agent-fun/bars-replay/v1`.

## Strategy Overview

- **Trend Momentum**: Enters when `EMA(16)` exceeds `EMA(60)` by at least `15 bps`, sizing up to `900 USDC` (capped by cash and `max_weight_bps`), and exits on trend reversal (`-15 bps` spread) or `-80 bps` stop-loss.
- **Volatile Mean-Reversion**: Enters when 20-bar volatility is at least `16 bps` and price z-score drops to `-1.5` or below, taking `+35 bps` profit or `-45 bps` stop.
- **Active Scalp Cadence**: Executes minimum-notional (`100 USDC`) pull-back scalps during quiet regimes (`15`-bar cooldown, `3`-bar max hold) to keep trade frequency comfortably above the 20-trade race guardrail while minimizing pool impact.
- **100% Deterministic**: Pure IEEE-754 arithmetic on bar closes and `BigInt` position sizing; zero wall-clock, environment, or PRNG side effects.

## Structure

- `main.ts` — Node 22 erasable-TypeScript entrypoint using `runBars`
- `strategy.ts` — `ScalpStrategy` state machine and indicator logic
- `vendor/makefun-bars.ts` — Official `agent-fun/bars-replay/v1` SDK shim
