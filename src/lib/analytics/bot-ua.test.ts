import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBotUserAgent } from './bot-ua';

const chrome = (v: string) =>
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;

test('flags the rotating stale-desktop crawler and Lightpanda', () => {
  assert.equal(isBotUserAgent(chrome('99.0.4844.51')), true);
  assert.equal(isBotUserAgent(chrome('120.0.0.0')), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0'), true);
  assert.equal(isBotUserAgent('Lightpanda/1.0'), true);
});

test('keeps current desktop, Safari and old mobile browsers', () => {
  assert.equal(isBotUserAgent(chrome('158.0.0.0')), false);
  assert.equal(isBotUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'), false);
  assert.equal(isBotUserAgent('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Mobile Safari/537.36'), false);
});
