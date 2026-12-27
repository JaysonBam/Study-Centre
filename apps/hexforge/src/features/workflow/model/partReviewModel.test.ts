import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatePartServiceCosts } from './partReviewModel';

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
