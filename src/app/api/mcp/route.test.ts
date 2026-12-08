import { before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

const inserts: Array<Record<string, unknown>> = [];

function chain(rows: unknown[]) {
  const builder: Record<string, unknown> = {};
  const passthrough = () => builder;
  for (const method of ['select', 'eq', 'gte', 'order', 'limit', 'in', 'ilike', 'or', 'range', 'neq', 'filter']) {
    builder[method] = passthrough;
  }
  builder.maybeSingle = () => Promise.resolve({ data: null, error: null });
  builder.insert = (row: Record<string, unknown>) => {
    inserts.push(row);
    return Promise.resolve({ data: null, error: null });
  };
  builder.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve({ data: rows, error: null }).then(resolve, reject);
  return builder;
}

mock.module('@/lib/db/client', {
  namedExports: {
    getSupabase: () => ({
      from(table: string) {
        if (table === 'ticker_technicals') {
          return chain([
            {
              ticker: 'NVDA',
              kind: 'name',
              sector: 'Technology',
              industry: 'Semiconductors',
              phase: 'running',
              prev_phase: null,
              phase_since: '2026-01-01',
              as_of: '2026-12-08',
              metrics: { close: 140, r20: 1, r60: 2, d50: 3, d200: 4, offHigh: -1 },
            },
          ]);
        }
        return chain([]);
      },
    }),
    getSupabaseClient: () => {
      throw new Error('anon client is not used by the MCP route');
    },
  },
});

let POST: typeof import('./route').POST;

before(async () => {
  ({ POST } = await import('./route'));
});

function request(body: unknown, ip: string) {
  return new NextRequest('https://www.myjunto.xyz/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('POST rejects a position field, accepts a plain ticker, and rejects an oversized batch', async () => {
  const ip = '203.0.113.50';
  const secret = 987654321;

  const rejected = await POST(
    request(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_ticker', arguments: { ticker: 'NVDA', qty: secret, cost_basis: 123.45 } },
      },
      ip,
    ),
  );
  assert.equal(rejected.status, 200);
  const rejectedBody = await rejected.json();
  assert.equal(rejectedBody.error.code, -32602);
  assert.match(rejectedBody.error.message, /never position data/);
  assert.match(rejectedBody.error.message, /qty/);
  assert.equal(JSON.stringify(rejectedBody).includes(String(secret)), false);
  await settle();
  const rejectedLog = inserts.at(-1);
  assert.equal(rejectedLog?.tool, 'get_ticker');
  assert.equal(rejectedLog?.ok, false);
  assert.deepEqual(rejectedLog?.args, { error_code: -32602 });
  assert.equal(JSON.stringify(rejectedLog).includes(String(secret)), false);
  assert.equal(JSON.stringify(rejectedLog).includes('cost_basis'), false);

  const accepted = await POST(
    request(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_ticker', arguments: { ticker: 'nvda' } },
      },
      ip,
    ),
  );
  assert.equal(accepted.status, 200);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.result.structuredContent.ticker, 'NVDA');
  assert.equal(acceptedBody.result.structuredContent.phase, 'running');
  assert.equal(acceptedBody.result.structuredContent.supporters.unscored, true);
  assert.deepEqual(acceptedBody.result.structuredContent.supporters.accounts, []);
  await settle();
  const acceptedLog = inserts.at(-1);
  assert.equal(acceptedLog?.tool, 'get_ticker');
  assert.equal(acceptedLog?.ok, true);
  assert.deepEqual(acceptedLog?.args, { ticker: 'NVDA' });
  assert.equal(JSON.stringify(acceptedLog).includes('qty'), false);

  const oversize = await POST(
    request(
      Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })),
      ip,
    ),
  );
  assert.equal(oversize.status, 400);
  const overBody = await oversize.json();
  assert.equal(overBody.error.code, -32600);
  assert.match(overBody.error.message, /maximum of 20/);
  await settle();
  assert.equal(inserts.at(-1), acceptedLog);
});

test('each JSON-RPC message in a batch counts toward the rate limit', async () => {
  const ip = '198.51.100.77';
  const batch = () => Array.from({ length: 20 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' }));
  for (let n = 0; n < 3; n += 1) {
    const res = await POST(request(batch(), ip));
    assert.equal(res.status, 200, `batch ${n}`);
    const body = await res.json();
    assert.equal(Array.isArray(body) ? body.length : 0, 20);
  }
  const blocked = await POST(request(batch(), ip));
  assert.equal(blocked.status, 429);
  const err = await blocked.json();
  assert.equal(err.error.code, -32029);
  assert.match(err.error.message, /Too many requests/);
});

test('get_ticker for an equity collision keeps supporters on the insufficient-history return', async () => {
  const ip = '203.0.113.90';
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    chart: { result: [{ meta: { regularMarketPrice: 115.2 } }] },
  }), { status: 200 })) as typeof fetch;
  try {
    const res = await POST(
      request(
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'get_ticker', arguments: { ticker: 'ANT' } },
        },
        ip,
      ),
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    const data = body.result.structuredContent;
    assert.equal(data.ticker, 'ANT');
    assert.equal(data.phase, null);
    assert.equal(data.close, 115.2);
    assert.match(data.note, /insufficient history/);
    assert.equal(data.supporters.unscored, true);
    assert.deepEqual(data.supporters.accounts, []);
    assert.equal(data.supporters_only, false);
  } finally {
    globalThis.fetch = original;
  }
});

test('tools/list serves descriptions from the route', async () => {
  const res = await POST(request({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, '203.0.113.51'));
  assert.equal(res.status, 200);
  const body = await res.json();
  const ticker = (body.result.tools as Array<{
    name: string;
    description: string;
    inputSchema: { additionalProperties: boolean; properties?: Record<string, unknown> };
  }>).find((tool) => tool.name === 'get_ticker');
  assert.match(ticker?.description ?? '', /Full read on one ticker/);
  assert.match(ticker?.description ?? '', /supporters_only is true/);
  assert.equal(ticker?.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(ticker?.inputSchema.properties ?? {}), ['ticker']);
});
