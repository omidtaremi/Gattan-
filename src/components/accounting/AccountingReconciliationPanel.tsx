/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Same-Basis Reconciliation & Post-Posting Drift Control Dashboard
 * - Date Range & Jalali Month filters
 * - Explicit 3-state status (`matched` / `mismatch` / `incomplete_data` — never fake 0)
 * - Shift Cash Discrepancy, Sales, Receipts, AR, Inventory, COGS, Sales VAT, Purchase VAT & Payroll GL checks
 * - Persisted Review Status (`open | investigating | resolved` + note)
 * - Separate drill-down tabs for Saman Posted Links vs Sepidar Posted Links vs Shifts vs POS vs Negative Stock
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Scale,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Database,
  Landmark,
  GitCompare,
  Eye,
  HelpCircle,
  Save,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import { roundRial } from '../../shared/accounting';
import { computeRealPayrollAccrualSummary, type ReconciliationReviewStatus } from '../../shared/erpOperations';
import { getReceiptChannelBreakdown } from '../../shared/treasuryReceipt';
import { fetchReconciliationDashboard } from '../../services/accountingService';
import {
  fetchComprehensiveReconciliation,
  saveReconciliationReviewApi,
} from '../../services/erpOperationsService';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
}

const JALALI_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

const REVIEW_STATUS_LABELS: Record<ReconciliationReviewStatus, string> = {
  open: 'باز (در انتظار بررسی)',
  investigating: 'در حال بررسی',
  resolved: 'تطبیق / حل‌شده',
};

export const AccountingReconciliationPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [comprehensive, setComprehensive] = useState<any>(null);

  // Date & Jalali month filter
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [month, setMonth] = useState<number>(0);

  // Inline review edits per checkKey
  const [reviewDrafts, setReviewDrafts] = useState<
    Record<string, { status: ReconciliationReviewStatus; note: string }>
  >({});
  const [savingReviewKey, setSavingReviewKey] = useState<string | null>(null);

  const [drillTab, setDrillTab] = useState<
    'pos' | 'shifts' | 'negative_stock' | 'open_credit' | 'payroll_unmatched' | 'saman_links' | 'sepidar_links' | 'review_audit'
  >('pos');

  const erpSnapshot = useMemo(() => {
    const receipts = (db.treasuryReceipts || []).filter((r) => r.periodId === activePeriodId && r.status === 'confirmed');
    const payments = (db.treasuryPayments || []).filter((p) => p.periodId === activePeriodId && p.status === 'confirmed');

    const cashIn = receipts.reduce((s, r) => s + roundRial(getReceiptChannelBreakdown(r).cashRial), 0);
    const cashOut = payments.filter((p) => p.paymentMethod === 'cash').reduce((s, p) => s + roundRial(p.amount), 0);
    const bankIn = receipts.reduce((s, r) => {
      const br = getReceiptChannelBreakdown(r);
      return s + roundRial(br.bankTransferRial + br.posRial);
    }, 0);
    const bankOut = payments
      .filter((p) => p.paymentMethod === 'bank_transfer' || p.paymentMethod === 'pos')
      .reduce((s, p) => s + roundRial(p.amount), 0);

    const salesTotal = (db.salesTransactions || [])
      .filter((s: any) => !s.periodId || s.periodId === activePeriodId)
      .reduce((sum: number, s: any) => sum + roundRial(s.netAmount || s.totalAmount || 0), 0);

    const finalizedPayrolls = (db.payrollPeriods || [])
      .filter((pp) => (!pp.periodId || pp.periodId === activePeriodId) && (pp.status === 'ثبت شده' || pp.status === 'بسته شده'))
      .map((pp) => computeRealPayrollAccrualSummary(pp, (db.payrollItems || []).filter((it) => it.payrollPeriodId === pp.id)));

    const payrollAccruedNetRial = finalizedPayrolls.reduce((s, p) => s + p.netPayable, 0);
    const payrollAccruedEmployerCostRial = finalizedPayrolls.reduce((s, p) => s + p.totalEmployerCost, 0);

    const payrollTreasuryPayments = payments
      .filter((p) => String(p.paymentNo || '').startsWith('PAYROLL-') || String(p.description || '').includes('حقوق'))
      .map((p) => ({
        id: p.id,
        paymentNo: p.paymentNo || p.id,
        beneficiaryName: p.beneficiaryName || 'پرسنل',
        amount: roundRial(p.amount),
        date: p.date || '',
      }));

    return {
      treasuryCashBalance: cashIn - cashOut,
      treasuryBankBalance: bankIn - bankOut,
      salesTotalRial: salesTotal,
      erpSalesNetRial: salesTotal,
      payrollAccruedNetRial,
      payrollAccruedEmployerCostRial,
      payrollTreasuryPayments,
    };
  }, [db, activePeriodId]);

  const loadReconciliation = useCallback(
    async (opts?: { fromDate?: string; toDate?: string; month?: number }) => {
      if (!activePeriodId || activePeriodId === 'p-default') return;
      setLoading(true);
      try {
        const fDate = opts?.fromDate ?? fromDate;
        const tDate = opts?.toDate ?? toDate;
        const m = opts?.month ?? month;
        const [fourWay, comp] = await Promise.all([
          fetchReconciliationDashboard(activePeriodId, erpSnapshot, activeBranchId),
          fetchComprehensiveReconciliation(
            activePeriodId,
            {
              ...erpSnapshot,
              fromDate: fDate || undefined,
              toDate: tDate || undefined,
              month: m > 0 ? String(m).padStart(2, '0') : undefined,
            },
            activeBranchId
          ),
        ]);
        setData(fourWay.reconciliation);
        setComprehensive(comp.report);

        const drafts: Record<string, { status: ReconciliationReviewStatus; note: string }> = {};
        for (const c of comp.report?.checks || []) {
          drafts[c.key] = {
            status: (c.reviewStatus || 'open') as ReconciliationReviewStatus,
            note: c.reviewNote || '',
          };
        }
        setReviewDrafts(drafts);
      } catch (err: any) {
        feedback.error(err?.message || 'خطا در محاسبه داشبورد مغایرت‌گیری');
      } finally {
        setLoading(false);
      }
    },
    [activeBranchId, activePeriodId, erpSnapshot, feedback, fromDate, month, toDate]
  );

  useEffect(() => {
    void loadReconciliation();
  }, [loadReconciliation]);

  const handleSaveReview = async (checkKey: string) => {
    const draft = reviewDrafts[checkKey];
    if (!draft) return;
    setSavingReviewKey(checkKey);
    try {
      await saveReconciliationReviewApi(
        activePeriodId,
        { checkKey, reviewStatus: draft.status, note: draft.note },
        activeBranchId
      );
      feedback.success('وضعیت پیگیری و یادداشت مغایرت ذخیره شد.');
      await loadReconciliation();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره وضعیت بررسی مغایرت');
    } finally {
      setSavingReviewKey(null);
    }
  };

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-black text-white flex items-center gap-2">
          <GitCompare className="w-4 h-4 text-sky-400" />
          داشبورد جامع مغایرت‌گیری هم‌مبنا (دفترکل، POS، شیفت، انبار، COGS، VAT خرید/فروش، حقوق، سامان و سپیدار)
        </h3>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onClick={() => void loadReconciliation()}
        >
          بروزرسانی تطبیق
        </ErpButton>
      </div>

      {/* Date Range & Jalali Month Filters */}
      <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-end gap-3 text-xs">
        <div className="w-40">
          <label className="block text-[11px] text-slate-400 mb-1">از تاریخ</label>
          <ShamsiDatePicker value={fromDate} onChange={setFromDate} />
        </div>
        <div className="w-40">
          <label className="block text-[11px] text-slate-400 mb-1">تا تاریخ</label>
          <ShamsiDatePicker value={toDate} onChange={setToDate} />
        </div>
        <div className="w-40">
          <label className="block text-[11px] text-slate-400 mb-1">فیلتر ماه شمسی</label>
          <select
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
          >
            <option value={0}>کل دوره مالی</option>
            {JALALI_MONTHS.map((mName, idx) => (
              <option key={idx + 1} value={idx + 1}>
                {toPersianDigits(idx + 1)} — {mName}
              </option>
            ))}
          </select>
        </div>
        <ErpButton variant="primary" size="sm" onClick={() => void loadReconciliation()}>
          اعمال بازه
        </ErpButton>
        <ErpButton
          variant="secondary"
          size="sm"
          onClick={() => {
            setFromDate('');
            setToDate('');
            setMonth(0);
            void loadReconciliation({ fromDate: '', toDate: '', month: 0 });
          }}
        >
          کل دوره
        </ErpButton>
      </div>

      {data && (
        <KpiStrip
          items={[
            {
              label: 'تراز کل دفترکل ERP',
              value: data.glBalanced ? 'تراز ۱۰۰٪' : 'عدم تراز!',
              sublabel: `${formatWithCommas(data.glTotalDebit)} ریال`,
              tone: data.glBalanced ? 'success' : 'danger',
            },
            {
              label: 'اسناد غیرتولیدی سامان (Staging -> GL)',
              value: `${toPersianDigits(data.saman.postedCount)} / ${toPersianDigits(data.saman.totalVouchers)}`,
              sublabel: `مستثنی تولید: ${toPersianDigits(data.saman.excludedProductionCount)} | نامتوازن: ${toPersianDigits(data.saman.unbalancedCount)}`,
              tone: data.saman.driftCount > 0 ? 'danger' : 'default',
            },
            {
              label: 'اسناد سپیدار (Staging -> GL)',
              value: `${toPersianDigits(data.sepidar.salesPostedCount)} / ${toPersianDigits(data.sepidar.salesCount)}`,
              sublabel: `قرنطینه وضعیت نامعلوم: ${toPersianDigits(data.sepidar.quarantinedUnknownStatus)}`,
              tone: data.sepidar.quarantinedUnknownStatus > 0 ? 'warning' : 'default',
            },
            {
              label: 'خلاصه کنترل‌های مغایرت',
              value: `${toPersianDigits(comprehensive?.summary?.mismatchChecksCount || 0)} مغایرت / ${toPersianDigits(comprehensive?.summary?.incompleteChecksCount || 0)} ناقص / ${toPersianDigits(comprehensive?.summary?.notComparableChecksCount || 0)} غیرقابل مقایسه`,
              sublabel: `Drift پس از ثبت: ${toPersianDigits((data.driftAlerts || []).length)} | موجودی منفی: ${toPersianDigits(comprehensive?.summary?.negativeStockItemsCount || 0)}`,
              tone:
                (comprehensive?.summary?.mismatchChecksCount || 0) > 0 || (data.driftAlerts || []).length > 0
                  ? 'danger'
                  : (comprehensive?.summary?.incompleteChecksCount || 0) > 0 || (comprehensive?.summary?.notComparableChecksCount || 0) > 0
                    ? 'warning'
                    : 'success',
            },
          ]}
        />
      )}

      {/* COMPREHENSIVE SAME-BASIS RECONCILIATION MATRIX WITH EXPLICIT STATUS & REVIEW */}
      {comprehensive && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
          <h4 className="text-xs font-black text-emerald-300 flex items-center gap-1.5">
            <Landmark className="w-4 h-4" />
            ماتریس تطبیق هم‌مبنا (تشخیص صریح «تطبیق کامل»، «دارای مغایرت» و «قابل محاسبه نیست / داده ناقص است» + ثبت وضعیت پیگیری)
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse tabular-nums">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="p-2.5">محور تطبیق</th>
                  <th className="p-2.5">مبنای مقایسه</th>
                  <th className="p-2.5">مقدار زیرسیستم (ریال)</th>
                  <th className="p-2.5">مقدار دفترکل قطعی (ریال)</th>
                  <th className="p-2.5">اختلاف (ریال)</th>
                  <th className="p-2.5">وضعیت کنترل</th>
                  <th className="p-2.5">پیگیری / یادداشت حسابدار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(comprehensive.checks || []).map((c: any) => {
                  const status = c.status || (c.diff === 0 ? 'matched' : 'mismatch');
                  const draft = reviewDrafts[c.key] || { status: 'open', note: '' };
                  return (
                    <tr key={c.key} className="hover:bg-slate-900/50 align-top">
                      <td className="p-2.5 font-bold text-slate-200">{c.title}</td>
                      <td className="p-2.5 text-[11px] text-slate-400">{c.basis}</td>
                      <td className="p-2.5 font-mono text-sky-300">
                        {c.subsystemAmount === null ? '—' : formatWithCommas(c.subsystemAmount)}
                      </td>
                      <td className="p-2.5 font-mono text-amber-300">
                        {c.glAmount === null ? '—' : formatWithCommas(c.glAmount)}
                      </td>
                      <td
                        className={`p-2.5 font-mono font-black ${
                          status === 'matched'
                            ? 'text-emerald-400'
                            : status === 'not_comparable'
                              ? 'text-slate-400'
                              : status === 'incomplete_data'
                                ? 'text-amber-300'
                                : 'text-rose-400'
                        }`}
                      >
                        {c.diff === null ? (status === 'not_comparable' ? 'قابل مقایسه نیست' : 'نامشخص') : formatWithCommas(c.diff)}
                      </td>
                      <td className="p-2.5">
                        {status === 'matched' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> تطبیق کامل
                          </span>
                        ) : status === 'not_comparable' ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 text-slate-300 font-bold">
                              <Scale className="w-3.5 h-3.5 text-sky-400" /> قابل مقایسه نیست
                            </span>
                            {c.incompleteReason && (
                              <div className="text-[10px] text-slate-400 max-w-xs">{c.incompleteReason}</div>
                            )}
                          </div>
                        ) : status === 'incomplete_data' ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 text-amber-300 font-bold">
                              <HelpCircle className="w-3.5 h-3.5" /> داده ناقص است
                            </span>
                            {c.incompleteReason && (
                              <div className="text-[10px] text-amber-200/80 max-w-xs">{c.incompleteReason}</div>
                            )}
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-400 font-bold">
                            <AlertTriangle className="w-3.5 h-3.5" /> دارای مغایرت ({toPersianDigits(c.drillDownCount)} رکورد)
                          </span>
                        )}
                      </td>
                      <td className="p-2.5">
                        <div className="flex flex-col gap-1 min-w-[200px]">
                          <div className="flex items-center gap-1">
                            <select
                              value={draft.status}
                              onChange={(e) =>
                                setReviewDrafts((prev) => ({
                                  ...prev,
                                  [c.key]: { ...draft, status: e.target.value as ReconciliationReviewStatus },
                                }))
                              }
                              className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-white"
                            >
                              {(Object.keys(REVIEW_STATUS_LABELS) as ReconciliationReviewStatus[]).map((st) => (
                                <option key={st} value={st}>
                                  {REVIEW_STATUS_LABELS[st]}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={savingReviewKey === c.key}
                              onClick={() => void handleSaveReview(c.key)}
                              title="ذخیره وضعیت پیگیری"
                              className="p-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
                            >
                              <Save className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <input
                            type="text"
                            value={draft.note}
                            onChange={(e) =>
                              setReviewDrafts((prev) => ({
                                ...prev,
                                [c.key]: { ...draft, note: e.target.value },
                              }))
                            }
                            placeholder="یادداشت پیگیری..."
                            className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-[10px] text-slate-200"
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* INTERACTIVE DRILL-DOWN TO SOURCE DOCUMENTS (SEPARATE SAMAN vs SEPIDAR) */}
      {comprehensive && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-black text-sky-300 flex items-center gap-1.5">
              <Eye className="w-4 h-4" />
              جزئیات و ردگیری اسناد مبدأ (Drill-Down مستقل)
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'pos', label: `فاکتورهای صندوق (${toPersianDigits((comprehensive.drillDown?.posInvoices || []).length)})` },
                { id: 'shifts', label: `شیفت‌های صندوق (${toPersianDigits((comprehensive.drillDown?.shifts || []).length)})` },
                { id: 'negative_stock', label: `موجودی منفی (${toPersianDigits((comprehensive.drillDown?.negativeStock || []).length)})` },
                { id: 'open_credit', label: `نسیه باز (${toPersianDigits((comprehensive.drillDown?.openCreditCustomers || []).length)})` },
                { id: 'payroll_unmatched', label: `پرداخت حقوق تطبیق‌نشده (${toPersianDigits((comprehensive.drillDown?.unmatchedPersonnelPayments || []).length)})` },
                { id: 'saman_links', label: `اسناد سامان (${toPersianDigits((comprehensive.drillDown?.samanPostedLinks || []).length)})` },
                { id: 'sepidar_links', label: `اسناد سپیدار (${toPersianDigits((comprehensive.drillDown?.sepidarPostedLinks || []).length)})` },
                { id: 'review_audit', label: `تاریخچه پیگیری‌ها (${toPersianDigits((comprehensive.reviewAuditHistory || []).length)})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDrillTab(t.id as any)}
                  className={`px-2.5 py-1 rounded-lg font-bold ${
                    drillTab === t.id ? 'bg-sky-600 text-white' : 'bg-slate-900 text-slate-400 border border-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {drillTab === 'pos' && (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2">فاکتور</th>
                    <th className="p-2">تاریخ</th>
                    <th className="p-2">مشتری</th>
                    <th className="p-2">خالص (ریال)</th>
                    <th className="p-2">COGS</th>
                    <th className="p-2">سند فروش / COGS / دریافت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(comprehensive.drillDown?.posInvoices || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-4 text-center text-slate-500">
                        فاکتور صندوقی در این بازه ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    comprehensive.drillDown.posInvoices.map((i: any) => (
                      <tr key={i.id}>
                        <td className="p-2 font-mono text-sky-300">{i.invoiceNo}</td>
                        <td className="p-2">{toPersianDigits(i.date)}</td>
                        <td className="p-2 text-white">{i.customerName}</td>
                        <td className="p-2 font-mono">{formatWithCommas(i.netTotal)}</td>
                        <td className="p-2 font-mono text-amber-300">{formatWithCommas(i.cogsTotal)}</td>
                        <td className="p-2 font-mono text-[11px] text-emerald-300">
                          {i.saleVoucherNo || '—'} / {i.cogsVoucherNo || '—'} / {i.receiptVoucherNo || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {drillTab === 'shifts' && (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2">شماره شیفت</th>
                    <th className="p-2">تاریخ</th>
                    <th className="p-2">صندوق / صندوقدار</th>
                    <th className="p-2">مورد انتظار</th>
                    <th className="p-2">شمارش‌شده</th>
                    <th className="p-2">اختلاف (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(comprehensive.drillDown?.shifts || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-4 text-center text-slate-500">
                        شیفت بسته‌ای در این بازه یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    comprehensive.drillDown.shifts.map((s: any) => (
                      <tr key={s.id}>
                        <td className="p-2 font-mono text-sky-300">{s.shiftNo}</td>
                        <td className="p-2">{toPersianDigits(s.shiftDate)}</td>
                        <td className="p-2 text-white">
                          {s.cashDrawerName ? `${s.cashDrawerName} (${s.cashierName})` : s.cashierName}
                        </td>
                        <td className="p-2 font-mono">{formatWithCommas(s.expectedCashRial)}</td>
                        <td className="p-2 font-mono">{formatWithCommas(s.countedCashRial || 0)}</td>
                        <td className={`p-2 font-mono font-bold ${(s.discrepancyRial || 0) === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {formatWithCommas(s.discrepancyRial || 0)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {drillTab === 'negative_stock' && (
            <div className="space-y-1.5">
              {(comprehensive.drillDown?.negativeStock || []).length === 0 ? (
                <div className="p-4 text-center text-emerald-400">هیچ قلمی دارای موجودی منفی نیست.</div>
              ) : (
                comprehensive.drillDown.negativeStock.map((n: any) => (
                  <div key={`${n.itemId}-${n.warehouseId}`} className="flex justify-between p-2 bg-rose-500/10 border border-rose-500/30 rounded-xl">
                    <span>
                      {n.itemName} ({n.warehouseName})
                    </span>
                    <strong className="font-mono text-rose-300">
                      {toPersianDigits(n.endingQty)} {n.unit}
                    </strong>
                  </div>
                ))
              )}
            </div>
          )}

          {drillTab === 'open_credit' && (
            <div className="space-y-1.5">
              {(comprehensive.drillDown?.openCreditCustomers || []).length === 0 ? (
                <div className="p-4 text-center text-slate-500">مانده نسیه باز صندوقی وجود ندارد.</div>
              ) : (
                comprehensive.drillDown.openCreditCustomers.map((c: any) => (
                  <div key={c.customerId} className="flex justify-between p-2 bg-slate-900 border border-slate-800 rounded-xl">
                    <span>
                      {c.customerName} ({toPersianDigits(c.count)} فاکتور)
                    </span>
                    <strong className="font-mono text-amber-300">{formatWithCommas(c.creditRial)} ریال</strong>
                  </div>
                ))
              )}
            </div>
          )}

          {drillTab === 'payroll_unmatched' && (
            <div className="space-y-1.5">
              {(comprehensive.drillDown?.unmatchedPersonnelPayments || []).length === 0 ? (
                <div className="p-4 text-center text-emerald-400">همه پرداخت‌های پرسنلی با تعهدات حقوق تطبیق یافته‌اند.</div>
              ) : (
                comprehensive.drillDown.unmatchedPersonnelPayments.map((p: any) => (
                  <div key={p.id} className="flex justify-between p-2 bg-amber-500/10 border border-amber-500/30 rounded-xl">
                    <span>
                      {p.paymentNo} — {p.beneficiaryName} ({toPersianDigits(p.date)})
                    </span>
                    <strong className="font-mono text-amber-300">{formatWithCommas(p.amount)} ریال</strong>
                  </div>
                ))
              )}
            </div>
          )}

          {drillTab === 'saman_links' && (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2">شناسه سند در سامان</th>
                    <th className="p-2">نوع سند مبدأ</th>
                    <th className="p-2">شماره سند دفترکل ERP</th>
                    <th className="p-2">ثبت‌کننده</th>
                    <th className="p-2">وضعیت Drift</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(comprehensive.drillDown?.samanPostedLinks || []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-slate-500">
                        سند قطعی‌شده‌ای از سامان در این دوره ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    comprehensive.drillDown.samanPostedLinks.map((l: any) => (
                      <tr key={l.id}>
                        <td className="p-2 font-mono text-indigo-300">{l.sourceDocId}</td>
                        <td className="p-2 text-slate-300">{l.sourceDocType || '—'}</td>
                        <td className="p-2 font-mono text-emerald-300">{l.journalVoucherNo || '—'}</td>
                        <td className="p-2 text-slate-300">{l.postedBy || '—'}</td>
                        <td className="p-2">
                          {l.driftStatus === 'drift_detected' ? (
                            <span className="text-rose-400 font-bold">تغییر پس از ثبت!</span>
                          ) : (
                            <span className="text-emerald-400">سالم</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {drillTab === 'sepidar_links' && (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2">شناسه سند در سپیدار</th>
                    <th className="p-2">نوع سند مبدأ</th>
                    <th className="p-2">شماره سند دفترکل ERP</th>
                    <th className="p-2">ثبت‌کننده</th>
                    <th className="p-2">وضعیت Drift</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(comprehensive.drillDown?.sepidarPostedLinks || []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-slate-500">
                        سند قطعی‌شده‌ای از سپیدار در این دوره ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    comprehensive.drillDown.sepidarPostedLinks.map((l: any) => (
                      <tr key={l.id}>
                        <td className="p-2 font-mono text-cyan-300">{l.sourceDocId}</td>
                        <td className="p-2 text-slate-300">{l.sourceDocType || '—'}</td>
                        <td className="p-2 font-mono text-emerald-300">{l.journalVoucherNo || '—'}</td>
                        <td className="p-2 text-slate-300">{l.postedBy || '—'}</td>
                        <td className="p-2">
                          {l.driftStatus === 'drift_detected' ? (
                            <span className="text-rose-400 font-bold">تغییر پس از ثبت!</span>
                          ) : (
                            <span className="text-emerald-400">سالم</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {drillTab === 'review_audit' && (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2">زمان ثبت</th>
                    <th className="p-2">کاربر</th>
                    <th className="p-2">محور مغایرت</th>
                    <th className="p-2">وضعیت قبلی ← جدید</th>
                    <th className="p-2">یادداشت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(comprehensive.reviewAuditHistory || []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-slate-500">
                        هنوز تغییری در وضعیت بررسی مغایرت‌ها ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    comprehensive.reviewAuditHistory.map((a: any) => (
                      <tr key={a.id}>
                        <td className="p-2 font-mono text-[11px] text-slate-400" dir="ltr">
                          {new Date(a.createdAt).toLocaleString('fa-IR')}
                        </td>
                        <td className="p-2 font-bold text-white">{a.actorName}</td>
                        <td className="p-2 font-mono text-sky-300">{a.checkKey}</td>
                        <td className="p-2">
                          <span className="text-slate-400">{REVIEW_STATUS_LABELS[a.beforeStatus as ReconciliationReviewStatus] || a.beforeStatus}</span>
                          {' ← '}
                          <span className="text-emerald-300 font-bold">{REVIEW_STATUS_LABELS[a.afterStatus as ReconciliationReviewStatus] || a.afterStatus}</span>
                        </td>
                        <td className="p-2 text-slate-300">{a.note || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Saman & Sepidar Summary + Post-Posting Drift */}
      {data && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2 text-xs">
              <div className="font-black text-indigo-300 flex items-center gap-1.5">
                <Database className="w-4 h-4" />
                وضعیت تطبیق حسابداری سامان (مستقل — بدون تولید)
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">جمع بدهکار Staging غیرتولیدی:</span>
                <strong className="font-mono text-white">{formatWithCommas(data.saman.stagingTotalDebit)} ریال</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">جمع بدهکار قطعی‌شده از سامان در دفترکل:</span>
                <strong className="font-mono text-emerald-300">{formatWithCommas(data.saman.postedGlDebit)} ریال</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">اسناد متوقف / آماده:</span>
                <strong className="text-amber-300">
                  {toPersianDigits(data.saman.blockedCount)} متوقف • {toPersianDigits(data.saman.readyCount)} آماده
                </strong>
              </div>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2 text-xs">
              <div className="font-black text-cyan-300 flex items-center gap-1.5">
                <Scale className="w-4 h-4" />
                وضعیت تطبیق صندوق سپیدار (Staging مستقل)
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">فروش خالص Staging سپیدار:</span>
                <strong className="font-mono text-white">{formatWithCommas(data.sepidar.salesNetTotal)} ریال</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">مرجوعی فروش سپیدار:</span>
                <strong className="font-mono text-rose-300">{formatWithCommas(data.sepidar.returnsTotal)} ریال</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">جمع دریافت‌های تفکیکی سپیدار:</span>
                <strong className="font-mono text-emerald-300">{formatWithCommas(data.sepidar.receiptsTotal)} ریال</strong>
              </div>
            </div>
          </div>

          {(data.driftAlerts || []).length > 0 && (
            <div className="bg-rose-500/10 border border-rose-500/35 rounded-2xl p-4 space-y-2 text-xs">
              <div className="font-black text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                هشدار تغییرات پس از ثبت قطعی (Post-Posting Drift)
              </div>
              {data.driftAlerts.map((d: any) => (
                <div
                  key={d.id}
                  className="bg-slate-950/70 border border-rose-500/25 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <strong className="text-white">{d.sourceSystem}</strong> — سند مبدأ{' '}
                    <span className="font-mono text-amber-300">{d.sourceDocId}</span> (سند دفترکل:{' '}
                    <span className="font-mono text-sky-300">{d.journalVoucherNo}</span>)
                    <div className="text-[11px] text-rose-200">{d.driftDetail}</div>
                  </div>
                  <span className="text-[11px] text-amber-300 font-bold">
                    از تب «پل‌های انتقال» گزینه «برگشت و ثبت مجدد» را اجرا کنید.
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
