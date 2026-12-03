'use client';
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

export async function listBaskets(owner?: string): Promise<{ mine: Basket[]; public: Basket[] }> {
  const t = owner && hasToken(owner) ? await getToken(owner) : null;
  return call({ action: 'list', owner: t?.owner ?? '', exp: t?.exp ?? 0, sig: t?.sig ?? '' });
}
export async function saveBasket(owner: string, basket: Basket): Promise<Basket> {
  const t = await getToken(owner); return (await call({ action: 'save', ...t, basket })).basket;
}
export async function deleteBasket(owner: string, id: string) {
  const t = await getToken(owner); await call({ action: 'delete', ...t, id });
}
