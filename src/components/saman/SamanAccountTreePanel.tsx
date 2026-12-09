/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * گزارش درختی سرفصل‌های حسابداری سامان: کل (kol) ← معین (moin) ← تفصیلی (tafsili)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  Download,
  FolderTree,
  RefreshCw,
  Search,
} from 'lucide-react';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import { fetchSamanAccountTree } from '../../services/samanService';
import type {
  SamanAccountTreeKolNode,
  SamanAccountTreeReportResponse,
} from '../../shared/samanAccounting';

interface SamanAccountTreePanelProps {
  activeBranchId: string;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

export const SamanAccountTreePanel: React.FC<SamanAccountTreePanelProps> = ({ activeBranchId }) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SamanAccountTreeReportResponse | null>(null);
  const [search, setSearch] = useState('');
  const [openKols, setOpenKols] = useState<Record<string, boolean>>({});
  const [openMoins, setOpenMoins] = useState<Record<string, boolean>>({});

  const loadTree = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanAccountTree(activeBranchId);
      setData(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت گزارش درختی سرفصل‌های سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, feedback]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const filteredKols = useMemo<SamanAccountTreeKolNode[]>(() => {
    const all = data?.kols || [];
    const q = search.trim().toLowerCase();
    if (!q) return all;

    const result: SamanAccountTreeKolNode[] = [];
    for (const kol of all) {
      const kolMatch =
        kol.kolCode.toLowerCase().includes(q) || kol.title.toLowerCase().includes(q);
      if (kolMatch) {
        result.push(kol);
        continue;
      }
      const matchedMoins = [];
      for (const moin of kol.moins) {
        const moinMatch =
          moin.moinCode.toLowerCase().includes(q) || moin.title.toLowerCase().includes(q);
        if (moinMatch) {
          matchedMoins.push(moin);
          continue;
        }
        const matchedTafs = moin.tafsilis.filter(
          (t) =>
            t.tafsiliId.toLowerCase().includes(q) ||
            (t.tafsiliCode || '').toLowerCase().includes(q) ||
            t.title.toLowerCase().includes(q)
        );
        if (matchedTafs.length > 0) {
          matchedMoins.push({ ...moin, tafsilis: matchedTafs });
        }
      }
      if (matchedMoins.length > 0) {
        result.push({
          ...kol,
          moins: matchedMoins,
          tafsiliCount: matchedMoins.reduce((acc, m) => acc + m.tafsilis.length, 0),
        });
      }
    }
    return result;
  }, [data, search]);

  const expandAll = () => {
    const kMap: Record<string, boolean> = {};
    const mMap: Record<string, boolean> = {};
    for (const k of filteredKols) {
      kMap[k.kolCode] = true;
      for (const m of k.moins) {
        mMap[`${k.kolCode}:${m.moinCode}`] = true;
      }
    }
    setOpenKols(kMap);
    setOpenMoins(mMap);
  };

  const collapseAll = () => {
    setOpenKols({});
    setOpenMoins({});
  };

  const handleExportCsv = () => {
    if (filteredKols.length === 0) {
      feedback.warning('داده‌ای برای خروجی وجود ندارد.');
      return;
    }
    const rows: Array<Array<string | number | null | undefined>> = [];
    for (const k of filteredKols) {
      if (k.moins.length === 0) {
        rows.push([k.goroohCode || '', k.kolCode, k.title, '', '', '', '', '']);
        continue;
      }
      for (const m of k.moins) {
        if (m.tafsilis.length === 0) {
          rows.push([m.goroohCode || k.goroohCode || '', k.kolCode, k.title, m.moinCode, m.title, '', '', '']);
          continue;
        }
        for (const t of m.tafsilis) {
          rows.push([
            t.goroohCode || m.goroohCode || k.goroohCode || '',
            k.kolCode,
            k.title,
            m.moinCode,
            m.title,
            t.tafsiliId,
            t.tafsiliCode || '',
            t.title,
          ]);
        }
      }
    }
    downloadCsv(
      `saman-account-tree-${activeBranchId}.csv`,
      ['گروه', 'کد کل', 'عنوان کل', 'کد معین', 'عنوان معین', 'شناسه تفصیلی', 'کد تفصیلی', 'عنوان تفصیلی'],
      rows
    );
  };

  const isSearching = search.trim().length > 0;

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: 'تعداد حساب‌های کل (kol)',
            value: toPersianDigits(String(data?.counts.kolCount ?? 0)),
            tone: 'info',
          },
          {
            label: 'تعداد حساب‌های معین (moin)',
            value: toPersianDigits(String(data?.counts.moinCount ?? 0)),
            tone: 'success',
          },
          {
            label: 'تعداد حساب‌های تفصیلی (tafsili)',
            value: toPersianDigits(String(data?.counts.tafsiliCount ?? 0)),
            tone: 'default',
          },
        ]}
      />

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-emerald-600" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                گزارش درختی سرفصل‌های سامان (کل ← معین ← تفصیلی)
              </h3>
              <p className="text-[11px] text-slate-500">
                ساختار سلسله‌مراتبی جداول kol، moin و tafsili منتقل‌شده از دیتابیس سامان (مستقل از کدینگ ERP)
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ErpButton variant="secondary" size="sm" onClick={expandAll}>
              باز کردن همه
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={collapseAll}>
              بستن همه
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadTree()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جستجو در کد یا عنوان کل، معین یا تفصیلی..."
            className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
        {loading && filteredKols.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">در حال بارگذاری درخت سرفصل‌ها...</div>
        ) : filteredKols.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            سرفصلی یافت نشد. پس از اجرای همگام‌سازی جداول کل/معین/تفصیلی از عامل ویندوزی سامان، درخت حساب‌ها اینجا نمایش داده می‌شود.
          </div>
        ) : (
          filteredKols.map((kol) => {
            const kolExpanded = isSearching || Boolean(openKols[kol.kolCode]);
            return (
              <div
                key={kol.kolCode}
                className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
              >
                {/* Level 1: Kol */}
                <button
                  type="button"
                  onClick={() => setOpenKols((prev) => ({ ...prev, [kol.kolCode]: !prev[kol.kolCode] }))}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between gap-2 text-right transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {kolExpanded ? (
                      <ChevronDown className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-black bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                      کل {toPersianDigits(kol.kolCode)}
                    </span>
                    <span className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                      {kol.title}
                    </span>
                    {kol.goroohCode && (
                      <span className="text-[10px] font-mono text-slate-400">
                        (گروه {toPersianDigits(kol.goroohCode)})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 shrink-0">
                    <span>{toPersianDigits(String(kol.moins.length))} معین</span>
                    <span>·</span>
                    <span>{toPersianDigits(String(kol.tafsiliCount))} تفصیلی</span>
                  </div>
                </button>

                {/* Level 2: Moin */}
                {kolExpanded && (
                  <div className="p-2 pr-6 space-y-1.5 bg-white dark:bg-slate-900">
                    {kol.moins.length === 0 ? (
                      <div className="text-[11px] text-slate-400 py-1 px-2">حساب معینی زیرمجموعه این کل ثبت نشده است.</div>
                    ) : (
                      kol.moins.map((moin) => {
                        const mKey = `${kol.kolCode}:${moin.moinCode}`;
                        const moinExpanded = isSearching || Boolean(openMoins[mKey]);
                        return (
                          <div
                            key={mKey}
                            className="rounded-lg border border-slate-200/80 dark:border-slate-800 overflow-hidden"
                          >
                            <button
                              type="button"
                              onClick={() => setOpenMoins((prev) => ({ ...prev, [mKey]: !prev[mKey] }))}
                              className="w-full px-3 py-2 bg-sky-50/40 dark:bg-sky-950/20 hover:bg-sky-50 dark:hover:bg-sky-950/40 flex items-center justify-between gap-2 text-right transition-colors"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {moinExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                                ) : (
                                  <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                )}
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                                  معین {toPersianDigits(moin.moinCode)}
                                </span>
                                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                                  {moin.title}
                                </span>
                              </div>
                              <span className="text-[10px] text-slate-500 shrink-0">
                                {toPersianDigits(String(moin.tafsilis.length))} تفصیلی
                              </span>
                            </button>

                            {/* Level 3: Tafsili */}
                            {moinExpanded && (
                              <div className="divide-y divide-slate-100 dark:divide-slate-800/80 pr-5 bg-white dark:bg-slate-950/50">
                                {moin.tafsilis.length === 0 ? (
                                  <div className="text-[11px] text-slate-400 py-1.5 px-3">
                                    تفصیلی زیرمجموعه‌ای ثبت نشده است.
                                  </div>
                                ) : (
                                  moin.tafsilis.map((taf) => (
                                    <div
                                      key={taf.tafsiliId}
                                      className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-900"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                          تفصیلی {toPersianDigits(taf.tafsiliCode || taf.tafsiliId)}
                                        </span>
                                        <span className="text-slate-800 dark:text-slate-200 truncate">{taf.title}</span>
                                      </div>
                                      <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                        id: {toPersianDigits(taf.tafsiliId)}
                                      </span>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default SamanAccountTreePanel;
