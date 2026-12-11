/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configurable Atomic Document Numbering Panel (Phase 2).
 * Mounted inside AccountingManagement -> Settings -> Numbering.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Hash, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import {
  ERP_DOCUMENT_TYPE_LABELS_FA,
  formatDocumentNumber,
  type ErpDocSequenceConfig,
  type ErpDocumentType,
} from '../../shared/erpSuite';
import {
  fetchDocSequenceConfigs,
  saveDocSequenceConfigApi,
} from '../../services/erpSuiteService';
import { toPersianDigits } from '../../utils/persianUtils';
import { ErpButton } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
}

export const DocumentNumberingSettingsPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  canApprove,
}) => {
  const feedback = useErpFeedback();
  const [configs, setConfigs] = useState<ErpDocSequenceConfig[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ErpDocSequenceConfig>>({});
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const loadConfigs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchDocSequenceConfigs(activePeriodId, activeBranchId);
      setConfigs(res.configs || []);
      const map: Record<string, ErpDocSequenceConfig> = {};
      for (const c of res.configs || []) {
        map[c.docType] = { ...c };
      }
      setDrafts(map);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت تنظیمات شماره‌گذاری اسناد');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadConfigs();
  }, [loadConfigs]);

  const updateDraft = (docType: ErpDocumentType, patch: Partial<ErpDocSequenceConfig>) => {
    setDrafts((prev) => {
      const cur = prev[docType];
      if (!cur) return prev;
      const next = { ...cur, ...patch };
      const nextNum = Math.max(next.lastValue + 1, Number(next.startNumber || 1));
      next.nextPreview = formatDocumentNumber({
        prefix: next.prefix,
        separator: next.separator,
        padLength: Number(next.padLength || 5),
        sequenceNumber: nextNum,
      });
      return { ...prev, [docType]: next };
    });
  };

  const handleSave = async (docType: ErpDocumentType) => {
    const d = drafts[docType];
    if (!d) return;
    setSavingKey(docType);
    try {
      const res = await saveDocSequenceConfigApi(
        activePeriodId,
        {
          docType,
          prefix: d.prefix,
          separator: d.separator,
          padLength: Number(d.padLength || 5),
          startNumber: Number(d.startNumber || 1),
          scopeMode: d.scopeMode,
        },
        activeBranchId
      );
      feedback.success(
        `سری شماره‌گذاری «${ERP_DOCUMENT_TYPE_LABELS_FA[docType]}» ذخیره شد (شماره بعدی: ${res.config.nextPreview}).`
      );
      await loadConfigs();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات شماره‌گذاری');
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
            <Hash className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white">
              شماره‌گذاری یکپارچه، اتمیک و قابل تنظیم اسناد ERP
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              تخصیص شماره روی سرور و داخل تراکنش دیتابیس انجام می‌شود؛ شماره اسناد حذف‌شده یا ابطال‌شده هرگز بازیافت نمی‌شود و از تکراری شدن در ثبت هم‌زمان جلوگیری می‌گردد. می‌توانید از متغیر <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">{'{YEAR}'}</code> در پیشوند برای درج خودکار سال شمسی (مثلاً <span className="font-mono">PI-1405-00001</span>) استفاده کنید.
            </p>
          </div>
        </div>
        <ErpButton variant="secondary" size="sm" onClick={() => void loadConfigs()} disabled={loading}>
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          بروزرسانی
        </ErpButton>
      </div>

      {!canApprove && (
        <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl p-3 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          ویرایش سری‌های شماره‌گذاری فقط برای مدیر سیستم یا تاییدکننده حسابداری فعال است (نمایش فعلی فقط خواندنی است).
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
        <table className="w-full text-xs text-right">
          <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="py-3 px-3 font-bold">نوع سند</th>
              <th className="py-3 px-2 font-bold">پیشوند</th>
              <th className="py-3 px-2 font-bold">جداکننده</th>
              <th className="py-3 px-2 font-bold">طول رقم</th>
              <th className="py-3 px-2 font-bold">شماره شروع</th>
              <th className="py-3 px-2 font-bold">دامنه شمارش</th>
              <th className="py-3 px-2 font-bold">آخرین شماره</th>
              <th className="py-3 px-2 font-bold">پیش‌نمایش شماره بعدی</th>
              <th className="py-3 px-3 font-bold text-center">ذخیره</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {configs.map((cfg) => {
              const d = drafts[cfg.docType] || cfg;
              return (
                <tr key={cfg.docType} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-3 font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                    {ERP_DOCUMENT_TYPE_LABELS_FA[cfg.docType]}
                  </td>
                  <td className="py-2 px-2">
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        dir="ltr"
                        disabled={!canApprove}
                        value={d.prefix}
                        onChange={(e) => updateDraft(cfg.docType, { prefix: e.target.value.toUpperCase() })}
                        className="w-28 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                      />
                      {canApprove && (
                        <button
                          type="button"
                          onClick={() => {
                            const hasYear = /\{YEAR\}/i.test(d.prefix);
                            const nextPrefix = hasYear
                              ? d.prefix.replace(/[-_]?\{YEAR\}/gi, '')
                              : `${d.prefix}-{YEAR}`;
                            updateDraft(cfg.docType, { prefix: nextPrefix });
                          }}
                          title="افزودن یا حذف خودکار سال شمسی در الگوی شماره"
                          className={`px-1.5 py-1 rounded-md text-[10px] font-mono border cursor-pointer ${
                            /\{YEAR\}/i.test(d.prefix)
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          سال
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      dir="ltr"
                      maxLength={3}
                      disabled={!canApprove}
                      value={d.separator}
                      onChange={(e) => updateDraft(cfg.docType, { separator: e.target.value })}
                      className="w-12 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="number"
                      min={1}
                      max={12}
                      disabled={!canApprove}
                      value={d.padLength}
                      onChange={(e) => updateDraft(cfg.docType, { padLength: Number(e.target.value) })}
                      className="w-16 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="number"
                      min={cfg.lastValue > 0 ? cfg.lastValue + 1 : 1}
                      disabled={!canApprove}
                      value={d.startNumber}
                      onChange={(e) => updateDraft(cfg.docType, { startNumber: Number(e.target.value) })}
                      title={cfg.lastValue > 0 ? `حداقل مجاز پس از صدور اسناد: ${cfg.lastValue + 1}` : 'شماره شروع'}
                      className="w-20 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <select
                      disabled={!canApprove}
                      value={d.scopeMode}
                      onChange={(e) =>
                        updateDraft(cfg.docType, {
                          scopeMode: e.target.value === 'branch_global' ? 'branch_global' : 'branch_period',
                        })
                      }
                      className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      <option value="branch_period">تفکیک شعبه + دوره مالی</option>
                      <option value="branch_global">سراسری شعبه (پیوسته)</option>
                    </select>
                  </td>
                  <td className="py-2 px-2 font-mono text-slate-500">
                    {toPersianDigits(cfg.lastValue)}
                  </td>
                  <td className="py-2 px-2">
                    <span className="inline-flex px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-mono font-bold">
                      {d.nextPreview}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-center">
                    {canApprove && (
                      <ErpButton
                        size="sm"
                        variant="primary"
                        disabled={savingKey === cfg.docType}
                        onClick={() => void handleSave(cfg.docType)}
                      >
                        <Save className="w-3.5 h-3.5" />
                        ذخیره
                      </ErpButton>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
