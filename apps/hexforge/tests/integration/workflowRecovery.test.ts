import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteWithThumbnails } from '../../src/api/deleteWithThumbnails';
import { collectParts } from '../../src/features/workflow/model/collectParts';

test('Collect All waits for later successes and identifies every unconfirmed part', async () => {
  const parts = ['A', 'B', 'C'].map((id, i) => ({ id, partNumber: i + 1, partName: id }));
  const result = await collectParts(parts, async (id) => {
    if (id === 'A') return { ok: false, errors: ['Payment required'] };
    if (id === 'B') throw new Error('Disconnected');
    await new Promise((resolve) => setImmediate(resolve));
    return { ok: true, errors: [] };
  });
  assert.deepEqual(result, { confirmed: 1, failures: ['#1 A: Payment required', '#2 B: Disconnected'] });
});

test('project and part thumbnails survive failed, missing or mismatched delete responses', async () => {
  let calls = 0;
  const cleanup = async () => { calls += 1; };
  for (const response of [
    { data: null, error: { message: 'Rejected' } },
    { data: null, error: null },
    { data: { id: 'other' }, error: null },
  ]) {
    assert.ok((await deleteWithThumbnails('id', Promise.resolve(response), cleanup)).error);
  }
  await assert.rejects(deleteWithThumbnails('id', Promise.reject(new Error('Offline')), cleanup), /Offline/);
  assert.equal(calls, 0);
  const result = await deleteWithThumbnails('id', Promise.resolve({ data: { id: 'id' }, error: null }), cleanup);
  assert.equal(result.error, null);
  assert.equal(calls, 1);
});
