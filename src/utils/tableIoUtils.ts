import { decodeFileBuffer, parseCSVText } from './csvUtils';

/**
 * Exports an array of flat Persian-keyed objects to an RTL-friendly .xlsx workbook.
 * Dynamically loads `xlsx` only when the user actually triggers an export.
 */
export async function exportRowsToExcel(
  rows: Record<string, string | number | boolean | null | undefined>[],
  sheetName: string,
  fileName: string
): Promise<void> {
  const XLSX = await import('xlsx');
  const safeSheetName = (sheetName || 'گزارش').replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet1';
  const safeRows = rows.length > 0 ? rows : [{ 'پیام': 'اطلاعاتی برای خروجی وجود ندارد' }];
  const ws = XLSX.utils.json_to_sheet(safeRows);
  ws['!views'] = [{ RTL: true }];
  const keys = Object.keys(safeRows[0] || {});
  ws['!cols'] = keys.map(k => ({ wch: Math.max(16, Math.min(38, k.length + 10)) }));
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.utils.book_append_sheet(wb, ws, safeSheetName);
  const finalName = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  XLSX.writeFile(wb, finalName);
}

/**
 * Downloads a ready-to-fill Excel (.xlsx) sample template with Persian headers and optional sample rows.
 * Dynamically loads `xlsx` only when the user clicks download template.
 */
export async function downloadTemplateExcel(
  headers: string[],
  sampleRows: Record<string, string | number>[],
  sheetName: string,
  fileName: string
): Promise<void> {
  const XLSX = await import('xlsx');
  const safeSheetName = (sheetName || 'قالب_نمونه').replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Template';
  const rowsToWrite =
    sampleRows.length > 0
      ? sampleRows
      : [Object.fromEntries(headers.map(h => [h, '']))];
  const ws = XLSX.utils.json_to_sheet(rowsToWrite, { header: headers });
  ws['!views'] = [{ RTL: true }];
  ws['!cols'] = headers.map(h => ({ wch: Math.max(18, Math.min(36, h.length + 10)) }));
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.utils.book_append_sheet(wb, ws, safeSheetName);
  const finalName = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  XLSX.writeFile(wb, finalName);
}

/**
 * Reads an uploaded .xlsx, .xls, or .csv file into normalized array of key-value records.
 */
export async function readSpreadsheetRows(file: File): Promise<Record<string, string>[]> {
  const buffer = await file.arrayBuffer();
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const text = decodeFileBuffer(buffer);
    const matrix = parseCSVText(text);
    if (matrix.length < 2) return [];
    const headers = matrix[0].map(h => h.trim());
    return matrix
      .slice(1)
      .filter(r => r.some(cell => String(cell ?? '').trim() !== ''))
      .map(r => {
        const obj: Record<string, string> = {};
        headers.forEach((h, idx) => {
          if (h) obj[h] = String(r[idx] ?? '').trim();
        });
        return obj;
      });
  }

  const XLSX = await import('xlsx');
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  return rawRows
    .map(row => {
      const normalized: Record<string, string> = {};
      Object.entries(row).forEach(([k, v]) => {
        const cleanKey = String(k).trim();
        if (cleanKey) normalized[cleanKey] = String(v ?? '').trim();
      });
      return normalized;
    })
    .filter(row => Object.values(row).some(v => v !== ''));
}

export function normalizeSpreadsheetHeader(key: string): string {
  return String(key || '')
    .replace(/\uFEFF/g, '')
    .replace(/\u200C/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/[أإآ]/g, 'ا')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * Checks whether a spreadsheet row contains any of the candidate column headers (even if cell is empty).
 */
export function hasRowHeader(row: Record<string, string>, keys: string[]): boolean {
  const normalizedKeys = Object.keys(row).map(normalizeSpreadsheetHeader);
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key)) return true;
    const target = normalizeSpreadsheetHeader(key);
    if (target && normalizedKeys.some(k => k === target || k.includes(target))) {
      return true;
    }
  }
  return false;
}

/**
 * Picks the first non-empty string value from a row using multiple candidate column headers.
 */
export function pickRowField(row: Record<string, string>, keys: string[]): string {
  const normalizedEntries = Object.entries(row).map(([k, v]) => [normalizeSpreadsheetHeader(k), v] as const);

  // Pass 1: Exact normalized header matches (strict precedence so empty exact cells don't steal from unrelated columns)
  let foundExactHeader = false;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      foundExactHeader = true;
      const val = String(row[key] ?? '').trim();
      if (val !== '') return val;
      continue;
    }
    const target = normalizeSpreadsheetHeader(key);
    if (!target) continue;
    const exactHit = normalizedEntries.find(([k]) => k === target);
    if (exactHit) {
      foundExactHeader = true;
      const val = String(exactHit[1] ?? '').trim();
      if (val !== '') return val;
    }
  }

  if (foundExactHeader) return '';

  // Pass 2: Partial header fallback only when no exact header existed in the sheet
  for (const key of keys) {
    const target = normalizeSpreadsheetHeader(key);
    if (!target) continue;
    const partialHit = normalizedEntries.find(([k]) => k.includes(target));
    if (partialHit && String(partialHit[1] ?? '').trim() !== '') {
      return String(partialHit[1]).trim();
    }
  }
  return '';
}

