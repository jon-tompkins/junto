import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExitLegs, hasTrims, type HlFill } from './history-legs';

const T = (iso: string) => Date.parse(iso);
const fill = (o: Partial<HlFill> & { time: number; oid: number }): HlFill => ({
  coin: 'ZEC', px: '0', sz: '0', dir: 'Close Long', closedPnl: '0', fee: '0', startPosition: '0', ...o,
});

test('ZEC scaled out in two trims then a trailing stop', () => {
  const trades = [{ id: 'z', ticker: 'ZEC', side: 'long', entry_at: '2026-12-22T20:00:21Z', exit_at: '2026-12-23T03:18:42Z' }];
  const fills = [
    fill({ dir: 'Open Long', sz: '0.39', px: '664.97', startPosition: '0', time: T('2026-12-22T20:00:05Z'), oid: 1 }),
    fill({ sz: '0.1', px: '693', startPosition: '0.39', closedPnl: '2.803', fee: '0.031', time: T('2026-12-22T20:22:00Z'), oid: 2 }),
    fill({ sz: '0.16', px: '816.7', startPosition: '0.29', closedPnl: '24.2768', fee: '0.0588', time: T('2026-12-22T22:29:00Z'), oid: 3 }),
    fill({ sz: '0.13', px: '719.59', startPosition: '0.13', closedPnl: '7.1006', fee: '0.042', time: T('2026-12-23T03:18:30Z'), oid: 4 }),
  ];
  const legs = buildExitLegs(trades, fills, new Map([[4, 'Trailing Stop Market'], [2, 'Limit'], [3, 'Limit']])).get('z')!;
  assert.deepEqual(legs.map((l) => l.kind), ['trim', 'trim', 'stop']);
  assert.deepEqual(legs.map((l) => l.sz), [0.1, 0.16, 0.13]);
  assert.ok(Math.abs(legs[1].pnl - (24.2768 - 0.0588)) < 1e-9);
  assert.ok(hasTrims(legs));
});

test('one order filling in pieces is one leg, not trims', () => {
  const trades = [{ id: 'p', ticker: 'PUMP', side: 'short', entry_at: '2026-12-14T00:00:00Z', exit_at: '2026-12-15T03:11:00Z' }];
  const fills = [
    fill({ coin: 'PUMP', dir: 'Close Short', sz: '47761', px: '0.002', startPosition: '-156298', time: T('2026-12-15T03:11:00Z'), oid: 9 }),
    fill({ coin: 'PUMP', dir: 'Close Short', sz: '108537', px: '0.002', startPosition: '-108537', time: T('2026-12-15T03:11:00Z'), oid: 9 }),
  ];
  const legs = buildExitLegs(trades, fills).get('p')!;
  assert.equal(legs.length, 1);
  assert.equal(legs[0].kind, 'close');
  assert.equal(hasTrims(legs), false);
});

test('stop-out then quick re-entry: fills go to the right trade', () => {
  const trades = [
    { id: 'a', ticker: 'BTC', side: 'long', entry_at: '2026-12-20T10:00:00Z', exit_at: '2026-12-21T11:04:30Z' },
    { id: 'b', ticker: 'BTC', side: 'long', entry_at: '2026-12-21T11:21:00Z', exit_at: '2026-12-21T12:28:30Z' },
  ];
  const fills = [
    fill({ coin: 'BTC', sz: '0.02367', px: '45057', startPosition: '0.02367', time: T('2026-12-21T11:04:00Z'), oid: 1 }),
    fill({ coin: 'BTC', sz: '0.00589', px: '45011', startPosition: '0.02364', time: T('2026-12-21T12:28:00Z'), oid: 2 }),
    fill({ coin: 'BTC', sz: '0.01775', px: '45011', startPosition: '0.01775', time: T('2026-12-21T12:28:00Z'), oid: 2 }),
  ];
  const m = buildExitLegs(trades, fills);
  assert.equal(m.get('a')!.length, 1);
  assert.equal(m.get('b')!.length, 1);
  assert.ok(Math.abs(m.get('b')![0].sz - 0.02364) < 1e-9);
});
