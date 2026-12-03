import { NextResponse } from 'next/server';
import { verifyMessage } from 'viem';
import { getSupabase } from '@/lib/db/client';
import { authMessage, validateBasket, type Basket } from '@/lib/baskets';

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
  const { action, owner, exp, sig, basket, id } = body as { action: string; owner: string; exp: number; sig: string; basket?: Basket; id?: string };
  const sb = getSupabase();
  const o = String(owner || '').toLowerCase();

  if (action === 'list') {
    // public baskets + (if authed) the caller's own
    const ok = await authed(owner, exp, sig);
    const { data: pub } = await sb.from('baskets').select(cols).eq('is_public', true).order('created_at', { ascending: false }).limit(200);
    const mine = ok ? (await sb.from('baskets').select(cols).eq('owner', o).order('created_at', { ascending: false })).data ?? [] : [];
    const seen = new Set(mine.map((b: any) => b.id));
    return NextResponse.json({ mine, public: (pub ?? []).filter((b: any) => !seen.has(b.id)), authed: ok });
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
    const { data, error } = await q;
    if (error) return NextResponse.json({ error: error.code === '23505' ? 'You already have a basket with that symbol.' : error.message }, { status: 400 });
    return NextResponse.json({ basket: data });
  }

  if (action === 'delete' && id) {
    const { error } = await sb.from('baskets').delete().eq('id', id).eq('owner', o);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'unknown action' }, { status: 400 });
}
