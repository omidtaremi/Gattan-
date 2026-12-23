/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin-only Global Period-Scoped Purge Card & Two-Step Preview Modal
 * for Sepidar-imported ERP data.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { Period } from '../../types';
import {
  DEFAULT_SEPIDAR_PERIOD_PURGE_OPTIONS,
  type SepidarPeriodPurgeOptions,
  type SepidarPeriodPurgePreview,
  type SepidarPeriodPurgeResult,
} from '../../shared/sepidarPos';
import {
  executeSepidarPeriodPurgeApi,
  previewSepidarPeriodPurgeApi,
} from '../../services/sepidarPosService';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { toPersianDigits } from '../../utils/persianUtils';

interface Props {
  branchId: string;
  periods: Period[];
  activePeriodId?: string;
  isAdmin: boolean;
  onPurgeCompleted?: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function fmtFa(n: number): string {
  return toPersianDigits(Number(n || 0).toLocaleString('en-US'));
}

export const SepidarPeriodPurgeCard: React.FC<Props> = ({
  branchId,
  periods,
  activePeriodId,
  isAdmin,
  onPurgeCompleted,
  onNotify,
}) => {
  const defaultPeriodId = useMemo(() => {
    if (activePeriodId && periods.some((p) => p.id === activePeriodId)) return activePeriodId;
    const active = periods.find((p) => p.isActive);
    return active?.id || periods[0]?.id || activePeriodId || '';
  }, [periods, activePeriodId]);

  const [modalOpen, setModalOpen] = useState(false);
  const [options, setOptions] = useState<SepidarPeriodPurgeOptions>({
    periodId: defaultPeriodId,
    ...DEFAULT_SEPIDAR_PERIOD_PURGE_OPTIONS,
  });
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<SepidarPeriodPurgePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewStale, setPreviewStale] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [lastResult, setLastResult] = useState<SepidarPeriodPurgeResult | null>(null);

  useEffect(() => {
    setOptions((prev) => ({
      ...prev,
      periodId: defaultPeriodId,
    }));
    setPreview(null);
    setPreviewError(null);
    setPreviewStale(false);
    setConfirmChecked(false);
    setConfirmText('');
  }, [branchId, defaultPeriodId]);

  if (!isAdmin) return null;

  const updateOption = <K extends keyof SepidarPeriodPurgeOptions>(
    key: K,
    value: SepidarPeriodPurgeOptions[K]
  ) => {
    setOptions((prev) => ({ ...prev, [key]: value }));
    setPreviewStale(true);
    setPreviewError(null);
    setConfirmChecked(false);
  };

  const handleOpenModal = () => {
    setOptions({
      periodId: defaultPeriodId,
      ...DEFAULT_SEPIDAR_PERIOD_PURGE_OPTIONS,
    });
    setPreview(null);
    setPreviewError(null);
    setPreviewStale(false);
    setConfirmChecked(false);
    setConfirmText('');
    setModalOpen(true);
  };

  const handleLoadPreview = async () => {
    if (!options.periodId) {
      const msg = 'لطفاً ابتدا دوره مالی هدف را انتخاب کنید.';
      setPreviewError(msg);
      onNotify(msg, 'error');
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    setConfirmChecked(false);
    setConfirmText('');
    try {
      const res = await previewSepidarPeriodPurgeApi(options, branchId);
      setPreview(res.preview);
      setPreviewStale(false);
    } catch (err: any) {
      const msg = err?.message || 'خطا در تهیه پیش‌نمایش پاک‌سازی دوره';
      setPreviewError(msg);
      setPreview(null);
      onNotify(msg, 'error');
    } finally {
      setPreviewLoading(false);
    }
  };

  const normalizedConfirm = confirmText.trim().replace(/\u200c/g, '').toLowerCase();
  const isConfirmWordValid =
    normalizedConfirm === 'پاکسازی' ||
    normalizedConfirm === 'پاک سازی' ||
    normalizedConfirm === 'purge';

  const canExecute =
    Boolean(preview) &&
    !previewStale &&
    Boolean(preview?.hasAnyTarget) &&
    confirmChecked &&
    isConfirmWordValid &&
    !executing &&
    !previewLoading;

  const handleExecute = async () => {
    if (!canExecute) return;
    setExecuting(true);
    try {
      const res = await executeSepidarPeriodPurgeApi(
        {
          ...options,
          confirmPurge: true,
          confirmPhrase: confirmText.trim(),
        },
        branchId
      );
      setLastResult(res.result);
      onNotify(res.result.message || 'پاک‌سازی سراسری اطلاعات سپیدار با موفقیت انجام شد.', 'success');
      setModalOpen(false);
      setPreview(null);
      setConfirmChecked(false);
      setConfirmText('');
      if (onPurgeCompleted) {
        await onPurgeCompleted();
      }
    } catch (err: any) {
      onNotify(err?.message || 'خطا در اجرای پاک‌سازی سراسری اطلاعات سپیدار', 'error');
    } finally {
      setExecuting(false);
    }
  };

  const previewRows = useMemo(() => {
    if (!preview) return [];
    const c = preview.counts;
    const rows: Array<{ label: string; count: number; detail?: string; tone?: 'danger' | 'amber' | 'info' }> = [];
    if (preview.options.purgeSalesInvoices) {
      rows.push({
        label: 'فاکتورهای فروش و مرجوعی سپیدار (POS)',
        count: c.posInvoices,
        tone: 'danger',
      });
      if (c.salesTransactions > 0 || c.productSales > 0) {
        rows.push({
          label: 'تراکنش‌ها و خلاصه فروش ماهانه سپیدار',
          count: c.salesTransactions + c.productSales,
          detail: `${fmtFa(c.salesTransactions)} تراکنش · ${fmtFa(c.productSales)} خلاصه ماهانه`,
          tone: 'danger',
        });
      }
    }
    if (preview.options.purgePurchaseInvoices) {
      rows.push({ label: 'فاکتورهای خرید سپیدار', count: c.purchaseInvoices, tone: 'danger' });
    }
    if (preview.options.purgeTreasuryReceipts) {
      rows.push({ label: 'دریافت‌های خزانه‌داری سپیدار', count: c.treasuryReceipts, tone: 'danger' });
    }
    if (preview.options.purgeTreasuryPayments) {
      rows.push({ label: 'پرداخت‌های خزانه‌داری سپیدار', count: c.treasuryPayments, tone: 'danger' });
    }
    if (preview.options.purgeSettlements) {
      rows.push({ label: 'تهاترها و تسویه‌های طرف‌حساب سپیدار', count: c.counterpartySettlements, tone: 'danger' });
    }
    if (preview.options.purgeImportedArchive) {
      rows.push({
        label: 'آرشیو انتقال و تاریخچه اسناد سپیدار',
        count: c.importedDocuments + c.transferHistory,
        detail: `${fmtFa(c.importedDocuments)} سند آرشیو · ${fmtFa(c.transferHistory)} سابقه انتقال`,
        tone: 'amber',
      });
      if (!preview.options.purgeStagingAndCheckpoints) {
        rows.push({
          label: 'بازنشانی وضعیت Staging به «آماده همگام‌سازی مجدد»',
          count: c.stagingResetToPending,
          tone: 'info',
        });
      }
    }
    if (preview.options.purgeMasterData) {
      rows.push({
        label: 'رکوردهای پایه ساخته‌شده توسط سپیدار (حذف)',
        count: c.totalMastersDeleted,
        detail: `محصول: ${fmtFa(c.productsDeleted)} · مشتری: ${fmtFa(c.customersDeleted)} · تأمین‌کننده: ${fmtFa(c.suppliersDeleted)} · بانک/صندوق/POS: ${fmtFa(c.bankAccountsDeleted + c.cashDrawersDeleted + c.posTerminalsDeleted)}`,
        tone: 'danger',
      });
      if (c.totalMastersUnlinked > 0) {
        rows.push({
          label: 'رکوردهای پایه موجود در ERP (فقط حذف ارتباط سپیدار، بدون حذف رکورد)',
          count: c.totalMastersUnlinked,
          detail: `محصول: ${fmtFa(c.productsUnlinked)} · مشتری: ${fmtFa(c.customersUnlinked)} · تأمین‌کننده: ${fmtFa(c.suppliersUnlinked)}`,
          tone: 'info',
        });
      }
    }
    if (preview.options.purgeAccountingDrafts) {
      rows.push({
        label: 'اسناد حسابداری پیش‌نویس سپیدار و لینک‌های پل حسابداری',
        count: c.accountingDraftVouchers + c.accountingPostLinks,
        detail: `${fmtFa(c.accountingDraftVouchers)} سند پیش‌نویس · ${fmtFa(c.accountingPostLinks)} لینک سندگذاری`,
        tone: 'amber',
      });
    }
    if (preview.options.purgeStagingAndCheckpoints) {
      rows.push({
        label: 'رکوردهای صف موقت (Staging) و Checkpoint عامل',
        count: c.stagingRecordsDeleted + c.syncCheckpointsDeleted,
        detail: `${fmtFa(c.stagingRecordsDeleted)} رکورد Staging · ${fmtFa(c.syncCheckpointsDeleted)} چک‌پوینت`,
        tone: 'danger',
      });
    }
    if (preview.options.resetDocSequences) {
      rows.push({
        label: 'بازنشانی ایمن شمارنده‌های شماره‌گذاری یکتا در این دوره',
        count: c.docSequencesReset || 0,
        detail:
          'شماره اسناد غیرسپیدار (ERP) تغییر نمی‌کند؛ شمارنده فقط تا آخرین شماره سند غیرسپیدار باقی‌مانده (و در نبود سند غیرسپیدار تا صفر) بازگردانده می‌شود',
        tone: 'info',
      });
    }
    return rows;
  }, [preview]);

  return (
    <>
      <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  پاک‌سازی سراسری اطلاعات ثبت‌شده از سپیدار در دوره
                </h3>
                <span className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                  ویژه مدیر ارشد
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-6">
                امکان حذف یکپارچه اسناد عملیاتی واردشده از صندوق سپیدار در یک دوره مالی مشخص (فروش، خرید، دریافت/پرداخت خزانه‌داری و تهاترها) به همراه پیش‌نمایش دقیق تعداد رکوردها قبل از اجرا. اسناد دستی ERP، کالاهای متصل به فرمولاسیون و اسناد حسابداری قطعی کاملاً محافظت می‌شوند.
              </p>
            </div>
          </div>

          <ErpButton
            variant="danger"
            size="sm"
            onClick={handleOpenModal}
            icon={<ShieldAlert className="w-4 h-4" />}
          >
            بررسی و پاک‌سازی دوره...
          </ErpButton>
        </div>

        {lastResult && (
          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            <div className="space-y-0.5">
              <div className="font-bold">آخرین پاک‌سازی انجام‌شده ({lastResult.periodName})</div>
              <div>{lastResult.message}</div>
            </div>
          </div>
        )}
      </div>

      <UnifiedModal
        open={modalOpen}
        onClose={() => {
          if (!executing) setModalOpen(false);
        }}
        title="پاک‌سازی سراسری اطلاعات سپیدار در دوره مالی"
        subtitle="فقط رکوردهای دارای منشأ سپیدار در دوره انتخاب‌شده پاک می‌شوند؛ اسناد دستی ERP دست‌نخورده می‌مانند."
        icon={<Trash2 className="w-5 h-5" />}
        size="xl"
        onSave={handleExecute}
        saveLabel={executing ? 'در حال پاک‌سازی...' : 'اجرای پاک‌سازی سراسری'}
        saveDisabled={!canExecute}
      >
        <div className="space-y-4 text-xs text-slate-700 dark:text-slate-300">
          {/* Period selector */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
            <div className="sm:col-span-7 space-y-1">
              <label className="block font-bold text-slate-800 dark:text-slate-200">
                دوره مالی هدف برای پاک‌سازی
              </label>
              <select
                value={options.periodId}
                onChange={(e) => updateOption('periodId', e.target.value)}
                disabled={executing || previewLoading}
                className="w-full h-10 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-bold"
              >
                {periods.length === 0 ? (
                  <option value={options.periodId || ''}>
                    {options.periodId || 'دوره فعال'}
                  </option>
                ) : (
                  periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.isActive ? '(دوره فعال)' : ''}
                    </option>
                  ))
                )}
              </select>
            </div>
            <div className="sm:col-span-5 flex justify-end">
              <ErpButton
                variant="secondary"
                size="sm"
                onClick={handleLoadPreview}
                disabled={previewLoading || executing || !options.periodId}
                icon={
                  previewLoading ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )
                }
              >
                {previewLoading ? 'در حال شمارش رکوردها...' : 'محاسبه و پیش‌نمایش رکوردها'}
              </ErpButton>
            </div>
          </div>

          {/* Group 1: Operational Documents */}
          <div className="space-y-2">
            <div className="font-black text-slate-800 dark:text-slate-100">
              ۱. اسناد عملیاتی واردشده از سپیدار در این دوره
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[
                {
                  key: 'purgeSalesInvoices' as const,
                  title: 'فاکتورهای فروش و مرجوعی (POS) + گزارش‌های فروش سپیدار',
                  hint: 'حذف فاکتورهای فروش سپیدار از صندوق، تراکنش‌های فروش و خلاصه فروش ماهانه سپیدار',
                },
                {
                  key: 'purgePurchaseInvoices' as const,
                  title: 'فاکتورهای خرید سپیدار',
                  hint: 'حذف فاکتورهای خرید واردشده از سپیدار در همین دوره',
                },
                {
                  key: 'purgeTreasuryReceipts' as const,
                  title: 'اسناد دریافت خزانه‌داری سپیدار',
                  hint: 'حذف دریافت‌های نقد، کارتخوان، واریز بانکی و چک ثبت‌شده از سپیدار',
                },
                {
                  key: 'purgeTreasuryPayments' as const,
                  title: 'اسناد پرداخت خزانه‌داری سپیدار',
                  hint: 'حذف پرداخت‌های ثبت‌شده از سپیدار در خزانه‌داری این دوره',
                },
                {
                  key: 'purgeSettlements' as const,
                  title: 'تهاترها و تسویه‌های طرف‌حساب سپیدار',
                  hint: 'حذف اسناد تهاتر (POS.OffSetting) واردشده در این دوره',
                },
                {
                  key: 'purgeImportedArchive' as const,
                  title: 'پاک‌سازی آرشیو انتقال و آماده‌سازی مجدد Staging',
                  hint: 'وضعیت اسناد در Staging به «آماده همگام‌سازی مجدد» برمی‌گردد تا دوباره قابل انتقال باشند',
                },
              ].map((item) => (
                <label
                  key={item.key}
                  className="flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 cursor-pointer hover:border-rose-300 dark:hover:border-rose-500/40 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(options[item.key])}
                    onChange={(e) => updateOption(item.key, e.target.checked)}
                    disabled={executing}
                    className="mt-1 shrink-0"
                  />
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-800 dark:text-slate-200">{item.title}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{item.hint}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Group 2: Optional Advanced Scope */}
          <div className="space-y-2">
            <div className="font-black text-slate-800 dark:text-slate-100">
              ۲. گزینه‌های تکمیلی و اختیاری (پیش‌فرض غیرفعال)
            </div>
            <div className="space-y-2">
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.purgeMasterData}
                  onChange={(e) => updateOption('purgeMasterData', e.target.checked)}
                  disabled={executing}
                  className="mt-1 shrink-0"
                />
                <div className="space-y-0.5">
                  <div className="font-bold text-amber-900 dark:text-amber-200">
                    پاک‌سازی اطلاعات پایه ایجادشده توسط سپیدار (مشتریان، تأمین‌کنندگان، بانک/صندوق/کارتخوان و محصولات غیرمتصل)
                  </div>
                  <div className="text-[11px] text-amber-800/90 dark:text-amber-300/80">
                    محافظت کامل از فرمولاسیون: کالاهای دارای فرمولاسیون، سفارش فعال یا ثبت‌شده قبلی در ERP هرگز حذف نمی‌شوند و صرفاً تگ/لینک سپیدار آن‌ها پاک می‌گردد.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.purgeAccountingDrafts}
                  onChange={(e) => updateOption('purgeAccountingDrafts', e.target.checked)}
                  disabled={executing}
                  className="mt-1 shrink-0"
                />
                <div className="space-y-0.5">
                  <div className="font-bold text-amber-900 dark:text-amber-200">
                    حذف اسناد حسابداری پیش‌نویس سپیدار و لینک‌های پل حسابداری این دوره
                  </div>
                  <div className="text-[11px] text-amber-800/90 dark:text-amber-300/80">
                    فقط اسناد «پیش‌نویس / ردشده» حذف می‌شوند و اسناد قطعی یا تأییدشده دست‌نخورده می‌مانند.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/50 dark:bg-rose-950/20 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.purgeStagingAndCheckpoints}
                  onChange={(e) => updateOption('purgeStagingAndCheckpoints', e.target.checked)}
                  disabled={executing}
                  className="mt-1 shrink-0"
                />
                <div className="space-y-0.5">
                  <div className="font-bold text-rose-900 dark:text-rose-200">
                    پاک‌سازی کامل صف موقت (Staging) و بازنشانی Checkpoint عامل
                  </div>
                  <div className="text-[11px] text-rose-800/90 dark:text-rose-300/80">
                    در صورت فعال کردن این گزینه، داده‌های خام Staging این شعبه نیز حذف می‌شوند و برای همگام‌سازی مجدد لازم است سرویس ویندوزی داده‌ها را دوباره ارسال کند.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/50 dark:bg-cyan-950/20 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(options.resetDocSequences)}
                  onChange={(e) => updateOption('resetDocSequences', e.target.checked)}
                  disabled={executing}
                  className="mt-1 shrink-0"
                />
                <div className="space-y-0.5">
                  <div className="font-bold text-cyan-900 dark:text-cyan-200">
                    بازنشانی شمارنده اسناد این دوره (شماره‌گذاری یکتا)
                  </div>
                  <div className="text-[11px] text-cyan-800/90 dark:text-cyan-300/80">
                    شماره رکوردهای ثبت‌شده از طریق ERP یا سایر بخش‌ها به‌هیچ‌وجه تغییر نمی‌کند؛ شمارنده هر نوع سند فقط تا آخرین شماره سند غیرسپیدار باقی‌مانده در دوره (و اگر سند غیرسپیداری نباشد تا صفر) بازگردانده می‌شود تا هیچ تداخلی ایجاد نشود.
                  </div>
                </div>
              </label>
            </div>
          </div>

          {previewError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-500/40 text-rose-800 dark:text-rose-200 flex items-start gap-2 text-xs font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <span>{previewError}</span>
            </div>
          )}

          {/* Preview Results */}
          {preview && (
            <div className="space-y-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-950/70">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-cyan-600" />
                  پیش‌نمایش دقیق پاک‌سازی در دوره «{preview.periodName}»
                </div>
                {previewStale && (
                  <span className="text-[11px] font-bold text-amber-700 dark:text-amber-300">
                    گزینه‌ها تغییر کرده‌اند — لطفاً دوباره دکمه «محاسبه و پیش‌نمایش» را بزنید.
                  </span>
                )}
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                {previewRows.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-800 dark:text-slate-200">{row.label}</div>
                      {row.detail && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.detail}</div>
                      )}
                    </div>
                    <span
                      className={`font-mono font-black shrink-0 ${
                        row.count === 0
                          ? 'text-slate-400'
                          : row.tone === 'danger'
                            ? 'text-rose-600 dark:text-rose-400'
                            : row.tone === 'amber'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-cyan-600 dark:text-cyan-400'
                      }`}
                    >
                      {fmtFa(row.count)} مورد
                    </span>
                  </div>
                ))}
              </div>

              {preview.warnings.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-500/30 space-y-1">
                  {preview.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-2 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {!preview.hasAnyTarget ? (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-200 font-bold">
                  هیچ رکوردی از سپیدار در دوره «{preview.periodName}» مطابق گزینه‌های انتخاب‌شده یافت نشد.
                </div>
              ) : (
                !previewStale && (
                  <div className="space-y-2.5 p-3 rounded-xl bg-rose-50/90 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-500/40">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmChecked}
                        onChange={(e) => setConfirmChecked(e.target.checked)}
                        disabled={executing}
                        className="mt-1 shrink-0"
                      />
                      <span className="font-bold text-rose-900 dark:text-rose-200">
                        تأیید می‌کنم موارد شمارش‌شده بالا مربوط به سپیدار در دوره «{preview.periodName}» به‌صورت دائمی پاک‌سازی شوند (توصیه می‌شود پیش از اجرا یک نسخه پشتیبان تهیه کرده باشید).
                      </span>
                    </label>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-[11px] font-bold text-rose-800 dark:text-rose-300">
                        برای فعال شدن دکمه اجرا، کلمه <span className="font-black underline">پاکسازی</span> را تایپ کنید:
                      </span>
                      <input
                        type="text"
                        value={confirmText}
                        onChange={(e) => setConfirmText(e.target.value)}
                        disabled={executing}
                        placeholder="پاکسازی"
                        className="h-9 w-40 px-3 rounded-lg border border-rose-300 dark:border-rose-500/50 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-bold text-xs"
                      />
                    </div>
                  </div>
                )
              )}
            </div>
          )}
        </div>
      </UnifiedModal>
    </>
  );
};
