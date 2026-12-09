import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { consumeRateLimit } from '@/lib/rate-limit';
import {
  JSONRPC_INVALID_PARAMS,
  JSONRPC_INVALID_REQUEST,
  MAX_BATCH,
  MCP_REQUESTS_PER_MINUTE,
  MCP_TOOLS,
  POSITION_FIELDS,
  clientErrorText,
  escapeLike,
  guardToolCall,
  loggableArgs,
  oversizedBatch,
  positionDataMessage,
} from './guard';

const SECRET = 987654321;

function call(name: string, args: unknown, extra: Record<string, unknown> = {}) {
  return guardToolCall({ name, arguments: args, ...extra });
}

describe('tool schemas', () => {
  test('every tool refuses unknown properties', () => {
    assert.equal(MCP_TOOLS.length, 8);
    for (const tool of MCP_TOOLS) {
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.inputSchema.additionalProperties, false);
      assert.equal(typeof tool.inputSchema.properties, 'object');
    }
  });
});

describe('accepted calls', () => {
  test('plain get_ticker normalizes the symbol and logs only that', () => {
    const input = { ticker: 'nvda' };
    const result = call('get_ticker', input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.args, { ticker: 'NVDA' });
    assert.deepEqual(result.logArgs, { ticker: 'NVDA' });
    assert.notEqual(result.logArgs, input);
    assert.equal(result.lens, null);
    assert.deepEqual(loggableArgs('get_ticker', { ticker: '$btc' }), { ticker: 'BTC' });
    assert.deepEqual(loggableArgs('get_ticker', { ticker: '  data centers  ' }), { ticker: 'DATA CENTERS' });
    assert.deepEqual(loggableArgs('get_ticker', { ticker: 'brk.b' }), { ticker: 'BRK.B' });
    assert.deepEqual(loggableArgs('get_ticker', { ticker: 'brk-b' }), { ticker: 'BRK-B' });
  });

  test('empty-argument tools accept {} and log nothing', () => {
    for (const name of ['get_market', 'list_lenses']) {
      const result = call(name, {});
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.deepEqual(result.logArgs, {});
      assert.deepEqual(loggableArgs(name, null), {});
    }
  });

  test('screen_tickers keeps only validated filters', () => {
    const phase = ['running'];
    const input = {
      phase,
      sector: ['Health Care'],
      kind: 'name',
      smart_money_only: false,
      turned_within_days: 5,
      query: '  semis  ',
      sort: 'voices',
      ascending: true,
      limit: 10,
    };
    const result = call('screen_tickers', input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.logArgs, {
      phase: ['running'],
      sector: ['Health Care'],
      kind: 'name',
      smart_money_only: false,
      turned_within_days: 5,
      query: 'semis',
      sort: 'voices',
      ascending: true,
      limit: 10,
    });
    phase.push('dropping');
    assert.deepEqual(result.logArgs.phase, ['running']);
    const logged = Object.keys(result.logArgs);
    const allowed = Object.keys(MCP_TOOLS.find((tool) => tool.name === 'screen_tickers')!.inputSchema.properties);
    for (const key of logged) assert.ok(allowed.includes(key));
  });

  test('get_source and get_lens_signals normalize ids', () => {
    assert.deepEqual(loggableArgs('get_source', { handle: '@Some_User' }), { handle: 'some_user' });
    const lens = call('get_lens_signals', {
      lens: 'SCREEN:fresh-turns-up',
      days: 7,
      limit: 50,
    });
    assert.equal(lens.ok, true);
    if (!lens.ok) return;
    assert.equal(lens.lens, 'screen:fresh-turns-up');
    assert.deepEqual(lens.logArgs, { lens: 'screen:fresh-turns-up', days: 7, limit: 50 });
    const junto = 'JUNTO:123E4567-E89B-12D3-A456-426614174000';
    assert.deepEqual(loggableArgs('get_lens_signals', { lens: junto }), {
      lens: 'junto:123e4567-e89b-12d3-a456-426614174000',
    });
  });
});

describe('position fields', () => {
  test('each forbidden field is rejected, including case and hyphen variants', () => {
    for (const field of POSITION_FIELDS) {
      const result = call('get_ticker', { ticker: 'NVDA', [field]: SECRET });
      assert.equal(result.ok, false, field);
      if (result.ok) return;
      assert.equal(result.code, JSONRPC_INVALID_PARAMS);
      assert.equal(result.message, positionDataMessage([field]));
      assert.deepEqual(result.logArgs, { error_code: JSONRPC_INVALID_PARAMS });
      assert.equal(JSON.stringify(result).includes(String(SECRET)), false);
    }
    const cased = call('get_ticker', { ticker: 'NVDA', QTY: 1, Cost_Basis: 2, Positions: [], 'cost-basis': 3 });
    assert.equal(cased.ok, false);
    if (cased.ok) return;
    assert.equal(cased.message, positionDataMessage(['cost_basis', 'positions', 'qty']));
  });

  test('nested objects and sibling params are rejected', () => {
    const nested = call('get_ticker', { ticker: { qty: 100, symbol: 'NVDA' } });
    assert.equal(nested.ok, false);
    if (nested.ok) return;
    assert.equal(nested.message, 'myjunto only accepts ticker symbols - never position data. Remove: qty.');

    const insideArray = call('screen_tickers', { sector: ['Technology', { weight: 0.2 }] });
    assert.equal(insideArray.ok, false);
    if (insideArray.ok) return;
    assert.equal(insideArray.message, positionDataMessage(['weight']));

    const deep = call('get_ticker', { ticker: { symbol: { portfolio: { value: SECRET } } } });
    assert.equal(deep.ok, false);
    if (deep.ok) return;
    assert.equal(deep.message, positionDataMessage(['portfolio', 'value']));
    assert.equal(JSON.stringify(deep).includes(String(SECRET)), false);

    const sibling = call('get_ticker', { ticker: 'NVDA' }, { qty: SECRET, cost_basis: 123.45 });
    assert.equal(sibling.ok, false);
    if (sibling.ok) return;
    assert.equal(sibling.message, positionDataMessage(['cost_basis', 'qty']));
    assert.equal(JSON.stringify(sibling.logArgs).includes('123.45'), false);
  });

  test('a position field wins over an unknown field', () => {
    const result = call('get_ticker', { ticker: 'NVDA', foo: 'bar', qty: 1 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /never position data/);
    assert.equal(result.message.includes('foo'), false);
    assert.equal(result.message.includes('bar'), false);
  });
});

describe('unknown fields and types', () => {
  test('unknown arguments are rejected and not logged', () => {
    const result = call('get_ticker', { ticker: 'NVDA', shares_outstanding: SECRET });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /Unknown argument\(s\): shares_outstanding/);
    assert.match(result.message, /Allowed: ticker/);
    assert.equal(result.message.includes(String(SECRET)), false);
    assert.deepEqual(result.logArgs, { error_code: JSONRPC_INVALID_PARAMS });

    const market = call('get_market', { phase: 'running' });
    assert.equal(market.ok, false);
    if (market.ok) return;
    assert.match(market.message, /Unknown argument\(s\): phase/);
  });

  test('enums and scalars are not coerced', () => {
    const cases: Array<[string, unknown, RegExp]> = [
      ['screen_tickers', { phase: 'running' }, /phase must be an array/],
      ['screen_tickers', { phase: ['NOPE'] }, /phase contains an invalid value/],
      ['screen_tickers', { phase: ['RUNNING'] }, /phase contains an invalid value/],
      ['screen_tickers', { crowd: ['BULLISH'] }, /crowd contains an invalid value/],
      ['screen_tickers', { kind: 'Name' }, /kind must be one of/],
      ['screen_tickers', { sort: 'VOICES' }, /sort must be one of/],
      ['screen_tickers', { limit: '25' }, /limit must be an integer from 1 to 100/],
      ['screen_tickers', { limit: 1.5 }, /limit must be an integer/],
      ['screen_tickers', { limit: 101 }, /limit must be an integer from 1 to 100/],
      ['screen_tickers', { smart_money_only: 'true' }, /smart_money_only must be a boolean/],
      ['screen_tickers', { smart_money_only: 1 }, /smart_money_only must be a boolean/],
      ['screen_tickers', { turned_within_days: '5' }, /turned_within_days must be an integer/],
      ['get_lens_signals', { lens: 'screen:fresh-turns-up', days: '7' }, /days must be an integer/],
      ['get_ticker', { ticker: 123 }, /ticker must be a string/],
      ['get_ticker', {}, /ticker is required/],
      ['get_source', { handle: '' }, /handle is required/],
    ];
    for (const [name, args, pattern] of cases) {
      const result = call(name, args);
      assert.equal(result.ok, false, `${name} ${JSON.stringify(args)}`);
      if (result.ok) return;
      assert.match(result.message, pattern);
      assert.deepEqual(result.logArgs, { error_code: JSONRPC_INVALID_PARAMS });
    }
  });

  test('caps reject oversized ticker, handle, and lens strings without echoing them', () => {
    const huge = 'Z'.repeat(480 * 1024);
    for (const [name, key] of [
      ['get_ticker', 'ticker'],
      ['get_source', 'handle'],
      ['get_lens_signals', 'lens'],
    ] as const) {
      const result = call(name, { [key]: huge });
      assert.equal(result.ok, false, name);
      if (result.ok) return;
      assert.equal(result.message.includes('ZZZZ'), false);
      assert.ok(result.message.length < 200);
      assert.equal(JSON.stringify(result.logArgs).includes('ZZZZ'), false);
    }
    const badTicker = call('get_ticker', { ticker: 'NVDA; drop table' });
    assert.equal(badTicker.ok, false);
    if (!badTicker.ok) assert.match(badTicker.message, /64 characters/);
    const badHandle = call('get_source', { handle: 'some%user' });
    assert.equal(badHandle.ok, false);
    const spaced = call('get_source', { handle: 'some user' });
    assert.equal(spaced.ok, false);
    const longSymbol = call('get_ticker', { ticker: 'A'.repeat(65) });
    assert.equal(longSymbol.ok, false);
    const contract = call('get_ticker', { ticker: '0x' + 'ab'.repeat(20) });
    assert.equal(contract.ok, true);
  });

  test('arguments must be an object, and unknown tools are not echoed when unsafe', () => {
    const arrayArgs = guardToolCall({ name: 'get_ticker', arguments: ['NVDA'] });
    assert.equal(arrayArgs.ok, false);
    if (!arrayArgs.ok) assert.equal(arrayArgs.message, 'arguments must be an object');

    const hugeName = guardToolCall({ name: 'Q'.repeat(500), arguments: { qty: 1 } });
    assert.equal(hugeName.ok, false);
    if (!hugeName.ok) {
      assert.equal(hugeName.tool, 'unknown');
      assert.match(hugeName.message, /never position data/);
      assert.equal(hugeName.message.includes('QQQQ'), false);
    }
  });
});

describe('log sanitizer', () => {
  test('rejected calls log only the error code', () => {
    const raw = { ticker: 'NVDA', qty: SECRET, cost_basis: 123.45, note: '100 shares at $120' };
    const logged = loggableArgs('get_ticker', raw);
    assert.deepEqual(logged, { error_code: JSONRPC_INVALID_PARAMS });
    assert.notEqual(logged, raw);
    const text = JSON.stringify(logged);
    assert.equal(text.includes(String(SECRET)), false);
    assert.equal(text.includes('cost_basis'), false);
    assert.equal(text.includes('shares'), false);
    assert.equal(text.includes('NVDA'), false);
  });

  test('accepted logs are a fresh allowlisted object', () => {
    const input = { ticker: 'NVDA', extra: 'nope' };
    const logged = loggableArgs('get_ticker', { ticker: 'NVDA' });
    assert.deepEqual(logged, { ticker: 'NVDA' });
    assert.equal('extra' in logged, false);
    assert.equal('error_code' in logged, false);
    logged.ticker = 'CHANGED';
    assert.equal(input.ticker, 'NVDA');
  });
});

describe('batch cap', () => {
  test('allows 20 and rejects larger batches', () => {
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    assert.equal(oversizedBatch(ping), null);
    assert.equal(oversizedBatch(Array.from({ length: MAX_BATCH }, () => ping)), null);
    const tooMany = oversizedBatch(Array.from({ length: MAX_BATCH + 1 }, () => ping));
    assert.ok(tooMany);
    assert.equal(tooMany?.code, JSONRPC_INVALID_REQUEST);
    assert.match(tooMany?.message ?? '', /maximum of 20/);
    const flood = oversizedBatch(Array.from({ length: 1000 }, () => ping));
    assert.equal(flood?.code, JSONRPC_INVALID_REQUEST);
  });
});

describe('handle lookup and client errors', () => {
  test('LIKE wildcards are escaped', () => {
    assert.equal(escapeLike('some_user'), 'some\\_user');
    assert.equal(escapeLike('100%_done\\'), '100\\%\\_done\\\\');
  });

  test('postgres text does not become the client message', () => {
    const leaked = 'duplicate key value violates unique constraint "source_positions_pkey"';
    assert.equal(clientErrorText(new Error(leaked)), 'Request failed');
    assert.equal(clientErrorText(new Error('column "qty" does not exist')), 'Request failed');
    assert.equal(clientErrorText('column "qty" does not exist'), 'Request failed');
    assert.equal(
      clientErrorText(new Error('Unknown lens "screen:fresh-turns-up". Call list_lenses for ids.')),
      'Unknown lens "screen:fresh-turns-up". Call list_lenses for ids.',
    );
    const huge = `Unknown lens "${'z'.repeat(500)}"`;
    assert.equal(clientErrorText(new Error(huge)), 'Request failed');
    assert.equal(clientErrorText(new Error(huge)).includes('zzzz'), false);
  });
});

describe('sector and industry labels', () => {
  // Real Nasdaq industry strings from ticker_technicals. The strict label
  // regex used to reject these because of ":" and "(".
  const REAL_INDUSTRIES = [
    'Biotechnology: Pharmaceutical Preparations',
    'Computer Software: Prepackaged Software',
    'Biotechnology: Biological Products (No Diagnostic Substances)',
    'Beverages (Production/Distribution)',
    'Auto Parts:O.E.M.',
    'Mining & Quarrying of Nonmetallic Minerals (No Fuels)',
  ];

  test('query and sector accept real names that contain : or (', () => {
    for (const name of REAL_INDUSTRIES) {
      const asQuery = call('screen_tickers', { query: name });
      assert.equal(asQuery.ok, true, `query ${name}`);
      if (!asQuery.ok) return;
      assert.equal(asQuery.logArgs.query, name);
      const asSector = call('screen_tickers', { sector: [name] });
      assert.equal(asSector.ok, true, `sector ${name}`);
      if (!asSector.ok) return;
      assert.deepEqual(asSector.logArgs.sector, [name]);
    }
  });
});

describe('rate limit', () => {
  test('allows the per-minute budget and then rejects', () => {
    const key = `test:${Date.now()}:${Math.random()}`;
    for (let i = 0; i < MCP_REQUESTS_PER_MINUTE; i += 1) {
      const hit = consumeRateLimit(key, MCP_REQUESTS_PER_MINUTE, 60_000);
      assert.equal(hit.allowed, true, `hit ${i}`);
    }
    const blocked = consumeRateLimit(key, MCP_REQUESTS_PER_MINUTE, 60_000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 1);
    assert.equal(blocked.remaining, 0);
  });

  test('a batch cost is charged in full or not at all', () => {
    const key = `batch:${Date.now()}:${Math.random()}`;
    assert.equal(consumeRateLimit(key, 60, 60_000, 50).remaining, 10);
    const denied = consumeRateLimit(key, 60, 60_000, 20);
    assert.equal(denied.allowed, false);
    assert.equal(denied.remaining, 10);
    const rest = consumeRateLimit(key, 60, 60_000, 10);
    assert.equal(rest.allowed, true);
    assert.equal(rest.remaining, 0);
  });
});
