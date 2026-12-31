import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Personnel } from '../src/types.ts';
import {
  filterInsuredPayrollRows,
  matchPastedOrderLines,
  normalizeSortOrderValue,
  renumberSortOrders,
  sortPayrollRowsByMode,
} from '../src/utils/payrollSortOrder.ts';

function makePerson(overrides: Partial<Personnel>): Personnel {
  return {
    id: overrides.id || 'p-1',
    periodId: overrides.periodId || 'p-1',
    employeeCode: overrides.employeeCode || '101',
    firstName: overrides.firstName || 'علی',
    lastName: overrides.lastName || 'رضایی',
    nationalId: overrides.nationalId || '0012345678',
    insuranceCode: overrides.insuranceCode || '98765432',
    isActive: true,
    ...overrides,
  } as Personnel;
}

test('sortPayrollRowsByMode preserves ERP order and sorts Insurance / Saman lists with unnumbered at end', () => {
  const rows = [
    { id: 'a', insuranceSortOrder: undefined, samanSortOrder: 3 },
    { id: 'b', insuranceSortOrder: 2, samanSortOrder: undefined },
    { id: 'c', insuranceSortOrder: 1, samanSortOrder: 1 },
    { id: 'd', insuranceSortOrder: undefined, samanSortOrder: 2 },
  ];

  const erpSorted = sortPayrollRowsByMode(rows, 'erp', (r) => r.insuranceSortOrder);
  assert.deepEqual(
    erpSorted.map((r) => r.id),
    ['a', 'b', 'c', 'd']
  );

  const insSorted = sortPayrollRowsByMode(rows, 'insurance', (r) => r.insuranceSortOrder);
  assert.deepEqual(
    insSorted.map((r) => r.id),
    ['c', 'b', 'a', 'd']
  );

  const samanSorted = sortPayrollRowsByMode(rows, 'saman', (r) => r.samanSortOrder);
  assert.deepEqual(
    samanSorted.map((r) => r.id),
    ['c', 'd', 'a', 'b']
  );
});

test('filterInsuredPayrollRows hides non-insured rows and keeps footer totals consistent', () => {
  const rows = [
    { id: 'e1', insDays: 30, totalIns30: 3_000_000, workerIns7: 700_000 },
    { id: 'e2', insDays: 0, totalIns30: 0, workerIns7: 0 },
    { id: 'e3', insDays: 15, totalIns30: 1_500_000, workerIns7: 350_000 },
  ];

  const allRows = filterInsuredPayrollRows(rows, false, (r) => r.insDays);
  assert.equal(allRows.length, 3);

  const insuredOnly = filterInsuredPayrollRows(rows, true, (r) => r.insDays);
  assert.deepEqual(
    insuredOnly.map((r) => r.id),
    ['e1', 'e3']
  );
  const sumIns30 = insuredOnly.reduce((s, r) => s + r.totalIns30, 0);
  const sumIns7 = insuredOnly.reduce((s, r) => s + r.workerIns7, 0);
  assert.equal(sumIns30, 4_500_000);
  assert.equal(sumIns7, 1_050_000);
});

test('matchPastedOrderLines matches by nationalId, insuranceCode, employeeCode, and Persian/Arabic full names', () => {
  const personnel: Personnel[] = [
    makePerson({ id: 'emp-1', employeeCode: '1001', firstName: 'علی', lastName: 'کریمی', nationalId: '0011223344', insuranceCode: '55001122' }),
    makePerson({ id: 'emp-2', employeeCode: '1002', firstName: 'سارا', lastName: 'احمدی', nationalId: '0099887766', insuranceCode: '55009988' }),
    makePerson({ id: 'emp-3', employeeCode: '1003', firstName: 'محمد', lastName: 'حسینی', nationalId: '1234567890', insuranceCode: '55007766' }),
  ];

  // Paste includes Persian digits, Arabic ي/ك, reversed name, duplicate, and unknown line
  const pasted = [
    '۵۵۰۰۹۹۸۸',       // emp-2 by insuranceCode (Persian digits)
    'علي كريمي',       // emp-1 by Arabic ي/ك full name
    '1003',           // emp-3 by employeeCode
    '0099887766',     // duplicate emp-2 by nationalId
    'شخص ناموجود',    // unmatched
  ].join('\n');

  const res = matchPastedOrderLines(pasted, personnel);
  assert.deepEqual(res.matchedIds, ['emp-2', 'emp-1', 'emp-3']);
  assert.deepEqual(res.duplicateLines, ['0099887766']);
  assert.deepEqual(res.unmatchedLines, ['شخص ناموجود']);

  const numbered = renumberSortOrders(res.matchedIds);
  assert.deepEqual(numbered, {
    'emp-2': 1,
    'emp-1': 2,
    'emp-3': 3,
  });
});

test('normalizeSortOrderValue rejects zero, negatives, and blank strings', () => {
  assert.equal(normalizeSortOrderValue(''), undefined);
  assert.equal(normalizeSortOrderValue('0'), undefined);
  assert.equal(normalizeSortOrderValue(-5), undefined);
  assert.equal(normalizeSortOrderValue('۱۲'), 12);
  assert.equal(normalizeSortOrderValue(3.9), 3);
});

test('Regression: handleSaveShift preserves weekly shift assignments and guards locked period/month', () => {
  const payrollPath = path.resolve(process.cwd(), 'src/components/PayrollManagement.tsx');
  const src = fs.readFileSync(payrollPath, 'utf8');
  const startIdx = src.indexOf('const handleSaveShift = (e: React.FormEvent) => {');
  assert.ok(startIdx > 0, 'handleSaveShift must exist');
  const block = src.slice(startIdx, startIdx + 1200);

  assert.ok(block.includes('if (isPeriodLocked || isMonthLocked)'), 'handleSaveShift must guard locked period/month');
  assert.ok(
    !block.includes('shiftAssignmentsList.filter(a => a.shiftId !== editingShiftId'),
    'handleSaveShift must NOT wipe shiftAssignments when editing a shift'
  );
});

test('Regression: AttendanceForm uses getCircularMinutesDiff and guards handleReevaluateMonthErrors', () => {
  const attendancePath = path.resolve(process.cwd(), 'src/components/AttendanceForm.tsx');
  const src = fs.readFileSync(attendancePath, 'utf8');

  assert.ok(src.includes('getCircularMinutesDiff(actualMin, startMin)'), 'auto-correct must use getCircularMinutesDiff');
  const reevalIdx = src.indexOf('const handleReevaluateMonthErrors = () => {');
  assert.ok(reevalIdx > 0, 'handleReevaluateMonthErrors must exist');
  const reevalBlock = src.slice(reevalIdx, reevalIdx + 250);
  assert.ok(reevalBlock.includes('if (isMonthLocked)'), 'handleReevaluateMonthErrors must guard isMonthLocked');
});
