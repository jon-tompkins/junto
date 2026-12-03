'use client';
import { getAgentKey } from '@/lib/trading/hl-browser';
import { authMessage, AUTH_TTL_MS, type Basket } from '@/lib/baskets';

interface Token { owner: string; exp: number; sig: string }
const tkey = (o: string) => `basket_auth_${o.toLowerCase()}`;

/** Cached wallet signature (one popup per week). */
export async function getToken(owner: string, force = false): Promise<Token> {
  if (!force) { try { const t: Token = JSON.parse(localStorage.getItem(tkey(owner)) || 'null'); if (t && t.exp > Date.now() + 3600_000) return t; } catch {} }
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No browser wallet found.');
  const exp = Date.now() + AUTH_TTL_MS;
  const sig: string = await eth.request({ method: 'personal_sign', params: [`0x${Array.from(new TextEncoder().encode(authMessage(owner, exp))).map((b) => b.toString(16).padStart(2, '0')).join('')}`, owner] });
  const t = { owner, exp, sig };
  localStorage.setItem(tkey(owner), JSON.stringify(t));
  return t;
}
export const hasToken = (owner: string) => { try { const t: Token = JSON.parse(localStorage.getItem(tkey(owner)) || 'null'); return !!t && t.exp > Date.now() + 3600_000; } catch { return false; } };

async function call(body: Record<string, unknown>) {
  const r = await fetch('/api/baskets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export interface AutoState { basket_id: string; enabled: boolean; gross_usd: number; max_turnover_usd: number; status: string; last_checked_at: string | null; last_rebalanced_at: string | null }
export interface BasketEvent { basket_id: string | null; at: string; kind: string; detail: Record<string, any> }
export interface BasketList { mine: Basket[]; public: Basket[]; auto?: Record<string, AutoState>; events?: BasketEvent[]; hasKey?: boolean; autoAvailable?: boolean }

export async function listBaskets(owner?: string): Promise<BasketList> {
  const t = owner && hasToken(owner) ? await getToken(owner) : null;
  return call({ action: 'list', owner: t?.owner ?? '', exp: t?.exp ?? 0, sig: t?.sig ?? '' });
}
export async function saveBasket(owner: string, basket: Basket): Promise<Basket> {
  const t = await getToken(owner); return (await call({ action: 'save', ...t, basket })).basket;
}
export async function deleteBasket(owner: string, id: string) {
  const t = await getToken(owner); await call({ action: 'delete', ...t, id });
}

/** Opt a basket into server-side auto-rebalance. Sends the browser's TRADE-ONLY agent key to the server (stored encrypted). */
export async function autoEnable(owner: string, id: string, maxTurnover: number) {
  const agentKey = getAgentKey(owner);
  if (!agentKey) throw new Error('No trading key in this browser. Enable trading on The Book first.');
  const t = await getToken(owner); return call({ action: 'auto_enable', ...t, id, agentKey, maxTurnover });
}
export async function autoDisable(owner: string, id: string) { const t = await getToken(owner); return call({ action: 'auto_disable', ...t, id }); }
export async function autoCheck(owner: string, id: string) { const t = await getToken(owner); return call({ action: 'auto_check', ...t, id }); }
