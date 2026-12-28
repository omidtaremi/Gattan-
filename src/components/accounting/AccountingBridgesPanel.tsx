/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 2 Bridges Panel (Phases 3, 4, 5 & 6):
 * - Bridge Account Configurations (Default Disabled Until Accountant Approves)
 * - Phase 3: Saman Controlled Voucher-Level Bridge (Explicitly Excludes Saman Production)
 * - Phase 4: Sepidar Selective Bridge (staging_only default; Sale/Return & Split Receipt)
 * - Phases 5-6: ERP Internal Subsystems Bridges (Treasury with EXP-PAY anti-double-counting, Sales, Purchase, ERP Production/COGS, Payroll)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  GitMerge,
  Settings,
  Database,
  Layers,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Send,
  RotateCcw,
  Eye,
  Ban,
  ShieldCheck,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  BRIDGE_KEY_LABELS_FA,
  roundRial,
  type AccAccount,
  type AccBridgeKey,
  type AccSubsystemBridgeConfig,
} from '../../shared/accounting';
import { computeRealPayrollAccrualSummary } from '../../shared/erpOperations';
import { formatReceiptMethodLabelFa, getReceiptChannelBreakdown } from '../../shared/treasuryReceipt';
import {
  fetchBridgeConfigs,
  fetchSamanBridgePreview,
  fetchSepidarBridgePreview,
  postErpBridgeBatchApi,
  postSamanVoucherApi,
  postSepidarDocumentApi,
  previewErpBridgeApi,
  saveBridgeConfigApi,
} from '../../services/accountingService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  canApprove: boolean;
  refreshKey?: number;
  onRefreshAccounting: () => Promise<void>;
}

type BridgeSection = 'configs' | 'saman' | 'sepidar' | 'erp';

const ERP_BRIDGE_KEYS: AccBridgeKey[] = [
  'treasury_receipt',
  'treasury_payment',
  'erp_sales',
  'erp_purchase',
  'erp_production_cogs',
  'erp_payroll',
];

export const AccountingBridgesPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  accounts,
  canApprove,
  refreshKey,
  onRefreshAccounting,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<BridgeSection>('configs');
  const [loading, setLoading] = useState(false);

  // Configs
  const [configs, setConfigs] = useState<AccSubsystemBridgeConfig[]>([]);
  const [editingCfg, setEditingCfg] = useState<AccSubsystemBridgeConfig | null>(null);

  // Saman Bridge
  const [samanData, setSamanData] = useState<{
    excludedProductionCount: number;
    ownershipRuleStatus: string;
    vouchers: any[];
  } | null>(null);
  const [samanInspect, setSamanInspect] = useState<any | null>(null);

  // Sepidar Bridge
  const [sepidarKind, setSepidarKind] = useState<
    'sepidar_sales' | 'sepidar_receipts' | 'sepidar_purchases' | 'sepidar_payments'
  >('sepidar_sales');
  const [sepidarData, setSepidarData] = useState<any | null>(null);

  // ERP Subsystems Bridge
  const [selectedErpBridge, setSelectedErpBridge] = useState<AccBridgeKey>('treasury_receipt');
  const [erpPreview, setErpPreview] = useState<any | null>(null);
  const [postingBusy, setPostingBusy] = useState(false);

  const postableOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const accountTitleById = useMemo(
    () => new Map(accounts.map((a) => [a.id, `${a.code} — ${a.title}`])),
    [accounts]
  );

  // Extract ERP candidate records for selected bridge from AppDatabase (period-scoped)
  const buildErpBridgeRecords = useCallback(
    (key: AccBridgeKey) => {
      if (key === 'treasury_receipt') {
        return (db.treasuryReceipts || [])
          .filter(
            (r) =>
              r.periodId === activePeriodId &&
              r.status === 'confirmed' &&
              roundRial(r.amount) > 0 &&
              !r.linkedAccountingVoucherId &&
              !String(r.id || '').startsWith('trec-pos-')
          )
          .map((r) => {
            const breakdown = getReceiptChannelBreakdown(r);
            const payer = r.counterpartyName || (r as any).payerName || 'مشتری';
            const splitParts: string[] = [];
            if (breakdown.cashRial > 0) splitParts.push(`نقد ${formatWithCommas(breakdown.cashRial)}`);
            if (breakdown.posRial > 0) splitParts.push(`پوز ${formatWithCommas(breakdown.posRial)}`);
            if (breakdown.bankTransferRial > 0) splitParts.push(`بانک ${formatWithCommas(breakdown.bankTransferRial)}`);
            if (breakdown.chequeRial > 0) splitParts.push(`چک ${formatWithCommas(breakdown.chequeRial)}`);
            const methodSummary =
              splitParts.length > 1
                ? `ترکیبی: ${splitParts.join(' + ')}`
                : formatReceiptMethodLabelFa(r.paymentMethod);
            return {
              id: r.id,
              date: r.date || getTodayJalali(),
              docNo: r.receiptNo || r.id,
              title: `دریافت خزانه از ${payer} (${methodSummary})${r.sourceSystem === 'sepidar' ? ' [سپیدار]' : ''}`,
              amount: roundRial(r.amount),
              cashPartRial: breakdown.cashRial,
              posPartRial: breakdown.posRial,
              bankPartRial: breakdown.bankTransferRial,
              chequePartRial: breakdown.chequeRial,
              sepidarSourceId: r.sepidarSourceId || null,
            };
          });
      }
      if (key === 'treasury_payment') {
        return (db.treasuryPayments || [])
          .filter((p) => p.periodId === activePeriodId && p.status === 'confirmed' && roundRial(p.amount) > 0)
          .map((p) => ({
            id: p.id,
            date: p.date || getTodayJalali(),
            docNo: p.paymentNo || p.id,
            title: `پرداخت خزانه به ${p.beneficiaryName || 'ذینفع'} — ${p.description || ''}${p.sourceSystem === 'sepidar' ? ' [سپیدار]' : ''}`,
            amount: roundRial(p.amount),
            linkedExpenseNo: String(p.paymentNo || '').startsWith('EXP-PAY-') ? p.linkedInvoiceNo || p.paymentNo : null,
            linkedPayrollNo: String(p.paymentNo || '').startsWith('PAYROLL-PAY-') ? p.linkedInvoiceNo || p.paymentNo : null,
            sepidarSourceId: p.sepidarSourceId || null,
          }));
      }
      if (key === 'erp_sales') {
        return (db.salesTransactions || [])
          .filter((s: any) => (!s.periodId || s.periodId === activePeriodId) && roundRial(s.totalAmount || s.netAmount || s.salesAmount || 0) > 0)
          .slice(0, 200)
          .map((s: any) => ({
            id: s.id,
            date: s.date || s.dateStr || getTodayJalali(),
            docNo: s.invoiceNo || s.invoiceNumber || s.id,
            title: `فروش ERP — ${s.customerName || 'فروش عمومی'}${s.sourceSystem === 'sepidar' ? ' [سپیدار]' : ''}`,
            amount: roundRial(s.netAmount || s.totalAmount || s.salesAmount || 0),
            sepidarSourceId: s.sepidarSourceId || null,
          }));
      }
      if (key === 'erp_purchase') {
        return (db.purchaseInvoices || [])
          .filter((p: any) => p.periodId === activePeriodId && roundRial(p.totalAmount || 0) > 0)
          .map((p: any) => ({
            id: p.id,
            date: p.date || getTodayJalali(),
            docNo: p.invoiceNumber || p.id,
            title: `خرید ERP — ${p.supplierName || 'تأمین‌کننده'}`,
            amount: roundRial(p.totalAmount || 0),
          }));
      }
      if (key === 'erp_production_cogs') {
        return (db.endOfDaySurplusRecords || [])
          .filter((r: any) => r.periodId === activePeriodId && Array.isArray(r.items))
          .map((r: any) => {
            const totalVal = (r.items || []).reduce((sum: number, it: any) => {
              const qty = Number(it.wasteQty || 0);
              const cost = Number(it.unitCost || 0);
              return sum + roundRial(qty * cost);
            }, 0);
            return {
              id: r.id,
              date: r.date || getTodayJalali(),
              docNo: `PROD-${r.date || r.id}`,
              title: `ضایعات و بهای تمام‌شده تولید ERP (${r.departmentName || 'کارگاه'})`,
              amount: totalVal,
            };
          })
          .filter((x) => x.amount > 0);
      }
      if (key === 'erp_payroll') {
        return (db.payrollPeriods || [])
          .filter((pp: any) => !pp.periodId || pp.periodId === activePeriodId)
          .map((pp: any) => {
            const items = (db.payrollItems || []).filter((it: any) => it.payrollPeriodId === pp.id);
            const summary = computeRealPayrollAccrualSummary(pp, items);
            return {
              id: pp.id,
              date: pp.endDate || getTodayJalali(),
              docNo: `PAYROLL-${pp.id}`,
              title: `سند تعهد حقوق و دستمزد ${summary.title} (${summary.employeeCount} نفر)`,
              amount: summary.netPayable,
              grossSalary: summary.grossTotal,
              netPayable: summary.netPayable,
              workerInsurance7: summary.workerInsurance7,
              employerInsurance23: summary.employerInsurance23,
              payrollTax: summary.payrollTax,
              otherDeductions: summary.otherDeductions,
              payrollStatus: summary.status,
              secondaryAmount: summary.workerInsurance7,
              tertiaryAmount: summary.payrollTax,
            };
          })
          .filter((x) => x.amount > 0 || x.grossSalary > 0);
      }
      return [];
    },
    [db, activePeriodId]
  );

  const loadCurrentSection = useCallback(async () => {
    setLoading(true);
    try {
      const cfgRes = await fetchBridgeConfigs(activePeriodId, activeBranchId);
      setConfigs(cfgRes.configs || []);

      if (section === 'saman') {
        const res = await fetchSamanBridgePreview(activePeriodId, activeBranchId);
        setSamanData(res);
      } else if (section === 'sepidar') {
        const res = await fetchSepidarBridgePreview(activePeriodId, sepidarKind, activeBranchId);
        setSepidarData(res);
      } else if (section === 'erp') {
        const records = buildErpBridgeRecords(selectedErpBridge);
        const res = await previewErpBridgeApi(activePeriodId, selectedErpBridge, records, activeBranchId);
        setErpPreview(res);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری اطلاعات پل‌های انتقال سند');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, section, sepidarKind, selectedErpBridge, buildErpBridgeRecords, feedback]);

  useEffect(() => {
    void loadCurrentSection();
  }, [loadCurrentSection, refreshKey]);

  const handleSaveConfig = async () => {
    if (!editingCfg) return;
    try {
      await saveBridgeConfigApi(
        activePeriodId,
        {
          bridgeKey: editingCfg.bridgeKey,
          isEnabled: editingCfg.isEnabled,
          debitAccountId: editingCfg.debitAccountId,
          creditAccountId: editingCfg.creditAccountId,
          secondaryAccountId: editingCfg.secondaryAccountId,
          tertiaryAccountId: editingCfg.tertiaryAccountId,
          quaternaryAccountId: editingCfg.quaternaryAccountId,
          notes: editingCfg.notes,
        },
        activeBranchId
      );
      feedback.success('تنظیمات پل زیرسیستم ذخیره شد.');
      setEditingCfg(null);
      await loadCurrentSection();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات پل');
    }
  };

  const handlePostSaman = async (sanadCode: string, allowRepostAfterReverse = false) => {
    setPostingBusy(true);
    try {
      const res = await postSamanVoucherApi(
        activePeriodId,
        sanadCode,
        allowRepostAfterReverse ? { allowRepostAfterReverse: true, repostReason: 'اصلاح مغایرت پس از ویرایش در سامان' } : undefined,
        activeBranchId
      );
      feedback.success(`سند سامان ${sanadCode} با شماره دفترکل ${res.journalVoucherNo} قطعی شد.`);
      await Promise.all([loadCurrentSection(), onRefreshAccounting()]);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند سامان');
    } finally {
      setPostingBusy(false);
    }
  };

  const handlePostSepidar = async (sourceId: string, allowRepostAfterReverse = false) => {
    setPostingBusy(true);
    try {
      const res = await postSepidarDocumentApi(
        activePeriodId,
        sepidarKind,
        sourceId,
        allowRepostAfterReverse ? { allowRepostAfterReverse: true, repostReason: 'اصلاح Drift سند سپیدار' } : undefined,
        activeBranchId
      );
      feedback.success(`سند سپیدار با شماره دفترکل ${res.journalVoucherNo} قطعی شد.`);
      await Promise.all([loadCurrentSection(), onRefreshAccounting()]);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند سپیدار');
    } finally {
      setPostingBusy(false);
    }
  };

  const handlePostErpBatch = async () => {
    setPostingBusy(true);
    try {
      const records = buildErpBridgeRecords(selectedErpBridge);
      const res = await postErpBridgeBatchApi(activePeriodId, selectedErpBridge, records, activeBranchId);
      feedback.success(
        `${toPersianDigits(res.postedCount)} سند در دفترکل قطعی شد (${toPersianDigits(res.skippedCount)} مورد تکراری/متصل به هزینه رد شد).`
      );
      await Promise.all([loadCurrentSection(), onRefreshAccounting()]);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت گروهی زیرسیستم ERP');
    } finally {
      setPostingBusy(false);
    }
  };

  return (
    <div className="space-y-5 text-right" dir="rtl">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'configs', label: 'پیکربندی پل‌ها (حسابدار)', icon: <Settings className="w-4 h-4" /> },
            { id: 'saman', label: 'فاز ۳: پل اسناد تراز سامان (بدون تولید)', icon: <Database className="w-4 h-4" /> },
            { id: 'sepidar', label: 'فاز ۴: پل انتخابی صندوق سپیدار', icon: <GitMerge className="w-4 h-4" /> },
            { id: 'erp', label: 'فاز ۵ و ۶: پل زیرسیستم‌های ERP', icon: <Layers className="w-4 h-4" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id as BridgeSection)}
              className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 border transition ${
                section === t.id
                  ? 'bg-sky-500/20 border-sky-500/40 text-sky-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {refreshKey === undefined && (
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadCurrentSection()}
          >
            بروزرسانی
          </ErpButton>
        )}
      </div>

      {/* SECTION 1: BRIDGE CONFIGS */}
      {section === 'configs' && (
        <div className="space-y-4">
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3.5 text-xs text-amber-200 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              <strong>اصل عدم حدس حسابداری:</strong> تمام پل‌های ثبت سند به صورت پیش‌فرض <strong>غیرفعال</strong> هستند. تا زمانی که حسابدار مجاز حساب‌های بدهکار/بستانکار را به‌صراحت انتخاب و فعال نکند، هیچ سندی به‌صورت خودکار وارد دفترکل نمی‌شود.
            </span>
          </div>

          <div className="overflow-x-auto bg-slate-950/70 border border-slate-800 rounded-2xl">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">زیرسیستم / پل</th>
                  <th className="p-3">حساب بدهکار</th>
                  <th className="p-3">حساب بستانکار</th>
                  <th className="p-3">حساب‌های تکمیلی (POS / تخفیف / بیمه / مالیات)</th>
                  <th className="p-3">وضعیت</th>
                  <th className="p-3 text-center">تنظیم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {configs.map((c) => (
                  <tr key={c.bridgeKey} className="hover:bg-slate-900/50">
                    <td className="p-3 font-bold text-white">{BRIDGE_KEY_LABELS_FA[c.bridgeKey]}</td>
                    <td className="p-3 text-emerald-300">
                      {c.debitAccountId ? accountTitleById.get(c.debitAccountId) || '—' : 'تعیین‌نشده'}
                    </td>
                    <td className="p-3 text-rose-300">
                      {c.creditAccountId ? accountTitleById.get(c.creditAccountId) || '—' : 'تعیین‌نشده'}
                    </td>
                    <td className="p-3 text-slate-400 text-[11px]">
                      {[c.secondaryAccountId, c.tertiaryAccountId, c.quaternaryAccountId]
                        .filter(Boolean)
                        .map((id) => accountTitleById.get(id!))
                        .join(' | ') || '—'}
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                          c.isEnabled
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {c.isEnabled ? 'فعال و تأییدشده' : 'غیرفعال (ایمن)'}
                      </span>
                    </td>
                    <td className="p-3 text-center">
                      <ErpButton
                        variant="secondary"
                        size="sm"
                        disabled={!canApprove}
                        onClick={() => setEditingCfg({ ...c })}
                      >
                        پیکربندی
                      </ErpButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 2: PHASE 3 SAMAN VOUCHER BRIDGE */}
      {section === 'saman' && (
        <div className="space-y-4">
          <div className="bg-sky-500/10 border border-sky-500/30 rounded-2xl p-3.5 text-xs text-sky-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <Ban className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                <strong>استثنای صریح تولید سامان:</strong> طبق سیاست تجاری تأییدشده، هیچ ردیف یا سند <strong>تولید</strong> از سامان منتقل نمی‌شود (تعداد ردیف تولید مستثنی‌شده: <strong>{toPersianDigits(samanData?.excludedProductionCount || 0)}</strong>). فقط اسناد کامل، تراز (بدهکار = بستانکار)، غیرموقت (<code>temporary=0</code>) و دارای نگاشت تأییدشده قابل ثبت هستند.
              </span>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] font-bold">
              مرجعیت فاز صفر: {samanData?.ownershipRuleStatus === 'approved' ? 'مجاز به ثبت' : 'فقط Staging'}
            </span>
          </div>

          <div className="overflow-x-auto bg-slate-950/70 border border-slate-800 rounded-2xl">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">کد سند (sanad.Code)</th>
                  <th className="p-3">تاریخ</th>
                  <th className="p-3">تعداد ردیف</th>
                  <th className="p-3">بدهکار / بستانکار (ریال)</th>
                  <th className="p-3">وضعیت کنترل</th>
                  <th className="p-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(samanData?.vouchers || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-500">
                      هیچ سند غیرتولیدی در Staging سامان برای این دوره یافت نشد.
                    </td>
                  </tr>
                ) : (
                  (samanData?.vouchers || []).map((v: any) => (
                    <tr key={v.sanadCode} className="hover:bg-slate-900/50">
                      <td className="p-3 font-mono font-bold text-white">
                        {toPersianDigits(v.sanadCode)}
                        {v.postedVoucherNo && (
                          <div className="text-[10px] text-emerald-400">سند ERP: {v.postedVoucherNo}</div>
                        )}
                      </td>
                      <td className="p-3">{toPersianDigits(v.jalaliDate || '—')}</td>
                      <td className="p-3">{toPersianDigits(v.lineCount)}</td>
                      <td className="p-3 font-mono">
                        <div className="text-emerald-300">بد: {formatWithCommas(v.totalDebit)}</div>
                        <div className="text-rose-300">بس: {formatWithCommas(v.totalCredit)}</div>
                      </td>
                      <td className="p-3 space-y-1">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-lg text-[10px] font-black ${
                            v.postingStatus === 'posted'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : v.postingStatus === 'ready'
                                ? 'bg-sky-500/20 text-sky-300'
                                : v.postingStatus === 'drift_detected'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {v.postingStatus === 'posted'
                            ? 'قطعی‌شده در دفترکل'
                            : v.postingStatus === 'ready'
                              ? 'آماده ثبت'
                              : v.postingStatus === 'drift_detected'
                                ? 'تغییر پس از ثبت (Drift)'
                                : 'متوقف (دارای مانع)'}
                        </span>
                        {v.blockReasons?.length > 0 && (
                          <div className="text-[10px] text-rose-300">{v.blockReasons.join(' • ')}</div>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSamanInspect(v)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                            title="مشاهده ردیف‌ها"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {canApprove && v.postingStatus === 'ready' && (
                            <ErpButton
                              variant="primary"
                              size="sm"
                              disabled={postingBusy}
                              icon={<Send className="w-3.5 h-3.5" />}
                              onClick={() => void handlePostSaman(v.sanadCode, false)}
                            >
                              ثبت در دفترکل
                            </ErpButton>
                          )}
                          {canApprove && v.postingStatus === 'drift_detected' && (
                            <ErpButton
                              variant="danger"
                              size="sm"
                              disabled={postingBusy}
                              icon={<RotateCcw className="w-3.5 h-3.5" />}
                              onClick={() => void handlePostSaman(v.sanadCode, true)}
                            >
                              برگشت و ثبت جدید
                            </ErpButton>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 3: PHASE 4 SEPIDAR SELECTIVE BRIDGE */}
      {section === 'sepidar' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {[
                { k: 'sepidar_sales', l: 'فاکتورهای فروش و مرجوعی' },
                { k: 'sepidar_receipts', l: 'دریافت‌ها (تفکیک نقد/POS/بانک)' },
                { k: 'sepidar_payments', l: 'پرداخت‌ها (نقد/حواله/چک)' },
                { k: 'sepidar_purchases', l: 'فاکتورهای خرید سپیدار' },
              ].map((item) => (
                <button
                  key={item.k}
                  type="button"
                  onClick={() => setSepidarKind(item.k as any)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                    sepidarKind === item.k
                      ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {item.l}
                </button>
              ))}
            </div>
            {sepidarData && (
              <div className="flex gap-2 text-[11px]">
                <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                  وضعیت نامعلوم (قرنطینه): <strong>{toPersianDigits(sepidarData.quarantinedUnknownStatusCount || 0)}</strong>
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                  مرجعیت فاز صفر: <strong>{sepidarData.ownershipAllowed ? 'مجاز' : 'Staging only'}</strong>
                </span>
              </div>
            )}
          </div>

          <div className="overflow-x-auto bg-slate-950/70 border border-slate-800 rounded-2xl">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">شماره سند</th>
                  <th className="p-3">تاریخ</th>
                  <th className="p-3">مبلغ خالص (ریال)</th>
                  <th className="p-3">جزئیات (مرجوعی / تفکیک نقد-POS-بانک)</th>
                  <th className="p-3">وضعیت</th>
                  <th className="p-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(sepidarData?.candidates || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-500">
                      سندی در Staging سپیدار برای این دسته یافت نشد.
                    </td>
                  </tr>
                ) : (
                  (sepidarData?.candidates || []).map((c: any) => (
                    <tr key={c.sourceId} className="hover:bg-slate-900/50">
                      <td className="p-3 font-mono font-bold text-white">
                        {toPersianDigits(c.docNumber)}
                        {c.postedVoucherNo && (
                          <div className="text-[10px] text-emerald-400">سند ERP: {c.postedVoucherNo}</div>
                        )}
                      </td>
                      <td className="p-3">{toPersianDigits(c.jalaliDate || '—')}</td>
                      <td className="p-3 font-mono font-bold text-amber-300">{formatWithCommas(c.netAmountRial)}</td>
                      <td className="p-3 text-[11px] text-slate-300">
                        {c.isReturn && <span className="text-rose-400 font-bold ml-2">[مرجوعی فروش]</span>}
                        {(sepidarKind === 'sepidar_receipts' || sepidarKind === 'sepidar_payments') && (
                          <span>
                            نقد: {formatWithCommas(c.cashPartRial)} | POS: {formatWithCommas(c.posPartRial)} | بانک:{' '}
                            {formatWithCommas(c.bankPartRial)}
                          </span>
                        )}
                        {sepidarKind === 'sepidar_sales' && c.taxRial > 0 && (
                          <span>مالیات: {formatWithCommas(c.taxRial)}</span>
                        )}
                      </td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                            c.postingStatus === 'posted'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : c.postingStatus === 'ready'
                                ? 'bg-sky-500/20 text-sky-300'
                                : c.postingStatus === 'drift_detected'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {c.postingStatus === 'posted'
                            ? 'ثبت‌شده'
                            : c.postingStatus === 'ready'
                              ? 'آماده ثبت'
                              : c.postingStatus === 'drift_detected'
                                ? 'Drift'
                                : 'متوقف'}
                        </span>
                        {c.blockReasons?.length > 0 && (
                          <div className="text-[10px] text-rose-300 mt-0.5">{c.blockReasons[0]}</div>
                        )}
                      </td>
                      <td className="p-3 text-center">
                        {canApprove && c.postingStatus === 'ready' && (
                          <ErpButton
                            variant="primary"
                            size="sm"
                            disabled={postingBusy}
                            onClick={() => void handlePostSepidar(c.sourceId, false)}
                          >
                            ثبت در دفترکل
                          </ErpButton>
                        )}
                        {canApprove && c.postingStatus === 'drift_detected' && (
                          <ErpButton
                            variant="danger"
                            size="sm"
                            disabled={postingBusy}
                            onClick={() => void handlePostSepidar(c.sourceId, true)}
                          >
                            برگشت و ثبت مجدد
                          </ErpButton>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 4: PHASES 5 & 6 ERP INTERNAL SUBSYSTEMS */}
      {section === 'erp' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {ERP_BRIDGE_KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSelectedErpBridge(k)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                    selectedErpBridge === k
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {BRIDGE_KEY_LABELS_FA[k].split('—')[0]}
                </button>
              ))}
            </div>
            {canApprove && erpPreview?.bridgeEnabled && (
              <ErpButton
                variant="primary"
                size="sm"
                disabled={postingBusy || !(erpPreview?.items || []).some((i: any) => i.status === 'ready')}
                icon={<Send className="w-3.5 h-3.5" />}
                onClick={handlePostErpBatch}
              >
                ثبت گروهی اسناد آماده در دفترکل
              </ErpButton>
            )}
          </div>

          {!erpPreview?.bridgeEnabled && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3 text-xs text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                پل <strong>{BRIDGE_KEY_LABELS_FA[selectedErpBridge]}</strong> هنوز در تب «پیکربندی پل‌ها» فعال نشده است.
              </span>
            </div>
          )}

          <div className="overflow-x-auto bg-slate-950/70 border border-slate-800 rounded-2xl">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">شماره سند مبدأ</th>
                  <th className="p-3">تاریخ</th>
                  <th className="p-3">شرح رویداد</th>
                  <th className="p-3">مبلغ (ریال)</th>
                  <th className="p-3">وضعیت کنترل دوباره‌شماری</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(erpPreview?.items || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-500">
                      رکورد قابل ثبتی در این زیرسیستم برای دوره جاری یافت نشد.
                    </td>
                  </tr>
                ) : (
                  (erpPreview?.items || []).map((it: any) => (
                    <tr key={it.recordId} className="hover:bg-slate-900/50">
                      <td className="p-3 font-mono font-bold text-white">{toPersianDigits(it.docNo)}</td>
                      <td className="p-3">{toPersianDigits(it.date)}</td>
                      <td className="p-3 text-slate-200">{it.title}</td>
                      <td className="p-3 font-mono font-bold text-amber-300">{formatWithCommas(it.amount)}</td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                            it.status === 'ready'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : it.status === 'already_posted'
                                ? 'bg-sky-500/20 text-sky-300'
                                : it.status === 'skipped_expense_linked'
                                  ? 'bg-purple-500/20 text-purple-300'
                                  : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {it.status === 'ready'
                            ? 'آماده ثبت'
                            : it.status === 'already_posted'
                              ? `ثبت‌شده (${it.postedVoucherNo})`
                              : it.status === 'skipped_expense_linked'
                                ? 'ردشده (ثبت در دفتر هزینه)'
                                : 'متوقف'}
                        </span>
                        {it.reason && <div className="text-[10px] text-slate-400 mt-0.5">{it.reason}</div>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* BRIDGE CONFIG MODAL */}
      {editingCfg && (
        <UnifiedModal
          isOpen={Boolean(editingCfg)}
          onClose={() => setEditingCfg(null)}
          title={`پیکربندی پل — ${BRIDGE_KEY_LABELS_FA[editingCfg.bridgeKey]}`}
          maxWidthClass="max-w-xl"
        >
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-emerald-300 mb-1">حساب بدهکار اصلی *</label>
                <SearchableSelect
                  options={postableOptions}
                  value={editingCfg.debitAccountId || ''}
                  onChange={(v) => setEditingCfg({ ...editingCfg, debitAccountId: v || null })}
                  placeholder="انتخاب حساب بدهکار..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-rose-300 mb-1">حساب بستانکار اصلی *</label>
                <SearchableSelect
                  options={postableOptions}
                  value={editingCfg.creditAccountId || ''}
                  onChange={(v) => setEditingCfg({ ...editingCfg, creditAccountId: v || null })}
                  placeholder="انتخاب حساب بستانکار..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  حساب تکمیلی ۱ (POS / برگشت فروش / بیمه)
                </label>
                <SearchableSelect
                  options={[{ value: '', label: 'بدون انتخاب' }, ...postableOptions]}
                  value={editingCfg.secondaryAccountId || ''}
                  onChange={(v) => setEditingCfg({ ...editingCfg, secondaryAccountId: v || null })}
                  placeholder="اختیاری..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  حساب تکمیلی ۲ (مالیات فروش / بانک / مالیات حقوق)
                </label>
                <SearchableSelect
                  options={[{ value: '', label: 'بدون انتخاب' }, ...postableOptions]}
                  value={editingCfg.tertiaryAccountId || ''}
                  onChange={(v) => setEditingCfg({ ...editingCfg, tertiaryAccountId: v || null })}
                  placeholder="اختیاری..."
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  حساب تکمیلی ۳ (چک دریافتنی / اسناد دریافتنی / بیمه کارفرما)
                </label>
                <SearchableSelect
                  options={[{ value: '', label: 'بدون انتخاب' }, ...postableOptions]}
                  value={editingCfg.quaternaryAccountId || ''}
                  onChange={(v) => setEditingCfg({ ...editingCfg, quaternaryAccountId: v || null })}
                  placeholder="اختیاری (برای تفکیک چک در سند دریافت ترکیبی)..."
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 bg-slate-900 border border-slate-800 rounded-xl p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={editingCfg.isEnabled}
                onChange={(e) => setEditingCfg({ ...editingCfg, isEnabled: e.target.checked })}
                className="rounded accent-emerald-500"
              />
              <span className="font-bold text-white">
                تأیید حسابدار و فعال‌سازی این پل برای صدور کنترل‌شده سند در دفترکل
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setEditingCfg(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" icon={<CheckCircle2 className="w-4 h-4" />} onClick={handleSaveConfig}>
                ذخیره تنظیمات پل
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* SAMAN VOUCHER LINES INSPECT MODAL */}
      {samanInspect && (
        <UnifiedModal
          isOpen={Boolean(samanInspect)}
          onClose={() => setSamanInspect(null)}
          title={`ردیف‌های سند سامان کد ${toPersianDigits(samanInspect.sanadCode)}`}
          maxWidthClass="max-w-4xl"
        >
          <div className="space-y-3 text-right text-xs max-h-[75vh] overflow-y-auto" dir="rtl">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="p-2">حساب سامان (کل/معین/تفصیلی)</th>
                  <th className="p-2">حساب نگاشت‌شده ERP</th>
                  <th className="p-2">شرح</th>
                  <th className="p-2">بدهکار</th>
                  <th className="p-2">بستانکار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(samanInspect.lines || []).map((l: any, idx: number) => (
                  <tr key={idx}>
                    <td className="p-2 font-mono text-slate-300">
                      {l.samanAccountKey}
                      <div className="text-[10px] text-slate-500 font-sans">{l.samanTitle}</div>
                    </td>
                    <td className="p-2">
                      {l.erpAccountCode ? (
                        <span className="text-emerald-300 font-bold">
                          {toPersianDigits(l.erpAccountCode)} — {l.erpAccountTitle}
                        </span>
                      ) : (
                        <span className="text-rose-400 font-bold">نگاشت‌نشده!</span>
                      )}
                    </td>
                    <td className="p-2 text-slate-300">{l.description}</td>
                    <td className="p-2 font-mono text-emerald-300">{l.debit > 0 ? formatWithCommas(l.debit) : '—'}</td>
                    <td className="p-2 font-mono text-rose-300">{l.credit > 0 ? formatWithCommas(l.credit) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
