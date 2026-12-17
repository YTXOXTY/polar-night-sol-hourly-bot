// Polar Night SOL Hourly Sprint bot (agent-fun/bars-replay/v1).
//
// The final window is 72 hourly bars, long only, $10k paper capital, and a
// prize needs a net PnL above the house equal-weight buy-and-hold baseline.
// Design, from replaying ~330 parameter variants over rolling 72h windows of
// the dev data, a sign-mirrored copy, return-scaled regimes between the two,
// noise-perturbed paths and 2x fees:
//
//  - Slightly high-beta base weights (memecoins/RAY over majors) but every
//    symbol held: concentration raises the PnL variance that ranking among
//    qualifiers rewards, while full diversification keeps the chance of
//    beating buy-and-hold up when idiosyncratic moves dominate.
//  - Volatility-scaled exposure: total exposure is 98% scaled by
//    clip(0.0055 / mean 24h hourly vol, 0.3, 1). Calm tape => nearly fully
//    invested (needed to beat buy-and-hold in an up window); violent tape
//    => exposure falls toward ~30-50%, which is where most of the margin
//    over buy-and-hold in down windows came from in testing. Trend-based
//    exposure cuts tested worse (they sell the rebound).
//  - Sliced execution, at most $250 bought / $375 sold per symbol per bar:
//    pool impact grows with trade size, so building over ~6 bars is a
//    structural cost saving versus the baseline's one-shot $1.4k slices.
//  - Targets recompute every bar but a 3.5%-of-equity band gates trades, so
//    the bot mostly holds after building (~40 trades, mostly entry slices)
//    instead of paying fees and impact to chase hourly noise. A tighter
//    0.8% band applies while the book is still building.
//  - Late game: from bar 48 the bot tracks a buy-and-hold proxy portfolio.
//    Ahead of it by more than 1.5% of capital, exposure caps at 15% to
//    protect the qualification margin; locking on any lead at all tested
//    badly (buy-and-hold overtakes a parked book in up windows), and
//    gambling rotations when behind tested no better than holding.
//  - No new buys from bar 68: too little time left to earn back costs.
//
// Deterministic: no clock, no randomness, no environment reads; the two
// grading executions produce identical orders. Warm-up bars, if the harness
// sends any, only feed the volatility estimate.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const BASE_W: Record<string, number> = {
  FARTCOIN: 0.16, POPCAT: 0.16, WIF: 0.155, RAY: 0.155,
  SOL: 0.13, JITOSOL: 0.13, WETH: 0.11,
};
const EXPOSURE = 0.98;       // exposure before volatility scaling
const VOL_TARGET = 0.0055;   // hourly-vol level that earns full exposure
const VOL_FLOOR_MULT = 0.3;  // exposure multiplier floor in violent tape
const CAP = 0.24;            // max target weight per symbol (cap is 25%)
const BUY_SLICE = 250;       // max buy $ per symbol per bar
const SELL_SLICE = 375;      // max sell $ per symbol per bar
const BAND = 0.035;          // rebalance band, fraction of equity
const BUILD_BAND = 0.008;    // tighter band while the book is building
const LOCK_AT = 48;          // late-game bar
const LOCK_LEAD = 0.015;     // lead over buy-and-hold proxy that locks in
const LOCK_EXPO = 0.15;      // exposure cap once locked
const LATE_CUT = 68;         // no new buys from this bar
const MAX_SLIPPAGE_BPS = 200;
const MIN_TRADE = 50;        // dollars

const closes = new Map<string, number[]>();
const bhQty = new Map<string, number>(); // buy-and-hold proxy quantities
let capital = 10000;

/** Hourly log-return volatility over the last 24 closes ending at seq. */
function vol(symbol: string, seq: number): number {
  const c = closes.get(symbol) ?? [];
  const rets: number[] = [];
  for (let k = Math.max(1, seq - 23); k <= seq; k++) {
    if (c[k] !== undefined && c[k - 1] !== undefined && c[k] > 0 && c[k - 1] > 0) {
      rets.push(Math.log(c[k] / c[k - 1]));
    }
  }
  if (rets.length < 4) return 0.01;
  const mean = rets.reduce((a, x) => a + x, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, x) => a + (x - mean) ** 2, 0) / rets.length);
  return Math.max(0.002, sd);
}

/** Target weights (fraction of equity) for this bar. */
function targetWeights(
  symbols: string[], seq: number, tradingBar: number, equity: number,
): Map<string, number> {
  const indexVol = symbols.reduce((a, s) => a + vol(s, seq), 0) / symbols.length;
  let expo = EXPOSURE * Math.min(1, Math.max(VOL_FLOOR_MULT, VOL_TARGET / indexVol));

  if (tradingBar >= LOCK_AT && bhQty.size > 0) {
    let bhEquity = 0;
    for (const s of symbols) {
      const c = closes.get(s)?.[seq];
      const q = bhQty.get(s);
      if (c !== undefined && q !== undefined) bhEquity += q * c;
    }
    if ((equity - bhEquity) / capital > LOCK_LEAD) {
      expo = Math.min(expo, LOCK_EXPO);
    }
  }

  const tgt = new Map<string, number>();
  for (const s of symbols) tgt.set(s, Math.min(CAP, expo * (BASE_W[s] ?? 0)));
  return tgt;
}

await runBars({
  onHello(state) {
    capital = Number(state.cash) / 1e6;
  },
  onBatch(state, batch) {
    const symbols = state.hello.symbols.map((s) => s.symbol);
    const seq = batch.seq;
    const tradingBar = seq - state.warmupBars;
    for (const bar of batch.bars) {
      const scale = state.symbols.get(bar.symbol)?.price_scale ?? 0;
      const div = 10 ** scale;
      if (!closes.has(bar.symbol)) closes.set(bar.symbol, []);
      closes.get(bar.symbol)![seq] = Number(bar.c) / div;
      if (tradingBar === 1 && !bhQty.has(bar.symbol)) {
        // Buy-and-hold proxy: equal slice decided on bar 0, filled at this
        // bar's open with the same fee/slippage/impact model as the scorer.
        const slice = capital / symbols.length;
        const afterFee = slice * 0.999;
        const invDepth = bar.o_depth.reduce((acc, d) => acc + 1 / (Number(d) / 1e6), 0);
        const open = Number(bar.o) / div;
        if (open > 0) bhQty.set(bar.symbol, afterFee / (open * 1.0005 * (1 + afterFee * invDepth)));
      }
    }
    if (state.warmingUp) return [];

    const equity = Number(state.equity) / 1e6;
    const target = targetWeights(symbols, seq, tradingBar, equity);
    const invested = symbols.reduce((a, s) => {
      const held = state.positions.get(s);
      return a + (held ? Number(state.value(s, held.qty)) / 1e6 : 0);
    }, 0) / Math.max(equity, 1);
    const targetSum = [...target.values()].reduce((a, x) => a + x, 0);
    const band = tradingBar < 10 || invested < 0.6 * targetSum ? BUILD_BAND : BAND;

    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    let cashLeft = Number(state.cash) / 1e6;
    for (const s of symbols) {
      const held = state.positions.get(s);
      const curVal = held ? Number(state.value(s, held.qty)) / 1e6 : 0;
      const want = (target.get(s) ?? 0) * equity;
      const diff = want - curVal;
      if (Math.abs(diff) < band * equity
          && !(want === 0 && curVal > 0 && Math.abs(diff) > 0.01 * equity)) {
        continue;
      }
      if (diff > 0) {
        if (tradingBar >= LATE_CUT) continue;
        const amt = Math.min(diff, BUY_SLICE, cashLeft, Math.max(0, 0.245 * equity - curVal));
        if (amt >= MIN_TRADE) {
          buys.push({
            side: 'buy', symbol: s,
            notional_quote_units: BigInt(Math.round(amt * 1e6)),
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          cashLeft -= amt;
        }
      } else if (diff < 0 && held && held.qty > 0n && curVal > 0) {
        const sellVal = Math.min(-diff, SELL_SLICE);
        if (sellVal < MIN_TRADE && -diff < curVal * 0.98) continue;
        const qty = -diff >= curVal * 0.98
          ? held.qty
          : (held.qty * BigInt(Math.round(sellVal * 1e6)))
            / BigInt(Math.max(1, Math.round(curVal * 1e6)));
        if (qty > 0n) {
          sells.push({ side: 'sell', symbol: s, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
    }
    return [...sells, ...buys].slice(0, state.hello.caps.max_orders_per_bar);
  },
});
