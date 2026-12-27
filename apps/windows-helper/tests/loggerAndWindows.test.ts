import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RotatingLogger } from '../src/main/shared/logger.js';

test('RotatingLogger filters sensitive fields, serializes concurrent writes, and recovers if log directory disappears', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hexforge-logger-test-'));
  try {
    const logger = new RotatingLogger(root);
    await logger.initialize();

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        logger.info('request_completed', {
          seq: index,
          token: 'secret-token',
          path: 'C:\\private\\file.3mf',
          status: 200,
        }),
      ),
    );

    const logFile = path.join(logger.directory, 'helper.log');
    const lines = (await readFile(logFile, 'utf8')).trim().split('\n');
    assert.equal(lines.length, 20);
    for (const line of lines) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      assert.equal(parsed.event, 'request_completed');
      assert.equal(parsed.status, 200);
      assert.equal('token' in parsed, false);
      assert.equal('path' in parsed, false);
    }

    // Removing the log directory externally should recover cleanly on the next write.
    await rm(logger.directory, { recursive: true, force: true });
    await logger.error('recovered_after_delete', { code: 'TEST' });
    const recovered = (await readFile(logFile, 'utf8')).trim().split('\n');
    assert.equal(recovered.length, 1);
    assert.equal((JSON.parse(recovered[0]) as { event: string }).event, 'recovered_after_delete');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('RotatingLogger rotates active log once threshold is reached', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hexforge-logger-rotate-'));
  try {
    const logger = new RotatingLogger(root);
    await logger.initialize();
    const logFile = path.join(logger.directory, 'helper.log');
    await writeFile(logFile, 'x'.repeat(2 * 1024 * 1024 + 16), 'utf8');

    await logger.info('after_threshold', { ok: true });

    const rotated = await readFile(path.join(logger.directory, 'helper.1.log'), 'utf8');
    const active = await readFile(logFile, 'utf8');
    assert.ok(rotated.length > 2 * 1024 * 1024);
    assert.match(active, /after_threshold/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
