import assert from 'node:assert/strict';
import { readdir, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OpaqueRegistry } from '../src/main/shared/registry.ts';

test('identical file metadata in different projects keeps both lookups intact', () => {
  const registry = new OpaqueRegistry();
  const metadata = { relativePath: 'part.3mf', size: 42, modifiedMs: 1000 };
  const first = { ...metadata, projectKey: 'a', absolutePath: 'a/part.3mf' };
  const second = { ...metadata, projectKey: 'b', absolutePath: 'b/part.3mf' };
  const a = registry.registerFile('fixture', first);
  const b = registry.registerFile('fixture', second);
  assert.equal(registry.getFile(a), first);
  assert.equal(registry.getFile(b), second);
  assert.equal(registry.registerFile('fixture', first), a);
});

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== 'electron') return next(specifier, context);
    return { shortCircuit: true, url: 'data:text/javascript,export const dialog = {}' };
  },
});
const { dialog } = await import('electron');
const { CopyOperationManager } = await import('../src/main/features/copyOperations.ts');
hooks.deregister();

for (const mode of ['same path', 'hard link', 'different file', 'size mismatch', 'new', 'rename', 'cancel']) {
  test(`overwrite protects the source when copying to ${mode}`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'helper-copy-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = mode === 'same path' ? root : path.join(root, 'media');
    await mkdir(directory, { recursive: true });
    const source = path.join(root, 'part.3mf');
    const destination = path.join(directory, 'part.3mf');
    await writeFile(source, 'original');
    if (mode === 'hard link') await link(source, destination);
    if (['different file', 'size mismatch', 'rename', 'cancel'].includes(mode)) await writeFile(destination, 'old');
    Object.assign(dialog, {
      showOpenDialog: async () => ({ filePaths: [directory] }),
      showMessageBox: async () => ({ response: mode === 'cancel' ? 2 : mode === 'rename' ? 1 : 0 }),
    });
    const config = { get: () => ({}), update: async () => {} };
    const manager = new CopyOperationManager(config as never, () => null);
    const { operationId } = manager.start(source, mode === 'size mismatch' ? 9 : 8);
    await t.waitFor(() => assert.match(manager.get(operationId)!.status, /^(completed|failed|cancelled)$/));
    assert.equal(await readFile(source, 'utf8'), 'original');
    const kept = ['size mismatch', 'rename', 'cancel'].includes(mode);
    assert.equal(await readFile(destination, 'utf8'), kept ? 'old' : 'original');
    if (mode === 'rename') assert.equal(await readFile(path.join(directory, 'part (1).3mf'), 'utf8'), 'original');
    assert.equal((await readdir(directory)).length, mode === 'rename' ? 2 : 1);
    const success = ['new', 'rename', 'different file'].includes(mode);
    assert.equal(manager.get(operationId)?.status, success ? 'completed' : mode === 'cancel' ? 'cancelled' : 'failed');
  });
}
