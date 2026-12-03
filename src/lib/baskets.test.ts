import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBasket, type Basket } from './baskets';
import { basketOrders } from './trading/basket-orders';

const ok = (): Basket => ({ symbol: 'BTCETH', description: '', drift_pct: 10, is_public: false, legs: [{ market: 'BTC', side: 'long', weight: 50 }, { market: 'ETH', side: 'short', weight: 50 }] });

test('validateBasket accepts a 100% basket', () => assert.equal(validateBasket(ok()), null));
test('validateBasket rejects weights != 100', () => { const b = ok(); b.legs[0].weight = 60; assert.match(validateBasket(b)!, /100%/); });
test('validateBasket rejects duplicate markets and bad symbol', () => {
  const b = ok(); b.legs[1].market = 'btc'; assert.match(validateBasket(b)!, /once/);
  assert.match(validateBasket({ ...ok(), symbol: 'x' })!, /Symbol/);
});
test('basketOrders splits by weight and flips for short side', () => {
  const m = (name: string, maxLeverage: number) => ({ name, dex: '', asset: 0, szDecimals: 3, maxLeverage, onlyIsolated: false, mid: 1, volume: 0 });
  const mk = [m('BTC', 40), m('ETH', 25)];
  const r = basketOrders(ok(), mk, 100, 2, false);
  assert.deepEqual(r.orders.map((o) => [o.market.name, o.isBuy, o.usd]), [['BTC', true, 100], ['ETH', false, 100]]);
  assert.equal(r.maxLev, 25); assert.equal(r.net, 0);
  const f = basketOrders(ok(), mk, 100, 2, true);
  assert.deepEqual(f.orders.map((o) => o.isBuy), [false, true]);
});

import { planRebalance } from './trading/basket-rebalance';
const mkt = (name: string, mid: number): any => ({ name, dex: '', asset: 0, szDecimals: 3, maxLeverage: 10, onlyIsolated: false, mid, volume: 1 });
const pos = (coin: string, side: 'long' | 'short', notional: number): any => ({ coin, side, notional, lev: 1, pnl: 0, roe: 0, entry: 1, szi: 1 });
const legs: any[] = [{ market: 'BTC', side: 'long', weight: 50 }, { market: 'ETH', side: 'short', weight: 50 }];
const M = [mkt('BTC', 100), mkt('ETH', 10)];

test('planRebalance: within drift → no orders', () => {
  const p: any = planRebalance(legs, 20, [pos('BTC', 'long', 520), pos('ETH', 'short', 480)], M, 1000);
  assert.equal(p.status, 'ok'); assert.equal(p.orders.length, 0);
});
test('planRebalance: drifted → trims winner first (reduce-only), adds loser; gross preserved', () => {
  const p: any = planRebalance(legs, 20, [pos('BTC', 'long', 700), pos('ETH', 'short', 300)], M, 1000);
  assert.equal(p.status, 'ok'); assert.equal(p.orders.length, 2);
  assert.equal(p.orders[0].market.name, 'BTC'); assert.equal(p.orders[0].reduceOnly, true); assert.equal(p.orders[0].isBuy, false);
  assert.equal(Math.round(p.orders[0].usd), 200);
  assert.equal(p.orders[1].market.name, 'ETH'); assert.equal(p.orders[1].reduceOnly, false); assert.equal(p.orders[1].isBuy, false); // add to a SHORT = sell
});
test('planRebalance: missing leg pauses, never reopens', () => {
  const p: any = planRebalance(legs, 20, [pos('BTC', 'long', 700)], M, 1000);
  assert.equal(p.status, 'paused');
});
test('planRebalance: wrong-side leg pauses, never flips', () => {
  const p: any = planRebalance(legs, 20, [pos('BTC', 'short', 500), pos('ETH', 'short', 500)], M, 1000);
  assert.equal(p.status, 'paused');
});
test('planRebalance: turnover cap pauses', () => {
  const p: any = planRebalance(legs, 20, [pos('BTC', 'long', 900), pos('ETH', 'short', 100)], M, 100);
  assert.equal(p.status, 'paused');
});
