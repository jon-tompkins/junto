import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNewsletterResponse } from './prompts';

test('strips bold wrapping around the subject value', () => {
  const r = parseNewsletterResponse('SUBJECT: **Santa Stalls—$ANT Holds**\n\n**The Signal**\nbody');
  assert.equal(r.subject, 'Santa Stalls—$ANT Holds');
});

test('leaves inner bold and plain subjects alone', () => {
  assert.equal(parseNewsletterResponse('SUBJECT: Plain $MU line\n\nbody').subject, 'Plain $MU line');
  assert.equal(parseNewsletterResponse('SUBJECT: **A** and **B**\n\nbody').subject, '**A** and **B**');
});

test('still handles **SUBJECT:** label form', () => {
  assert.equal(parseNewsletterResponse('**SUBJECT:** Label form\n\nbody').subject, 'Label form');
});
