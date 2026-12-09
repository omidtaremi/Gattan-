/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * گزارش جدول پرسنل سامان (`personel`)
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Search, Users } from 'lucide-react';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import { fetchSamanPersonel } from '../../services/samanService';
import type { SamanPersonelReportResponse } from '../../shared/samanAccounting';

interface SamanPersonnelReportPanelProps {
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

export const SamanPersonnelReportPanel: React.FC<SamanPersonnelReportPanelProps> = ({
  activeBranchId,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SamanPersonelReportResponse | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const loadPersonel = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanPersonel(
        {
          search: search.trim() || undefined,
          statusFilter,
        },
        activeBranchId
      );
      setData(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت گزارش پرسنل سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, search, statusFilter, feedback]);

  useEffect(() => {
    void loadPersonel();
  }, [loadPersonel]);

  const handleExportCsv = () => {
    const recs = data?.records || [];
    if (recs.length === 0) {
      feedback.warning('رکوردی برای خروجی وجود ندارد.');
      return;
    }
    downloadCsv(
      `saman-personel-${activeBranchId}.csv`,
      ['شناسه', 'کد پرسنلی', 'نام و نام خانوادگی', 'کد ملی', 'تلفن / موبایل', 'سمت', 'واحد / بخش', 'وضعیت'],
      recs.map((r) => [
        r.personelId,
        r.personelCode || '',
        r.fullName,
        r.nationalCode || '',
        r.mobile || '',
        r.positionTitle || '',
        r.department || '',
        r.isActive === false ? 'غیرفعال' : r.isActive === true ? 'فعال' : 'نامشخص',
      ])
    );
  };

  const records = data?.records || [];

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: 'کل پرسنل منتقل‌شده از سامان',
            value: toPersianDigits(String(data?.counts.total ?? 0)),
            tone: 'info',
          },
          {
            label: 'فعال / بدون محدودیت',
            value: toPersianDigits(String(data?.counts.active ?? 0)),
            tone: 'success',
          },
          {
            label: 'غیرفعال',
            value: toPersianDigits(String(data?.counts.inactive ?? 0)),
            tone: 'default',
          },
        ]}
      />

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                گزارش جدول پرسنل سامان (personel)
              </h3>
              <p className="text-[11px] text-slate-500">
                اطلاعات پرسنلی خوانده‌شده از جدول personel فایل .sda سامان (فقط‌خواندنی و مستقل از اطلاعات پرسنل ERP)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadPersonel()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="sm:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو بر اساس نام، کد پرسنلی، کد ملی، موبایل، سمت..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="active">فقط فعال</option>
            <option value="inactive">فقط غیرفعال</option>
          </select>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2.5 px-3 text-center font-black">#</th>
                <th className="py-2.5 px-3 text-right font-black">شناسه (id)</th>
                <th className="py-2.5 px-3 text-right font-black">کد پرسنلی</th>
                <th className="py-2.5 px-3 text-right font-black">نام و نام خانوادگی</th>
                <th className="py-2.5 px-3 text-right font-black">کد ملی</th>
                <th className="py-2.5 px-3 text-right font-black">موبایل / تلفن</th>
                <th className="py-2.5 px-3 text-right font-black">سمت</th>
                <th className="py-2.5 px-3 text-right font-black">واحد / بخش</th>
                <th className="py-2.5 px-3 text-center font-black">وضعیت</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    در حال بارگذاری اطلاعات پرسنل سامان...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    رکوردی از جدول پرسنل سامان یافت نشد.
                  </td>
                </tr>
              ) : (
                records.map((rec, idx) => (
                  <tr key={rec.personelId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 text-center font-mono text-slate-400">
                      {toPersianDigits(String(idx + 1))}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400">
                      {toPersianDigits(rec.personelId)}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-800 dark:text-slate-200">
                      {rec.personelCode ? toPersianDigits(rec.personelCode) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-black text-slate-900 dark:text-slate-100">
                      {rec.fullName}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {rec.nationalCode ? toPersianDigits(rec.nationalCode) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {rec.mobile ? toPersianDigits(rec.mobile) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                      {rec.positionTitle || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                      {rec.department || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {rec.isActive === false ? (
                        <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                          غیرفعال
                        </span>
                      ) : rec.isActive === true ? (
                        <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          فعال
                        </span>
                      ) : (
                        <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-500/10 text-slate-500 border border-slate-500/20">
                          ثبت‌شده
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default SamanPersonnelReportPanel;
