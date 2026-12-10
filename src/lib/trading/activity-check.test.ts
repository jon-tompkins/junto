import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildActivityBlock, reasonBucket } from './activity-check';

test('reasonBucket groups gates and decide rejections', () => {
  assert.equal(reasonBucket('submitted', 'user_approved'), 'submitted');
  assert.match(reasonBucket('skipped_guideline', "gate: price already 30.8% past traders' entry (max 2%)"), /chase/);
  assert.match(reasonBucket('skipped_guideline', 'conviction 1 below floor 2'), /conviction below floor/);
  assert.match(reasonBucket('skipped_guideline', 'decide: Single-trader long'), /^engine \(LLM\) rejected/);
});

test('buildActivityBlock flags a quiet week', () => {
  const sigs = [
    { decision: 'skipped_guideline', decision_reason: 'decide: Single-trader long' },
    { decision: 'skipped_guideline', decision_reason: 'conviction 1 below floor 2' },
  ];
  assert.match(buildActivityBlock(1, sigs), /ACTIVITY GOAL MISSED/);
  assert.match(buildActivityBlock(6, sigs), /Activity goal met/);
  assert.match(buildActivityBlock(0, []), /input feed was empty/);
});
