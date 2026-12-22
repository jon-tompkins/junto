import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refreshOrder } from './queue';

describe('technicals refresh order', () => {
  // Dec 22 shape: most names last written Dec 16, a few dead since Dec 3, some never written.
  const rows: Record<string, string | null> = {
    SPY: '2026-12-21T22:15:00Z',
    NVDA: '2026-12-16T22:18:00Z',
    AAPL: '2026-12-16T22:17:00Z',
    MSFT: '2026-12-16T22:19:00Z',
    DRV: '2026-12-03T22:36:00Z',
    NEWCO: null,
    DEADX: null,
  };
  const order = refreshOrder(Object.keys(rows), (t) => rows[t], (t) => t === 'SPY', '2026-12-22');

  it('puts benchmarks first, then live names stalest first', () => {
    assert.deepEqual(order.slice(0, 4), ['SPY', 'AAPL', 'NVDA', 'MSFT']);
  });

  it('keeps never-written and chronically failing names at the back', () => {
    assert.deepEqual(new Set(order.slice(4, 6)), new Set(['NEWCO', 'DEADX']));
    assert.equal(order[6], 'DRV');
  });

  it('rotates never-written names by day', () => {
    const names = Array.from({ length: 20 }, (_, i) => `N${i}`);
    const a = refreshOrder(names, () => null, () => false, '2026-12-22');
    const b = refreshOrder(names, () => null, () => false, '2026-12-23');
    assert.notDeepEqual(a, b);
    assert.deepEqual(new Set(a), new Set(names));
  });
});
