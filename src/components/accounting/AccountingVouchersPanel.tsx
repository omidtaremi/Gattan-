/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Double-Entry Journal Vouchers Composer, Approval Queue (Maker/Checker),
 * Reversal Workflow, and Immutable Audit Viewer.
 */

import React, { useMemo, useState } from 'react';
import {
  Plus,
  Send,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Trash2,
  Eye,
  Edit3,
  AlertTriangle,
  Search,
  Scale,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  VOUCHER_STATUS_LABELS_FA,
  VOUCHER_TYPE_LABELS_FA,
  roundRial,
  type AccAccount,
  type AccDuplicateCandidate,
  type AccJournalVoucher,
  type AccSubledger,
  type AccVoucherStatus,
  type AccVoucherType,
} from '../../shared/accounting';
import {
  approveJournalVoucherApi,
  bulkProcessJournalVouchersApi,
  deleteDraftJournalVoucherApi,
  rejectJournalVoucherApi,
  reverseJournalVoucherApi,
  saveJournalVoucherApi,
  submitJournalVoucherApi,
  voidJournalVoucherApi,
} from '../../services/accountingService';
import { formatWithCommas, getTodayJalali, parseNumber, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  subledgers: AccSubledger[];
  vouchers: AccJournalVoucher[];
  canApprove: boolean;
  onRefresh: () => Promise<void>;
}

interface DraftLine {
  accountId: string;
  subledgerId: string;
  costCenter: string;
  description: string;
  debit: number;
  credit: number;
}

const STATUS_BADGE_CLASS: Record<AccVoucherStatus, string> = {
  draft: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
  pending_approval: 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300',
  posted: 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  rejected: 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300',
  reversed: 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  voided: 'bg-slate-200 dark:bg-slate-800/80 text-slate-500 line-through',
};

export const AccountingVouchersPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  accounts,
  subledgers,
  vouchers,
  canApprove,
  onRefresh,
}) => {
  const feedback = useErpFeedback();
  const [statusFilter, setStatusFilter] = useState<'all' | AccVoucherStatus>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  // Composer Modal
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [voucherDate, setVoucherDate] = useState(getTodayJalali());
  const [effectiveDate, setEffectiveDate] = useState(getTodayJalali());
  const [voucherType, setVoucherType] = useState<AccVoucherType>('normal');
  const [referenceNo, setReferenceNo] = useState('');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([
    { accountId: '', subledgerId: '', costCenter: '', description: '', debit: 0, credit: 0 },
    { accountId: '', subledgerId: '', costCenter: '', description: '', debit: 0, credit: 0 },
  ]);
  const [dupCandidates, setDupCandidates] = useState<AccDuplicateCandidate[]>([]);

  // View / Action Modals
  const [viewVoucher, setViewVoucher] = useState<AccJournalVoucher | null>(null);
  const [actionModal, setActionModal] = useState<{
    kind: 'reject' | 'void' | 'reverse' | 'delete_draft';
    voucher: AccJournalVoucher;
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [reversalDate, setReversalDate] = useState(getTodayJalali());

  // Multi-select & bulk result report (Criterion #11)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkReport, setBulkReport] = useState<{
    action: string;
    total: number;
    succeeded: number;
    failed: number;
    results: Array<{ id: string; ok: boolean; docNo?: string; error?: string }>;
  } | null>(null);

  const postableAccountOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const subledgerOptions = useMemo(
    () => [
      { value: '', label: '— بدون تفصیلی —' },
      ...subledgers
        .filter((s) => s.isActive)
        .map((s) => ({ value: s.id, label: `${s.code} — ${s.title}` })),
    ],
    [subledgers]
  );

  const filteredVouchers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vouchers.filter((v) => {
      if (statusFilter !== 'all' && v.status !== statusFilter) return false;
      if (!q) return true;
      return (
        String(v.voucherNo).includes(q) ||
        v.description.toLowerCase().includes(q) ||
        (v.referenceNo || '').toLowerCase().includes(q) ||
        v.lines.some((l) => (l.accountTitle || '').toLowerCase().includes(q) || (l.accountCode || '').includes(q))
      );
    });
  }, [vouchers, statusFilter, search]);

  const totals = useMemo(() => {
    const debit = lines.reduce((s, l) => s + roundRial(l.debit), 0);
    const credit = lines.reduce((s, l) => s + roundRial(l.credit), 0);
    return { debit, credit, diff: debit - credit, balanced: debit > 0 && debit === credit };
  }, [lines]);

  const openNewVoucher = (type: AccVoucherType = 'normal') => {
    const today = getTodayJalali();
    setEditingId(undefined);
    setVoucherDate(today);
    setEffectiveDate(today);
    setVoucherType(type);
    setReferenceNo('');
    setDescription(type === 'opening' ? 'سند تراز افتتاحیه دوره مالی' : '');
    setLines([
      { accountId: '', subledgerId: '', costCenter: '', description: '', debit: 0, credit: 0 },
      { accountId: '', subledgerId: '', costCenter: '', description: '', debit: 0, credit: 0 },
    ]);
    setDupCandidates([]);
    setComposerOpen(true);
  };

  const openEditVoucher = (v: AccJournalVoucher) => {
    setEditingId(v.id);
    setVoucherDate(v.voucherDate);
    setEffectiveDate(v.effectiveDate);
    setVoucherType(v.voucherType);
    setReferenceNo(v.referenceNo || '');
    setDescription(v.description);
    setLines(
      v.lines.map((l) => ({
        accountId: l.accountId,
        subledgerId: l.subledgerId || '',
        costCenter: l.costCenter || '',
        description: l.description,
        debit: l.debit,
        credit: l.credit,
      }))
    );
    setDupCandidates([]);
    setComposerOpen(true);
  };

  const updateLine = (idx: number, patch: Partial<DraftLine>) => {
    setLines((prev) =>
      prev.map((ln, i) => {
        if (i !== idx) return ln;
        const next = { ...ln, ...patch };
        if (patch.debit !== undefined && patch.debit > 0) next.credit = 0;
        if (patch.credit !== undefined && patch.credit > 0) next.debit = 0;
        return next;
      })
    );
  };

  const handleSave = async (submitForApproval: boolean) => {
    if (submitForApproval && !totals.balanced) {
      feedback.toast('سند نامتوازن قابل ارسال برای تأیید نیست. جمع بدهکار و بستانکار باید دقیقاً برابر باشد.', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await saveJournalVoucherApi(
        activePeriodId,
        {
          id: editingId,
          voucherDate,
          effectiveDate,
          voucherType,
          description: description.trim() || 'سند حسابداری',
          referenceNo: referenceNo.trim() || null,
          submitForApproval,
          lines: lines.map((l) => ({
            accountId: l.accountId,
            subledgerId: l.subledgerId || null,
            costCenter: l.costCenter.trim() || null,
            description: l.description.trim() || description.trim(),
            debit: roundRial(l.debit),
            credit: roundRial(l.credit),
          })),
        },
        activeBranchId
      );
      setDupCandidates(res.duplicateCandidates || []);
      feedback.toast(
        submitForApproval
          ? `سند شماره ${toPersianDigits(res.voucher.voucherNo)} ذخیره و برای تأیید ارسال شد.`
          : `پیش‌نویس سند شماره ${toPersianDigits(res.voucher.voucherNo)} ذخیره شد.`,
        'success'
      );
      if (!res.duplicateCandidates?.length) {
        setComposerOpen(false);
      }
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره سند', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitDraft = async (v: AccJournalVoucher) => {
    setBusy(true);
    try {
      await submitJournalVoucherApi(activePeriodId, v.id, activeBranchId);
      feedback.toast(`سند شماره ${toPersianDigits(v.voucherNo)} برای تأیید ارسال شد.`, 'success');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ارسال سند', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (v: AccJournalVoucher) => {
    setBusy(true);
    try {
      await approveJournalVoucherApi(activePeriodId, v.id, activeBranchId);
      feedback.toast(`سند شماره ${toPersianDigits(v.voucherNo)} تأیید و در دفترکل قطعی شد.`, 'success');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در قطعی‌سازی سند', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFinalizeDirect = async (v: AccJournalVoucher) => {
    setBusy(true);
    try {
      if (v.status === 'draft' || v.status === 'rejected') {
        await submitJournalVoucherApi(activePeriodId, v.id, activeBranchId);
      }
      await approveJournalVoucherApi(activePeriodId, v.id, activeBranchId);
      feedback.toast(`سند شماره ${toPersianDigits(v.voucherNo)} به سند قطعی دفترکل تبدیل شد.`, 'success');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در قطعی‌سازی مستقیم سند', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkAction = async (action: 'submit' | 'approve' | 'delete') => {
    const ids = Array.from(selectedIds) as string[];
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const res = await bulkProcessJournalVouchersApi(
        activePeriodId,
        ids,
        action,
        action === 'delete' ? 'حذف گروهی پیش‌نویس‌های غیرقطعی دستی' : undefined,
        activeBranchId
      );
      setBulkReport({
        action: res.report.action,
        total: res.report.totalRequested,
        succeeded: res.report.succeeded,
        failed: res.report.failed,
        results: res.report.results,
      });
      setSelectedIds(new Set());
      feedback.toast(
        `عملیات گروهی انجام شد: ${toPersianDigits(res.report.succeeded)} موفق، ${toPersianDigits(res.report.failed)} خطا.`,
        res.report.failed > 0 ? 'warning' : 'success'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در اجرای عملیات گروهی اسناد', 'error');
    } finally {
      setBusy(false);
    }
  };

  const allVisibleSelected =
    filteredVouchers.length > 0 && filteredVouchers.every((v) => selectedIds.has(v.id));

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      const next = new Set(selectedIds);
      filteredVouchers.forEach((v) => next.delete(v.id));
      setSelectedIds(next);
    } else {
      const next = new Set(selectedIds);
      filteredVouchers.forEach((v) => next.add(v.id));
      setSelectedIds(next);
    }
  };

  const handleConfirmAction = async () => {
    if (!actionModal) return;
    if (actionModal.kind !== 'delete_draft' && !actionReason.trim()) {
      feedback.toast('وارد کردن علت الزامی است.', 'error');
      return;
    }
    setBusy(true);
    try {
      if (actionModal.kind === 'delete_draft') {
        const res = await deleteDraftJournalVoucherApi(
          activePeriodId,
          actionModal.voucher.id,
          actionReason.trim() || 'حذف پیش‌نویس غیرقطعی دستی',
          activeBranchId
        );
        feedback.toast(
          `پیش‌نویس سند #${toPersianDigits(res.voucherNo)} حذف شد (شماره سند هرگز مجدداً استفاده نخواهد شد).`,
          'success'
        );
      } else if (actionModal.kind === 'reject') {
        await rejectJournalVoucherApi(activePeriodId, actionModal.voucher.id, actionReason.trim(), activeBranchId);
        feedback.toast('سند رد و به ثبت‌کننده بازگردانده شد.', 'success');
      } else if (actionModal.kind === 'void') {
        await voidJournalVoucherApi(activePeriodId, actionModal.voucher.id, actionReason.trim(), activeBranchId);
        feedback.toast('سند پیش‌نویس با ثبت تاریخچه ابطال شد.', 'success');
      } else {
        const res = await reverseJournalVoucherApi(
          activePeriodId,
          actionModal.voucher.id,
          actionReason.trim(),
          reversalDate,
          activeBranchId
        );
        feedback.toast(
          `سند برگشتی شماره ${toPersianDigits(res.reversal.voucherNo)} صادر و قطعی شد (سند اصلی حذف نشد).`,
          'success'
        );
      }
      setActionModal(null);
      setActionReason('');
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در اجرای عملیات سند', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5 bg-slate-50 dark:bg-slate-950/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو بر اساس شماره سند، شرح، مرجع یا کد حساب..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | AccVoucherStatus)}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            <option value="all">همه وضعیت‌ها ({toPersianDigits(vouchers.length)})</option>
            {(Object.keys(VOUCHER_STATUS_LABELS_FA) as AccVoucherStatus[]).map((st) => (
              <option key={st} value={st}>
                {VOUCHER_STATUS_LABELS_FA[st]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<Scale className="w-3.5 h-3.5 text-indigo-500" />}
            onClick={() => openNewVoucher('opening')}
          >
            ثبت سند افتتاحیه
          </ErpButton>
          <ErpButton
            variant="primary"
            size="sm"
            icon={<Plus className="w-3.5 h-3.5" />}
            onClick={() => openNewVoucher('normal')}
          >
            سند حسابداری جدید
          </ErpButton>
        </div>
      </div>

      {/* Bulk Operations Bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-500/40 text-xs">
          <div className="font-black text-indigo-900 dark:text-indigo-200">
            {toPersianDigits(selectedIds.size)} سند انتخاب شده است (عملیات گروهی فقط روی اسناد مجاز اجرا و خطای هر ردیف گزارش می‌شود):
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ErpButton variant="secondary" size="sm" disabled={busy} icon={<Send className="w-3.5 h-3.5" />} onClick={() => void handleBulkAction('submit')}>
              ارسال گروهی برای تأیید
            </ErpButton>
            {canApprove && (
              <ErpButton variant="primary" size="sm" disabled={busy} icon={<CheckCircle2 className="w-3.5 h-3.5" />} onClick={() => void handleBulkAction('approve')}>
                قطعی‌سازی گروهی
              </ErpButton>
            )}
            <ErpButton variant="danger" size="sm" disabled={busy} icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => void handleBulkAction('delete')}>
              حذف گروهی پیش‌نویس‌های دستی
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => setSelectedIds(new Set())}>
              لغو انتخاب
            </ErpButton>
          </div>
        </div>
      )}

      {/* Bulk Action Per-Row Result Report */}
      {bulkReport && (
        <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <div className="font-black text-slate-800 dark:text-white">
              گزارش نتیجه عملیات گروهی: {toPersianDigits(bulkReport.succeeded)} موفق · {toPersianDigits(bulkReport.failed)} ناموفق (از {toPersianDigits(bulkReport.total)} ردیف)
            </div>
            <button
              type="button"
              onClick={() => setBulkReport(null)}
              className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
            >
              بستن گزارش
            </button>
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1">
            {bulkReport.results.map((r) => (
              <div
                key={r.id}
                className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between ${
                  r.ok
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                }`}
              >
                <span className="font-mono">{r.docNo ? `سند ${toPersianDigits(r.docNo)}` : r.id.slice(0, 12)}</span>
                <span>{r.ok ? 'موفق' : r.error || 'خطا'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Vouchers Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
              <tr>
                <th className="py-2.5 px-2.5 text-center w-9">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleAllVisible}
                    aria-label="انتخاب همه اسناد"
                  />
                </th>
                <th className="py-2.5 px-3 text-right">شماره سند</th>
                <th className="py-2.5 px-3 text-center">تاریخ مؤثر</th>
                <th className="py-2.5 px-3 text-center">نوع / منبع</th>
                <th className="py-2.5 px-3 text-right">شرح و مرجع</th>
                <th className="py-2.5 px-3 text-left">جمع بدهکار (ریال)</th>
                <th className="py-2.5 px-3 text-left">جمع بستانکار (ریال)</th>
                <th className="py-2.5 px-3 text-center">وضعیت</th>
                <th className="py-2.5 px-3 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {filteredVouchers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    سندی با این فیلتر یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredVouchers.map((v) => {
                  const isBalanced = v.totalDebit === v.totalCredit && v.totalDebit > 0;
                  const isManualVoucher = v.sourceSystem === 'erp' && !v.sourceKey;
                  const isEditableDraft = (v.status === 'draft' || v.status === 'rejected') && isManualVoucher;
                  return (
                    <tr key={v.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(v.id)}
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) next.add(v.id);
                            else next.delete(v.id);
                            setSelectedIds(next);
                          }}
                          aria-label={`انتخاب سند ${v.voucherNo}`}
                        />
                      </td>
                      <td className="py-2.5 px-3 font-mono font-black text-indigo-700 dark:text-indigo-300">
                        #{toPersianDigits(v.voucherNo)}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono">{toPersianDigits(v.effectiveDate)}</td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="font-bold">{VOUCHER_TYPE_LABELS_FA[v.voucherType]}</div>
                        <div className="text-[10px] text-slate-400 flex items-center justify-center gap-1">
                          {!isManualVoucher && <Lock className="w-2.5 h-2.5 text-amber-400" />}
                          <span>{v.sourceSystem.toUpperCase()}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 dark:text-white">{v.description}</div>
                        <div className="text-[10.5px] text-slate-500 flex flex-wrap gap-2 mt-0.5">
                          <span>ثبت: {v.createdBy}</span>
                          {v.approvedBy && <span>• تأیید: {v.approvedBy}</span>}
                          {v.referenceNo && <span>• مرجع: {toPersianDigits(v.referenceNo)}</span>}
                          {!isManualVoucher && (
                            <span className="text-amber-500">• سند زیرسیستم (اصلاح فقط از ماژول مبدأ)</span>
                          )}
                        </div>
                        {v.rejectionReason && (
                          <div className="text-[10.5px] text-rose-600 mt-0.5">علت رد: {v.rejectionReason}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono font-bold tabular-nums">
                        {toPersianDigits(formatWithCommas(v.totalDebit))}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-left font-mono font-bold tabular-nums ${
                          !isBalanced ? 'text-rose-600' : ''
                        }`}
                      >
                        {toPersianDigits(formatWithCommas(v.totalCredit))}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold ${STATUS_BADGE_CLASS[v.status]}`}>
                          {VOUCHER_STATUS_LABELS_FA[v.status]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() => setViewVoucher(v)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                            title="مشاهده جزئیات و تاریخچه"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {(v.status === 'draft' || v.status === 'rejected') && (
                            <>
                              {isEditableDraft ? (
                                <button
                                  type="button"
                                  onClick={() => openEditVoucher(v)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-500/15 cursor-pointer"
                                  title="ویرایش پیش‌نویس دستی"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <span
                                  className="p-1.5 rounded-lg text-slate-400 opacity-60 cursor-not-allowed"
                                  title="سند صادره از زیرسیستم در حسابداری قابل ویرایش مستقیم نیست؛ از ماژول مبدأ اصلاح کنید."
                                >
                                  <Lock className="w-3.5 h-3.5" />
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleSubmitDraft(v)}
                                className="p-1.5 rounded-lg text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-500/15 cursor-pointer"
                                title="ارسال برای تأیید"
                              >
                                <Send className="w-3.5 h-3.5" />
                              </button>
                              {canApprove && isBalanced && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleFinalizeDirect(v)}
                                  className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 cursor-pointer"
                                  title="تبدیل مستقیم به سند قطعی در دفترکل"
                                >
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {isEditableDraft && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setActionReason('');
                                    setActionModal({ kind: 'delete_draft', voucher: v });
                                  }}
                                  className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                                  title="حذف پیش‌نویس غیرقطعی دستی (شماره سند مجدد استفاده نمی‌شود)"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                          {v.status === 'pending_approval' && canApprove && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleApprove(v)}
                                className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 cursor-pointer"
                                title="تأیید و قطعی‌سازی در دفترکل"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setActionReason('');
                                  setActionModal({ kind: 'reject', voucher: v });
                                }}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                                title="رد سند"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {v.status === 'posted' && canApprove && !v.reversedByVoucherId && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setActionReason('');
                                setReversalDate(getTodayJalali());
                                setActionModal({ kind: 'reverse', voucher: v });
                              }}
                              className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                              title="صدور سند برگشتی (اصلاح بدون حذف فیزیکی)"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Double-Entry Voucher Composer Modal */}
      <UnifiedModal
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        title={editingId ? 'ویرایش پیش‌نویس سند حسابداری' : 'ثبت سند حسابداری دوبل جدید'}
        maxWidth="2xl"
      >
        <div className="space-y-4 text-xs">
          {dupCandidates.length > 0 && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 space-y-1.5">
              <div className="font-black text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>هشدار احتمال سند تکراری (پیشنهاد تطبیق — بدون ادغام خودکار):</span>
              </div>
              {dupCandidates.map((d) => (
                <div key={d.voucherId} className="text-[11px] text-amber-700 dark:text-amber-200">
                  سند #{toPersianDigits(d.voucherNo)} ({toPersianDigits(d.voucherDate)}) —{' '}
                  {toPersianDigits(formatWithCommas(d.totalDebit))} ریال — {d.matchReason}
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block font-bold mb-1">تاریخ سند *</label>
              <ShamsiDatePicker value={voucherDate} onChange={(d) => { setVoucherDate(d); setEffectiveDate(d); }} />
            </div>
            <div>
              <label className="block font-bold mb-1">تاریخ مؤثر *</label>
              <ShamsiDatePicker value={effectiveDate} onChange={setEffectiveDate} />
            </div>
            <div>
              <label className="block font-bold mb-1">نوع سند</label>
              <select
                value={voucherType}
                onChange={(e) => setVoucherType(e.target.value as AccVoucherType)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="normal">سند عمومی</option>
                <option value="opening">سند افتتاحیه</option>
                <option value="adjustment">سند اصلاحی</option>
                <option value="closing">سند اختتامیه</option>
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">شماره مرجع / عطف</label>
              <input
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="اختیاری"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold mb-1">شرح کل سند *</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="شرح دقیق رویداد مالی..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>

          {/* Lines Grid */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-black text-slate-800 dark:text-slate-200">ردیف‌های سند (مبالغ به ریال)</span>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() =>
                  setLines((p) => [
                    ...p,
                    { accountId: '', subledgerId: '', costCenter: '', description: '', debit: 0, credit: 0 },
                  ])
                }
              >
                افزودن ردیف
              </ErpButton>
            </div>

            <div className="space-y-2 max-h-[320px] overflow-y-auto pr-0.5">
              {lines.map((ln, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 gap-2 items-start p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800"
                >
                  <div className="col-span-12 sm:col-span-4">
                    <SearchableSelect
                      value={ln.accountId}
                      onChange={(val) => updateLine(idx, { accountId: val })}
                      options={postableAccountOptions}
                      placeholder={`ردیف ${toPersianDigits(idx + 1)}: انتخاب حساب معین...`}
                    />
                  </div>
                  <div className="col-span-12 sm:col-span-3">
                    <SearchableSelect
                      value={ln.subledgerId}
                      onChange={(val) => updateLine(idx, { subledgerId: val })}
                      options={subledgerOptions}
                      placeholder="تفصیلی (اختیاری)"
                    />
                  </div>
                  <div className="col-span-6 sm:col-span-2">
                    <input
                      type="text"
                      value={ln.debit ? formatWithCommas(ln.debit) : ''}
                      onChange={(e) => updateLine(idx, { debit: parseNumber(e.target.value) })}
                      placeholder="بدهکار (ریال)"
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-left"
                    />
                  </div>
                  <div className="col-span-6 sm:col-span-2">
                    <input
                      type="text"
                      value={ln.credit ? formatWithCommas(ln.credit) : ''}
                      onChange={(e) => updateLine(idx, { credit: parseNumber(e.target.value) })}
                      placeholder="بستانکار (ریال)"
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-left"
                    />
                  </div>
                  <div className="col-span-12 sm:col-span-1 flex justify-end">
                    {lines.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}
                        className="p-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="col-span-8">
                    <input
                      value={ln.description}
                      onChange={(e) => updateLine(idx, { description: e.target.value })}
                      placeholder="شرح ردیف (اختیاری)"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                    />
                  </div>
                  <div className="col-span-4">
                    <input
                      value={ln.costCenter}
                      onChange={(e) => updateLine(idx, { costCenter: e.target.value })}
                      placeholder="مرکز هزینه (اختیاری)"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Live Rial Balance Bar */}
          <div
            className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
              totals.balanced
                ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                : 'bg-rose-50/80 dark:bg-rose-950/30 border-rose-200 dark:border-rose-500/30 text-rose-800 dark:text-rose-300'
            }`}
          >
            <div className="flex flex-wrap items-center gap-4 font-mono font-bold">
              <span>بدهکار: {toPersianDigits(formatWithCommas(totals.debit))} ریال</span>
              <span>بستانکار: {toPersianDigits(formatWithCommas(totals.credit))} ریال</span>
            </div>
            <div className="font-black">
              {totals.balanced
                ? 'سند کاملاً تراز است'
                : `اختلاف تراز: ${toPersianDigits(formatWithCommas(Math.abs(totals.diff)))} ریال`}
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <ErpButton variant="secondary" size="sm" onClick={() => setComposerOpen(false)}>
              بستن
            </ErpButton>
            <ErpButton variant="secondary" size="sm" disabled={busy} onClick={() => handleSave(false)}>
              ذخیره پیش‌نویس
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              disabled={busy || !totals.balanced}
              icon={<Send className="w-3.5 h-3.5" />}
              onClick={() => handleSave(true)}
            >
              ذخیره و ارسال برای تأیید
            </ErpButton>
          </div>
        </div>
      </UnifiedModal>

      {/* View Details & Immutable Audit History Modal */}
      <UnifiedModal
        open={Boolean(viewVoucher)}
        onClose={() => setViewVoucher(null)}
        title={viewVoucher ? `جزئیات سند شماره ${toPersianDigits(viewVoucher.voucherNo)}` : ''}
        maxWidth="2xl"
      >
        {viewVoucher && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[10px] text-slate-400">تاریخ مؤثر</div>
                <div className="font-mono font-bold">{toPersianDigits(viewVoucher.effectiveDate)}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">وضعیت</div>
                <div className="font-bold">{VOUCHER_STATUS_LABELS_FA[viewVoucher.status]}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">سازنده / تأییدکننده</div>
                <div className="font-bold">
                  {viewVoucher.createdBy} / {viewVoucher.approvedBy || '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">منبع / کلید ردیابی</div>
                <div className="font-mono text-[10.5px] truncate">{viewVoucher.sourceKey || viewVoucher.sourceSystem}</div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70">
                  <tr>
                    <th className="py-2 px-2.5 text-right">#</th>
                    <th className="py-2 px-2.5 text-right">حساب</th>
                    <th className="py-2 px-2.5 text-right">تفصیلی / مرکز هزینه</th>
                    <th className="py-2 px-2.5 text-right">شرح</th>
                    <th className="py-2 px-2.5 text-left">بدهکار</th>
                    <th className="py-2 px-2.5 text-left">بستانکار</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {viewVoucher.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 px-2.5 font-mono">{toPersianDigits(l.lineNo)}</td>
                      <td className="py-2 px-2.5 font-bold">
                        {toPersianDigits(l.accountCode || '')} — {l.accountTitle}
                      </td>
                      <td className="py-2 px-2.5 text-slate-500">
                        {l.subledgerTitle || '—'} {l.costCenter ? `(${l.costCenter})` : ''}
                      </td>
                      <td className="py-2 px-2.5">{l.description}</td>
                      <td className="py-2 px-2.5 text-left font-mono">{toPersianDigits(formatWithCommas(l.debit))}</td>
                      <td className="py-2 px-2.5 text-left font-mono">{toPersianDigits(formatWithCommas(l.credit))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-1.5">
              <div className="font-black text-slate-700 dark:text-slate-300">تاریخچه تغییرات سند (نسخه {toPersianDigits(viewVoucher.version)})</div>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {viewVoucher.changeHistory.map((h, i) => (
                  <div key={i} className="text-[11px] text-slate-500 flex justify-between bg-slate-50 dark:bg-slate-950/50 px-2.5 py-1.5 rounded-lg">
                    <span>
                      v{toPersianDigits(h.version)} • <strong>{h.action}</strong> توسط {h.actor} {h.note ? `— ${h.note}` : ''}
                    </span>
                    <span className="font-mono">{new Date(h.at).toLocaleString('fa-IR')}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Reject / Void / Reverse / Delete-Draft Modal */}
      <UnifiedModal
        open={Boolean(actionModal)}
        onClose={() => setActionModal(null)}
        title={
          actionModal?.kind === 'delete_draft'
            ? 'حذف پیش‌نویس سند غیرقطعی دستی'
            : actionModal?.kind === 'reject'
            ? 'رد سند حسابداری'
            : actionModal?.kind === 'void'
            ? 'ابطال پیش‌نویس سند'
            : 'صدور سند برگشتی (اصلاح سند قطعی بدون حذف فیزیکی)'
        }
        maxWidth="md"
      >
        <div className="space-y-3 text-xs">
          {actionModal?.kind === 'delete_draft' && (
            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200">
              فقط اسناد پیش‌نویس/ردشده دستی غیرقطعی قابل حذف هستند. شماره این سند (#{toPersianDigits(actionModal.voucher.voucherNo)}) در شمارنده حفظ شده و هرگز مجدداً به سند دیگری اختصاص داده نمی‌شود و لاگ ممیزی ثبت خواهد شد.
            </div>
          )}
          {actionModal?.kind === 'reverse' && (
            <div>
              <label className="block font-bold mb-1">تاریخ سند برگشتی</label>
              <ShamsiDatePicker value={reversalDate} onChange={setReversalDate} />
            </div>
          )}
          <div>
            <label className="block font-bold mb-1">
              {actionModal?.kind === 'delete_draft'
                ? 'علت حذف پیش‌نویس (اختیاری — ثبت در لاگ ممیزی)'
                : 'علت (الزامی و ثبت‌شده در تاریخچه حسابرسی) *'}
            </label>
            <textarea
              rows={3}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              placeholder="شرح علت..."
            />
          </div>
          <div className="flex justify-end gap-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setActionModal(null)}>
              انصراف
            </ErpButton>
            <ErpButton
              variant={actionModal?.kind === 'delete_draft' ? 'danger' : 'primary'}
              size="sm"
              disabled={busy}
              onClick={handleConfirmAction}
            >
              {actionModal?.kind === 'delete_draft' ? 'تأیید حذف پیش‌نویس' : 'تأیید و ثبت'}
            </ErpButton>
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
