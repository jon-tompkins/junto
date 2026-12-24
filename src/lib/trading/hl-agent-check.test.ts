import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMissingAgentError, daysLeft, agentAddressFromKey } from './hl-agent-check';

test('detects the HL missing-agent error', () => {
  assert.ok(isMissingAgentError('Hyperliquid exchange 200: {"status":"err","response":"User or API Wallet 0xa739207c304bca29c6cfcd765c84cc1f01b0dbe5 does not exist."}'));
  assert.ok(!isMissingAgentError('order rejected: insufficient margin'));
  assert.ok(!isMissingAgentError(undefined));
});

test('daysLeft floors to whole days', () => {
  const now = Date.parse('2026-12-24T13:00:00Z');
  assert.equal(daysLeft(Date.parse('2027-01-07T12:00:00Z'), now), 13);
  assert.equal(daysLeft(null, now), null);
});

test('derives agent address from a private key (with or without 0x)', () => {
  const pk = `0x${'11'.repeat(32)}`;
  const a = agentAddressFromKey(pk);
  assert.match(a!, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(agentAddressFromKey(pk.slice(2)), a);
  assert.equal(agentAddressFromKey('nope'), null);
});
