import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { escapeLike } from './like';

describe('escapeLike', () => {
  it('escapes LIKE wildcards, quotes, and backslashes', () => {
    assert.equal(escapeLike('100%'), '100\\%');
    assert.equal(escapeLike('a_b'), 'a\\_b');
    assert.equal(escapeLike('say "hi"'), 'say \\"hi\\"');
    assert.equal(escapeLike('a\\b'), 'a\\\\b');
    assert.equal(escapeLike('100%_a"b\\c'), '100\\%\\_a\\"b\\\\c');
    assert.equal(escapeLike('ANT'), 'ANT');
  });
});
