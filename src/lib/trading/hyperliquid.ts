// Hyperliquid driver. Mirrors the AlpacaClient interface so the rest of the
// trading stack (tick/monitor/reconcile/protection) consumes it unchanged.
//
// Stage 1 (this file): read-only. Account, positions, and prices come from the
// public `info` endpoint — NO signing required, so a wallet address is enough.
// Order placement is EIP-712-signed via an approved agent wallet and lands in
// Stage 2; those methods throw until then.
//
// Endpoints: mainnet https://api.hyperliquid.xyz, testnet
// https://api.hyperliquid-testnet.xyz. `mode` picks which, reusing the same
// paper/live switch the Alpaca driver uses (paper -> testnet, live -> mainnet).

import {
  assertLiveAllowed,
  type AlpacaClient,
  type AlpacaAccount,
  type AlpacaClock,
  type AlpacaOrder,
  type AlpacaPosition,
} from './alpaca';
import { signL1Action, formatPrice, formatSize } from './hyperliquid-sign';
import { perfRefsFromCloses, type PerfRefs } from './pnl';
import { gateClient, type OrderGate } from './live-guard';
import { hlAccountTotals, isUnifiedAbstraction } from './hl-equity';

// Marketable-limit slippage cushion. HL has no true market order; a "market"
// buy is an IOC limit priced through the book. 5% guarantees a fill at the
// book without walking arbitrarily far.
const MARKET_SLIPPAGE = 0.05;
const UNIFIED_CACHE_MS = 10 * 60_000;
const unifiedCache = new Map<string, { unified: boolean; at: number }>();

const MAINNET = 'https://api.hyperliquid.xyz';
const TESTNET = 'https://api.hyperliquid-testnet.xyz';

function baseUrl(mode?: 'paper' | 'live' | null): string {
  if (mode === 'live') {
    assertLiveAllowed(mode);
    return MAINNET;
  }
  return TESTNET;
}

// --- raw info-endpoint shapes (only the fields we use) ---

interface HlMarginSummary {
  accountValue: string;
  totalNtlPos: string;
  totalRawUsd: string;
  totalMarginUsed: string;
}

interface HlAssetPosition {
  position: {
    coin: string;
    szi: string; // signed size; negative = short
    entryPx: string | null;
    positionValue: string;
    unrealizedPnl: string;
    returnOnEquity: string;
    liquidationPx: string | null;
  };
}

interface HlClearinghouseState {
  marginSummary: HlMarginSummary;
  withdrawable: string;
  assetPositions: HlAssetPosition[];
}

type HlAllMids = Record<string, string>;

export interface HlAssetMeta {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  // Set by HL when an asset is removed from trading. Orders on a delisted coin
  // are rejected venue-side ("Trading is halted"), so we filter these out
  // before ever generating a proposal card.
  isDelisted?: boolean;
}

interface HlMeta {
  universe: HlAssetMeta[];
}

async function info<T>(url: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${url}/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Hyperliquid info ${body.type} ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

async function exchange<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${url}/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { status?: string; response?: unknown };
  if (!res.ok || json.status !== 'ok') {
    throw new Error(`Hyperliquid exchange ${res.status}: ${JSON.stringify(json)}`);
  }
  return json.response as T;
}

// Per-baseUrl asset metadata cache (name -> {index, szDecimals}). The universe
// index is the on-wire asset id for perps orders.
const metaCache = new Map<string, Promise<Map<string, { index: number; szDecimals: number }>>>();

function assetIndexMap(mode?: 'paper' | 'live' | null) {
  const url = baseUrl(mode);
  let cached = metaCache.get(url);
  if (!cached) {
    cached = getHyperliquidMeta(mode).then((universe) => {
      const m = new Map<string, { index: number; szDecimals: number }>();
      universe.forEach((a, i) => m.set(a.name, { index: i, szDecimals: a.szDecimals }));
      return m;
    });
    metaCache.set(url, cached);
  }
  return cached;
}

export interface HyperliquidConfig {
  walletAddress: string;
  mode?: 'paper' | 'live' | null;
  // Approved agent (API) wallet key used to sign orders. Can trade but not
  // withdraw. Required only for write methods.
  agentPrivateKey?: `0x${string}` | null;
  // Leverage cap applied (cross) to an asset before opening — so positions
  // don't inherit the asset's max leverage. Default 3x.
  maxLeverage?: number | null;
  // Live-mode order guard (see live-guard.ts). A mode='live' client without one refuses to open risk.
  orderGate?: OrderGate;
}

export type HyperliquidClient = AlpacaClient & {
  submitTrailingStop(params: { symbol: string; qty: number; side: 'buy' | 'sell'; retracementPct?: number; retracementPx?: number; activationPx?: number }): Promise<string>;
};

export function makeHyperliquid(cfg: HyperliquidConfig): HyperliquidClient {
  const url = baseUrl(cfg.mode);
  const user = cfg.walletAddress;
  if (!user) throw new Error('Hyperliquid wallet address not configured');
  const isMainnet = cfg.mode === 'live';

  const requireKey = (): `0x${string}` => {
    if (!cfg.agentPrivateKey) {
      throw new Error('Hyperliquid agent private key not configured — cannot place orders.');
    }
    return cfg.agentPrivateKey;
  };

  // Sign an L1 action with the agent key and POST it to /exchange.
  async function signAndSend<T>(action: Record<string, unknown>): Promise<T> {
    const privateKey = requireKey();
    const nonce = Date.now();
    const signature = await signL1Action({ privateKey, action, nonce, isMainnet });
    return exchange<T>(url, { action, nonce, signature, vaultAddress: null });
  }

  async function getMid(symbol: string): Promise<number | null> {
    try {
      const mids = await info<HlAllMids>(url, { type: 'allMids' });
      const px = mids[symbol];
      return px != null ? Number(px) : null;
    } catch {
      return null;
    }
  }

  async function rawOpenOrders(): Promise<HlFrontendOrder[]> {
    return info<HlFrontendOrder[]>(url, { type: 'frontendOpenOrders', user });
  }

  // Account abstraction mode rarely changes; cache a successful lookup so the
  // several getAccount calls in one tick don't each pay for it. A failed lookup
  // is not cached and reads as unknown (legacy equity formula).
  async function accountIsUnified(): Promise<boolean | null> {
    const key = `${cfg.mode}:${user.toLowerCase()}`;
    const hit = unifiedCache.get(key);
    if (hit && Date.now() - hit.at < UNIFIED_CACHE_MS) return hit.unified;
    try {
      const unified = isUnifiedAbstraction(await info<unknown>(url, { type: 'userAbstraction', user }));
      unifiedCache.set(key, { unified, at: Date.now() });
      return unified;
    } catch {
      return hit ? hit.unified : null;
    }
  }

  const client: HyperliquidClient = {
    async getAccount(): Promise<AlpacaAccount> {
      // Unified / portfolio-margin wallets hold one collateral pool in the SPOT
      // USDC balance (perp P&L included); standard wallets keep perp and spot
      // apart. hlAccountTotals picks the right sum — see hl-equity.ts.
      type SpotState = { balances: { coin: string; total: string; hold?: string }[] };
      const [state, spot, unified] = await Promise.all([
        info<HlClearinghouseState>(url, { type: 'clearinghouseState', user }),
        info<SpotState>(url, { type: 'spotClearinghouseState', user }).catch((): SpotState => ({ balances: [] })),
        accountIsUnified(),
      ]);
      const usdc = (spot.balances || []).filter((b) => b.coin === 'USDC');
      const totals = hlAccountTotals({
        perpAccountValue: Number(state.marginSummary.accountValue) || 0,
        perpWithdrawable: Number(state.withdrawable) || 0,
        spotUsdcTotal: usdc.reduce((sum, b) => sum + (Number(b.total) || 0), 0),
        spotUsdcHold: usdc.reduce((sum, b) => sum + (Number(b.hold) || 0), 0),
        unified,
      });
      const equity = String(totals.equity);
      const cash = String(totals.cash);
      return {
        id: user,
        equity,
        cash,
        buying_power: cash,
        portfolio_value: equity,
        daytrade_count: 0,
        status: 'ACTIVE',
      };
    },

    async getPositions(): Promise<AlpacaPosition[]> {
      const [state, mids, metaCtx] = await Promise.all([
        info<HlClearinghouseState>(url, { type: 'clearinghouseState', user }),
        info<HlAllMids>(url, { type: 'allMids' }),
        // prevDayPx (price 24h ago) per coin — lets the UI derive a day P/L,
        // since HL gives no broker-side intraday number. Best-effort.
        info<[{ universe: { name: string }[] }, { prevDayPx: string }[]]>(url, {
          type: 'metaAndAssetCtxs',
        }).catch(() => null),
      ]);
      const prevDayByCoin = new Map<string, string>();
      if (metaCtx) {
        const [m, ctxs] = metaCtx;
        m.universe.forEach((a, i) => {
          const px = ctxs[i]?.prevDayPx;
          if (px) prevDayByCoin.set(a.name, px);
        });
      }
      return state.assetPositions.map(({ position: p }) => {
        const szi = Number(p.szi) || 0;
        return {
          symbol: p.coin,
          qty: String(Math.abs(szi)),
          side: szi >= 0 ? 'long' : 'short',
          avg_entry_price: p.entryPx ?? '0',
          current_price: mids[p.coin] ?? '0',
          market_value: p.positionValue,
          unrealized_pl: p.unrealizedPnl,
          unrealized_plpc: p.returnOnEquity,
          prev_day_px: prevDayByCoin.get(p.coin),
        };
      });
    },

    // Crypto perps trade 24/7 — the venue is always open.
    getClock(): Promise<AlpacaClock> {
      const now = new Date().toISOString();
      return Promise.resolve({ is_open: true, next_open: now, next_close: now });
    },

    async getLastTrade(symbol: string): Promise<number | null> {
      try {
        const mids = await info<HlAllMids>(url, { type: 'allMids' });
        const px = mids[symbol];
        return px != null ? Number(px) : null;
      } catch {
        return null;
      }
    },

    // Trailing-performance reference closes (24h/1W/1Y ago) per coin, via daily
    // candles. Best-effort per coin: a failure yields nulls so the UI shows "—".
    async getReturnRefs(symbols: string[]): Promise<Record<string, PerfRefs>> {
      const out: Record<string, PerfRefs> = {};
      const now = Date.now();
      const start = now - 400 * 864e5;
      await Promise.all(
        Array.from(new Set(symbols.filter(Boolean))).map(async (coin) => {
          try {
            const candles = await info<{ t: number; c: string }[]>(url, {
              type: 'candleSnapshot',
              req: { coin, interval: '1d', startTime: start, endTime: now },
            });
            const bars = (candles || []).map((c) => ({ t: c.t, c: Number(c.c) }));
            out[coin] = perfRefsFromCloses(bars, now);
          } catch {
            out[coin] = { d1: null, w1: null, y1: null };
          }
        }),
      );
      return out;
    },

    async submitMarketOrder(params): Promise<AlpacaOrder> {
      if (!cfg.agentPrivateKey) {
        throw new Error('Hyperliquid agent private key not configured — cannot place orders.');
      }
      const assets = await assetIndexMap(cfg.mode);
      const asset = assets.get(params.symbol);
      if (!asset) throw new Error(`Unknown Hyperliquid asset: ${params.symbol}`);

      const mid = await this.getLastTrade(params.symbol);
      if (mid == null) throw new Error(`No price for ${params.symbol}`);

      // Set leverage (cross) BEFORE the order so the position opens at our cap,
      // not the asset's default max — keeps liquidation outside our stop.
      // Best-effort: a failure here shouldn't block the order (HL clamps to the
      // asset's max if ours is higher).
      const cap = Math.max(1, Math.floor(cfg.maxLeverage ?? 3));
      try {
        await signAndSend({ type: 'updateLeverage', asset: asset.index, isCross: true, leverage: cap });
      } catch { /* non-fatal; fall back to current leverage */ }

      const isBuy = params.side === 'buy';
      const slipPx = isBuy ? mid * (1 + MARKET_SLIPPAGE) : mid * (1 - MARKET_SLIPPAGE);
      const px = formatPrice(slipPx, asset.szDecimals);
      const sz = formatSize(params.qty, asset.szDecimals);

      // Key order (type, orders, grouping) and per-order (a,b,p,s,r,t) must
      // match HL's Rust msgpack encoder.
      const action = {
        type: 'order',
        orders: [{ a: asset.index, b: isBuy, p: px, s: sz, r: params.reduceOnly === true, t: { limit: { tif: 'Ioc' } } }],
        grouping: 'na',
      };
      const nonce = Date.now();
      const signature = await signL1Action({
        privateKey: cfg.agentPrivateKey,
        action,
        nonce,
        isMainnet,
      });

      const resp = await exchange<{ type: string; data: { statuses: HlOrderStatus[] } }>(url, {
        action,
        nonce,
        signature,
        vaultAddress: null,
      });

      const status = resp.data.statuses[0];
      if (status?.error) throw new Error(`Hyperliquid order rejected: ${status.error}`);
      const filled = status?.filled;
      const resting = status?.resting;
      const oid = filled?.oid ?? resting?.oid;
      return {
        id: oid != null ? String(oid) : '',
        symbol: params.symbol,
        qty: sz,
        filled_qty: filled ? String(filled.totalSz) : '0',
        side: params.side,
        status: filled ? 'filled' : 'new',
        filled_avg_price: filled ? String(filled.avgPx) : null,
      };
    },

    // --- Stage 3: order management (close, OCO protection, amendments) ---

    async getOrder(id: string): Promise<AlpacaOrder> {
      const all = await rawOpenOrders();
      const o = all.find((x) => String(x.oid) === String(id));
      return o
        ? mapHlOrder(o)
        : { id: String(id), symbol: '', qty: '0', filled_qty: '0', side: 'sell', status: 'closed', filled_avg_price: null };
    },

    async listOpenOrders(symbol?: string): Promise<AlpacaOrder[]> {
      const all = await rawOpenOrders();
      return (symbol ? all.filter((o) => o.coin === symbol) : all).map(mapHlOrder);
    },

    async cancelOrder(id: string): Promise<void> {
      const all = await rawOpenOrders();
      const o = all.find((x) => String(x.oid) === String(id));
      if (!o) return; // already gone
      const assets = await assetIndexMap(cfg.mode);
      const a = assets.get(o.coin)?.index;
      if (a == null) throw new Error(`Unknown Hyperliquid asset for cancel: ${o.coin}`);
      const resp = await signAndSend<{ data: { statuses: (string | { error?: string })[] } }>({
        type: 'cancel',
        cancels: [{ a, o: Number(id) }],
      });
      const st = resp.data.statuses?.[0];
      if (st && typeof st === 'object' && st.error) throw new Error(`Hyperliquid cancel rejected: ${st.error}`);
    },

    // Reduce-only IOC market to flatten the whole position.
    async closePosition(symbol: string): Promise<AlpacaOrder> {
      const assets = await assetIndexMap(cfg.mode);
      const asset = assets.get(symbol);
      if (!asset) throw new Error(`Unknown Hyperliquid asset: ${symbol}`);
      const state = await info<HlClearinghouseState>(url, { type: 'clearinghouseState', user });
      const pos = state.assetPositions.find((p) => p.position.coin === symbol);
      const szi = pos ? Number(pos.position.szi) : 0;
      if (!szi) {
        return { id: '', symbol, qty: '0', filled_qty: '0', side: 'sell', status: 'closed', filled_avg_price: null };
      }
      const isBuy = szi < 0; // short -> buy to close
      const mid = await getMid(symbol);
      if (mid == null) throw new Error(`No price for ${symbol}`);
      const slipPx = isBuy ? mid * (1 + MARKET_SLIPPAGE) : mid * (1 - MARKET_SLIPPAGE);
      const px = formatPrice(slipPx, asset.szDecimals);
      const sz = formatSize(Math.abs(szi), asset.szDecimals);
      const resp = await signAndSend<{ data: { statuses: HlOrderStatus[] } }>({
        type: 'order',
        orders: [{ a: asset.index, b: isBuy, p: px, s: sz, r: true, t: { limit: { tif: 'Ioc' } } }],
        grouping: 'na',
      });
      const status = resp.data.statuses[0];
      if (status?.error) throw new Error(`Hyperliquid close rejected: ${status.error}`);
      const filled = status?.filled;
      const oid = filled?.oid ?? status?.resting?.oid;
      return {
        id: oid != null ? String(oid) : '',
        symbol,
        qty: sz,
        filled_qty: filled ? String(filled.totalSz) : '0',
        side: isBuy ? 'buy' : 'sell',
        status: filled ? 'filled' : 'new',
        filled_avg_price: filled ? String(filled.avgPx) : null,
      };
    },

    // Attach reduce-only OCO TP+SL to the position (grouping positionTpsl =
    // one-cancels-other, auto-linked to the position). `side` is the exit side.
    async submitOcoExit(params: {
      symbol: string;
      qty: number;
      side: 'buy' | 'sell';
      stopPrice: number;
      limitPrice: number;
      clientOrderId?: string;
    }): Promise<AlpacaOrder> {
      const assets = await assetIndexMap(cfg.mode);
      const asset = assets.get(params.symbol);
      if (!asset) throw new Error(`Unknown Hyperliquid asset: ${params.symbol}`);
      const isBuy = params.side === 'buy';
      const sz = formatSize(params.qty, asset.szDecimals);
      const tpTrig = formatPrice(params.limitPrice, asset.szDecimals);
      const slTrig = formatPrice(params.stopPrice, asset.szDecimals);
      // isMarket triggers fill at market on trigger; `p` is the worst price, so
      // push it toward fill (sell -> lower, buy -> higher).
      const cushion = (px: number) => (isBuy ? px * (1 + MARKET_SLIPPAGE) : px * (1 - MARKET_SLIPPAGE));
      const tpP = formatPrice(cushion(params.limitPrice), asset.szDecimals);
      const slP = formatPrice(cushion(params.stopPrice), asset.szDecimals);
      // limitPrice <= 0 = stop only (trailing-stop mandates have no take-profit).
      const hasTp = params.limitPrice > 0;
      const slOrder = { a: asset.index, b: isBuy, p: slP, s: sz, r: true, t: { trigger: { isMarket: true, triggerPx: slTrig, tpsl: 'sl' } } };
      const resp = await signAndSend<{ data: { statuses: HlOrderStatus[] } }>({
        type: 'order',
        orders: hasTp
          ? [{ a: asset.index, b: isBuy, p: tpP, s: sz, r: true, t: { trigger: { isMarket: true, triggerPx: tpTrig, tpsl: 'tp' } } }, slOrder]
          : [slOrder],
        grouping: 'positionTpsl',
      });
      const statuses = hasTp ? resp.data.statuses || [] : [undefined as unknown as HlOrderStatus, ...(resp.data.statuses || [])];
      const err = statuses.find((s) => s?.error);
      if (err) throw new Error(`Hyperliquid OCO rejected: ${err.error}`);
      const oidOf = (s?: HlOrderStatus) => s?.resting?.oid ?? s?.filled?.oid;
      let tpOid = oidOf(statuses[0]);
      let slOid = oidOf(statuses[1]);
      // positionTpsl responses don't always surface resting oids — read them
      // back from the venue so the trade row stores real leg ids (needed for
      // later amend/cancel).
      if ((hasTp && tpOid == null) || slOid == null) {
        try {
          const live = (await rawOpenOrders()).filter((o) => o.coin === params.symbol && o.isTrigger);
          if (hasTp) tpOid = tpOid ?? live.find((o) => legKind(o) === 'tp')?.oid;
          slOid = slOid ?? live.find((o) => legKind(o) === 'sl')?.oid;
        } catch { /* best-effort */ }
      }
      // Parent with legs so the protector captures both leg ids (stop + target).
      const slLeg = { id: slOid != null ? String(slOid) : '', symbol: params.symbol, qty: sz, filled_qty: '0', side: params.side, status: 'open', type: 'stop', stop_price: slTrig, filled_avg_price: null };
      if (!hasTp) {
        return { ...slLeg, order_class: 'oco', legs: [slLeg] } as AlpacaOrder;
      }
      return {
        id: tpOid != null ? String(tpOid) : '',
        symbol: params.symbol,
        qty: sz,
        filled_qty: '0',
        side: params.side,
        status: 'open',
        order_class: 'oco',
        legs: [
          { id: tpOid != null ? String(tpOid) : '', symbol: params.symbol, qty: sz, filled_qty: '0', side: params.side, status: 'open', type: 'limit', limit_price: tpTrig, filled_avg_price: null },
          slLeg,
        ],
        filled_avg_price: null,
      };
    },

    // Native HL trailing stop (perps): reduce-only, trails the best price by
    // retracementPct from placement. Returns the order id.
    // retracementPct = trail % from the best price; retracementPx = fixed price
    // distance (used to move a live trail so its trigger lands on a given level).
    // activationPx = the order rests without tracking until the mark reaches
    // this price, then trails from there (profit-lock: arm at +1 stop distance).
    async submitTrailingStop(params: { symbol: string; qty: number; side: 'buy' | 'sell'; retracementPct?: number; retracementPx?: number; activationPx?: number }): Promise<string> {
      const assets = await assetIndexMap(cfg.mode);
      const asset = assets.get(params.symbol);
      if (!asset) throw new Error(`Unknown Hyperliquid asset: ${params.symbol}`);
      const resp = await signAndSend<{ response?: { type?: string; data?: { oid?: number } }; data?: { oid?: number; statuses?: HlOrderStatus[] } }>({
        type: 'trailingStop',
        asset: asset.index,
        isBuy: params.side === 'buy',
        sz: formatSize(params.qty, asset.szDecimals),
        reduceOnly: true,
        retracement: params.retracementPx != null
          ? { px: formatPrice(params.retracementPx, asset.szDecimals) }
          : { pct: `${Number((params.retracementPct ?? 0).toFixed(3))}%` },
        activationPx: params.activationPx != null && params.activationPx > 0 ? formatPrice(params.activationPx, asset.szDecimals) : null,
      });
      const st = resp?.data?.statuses?.[0];
      if (st?.error) throw new Error(`Hyperliquid trailingStop rejected: ${st.error}`);
      const oid = resp?.data?.oid ?? resp?.response?.data?.oid ?? st?.resting?.oid;
      if (oid != null) return String(oid);
      const live = (await rawOpenOrders()).filter((o) => o.coin === params.symbol && (o.orderType || '').toLowerCase().includes('trailing'));
      const newest = live.sort((a, b) => Number(b.oid) - Number(a.oid))[0];
      if (!newest) throw new Error(`Hyperliquid trailingStop: no oid in response ${JSON.stringify(resp).slice(0, 200)}`);
      return String(newest.oid);
    },

    // Move an existing trigger order (stop/target) to a new level via HL modify.
    async replaceOrder(id: string, patch: { stop_price?: number; limit_price?: number; qty?: number }): Promise<AlpacaOrder> {
      const all = await rawOpenOrders();
      const o = all.find((x) => String(x.oid) === String(id));
      if (!o) throw new Error(`Hyperliquid order ${id} not found (already replaced or filled)`);
      const assets = await assetIndexMap(cfg.mode);
      const meta = assets.get(o.coin);
      if (!meta) throw new Error(`Unknown Hyperliquid asset: ${o.coin}`);
      // Trailing stops can't be `modify`'d ("Attempted to modify to invalid new
      // order"). Re-place a trail whose current trigger is the requested level
      // (fixed px distance from mark), then cancel the old one — it keeps trailing.
      if ((o.orderType || '').toLowerCase().includes('trailing') && patch.stop_price != null) {
        const mark = await getMid(o.coin);
        if (!mark) throw new Error(`No mark for ${o.coin}`);
        const isBuy = o.side === 'B'; // buy-to-close = short position
        const dist = isBuy ? patch.stop_price - mark : mark - patch.stop_price;
        if (!(dist > 0)) throw new Error(`Stop ${patch.stop_price} is already through the mark ${mark} — close the position instead`);
        const newId = await this.submitTrailingStop({ symbol: o.coin, qty: Number(o.sz), side: isBuy ? 'buy' : 'sell', retracementPx: dist });
        await this.cancelOrder(String(o.oid));
        return { id: newId, symbol: o.coin, qty: o.sz, filled_qty: '0', side: isBuy ? 'buy' : 'sell', status: 'open', type: 'stop', stop_price: String(patch.stop_price), filled_avg_price: null } as AlpacaOrder;
      }
      const b = o.side === 'B';
      const tpsl: 'tp' | 'sl' = legKind(o) ?? (patch.stop_price != null ? 'sl' : 'tp');
      const newLevel = patch.stop_price ?? patch.limit_price;
      if (newLevel == null) throw new Error('replaceOrder: no new price provided');
      const triggerPx = formatPrice(newLevel, meta.szDecimals);
      const worst = b ? newLevel * (1 + MARKET_SLIPPAGE) : newLevel * (1 - MARKET_SLIPPAGE);
      const p = formatPrice(worst, meta.szDecimals);
      const s = formatSize(patch.qty ?? Number(o.sz), meta.szDecimals);
      const resp = await signAndSend<{ data?: { statuses?: HlOrderStatus[] } }>({
        type: 'modify',
        oid: Number(id),
        order: { a: meta.index, b, p, s, r: true, t: { trigger: { isMarket: true, triggerPx, tpsl } } },
      });
      const status = resp?.data?.statuses?.[0];
      if (status?.error) throw new Error(`Hyperliquid modify rejected: ${status.error}`);
      let newOid = status?.resting?.oid ?? status?.filled?.oid;
      if (newOid == null) {
        // HL `modify` on a trigger order does not always surface a
        // statuses/oid in the response (it can return without data.statuses),
        // yet the modify still lands at the exchange. Do NOT throw on a
        // successful modify — re-read open orders and pick up the live oid for
        // this coin+tpsl (mirrors the submitOcoExit re-read fallback above).
        // Without this, a successful stop/target move was reported as a broker
        // rejection, the amendment marked 'rejected', and the DB left stale.
        try {
          const live = (await rawOpenOrders()).filter((x) => x.coin === o.coin && x.isTrigger && legKind(x) === tpsl);
          newOid = live[0]?.oid ?? Number(id);
        } catch {
          newOid = Number(id);
        }
      }
      return {
        id: String(newOid),
        symbol: o.coin,
        qty: s,
        filled_qty: '0',
        side: b ? 'buy' : 'sell',
        status: 'open',
        type: tpsl === 'sl' ? 'stop' : 'limit',
        stop_price: tpsl === 'sl' ? triggerPx : null,
        limit_price: tpsl === 'tp' ? triggerPx : null,
        filled_avg_price: null,
      };
    },

    // Not used on the HL path (entries go through submitMarketOrder + protect).
    submitBracketOrder(): Promise<AlpacaOrder> {
      throw new Error('Hyperliquid: bracket entries unsupported — use market order + submitOcoExit.');
    },
  };

  // Every risk-opening order path goes through the live-mode guard (live-guard.ts).
  return gateClient(client, { mode: cfg.mode, gate: cfg.orderGate });
}

interface HlOrderStatus {
  resting?: { oid: number };
  filled?: { oid: number; totalSz: string; avgPx: string };
  error?: string;
}

// HL `frontendOpenOrders` item (fields we use). side 'A'=ask(sell), 'B'=bid(buy).
interface HlFrontendOrder {
  coin: string;
  oid: number;
  side: 'A' | 'B';
  limitPx: string;
  sz: string;
  isTrigger: boolean;
  triggerPx: string;
  // NB: frontendOpenOrders returns tpsl=null for both legs of an OCO — it is
  // NOT a reliable stop/target discriminator. orderType ("Stop Market" /
  // "Take Profit Market") is, so classification keys off that.
  tpsl?: 'tp' | 'sl' | '' | null;
  orderType?: string;
}

// Stop vs take-profit for an open trigger order. frontendOpenOrders returns
// tpsl=null, so key off orderType ("Stop Market", "Take Profit Market",
// "Trailing Stop") and only fall back to tpsl.
function legKind(o: HlFrontendOrder): 'sl' | 'tp' | null {
  const ot = (o.orderType || '').toLowerCase();
  if (ot.includes('take profit')) return 'tp';
  if (ot.includes('stop')) return 'sl';
  return o.tpsl === 'sl' || o.tpsl === 'tp' ? o.tpsl : null;
}

// Map an HL open order into the AlpacaOrder shape the protection reconciler
// reads. A stop trigger -> type 'stop' + stop_price; a take-profit trigger or a
// plain limit -> type 'limit' + limit_price, so hasStop/hasLimit checks work.
function mapHlOrder(o: HlFrontendOrder): AlpacaOrder {
  const side: 'buy' | 'sell' = o.side === 'A' ? 'sell' : 'buy';
  // Classify by orderType first ("Stop ..." vs "Take Profit ..."), since HL
  // returns tpsl=null in frontendOpenOrders. Without this, a stop-loss leg gets
  // mistyped as a limit/target and reconcile copies its price into target_price.
  const isStop = legKind(o) === 'sl';
  const limitPx = o.isTrigger ? o.triggerPx : o.limitPx;
  return {
    id: String(o.oid),
    symbol: o.coin,
    qty: o.sz,
    filled_qty: '0',
    side,
    status: 'open',
    type: isStop ? 'stop' : 'limit',
    stop_price: isStop ? o.triggerPx : null,
    limit_price: isStop ? null : limitPx,
    filled_avg_price: null,
  };
}

// Asset metadata (szDecimals, maxLeverage) — needed in Stage 2 to convert a USD
// notional into a correctly-rounded coin size. Exposed now so the data path is
// proven alongside the read-only client.
export async function getHyperliquidMeta(mode?: 'paper' | 'live' | null): Promise<HlAssetMeta[]> {
  const meta = await info<HlMeta>(baseUrl(mode), { type: 'meta' });
  return meta.universe;
}

// Leverage a new position actually opens at: our mandate cap, clamped to the
// asset's max (HL won't go above it, e.g. TIA tops out at 5x).
export async function hlOpenLeverage(mandate: { hl_max_leverage?: number | null; mode?: string | null }, coin: string): Promise<number> {
  const cap = Math.max(1, Math.floor(mandate.hl_max_leverage ?? 3));
  const meta = await getHyperliquidMeta(mandate.mode === 'live' ? 'live' : 'paper').catch(() => [] as HlAssetMeta[]);
  const max = meta.find((a) => a.name === coin)?.maxLeverage;
  return max ? Math.min(cap, max) : cap;
}
