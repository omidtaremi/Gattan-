/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Product Sale Price History Panel.
 * Displays complete chronological sale price changes (manual edits, Excel imports,
 * COGS pricing approvals, and Sepidar price syncs) with Jalali timestamp, diff, and source badge.
 */

import React, { useMemo } from 'react';
import { History, TrendingUp, TrendingDown, Minus, Tag } from 'lucide-react';
import type { Product, ProductSalePriceChangeSource } from '../types';
import { getEffectiveProductSalePriceHistory } from '../shared/productSalePriceHistory';
import { formatWithCommas, toPersianDigits } from '../utils/persianUtils';

interface SalePriceHistorySectionProps {
  product: Pick<Product, 'id' | 'name' | 'code' | 'salePrice' | 'salePriceHistory'>;
  compact?: boolean;
}

const SOURCE_BADGE_CLASSES: Record<ProductSalePriceChangeSource, string> = {
  manual: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30',
  excel_import: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  cogs_pricing: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  sepidar_sync: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  initial: 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30',
};

export const SalePriceHistorySection: React.FC<SalePriceHistorySectionProps> = ({
  product,
  compact = false,
}) => {
  const rows = useMemo(() => getEffectiveProductSalePriceHistory(product), [product]);
  const realChangesCount = useMemo(
    () => rows.filter((r) => !r.isVirtualBaseline && r.previousPrice !== null).length,
    [rows]
  );
  const latestRealChange = useMemo(
    () => rows.find((r) => !r.isVirtualBaseline && r.previousPrice !== null) || null,
    [rows]
  );

  return (
    <div
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 ${
        compact ? 'p-3' : 'p-4'
      } space-y-3 text-right`}
      dir="rtl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <History className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-black text-slate-800 dark:text-slate-100">
              تاریخچه قیمت فروش محصول نهایی
            </h4>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              {product.name ? `سوابق تغییر قیمت فروش برای «${product.name}»` : 'سوابق تغییر قیمت فروش'} · مبالغ به ریال
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold text-slate-700 dark:text-slate-200">
            <Tag className="w-3 h-3 text-emerald-500" />
            <span>قیمت فعلی:</span>
            <span className="font-mono font-black text-emerald-600 dark:text-emerald-400">
              {formatWithCommas(product.salePrice || 0)}
            </span>
            <span className="text-slate-400">ریال</span>
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold text-slate-600 dark:text-slate-300">
            {toPersianDigits(realChangesCount)} تغییر ثبت‌شده
          </span>
          {latestRealChange && latestRealChange.priceDiff !== 0 && (
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-mono font-bold ${
                latestRealChange.priceDiff > 0
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
              }`}
            >
              {latestRealChange.priceDiff > 0 ? (
                <TrendingUp className="w-3 h-3" />
              ) : (
                <TrendingDown className="w-3 h-3" />
              )}
              <span>
                آخرین تغییر: {latestRealChange.priceDiff > 0 ? '+' : ''}
                {formatWithCommas(latestRealChange.priceDiff)}
                {latestRealChange.priceDiffPercent !== null
                  ? ` (${latestRealChange.priceDiffPercent > 0 ? '+' : ''}${toPersianDigits(latestRealChange.priceDiffPercent)}٪)`
                  : ''}
              </span>
            </span>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          هنوز قیمت فروشی برای این محصول ثبت نشده است.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800 text-right text-[11px]">
            <thead className="bg-slate-100/80 dark:bg-slate-900 text-slate-600 dark:text-slate-400">
              <tr>
                <th className="px-3 py-2.5 font-bold">تاریخ و ساعت</th>
                <th className="px-3 py-2.5 font-bold text-left">قیمت قبلی</th>
                <th className="px-3 py-2.5 font-bold text-left">قیمت جدید</th>
                <th className="px-3 py-2.5 font-bold text-left">میزان تغییر</th>
                <th className="px-3 py-2.5 font-bold">منبع تغییر</th>
                <th className="px-3 py-2.5 font-bold">کاربر / توضیح</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-slate-700 dark:text-slate-200">
              {rows.map((entry) => {
                const badgeCls =
                  SOURCE_BADGE_CLASSES[entry.source] || SOURCE_BADGE_CLASSES.initial;
                const isUp = entry.priceDiff > 0;
                const isDown = entry.priceDiff < 0;
                return (
                  <tr
                    key={entry.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {toPersianDigits(entry.changedAtJalali)}
                    </td>
                    <td className="px-3 py-2.5 text-left font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {entry.previousPrice !== null ? formatWithCommas(entry.previousPrice) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-left font-mono font-black text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                      {formatWithCommas(entry.newPrice)}
                    </td>
                    <td className="px-3 py-2.5 text-left font-mono whitespace-nowrap">
                      {entry.previousPrice === null ? (
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <Minus className="w-3 h-3" /> پایه
                        </span>
                      ) : (
                        <span
                          className={`inline-flex items-center gap-1 font-bold ${
                            isUp
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : isDown
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {isUp ? (
                            <TrendingUp className="w-3 h-3" />
                          ) : isDown ? (
                            <TrendingDown className="w-3 h-3" />
                          ) : (
                            <Minus className="w-3 h-3" />
                          )}
                          <span>
                            {isUp ? '+' : ''}
                            {formatWithCommas(entry.priceDiff)}
                            {entry.priceDiffPercent !== null
                              ? ` (${isUp ? '+' : ''}${toPersianDigits(entry.priceDiffPercent)}٪)`
                              : ''}
                          </span>
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-bold ${badgeCls}`}
                      >
                        {entry.sourceLabel}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[10.5px] text-slate-500 dark:text-slate-400 max-w-xs">
                      <div className="flex flex-wrap items-center gap-x-1.5">
                        {entry.changedBy && (
                          <span className="font-bold text-slate-700 dark:text-slate-200">
                            {entry.changedBy}
                          </span>
                        )}
                        {entry.changedBy && entry.note && <span>·</span>}
                        {entry.note && <span>{entry.note}</span>}
                        {!entry.changedBy && !entry.note && <span>—</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
