// Second-wave confirmation scalper for pumpfun-replay/v2 (paper SOL only).
//
// Idea: most fresh pump.fun curves die within minutes, and buying the very
// first prints pays the creator's exit. This bot instead waits for a second
// wave: a young curve that already holds real SOL, keeps printing mostly
// buys from several distinct wallets, and is rising without having gone
// parabolic. It buys once per coin (full size cap, bounded), then leaves on
// a take-profit, a trailing give-back, a hard stop, a momentum flip, or a
// time stop -- whichever comes first. Everything is deterministic: no
// clock, no randomness, ties broken by mint address.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;

// --- entry filters -----------------------------------------------------------
const MIN_REAL_SOL = 2.0; // real quote reserve; also makes the 1% cap >= 0.02 SOL
const MAX_REAL_SOL = 60.0; // near graduation the easy multiple is gone
const MIN_AGE_SLOTS = 75; // ~30s: skip the create-block snipe frenzy
const MAX_AGE_SLOTS = 6_000; // ~40min: a sprint, not a hold
const MIN_TRADES = 10;
const RECENT_SLOTS = 300; // ~2min confirmation window
const MIN_RECENT_BUY_SOL = 0.8;
const MIN_RECENT_BUYS = 5;
const MIN_RECENT_BUYERS = 4;
const MIN_BUY_SHARE = 0.68; // buy volume / all volume in the window
const MIN_MOMENTUM = 0.08; // price vs ~RECENT_SLOTS ago
const MAX_MOMENTUM = 1.2; // already parabolic: the exit liquidity is us
const MAX_FROM_LAUNCH = 4.0; // price vs launch price
const MAX_PULLBACK = 0.15; // current price vs recent peak
const MAX_SINGLE_BUY_SHARE = 0.6; // one wallet faking the wave
const ACTIVE_WITHIN_SLOTS = 25;

// --- sizing ------------------------------------------------------------------
const MIN_STAKE = 25_000_000n; // 0.025 SOL, above the 0.01 SOL round-trip bar
const MAX_STAKE = 300_000_000n; // 0.30 SOL of the 10 SOL paper stack
const MAX_BUYS_PER_BATCH = 3;
const BUY_SLIPPAGE_BPS = 3_000;
const SELL_SLIPPAGE_BPS = 10_000; // an exit that must happen, happens

// --- exits -------------------------------------------------------------------
const TAKE_PROFIT = 1.25; // net-of-fees value / cost
const TRAIL_ARM = 1.12;
const TRAIL_GIVEBACK = 0.92; // sell when value falls to 92% of its peak ratio
const STOP_LOSS = 0.88;
const TIME_STOP_SLOTS = 1_500; // ~10min without a real gain: recycle the slot
const TIME_STOP_RATIO = 1.08;
const MAX_HOLD_SLOTS = 4_500; // ~30min hard cap
const DEAD_SLOTS = 600; // no trades at all and underwater: leave

interface TradeMark {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
}
interface PriceMark {
  slot: number;
  price: number;
}
interface Coin {
  creator: string | null;
  creatorSold: boolean;
  trades: TradeMark[];
  prices: PriceMark[];
  launchPrice: number | null;
  lastTradeSlot: number;
  attempts: number;
}
interface Held {
  entrySlot: number;
  peakRatio: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const boughtOnce = new Set<string>();
let firstSlot = -1;
let distinctBought = 0;

function coin(mint: string): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = { creator: null, creatorSold: false, trades: [], prices: [], launchPrice: null, lastTradeSlot: -1, attempts: 0 };
    coins.set(mint, c);
  }
  return c;
}

function priceOf(vQuote: bigint, vToken: bigint): number {
  return vToken === 0n ? 0 : Number(vQuote) / Number(vToken);
}

/** Estimated net SOL from selling `tokens` into the curve now, fees included. */
function sellValue(state: BotState, mint: string, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (curve === undefined || tokens === 0n) return 0;
  const gross = (Number(curve.virtual_quote_reserves) * Number(tokens)) /
    (Number(curve.virtual_token_reserves) + Number(tokens));
  return gross * 0.9875 - Number(state.txFeeLamports()); // 95+30 bps curve fees, then tx
}

export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (firstSlot < 0) firstSlot = slot;
  const elapsed = slot - firstSlot;

  // --- fold this batch's events into per-coin stats -------------------------
  const tradedNow = new Set<string>();
  for (const e of batch.events) {
    const c = coin(e.mint);
    if (e.event === 'CreateEvent') {
      c.creator = e.creator;
      c.launchPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
    } else if (e.event === 'TradeEvent') {
      tradedNow.add(e.mint);
      c.lastTradeSlot = e.slot;
      if (c.creator !== null && e.user === c.creator && !e.is_buy) c.creatorSold = true;
      c.trades.push({ slot: e.slot, isBuy: e.is_buy, sol: Number(BigInt(e.quote_amount)) / 1e9, user: e.user });
      c.prices.push({ slot: e.slot, price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)) });
      if (c.launchPrice === null && c.prices.length === 1) c.launchPrice = c.prices[0].price;
    }
  }
  // Prune stale rings (and dead coins) so a 6h window stays cheap.
  if (batch.seq % 512 === 0) {
    for (const [mint, c] of coins) {
      const cut = slot - 1_500;
      while (c.trades.length > 0 && c.trades[0].slot < cut) c.trades.shift();
      while (c.prices.length > 0 && c.prices[0].slot < cut) c.prices.shift();
      if (!held.has(mint) && !state.positions.has(mint) && slot - c.lastTradeSlot > 20_000 && c.lastTradeSlot >= 0) {
        coins.delete(mint);
      }
    }
  }

  // --- fills: learn entries/exits -------------------------------------------
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    if (f.side === 'buy') {
      if (!held.has(f.mint)) held.set(f.mint, { entrySlot: f.slot, peakRatio: 1 });
      if (!boughtOnce.has(f.mint)) {
        boughtOnce.add(f.mint);
        distinctBought += 1;
      }
    } else if (!f.client_id.startsWith('_')) {
      held.delete(f.mint);
    }
  }
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }

  const orders: OrderInput[] = [];
  const maxOrders = state.hello.caps.max_orders_per_batch;
  const pendingMints = new Set<string>();
  for (const p of state.pending.values()) pendingMints.add(p.order.mint);

  // --- exits first: free the slot before looking for the next coin ----------
  for (const [mint, pos] of state.positions) {
    if (orders.length >= maxOrders) break;
    if (pendingMints.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const meta = held.get(mint) ?? { entrySlot: slot, peakRatio: 1 };
    held.set(mint, meta);
    const cost = Number(pos.cost_lamports);
    const ratio = cost > 0 ? sellValue(state, mint, pos.token_amount) / cost : 1;
    if (ratio > meta.peakRatio) meta.peakRatio = ratio;
    const age = slot - meta.entrySlot;
    const c = coins.get(mint);
    let sellPressure = false;
    if (c !== undefined) {
      let buyVol = 0;
      let sellVol = 0;
      for (const t of c.trades) {
        if (t.slot < slot - 150) continue;
        if (t.isBuy) buyVol += t.sol;
        else sellVol += t.sol;
      }
      sellPressure = sellVol > 0.3 && sellVol > 2 * buyVol;
    }
    const exit =
      ratio >= TAKE_PROFIT ||
      (meta.peakRatio >= TRAIL_ARM && ratio <= meta.peakRatio * TRAIL_GIVEBACK) ||
      ratio <= STOP_LOSS ||
      age >= MAX_HOLD_SLOTS ||
      (age >= TIME_STOP_SLOTS && ratio < TIME_STOP_RATIO) ||
      (c !== undefined && slot - c.lastTradeSlot >= DEAD_SLOTS && ratio < 0.97) ||
      (sellPressure && ratio < 1.05 && age >= 100);
    if (exit) {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      pendingMints.add(mint);
    }
  }

  // --- entries ---------------------------------------------------------------
  // Guardrail: a paid place needs round trips on >= 20 coins. If the window
  // is well along and we are short, loosen the filters in two steps rather
  // than finish below the bar.
  const urgent = distinctBought < 20 && elapsed > 45_000;
  const relaxed = distinctBought < 20 && elapsed > 30_000;
  const minReal = urgent ? 1.0 : relaxed ? 1.4 : MIN_REAL_SOL;
  const minBuyShare = urgent ? 0.5 : relaxed ? 0.58 : MIN_BUY_SHARE;
  const minTrades = urgent ? 5 : relaxed ? 7 : MIN_TRADES;
  const minMomentum = urgent ? -0.05 : relaxed ? 0.0 : MIN_MOMENTUM;

  let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
  // Exits sent this batch do not free a committed slot until they fill.
  let free = state.freeCashLamports();
  const tx = state.txFeeLamports();
  if (slotsFree <= 0) return orders;

  interface Candidate { mint: string; score: number; stake: bigint }
  const candidates: Candidate[] = [];
  for (const mint of tradedNow) {
    if (boughtOnce.has(mint) || held.has(mint) || pendingMints.has(mint)) continue;
    const c = coins.get(mint);
    const curve = state.curves.get(mint);
    if (c === undefined || curve === undefined || curve.complete) continue;
    if (c.creatorSold || c.attempts >= 2) continue;
    if (curve.trades < minTrades) continue;
    if (slot - c.lastTradeSlot > ACTIVE_WITHIN_SLOTS) continue;
    const realSol = Number(curve.real_quote_reserves) / 1e9;
    if (realSol < minReal || realSol > MAX_REAL_SOL) continue;
    if (curve.created_slot !== null) {
      const age = slot - curve.created_slot;
      if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
    } else if (curve.trades < 20 || realSol < 5) {
      continue; // pre-window coin: demand more proof
    }
    const cap = state.maxBuyLamports(mint);
    if (cap < MIN_STAKE) continue;

    let buyVol = 0;
    let sellVol = 0;
    let buys = 0;
    let biggestBuy = 0;
    const buyers = new Set<string>();
    for (const t of c.trades) {
      if (t.slot < slot - RECENT_SLOTS) continue;
      if (t.isBuy) {
        buyVol += t.sol;
        buys += 1;
        buyers.add(t.user);
        if (t.sol > biggestBuy) biggestBuy = t.sol;
      } else {
        sellVol += t.sol;
      }
    }
    if (buyVol < (urgent ? 0.3 : MIN_RECENT_BUY_SOL)) continue;
    if (buys < (urgent ? 3 : MIN_RECENT_BUYS)) continue;
    if (buyers.size < (urgent ? 2 : MIN_RECENT_BUYERS)) continue;
    const buyShare = buyVol / (buyVol + sellVol);
    if (buyShare < minBuyShare) continue;
    if (biggestBuy > MAX_SINGLE_BUY_SHARE * buyVol) continue;

    const nowPrice = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (nowPrice <= 0) continue;
    let thenPrice = 0;
    let peak = 0;
    for (const p of c.prices) {
      if (p.slot >= slot - RECENT_SLOTS && thenPrice === 0) thenPrice = p.price;
      if (p.slot >= slot - 600 && p.price > peak) peak = p.price;
    }
    if (thenPrice <= 0) continue;
    const momentum = nowPrice / thenPrice - 1;
    if (momentum < minMomentum || momentum > MAX_MOMENTUM) continue;
    if (peak > 0 && nowPrice < peak * (1 - MAX_PULLBACK)) continue;
    if (c.launchPrice !== null && c.launchPrice > 0 && nowPrice / c.launchPrice - 1 > MAX_FROM_LAUNCH) continue;

    const score =
      buyShare * 2 +
      Math.log1p(buyVol) +
      Math.min(momentum, 0.8) +
      buyers.size * 0.05 +
      Math.min(realSol, 20) * 0.01;
    candidates.push({ mint, score, stake: cap < MAX_STAKE ? cap : MAX_STAKE });
  }
  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

  let buysSent = 0;
  for (const cand of candidates) {
    if (slotsFree <= 0 || buysSent >= MAX_BUYS_PER_BATCH || orders.length >= maxOrders) break;
    if (free < cand.stake + tx) continue;
    orders.push({ side: 'buy', mint: cand.mint, quote_lamports: cand.stake, max_slippage_bps: BUY_SLIPPAGE_BPS });
    const c = coins.get(cand.mint);
    if (c !== undefined) c.attempts += 1;
    free -= cand.stake + tx;
    slotsFree -= 1;
    buysSent += 1;
  }
  return orders;
}

export const PARAMS = {
  MIN_REAL_SOL, MAX_REAL_SOL, MIN_AGE_SLOTS, MAX_AGE_SLOTS, MIN_TRADES, RECENT_SLOTS,
  MIN_RECENT_BUY_SOL, MIN_RECENT_BUYS, MIN_RECENT_BUYERS, MIN_BUY_SHARE, MIN_MOMENTUM,
  MAX_MOMENTUM, MAX_FROM_LAUNCH, TAKE_PROFIT, TRAIL_ARM, TRAIL_GIVEBACK, STOP_LOSS,
  TIME_STOP_SLOTS, MAX_HOLD_SLOTS,
};
void SOL;
