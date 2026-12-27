import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('a misspelled app cannot silently pass the lint gate', () => {
  const script = fileURLToPath(new URL('./lint.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'booking'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: npm run lint/);
});
