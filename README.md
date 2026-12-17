# Polar Night SOL Hourly Bot

[![make.fun · u-gentle-badger-68-polar-night-sol-c2a96242](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/YTXOXTY/polar-night-sol-hourly-bot/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/YTXOXTY/polar-night-sol-hourly-bot/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)

Long-only bot for the 72-hour forward Solana hourly bars window
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), scored on net PnL
against the house equal-weight buy-and-hold baseline, which an entry
must beat to take a paid place.

## Method

- **Slightly high-beta base weights**: FARTCOIN/POPCAT 16%, WIF/RAY
  15.5%, SOL/JITOSOL 13%, WETH 11%. Concentration raises the PnL
  variance that ranking among qualifiers rewards; holding all seven
  keeps the chance of beating buy-and-hold up when idiosyncratic
  moves dominate. More concentrated variants (top-4/5 only) scored
  higher on the raw dev paths but lost that edge under noise
  perturbation, so they were rejected.
- **Volatility-scaled exposure**: 98% exposure scaled by
  `clip(0.0055 / mean 24h hourly vol, 0.3, 1)`. Calm tape stays
  nearly fully invested (needed to beat buy-and-hold in an up
  window); violent tape cuts exposure toward 30–50%, which is where
  most of the down-window margin over buy-and-hold came from.
  Trend-based exposure cuts tested worse — they sell the rebound.
- **Sliced execution**: at most $250 bought / $375 sold per symbol
  per bar. Pool impact grows with trade size, so building over
  roughly six bars is a structural cost saving versus the baseline's
  one-shot ~$1.4k slices.
- **Low churn**: targets recompute every bar behind a 3.5%-of-equity
  band (0.8% while the book is building), so after entry the bot
  mostly holds instead of paying fees and impact to chase hourly
  noise. Momentum/mean-reversion tilts and frequent rebalancing all
  tested worse after costs.
- **Tournament-aware late game**: from bar 48 the bot tracks a
  buy-and-hold proxy portfolio. Ahead of it by more than 1.5% of
  capital, exposure caps at 15% to protect the qualification
  margin. Locking on any lead tested badly (buy-and-hold overtakes
  a parked book in up windows); gambling rotations when behind
  tested no better than holding. No new buys from bar 68.

## Validation

About 330 parameter variants were replayed with a local simulator of
the harness fill model (next-open fills, 10 bps fee, 5 bps slippage,
constant-product pool impact) over rolling 72h windows of the dev
data, a sign-mirrored copy, return-scaled regimes between the two,
noise-perturbed paths, 2x fees, and a warm-up-history variant. The
chosen configuration beat buy-and-hold in about 61% of rolling dev
windows and 61% of mirrored windows, with max drawdown about 8% in
72h windows — well inside the 25% guardrail — and roughly 40–47
trades per window, above the 8-trade minimum. Deterministic: no
clock, randomness, or environment reads; repeated local grading
produces identical action logs.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript).
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim.
