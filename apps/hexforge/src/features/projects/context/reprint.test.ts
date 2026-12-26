import test from 'node:test';
import assert from 'node:assert/strict';
import type { Part, Project } from '@/api/projectTypes.ts';
import {
  applyOptimisticPartTransition,
  applyOptimisticProjectTransition,
  rollbackFieldEdits,
  rollbackTransition,
} from '@/features/projects/context/optimisticTransitions.ts';
import {
  buildDashboardLanes,
  getNextAction,
  getPartCounts,
  getWorkspaceTabForState,
} from '@/features/workflow/model/operations.ts';
import { getCollectionReportRows } from '@/features/reports/lib/collectionReportXlsx.ts';

const makePart = (id: string): Part => ({
  id,
  partNumber: 1,
  partName: 'Returned plate',
  primaryMaterial: 'PLA',
  primaryBrand: 'Generic',
  primaryOwnFilament: false,
  primaryEstimatedWeight: 20,
  primaryMaterialCost: 10,
  primaryServiceCost: 60,
  specialInstruction: 'Keep the same orientation.',
  checkedBy: 'Reviewer',
  printerName: 'Printer A',
  startedBy: 'Printing staff',
  removedBy: 'Printing staff',
  collectedBy: 'Collection staff',
  collectedByStudentNumber: '12345678',
  collectedAt: '2026-10-01T10:00:00.000Z',
  printStatus: 'COLLECTED',
  printRuns: [
    {
      id: 1,
      part_id: id,
      project_id: 'RETURN',
      machine_name: 'Printer A',
      started_by: 'Printing staff',
      ended_by: 'Printing staff',
      started_at: '2026-10-01T08:00:00.000Z',
      finished_at: '2026-10-01T09:00:00.000Z',
      outcome: 'PRINTED',
    },
  ],
});

const makeProject = (parts: Part[] = [makePart('returned')]): Project => ({
  id: 'RETURN',
  priorityNumber: 12,
  studentName: 'Test Student',
  studentNumber: '12345678',
  email: 'student@example.com',
  course: 'Test module',
  lecturer: 'Test lecturer',
  needsPayment: true,
  receiptNumber: 'ORIGINAL-RECEIPT',
  state: 'CLOSED',
  archived: true,
  createdAt: '2026-09-01T08:00:00.000Z',
  quoteSnapshot: {
    snapshot_version: 1,
    status: 'ISSUED',
    currency: 'ZAR',
    total_cost: 70,
    generated_at: '2026-09-01T09:00:00.000Z',
    line_summary: [],
  },
  parts,
});

const returnPart = (project: Project) =>
  applyOptimisticPartTransition([project], {
    projectId: project.id,
    partId: 'returned',
    action: 'RETURN_FOR_REPRINT',
    technicianName: 'Returns staff',
  })[0];

test('a collected return reopens an archived project in the normal swimlane', () => {
  const before = makeProject();
  const after = returnPart(before);
  const part = after.parts[0];

  assert.equal(after.state, 'IN_PRODUCTION');
  assert.equal(after.archived, false);
  assert.equal(part.printStatus, 'READY');
  for (const field of [
    'printerName',
    'startedBy',
    'removedBy',
    'collectedBy',
    'collectedByStudentNumber',
    'collectedAt',
  ] as const) {
    assert.equal(part[field], undefined);
  }
  assert.deepEqual(buildDashboardLanes([after]).readyToPrint, [after]);
  assert.equal(getWorkspaceTabForState(after.state), 'production');
  assert.equal(getNextAction(after), 'Start queued parts');
  assert.equal(getPartCounts(after).collected, 0);
  assert.deepEqual(getCollectionReportRows([after], '2026-10'), []);
  assert.equal(before.state, 'CLOSED');
  assert.equal(before.parts[0].printStatus, 'COLLECTED');
});

test('returning one part preserves other collections, payment, quote, priority and completed runs', () => {
  const before = makeProject([makePart('returned'), makePart('kept')]);
  const after = returnPart(before);

  assert.strictEqual(after.parts[1], before.parts[1]);
  assert.strictEqual(after.parts[0].printRuns, before.parts[0].printRuns);
  assert.strictEqual(after.quoteSnapshot, before.quoteSnapshot);
  assert.equal(after.receiptNumber, 'ORIGINAL-RECEIPT');
  assert.equal(after.priorityNumber, 12);
  assert.equal(after.parts[0].checkedBy, 'Reviewer');
  assert.equal(after.parts[0].primaryEstimatedWeight, 20);
  assert.equal(after.parts[0].specialInstruction, 'Keep the same orientation.');
  assert.equal(getPartCounts(after).collected, 1);
  assert.equal(getCollectionReportRows([after], '2026-10').length, 1);
  assert.equal(buildDashboardLanes([after]).readyToPrint.length, 1);
});

test('a reprint uses the standard start and finish actions with a new attempt', () => {
  const returned = returnPart(makeProject([makePart('returned'), makePart('kept')]));
  const started = applyOptimisticPartTransition([returned], {
    projectId: returned.id,
    partId: 'returned',
    action: 'START_PRINT',
    technicianName: 'Printing staff',
    machineName: 'Printer B',
  })[0];
  assert.equal(buildDashboardLanes([started]).printing.length, 1);
  assert.equal(started.parts[0].printRuns?.length, 2);
  assert.deepEqual(started.parts[0].printRuns?.[1], returned.parts[0].printRuns?.[0]);

  const finished = applyOptimisticPartTransition([started], {
    projectId: started.id,
    partId: 'returned',
    action: 'FINISH_PRINT',
    technicianName: 'Printing staff',
  })[0];
  assert.equal(finished.state, 'IN_PRODUCTION');
  assert.equal(finished.parts[0].printStatus, 'PRINTED');
  assert.equal(getNextAction(finished), 'Move to collection');
  assert.equal(finished.parts[1].printStatus, 'COLLECTED');
});

test('parts waiting in collection can also be sent back for reprint', () => {
  for (const printStatus of ['PRINTED', 'POST_PROCESSING'] as const) {
    const before = makeProject([{ ...makePart('returned'), printStatus }]);
    before.state = 'READY_FOR_COLLECTION';
    const after = returnPart(before);
    assert.equal(after.parts[0].printStatus, 'READY');
    assert.equal(buildDashboardLanes([after]).readyToPrint.length, 1);
  }
});

test('optimistic part collection advances project state to partially collected and closed', () => {
  const readyProject = makeProject([
    { ...makePart('part-1'), printStatus: 'PRINTED', collectedBy: undefined, collectedAt: undefined },
    { ...makePart('part-2'), printStatus: 'PRINTED', collectedBy: undefined, collectedAt: undefined },
  ]);
  readyProject.state = 'READY_FOR_COLLECTION';
  readyProject.archived = false;

  const afterFirst = applyOptimisticPartTransition([readyProject], {
    projectId: readyProject.id,
    partId: 'part-1',
    action: 'COLLECT_PART',
    technicianName: 'Desk staff',
  })[0];
  assert.equal(afterFirst.state, 'PARTIALLY_COLLECTED');
  assert.equal(afterFirst.parts[0].printStatus, 'COLLECTED');
  assert.equal(afterFirst.parts[1].printStatus, 'PRINTED');

  const afterSecond = applyOptimisticPartTransition([afterFirst], {
    projectId: readyProject.id,
    partId: 'part-2',
    action: 'COLLECT_PART',
    technicianName: 'Desk staff',
  })[0];
  assert.equal(afterSecond.state, 'CLOSED');
  assert.equal(afterSecond.parts[1].printStatus, 'COLLECTED');

  const partial = rollbackTransition(afterSecond, readyProject, 'part-1');
  assert.equal(partial.state, 'PARTIALLY_COLLECTED');
  assert.equal(partial.parts[0].printStatus, 'PRINTED');
  assert.equal(partial.parts[1].printStatus, 'COLLECTED');
  assert.deepEqual(rollbackTransition(partial, readyProject, 'part-2'), readyProject);

  // Out-of-order concurrent failure: part-2 captured optimistic PARTIALLY_COLLECTED before failing second.
  const afterPart1Fail = rollbackTransition(afterSecond, readyProject, 'part-1');
  const afterBothFail = rollbackTransition(afterPart1Fail, afterFirst, 'part-2');
  assert.equal(afterBothFail.state, 'READY_FOR_COLLECTION');
  assert.deepEqual(
    afterBothFail.parts.map((part) => part.printStatus),
    ['PRINTED', 'PRINTED'],
  );
});

test('rejected Finish Print rolls back part status and removes Move to Collection readiness locally', () => {
  const printingPart: Part = {
    ...makePart('active-part'),
    printStatus: 'PRINTING',
    removedBy: undefined,
    collectedBy: undefined,
    collectedAt: undefined,
    printRuns: [
      {
        id: 5,
        part_id: 'active-part',
        project_id: 'RETURN',
        machine_name: 'Printer A',
        started_by: 'Printing staff',
        started_at: '2026-10-02T08:00:00.000Z',
        outcome: null,
      },
    ],
  };
  const printedPart: Part = {
    ...makePart('done-part'),
    printStatus: 'PRINTED',
    collectedBy: undefined,
    collectedAt: undefined,
  };
  const before: Project = {
    ...makeProject([printingPart, printedPart]),
    state: 'IN_PRODUCTION',
    archived: false,
  };

  const optimistic = applyOptimisticPartTransition([before], {
    projectId: before.id,
    partId: 'active-part',
    action: 'FINISH_PRINT',
    technicianName: 'Printing staff',
  })[0];
  assert.equal(optimistic.parts[0].printStatus, 'PRINTED');
  assert.equal(getNextAction(optimistic), 'Move to collection');

  const rolledBack = rollbackTransition(optimistic, before, 'active-part');
  assert.equal(rolledBack.state, 'IN_PRODUCTION');
  assert.equal(rolledBack.parts[0].printStatus, 'PRINTING');
  assert.equal(rolledBack.parts[0].removedBy, undefined);
  assert.equal(rolledBack.parts[0].printRuns?.[0].outcome, null);
  assert.equal(getNextAction(rolledBack), 'Finish or fail active prints');
});

test('rejected project transition and failed field edits restore prior values while keeping newer edits', () => {
  const before: Project = {
    ...makeProject(),
    state: 'IN_PRODUCTION',
    printLabel: 'Shelf A',
    studentName: 'Original Student',
    course: 'COS 110',
  };
  const optimistic = applyOptimisticProjectTransition([before], {
    projectId: before.id,
    action: 'MARK_READY_FOR_COLLECTION',
    printLabel: 'Shelf B',
  })[0];
  assert.equal(optimistic.state, 'READY_FOR_COLLECTION');
  assert.equal(optimistic.printLabel, 'Shelf B');

  const rolledBackProject = rollbackTransition(optimistic, before);
  assert.equal(rolledBackProject.state, 'IN_PRODUCTION');
  assert.equal(rolledBackProject.printLabel, 'Shelf A');

  const edited = { ...before, studentName: 'Failed Edit', course: 'MRN 422' };
  const restored = rollbackFieldEdits(
    edited,
    { studentName: 'Original Student', course: 'COS 110' },
    new Set(['course']),
  );
  assert.equal(restored.studentName, 'Original Student');
  assert.equal(restored.course, 'MRN 422');
});
