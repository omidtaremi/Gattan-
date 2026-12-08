/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 0 Governance Panel:
 * - Source-to-ERP Data Mapping Matrix & Intentionally Excluded External Data
 * - Source Ownership Matrix (Anti-Double-Counting Governance)
 * - External Account Mappings (Saman / Sepidar -> ERP CoA, Versioned)
 */

import React, { useMemo, useState } from 'react';
import {
  ShieldCheck,
  Database,
  GitMerge,
  Ban,
  CheckCircle2,
  Plus,
} from 'lucide-react';
import {
  AUTHORITATIVE_SOURCE_LABELS_FA,
  DOCUMENT_FAMILY_LABELS_FA,
  TRANSFER_MODE_LABELS_FA,
  type AccAccount,
  type AccAuthoritativeSource,
  type AccDataMappingMatrixRow,
  type AccExternalAccountMapping,
  type AccSourceOwnershipRule,
  type AccTransferMode,
  type IntentionallyExcludedItem,
} from '../../shared/accounting';
import {
  saveDataMappingRow,
  saveExternalAccountMappingApi,
  saveSourceOwnershipRuleApi,
} from '../../services/accountingService';
import { toPersianDigits } from '../../utils/persianUtils';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  mappingRows: AccDataMappingMatrixRow[];
  excludedData: IntentionallyExcludedItem[];
  ownershipRules: AccSourceOwnershipRule[];
  externalMappings: AccExternalAccountMapping[];
  canApprove: boolean;
  onRefresh: () => Promise<void>;
}

export const AccountingGovernancePanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  accounts,
  mappingRows,
  excludedData,
  ownershipRules,
  externalMappings,
  canApprove,
  onRefresh,
}) => {
  const feedback = useErpFeedback();
  const [subTab, setSubTab] = useState<'ownership' | 'matrix' | 'external_coa' | 'excluded'>('ownership');
  const [busy, setBusy] = useState(false);

  // External CoA Mapping Modal
  const [extModalOpen, setExtModalOpen] = useState(false);
  const [extSource, setExtSource] = useState<'saman' | 'sepidar'>('saman');
  const [extGroup, setExtGroup] = useState('');
  const [extKol, setExtKol] = useState('');
  const [extMoin, setExtMoin] = useState('');
  const [extTitle, setExtTitle] = useState('');
  const [extErpAccountId, setExtErpAccountId] = useState('');
  const [extNotes, setExtNotes] = useState('');

  const postableOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const handleSaveOwnership = async (
    rule: AccSourceOwnershipRule,
    patch: Partial<{
      authoritativeSource: AccAuthoritativeSource;
      transferMode: AccTransferMode;
      status: 'draft' | 'approved';
    }>
  ) => {
    setBusy(true);
    try {
      await saveSourceOwnershipRuleApi(
        activePeriodId,
        {
          documentFamily: rule.documentFamily,
          authoritativeSource: patch.authoritativeSource ?? rule.authoritativeSource,
          transferMode: patch.transferMode ?? rule.transferMode,
          allowSecondaryReconciliation: rule.allowSecondaryReconciliation,
          allowDualPostingOverride: rule.allowDualPostingOverride,
          status: patch.status ?? rule.status,
          notes: rule.notes,
        },
        activeBranchId
      );
      feedback.toast('قانون منبع مرجع ذخیره شد.', 'success');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره منبع مرجع', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveMappingRow = async (row: AccDataMappingMatrixRow, transferMode: AccTransferMode) => {
    setBusy(true);
    try {
      await saveDataMappingRow(
        activePeriodId,
        {
          id: row.id,
          transferMode,
          mappingStatus: 'approved',
          changeSummary: `تأیید ردیف ماتریس نگاشت با روش ${transferMode}`,
        },
        activeBranchId
      );
      feedback.toast('ردیف ماتریس نگاشت تأیید و نسخه جدید آن ثبت شد.', 'success');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در تأیید نگاشت', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveExternalMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await saveExternalAccountMappingApi(
        {
          sourceSystem: extSource,
          externalGroupCode: extGroup.trim() || null,
          externalKolCode: extKol.trim() || null,
          externalMoinCode: extMoin.trim() || null,
          externalTitle: extTitle.trim(),
          erpAccountId: extErpAccountId || null,
          mappingStatus: canApprove && extErpAccountId ? 'approved' : 'pending_review',
          notes: extNotes.trim() || null,
        },
        activeBranchId
      );
      feedback.toast('نگاشت کدینگ خارجی ذخیره شد (کدینگ ERP بدون تغییر باقی ماند).', 'success');
      setExtModalOpen(false);
      setExtGroup('');
      setExtKol('');
      setExtMoin('');
      setExtTitle('');
      setExtErpAccountId('');
      setExtNotes('');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره نگاشت خارجی', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800">
        {(
          [
            { id: 'ownership', label: 'ماتریس منبع مرجع (جلوگیری از دوباره‌شماری)', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
            { id: 'matrix', label: `ماتریس نگاشت مبدأ به ERP (${toPersianDigits(mappingRows.length)})`, icon: <Database className="w-3.5 h-3.5" /> },
            { id: 'external_coa', label: `نگاشت کدینگ سامان/سپیدار (${toPersianDigits(externalMappings.length)})`, icon: <GitMerge className="w-3.5 h-3.5" /> },
            { id: 'excluded', label: `داده‌های عمداً منتقل‌نشده (${toPersianDigits(excludedData.length)})`, icon: <Ban className="w-3.5 h-3.5" /> },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setSubTab(item.id)}
            className={`px-3 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              subTab === item.id
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* 1. Source Ownership Matrix */}
      {subTab === 'ownership' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 text-right">خانواده سند مالی</th>
                <th className="py-2.5 px-3 text-right">منبع مرجع (Authoritative)</th>
                <th className="py-2.5 px-3 text-right">روش انتقال</th>
                <th className="py-2.5 px-3 text-center">وضعیت تأیید</th>
                <th className="py-2.5 px-3 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {ownershipRules.map((rule) => (
                <tr key={rule.id}>
                  <td className="py-2.5 px-3 font-black">{DOCUMENT_FAMILY_LABELS_FA[rule.documentFamily]}</td>
                  <td className="py-2.5 px-3">
                    <select
                      disabled={!canApprove || busy}
                      value={rule.authoritativeSource}
                      onChange={(e) =>
                        handleSaveOwnership(rule, {
                          authoritativeSource: e.target.value as AccAuthoritativeSource,
                          status: 'draft',
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {(Object.keys(AUTHORITATIVE_SOURCE_LABELS_FA) as AccAuthoritativeSource[]).map((src) => (
                        <option key={src} value={src}>
                          {AUTHORITATIVE_SOURCE_LABELS_FA[src]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2.5 px-3">
                    <select
                      disabled={!canApprove || busy}
                      value={rule.transferMode}
                      onChange={(e) =>
                        handleSaveOwnership(rule, {
                          transferMode: e.target.value as AccTransferMode,
                          status: 'draft',
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {(Object.keys(TRANSFER_MODE_LABELS_FA) as AccTransferMode[]).map((m) => (
                        <option key={m} value={m}>
                          {TRANSFER_MODE_LABELS_FA[m]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    {rule.status === 'approved' ? (
                      <span className="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">
                        تأییدشده ({rule.approvedBy})
                      </span>
                    ) : (
                      <span className="text-[10.5px] font-bold text-amber-600 dark:text-amber-400">در انتظار تأیید</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    {canApprove && rule.status !== 'approved' && (
                      <ErpButton
                        size="sm"
                        variant="primary"
                        disabled={busy}
                        icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                        onClick={() => handleSaveOwnership(rule, { status: 'approved' })}
                      >
                        تأیید منبع مرجع
                      </ErpButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 2. Data Mapping Matrix */}
      {subTab === 'matrix' && (
        <div className="space-y-3">
          {mappingRows.map((row) => (
            <div
              key={row.id}
              className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-mono font-bold uppercase text-[10.5px]">
                    {row.sourceSystem}
                  </span>
                  <span className="font-black text-slate-900 dark:text-white">{row.sourceTable}</span>
                  <span className="text-[10.5px] text-slate-400">v{toPersianDigits(row.version)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold ${
                      row.mappingStatus === 'approved'
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {row.mappingStatus === 'approved' ? `تأییدشده (${row.approvedBy})` : 'نیازمند تأیید حسابدار'}
                  </span>
                  {canApprove && row.mappingStatus !== 'approved' && (
                    <ErpButton
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => handleApproveMappingRow(row, row.transferMode)}
                    >
                      تأیید نگاشت
                    </ErpButton>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                <div><strong>فیلدهای مبدأ:</strong> <span className="font-mono">{row.sourceField}</span></div>
                <div><strong>کلید پایدار:</strong> <span className="font-mono">{row.stableSourceKey}</span></div>
                <div><strong>معنای حسابداری:</strong> {row.approvedBusinessMeaning}</div>
                <div><strong>وضعیت خام و تنظیم‌شده:</strong> {row.rawStatusValues} ← {row.configuredStatusMeaning}</div>
                <div><strong>مقصد ERP:</strong> {row.erpTargetEntity} ({row.erpTargetField})</div>
                <div><strong>قاعده بدهکار/بستانکار:</strong> {row.debitCreditRule}</div>
                <div><strong>اثر زیرسیستم:</strong> {row.subsystemEffect}</div>
                <div><strong>جلوگیری از تکرار:</strong> {row.deduplicationRule}</div>
                <div><strong>روش انتقال فعلی:</strong> {TRANSFER_MODE_LABELS_FA[row.transferMode]}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 3. External Account Mappings */}
      {subTab === 'external_coa' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-500">
              کدینگ سامان و سپیدار صرفاً به حساب‌های کدینگ ERP نگاشت می‌شوند و هرگز جایگزین کدینگ ERP نمی‌شوند.
            </p>
            <ErpButton size="sm" variant="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setExtModalOpen(true)}>
              افزودن نگاشت کدینگ خارجی
            </ErpButton>
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 text-right">منبع</th>
                  <th className="py-2.5 px-3 text-right">کد خارجی (گروه/کل/معین)</th>
                  <th className="py-2.5 px-3 text-right">عنوان خارجی</th>
                  <th className="py-2.5 px-3 text-right">حساب مقصد ERP</th>
                  <th className="py-2.5 px-3 text-center">نسخه / وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {externalMappings.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      هنوز نگاشت کدینگ خارجی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  externalMappings.map((m) => {
                    const erpAcc = m.erpAccountId ? accMap.get(m.erpAccountId) : null;
                    return (
                      <tr key={m.id}>
                        <td className="py-2 px-3 font-mono font-bold uppercase">{m.sourceSystem}</td>
                        <td className="py-2 px-3 font-mono">
                          {[m.externalGroupCode, m.externalKolCode, m.externalMoinCode].filter(Boolean).join(' / ') || '—'}
                        </td>
                        <td className="py-2 px-3 font-bold">{m.externalTitle}</td>
                        <td className="py-2 px-3 text-indigo-700 dark:text-indigo-300 font-bold">
                          {erpAcc ? `${toPersianDigits(erpAcc.code)} — ${erpAcc.title}` : 'نگاشت‌نشده'}
                        </td>
                        <td className="py-2 px-3 text-center">
                          v{toPersianDigits(m.version)} · {m.mappingStatus === 'approved' ? 'تأییدشده' : 'در انتظار بررسی'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. Intentionally Excluded Data */}
      {subTab === 'excluded' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 text-right">منبع</th>
                <th className="py-2.5 px-3 text-right">جدول / فیلد عمداً منتقل‌نشده</th>
                <th className="py-2.5 px-3 text-right">دلیل فنی و حسابداری عدم انتقال</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {excludedData.map((item, i) => (
                <tr key={i}>
                  <td className="py-2.5 px-3 font-mono font-bold uppercase text-rose-600">{item.sourceSystem}</td>
                  <td className="py-2.5 px-3 font-mono font-bold">{item.tableOrField}</td>
                  <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{item.reasonFa}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <UnifiedModal
        open={extModalOpen}
        onClose={() => setExtModalOpen(false)}
        title="تعریف نگاشت کدینگ خارجی به کدینگ ERP"
        maxWidth="lg"
      >
        <form onSubmit={handleSaveExternalMapping} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block font-bold mb-1">منبع خارجی</label>
              <select
                value={extSource}
                onChange={(e) => setExtSource(e.target.value as 'saman' | 'sepidar')}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="saman">حسابداری سامان</option>
                <option value="sepidar">صندوق سپیدار</option>
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">کد گروه</label>
              <input value={extGroup} onChange={(e) => setExtGroup(e.target.value)} placeholder="مثلاً 12" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label className="block font-bold mb-1">کد کل</label>
              <input value={extKol} onChange={(e) => setExtKol(e.target.value)} placeholder="مثلاً 112" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label className="block font-bold mb-1">کد معین</label>
              <input value={extMoin} onChange={(e) => setExtMoin(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
          </div>
          <div>
            <label className="block font-bold mb-1">عنوان حساب در نرم‌افزار مبدأ *</label>
            <input required value={extTitle} onChange={(e) => setExtTitle(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" />
          </div>
          <div>
            <label className="block font-bold mb-1">حساب معین مقصد در کدینگ ERP</label>
            <SearchableSelect value={extErpAccountId} onChange={setExtErpAccountId} options={postableOptions} placeholder="-- انتخاب حساب ERP --" />
          </div>
          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <input value={extNotes} onChange={(e) => setExtNotes(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setExtModalOpen(false)}>انصراف</ErpButton>
            <ErpButton type="submit" variant="primary" size="sm" disabled={busy}>ذخیره نگاشت</ErpButton>
          </div>
        </form>
      </UnifiedModal>
    </div>
  );
};
