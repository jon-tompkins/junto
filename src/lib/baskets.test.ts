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
