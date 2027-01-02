import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  profitLockEnabled, profitLockPlan, fixedStopPrice, armPrice, isArmed, wasArmed, lockStopLevel,
  riskPerTradePct, riskCapNotional, capMarginToRisk, maxPositionMargin,
} from './profit-lock';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const M: any = { id: 'm1', broker: 'hyperliquid', mode: 'live', hl_wallet_address: '0xabc', hl_max_leverage: 10, trailing_stop_pct: 50, trailing_stop_exit_pct: 10, max_position_pct: 13 };

// ── the maths ────────────────────────────────────────────────────────────────

test('plan: 50% of margin at 10x = stop 5% of price, arm at +5%, trail 3%', () => {
  assert.deepEqual(profitLockPlan(M), { stopPct: 5, armPct: 5, lockPct: 3 });
  assert.deepEqual(profitLockPlan({ ...M, hl_max_leverage: 5 }), { stopPct: 10, armPct: 10, lockPct: 6 });
});

test('stop and arm prices sit on opposite sides of entry, mirrored for shorts', () => {
  near(fixedStopPrice('long', 100, 5), 95);
  near(armPrice('long', 100, 5), 105);
  near(fixedStopPrice('short', 100, 5), 105);
  near(armPrice('short', 100, 5), 95);
});

test('armed only once the best price has moved the arm distance in our favour', () => {
  assert.equal(isArmed('long', 100, 104.9, 5), false);
  assert.equal(isArmed('long', 100, 105, 5), true);
  assert.equal(isArmed('short', 100, 95.1, 5), false);
  assert.equal(isArmed('short', 100, 95, 5), true);
  assert.equal(isArmed('long', 0, 105, 5), false);
});

test('the stop level: fixed until armed, then trails the best price and never sits below the fixed stop', () => {
  const plan = profitLockPlan(M);
  assert.deepEqual(lockStopLevel('long', 100, 104, 5, plan), { level: 95, armed: false });
  const long = lockStopLevel('long', 100, 110, 5, plan);
  assert.equal(long.armed, true); near(long.level, 106.7);
  const short = lockStopLevel('short', 100, 90, 5, plan);
  assert.equal(short.armed, true); near(short.level, 92.7);
  // an armed trade closes in profit: +5% then −3% from the best = +1.85%
  near(lockStopLevel('long', 100, 105, 5, plan).level, 101.85);
});

test('the stored trail % tells armed from not armed (a widened stop is not armed)', () => {
  const plan = profitLockPlan(M);
  assert.equal(wasArmed(null, plan), false);
  assert.equal(wasArmed(5, plan), false);
  assert.equal(wasArmed(8.2, plan), false);
  assert.equal(wasArmed(3, plan), true);
  assert.equal(wasArmed(1, plan), true); // old tightened trail: already trailing close
});

test('risk cap: one 5% stop may cost 3.25% of the account = 0.65 × equity of notional', () => {
  near(riskCapNotional(1000, 5)!, 650);
  near(riskCapNotional(1000, 8)!, 406.25);
  assert.equal(riskCapNotional(1000, 5, 0), null);
  assert.equal(riskCapNotional(0, 5), null);
});

test('an order is cut to the room left under the cap, counting what is already held', () => {
  // full size today: 13% margin × 10x = 1.3 × equity
  const full = capMarginToRisk(130, { equity: 1000, stopPct: 5, leverage: 10 });
  assert.equal(full.capped, true); near(full.margin, 65);
  const small = capMarginToRisk(40, { equity: 1000, stopPct: 5, leverage: 10 });
  assert.equal(small.capped, false); near(small.margin, 40);
  const add = capMarginToRisk(40, { equity: 1000, stopPct: 5, leverage: 10, heldNotional: 500 });
  assert.equal(add.capped, true); near(add.margin, 15);
  const none = capMarginToRisk(40, { equity: 1000, stopPct: 5, leverage: 10, heldNotional: 900 });
  near(none.margin, 0);
});

test('max position margin: the mandate setting, limited by the risk budget on HL trailing mandates only', () => {
  near(maxPositionMargin(M, 1000), 65);
  near(maxPositionMargin({ ...M, max_position_pct: 4 }, 1000), 40);
  near(maxPositionMargin({ ...M, trailing_stop_pct: null }, 1000), 130);
  near(maxPositionMargin({ ...M, broker: 'alpaca' }, 1000), 130);
});

test('env switches: profit lock off, risk cap off or retuned', () => {
  assert.equal(profitLockEnabled(M), true);
  assert.equal(profitLockEnabled({ ...M, trailing_stop_pct: null }), false);
  assert.equal(profitLockEnabled({ ...M, broker: 'alpaca' }), false);
  try {
    process.env.HL_PROFIT_LOCK = 'off';
    assert.equal(profitLockEnabled(M), false);
    process.env.HL_RISK_PER_TRADE_PCT = '0';
    assert.equal(riskPerTradePct(), 0);
    near(maxPositionMargin(M, 1000), 130);
    near(capMarginToRisk(130, { equity: 1000, stopPct: 5, leverage: 10 }).margin, 130);
    process.env.HL_RISK_PER_TRADE_PCT = '2';
    near(riskCapNotional(1000, 5)!, 400);
    process.env.HL_RISK_PER_TRADE_PCT = 'junk';
    assert.equal(riskPerTradePct(), 3.25);
  } finally {
    delete process.env.HL_PROFIT_LOCK;
    delete process.env.HL_RISK_PER_TRADE_PCT;
  }
});

// ── the stop-management pass, against a fake exchange ────────────────────────

let trades: any[] = [];
let orders: any[] = [];
let positions: any[] = [];
let candles: any[] = [];
let ordersDown = false;
let calls: any[] = [];
let journal: any[] = [];
let nextOid = 1000;

function from(table: string) {
  const f: ((r: any) => boolean)[] = [];
  let payload: any = null;
  const run = () => {
    const hit = (table === 'trades' ? trades : []).filter((r) => f.every((x) => x(r)));
    if (payload) hit.forEach((r) => Object.assign(r, payload));
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const q: any = {
    select: () => q,
    update: (p: any) => { payload = p; return q; },
    eq: (k: string, v: any) => { f.push((r) => r[k] === v); return q; },
    in: () => q, gte: () => q, order: () => q, limit: () => q,
    then: (ok: any, no: any) => Promise.resolve(run()).then(ok, no),
  };
  return q;
}
const client = {
  getPositions: async () => positions,
  submitOcoExit: async (p: any) => {
    const oid = nextOid++;
    calls.push({ fn: 'fixed', ...p, oid });
    orders.push({ coin: p.symbol, oid, side: p.side === 'sell' ? 'A' : 'B', sz: String(p.qty), isTrigger: true, triggerPx: String(p.stopPrice), orderType: 'Stop Market', reduceOnly: true });
    return { id: String(oid), legs: [{ id: String(oid), type: 'stop' }] };
  },
  submitTrailingStop: async (p: any) => {
    const oid = nextOid++;
    calls.push({ fn: 'trail', ...p, oid });
    orders.push({ coin: p.symbol, oid, side: p.side === 'sell' ? 'A' : 'B', sz: String(p.qty), isTrigger: true, triggerPx: '0', orderType: 'Trailing Stop', reduceOnly: true });
    return String(oid);
  },
  cancelOrder: async (id: string) => { calls.push({ fn: 'cancel', id }); orders = orders.filter((o) => String(o.oid) !== String(id)); },
  replaceOrder: async () => { throw new Error('replaceOrder must not be used by profit lock'); },
};
mock.module('@/lib/db/client', { namedExports: { getSupabase: () => ({ from }) } });
mock.module('./client', { namedExports: { alpacaForMandate: () => client } });
mock.module('./db', { namedExports: { addJournalEntry: async (e: any) => { journal.push(e); } } });
globalThis.fetch = (async (_url: any, init: any) => {
  const body = JSON.parse(init.body);
  if (body.type === 'frontendOpenOrders') {
    if (ordersDown) return { ok: false, status: 502, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => orders.map((o) => ({ ...o })) };
  }
  if (body.type === 'candleSnapshot') return { ok: true, status: 200, json: async () => candles };
  return { ok: true, status: 200, json: async () => [] };
}) as any;

const trailMandateStops = async (m: any) => (await import('./trailing-stops')).trailMandateStops(m);

const trade = (over: any = {}) => ({
  id: 't1', mandate_id: 'm1', status: 'open', ticker: 'SOL', side: 'long', entry_price: 100,
  entry_at: '2027-01-01T00:00:00Z', created_at: '2027-01-01T00:00:00Z',
  stop_price: 95, stop_order_id: null, trail_hwm: null, trail_pct: null, trail_checked_at: null, ...over,
});
const pos = (over: any = {}) => ({ symbol: 'SOL', qty: '2', side: 'long', current_price: '101', ...over });
const bar = (h: number, l: number) => ({ h: String(h), l: String(l) });
const fixedOrder = (over: any = {}) => ({ coin: 'SOL', oid: 1, side: 'A', sz: '2', isTrigger: true, triggerPx: '95', orderType: 'Stop Market', reduceOnly: true, ...over });
const trailOrder = (over: any = {}) => ({ coin: 'SOL', oid: 2, side: 'A', sz: '2', isTrigger: true, triggerPx: '0', orderType: 'Trailing Stop', reduceOnly: true, ...over });
const placed = (fn: string) => calls.filter((c) => c.fn === fn);

beforeEach(() => {
  trades = []; orders = []; positions = []; candles = []; calls = []; journal = []; ordersDown = false; nextOid = 1000;
  delete process.env.HL_PROFIT_LOCK;
});

test('pass: a position with no orders gets a fixed stop and a resting trailing stop', async () => {
  trades = [trade()]; positions = [pos()]; candles = [bar(102, 99)];
  const res = await trailMandateStops(M);
  assert.equal(placed('fixed').length, 1);
  near(placed('fixed')[0].stopPrice, 95);
  assert.equal(placed('fixed')[0].limitPrice, 0);
  assert.equal(placed('fixed')[0].side, 'sell');
  assert.equal(placed('trail').length, 1);
  near(placed('trail')[0].activationPx, 105);
  assert.equal(placed('trail')[0].retracementPct, 3);
  assert.equal(placed('cancel').length, 0);
  assert.equal(res[0].action, 'lock_set');
  assert.equal(trades[0].trail_pct, 5);
  assert.equal(trades[0].trail_hwm, 102);
  near(trades[0].stop_price, 95);
  assert.equal(trades[0].stop_order_id, '1000');
  assert.equal(journal.length, 0);
});

test('pass: both orders in place and not armed = nothing is touched', async () => {
  trades = [trade({ stop_order_id: '1', trail_pct: 5 })]; positions = [pos()]; candles = [bar(103, 99)];
  orders = [fixedOrder(), trailOrder()];
  const res = await trailMandateStops(M);
  assert.equal(calls.length, 0);
  assert.equal(res[0].action, 'lock_waiting');
  near(trades[0].stop_price, 95);
});

test('pass: short side mirrors (stop above, arm below, buy to close)', async () => {
  trades = [trade({ side: 'short' })]; positions = [pos({ qty: '-2', side: 'short' })]; candles = [bar(101, 98)];
  await trailMandateStops(M);
  near(placed('fixed')[0].stopPrice, 105);
  assert.equal(placed('fixed')[0].side, 'buy');
  near(placed('trail')[0].activationPx, 95);
  assert.equal(trades[0].trail_hwm, 98);
});

test('pass: once price has run the arm distance the trade is marked armed, the fixed stop stays, and it is journalled once', async () => {
  trades = [trade({ stop_order_id: '1', trail_pct: 5 })]; positions = [pos({ current_price: '106' })]; candles = [bar(107, 100)];
  orders = [fixedOrder(), trailOrder({ triggerPx: '103.79' })];
  const res = await trailMandateStops(M);
  assert.equal(calls.length, 0); // the exchange-side trailing order is already doing the work
  assert.equal(res[0].action, 'lock_armed');
  assert.equal(trades[0].trail_pct, 3);
  near(trades[0].stop_price, 103.79);
  assert.equal(trades[0].stop_order_id, '2');
  assert.equal(journal.length, 1);
  assert.match(journal[0].content, /Profit lock armed/);
  // next tick: still armed (even with price back under the arm level), no second note, fixed stop never recreated
  candles = [bar(104, 103.9)];
  const again = await trailMandateStops(M);
  assert.equal(again[0].action, 'lock_trailing');
  assert.equal(journal.length, 1);
  assert.equal(calls.length, 0);
});

test('pass: armed with no trailing order on the exchange = a live trailing stop is placed now, with no activation price', async () => {
  trades = [trade({ stop_order_id: '1', trail_pct: 5 })]; positions = [pos({ current_price: '106' })]; candles = [bar(107, 100)];
  orders = [fixedOrder()];
  await trailMandateStops(M);
  assert.equal(placed('fixed').length, 0);
  assert.equal(placed('trail').length, 1);
  assert.equal(placed('trail')[0].activationPx, undefined);
  assert.equal(placed('cancel').length, 0); // the fixed stop is left in place as the backstop
  near(trades[0].stop_price, 106 * 0.97);
});

test('pass: after a scale-in the orders are re-placed at the new size, new before old', async () => {
  trades = [trade({ stop_order_id: null, trail_pct: 5, entry_price: 101 })]; positions = [pos({ qty: '3' })]; candles = [bar(103, 100)];
  orders = [fixedOrder(), trailOrder()];
  await trailMandateStops(M);
  assert.deepEqual(calls.map((c) => c.fn), ['fixed', 'cancel', 'trail', 'cancel']);
  assert.equal(placed('fixed')[0].qty, 3);
  near(placed('fixed')[0].stopPrice, 95.95);
  near(placed('trail')[0].activationPx, 106.05);
  assert.deepEqual(placed('cancel').map((c) => c.id), ['1', '2']);
  assert.equal(trades[0].stop_order_id, '1000');
});

test('pass: a volatility-widened stop keeps its own distance', async () => {
  trades = [trade({ trail_pct: 8 })]; positions = [pos()]; candles = [bar(102, 99)];
  await trailMandateStops(M);
  near(placed('fixed')[0].stopPrice, 92);
  near(placed('trail')[0].activationPx, 105);
  assert.equal(trades[0].trail_pct, 8);
});

test('pass: a tighter stop already on the exchange is kept, a looser one is replaced', async () => {
  trades = [trade({ stop_order_id: '1', trail_pct: 5 })]; positions = [pos()]; candles = [bar(102, 99)];
  orders = [fixedOrder({ triggerPx: '96' }), trailOrder()];
  await trailMandateStops(M);
  assert.equal(calls.length, 0);
  orders = [fixedOrder({ triggerPx: '93' }), trailOrder()];
  await trailMandateStops(M);
  assert.deepEqual(calls.map((c) => c.fn), ['fixed', 'cancel']);
});

test('pass: a trailing order left on a coin with no position is cancelled; other orders are not', async () => {
  orders = [trailOrder({ coin: 'ETH', oid: 7 }), fixedOrder({ coin: 'ETH', oid: 8 }), { coin: 'BTC', oid: 9, side: 'B', sz: '1', orderType: 'Limit', reduceOnly: false }];
  const res = await trailMandateStops(M);
  assert.deepEqual(calls, [{ fn: 'cancel', id: '7' }]);
  assert.equal(res[0].action, 'stale_trail_cancelled');
});

test('pass: an open trade whose position is not showing keeps its orders', async () => {
  trades = [trade({ stop_order_id: '1', trail_pct: 5 })]; positions = [];
  orders = [fixedOrder(), trailOrder()];
  const res = await trailMandateStops(M);
  assert.equal(calls.length, 0);
  assert.equal(res[0].detail, 'no live position');
});

test('pass: if the exchange cannot be read, nothing is placed or cancelled', async () => {
  trades = [trade()]; positions = [pos()]; ordersDown = true;
  const res = await trailMandateStops(M);
  assert.equal(calls.length, 0);
  assert.equal(res[0].action, 'skip');
  assert.equal(trades[0].stop_order_id, null);
});

test('pass: a failed placement is reported (the watchdog alerts on it) and retried next tick', async () => {
  trades = [trade()]; positions = [pos()]; candles = [bar(102, 99)];
  const real = client.submitOcoExit;
  client.submitOcoExit = async () => { throw new Error('exchange said no'); };
  try {
    const res = await trailMandateStops(M);
    assert.ok(res.some((r) => r.action === 'replace_failed' && /fixed stop: exchange said no/.test(r.detail || '')));
    assert.equal(placed('trail').length, 1);
  } finally {
    client.submitOcoExit = real;
  }
  calls = [];
  await trailMandateStops(M);
  assert.deepEqual(calls.map((c) => c.fn), ['fixed']);
});
