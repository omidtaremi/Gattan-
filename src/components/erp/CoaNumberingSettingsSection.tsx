/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Chart of Accounts (گروه / کل / معین / تفصیلی سطح حساب و تفصیلی شناور)
 * Numbering Configuration & Safe Preview/Resequence Studio.
 * Embedded inside the Unique Document Numbering panel (`DocumentNumberingSettingsPanel`).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  FolderTree,
  Layers,
  Lock,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { SUBLEDGER_TYPE_LABELS_FA } from '../../shared/accounting';
import {
  COA_SUBLEDGER_KEYS,
  buildCoaSampleChain,
  createDefaultCoaNumberingConfig,
  formatCoaAccountCode,
  formatCoaSubledgerCode,
  type CoaAccountLevelRule,
  type CoaResequenceResult,
  type CoaResequenceTarget,
  type CoaSubledgerKey,
  type CoaSubledgerTypeRule,
  type ErpCoaNumberingConfig,
} from '../../shared/erpSuite';
import {
  fetchCoaNumberingConfigApi,
  resequenceCoaCodesApi,
  saveCoaNumberingConfigApi,
} from '../../services/erpSuiteService';
import { toPersianDigits } from '../../utils/persianUtils';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  canApprove: boolean;
  onCoaChanged?: () => Promise<void>;
}

const SEPARATOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'بدون جداکننده' },
  { value: '-', label: 'خط تیره (-)' },
  { value: '/', label: 'اسلش (/)' },
  { value: '.', label: 'نقطه (.)' },
  { value: '_', label: 'زیرخط (_)' },
];

const RESEQ_TARGET_LABELS: Record<CoaResequenceTarget, string> = {
  kol: 'فقط حساب‌های کل (سطح ۲)',
  moin: 'فقط حساب‌های معین (سطح ۳)',
  tafsili_account: 'فقط تفصیلی سطح حساب (سطح ۴)',
  subledger: 'فقط تفصیلی‌های شناور',
  all_coa: 'همه سرفصل‌ها (کل + معین + تفصیلی)',
};

type AccountLevelField = 'group' | 'kol' | 'moin' | 'tafsiliAccount';

const LEVEL_ROWS: Array<{
  field: AccountLevelField;
  label: string;
  badge: string;
  allowHierarchical: boolean;
  helper: string;
}> = [
  {
    field: 'group',
    label: 'گروه حساب',
    badge: 'سطح ۱',
    allowHierarchical: false,
    helper: 'سطح ریشه کدینگ (مثلاً ۱ تا ۸)',
  },
  {
    field: 'kol',
    label: 'حساب کل',
    badge: 'سطح ۲',
    allowHierarchical: true,
    helper: 'زیرمجموعه گروه حساب یا شمارش مستقل',
  },
  {
    field: 'moin',
    label: 'حساب معین',
    badge: 'سطح ۳',
    allowHierarchical: true,
    helper: 'زیرمجموعه حساب کل یا شمارش مستقل',
  },
  {
    field: 'tafsiliAccount',
    label: 'تفصیلی سطح حساب',
    badge: 'سطح ۴',
    allowHierarchical: true,
    helper: 'حساب تفصیلی درختی زیرمجموعه معین',
  },
];

export const CoaNumberingSettingsSection: React.FC<Props> = ({
  activeBranchId,
  canApprove,
  onCoaChanged,
}) => {
  const feedback = useErpFeedback();
  const [draft, setDraft] = useState<ErpCoaNumberingConfig>(() =>
    createDefaultCoaNumberingConfig(activeBranchId)
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Resequencing state
  const [reseqTarget, setReseqTarget] = useState<CoaResequenceTarget>('all_coa');
  const [protectSystemAccounts, setProtectSystemAccounts] = useState(true);
  const [protectExternalSaman, setProtectExternalSaman] = useState(true);
  const [reseqLoading, setReseqLoading] = useState(false);
  const [reseqCommitting, setReseqCommitting] = useState(false);
  const [reseqPreview, setReseqPreview] = useState<CoaResequenceResult | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchCoaNumberingConfigApi(activeBranchId);
      setDraft(res.config);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت تنظیمات شماره‌گذاری کدینگ حسابداری');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, feedback]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const sampleChain = useMemo(() => buildCoaSampleChain(draft), [draft]);

  const updateAccountRule = (field: AccountLevelField, patch: Partial<CoaAccountLevelRule>) => {
    setDraft((prev) => ({
      ...prev,
      [field]: {
        ...prev[field],
        ...patch,
      },
    }));
  };

  const updateUnifiedSubRule = (patch: Partial<CoaSubledgerTypeRule>) => {
    setDraft((prev) => ({
      ...prev,
      subledger: {
        ...prev.subledger,
        unified: {
          ...prev.subledger.unified,
          ...patch,
        },
      },
    }));
  };

  const updatePerTypeSubRule = (key: CoaSubledgerKey, patch: Partial<CoaSubledgerTypeRule>) => {
    setDraft((prev) => ({
      ...prev,
      subledger: {
        ...prev.subledger,
        byType: {
          ...prev.subledger.byType,
          [key]: {
            ...prev.subledger.byType[key],
            ...patch,
          },
        },
      },
    }));
  };

  const applyPreset = (preset: 'iranian_std' | 'two_digit_kol' | 'hyphenated' | 'independent_numeric') => {
    if (!canApprove) return;
    setDraft((prev) => {
      if (preset === 'iranian_std') {
        return {
          ...prev,
          group: { mode: 'independent', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
          kol: { mode: 'hierarchical', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
          moin: { mode: 'hierarchical', prefix: '', separator: '', padLength: 2, startNumber: 1, step: 1 },
          tafsiliAccount: { mode: 'hierarchical', prefix: '', separator: '', padLength: 2, startNumber: 1, step: 1 },
        };
      }
      if (preset === 'two_digit_kol') {
        return {
          ...prev,
          group: { mode: 'independent', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
          kol: { mode: 'hierarchical', prefix: '', separator: '', padLength: 2, startNumber: 1, step: 1 },
          moin: { mode: 'hierarchical', prefix: '', separator: '', padLength: 2, startNumber: 1, step: 1 },
          tafsiliAccount: { mode: 'hierarchical', prefix: '', separator: '', padLength: 3, startNumber: 1, step: 1 },
        };
      }
      if (preset === 'hyphenated') {
        return {
          ...prev,
          group: { mode: 'independent', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
          kol: { mode: 'hierarchical', prefix: '', separator: '-', padLength: 2, startNumber: 1, step: 1 },
          moin: { mode: 'hierarchical', prefix: '', separator: '-', padLength: 3, startNumber: 1, step: 1 },
          tafsiliAccount: { mode: 'hierarchical', prefix: '', separator: '-', padLength: 3, startNumber: 1, step: 1 },
        };
      }
      return {
        ...prev,
        group: { mode: 'independent', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
        kol: { mode: 'independent', prefix: '', separator: '', padLength: 3, startNumber: 101, step: 1 },
        moin: { mode: 'independent', prefix: '', separator: '', padLength: 4, startNumber: 1001, step: 1 },
        tafsiliAccount: { mode: 'independent', prefix: '', separator: '', padLength: 5, startNumber: 10001, step: 1 },
      };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await saveCoaNumberingConfigApi(draft, activeBranchId);
      setDraft(res.config);
      feedback.success('تنظیمات روش شماره‌گذاری سرفصل‌های کل، معین و تفصیلی با موفقیت ذخیره شد.');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات شماره‌گذاری کدینگ');
    } finally {
      setSaving(false);
    }
  };

  const handlePreviewResequence = async () => {
    setReseqLoading(true);
    try {
      const res = await resequenceCoaCodesApi(
        {
          target: reseqTarget,
          dryRun: true,
          protectSystemAccounts,
          protectExternalSaman,
          configOverride: draft,
        },
        activeBranchId
      );
      setReseqPreview(res.result);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تهیه پیش‌نمایش مرتب‌سازی کدینگ');
    } finally {
      setReseqLoading(false);
    }
  };

  const handleCommitResequence = async () => {
    if (!reseqPreview) return;
    setReseqCommitting(true);
    try {
      const res = await resequenceCoaCodesApi(
        {
          target: reseqPreview.target,
          dryRun: false,
          protectSystemAccounts,
          protectExternalSaman,
          configOverride: draft,
        },
        activeBranchId
      );
      feedback.success(
        `بازشماره‌گذاری کدینگ انجام شد (${toPersianDigits(res.result.affectedCount)} سرفصل/تفصیلی بروزرسانی شد).`
      );
      setReseqPreview(null);
      await loadConfig();
      if (onCoaChanged) {
        await onCoaChanged();
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در اجرای بازشماره‌گذاری کدینگ');
    } finally {
      setReseqCommitting(false);
    }
  };

  const getLevelPreviewCode = (field: AccountLevelField): string => {
    if (field === 'group') return sampleChain.group;
    if (field === 'kol') return sampleChain.kol;
    if (field === 'moin') return sampleChain.moin;
    return sampleChain.tafsiliAccount;
  };

  const getLevelSecondPreviewCode = (field: AccountLevelField): string => {
    const rule = draft[field];
    const seq2 = rule.startNumber + rule.step;
    if (field === 'group') return formatCoaAccountCode(rule, seq2, null);
    if (field === 'kol') return formatCoaAccountCode(rule, seq2, sampleChain.group);
    if (field === 'moin') return formatCoaAccountCode(rule, seq2, sampleChain.kol);
    return formatCoaAccountCode(rule, seq2, sampleChain.moin);
  };

  return (
    <div className="space-y-4">
      {/* Header & Live Chain Preview */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <FolderTree className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                تنظیم روش شماره‌گذاری سرفصل‌های حسابداری (گروه، کل، معین و تفصیلی)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                الگوی تولید خودکار کد در بخش «کدینگ و تفصیلی» را تعیین کنید. هنگام تعریف حساب کل، معین، تفصیلی جدید یا اتصال خودکار طرف‌حساب‌ها، کد بعدی دقیقاً بر اساس همین الگو پیشنهاد و کنترل می‌شود.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ErpButton variant="secondary" size="sm" onClick={() => void loadConfig()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
            {canApprove && (
              <ErpButton variant="primary" size="sm" onClick={() => void handleSave()} disabled={saving}>
                <Save className="w-4 h-4" />
                {saving ? 'در حال ذخیره...' : 'ذخیره الگوی کدینگ'}
              </ErpButton>
            )}
          </div>
        </div>

        {/* Live Hierarchical Preview Strip */}
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-500">پیش‌نمایش زنده زنجیره کد:</span>
            <span className="px-2 py-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 font-mono font-bold text-slate-800 dark:text-slate-200">
              گروه: {toPersianDigits(sampleChain.group)}
            </span>
            <span className="text-slate-400">←</span>
            <span className="px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 font-mono font-bold text-indigo-700 dark:text-indigo-300">
              کل: {toPersianDigits(sampleChain.kol)}
            </span>
            <span className="text-slate-400">←</span>
            <span className="px-2 py-1 rounded-lg bg-sky-50 dark:bg-sky-500/15 font-mono font-bold text-sky-700 dark:text-sky-300">
              معین: {toPersianDigits(sampleChain.moin)}
            </span>
            <span className="text-slate-400">←</span>
            <span className="px-2 py-1 rounded-lg bg-violet-50 dark:bg-violet-500/15 font-mono font-bold text-violet-700 dark:text-violet-300">
              تفصیلی سطح ۴: {toPersianDigits(sampleChain.tafsiliAccount)}
            </span>
            <span className="text-slate-400">|</span>
            <span className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 font-mono font-bold text-emerald-700 dark:text-emerald-300">
              تفصیلی شناور: {toPersianDigits(sampleChain.subledgerSample)}
            </span>
          </div>

          {canApprove && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-500 flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                الگوی آماده:
              </span>
              <button
                type="button"
                onClick={() => applyPreset('iranian_std')}
                className="px-2 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 cursor-pointer"
              >
                استاندارد ایرانی (۱ ← ۱۱ ← ۱۱۰۱)
              </button>
              <button
                type="button"
                onClick={() => applyPreset('two_digit_kol')}
                className="px-2 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 cursor-pointer"
              >
                کل ۲رقمی (۱ ← ۱۰۱ ← ۱۰۱۰۱)
              </button>
              <button
                type="button"
                onClick={() => applyPreset('hyphenated')}
                className="px-2 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 cursor-pointer"
              >
                خط‌تیره‌دار (۱-۰۱-۰۰۱)
              </button>
              <button
                type="button"
                onClick={() => applyPreset('independent_numeric')}
                className="px-2 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 cursor-pointer"
              >
                مستقل عددی
              </button>
            </div>
          )}
        </div>
      </div>

      {!canApprove && (
        <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl p-3 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          تغییر روش شماره‌گذاری سرفصل‌های حسابداری فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.
        </div>
      )}

      {/* Section 1: Account Hierarchy Levels (Group / Kol / Moin / Level 4) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-500" />
            <h4 className="text-xs font-black text-slate-900 dark:text-white">
              ۱. روش شماره‌گذاری سطوح درختی کدینگ (گروه، کل، معین و تفصیلی سطح حساب)
            </h4>
          </div>
          <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canApprove}
              checked={draft.enforceAutoCode}
              onChange={(e) => setDraft((prev) => ({ ...prev, enforceAutoCode: e.target.checked }))}
              className="rounded accent-indigo-600"
            />
            <Lock className="w-3.5 h-3.5 text-amber-500" />
            <span>الزام به کد خودکار در فرم تعریف حساب/تفصیلی جدید (قفل ویرایش دستی کد)</span>
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-bold">سطح سرفصل</th>
                <th className="py-2.5 px-2 font-bold">روش شماره‌گذاری</th>
                <th className="py-2.5 px-2 font-bold">پیشوند اختیاری</th>
                <th className="py-2.5 px-2 font-bold">جداکننده</th>
                <th className="py-2.5 px-2 font-bold">تعداد ارقام</th>
                <th className="py-2.5 px-2 font-bold">شماره شروع</th>
                <th className="py-2.5 px-2 font-bold">گام افزایش</th>
                <th className="py-2.5 px-3 font-bold">نمونه کد تولیدی</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {LEVEL_ROWS.map((row) => {
                const rule = draft[row.field];
                const sample1 = getLevelPreviewCode(row.field);
                const sample2 = getLevelSecondPreviewCode(row.field);
                return (
                  <tr key={row.field} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-black text-slate-900 dark:text-white">{row.label}</span>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                          {row.badge}
                        </span>
                      </div>
                      <div className="text-[10.5px] text-slate-500 mt-0.5">{row.helper}</div>
                    </td>
                    <td className="py-2 px-2">
                      {row.allowHierarchical ? (
                        <select
                          disabled={!canApprove}
                          value={rule.mode}
                          onChange={(e) =>
                            updateAccountRule(row.field, {
                              mode: e.target.value === 'independent' ? 'independent' : 'hierarchical',
                            })
                          }
                          className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
                        >
                          <option value="hierarchical">سلسله‌مراتبی (کد والد + شمارنده)</option>
                          <option value="independent">مستقل پیوسته (بدون کد والد)</option>
                        </select>
                      ) : (
                        <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold">
                          مستقل (سطح ریشه)
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-2">
                      <input
                        type="text"
                        dir="ltr"
                        disabled={!canApprove}
                        value={rule.prefix}
                        placeholder="خالی = عددی"
                        onChange={(e) => updateAccountRule(row.field, { prefix: e.target.value.toUpperCase() })}
                        className="w-24 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <select
                        disabled={!canApprove}
                        value={rule.separator}
                        onChange={(e) => updateAccountRule(row.field, { separator: e.target.value })}
                        className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                      >
                        {SEPARATOR_OPTIONS.map((opt) => (
                          <option key={opt.value || '__none__'} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-2">
                      <input
                        type="number"
                        min={1}
                        max={8}
                        disabled={!canApprove}
                        value={rule.padLength}
                        onChange={(e) => updateAccountRule(row.field, { padLength: Number(e.target.value) || 1 })}
                        className="w-14 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <input
                        type="number"
                        min={1}
                        disabled={!canApprove}
                        value={rule.startNumber}
                        onChange={(e) => updateAccountRule(row.field, { startNumber: Number(e.target.value) || 1 })}
                        className="w-20 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <input
                        type="number"
                        min={1}
                        max={1000}
                        disabled={!canApprove}
                        value={rule.step}
                        onChange={(e) => updateAccountRule(row.field, { step: Number(e.target.value) || 1 })}
                        className="w-16 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                      />
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-mono font-bold">
                        <span>{toPersianDigits(sample1)}</span>
                        <span className="text-slate-400">،</span>
                        <span>{toPersianDigits(sample2)}</span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Floating Subledgers (تفصیلی شناور) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-500" />
            <h4 className="text-xs font-black text-slate-900 dark:text-white">
              ۲. روش شماره‌گذاری تفصیلی‌های شناور (اشخاص، بانک، صندوق، مراکز هزینه و...)
            </h4>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canApprove}
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  subledger: { ...prev.subledger, strategy: 'unified' },
                }))
              }
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                draft.subledger.strategy === 'unified'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              الگوی یکپارچه برای همه تفصیلی‌ها
            </button>
            <button
              type="button"
              disabled={!canApprove}
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  subledger: { ...prev.subledger, strategy: 'per_type' },
                }))
              }
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                draft.subledger.strategy === 'per_type'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              تفکیکی به ازای هر نوع تفصیلی
            </button>
          </div>
        </div>

        {draft.subledger.strategy === 'unified' ? (
          <div className="p-4">
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 items-end text-xs">
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">پیشوند (خالی = عددی)</label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={!canApprove}
                  value={draft.subledger.unified.prefix}
                  placeholder="مثلاً TAF یا خالی"
                  onChange={(e) => updateUnifiedSubRule({ prefix: e.target.value.toUpperCase() })}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">جداکننده</label>
                <select
                  disabled={!canApprove}
                  value={draft.subledger.unified.separator}
                  onChange={(e) => updateUnifiedSubRule({ separator: e.target.value })}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {SEPARATOR_OPTIONS.map((opt) => (
                    <option key={opt.value || '__none__'} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">طول رقم</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  disabled={!canApprove}
                  value={draft.subledger.unified.padLength}
                  onChange={(e) => updateUnifiedSubRule({ padLength: Number(e.target.value) || 4 })}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">شماره شروع</label>
                <input
                  type="number"
                  min={1}
                  disabled={!canApprove}
                  value={draft.subledger.unified.startNumber}
                  onChange={(e) => updateUnifiedSubRule({ startNumber: Number(e.target.value) || 1 })}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">گام افزایش</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  disabled={!canApprove}
                  value={draft.subledger.unified.step}
                  onChange={(e) => updateUnifiedSubRule({ step: Number(e.target.value) || 1 })}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                />
              </div>
              <div>
                <div className="text-[11px] font-bold text-slate-500 mb-1">نمونه کدها</div>
                <div className="px-2.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono font-bold text-center">
                  {toPersianDigits(formatCoaSubledgerCode(draft.subledger.unified, draft.subledger.unified.startNumber))}
                  {' ، '}
                  {toPersianDigits(
                    formatCoaSubledgerCode(
                      draft.subledger.unified,
                      draft.subledger.unified.startNumber + draft.subledger.unified.step
                    )
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-bold">نوع تفصیلی</th>
                  <th className="py-2.5 px-2 font-bold">پیشوند (خالی = عددی)</th>
                  <th className="py-2.5 px-2 font-bold">جداکننده</th>
                  <th className="py-2.5 px-2 font-bold">طول رقم</th>
                  <th className="py-2.5 px-2 font-bold">شماره شروع</th>
                  <th className="py-2.5 px-2 font-bold">گام</th>
                  <th className="py-2.5 px-3 font-bold">پیش‌نمایش</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {COA_SUBLEDGER_KEYS.map((key) => {
                  const rule = draft.subledger.byType[key];
                  const s1 = formatCoaSubledgerCode(rule, rule.startNumber);
                  const s2 = formatCoaSubledgerCode(rule, rule.startNumber + rule.step);
                  return (
                    <tr key={key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                        {SUBLEDGER_TYPE_LABELS_FA[key]}
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="text"
                          dir="ltr"
                          disabled={!canApprove}
                          value={rule.prefix}
                          placeholder="عددی"
                          onChange={(e) => updatePerTypeSubRule(key, { prefix: e.target.value.toUpperCase() })}
                          className="w-24 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                        />
                      </td>
                      <td className="py-1.5 px-2">
                        <select
                          disabled={!canApprove}
                          value={rule.separator}
                          onChange={(e) => updatePerTypeSubRule(key, { separator: e.target.value })}
                          className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        >
                          {SEPARATOR_OPTIONS.map((opt) => (
                            <option key={opt.value || '__none__'} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          min={1}
                          max={10}
                          disabled={!canApprove}
                          value={rule.padLength}
                          onChange={(e) => updatePerTypeSubRule(key, { padLength: Number(e.target.value) || 4 })}
                          className="w-14 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                        />
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          min={1}
                          disabled={!canApprove}
                          value={rule.startNumber}
                          onChange={(e) => updatePerTypeSubRule(key, { startNumber: Number(e.target.value) || 1 })}
                          className="w-20 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                        />
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          min={1}
                          max={1000}
                          disabled={!canApprove}
                          value={rule.step}
                          onChange={(e) => updatePerTypeSubRule(key, { step: Number(e.target.value) || 1 })}
                          className="w-14 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                        />
                      </td>
                      <td className="py-1.5 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono font-bold">
                          {toPersianDigits(s1)}، {toPersianDigits(s2)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section 3: Safe Preview & Re-sequencing of Existing CoA / Subledgers */}
      {canApprove && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                <ArrowUpDown className="w-4 h-4 text-amber-500" />
                ۳. بازشماره‌گذاری و مرتب‌سازی کد سرفصل‌های موجود بر اساس الگوی بالا (اختیاری و همراه با پیش‌نمایش)
              </h4>
              <p className="text-[11px] text-slate-500 mt-1">
                اسناد حسابداری به شناسه داخلی حساب متصل هستند؛ بنابراین تغییر کد سرفصل به گردش و تراز اسناد آسیب نمی‌زند و ارجاعات کنترلی نیز هم‌زمان بروزرسانی می‌شوند.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={reseqTarget}
                onChange={(e) => setReseqTarget(e.target.value as CoaResequenceTarget)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
              >
                {(Object.keys(RESEQ_TARGET_LABELS) as CoaResequenceTarget[]).map((k) => (
                  <option key={k} value={k}>
                    {RESEQ_TARGET_LABELS[k]}
                  </option>
                ))}
              </select>
              <ErpButton
                size="sm"
                variant="secondary"
                disabled={reseqLoading}
                onClick={() => void handlePreviewResequence()}
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                {reseqLoading ? 'در حال محاسبه...' : 'پیش‌نمایش بازشماره‌گذاری'}
              </ErpButton>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 pt-1 text-xs">
            <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={protectSystemAccounts}
                onChange={(e) => setProtectSystemAccounts(e.target.checked)}
                className="rounded accent-emerald-600"
              />
              <span>محافظت از کد حساب‌های سیستمی و استاندارد ایرانی (عدم تغییر)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={protectExternalSaman}
                onChange={(e) => setProtectExternalSaman(e.target.checked)}
                className="rounded accent-emerald-600"
              />
              <span>محافظت از کد سرفصل‌ها و تفصیلی‌های منتقل‌شده از سامان</span>
            </label>
          </div>
        </div>
      )}

      {/* Resequence Preview Modal */}
      {reseqPreview && (
        <UnifiedModal
          isOpen={true}
          onClose={() => !reseqCommitting && setReseqPreview(null)}
          title={`پیش‌نمایش بازشماره‌گذاری کدینگ — ${RESEQ_TARGET_LABELS[reseqPreview.target]}`}
          size="lg"
        >
          <div className="space-y-4 text-xs">
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">
                  تعداد {toPersianDigits(reseqPreview.affectedCount)} سرفصل/تفصیلی تغییر کد خواهند داشت و{' '}
                  {toPersianDigits(reseqPreview.skippedProtectedCount)} مورد محافظت‌شده بدون تغییر حفظ می‌شوند.
                </p>
                {reseqPreview.cascadedRefsCount > 0 && (
                  <p>
                    ارجاعات هم‌زمان قابل بروزرسانی:{' '}
                    <span className="font-bold">{reseqPreview.cascadedTargets.join('، ')}</span>
                  </p>
                )}
              </div>
            </div>

            {reseqPreview.previewSamples.length === 0 ? (
              <div className="p-6 text-center text-slate-500 bg-slate-50 dark:bg-slate-800/40 rounded-xl">
                کد تمامی سرفصل‌های مشمول از قبل مطابق الگوی انتخابی است و تغییری لازم نیست.
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 sticky top-0">
                    <tr>
                      <th className="py-2 px-3">سطح / نوع</th>
                      <th className="py-2 px-3">عنوان سرفصل</th>
                      <th className="py-2 px-3">کد فعلی</th>
                      <th className="py-2 px-3">کد جدید</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {reseqPreview.previewSamples.map((s) => (
                      <tr key={`${s.kind}-${s.id}`}>
                        <td className="py-2 px-3 text-slate-500 whitespace-nowrap">{s.levelLabel}</td>
                        <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">{s.title}</td>
                        <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-400">
                          {toPersianDigits(s.oldCode)}
                        </td>
                        <td className="py-2 px-3 font-mono font-bold text-indigo-700 dark:text-indigo-300">
                          {toPersianDigits(s.newCode)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton
                variant="secondary"
                disabled={reseqCommitting}
                onClick={() => setReseqPreview(null)}
              >
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                disabled={reseqCommitting || reseqPreview.affectedCount === 0}
                onClick={() => void handleCommitResequence()}
              >
                <CheckCircle2 className="w-4 h-4" />
                {reseqCommitting ? 'در حال اجرا...' : 'تأیید و اعمال بازشماره‌گذاری'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
