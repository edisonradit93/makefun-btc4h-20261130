import { BPS } from './vendor/makefun-bars.ts';
import type { Bar, BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

type Mode = 'trend' | 'mr' | 'scalp' | '';

export interface StrategyConfig {
  fastEmaBars: number;
  slowEmaBars: number;
  trendEnterSpreadBps: number;
  trendExitSpreadBps: number;
  trendStopBps: number;
  trendTargetUsdc: bigint;
  mrLookback: number;
  mrEnterZ: number;
  mrMinVolBps: number;
  mrTakeProfitBps: number;
  mrStopBps: number;
  mrTargetUsdc: bigint;
  scalpCooldownBars: number;
  scalpMaxHoldBars: number;
  scalpTakeProfitBps: number;
  scalpStopBps: number;
  scalpWarmupBars: number;
  maxSlippageBps: number;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  fastEmaBars: 16,
  slowEmaBars: 60,
  trendEnterSpreadBps: 15,
  trendExitSpreadBps: -15,
  trendStopBps: 80,
  trendTargetUsdc: 900_000_000n,
  mrLookback: 20,
  mrEnterZ: -1.5,
  mrMinVolBps: 16,
  mrTakeProfitBps: 35,
  mrStopBps: 45,
  mrTargetUsdc: 400_000_000n,
  scalpCooldownBars: 15,
  scalpMaxHoldBars: 3,
  scalpTakeProfitBps: 18,
  scalpStopBps: 30,
  scalpWarmupBars: 18,
  maxSlippageBps: 100,
};

interface SymbolTracker {
  barsSeen: number;
  emaFast: number | null;
  emaSlow: number | null;
  closes: number[];
  entryPrice: number;
  entryBar: number;
  mode: Mode;
  lastTradeBar: number;
}

export class ScalpStrategy {
  private readonly cfg: StrategyConfig;
  private readonly trackers = new Map<string, SymbolTracker>();

  constructor(cfg: StrategyConfig = DEFAULT_CONFIG) {
    this.cfg = cfg;
  }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      fresh.add(bar.symbol);
      this.updateTracker(bar);
    }

    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    let openPositions = state.positions.size;
    let remainingCash = state.cash;

    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const tr = this.trackers.get(symbol);
      if (tr === undefined) continue;

      const latest = state.latest.get(symbol);
      if (latest === undefined) continue;
      const closePx = Number(latest.c);
      const held = state.positions.get(symbol);

      if (held !== undefined && held.qty > 0n) {
        if (this.shouldExit(tr, closePx)) {
          tr.lastTradeBar = state.seq;
          tr.mode = '';
          orders.push({
            side: 'sell',
            symbol,
            qty: held.qty,
            max_slippage_bps: this.cfg.maxSlippageBps,
          });
        }
        continue;
      }

      if (openPositions >= caps.max_open_positions) continue;
      if (remainingCash < minNotional) continue;

      const signal = this.pickEntry(tr, closePx, state.seq);
      if (signal === null) continue;

      const sized = this.sizeBuy(state, symbol, signal.targetUsdc, remainingCash, minNotional);
      if (sized === null) continue;

      tr.entryPrice = closePx;
      tr.entryBar = state.seq;
      tr.mode = signal.mode;
      tr.lastTradeBar = state.seq;
      remainingCash -= sized;
      openPositions += 1;

      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: sized,
        max_slippage_bps: this.cfg.maxSlippageBps,
      });

      if (orders.length >= caps.max_orders_per_bar) break;
    }

    return orders;
  }

  private updateTracker(bar: Bar): void {
    let tr = this.trackers.get(bar.symbol);
    if (tr === undefined) {
      tr = {
        barsSeen: 0,
        emaFast: null,
        emaSlow: null,
        closes: [],
        entryPrice: 0,
        entryBar: -1,
        mode: '',
        lastTradeBar: -999,
      };
      this.trackers.set(bar.symbol, tr);
    }

    const c = Number(bar.c);
    const kf = 2 / (this.cfg.fastEmaBars + 1);
    const ks = 2 / (this.cfg.slowEmaBars + 1);
    tr.emaFast = tr.emaFast === null ? c : tr.emaFast + kf * (c - tr.emaFast);
    tr.emaSlow = tr.emaSlow === null ? c : tr.emaSlow + ks * (c - tr.emaSlow);
    tr.closes.push(c);
    if (tr.closes.length > this.cfg.mrLookback) tr.closes.shift();
    tr.barsSeen += 1;
  }

  private shouldExit(tr: SymbolTracker, closePx: number): boolean {
    if (tr.entryPrice <= 0) return false;
    const retBps = ((closePx - tr.entryPrice) / tr.entryPrice) * 10_000;

    if (tr.mode === 'trend') {
      const spreadBps =
        tr.emaFast !== null && tr.emaSlow !== null && tr.emaSlow > 0
          ? ((tr.emaFast - tr.emaSlow) / tr.emaSlow) * 10_000
          : 0;
      return spreadBps < this.cfg.trendExitSpreadBps || retBps <= -this.cfg.trendStopBps;
    }

    if (tr.mode === 'mr') {
      return retBps >= this.cfg.mrTakeProfitBps || retBps <= -this.cfg.mrStopBps;
    }

    // Active scalp exit
    const heldBars = tr.barsSeen - 1 - tr.entryBar;
    return (
      retBps >= this.cfg.scalpTakeProfitBps ||
      retBps <= -this.cfg.scalpStopBps ||
      heldBars >= this.cfg.scalpMaxHoldBars
    );
  }

  private pickEntry(
    tr: SymbolTracker,
    closePx: number,
    seq: number,
  ): { mode: Exclude<Mode, ''>; targetUsdc: bigint } | null {
    if (tr.emaFast === null || tr.emaSlow === null || tr.emaSlow <= 0) return null;

    if (tr.barsSeen >= this.cfg.slowEmaBars) {
      const spreadBps = ((tr.emaFast - tr.emaSlow) / tr.emaSlow) * 10_000;
      if (spreadBps >= this.cfg.trendEnterSpreadBps) {
        return { mode: 'trend', targetUsdc: this.cfg.trendTargetUsdc };
      }
    }

    if (tr.closes.length >= this.cfg.mrLookback) {
      const n = tr.closes.length;
      const mean = tr.closes.reduce((a, b) => a + b, 0) / n;
      const variance = tr.closes.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
      const std = Math.sqrt(variance);
      const volBps = mean > 0 ? (std / mean) * 10_000 : 0;
      const z = std > 0 ? (closePx - mean) / std : 0;
      if (z <= this.cfg.mrEnterZ && volBps >= this.cfg.mrMinVolBps) {
        return { mode: 'mr', targetUsdc: this.cfg.mrTargetUsdc };
      }
    }

    const idleBars = seq - tr.lastTradeBar;
    if (
      tr.barsSeen >= this.cfg.scalpWarmupBars &&
      idleBars >= this.cfg.scalpCooldownBars &&
      (closePx <= tr.emaFast || idleBars >= this.cfg.scalpCooldownBars + 2)
    ) {
      return { mode: 'scalp', targetUsdc: 100_000_000n };
    }

    return null;
  }

  private sizeBuy(
    state: BarsState,
    symbol: string,
    targetUsdc: bigint,
    remainingCash: bigint,
    minNotional: bigint,
  ): bigint | null {
    const weightRoom = state.weightRoom(symbol);
    let amount = targetUsdc;
    if (amount > remainingCash) amount = remainingCash;
    if (amount > weightRoom) amount = weightRoom;

    const maxByWeight = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
    if (amount > maxByWeight) amount = maxByWeight;

    // Cap single-fill pool impact at 20 bps when pool depth is shallow, keeping >= minNotional.
    const impact = state.impactBps(symbol, amount);
    if (impact !== null && impact > 20n) {
      const scaled = (amount * 20n) / impact;
      amount = scaled > minNotional ? scaled : minNotional;
    }

    if (amount < minNotional) return null;
    return amount;
  }
}
