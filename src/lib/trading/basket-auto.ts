// Server-side auto-rebalance for opted-in baskets. Uses the owner's TRADE-ONLY Hyperliquid agent key
// (encrypted at rest; agent keys cannot withdraw). Safety stops live here and in basket-rebalance.ts:
//  - only baskets the owner explicitly enabled; never opens or flips a leg (pauses instead)
//  - hard $ turnover cap per rebalance, 4h cooldown between rebalances
//  - any pause or 3 consecutive errors disables the basket and logs an event
//  - IOC limit orders, 3% slippage cap, trims (reduce-only) before adds

import { privateKeyToAccount } from 'viem/accounts';
import { getSupabase } from '@/lib/db/client';
import { signL1Action, formatPrice, formatSize } from './hyperliquid-sign';
import { loadAccount, loadMarkets } from './hl-browser';
import { decryptSecret, encryptSecret, loadKeyring } from './crypto';
import { planRebalance, type Plan, type PlanOrder } from './basket-rebalance';
import type { BasketLeg } from '@/lib/baskets';

const API = 'https://api.hyperliquid.xyz';
const SLIPPAGE = 0.03;
const COOLDOWN_MS = 4 * 3600 * 1000;
const MAX_FAILS = 3;

export function autoAvailable(): boolean {
  try { loadKeyring(); return true; } catch { return false; }
}

async function info<T = any>(body: unknown): Promise<T> {
  const r = await fetch(`${API}/info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Hyperliquid info ${r.status}`);
  return r.json();
}

/** True if `agentAddress` is currently an approved agent wallet of `owner`. */
export async function isApprovedAgent(owner: string, agentAddress: string): Promise<boolean> {
  const agents: { address: string }[] = await info({ type: 'extraAgents', user: owner });
  return (agents ?? []).some((a) => a.address?.toLowerCase() === agentAddress.toLowerCase());
}

export const addressOfKey = (pk: string) => privateKeyToAccount(pk as `0x${string}`).address;

export async function logEvent(owner: string, basketId: string | null, kind: string, detail: Record<string, unknown> = {}) {
  await getSupabase().from('basket_events').insert({ owner, basket_id: basketId, kind, detail });
}

async function placeOrder(pk: `0x${string}`, o: PlanOrder, nonce: number): Promise<string> {
  const m = o.market;
  const px = m.mid * (o.isBuy ? 1 + SLIPPAGE : 1 - SLIPPAGE);
  const action = {
    type: 'order',
    orders: [{ a: m.asset, b: o.isBuy, p: formatPrice(px, m.szDecimals), s: formatSize(o.sizeCoins, m.szDecimals), r: o.reduceOnly, t: { limit: { tif: 'Ioc' } } }],
    grouping: 'na',
  };
  const signature = await signL1Action({ privateKey: pk, action, nonce, isMainnet: true });
  const r = await fetch(`${API}/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, nonce, signature }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status === 'err') throw new Error(typeof j.response === 'string' ? j.response : JSON.stringify(j).slice(0, 200));
  const st = j?.response?.data?.statuses?.[0];
  if (st?.error) throw new Error(st.error);
  if (st?.filled) return `${m.name} ${o.isBuy ? 'buy' : 'sell'} filled ${st.filled.totalSz} @ ${st.filled.avgPx}`;
  throw new Error(`${m.name}: order not filled`);
}

export interface AutoResult { basket: string; action: 'skipped' | 'checked' | 'rebalanced' | 'paused' | 'error'; note?: string }

/** Check one basket and rebalance if drifted. `force` skips the cooldown (manual "check now"). */
export async function runOne(row: any, force = false): Promise<AutoResult> {
  const sb = getSupabase();
  const b = row.baskets;
  const name = b.symbol as string;
  const now = new Date().toISOString();
  const pause = async (reason: string): Promise<AutoResult> => {
    await sb.from('basket_auto').update({ enabled: false, status: `paused: ${reason}`, last_checked_at: now }).eq('basket_id', row.basket_id);
    await logEvent(row.owner, row.basket_id, 'paused', { reason });
    return { basket: name, action: 'paused', note: reason };
  };
  try {
    if (!force && row.last_rebalanced_at && Date.now() - new Date(row.last_rebalanced_at).getTime() < COOLDOWN_MS) {
      return { basket: name, action: 'skipped', note: 'cooldown' };
    }
    const { data: k } = await sb.from('basket_agent_keys').select('agent_address,key_enc').eq('owner', row.owner).maybeSingle();
    if (!k) return pause('no trading key stored');
    const pk = decryptSecret(k.key_enc) as `0x${string}`;
    if (addressOfKey(pk).toLowerCase() !== String(k.agent_address).toLowerCase()) return pause('stored key does not match its address');
    if (!(await isApprovedAgent(row.owner, k.agent_address))) return pause('agent wallet is no longer approved on Hyperliquid');

    const [acct, markets] = await Promise.all([loadAccount(row.owner), loadMarkets()]);
    const plan: Plan = planRebalance(b.legs as BasketLeg[], Number(b.drift_pct), acct.positions, markets, Number(row.max_turnover_usd));
    if (plan.status === 'paused') return pause(plan.reason);

    if (plan.orders.length === 0) {
      await sb.from('basket_auto').update({ status: 'ok', fail_count: 0, gross_usd: plan.gross, last_checked_at: now }).eq('basket_id', row.basket_id);
      return { basket: name, action: 'checked', note: `max drift ${plan.maxDrift.toFixed(1)}% < ${b.drift_pct}%` };
    }
    const fills: string[] = [];
    let n = Date.now();
    for (const o of plan.orders) fills.push(await placeOrder(pk, o, n++));
    await sb.from('basket_auto').update({ status: 'ok', fail_count: 0, gross_usd: plan.gross, last_checked_at: now, last_rebalanced_at: now }).eq('basket_id', row.basket_id);
    await logEvent(row.owner, row.basket_id, 'rebalanced', { maxDrift: plan.maxDrift, turnover: plan.turnover, fills });
    return { basket: name, action: 'rebalanced', note: fills.join('; ') };
  } catch (e: any) {
    const fails = (row.fail_count ?? 0) + 1;
    const msg = String(e?.message ?? e).slice(0, 300);
    await sb.from('basket_auto').update({ fail_count: fails, status: `error: ${msg}`, last_checked_at: now, ...(fails >= MAX_FAILS ? { enabled: false } : {}) }).eq('basket_id', row.basket_id);
    await logEvent(row.owner, row.basket_id, fails >= MAX_FAILS ? 'paused' : 'error', { reason: msg, fails });
    return { basket: name, action: 'error', note: msg };
  }
}

export async function runAll(): Promise<AutoResult[]> {
  const { data } = await getSupabase().from('basket_auto').select('*, baskets(*)').eq('enabled', true);
  const out: AutoResult[] = [];
  for (const row of data ?? []) if (row.baskets) out.push(await runOne(row));
  return out;
}

export { encryptSecret };
