/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure helpers for custom Payroll display ordering (ERP default, Social Security Insurance list,
 * and Saman Accounting list) and Excel column paste matching.
 *
 * IMPORTANT: These helpers ONLY affect display/print/export ordering and insured-only visibility.
 * They NEVER modify any payroll calculation formula.
 */

import type { Personnel } from '../types';

export type PayrollDisplaySortMode = 'erp' | 'insurance' | 'saman';
export type CustomListOrderKind = 'insurance' | 'saman';

const PERSIAN_DIGIT_MAP: Record<string, string> = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

export function toAsciiDigits(input: string): string {
  return String(input || '').replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_DIGIT_MAP[ch] ?? ch);
}

export function normalizeSortOrderValue(val: unknown): number | undefined {
  if (val === undefined || val === null) return undefined;
  const cleaned = toAsciiDigits(String(val)).trim();
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.floor(num);
}

export function normalizePersianOrderKey(input: string): string {
  return toAsciiDigits(String(input || ''))
    .replace(/[\u200c\u200d\u200e\u200f\u00a0]/g, ' ')
    .replace(/[يئ]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeCodeKey(input: string | undefined | null): string {
  return toAsciiDigits(String(input || ''))
    .replace(/[\s\-_.,/\\]/g, '')
    .trim()
    .toLowerCase();
}

function stripLeadingZeros(code: string): string {
  return code.replace(/^0+(?=\d)/, '');
}

/**
 * Stably sorts payroll rows according to the active display mode.
 * - 'erp': preserves original order unchanged.
 * - 'insurance' / 'saman': rows with a valid positive sortOrder come first (ascending);
 *   rows without a sortOrder appear at the end in their original relative order.
 */
export function sortPayrollRowsByMode<T>(
  rows: T[],
  mode: PayrollDisplaySortMode,
  getSortOrder: (row: T) => number | undefined
): T[] {
  if (mode === 'erp' || rows.length <= 1) {
    return [...rows];
  }
  return rows
    .map((row, idx) => ({
      row,
      idx,
      order: normalizeSortOrderValue(getSortOrder(row)),
    }))
    .sort((a, b) => {
      const aHas = a.order !== undefined;
      const bHas = b.order !== undefined;
      if (aHas && bHas) {
        if (a.order! !== b.order!) return a.order! - b.order!;
        return a.idx - b.idx;
      }
      if (aHas) return -1;
      if (bHas) return 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.row);
}

/**
 * Filters payroll rows to only insured personnel (insuranceDays > 0) when enabled.
 */
export function filterInsuredPayrollRows<T>(
  rows: T[],
  onlyInsured: boolean,
  getInsuranceDays: (row: T) => number
): T[] {
  if (!onlyInsured) return rows;
  return rows.filter((row) => Number(getInsuranceDays(row) || 0) > 0);
}

export interface PasteOrderMatchResult {
  matchedIds: string[];
  unmatchedLines: string[];
  duplicateLines: string[];
}

/**
 * Matches pasted Excel column lines (National ID, Insurance Code, Employee Code, or Full Name)
 * against active-period personnel, returning ordered personnel IDs and unmatched/duplicate reports.
 */
export function matchPastedOrderLines(
  rawText: string,
  periodPersonnel: Personnel[]
): PasteOrderMatchResult {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0 || periodPersonnel.length === 0) {
    return { matchedIds: [], unmatchedLines: lines, duplicateLines: [] };
  }

  // Build lookup indexes scoped strictly to the provided periodPersonnel
  const byNationalId = new Map<string, Personnel>();
  const byInsuranceCode = new Map<string, Personnel>();
  const byEmployeeCode = new Map<string, Personnel>();
  const byFullName = new Map<string, Personnel[]>();
  const nameTokensList: Array<{ person: Personnel; tokens: string[] }> = [];

  for (const p of periodPersonnel) {
    const nat = normalizeCodeKey(p.nationalId);
    if (nat) {
      byNationalId.set(nat, p);
      const natTrim = stripLeadingZeros(nat);
      if (natTrim && !byNationalId.has(natTrim)) byNationalId.set(natTrim, p);
    }

    const ins = normalizeCodeKey(p.insuranceCode);
    if (ins) {
      byInsuranceCode.set(ins, p);
      const insTrim = stripLeadingZeros(ins);
      if (insTrim && !byInsuranceCode.has(insTrim)) byInsuranceCode.set(insTrim, p);
    }

    const empCode = normalizeCodeKey(p.employeeCode);
    if (empCode) {
      byEmployeeCode.set(empCode, p);
      const empTrim = stripLeadingZeros(empCode);
      if (empTrim && !byEmployeeCode.has(empTrim)) byEmployeeCode.set(empTrim, p);
    }

    const attCode = normalizeCodeKey(p.attendanceCode);
    if (attCode && !byEmployeeCode.has(attCode)) {
      byEmployeeCode.set(attCode, p);
    }

    const first = normalizePersianOrderKey(p.firstName || '');
    const last = normalizePersianOrderKey(p.lastName || '');
    const fullDirect = normalizePersianOrderKey((p as any).fullName || '');
    const variants = new Set<string>();
    if (first || last) {
      variants.add(`${first} ${last}`.trim());
      variants.add(`${last} ${first}`.trim());
    }
    if (fullDirect) variants.add(fullDirect);

    for (const v of variants) {
      if (!v) continue;
      const list = byFullName.get(v) || [];
      if (!list.some((x) => x.id === p.id)) list.push(p);
      byFullName.set(v, list);
    }

    const combinedTokens = Array.from(
      new Set(`${first} ${last} ${fullDirect}`.split(' ').filter(Boolean))
    );
    if (combinedTokens.length > 0) {
      nameTokensList.push({ person: p, tokens: combinedTokens });
    }
  }

  const matchedIds: string[] = [];
  const matchedSet = new Set<string>();
  const unmatchedLines: string[] = [];
  const duplicateLines: string[] = [];

  for (const rawLine of lines) {
    // Support tab-separated pasted rows (take first non-empty cell or try each cell)
    const cells = rawLine
      .split('\t')
      .map((c) => c.trim())
      .filter(Boolean);
    const candidatesToTry = cells.length > 1 ? [...cells, rawLine] : [rawLine];

    let found: Personnel | undefined;

    for (const candidate of candidatesToTry) {
      const codeKey = normalizeCodeKey(candidate);
      const codeTrim = stripLeadingZeros(codeKey);

      if (codeKey) {
        found =
          byNationalId.get(codeKey) ||
          byNationalId.get(codeTrim) ||
          byInsuranceCode.get(codeKey) ||
          byInsuranceCode.get(codeTrim) ||
          byEmployeeCode.get(codeKey) ||
          byEmployeeCode.get(codeTrim);
        if (found) break;
      }

      const nameKey = normalizePersianOrderKey(candidate);
      if (nameKey) {
        const exactNameMatches = byFullName.get(nameKey);
        if (exactNameMatches && exactNameMatches.length === 1) {
          found = exactNameMatches[0];
          break;
        }
        // Fallback: unique token match (e.g. reversed or multi-part Persian name)
        const queryTokens = nameKey.split(' ').filter(Boolean);
        if (queryTokens.length >= 2) {
          const tokenMatches = nameTokensList.filter(({ tokens }) =>
            queryTokens.every((qt) => tokens.includes(qt))
          );
          if (tokenMatches.length === 1) {
            found = tokenMatches[0].person;
            break;
          }
        }
      }
    }

    if (!found) {
      unmatchedLines.push(rawLine);
    } else if (matchedSet.has(found.id)) {
      duplicateLines.push(rawLine);
    } else {
      matchedSet.add(found.id);
      matchedIds.push(found.id);
    }
  }

  return { matchedIds, unmatchedLines, duplicateLines };
}

/**
 * Assigns consecutive 1..N sort orders to an ordered list of personnel IDs.
 */
export function renumberSortOrders(orderedPersonnelIds: string[]): Record<string, number> {
  const result: Record<string, number> = {};
  orderedPersonnelIds.forEach((id, idx) => {
    if (id) result[id] = idx + 1;
  });
  return result;
}
