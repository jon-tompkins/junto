import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreConsensus, type RosterBook } from './consensus';

const h = (address: string, value: number, pct: number) => ({ address, value, pct });
const book = (coin: string, long: any[], short: any[]): RosterBook => new Map([[coin, { long, short }]]);

test('six wallets short $47M at real size → 5', () => {
  const b = book('ETH', [], [1, 2, 3, 4, 5, 6].map((i) => h(`0x${i}`, 7.8e6, 12)));
  assert.equal(scoreConsensus(b, 'ETH', 'short').conviction, 5);
});
test('two wallets, dust size → 1 (does not reach decide)', () => {
  const b = book('ETH', [], [h('0x1', 20_000, 0.5), h('0x2', 30_000, 1)]);
  assert.equal(scoreConsensus(b, 'ETH', 'short').conviction, 1);
});
test('2v0 with big capital caps at 4; 3v2 caps at 3', () => {
  assert.equal(scoreConsensus(book('HYPE', [], [h('0x1', 21e6, 30), h('0x2', 21e6, 30)]), 'HYPE', 'short').conviction, 4);
  assert.equal(scoreConsensus(book('BTC', [h('0x4', 1e6, 5), h('0x5', 2e6, 5)], [1, 2, 3].map((i) => h(`0x${i}`, 23e6, 20))), 'BTC', 'short').conviction, 3);
});
test('single trader caps at 3 even when huge', () => {
  const b = book('BTC', [h('0x1', 50e6, 40)], []);
  assert.equal(scoreConsensus(b, 'BTC', 'long').conviction, 3);
});
test('single $300k trader at 5% of book → 2', () => {
  assert.equal(scoreConsensus(new Map(), 'SOL', 'short', h('0x9', 300_000, 5)).conviction, 2);
});
test('contested coin is marked down', () => {
  const b = book('HYPE', [h('0x1', 3e6, 8), h('0x2', 3e6, 8)], [h('0x3', 4e6, 8), h('0x4', 4e6, 8)]);
  assert.ok(scoreConsensus(b, 'HYPE', 'long').conviction <= 2);
});
test('trigger trader is not double-counted', () => {
  const b = book('ETH', [], [h('0xabc', 1e6, 5)]);
  assert.equal(scoreConsensus(b, 'ETH', 'short', h('0xABC', 1e6, 5)).n, 1);
});
