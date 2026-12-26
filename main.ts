// Solana 1H Bar Paper bot: regime-gated cross-sectional momentum.
//
// Idea, in plain words: every few hourly bars, rank the seven assets by
// risk-adjusted momentum (recent returns divided by recent volatility),
// hold only the strongest few, and scale total exposure by how healthy
// the broad market looks. In a falling tape the bot mostly sits in cash
// (which alone beats buy-and-hold there); in a rising tape it leans in.
// A trailing exit cuts any holding whose trend breaks, so one bad pick
// cannot drag the whole window. Deterministic: no clock, no randomness,
// decisions only from bars the harness has already shown.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const WARMUP = 26;          // bars of history before the first decision
const REBALANCE_EVERY = 6;  // bars between target recomputations
const HOLD_N = 3;           // strongest assets held at once
const MAX_WEIGHT = 0.235;   // per-asset cap, safely under the 25% house cap
const MIN_TRADE_USDC = 60;  // ignore dust rebalances (fee drag)
const STOP_LOSS = -0.045;   // exit a holding down this much from its cost
const SLIPPAGE_BPS = 250;   // generous bound; pools here are deep vs our size

const history = new Map<string, number[]>(); // symbol -> closes (float, own scale)
let targets = new Map<string, number>();     // symbol -> target weight of equity
let lastRebalance = -100;

function closes(sym: string): number[] {
  return history.get(sym) ?? [];
}

/** Log return over the last `n` bars, or null without enough history. */
function ret(sym: string, n: number): number | null {
  const c = closes(sym);
  if (c.length <= n) return null;
  return Math.log(c[c.length - 1]! / c[c.length - 1 - n]!);
}

/** Hourly log-return volatility over the last `n` bars. */
function vol(sym: string, n: number): number {
  const c = closes(sym);
  const rs: number[] = [];
  for (let i = Math.max(1, c.length - n); i < c.length; i++) {
    rs.push(Math.log(c[i]! / c[i - 1]!));
  }
  if (rs.length < 4) return 0.01;
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  const varr = rs.reduce((a, b) => a + (b - mean) ** 2, 0) / rs.length;
  return Math.max(Math.sqrt(varr), 0.0015);
}

/** Exponential moving average of the last `n` closes. */
function ema(sym: string, n: number): number | null {
  const c = closes(sym);
  if (c.length < n) return null;
  const k = 2 / (n + 1);
  let e = c[c.length - n]!;
  for (let i = c.length - n + 1; i < c.length; i++) e = c[i]! * k + e * (1 - k);
  return e;
}

/**
 * Risk-adjusted momentum score: blended 6h/12h/24h returns, each scaled
 * by volatility so a calm grinder outranks a jumpy coin with the same raw
 * move. Positive means the asset is actually trending up.
 */
function score(sym: string): number | null {
  const r6 = ret(sym, 6);
  const r12 = ret(sym, 12);
  const r24 = ret(sym, 24);
  if (r6 === null || r12 === null || r24 === null) return null;
  const v = vol(sym, 24);
  return (0.25 * r6 + 0.45 * r12 + 0.3 * r24) / (v * Math.sqrt(12));
}

/**
 * Market regime in [0, 1]: how much of the universe is trending up.
 * Median 24h return plus the share of assets above their 24h EMA.
 */
function regime(symbols: string[]): number {
  const r24s: number[] = [];
  let above = 0;
  let counted = 0;
  for (const sym of symbols) {
    const r = ret(sym, 24);
    const e = ema(sym, 24);
    const c = closes(sym);
    if (r !== null) r24s.push(r);
    if (e !== null && c.length > 0) {
      counted++;
      if (c[c.length - 1]! > e) above++;
    }
  }
  if (r24s.length === 0 || counted === 0) return 0.3;
  r24s.sort((a, b) => a - b);
  const median = r24s[Math.floor(r24s.length / 2)]!;
  const breadth = above / counted;
  // Median 24h move of +3% or better is a full-on uptrend; -3% is a washout.
  const trendPart = Math.min(1, Math.max(0, (median + 0.03) / 0.06));
  return 0.55 * trendPart + 0.45 * breadth;
}

/** Total exposure for a regime reading: mostly cash when the tape falls. */
function exposure(reg: number): number {
  if (reg < 0.25) return 0.08;
  if (reg < 0.45) return 0.28;
  if (reg < 0.65) return 0.55;
  return 0.88;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const arr = history.get(bar.symbol) ?? [];
      arr.push(Number(BigInt(bar.c)));
      history.set(bar.symbol, arr);
    }
    if (state.warmingUp) return [];
    const symbols = [...state.symbols.keys()];
    const equityUsdc = Number(state.equity) / 1e6;
    const cashUsdc = Number(state.cash) / 1e6;
    if (batch.seq < WARMUP || equityUsdc <= 0) return [];

    // Recompute targets on schedule; between rebalances we only top up
    // toward the standing targets (sell proceeds land a bar later).
    if (batch.seq - lastRebalance >= REBALANCE_EVERY) {
      lastRebalance = batch.seq;
      const reg = regime(symbols);
      const ranked = symbols
        .map((sym) => ({ sym, s: score(sym) }))
        .filter((x): x is { sym: string; s: number } => x.s !== null && x.s > 0.35)
        .sort((a, b) => b.s - a.s)
        .slice(0, HOLD_N);
      const total = exposure(reg);
      const next = new Map<string, number>();
      if (ranked.length > 0) {
        // Weight by score, tilted toward calmer assets.
        const raw = ranked.map((x) => x.s / vol(x.sym, 24));
        const sum = raw.reduce((a, b) => a + b, 0);
        ranked.forEach((x, i) => {
          next.set(x.sym, Math.min(MAX_WEIGHT, (total * raw[i]!) / sum));
        });
      }
      targets = next;
    }

    const orders: OrderInput[] = [];

    // Exits and trims first: anything held that is no longer a target,
    // is overweight, broke its trend, or hit the stop-loss.
    for (const [sym, pos] of state.positions) {
      const valueUsdc = Number(state.value(sym, pos.qty)) / 1e6;
      const weight = valueUsdc / equityUsdc;
      const target = targets.get(sym) ?? 0;
      const costUsdc = Number(pos.cost) / 1e6;
      const pnl = costUsdc > 0 ? valueUsdc / costUsdc - 1 : 0;
      const e12 = ema(sym, 12);
      const c = closes(sym);
      const trendBroken =
        e12 !== null && c.length > 0 && c[c.length - 1]! < e12 * 0.985 && (score(sym) ?? 0) < 0;
      let sellFrac = 0;
      if (target === 0 || pnl <= STOP_LOSS || trendBroken) sellFrac = 1;
      else if (weight > target + 0.045) sellFrac = (weight - target) / weight;
      if (sellFrac > 0 && valueUsdc * sellFrac >= MIN_TRADE_USDC) {
        const qty = sellFrac >= 0.999 ? pos.qty : (pos.qty * BigInt(Math.floor(sellFrac * 10000))) / 10000n;
        if (qty > 0n) {
          orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: SLIPPAGE_BPS });
          if (sellFrac >= 0.999) targets.delete(sym);
        }
      }
    }

    // Buys with cash on hand only (a sell this bar cannot fund a buy).
    let spendable = cashUsdc * 0.995;
    for (const [sym, target] of targets) {
      if (spendable < MIN_TRADE_USDC) break;
      const held = state.positions.get(sym);
      const heldUsdc = held ? Number(state.value(sym, held.qty)) / 1e6 : 0;
      const want = target * equityUsdc - heldUsdc;
      if (want < MIN_TRADE_USDC) continue;
      const roomUsdc = Number(state.weightRoom(sym)) / 1e6;
      const spend = Math.min(want, spendable, roomUsdc * 0.99);
      if (spend < MIN_TRADE_USDC) continue;
      orders.push({
        side: 'buy',
        symbol: sym,
        notional_quote_units: BigInt(Math.floor(spend * 1e6)),
        max_slippage_bps: SLIPPAGE_BPS,
      });
      spendable -= spend;
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
