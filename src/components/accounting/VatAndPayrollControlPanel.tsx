/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * VAT Item/Category Rules + Purchase VAT Snapshots & Full Period VAT Report
 * + Detailed Per-Employee Payroll GL Vouchers (Preview / Post / Reverse) & Treasury Settlements.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RialInput } from '../ui/RialInput';
import SearchableSelect from '../SearchableSelect';
import {
  Percent,
  Users,
  RefreshCw,
  History,
  CheckCircle2,
  AlertTriangle,
  Eye,
  Save,
  FileText,
  RotateCcw,
  Receipt,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import type { AccAccount } from '../../shared/accounting';
import {
  PAYROLL_SETTLEMENT_CATEGORY_LABELS_FA,
  VAT_ITEM_STATUS_LABELS_FA,
  computeRealPayrollAccrualSummary,
  type AccPayrollGlVoucherLink,
  type AccPayrollSettlementLink,
  type AccPurchaseVatRecord,
  type AccVatChangeAuditEntry,
  type AccVatItemRule,
  type PayrollSettlementCategory,
  type VatItemStatus,
} from '../../shared/erpOperations';
import {
  bulkUpdateVatRulesApi,
  createPayrollSettlement,
  fetchFullVatReport,
  fetchPayrollGlVouchers,
  fetchPayrollSettlements,
  fetchPurchaseVatSnapshots,
  fetchVatAuditLog,
  fetchVatItemRules,
  postDetailedPayrollGlApi,
  previewDetailedPayrollGlApi,
  recordPurchaseVatSnapshotApi,
  reverseDetailedPayrollGlApi,
  saveVatItemRule,
} from '../../services/erpOperationsService';
import { formatWithCommas, getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  accounts: AccAccount[];
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
  mode?: 'both' | 'vat_only' | 'payroll_only';
  refreshKey?: number;
  periodTaxContent?: React.ReactNode;
  onChanged?: () => void;
}

type VatPayrollSectionId =
  | 'period_tax'
  | 'vat_rules'
  | 'purchase_vat'
  | 'vat_audit'
  | 'payroll_settlements';

export const VatAndPayrollControlPanel: React.FC<Props> = ({
  db,
  accounts,
  activeBranchId,
  activePeriodId,
  canApprove,
  mode = 'both',
  refreshKey,
  periodTaxContent,
  onChanged,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<VatPayrollSectionId>(() => {
    if (mode === 'payroll_only') return 'payroll_settlements';
    if (mode === 'vat_only' && periodTaxContent) return 'period_tax';
    return 'vat_rules';
  });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (mode === 'payroll_only') {
      setSection('payroll_settlements');
    } else if (mode === 'vat_only' && section === 'payroll_settlements') {
      setSection(periodTaxContent ? 'period_tax' : 'vat_rules');
    }
  }, [mode, periodTaxContent, section]);

  const [vatRules, setVatRules] = useState<AccVatItemRule[]>([]);
  const [vatAudit, setVatAudit] = useState<AccVatChangeAuditEntry[]>([]);
  const [purchaseVatSnapshots, setPurchaseVatSnapshots] = useState<AccPurchaseVatRecord[]>([]);
  const [fullVatReport, setFullVatReport] = useState<any>(null);
  const [payrollLinks, setPayrollLinks] = useState<AccPayrollSettlementLink[]>([]);
  const [payrollGlVouchers, setPayrollGlVouchers] = useState<AccPayrollGlVoucherLink[]>([]);

  // Bulk VAT selection & preview
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [bulkStatus, setBulkStatus] = useState<VatItemStatus>('taxable');
  const [bulkSpecialRate, setBulkSpecialRate] = useState('');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkPreview, setBulkPreview] = useState<any[] | null>(null);
  const [searchProduct, setSearchProduct] = useState('');

  // Purchase VAT Snapshot form
  const [pvInvoiceNo, setPvInvoiceNo] = useState('');
  const [pvDate, setPvDate] = useState(getTodayJalali());
  const [pvSupplierName, setPvSupplierName] = useState('');
  const [pvTaxableBase, setPvTaxableBase] = useState('');
  const [pvVatRate, setPvVatRate] = useState('10');
  const [pvVatAmount, setPvVatAmount] = useState('');
  const [pvCreditability, setPvCreditability] = useState<'creditable' | 'non_creditable'>('creditable');
  const [pvPostToGl, setPvPostToGl] = useState(true);
  const [pvNotes, setPvNotes] = useState('');

  // Detailed Payroll GL Preview / Post / Reverse state
  const [glPayrollPeriodId, setGlPayrollPeriodId] = useState('');
  const [glVoucherDate, setGlVoucherDate] = useState(getTodayJalali());
  const [glPreview, setGlPreview] = useState<any>(null);
  const [glPosting, setGlPosting] = useState(false);
  const [reverseVoucherTarget, setReverseVoucherTarget] = useState<AccPayrollGlVoucherLink | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDate, setReverseDate] = useState(getTodayJalali());

  // Payroll settlement form
  const [selectedPayrollPeriodId, setSelectedPayrollPeriodId] = useState('');
  const [settleCategory, setSettleCategory] = useState<PayrollSettlementCategory>('salary');
  const [settleEmployeeId, setSettleEmployeeId] = useState('');
  const [settleAmount, setSettleAmount] = useState('');
  const [settleDate, setSettleDate] = useState(getTodayJalali());
  const [settlePaymentAccId, setSettlePaymentAccId] = useState('');
  const [settleNotes, setSettleNotes] = useState('');

  const postableAccounts = accounts.filter((a) => a.isActive && a.isPostable);

  const loadAll = useCallback(async () => {
    if (!activePeriodId || activePeriodId === 'p-default') return;
    setLoading(true);
    try {
      const needVat = mode !== 'payroll_only';
      const needPayroll = mode !== 'vat_only';

      const [rulesRes, auditRes, pvRes, vrRes, linksRes, pglRes] = await Promise.all([
        needVat ? fetchVatItemRules(activePeriodId, activeBranchId) : Promise.resolve(null),
        needVat ? fetchVatAuditLog(activePeriodId, activeBranchId, 100) : Promise.resolve(null),
        needVat ? fetchPurchaseVatSnapshots(activePeriodId, activeBranchId) : Promise.resolve(null),
        needVat ? fetchFullVatReport(activePeriodId, activeBranchId) : Promise.resolve(null),
        needPayroll ? fetchPayrollSettlements(activePeriodId, activeBranchId) : Promise.resolve(null),
        needPayroll ? fetchPayrollGlVouchers(activePeriodId, activeBranchId) : Promise.resolve(null),
      ]);
      if (rulesRes) setVatRules(rulesRes.rules);
      if (auditRes) setVatAudit(auditRes.entries);
      if (pvRes) setPurchaseVatSnapshots(pvRes.records || []);
      if (vrRes) setFullVatReport(vrRes.report);
      if (linksRes) setPayrollLinks(linksRes.links);
      if (pglRes) setPayrollGlVouchers(pglRes.vouchers);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری قواعد مالیاتی و حقوق');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback, mode]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshKey]);

  const productRuleMap = useMemo(() => {
    const map = new Map<string, AccVatItemRule>();
    for (const r of vatRules) {
      if (r.targetType === 'product') map.set(r.targetId, r);
    }
    return map;
  }, [vatRules]);

  const filteredProducts = useMemo(() => {
    const q = searchProduct.trim();
    return (db.products || []).filter(
      (p) => !q || matchPersianString(p.name, q) || matchPersianString(p.code, q)
    );
  }, [db.products, searchProduct]);

  const unspecifiedCount = useMemo(
    () =>
      (db.products || []).filter((p) => {
        const r = productRuleMap.get(p.id);
        return r?.vatStatus === 'unspecified';
      }).length,
    [db.products, productRuleMap]
  );

  const payrollSummaries = useMemo(() => {
    return (db.payrollPeriods || [])
      .filter((pp) => !pp.periodId || pp.periodId === activePeriodId)
      .map((pp) => {
        const items = (db.payrollItems || []).filter((it) => it.payrollPeriodId === pp.id);
        return {
          period: pp,
          items,
          summary: computeRealPayrollAccrualSummary(pp, items),
        };
      });
  }, [db.payrollPeriods, db.payrollItems, activePeriodId]);

  const handleSingleStatusChange = async (productId: string, productName: string, productCode: string, vatStatus: VatItemStatus) => {
    try {
      await saveVatItemRule(
        activePeriodId,
        {
          targetType: 'product',
          targetId: productId,
          targetCode: productCode,
          targetName: productName,
          vatStatus,
          reason: 'تغییر مستقیم وضعیت مالیاتی کالا',
        },
        activeBranchId
      );
      feedback.success(`وضعیت مالیاتی «${productName}» بروزرسانی شد.`);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره وضعیت مالیاتی');
    }
  };

  const handleBulkPreviewOrApply = async (dryRun: boolean) => {
    const targets = (db.products || [])
      .filter((p) => selectedProductIds.includes(p.id))
      .map((p) => ({
        targetType: 'product' as const,
        targetId: p.id,
        targetCode: p.code || p.id,
        targetName: p.name,
      }));
    if (targets.length === 0) {
      feedback.error('ابتدا حداقل یک کالا را از جدول انتخاب کنید.');
      return;
    }
    try {
      const res = await bulkUpdateVatRulesApi(
        activePeriodId,
        {
          targets,
          vatStatus: bulkStatus,
          specialRatePercent: bulkStatus === 'special_rate' ? Number(bulkSpecialRate) : null,
          reason: bulkReason,
          dryRun,
        },
        activeBranchId
      );
      if (dryRun) {
        setBulkPreview(res.preview);
      } else {
        feedback.success(`تغییر گروهی وضعیت مالیاتی برای ${toPersianDigits(res.affectedCount)} کالا اعمال و در تاریخچه ثبت شد.`);
        setBulkPreview(null);
        setSelectedProductIds([]);
        setBulkReason('');
        await loadAll();
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در عملیات گروهی مالیات');
    }
  };

  const handleRecordPurchaseVat = async () => {
    const base = Number(pvTaxableBase || 0);
    const rate = Number(pvVatRate || 0);
    if (!pvInvoiceNo.trim() || !pvSupplierName.trim() || base <= 0) {
      feedback.error('شماره فاکتور خرید، نام تأمین‌کننده و مبلغ پایه مشمول الزامی است.');
      return;
    }
    try {
      const res = await recordPurchaseVatSnapshotApi(
        activePeriodId,
        {
          purchaseDocId: `pv-${Date.now()}`,
          purchaseDocNo: pvInvoiceNo.trim(),
          docDate: pvDate,
          supplierName: pvSupplierName.trim(),
          taxableBaseRial: base,
          vatRatePercent: rate,
          isCreditable: pvCreditability === 'creditable',
          postToGl: pvPostToGl,
          notes: pvNotes || null,
        },
        activeBranchId
      );
      feedback.success(
        res.record.journalVoucherNo
          ? `اسنپ‌شات مالیات خرید با سند دفترکل ${res.record.journalVoucherNo} ثبت شد.`
          : 'اسنپ‌شات مالیات خرید ثبت شد.'
      );
      setPvInvoiceNo('');
      setPvSupplierName('');
      setPvTaxableBase('');
      setPvVatAmount('');
      setPvNotes('');
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت مالیات خرید');
    }
  };

  const handlePreviewDetailedPayrollGl = async () => {
    const found = payrollSummaries.find((x) => x.period.id === glPayrollPeriodId);
    if (!found) {
      feedback.error('لطفاً ماه حقوق مورد نظر را انتخاب کنید.');
      return;
    }
    setGlPosting(true);
    try {
      const res = await previewDetailedPayrollGlApi(
        activePeriodId,
        {
          payrollPeriod: found.period,
          payrollItems: found.items,
          voucherDate: glVoucherDate,
        },
        activeBranchId
      );
      setGlPreview(res.preview);
      if (res.preview.canPost) {
        feedback.success('پیش‌نمایش سند تفصیلی حقوق آماده و تراز است.');
      } else {
        feedback.error(res.preview.blockers[0] || 'سند تفصیلی دارای موانع است.');
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در پیش‌نمایش سند حقوق');
    } finally {
      setGlPosting(false);
    }
  };

  const handlePostDetailedPayrollGl = async () => {
    const found = payrollSummaries.find((x) => x.period.id === glPayrollPeriodId);
    if (!found) return;
    setGlPosting(true);
    try {
      const res = await postDetailedPayrollGlApi(
        activePeriodId,
        {
          payrollPeriod: found.period,
          payrollItems: found.items,
          voucherDate: glVoucherDate,
        },
        activeBranchId
      );
      feedback.success(
        `سند تفصیلی حقوق ${res.link.journalVoucherNo} برای ${toPersianDigits(res.link.employeeCount)} پرسنل در دفترکل قطعی شد.`
      );
      setGlPreview(null);
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت قطعی سند حقوق');
    } finally {
      setGlPosting(false);
    }
  };

  const handleReversePayrollGl = async () => {
    if (!reverseVoucherTarget) return;
    if (!reverseReason.trim()) {
      feedback.error('ثبت علت برگشت سند حقوق الزامی است.');
      return;
    }
    try {
      const res = await reverseDetailedPayrollGlApi(
        activePeriodId,
        reverseVoucherTarget.id,
        { reason: reverseReason.trim(), reversalDate: reverseDate },
        activeBranchId
      );
      feedback.success(`سند حقوق با سند برگشتی ${res.link.reversalVoucherNo || ''} مستندسازی و برگشت زده شد.`);
      setReverseVoucherTarget(null);
      setReverseReason('');
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت سند حقوق');
    }
  };

  const handlePostPayrollSettlement = async () => {
    const found = payrollSummaries.find((x) => x.summary.payrollPeriodId === selectedPayrollPeriodId);
    if (!found) {
      feedback.error('لطفاً ماه حقوق را انتخاب کنید.');
      return;
    }
    const emp = settleEmployeeId
      ? (db.employees || []).find((e) => e.id === settleEmployeeId)
      : null;
    try {
      const res = await createPayrollSettlement(
        activePeriodId,
        {
          payrollPeriodId: found.summary.payrollPeriodId,
          payrollMonth: found.summary.month,
          payrollYear: found.summary.year,
          settlementCategory: settleCategory,
          amountRial: Number(settleAmount),
          paymentDate: settleDate,
          paymentAccountId: settlePaymentAccId || null,
          employeeCode: emp?.personnelCode || null,
          employeeName: emp ? `${emp.firstName || ''} ${emp.lastName || ''}`.trim() : null,
          notes: settleNotes || null,
        },
        activeBranchId
      );
      feedback.success(`تسویه تعهد پرسنلی بدون دوباره‌شماری هزینه ثبت شد (سند ${res.link.journalVoucherNo}).`);
      setSettleAmount('');
      setSettleNotes('');
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت تسویه حقوق');
    }
  };

  const visibleSections: Array<{ id: VatPayrollSectionId; label: string; icon: React.ReactNode }> = [
    ...(mode !== 'payroll_only' && periodTaxContent
      ? [{ id: 'period_tax' as const, label: 'نرخ و حساب‌های مالیاتی دوره', icon: <Percent className="w-3.5 h-3.5" /> }]
      : []),
    ...(mode !== 'payroll_only'
      ? [
          { id: 'vat_rules' as const, label: 'وضعیت مالیاتی کالاها', icon: <Percent className="w-3.5 h-3.5" /> },
          { id: 'purchase_vat' as const, label: 'ارزش افزوده خرید و گزارش جامع VAT', icon: <Receipt className="w-3.5 h-3.5" /> },
          { id: 'vat_audit' as const, label: 'تاریخچه تغییرات مالیاتی', icon: <History className="w-3.5 h-3.5" /> },
        ]
      : []),
    ...(mode !== 'vat_only'
      ? [{ id: 'payroll_settlements' as const, label: 'سند تفصیلی و تسویه حقوق', icon: <Users className="w-3.5 h-3.5" /> }]
      : []),
  ];

  return (
    <div className="space-y-5 text-right" dir="rtl">
      {mode === 'payroll_only' ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-white flex items-center gap-2">
              <Users className="w-5 h-5 text-emerald-400" />
              سند تفصیلی و تسویه حقوق و دستمزد
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              صدور سند تفصیلی تعهد حقوق هر ماه، برگشت سند و ثبت پرداخت/تسویه حقوق، بیمه و مالیات بدون دوباره‌شماری هزینه.
            </p>
          </div>
          {refreshKey === undefined && (
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadAll()}
            >
              بروزرسانی
            </ErpButton>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
            {visibleSections.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSection(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  section === t.id ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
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
              onClick={() => void loadAll()}
            >
              بروزرسانی
            </ErpButton>
          )}
        </div>
      )}

      {/* SECTION 0: PERIOD TAX SETTINGS (UNIFIED TAX/VAT TAB) */}
      {section === 'period_tax' && periodTaxContent}

      {/* SECTION 1: PRODUCT VAT RULES */}
      {section === 'vat_rules' && (
        <div className="space-y-4">
          <KpiStrip
            items={[
              {
                label: 'کل محصولات قابل فروش',
                value: toPersianDigits((db.products || []).length),
                sublabel: 'نیازمند وضعیت مالیاتی صریح',
                tone: 'default',
              },
              {
                label: 'کالاهای بدون وضعیت مالیاتی (مسدود در صندوق)',
                value: toPersianDigits(unspecifiedCount),
                sublabel: 'فرض خودکار معافیت ممنوع است',
                tone: unspecifiedCount > 0 ? 'warning' : 'success',
              },
              {
                label: 'قوانین مالیاتی ثبت‌شده در دوره',
                value: toPersianDigits(vatRules.length),
                sublabel: 'مشمول، معاف یا نرخ خاص (با تاریخ اثر)',
                tone: 'default',
              },
            ]}
          />

          {canApprove && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-black text-sky-300">
                تغییر گروهی وضعیت مالیاتی ({toPersianDigits(selectedProductIds.length)} کالای انتخاب‌شده)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">وضعیت جدید</label>
                  <select
                    value={bulkStatus}
                    onChange={(e) => setBulkStatus(e.target.value as VatItemStatus)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  >
                    <option value="taxable">مشمول مالیات بر ارزش افزوده</option>
                    <option value="exempt">معاف از مالیات</option>
                    <option value="special_rate">دارای نرخ خاص تأییدشده</option>
                    <option value="unspecified">نامشخص (مسدود)</option>
                  </select>
                </div>
                {bulkStatus === 'special_rate' && (
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">نرخ خاص (درصد)</label>
                    <input
                      type="number"
                      step="0.5"
                      value={bulkSpecialRate}
                      onChange={(e) => setBulkSpecialRate(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                )}
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">علت تغییر گروهی (الزامی برای ثبت در لاگ)</label>
                  <input
                    type="text"
                    value={bulkReason}
                    onChange={(e) => setBulkReason(e.target.value)}
                    placeholder="بخشنامه مالیاتی سال ۱۴۰۴..."
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <ErpButton variant="secondary" size="sm" icon={<Eye className="w-3.5 h-3.5" />} onClick={() => void handleBulkPreviewOrApply(true)}>
                  پیش‌نمایش تغییرات
                </ErpButton>
                <ErpButton variant="primary" size="sm" icon={<Save className="w-3.5 h-3.5" />} onClick={() => void handleBulkPreviewOrApply(false)}>
                  اعمال نهایی و ثبت تاریخچه
                </ErpButton>
              </div>
              {bulkPreview && (
                <div className="bg-slate-900 border border-sky-500/30 rounded-xl p-3 space-y-1.5">
                  <div className="font-bold text-sky-300">پیش‌نمایش تغییر گروهی ({toPersianDigits(bulkPreview.length)} قلم):</div>
                  <div className="max-h-40 overflow-y-auto divide-y divide-slate-800">
                    {bulkPreview.map((p) => (
                      <div key={p.targetId} className="py-1 flex justify-between">
                        <span>{p.targetName}</span>
                        <span className="text-amber-300">
                          {VAT_ITEM_STATUS_LABELS_FA[p.beforeStatus as VatItemStatus]} ←{' '}
                          <strong className="text-emerald-300">{VAT_ITEM_STATUS_LABELS_FA[p.afterStatus as VatItemStatus]}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="text"
                value={searchProduct}
                onChange={(e) => setSearchProduct(e.target.value)}
                placeholder="جستجوی محصول..."
                className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white w-64"
              />
              <button
                type="button"
                onClick={() =>
                  setSelectedProductIds((prev) =>
                    prev.length === filteredProducts.length ? [] : filteredProducts.map((p) => p.id)
                  )
                }
                className="text-xs text-sky-400 hover:underline font-bold"
              >
                {selectedProductIds.length === filteredProducts.length ? 'لغو انتخاب همه' : 'انتخاب همه کالاهای نمایش‌داده‌شده'}
              </button>
            </div>
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 sticky top-0">
                  <tr>
                    <th className="p-2.5 w-8">انتخاب</th>
                    <th className="p-2.5">محصول</th>
                    <th className="p-2.5">وضعیت مالیاتی فعلی</th>
                    <th className="p-2.5">تاریخ اثر</th>
                    <th className="p-2.5">تغییر سریع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredProducts.map((p) => {
                    const rule = productRuleMap.get(p.id);
                    const st: VatItemStatus = rule?.vatStatus || 'exempt';
                    return (
                      <tr key={p.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5">
                          <input
                            type="checkbox"
                            checked={selectedProductIds.includes(p.id)}
                            onChange={(e) =>
                              setSelectedProductIds((prev) =>
                                e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                              )
                            }
                          />
                        </td>
                        <td className="p-2.5 font-bold text-white">{p.name}</td>
                        <td className="p-2.5">
                          <span
                            className={`font-bold ${
                              st === 'taxable'
                                ? 'text-sky-300'
                                : st === 'exempt'
                                  ? 'text-emerald-300'
                                  : st === 'special_rate'
                                    ? 'text-violet-300'
                                    : 'text-amber-400'
                            }`}
                          >
                            {VAT_ITEM_STATUS_LABELS_FA[st]}
                            {!rule ? ' (پیش‌فرض)' : ''}
                            {st === 'special_rate' && rule?.specialRatePercent !== null
                              ? ` (${toPersianDigits(rule?.specialRatePercent)}٪)`
                              : ''}
                          </span>
                        </td>
                        <td className="p-2.5 font-mono text-slate-400">
                          {rule?.effectiveFrom ? toPersianDigits(rule.effectiveFrom) : 'از ابتدای دوره'}
                        </td>
                        <td className="p-2.5">
                          {canApprove ? (
                            <select
                              value={st}
                              onChange={(e) =>
                                void handleSingleStatusChange(p.id, p.name, p.code || p.id, e.target.value as VatItemStatus)
                              }
                              className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-white text-[11px]"
                            >
                              <option value="unspecified">نامشخص (مسدود)</option>
                              <option value="taxable">مشمول</option>
                              <option value="exempt">معاف</option>
                            </select>
                          ) : (
                            <span className="text-slate-500">فقط‌خواندنی</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 2: PURCHASE VAT SNAPSHOTS & FULL PERIOD VAT REPORT */}
      {section === 'purchase_vat' && (
        <div className="space-y-5">
          {fullVatReport && (
            <KpiStrip
              items={[
                {
                  label: 'ارزش افزوده فروش (بستانکار ۳۲۰۴)',
                  value: formatWithCommas(fullVatReport.sales?.vatOutputRial || 0),
                  sublabel: `فروش مشمول: ${formatWithCommas(fullVatReport.sales?.taxableBaseRial || 0)} | معاف: ${formatWithCommas(fullVatReport.sales?.exemptBaseRial || 0)}`,
                  tone: 'default',
                },
                {
                  label: 'ارزش افزوده خرید قابل کسر (۱۴۰۲)',
                  value: formatWithCommas(fullVatReport.purchases?.creditableVatRial || 0),
                  sublabel: `مبنای مشمول خرید: ${formatWithCommas(fullVatReport.purchases?.taxableBaseRial || 0)} ریال`,
                  tone: 'success',
                },
                {
                  label: 'ارزش افزوده خرید غیرقابل کسر (۷۵۰۱)',
                  value: formatWithCommas(fullVatReport.purchases?.nonCreditableVatRial || 0),
                  sublabel: 'ثبت در هزینه/بهای تمام‌شده',
                  tone: 'warning',
                },
                {
                  label: (fullVatReport.netPosition?.netVatPayableOrReceivableRial || 0) >= 0 ? 'خالص مالیات پرداختنی دوره' : 'بستانکاری مالیاتی دوره',
                  value: formatWithCommas(Math.abs(fullVatReport.netPosition?.netVatPayableOrReceivableRial || 0)),
                  sublabel: `اختلاف دفترکل فروش: ${formatWithCommas(fullVatReport.sales?.diffVsGlRial || 0)} | خرید: ${formatWithCommas(fullVatReport.purchases?.diffVsGlRial || 0)}`,
                  tone: (fullVatReport.sales?.diffVsGlRial || 0) === 0 && (fullVatReport.purchases?.diffVsGlRial || 0) === 0 ? 'success' : 'danger',
                },
              ]}
            />
          )}

          {canApprove && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-black text-sky-300">
                ثبت اسنپ‌شات غیرقابل‌تغییر مالیات بر ارزش افزوده خرید (قابل کسر ۱۴۰۲ / غیرقابل کسر ۷۵۰۱)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">شماره فاکتور خرید</label>
                  <input
                    type="text"
                    value={pvInvoiceNo}
                    onChange={(e) => setPvInvoiceNo(e.target.value)}
                    placeholder="PUR-1001"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">تاریخ فاکتور</label>
                  <ShamsiDatePicker value={pvDate} onChange={setPvDate} />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">تأمین‌کننده</label>
                  <input
                    type="text"
                    value={pvSupplierName}
                    onChange={(e) => setPvSupplierName(e.target.value)}
                    placeholder="نام تأمین‌کننده"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">مبنای مشمول (ریال)</label>
                  <RialInput
                    value={pvTaxableBase}
                    onValueChange={(b, raw) => {
                      setPvTaxableBase(raw);
                      const r = Number(pvVatRate || 0);
                      if (b > 0 && r > 0) setPvVatAmount(String(Math.round((b * r) / 100)));
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">نرخ / مبلغ VAT (ریال)</label>
                  <div className="flex gap-1">
                    <input
                      type="number"
                      value={pvVatRate}
                      onChange={(e) => setPvVatRate(e.target.value)}
                      className="w-16 bg-slate-900 border border-slate-700 rounded-xl px-2 py-2 text-white font-mono"
                      title="نرخ درصد"
                    />
                    <RialInput
                      value={pvVatAmount}
                      onRawChange={setPvVatAmount}
                      placeholder="مبلغ ریال"
                      className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-2 py-2 text-white font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">ماهیت اعتباری</label>
                  <select
                    value={pvCreditability}
                    onChange={(e) => setPvCreditability(e.target.value as any)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  >
                    <option value="creditable">قابل کسر (بدهکار ۱۴۰۲)</option>
                    <option value="non_creditable">غیرقابل کسر (هزینه ۷۵۰۱)</option>
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={pvPostToGl} onChange={(e) => setPvPostToGl(e.target.checked)} />
                  <span>صدور هم‌زمان سند دفترکل مالیات خرید</span>
                </label>
                <ErpButton variant="primary" size="sm" onClick={handleRecordPurchaseVat}>
                  ثبت اسنپ‌شات مالیات خرید
                </ErpButton>
              </div>
            </div>
          )}

          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">شماره فاکتور</th>
                    <th className="p-2.5">تاریخ</th>
                    <th className="p-2.5">تأمین‌کننده</th>
                    <th className="p-2.5">مبنای مشمول</th>
                    <th className="p-2.5">نرخ</th>
                    <th className="p-2.5">مبلغ VAT (ریال)</th>
                    <th className="p-2.5">وضعیت اعتباری</th>
                    <th className="p-2.5">سند دفترکل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {purchaseVatSnapshots.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-slate-500">
                        اسنپ‌شاتی برای مالیات خرید در این دوره ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    purchaseVatSnapshots.map((s) => (
                      <tr key={s.id}>
                        <td className="p-2.5 font-mono text-sky-300">{s.purchaseDocNo}</td>
                        <td className="p-2.5">{toPersianDigits(s.docDate)}</td>
                        <td className="p-2.5 font-bold text-white">{s.supplierName}</td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.taxableBaseRial)}</td>
                        <td className="p-2.5 font-mono">{toPersianDigits(s.vatRatePercent)}٪</td>
                        <td className="p-2.5 font-mono font-bold text-emerald-300">{formatWithCommas(s.vatAmountRial)}</td>
                        <td className="p-2.5">
                          <span className={s.isCreditable ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
                            {s.isCreditable ? 'قابل کسر (۱۴۰۲)' : 'غیرقابل کسر (۷۵۰۱)'}
                          </span>
                        </td>
                        <td className="p-2.5 font-mono text-sky-300">{s.journalVoucherNo || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: VAT AUDIT HISTORY */}
      {section === 'vat_audit' && (
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-2.5">کالا / دسته</th>
                  <th className="p-2.5">وضعیت قبل</th>
                  <th className="p-2.5">وضعیت بعد</th>
                  <th className="p-2.5">علت تغییر</th>
                  <th className="p-2.5">کاربر</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {vatAudit.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-slate-500">
                      هنوز تاریخچه تغییر مالیاتی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  vatAudit.map((a) => (
                    <tr key={a.id}>
                      <td className="p-2.5 font-bold text-white">{a.targetName}</td>
                      <td className="p-2.5 text-slate-400">{VAT_ITEM_STATUS_LABELS_FA[a.beforeStatus]}</td>
                      <td className="p-2.5 font-bold text-emerald-300">{VAT_ITEM_STATUS_LABELS_FA[a.afterStatus]}</td>
                      <td className="p-2.5 text-slate-300">{a.reason}</td>
                      <td className="p-2.5 text-sky-300">{a.actorName}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 4: DETAILED PER-EMPLOYEE PAYROLL GL VOUCHERS & TREASURY SETTLEMENTS */}
      {section === 'payroll_settlements' && (
        <div className="space-y-5">
          {/* 4A: Summary of Finalized Payroll Periods */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-3 bg-slate-900/80 border-b border-slate-800 text-xs font-black text-white">
              خلاصه لیست‌های حقوق و دستمزد (صرفاً ارقام قطعی ذخیره‌شده — بدون بازمحاسبه یا حدس کسورات)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2.5">دوره حقوق</th>
                    <th className="p-2.5">وضعیت</th>
                    <th className="p-2.5">ناخالص حقوق</th>
                    <th className="p-2.5">بیمه کارفرما ۲۳٪</th>
                    <th className="p-2.5">بیمه کارگر ۷٪</th>
                    <th className="p-2.5">مالیات حقوق</th>
                    <th className="p-2.5">سایر کسورات صریح</th>
                    <th className="p-2.5">خالص پرداختنی پرسنل</th>
                    <th className="p-2.5">وضعیت کنترل تراز</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payrollSummaries.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-6 text-center text-slate-500">
                        لیست حقوقی برای این دوره مالی یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    payrollSummaries.map(({ summary: s }) => (
                      <tr key={s.payrollPeriodId}>
                        <td className="p-2.5 font-bold text-white">{s.title}</td>
                        <td className="p-2.5">
                          <span className={s.isFinalized ? 'text-emerald-400 font-bold' : 'text-amber-300'}>{s.status}</span>
                        </td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.grossTotal)}</td>
                        <td className="p-2.5 font-mono text-sky-300">{formatWithCommas(s.employerInsurance23)}</td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.workerInsurance7)}</td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.payrollTax)}</td>
                        <td className="p-2.5 font-mono text-amber-300">{formatWithCommas(s.otherDeductions)}</td>
                        <td className="p-2.5 font-mono font-bold text-emerald-300">{formatWithCommas(s.netPayable)}</td>
                        <td className="p-2.5">
                          {s.isBalanced && s.isFinalized ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> آماده سند تفصیلی
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-300 font-bold" title={s.blockReasons.join(' | ')}>
                              <AlertTriangle className="w-3.5 h-3.5" /> {s.blockReasons[0] || 'نیازمند بررسی'}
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

          {/* 4B: Detailed Per-Employee Payroll GL Preview & Post */}
          {canApprove && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-black text-sky-300 flex items-center gap-1.5">
                <FileText className="w-4 h-4" />
                صدور سند حسابداری تفصیلی حقوق (به تفکیک تفصیلی هر پرسنل در حساب ۳۲۰۱ + سازمان تأمین اجتماعی ۳۲۰۲ + مالیات ۳۲۰۳)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">انتخاب لیست حقوق تأییدشده</label>
                  <SearchableSelect
                    variant="dark"
                    value={glPayrollPeriodId}
                    onChange={(val) => {
                      setGlPayrollPeriodId(val);
                      setGlPreview(null);
                    }}
                    placeholder="-- انتخاب ماه حقوق --"
                    searchPlaceholder="جستجوی ماه حقوق..."
                    options={payrollSummaries.map(({ period, summary }) => ({
                      value: period.id,
                      label: `${summary.title} (${summary.status} — ${toPersianDigits(summary.employeeLines.length)} پرسنل)`,
                      searchText: summary.title,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">تاریخ سند حقوق (در دوره فعال)</label>
                  <ShamsiDatePicker value={glVoucherDate} onChange={setGlVoucherDate} />
                </div>
                <div className="flex gap-2">
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    icon={<Eye className="w-3.5 h-3.5" />}
                    disabled={glPosting || !glPayrollPeriodId}
                    onClick={handlePreviewDetailedPayrollGl}
                    className="flex-1"
                  >
                    پیش‌نمایش سند
                  </ErpButton>
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={glPosting || !glPreview?.canPost}
                    onClick={handlePostDetailedPayrollGl}
                    className="flex-1"
                  >
                    ثبت قطعی
                  </ErpButton>
                </div>
              </div>

              {glPreview && (
                <div className="bg-slate-900 border border-sky-500/35 rounded-xl p-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-white">
                      پیش‌نمایش ردیف‌های سند حقوق ({toPersianDigits(glPreview.lines.length)} ردیف)
                    </div>
                    <div className="font-mono text-[11px]">
                      بدهکار: <strong className="text-emerald-300">{formatWithCommas(glPreview.totalDebit)}</strong> | بستانکار:{' '}
                      <strong className="text-sky-300">{formatWithCommas(glPreview.totalCredit)}</strong>
                    </div>
                  </div>
                  {glPreview.blockers.length > 0 && (
                    <div className="bg-rose-500/15 border border-rose-500/35 rounded-lg p-2.5 space-y-1 text-rose-200">
                      {glPreview.blockers.map((b, i) => (
                        <div key={i} className="flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                          <span>{b}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="overflow-x-auto max-h-64 overflow-y-auto">
                    <table className="w-full text-[11px] text-right border-collapse tabular-nums">
                      <thead className="bg-slate-950 text-slate-400 sticky top-0">
                        <tr>
                          <th className="p-2">حساب کل/معین</th>
                          <th className="p-2">تفصیلی (پرسنل / سازمان)</th>
                          <th className="p-2">شرح ردیف</th>
                          <th className="p-2">بدهکار (ریال)</th>
                          <th className="p-2">بستانکار (ریال)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {glPreview.lines.map((ln, idx) => (
                          <tr key={idx}>
                            <td className="p-2 font-mono text-sky-300">
                              {ln.accountCode} — {ln.accountTitle}
                            </td>
                            <td className="p-2 text-amber-200">
                              {ln.subledgerCode ? `${ln.subledgerCode} (${ln.subledgerTitle || 'تفصیلی'})` : '—'}
                            </td>
                            <td className="p-2 text-slate-300">{ln.description}</td>
                            <td className="p-2 font-mono text-emerald-300">
                              {ln.side === 'debit' && ln.amountRial > 0 ? formatWithCommas(ln.amountRial) : '—'}
                            </td>
                            <td className="p-2 font-mono text-rose-300">
                              {ln.side === 'credit' && ln.amountRial > 0 ? formatWithCommas(ln.amountRial) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4C: Posted Payroll GL Vouchers History (with Reversal) */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-3 bg-slate-900/80 border-b border-slate-800 text-xs font-black text-white">
              اسناد حقوق صادرشده در دفترکل (کنترل یکتایی به ازای هر ماه حقوق و برگشت مستند)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2.5">ماه حقوق</th>
                    <th className="p-2.5">تاریخ سند</th>
                    <th className="p-2.5">تعداد پرسنل</th>
                    <th className="p-2.5">جمع هزینه کارفرما</th>
                    <th className="p-2.5">خالص پرداختنی</th>
                    <th className="p-2.5">سند دفترکل</th>
                    <th className="p-2.5">وضعیت / اقدام</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payrollGlVouchers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        هنوز سند تفصیلی حقوقی در این دوره صادر نشده است.
                      </td>
                    </tr>
                  ) : (
                    payrollGlVouchers.map((v) => (
                      <tr key={v.id}>
                        <td className="p-2.5 font-bold text-white">
                          {toPersianDigits(`${v.payrollYear}/${String(v.payrollMonth).padStart(2, '0')}`)}
                        </td>
                        <td className="p-2.5">{toPersianDigits(v.voucherDate)}</td>
                        <td className="p-2.5 font-mono">{toPersianDigits(v.employeeCount)}</td>
                        <td className="p-2.5 font-mono text-sky-300">
                          {formatWithCommas(v.totalGrossRial + v.totalEmployerInsuranceRial)}
                        </td>
                        <td className="p-2.5 font-mono font-bold text-emerald-300">{formatWithCommas(v.totalNetPayableRial)}</td>
                        <td className="p-2.5 font-mono text-amber-300">
                          {v.journalVoucherNo}
                          {v.reversalVoucherNo && <div className="text-[10px] text-rose-300">برگشت: {v.reversalVoucherNo}</div>}
                        </td>
                        <td className="p-2.5">
                          {v.status === 'posted' ? (
                            <div className="flex items-center gap-2">
                              <span className="text-emerald-400 font-bold">قطعی</span>
                              {canApprove && (
                                <ErpButton
                                  variant="danger"
                                  size="sm"
                                  icon={<RotateCcw className="w-3 h-3" />}
                                  onClick={() => {
                                    setReverseVoucherTarget(v);
                                    setReverseReason('');
                                    setReverseDate(getTodayJalali());
                                  }}
                                >
                                  برگشت سند
                                </ErpButton>
                              )}
                            </div>
                          ) : (
                            <span className="text-rose-400 font-bold">برگشت‌خورده ({v.reversalReason || '—'})</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 4D: Record Payroll Settlement (Dr Liability / Cr Bank-Cash, NEVER Expense) */}
          {canApprove && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-black text-emerald-300">
                ثبت پرداخت/تسویه تعهدات پرسنلی (بدهکار حساب بدهی / بستانکار بانک یا صندوق — بدون تکرار هزینه حقوق)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-7 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">ماه حقوق</label>
                  <SearchableSelect
                    variant="dark"
                    value={selectedPayrollPeriodId}
                    onChange={(val) => setSelectedPayrollPeriodId(val)}
                    placeholder="-- انتخاب ماه --"
                    searchPlaceholder="جستجوی ماه حقوق..."
                    options={payrollSummaries.map(({ summary: p }) => ({
                      value: p.payrollPeriodId,
                      label: p.title,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">بابت</label>
                  <select
                    value={settleCategory}
                    onChange={(e) => setSettleCategory(e.target.value as PayrollSettlementCategory)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  >
                    {Object.entries(PAYROLL_SETTLEMENT_CATEGORY_LABELS_FA).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">پرسنل (تفصیلی اختیاری)</label>
                  <SearchableSelect
                    variant="dark"
                    value={settleEmployeeId}
                    onChange={(val) => setSettleEmployeeId(val)}
                    disabled={settleCategory === 'insurance' || settleCategory === 'tax'}
                    placeholder="جمعی / کل پرسنل"
                    searchPlaceholder="جستجوی پرسنل..."
                    options={(db.employees || []).map((emp) => ({
                      value: emp.id,
                      label: `${emp.personnelCode ? `${emp.personnelCode} — ` : ''}${`${emp.firstName || ''} ${emp.lastName || ''}`.trim()}`,
                      searchText: `${emp.personnelCode || ''} ${emp.firstName || ''} ${emp.lastName || ''}`,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">مبلغ (ریال)</label>
                  <RialInput
                    value={settleAmount}
                    onRawChange={setSettleAmount}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">تاریخ پرداخت</label>
                  <ShamsiDatePicker value={settleDate} onChange={setSettleDate} />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">حساب بانک/صندوق</label>
                  <SearchableSelect
                    variant="dark"
                    value={settlePaymentAccId}
                    onChange={(val) => setSettlePaymentAccId(val)}
                    placeholder="پیش‌فرض بانک (1120)"
                    searchPlaceholder="جستجوی کد یا عنوان حساب..."
                    options={postableAccounts.map((a) => ({
                      value: a.id,
                      label: `${a.code} — ${a.title}`,
                      searchText: `${a.code} ${a.title}`,
                    }))}
                  />
                </div>
                <div className="flex items-end">
                  <ErpButton variant="primary" size="sm" onClick={handlePostPayrollSettlement} className="w-full">
                    ثبت سند تسویه
                  </ErpButton>
                </div>
              </div>
            </div>
          )}

          {/* Recorded Settlement Links */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2.5">بابت</th>
                    <th className="p-2.5">ماه حقوق</th>
                    <th className="p-2.5">تاریخ پرداخت</th>
                    <th className="p-2.5">مبلغ (ریال)</th>
                    <th className="p-2.5">سند دفترکل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payrollLinks.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-slate-500">
                        تسویه حقوقی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    payrollLinks.map((l) => (
                      <tr key={l.id}>
                        <td className="p-2.5 font-bold text-white">
                          {PAYROLL_SETTLEMENT_CATEGORY_LABELS_FA[l.settlementCategory]}
                        </td>
                        <td className="p-2.5 font-mono">{toPersianDigits(`${l.payrollYear}/${l.payrollMonth}`)}</td>
                        <td className="p-2.5">{toPersianDigits(l.paymentDate)}</td>
                        <td className="p-2.5 font-mono font-bold text-emerald-300">{formatWithCommas(l.amountRial)}</td>
                        <td className="p-2.5 font-mono text-sky-300">{l.journalVoucherNo || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REVERSE PAYROLL GL VOUCHER MODAL */}
      {reverseVoucherTarget && (
        <UnifiedModal
          isOpen={Boolean(reverseVoucherTarget)}
          onClose={() => setReverseVoucherTarget(null)}
          title={`برگشت سند تفصیلی حقوق ${reverseVoucherTarget.journalVoucherNo}`}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <p className="text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
              سند قطعی حذف نمی‌شود؛ یک سند برگشتی معکوس ثبت می‌شود و پس از آن امکان صدور مجدد سند اصلاح‌شده برای این ماه حقوق فعال خواهد شد.
            </p>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تاریخ سند برگشتی</label>
              <ShamsiDatePicker value={reverseDate} onChange={setReverseDate} />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">علت برگشت سند (الزامی)</label>
              <textarea
                rows={2}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="اصلاح کارکرد پرسنل یا کسورات..."
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setReverseVoucherTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleReversePayrollGl}>
                تأیید و صدور سند برگشتی
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
