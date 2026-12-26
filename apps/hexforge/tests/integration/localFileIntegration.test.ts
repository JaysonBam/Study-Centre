import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project } from '@/api/projectTypes.ts';
import { runSequentialImports } from '@/features/local-files/actions/importSequence.ts';
import { isImportEligibleFilename } from '@/features/local-files/actions/projectFileImport.ts';
import { findLinkedLocalFile, isFileLinkedToParts, normalizeSourceFilePath, sourceFileName } from '@/features/local-files/model/sourceFileLink.ts';
import type { LocalProjectFile } from '@study-centre/contracts/helper';
import { getExpectedWorkflowFolder, projectExpectsTbc, projectFolderDescriptor } from '@/features/local-files/actions/projectFolderWorkflow.ts';
import { getAvailableProjectFiles, setCachedProjectFiles } from '@/features/local-files/actions/projectLocalFileAvailability.ts';
import type { LocalHelperClient } from '@/api/helper.ts';

test('only existing parser formats are import eligible', () => {
  assert.equal(isImportEligibleFilename('model.3mf'), true);
  assert.equal(isImportEligibleFilename('print.gcode.3mf'), true);
  assert.equal(isImportEligibleFilename('print.ufp'), true);
  assert.equal(isImportEligibleFilename('model.stl'), false);
  assert.equal(isImportEligibleFilename('print.gcode'), false);
});

test('Import all processes files sequentially', async () => {
  const order: string[] = [];
  let active = 0;
  const completed = await runSequentialImports(['first', 'second', 'third'], async (name) => {
    active += 1;
    assert.equal(active, 1);
    order.push(name);
    await Promise.resolve();
    active -= 1;
    return name !== 'second';
  });
  assert.deepEqual(order, ['first', 'second', 'third']);
  assert.equal(completed, 2);
});

test('repeated imports are processed intentionally', async () => {
  const imported: string[] = [];
  const completed = await runSequentialImports(['plate.3mf', 'plate.3mf'], async (filename) => {
    imported.push(filename);
    return true;
  });
  assert.deepEqual(imported, ['plate.3mf', 'plate.3mf']);
  assert.equal(completed, 2);
});

test('source file links match stable project-relative paths', () => {
  const file = { relativePath: 'plates\\Widget.gcode.3mf' } as LocalProjectFile;
  const linkedPart = { sourceFilePath: 'plates/widget.gcode.3mf' } as Project['parts'][number];
  assert.equal(normalizeSourceFilePath(file.relativePath), 'plates/widget.gcode.3mf');
  assert.equal(isFileLinkedToParts(file, [linkedPart]), true);
  assert.equal(findLinkedLocalFile('plates/widget.gcode.3mf', [file]), file);
  assert.equal(sourceFileName(linkedPart.sourceFilePath as string), 'widget.gcode.3mf');
});

test('local workflow folder follows archive and print progress without changing project workflow', () => {
  const project = { id: 'ABCDE', priorityNumber: 1, studentName: 'A', studentNumber: '12345678', course: 'COS110', state: 'REVIEW', archived: false, parts: [] } as unknown as Project;
  assert.equal(getExpectedWorkflowFolder(project), 'to_be_printed');
  assert.equal(projectExpectsTbc(project), true);
  project.state = 'IN_PRODUCTION';
  project.parts = [{ printStatus: 'PRINTING' }] as Project['parts'];
  assert.equal(getExpectedWorkflowFolder(project), 'currently_printing');
  assert.equal(projectExpectsTbc(project), false);
  project.parts = [{ printStatus: 'PRINTED' }, { printStatus: 'POST_PROCESSING' }] as Project['parts'];
  assert.equal(getExpectedWorkflowFolder(project), 'completed_prints');
  project.archived = true;
  assert.equal(getExpectedWorkflowFolder(project), 'do_not_print');
});

test('seeded local file cache avoids duplicate helper scans until forced refresh', async () => {
  const project = { id: 'CACHE', priorityNumber: 9, studentName: 'Cache Student', studentNumber: '12345678', course: 'COS110', state: 'IN_PRODUCTION', archived: false, parts: [] } as unknown as Project;
  const cachedFile = { fileId: 'f'.repeat(64), filename: 'plate.gcode.3mf', relativePath: 'plate.gcode.3mf', relativeDirectory: '', size: 10, modifiedAt: '2026-10-01T00:00:00.000Z', kind: 'gcode.3mf', group: 'print_ready', importEligible: true } as LocalProjectFile;
  let calls = 0;
  const client = {
    baseUrl: 'http://127.0.0.1:47821/v1',
    resolveProject: async () => {
      calls += 1;
      return { status: 'matched', projectKey: 'key-1', folderName: 'P9 Cache Student u12345678', relativePath: 'P9 Cache Student u12345678', workflowFolder: 'to_be_printed', sync: { isInSync: true, expectedWorkflowFolder: 'to_be_printed', expectedFolderName: 'P9 Cache Student u12345678', locationMismatch: false, nameMismatch: false, suggestedActionLabel: 'Folder is in sync' } };
    },
    listProjectFiles: async () => ({ folderName: 'P9', relativePath: 'P9', totalFiles: 1, counts: { model: 0, print_ready: 1 }, truncated: false, files: [cachedFile] }),
  } as unknown as LocalHelperClient;

  setCachedProjectFiles(projectFolderDescriptor(project), client, [cachedFile]);
  const reused = await getAvailableProjectFiles(project, client, false);
  assert.equal(reused.length, 1);
  assert.equal(calls, 0);

  const refreshed = await getAvailableProjectFiles(project, client, true);
  assert.equal(refreshed.length, 1);
  assert.equal(calls, 1);
});
