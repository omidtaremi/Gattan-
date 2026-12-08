/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 8: 4-Way Reconciliation & Post-Posting Drift Control Dashboard
 * - Compares ERP GL vs Saman Staging (explicitly excluding Saman production)
 * - Compares ERP GL vs Sepidar Staging
 * - Compares ERP GL vs ERP Subsystems (Treasury Cash/Bank, Real Expense Ledger, ERP Sales)
 * - Highlights SHA-256 Post-Posting Drift Alerts for controlled reversal + repost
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
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import { roundRial } from '../../shared/accounting';
import { fetchReconciliationDashboard } from '../../services/accountingService';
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

    return {
      treasuryCashBalance: cashIn - cashOut,
      treasuryBankBalance: bankIn - bankOut,
      salesTotalRial: salesTotal,
    };
  }, [db, activePeriodId]);

  const loadReconciliation = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchReconciliationDashboard(activePeriodId, erpSnapshot, activeBranchId);
      setData(res.reconciliation);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در محاسبه داشبورد مغایرت‌گیری');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, erpSnapshot, feedback]);

  useEffect(() => {
    void loadReconciliation();
  }, [loadReconciliation]);

  const rowsErpVsGl = data
    ? [
        {
          title: 'مانده صندوق نقدی (خزانه ERP در برابر حساب ۱۱۰۱ دفترکل)',
          sourceVal: data.erpVsGl.cash.erp,
          glVal: data.erpVsGl.cash.gl,
          diff: data.erpVsGl.cash.diff,
        },
        {
          title: 'مانده حساب‌های بانکی (خزانه ERP در برابر حساب ۱۱۰۲ دفترکل)',
          sourceVal: data.erpVsGl.bank.erp,
          glVal: data.erpVsGl.bank.gl,
          diff: data.erpVsGl.bank.diff,
        },
        {
          title: 'جمع هزینه‌های واقعی (دفتر هزینه فاز ۲ در برابر گروه ۷ دفترکل)',
          sourceVal: data.erpVsGl.expenses.realExpenseLedger,
          glVal: data.erpVsGl.expenses.glExpense,
          diff: data.erpVsGl.expenses.diff,
        },
        {
          title: 'جمع فروش ERP در برابر درآمدهای گروه ۵ دفترکل',
          sourceVal: data.erpVsGl.sales.erpSales,
          glVal: data.erpVsGl.sales.glRevenue,
          diff: data.erpVsGl.sales.diff,
        },
      ]
    : [];

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-black text-white flex items-center gap-2">
          <GitCompare className="w-4 h-4 text-sky-400" />
          داشبورد جامع مغایرت‌گیری ۴ جانبه (دفترکل، زیرسیستم‌های ERP، سامان و سپیدار)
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
        <>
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
                sublabel: 'نیازمند برگشت سند و ثبت مجدد کنترل‌شده',
                tone: (data.driftAlerts || []).length > 0 ? 'danger' : 'success',
              },
            ]}
          />

          {/* ERP Subsystems vs GL Table */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
            <h4 className="text-xs font-black text-emerald-300 flex items-center gap-1.5">
              <Landmark className="w-4 h-4" />
              تطبیق زیرسیستم‌های داخلی ERP با مانده دفترکل قطعی
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2.5">محور تطبیق</th>
                    <th className="p-2.5">مانده زیرسیستم ERP (ریال)</th>
                    <th className="p-2.5">مانده دفترکل قطعی (ریال)</th>
                    <th className="p-2.5">اختلاف (ریال)</th>
                    <th className="p-2.5">وضعیت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {rowsErpVsGl.map((r, i) => (
                    <tr key={i}>
                      <td className="p-2.5 font-bold text-slate-200">{r.title}</td>
                      <td className="p-2.5 font-mono text-sky-300">{formatWithCommas(r.sourceVal)}</td>
                      <td className="p-2.5 font-mono text-amber-300">{formatWithCommas(r.glVal)}</td>
                      <td className={`p-2.5 font-mono font-black ${r.diff === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {formatWithCommas(r.diff)}
                      </td>
                      <td className="p-2.5">
                        {r.diff === 0 ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> مطابق
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-300 font-bold">
                            <AlertTriangle className="w-3.5 h-3.5" /> دارای اختلاف
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Saman & Sepidar Summary Comparison */}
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
                <span className="text-slate-400">اسناد متوقف / نامتوازن / آماده:</span>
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

          {/* Post-Posting Drift Alerts */}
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
