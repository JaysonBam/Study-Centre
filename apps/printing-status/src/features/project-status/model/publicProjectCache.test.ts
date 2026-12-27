import assert from 'node:assert/strict';
import test from 'node:test';
import type { PublicProjectDto } from '../../../api/types.ts';
import {
  clearCachedPublicProject,
  PUBLIC_PROJECT_CACHE_TTL_MS,
  readCachedPublicProject,
  writeCachedPublicProject,
} from './publicProjectCache.ts';

const createMemoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    size: () => data.size,
  };
};

const sampleProject: PublicProjectDto = {
  project_code: 'AB12C',
  collection_code: null,
  state: 'IN_PRODUCTION',
  state_label: 'Printing in progress',
  state_description: 'Your parts are currently printing.',
  created_at: '2026-06-10T08:00:00Z',
  course: 'MECH301',
  lecturer: 'Dr. Example',
  currency: 'ZAR',
  payment: {
    needs_payment: false,
    payment_state_label: 'PAID',
    receipt_number: null,
  },
  quote_snapshot: null,
  part_summary: {
    total_parts: 2,
    completed_parts: 1,
    printing_parts: 1,
    queued_parts: 0,
  },
  parts: [],
};

test('caches and hydrates a valid public project within TTL using normalized project keys', () => {
  const storage = createMemoryStorage();
  writeCachedPublicProject('ab12c', sampleProject, storage, 1_000);
  assert.deepEqual(readCachedPublicProject('AB12C', storage, 1_000 + 60_000), sampleProject);
});

test('evicts expired or malformed cache entries instead of returning stale data', () => {
  const storage = createMemoryStorage();
  writeCachedPublicProject('AB12C', sampleProject, storage, 1_000);
  assert.equal(readCachedPublicProject('AB12C', storage, 1_000 + PUBLIC_PROJECT_CACHE_TTL_MS + 1), null);
  assert.equal(storage.size(), 0);

  storage.setItem('printing-status:v1:AB12C', '{"savedAt":1000,"project":{"project_code":""}}');
  assert.equal(readCachedPublicProject('AB12C', storage, 1_500), null);
  assert.equal(storage.size(), 0);
});

test('clearCachedPublicProject removes the stored project snapshot', () => {
  const storage = createMemoryStorage();
  writeCachedPublicProject('AB12C', sampleProject, storage, 1_000);
  clearCachedPublicProject('ab12c', storage);
  assert.equal(readCachedPublicProject('AB12C', storage, 1_500), null);
});
