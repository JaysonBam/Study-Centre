import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearReadSnapshots,
  readSnapshot,
  removeReadSnapshots,
  writeSnapshot,
} from '@/shared/lib/persistentReads.ts';

test('memory fallback reads, writes, clears, and removes matching snapshot prefixes', async () => {
  await clearReadSnapshots();
  await writeSnapshot('unread-gmail-v1:user-a', { count: 2 });
  await writeSnapshot('active-projects-v1:user-a', { version: 'v1' });

  await removeReadSnapshots(['unread-gmail-v1:']);

  assert.equal(await readSnapshot('unread-gmail-v1:user-a'), undefined);
  assert.deepEqual(await readSnapshot('active-projects-v1:user-a'), { version: 'v1' });

  await clearReadSnapshots();
  assert.equal(await readSnapshot('active-projects-v1:user-a'), undefined);
});
