// Browser-side Hyperliquid helpers for /trade/book: multi-dex (incl. HIP-3) reads,
// agent-wallet approval, and signed order placement. Nothing here runs on the server
// and no key ever leaves the browser. The agent key is TRADE-ONLY (Hyperliquid agent
// wallets cannot withdraw); the master wallet signs a single approveAgent action.

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createWalletClient, custom } from 'viem';
import { signL1Action, formatPrice, formatSize } from './hyperliquid-sign';

const API = 'https://api.hyperliquid.xyz';
const SLIPPAGE = 0.03; // IOC limit 3% through mid, same guard as the mandate engine

async function info<T = any>(body: unknown): Promise<T> {
  const r = await fetch(`${API}/info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Hyperliquid info ${r.status}`);
  return r.json();
}

export interface Market {
  name: string;      // "BTC" or "xyz:SPY"
  dex: string;       // '' for main
  asset: number;     // wire asset id
  szDecimals: number;
  maxLeverage: number;
  onlyIsolated: boolean;
  mid: number;
  volume: number;    // 24h notional volume (USD)
}

export interface Pos { coin: string; side: 'long' | 'short'; notional: number; lev: number; pnl: number; roe: number; entry: number; szi: number; spot?: boolean }
export interface Acct { equity: number; margin: number; positions: Pos[]; perpEquity: number; spotUsdc: number; free: number; unified: boolean; pnl: Record<string, number> }

let marketCache: { at: number; list: Market[] } | null = null;

/** Every perp market on every dex (main + HIP-3 builder dexes). */
export async function loadMarkets(): Promise<Market[]> {
  if (marketCache && Date.now() - marketCache.at < 60_000) return marketCache.list;
  const dexs: ({ name: string } | null)[] = await info({ type: 'perpDexs' });
  const out: Market[] = [];
  await Promise.all(dexs.map(async (d, di) => {
    const dex = d?.name ?? '';
    const [meta, ctxs] = await info<[{ universe: any[] }, any[]]>({ type: 'metaAndAssetCtxs', ...(dex ? { dex } : {}) });
    meta.universe.forEach((u, i) => {
      if (u.isDelisted) return;
      const c = ctxs[i];
      const mid = Number(c?.midPx ?? c?.markPx ?? 0);
      if (!mid) return;
      out.push({
        name: u.name, dex, asset: dex ? 100000 + di * 10000 + i : i,
        szDecimals: u.szDecimals, maxLeverage: u.maxLeverage ?? 1,
        onlyIsolated: Boolean(u.onlyIsolated) || u.marginMode === 'strictIsolated' || u.marginMode === 'noCross',
        mid, volume: Number(c?.dayNtlVlm ?? 0),
      });
    });
  }));
  out.sort((a, b) => b.volume - a.volume);
  marketCache = { at: Date.now(), list: out };
  return out;
}

/** Spot tokens hidden from the Book (spam/airdrop coins), matched case-insensitively. */
const HIDDEN_SPOT = new Set(['max']);

/** Account across all dexes; equity is summed because each dex holds its own margin. */
export async function loadAccount(addr: string): Promise<Acct> {
  const dexs: ({ name: string } | null)[] = await info({ type: 'perpDexs' });
  const states = await Promise.all(dexs.map((d) => info({ type: 'clearinghouseState', user: addr, ...(d?.name ? { dex: d.name } : {}) }).catch(() => null)));
  let equity = 0, margin = 0;
  const positions: Pos[] = [];
  for (const j of states) {
    if (!j) continue;
    equity += Number(j.marginSummary?.accountValue ?? 0);
    margin += Number(j.marginSummary?.totalMarginUsed ?? 0);
    for (const a of j.assetPositions ?? []) {
      const p = a.position, szi = Number(p.szi);
      if (!Math.abs(Number(p.positionValue))) continue;
      positions.push({
        coin: p.coin, side: szi >= 0 ? 'long' : 'short', notional: Math.abs(Number(p.positionValue)),
        lev: Number(p.leverage?.value ?? 1), pnl: Number(p.unrealizedPnl), roe: Number(p.returnOnEquity) * 100, entry: Number(p.entryPx), szi,
      });
    }
  }
  // Spot: USDC counts as margin (perp + spot USDC both back trades); other tokens show as long positions.
  let spotUsdc = 0, spotHold = 0;
  try {
    const [sp, meta] = await Promise.all([info({ type: 'spotClearinghouseState', user: addr }), info({ type: 'spotMetaAndAssetCtxs' })]);
    const toks: any[] = meta[0].tokens, uni: any[] = meta[0].universe, ctxs: any[] = meta[1];
    const px = new Map<number, number>();
    uni.forEach((u, i) => { if (u.tokens[1] === 0) px.set(u.tokens[0], Number(ctxs[i]?.markPx ?? ctxs[i]?.midPx ?? 0)); });
    for (const b of sp.balances ?? []) {
      const total = Number(b.total); if (!total) continue;
      if (b.coin === 'USDC') { spotUsdc += total; spotHold += Number(b.hold) || 0; continue; }
      if (HIDDEN_SPOT.has(String(toks[b.token]?.name ?? b.coin).toLowerCase())) continue;
      const stable = /^USD/.test(b.coin);
      const mark = stable ? 1 : px.get(b.token) ?? 0;
      const value = total * mark, cost = Number(b.entryNtl);
      if (value < 1) continue;
      const name = toks[b.token]?.name ?? b.coin;
      positions.push({ coin: name, side: 'long', notional: value, lev: 0, pnl: cost ? value - cost : 0, roe: cost ? ((value - cost) / cost) * 100 : 0, entry: total ? cost / total : 0, szi: total, spot: true });
    }
  } catch {}
  // Realized+unrealized perp PnL over windows (cumulative series; last point = window total)
  const pnl: Record<string, number> = {};
  try {
    const pf: [string, any][] = await info({ type: 'portfolio', user: addr });
    for (const [k, v] of pf) { const h = v?.pnlHistory; if (h?.length) pnl[k] = Number(h[h.length - 1][1]); }
  } catch {}
  // Unified / portfolio-margin accounts: spot USDC is the single collateral pool and the per-dex
  // perp "account value" is just a slice of it (shown as `hold` on the spot balance). Don't add them.
  let unified = false;
  try { const ab = await info({ type: 'userAbstraction', user: addr }); unified = ab === 'unifiedAccount' || ab === 'portfolioMargin'; } catch {}
  const upnl = positions.filter((p) => !p.spot).reduce((a, p) => a + p.pnl, 0);
  const equityTotal = unified ? spotUsdc + upnl : equity + spotUsdc;
  const free = Math.max(0, unified ? spotUsdc - spotHold : equity + spotUsdc - margin - spotHold);
  return { equity: equityTotal, margin, positions, perpEquity: equity, spotUsdc, free, unified, pnl };
}

// ---- agent wallet -------------------------------------------------------

const keyName = (master: string) => `hl_agent_${master.toLowerCase()}`;
export const getAgentKey = (master: string): `0x${string}` | null => {
  try { return (localStorage.getItem(keyName(master)) as `0x${string}`) || null; } catch { return null; }
};

async function post(body: unknown) {
  const r = await fetch(`${API}/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status === 'err') throw new Error(typeof j.response === 'string' ? j.response : JSON.stringify(j).slice(0, 300));
  return j;
}

export async function connectWallet(): Promise<string> {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No browser wallet found. Install MetaMask or Rabby.');
  const [acct] = await eth.request({ method: 'eth_requestAccounts' });
  return acct;
}

/** One-time: master wallet authorises a fresh trade-only agent key held in this browser. */
export async function approveAgent(master: string): Promise<void> {
  const eth = (window as any).ethereum;
  const pk = generatePrivateKey();
  const agentAddress = privateKeyToAccount(pk).address;
  try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xa4b1' }] }); } catch { /* wallet may not need it */ }
  const wallet = createWalletClient({ account: master as `0x${string}`, transport: custom(eth) });
  const nonce = Date.now();
  const action = { type: 'approveAgent', hyperliquidChain: 'Mainnet', signatureChainId: '0xa4b1', agentAddress, agentName: 'myjunto', nonce };
  const sig = await wallet.signTypedData({
    domain: { name: 'HyperliquidSignTransaction', version: '1', chainId: 42161, verifyingContract: '0x0000000000000000000000000000000000000000' },
    types: { 'HyperliquidTransaction:ApproveAgent': [
      { name: 'hyperliquidChain', type: 'string' }, { name: 'agentAddress', type: 'address' },
      { name: 'agentName', type: 'string' }, { name: 'nonce', type: 'uint64' },
    ] },
    primaryType: 'HyperliquidTransaction:ApproveAgent',
    message: { hyperliquidChain: 'Mainnet', agentAddress, agentName: 'myjunto', nonce: BigInt(nonce) },
  });
  await post({ action, nonce, signature: { r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}`, v: parseInt(sig.slice(130, 132), 16) } });
  localStorage.setItem(keyName(master), pk);
}

// ---- orders -------------------------------------------------------------

export interface OrderIntent { market: Market; isBuy: boolean; usd?: number; sizeCoins?: number; reduceOnly?: boolean; leverage?: number }

/** Human-readable summary shown in the confirm step (exactly what will be sent). */
export function describe(o: OrderIntent): string {
  const px = o.market.mid * (o.isBuy ? 1 + SLIPPAGE : 1 - SLIPPAGE);
  const sz = o.sizeCoins ?? (o.usd ?? 0) / o.market.mid;
  return `${o.isBuy ? 'BUY' : 'SELL'} ${formatSize(sz, o.market.szDecimals)} ${o.market.name} (~$${Math.round(sz * o.market.mid).toLocaleString()}) ` +
    `IOC limit ${formatPrice(px, o.market.szDecimals)} (${SLIPPAGE * 100}% slippage cap)` +
    `${o.reduceOnly ? ' · reduce-only' : o.leverage ? ` · ${o.leverage}x ${o.market.onlyIsolated ? 'isolated' : 'cross'}` : ''}`;
}

export async function placeOrder(master: string, o: OrderIntent): Promise<string> {
  const pk = getAgentKey(master);
  if (!pk) throw new Error('Trading is not enabled for this wallet yet.');
  const m = o.market;
  const sz = o.sizeCoins ?? (o.usd ?? 0) / m.mid;
  if (!(sz > 0)) throw new Error('Size must be greater than zero.');
  const px = m.mid * (o.isBuy ? 1 + SLIPPAGE : 1 - SLIPPAGE);

  if (!o.reduceOnly && o.leverage) {
    const lev = Math.max(1, Math.min(Math.round(o.leverage), m.maxLeverage));
    const nonce = Date.now();
    const action = { type: 'updateLeverage', asset: m.asset, isCross: !m.onlyIsolated, leverage: lev };
    const signature = await signL1Action({ privateKey: pk, action, nonce, isMainnet: true });
    await post({ action, nonce, signature });
  }
  const nonce = Date.now() + 1;
  const action = {
    type: 'order',
    orders: [{ a: m.asset, b: o.isBuy, p: formatPrice(px, m.szDecimals), s: formatSize(sz, m.szDecimals), r: Boolean(o.reduceOnly), t: { limit: { tif: 'Ioc' } } }],
    grouping: 'na',
  };
  const signature = await signL1Action({ privateKey: pk, action, nonce, isMainnet: true });
  const res = await post({ action, nonce, signature });
  const st = res?.response?.data?.statuses?.[0];
  if (st?.error) throw new Error(st.error);
  if (st?.filled) return `Filled ${st.filled.totalSz} @ ${st.filled.avgPx}`;
  if (st?.resting) return 'Order resting (not filled).';
  return 'Order sent.';
}
