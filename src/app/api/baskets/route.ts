import { NextResponse } from 'next/server';
import { verifyMessage } from 'viem';
import { getSupabase } from '@/lib/db/client';
import { authMessage, validateBasket, type Basket } from '@/lib/baskets';
import { autoAvailable, isApprovedAgent, addressOfKey, logEvent, runOne, encryptSecret } from '@/lib/trading/basket-auto';
import { planRebalance } from '@/lib/trading/basket-rebalance';
import { loadAccount, loadMarkets } from '@/lib/trading/hl-browser';

export const revalidate = 0;

// Auth: the wallet signs `authMessage(owner, exp)` once (valid up to 7 days); the browser sends
// {owner, exp, sig} with each request. Public baskets are readable by anyone.
async function authed(owner: string, exp: number, sig: string): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner) || !sig || !(exp > Date.now()) || exp > Date.now() + 8 * 24 * 3600 * 1000) return false;
  try { return await verifyMessage({ address: owner as `0x${string}`, message: authMessage(owner, exp), signature: sig as `0x${string}` }); } catch { return false; }
}

const cols = 'id,owner,symbol,description,legs,drift_pct,is_public,created_at';

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'bad request' }, { status: 400 });
  const { action, owner, exp, sig, basket, id, agentKey, maxTurnover } = body as { action: string; owner: string; exp: number; sig: string; basket?: Basket; id?: string; agentKey?: string; maxTurnover?: number };
  const sb = getSupabase();
  const o = String(owner || '').toLowerCase();

  if (action === 'list') {
    // public baskets + (if authed) the caller's own
    const ok = await authed(owner, exp, sig);
    const { data: pub } = await sb.from('baskets').select(cols).eq('is_public', true).order('created_at', { ascending: false }).limit(200);
    const mine = ok ? (await sb.from('baskets').select(cols).eq('owner', o).order('created_at', { ascending: false })).data ?? [] : [];
    const seen = new Set(mine.map((b: any) => b.id));
    let auto: Record<string, unknown> = {}, events: unknown[] = [], hasKey = false;
    if (ok) {
      const [a, e, k] = await Promise.all([
        sb.from('basket_auto').select('basket_id,enabled,gross_usd,max_turnover_usd,status,last_checked_at,last_rebalanced_at').eq('owner', o),
        sb.from('basket_events').select('basket_id,at,kind,detail').eq('owner', o).order('at', { ascending: false }).limit(15),
        sb.from('basket_agent_keys').select('owner').eq('owner', o).maybeSingle(),
      ]);
      auto = Object.fromEntries((a.data ?? []).map((r: any) => [r.basket_id, r]));
      events = e.data ?? []; hasKey = !!k.data;
    }
    return NextResponse.json({ mine, public: (pub ?? []).filter((b: any) => !seen.has(b.id)), authed: ok, auto, events, hasKey, autoAvailable: autoAvailable() });
  }

  if (!(await authed(owner, exp, sig))) return NextResponse.json({ error: 'Sign in with your wallet first.' }, { status: 401 });

  if (action === 'save' && basket) {
    const err = validateBasket(basket);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
    const row = {
      owner: o, symbol: basket.symbol.toUpperCase(), description: basket.description ?? '',
      legs: basket.legs.map((l) => ({ market: l.market, side: l.side, weight: +l.weight })),
      drift_pct: basket.drift_pct, is_public: !!basket.is_public, updated_at: new Date().toISOString(),
    };
    const q = basket.id
      ? sb.from('baskets').update(row).eq('id', basket.id).eq('owner', o).select(cols).single()
      : sb.from('baskets').insert(row).select(cols).single();
    if (basket.id) { // legs/weights may have changed under a running auto-rebalance → turn it off, owner must re-enable
      const { data: had } = await sb.from('basket_auto').delete().eq('basket_id', basket.id).eq('owner', o).select('basket_id');
      if (had?.length) await logEvent(o, basket.id, 'disabled', { reason: 'basket edited' });
    }
    const { data, error } = await q;
    if (error) return NextResponse.json({ error: error.code === '23505' ? 'You already have a basket with that symbol.' : error.message }, { status: 400 });
    return NextResponse.json({ basket: data });
  }

  if (action === 'auto_enable' && id) {
    if (!autoAvailable()) return NextResponse.json({ error: 'Auto-rebalance is not configured on the server yet.' }, { status: 503 });
    const { data: b } = await sb.from('baskets').select(cols).eq('id', id).eq('owner', o).maybeSingle();
    if (!b) return NextResponse.json({ error: 'Basket not found.' }, { status: 404 });
    if (!/^0x[0-9a-fA-F]{64}$/.test(agentKey ?? '')) return NextResponse.json({ error: 'No trading key found in this browser. Enable trading on The Book first.' }, { status: 400 });
    const addr = addressOfKey(agentKey!);
    if (!(await isApprovedAgent(o, addr))) return NextResponse.json({ error: 'That trading key is not approved on your Hyperliquid account.' }, { status: 400 });
    // Must already be fully held on the right sides: auto-rebalance never opens a basket.
    const [acct, markets] = await Promise.all([loadAccount(o), loadMarkets()]);
    const probe = planRebalance(b.legs, Number(b.drift_pct), acct.positions, markets, Infinity);
    if (probe.status === 'paused') return NextResponse.json({ error: `Place the basket first — ${probe.reason}.` }, { status: 400 });
    const cap = Number(maxTurnover);
    if (!(cap >= 10) || cap > probe.gross * 2) return NextResponse.json({ error: `Max trade size per rebalance must be between $10 and $${Math.round(probe.gross * 2)}.` }, { status: 400 });
    const up1 = await sb.from('basket_agent_keys').upsert({ owner: o, agent_address: addr, key_enc: encryptSecret(agentKey!) });
    if (up1.error) return NextResponse.json({ error: 'Could not store key.' }, { status: 500 });
    const up2 = await sb.from('basket_auto').upsert({ basket_id: id, owner: o, enabled: true, gross_usd: probe.gross, max_turnover_usd: cap, status: 'ok', fail_count: 0 });
    if (up2.error) return NextResponse.json({ error: up2.error.message }, { status: 500 });
    await logEvent(o, id, 'enabled', { gross: probe.gross, cap });
    return NextResponse.json({ ok: true, gross: probe.gross });
  }

  if (action === 'auto_disable' && id) {
    await sb.from('basket_auto').delete().eq('basket_id', id).eq('owner', o);
    await logEvent(o, id, 'disabled');
    const { count } = await sb.from('basket_auto').select('basket_id', { count: 'exact', head: true }).eq('owner', o);
    if (!count) await sb.from('basket_agent_keys').delete().eq('owner', o); // no baskets left → drop the key too
    return NextResponse.json({ ok: true, keyRemoved: !count });
  }

  if (action === 'auto_check' && id) {
    const { data: row } = await sb.from('basket_auto').select('*, baskets(*)').eq('basket_id', id).eq('owner', o).maybeSingle();
    if (!row || !row.enabled) return NextResponse.json({ error: 'Auto-rebalance is not enabled for this basket.' }, { status: 400 });
    return NextResponse.json({ result: await runOne(row, true) });
  }

  if (action === 'delete' && id) {
    const { error } = await sb.from('baskets').delete().eq('id', id).eq('owner', o);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    const { count } = await sb.from('basket_auto').select('basket_id', { count: 'exact', head: true }).eq('owner', o);
    if (!count) await sb.from('basket_agent_keys').delete().eq('owner', o);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'unknown action' }, { status: 400 });
}
