/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Saman-style pagination bar for Sepidar POS Management tables.
 * Matches `SamanDocumentsReportPanel.tsx`: page size selector [50, 100, 200, 500],
 * "نمایش X تا Y از Z ..." summary, and First / Prev / Page X of Y / Next / Last controls.
 */

import React from 'react';

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
function toPersianDigits(input: string): string {
  return input.replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

export const SEPIDAR_PAGE_SIZE_OPTIONS = [50, 100, 200, 500] as const;

export interface SepidarPaginationBarProps {
  page: number;
  pageSize: number;
  total: number;
  loading?: boolean;
  itemLabel?: string;
  pageSizeOptions?: readonly number[];
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextPageSize: number) => void;
}

export const SepidarPaginationBar: React.FC<SepidarPaginationBarProps> = ({
  page,
  pageSize,
  total,
  loading = false,
  itemLabel = 'رکورد',
  pageSizeOptions = SEPIDAR_PAGE_SIZE_OPTIONS,
  onPageChange,
  onPageSizeChange,
}) => {
  const safeTotal = Math.max(0, Number(total || 0));
  const safePageSize = Math.max(1, Number(pageSize || 100));
  const totalPages = Math.max(1, Math.ceil(safeTotal / safePageSize));
  const currentPage = Math.min(Math.max(1, Number(page || 1)), totalPages);
  const rangeStart = safeTotal === 0 ? 0 : (currentPage - 1) * safePageSize + 1;
  const rangeEnd = Math.min(safeTotal, currentPage * safePageSize);

  return (
    <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3 text-xs print:hidden">
      <div className="text-slate-600 dark:text-slate-400">
        نمایش{' '}
        <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
          {toPersianDigits(rangeStart.toLocaleString('en-US'))} تا{' '}
          {toPersianDigits(rangeEnd.toLocaleString('en-US'))}
        </strong>{' '}
        از{' '}
        <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
          {toPersianDigits(safeTotal.toLocaleString('en-US'))}
        </strong>{' '}
        {itemLabel}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
          <span>تعداد در صفحه:</span>
          <select
            value={safePageSize}
            disabled={loading}
            onChange={(e) => {
              const nextSize = Number(e.target.value) || 100;
              onPageSizeChange(nextSize);
            }}
            className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-100 disabled:opacity-50"
          >
            {pageSizeOptions.map((sz) => (
              <option key={sz} value={sz}>
                {toPersianDigits(String(sz))}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={loading || currentPage <= 1}
            onClick={() => onPageChange(1)}
            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            اول
          </button>
          <button
            type="button"
            disabled={loading || currentPage <= 1}
            onClick={() => onPageChange(Math.max(1, currentPage - 1))}
            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            قبلی
          </button>
          <span className="px-2.5 py-1 font-bold text-slate-700 dark:text-slate-200 tabular-nums">
            صفحه {toPersianDigits(String(currentPage))} از {toPersianDigits(String(totalPages))}
          </span>
          <button
            type="button"
            disabled={loading || currentPage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            بعدی
          </button>
          <button
            type="button"
            disabled={loading || currentPage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            آخر
          </button>
        </div>
      </div>
    </div>
  );
};
