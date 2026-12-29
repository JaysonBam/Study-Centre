import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatePartServiceCosts, reviewServiceCosts } from './partReviewModel';

const getPrice = (material: string) => ({ PLA: 1.5, PETG: 2.25 })[material] ?? 0;

test('calculatePartServiceCosts computes MISC and student-provided primary and secondary costs', () => {
  assert.deepEqual(
    calculatePartServiceCosts(
      {
        primaryMaterial: 'PLA',
        primaryEstimatedWeight: 12,
        primaryFilamentSource: 'misc',
        secondaryMaterial: 'PETG',
        secondaryEstimatedWeight: 10,
        secondaryFilamentSource: 'student_provided',
      },
      getPrice,
      0.5,
    ),
    { primaryServiceCost: 18, secondaryServiceCost: 5 },
  );

  assert.deepEqual(
    calculatePartServiceCosts(
      {
        primaryMaterial: 'PLA',
        primaryEstimatedWeight: 20,
        primaryFilamentSource: 'module_provided',
        secondaryMaterial: '',
        secondaryEstimatedWeight: 15,
        secondaryFilamentSource: 'misc',
      },
      getPrice,
      0.4,
    ),
    { primaryServiceCost: 8, secondaryServiceCost: 0 },
  );
});

test('a rate change reprices both badges and total without mutating the loaded part', () => {
  const part = Object.freeze({
    primaryMaterial: 'PLA',
    primaryEstimatedWeight: 10,
    primaryServiceCost: 10,
    secondaryMaterial: 'PETG',
    secondaryFilamentSource: 'student_provided' as const,
    secondaryEstimatedWeight: 7,
    secondaryServiceCost: 3.5,
  });
  const review = reviewServiceCosts(part, getPrice, 0.6);
  assert.deepEqual(review, {
    costs: { primaryServiceCost: 15, secondaryServiceCost: 4.2 },
    total: 19.2,
    changed: true,
  });
  assert.equal(reviewServiceCosts({ ...part, ...review.costs }, getPrice, 0.6).changed, false);
  assert.equal(reviewServiceCosts({ ...part, secondaryMaterial: '' }, getPrice, 0.6).total, 15);
});

test('a zero provided rate stays zero and leaves the saved part unchanged', () => {
  const part = Object.freeze({
    primaryMaterial: 'PLA',
    primaryEstimatedWeight: 12,
    primaryFilamentSource: 'student_provided' as const,
    secondaryMaterial: 'PETG',
    secondaryEstimatedWeight: 4,
    secondaryFilamentSource: 'misc' as const,
    primaryServiceCost: 6,
    secondaryServiceCost: 9,
  });
  const review = reviewServiceCosts(part, getPrice, 0);
  assert.deepEqual(review.costs, { primaryServiceCost: 0, secondaryServiceCost: 9 });
  assert.equal(review.total, 9);
  assert.equal(review.changed, true);
  assert.equal(part.primaryServiceCost, 6);
});
