/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Same-Basis Reconciliation & Post-Posting Drift Control Dashboard
 * - 4-Way GL vs Saman Staging (excl. production) vs Sepidar Staging vs ERP Subsystems
 * - Same-Basis Period-to-Period & Ending-Balance checks across POS Sales, Receipts,
 *   AR Aging/Credit, Unified Inventory Valuation, COGS, VAT Output, and Real Payroll
 * - Interactive Drill-Down to source documents & real GL voucher numbers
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
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import { roundRial } from '../../shared/accounting';
import { computeRealPayrollAccrualSummary } from '../../shared/erpOperations';
import { fetchReconciliationDashboard } from '../../services/accountingService';
import { fetchComprehensiveReconciliation } from '../../services/erpOperationsService';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
}

export const AccountingReconciliationPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [comprehensive, setComprehensive] = useState<any>(null);
  const [drillTab, setDrillTab] = useState<'pos' | 'negative_stock' | 'open_credit' | 'payroll_unmatched'>('pos');

  const erpSnapshot = useMemo(() => {
    const receipts = (db.treasuryReceipts || []).filter((r) => r.periodId === activePeriodId && r.status === 'confirmed');
    const payments = (db.treasuryPayments || []).filter((p) => p.periodId === activePeriodId && p.status === 'confirmed');

    const cashIn = receipts.filter((r) => r.paymentMethod === 'cash').reduce((s, r) => s + roundRial(r.amount), 0);
    const cashOut = payments.filter((p) => p.paymentMethod === 'cash').reduce((s, p) => s + roundRial(p.amount), 0);
    const bankIn = receipts
      .filter((r) => r.paymentMethod === 'bank_transfer' || r.paymentMethod === 'pos')
      .reduce((s, r) => s + roundRial(r.amount), 0);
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

  const loadReconciliation = useCallback(async () => {
    setLoading(true);
    try {
      const [fourWay, comp] = await Promise.all([
        fetchReconciliationDashboard(activePeriodId, erpSnapshot, activeBranchId),
        fetchComprehensiveReconciliation(activePeriodId, erpSnapshot, activeBranchId),
      ]);
      setData(fourWay.reconciliation);
      setComprehensive(comp.report);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در محاسبه داشبورد مغایرت‌گیری');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, erpSnapshot, feedback]);

  useEffect(() => {
    void loadReconciliation();
  }, [loadReconciliation]);

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-black text-white flex items-center gap-2">
          <GitCompare className="w-4 h-4 text-sky-400" />
          داشبورد جامع مغایرت‌گیری هم‌مبنا (دفترکل، صندوق POS، انبار، COGS، حقوق، سامان و سپیدار)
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
              label: 'هشدار تغییر پس از ثبت (Drift)',
              value: toPersianDigits((data.driftAlerts || []).length),
              sublabel: `موجودی منفی: ${toPersianDigits(comprehensive?.summary?.negativeStockItemsCount || 0)} | پرداخت حقوق تطبیق‌نشده: ${toPersianDigits(comprehensive?.summary?.unmatchedPersonnelPaymentsCount || 0)}`,
              tone: (data.driftAlerts || []).length > 0 ? 'danger' : 'success',
            },
          ]}
        />
      )}

      {/* COMPREHENSIVE SAME-BASIS RECONCILIATION MATRIX */}
      {comprehensive && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
          <h4 className="text-xs font-black text-emerald-300 flex items-center gap-1.5">
            <Landmark className="w-4 h-4" />
            ماتریس تطبیق هم‌مبنا (مقایسه دقیق دوره به دوره و مانده پایان دوره — بدون مخلوط‌کردن فروش و دریافت)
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
                  <th className="p-2.5">وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(comprehensive.checks || []).map((c: any) => (
                  <tr key={c.key} className="hover:bg-slate-900/50">
                    <td className="p-2.5 font-bold text-slate-200">{c.title}</td>
                    <td className="p-2.5 text-[11px] text-slate-400">{c.basis}</td>
                    <td className="p-2.5 font-mono text-sky-300">{formatWithCommas(c.subsystemAmount)}</td>
                    <td className="p-2.5 font-mono text-amber-300">{formatWithCommas(c.glAmount)}</td>
                    <td className={`p-2.5 font-mono font-black ${c.diff === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {formatWithCommas(c.diff)}
                    </td>
                    <td className="p-2.5">
                      {c.diff === 0 ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                          <CheckCircle2 className="w-3.5 h-3.5" /> مطابق
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-300 font-bold">
                          <AlertTriangle className="w-3.5 h-3.5" /> نیازمند بررسی ({toPersianDigits(c.drillDownCount)} سند)
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* INTERACTIVE DRILL-DOWN TO SOURCE DOCUMENTS */}
      {comprehensive && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-black text-sky-300 flex items-center gap-1.5">
              <Eye className="w-4 h-4" />
              جزئیات و ردگیری اسناد مبدأ (Drill-Down)
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'pos', label: `فاکتورهای صندوق (${toPersianDigits((comprehensive.drillDown?.posInvoices || []).length)})` },
                { id: 'negative_stock', label: `موجودی منفی (${toPersianDigits((comprehensive.drillDown?.negativeStock || []).length)})` },
                { id: 'open_credit', label: `نسیه باز مشتریان (${toPersianDigits((comprehensive.drillDown?.openCreditCustomers || []).length)})` },
                { id: 'payroll_unmatched', label: `پرداخت حقوق تطبیق‌نشده (${toPersianDigits((comprehensive.drillDown?.unmatchedPersonnelPayments || []).length)})` },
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
                    <tr><td colSpan={6} className="p-4 text-center text-slate-500">فاکتور صندوقی در این دوره ثبت نشده است.</td></tr>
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

          {drillTab === 'negative_stock' && (
            <div className="space-y-1.5">
              {(comprehensive.drillDown?.negativeStock || []).length === 0 ? (
                <div className="p-4 text-center text-emerald-400">هیچ قلمی دارای موجودی منفی نیست.</div>
              ) : (
                comprehensive.drillDown.negativeStock.map((n: any) => (
                  <div key={`${n.itemId}-${n.warehouseId}`} className="flex justify-between p-2 bg-rose-500/10 border border-rose-500/30 rounded-xl">
                    <span>{n.itemName} ({n.warehouseName})</span>
                    <strong className="font-mono text-rose-300">{toPersianDigits(n.endingQty)} {n.unit}</strong>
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
                    <span>{c.customerName} ({toPersianDigits(c.count)} فاکتور)</span>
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
                    <span>{p.paymentNo} — {p.beneficiaryName} ({toPersianDigits(p.date)})</span>
                    <strong className="font-mono text-amber-300">{formatWithCommas(p.amount)} ریال</strong>
                  </div>
                ))
              )}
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
                وضعیت تطبیق حسابداری سامان (بدون تولید)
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
