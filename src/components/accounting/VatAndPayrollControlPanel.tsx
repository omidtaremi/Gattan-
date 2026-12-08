/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * VAT Item/Category Rules + Bulk Update w/ Preview & Audit + Real Payroll Settlement Panel.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Percent,
  Users,
  RefreshCw,
  History,
  CheckCircle2,
  AlertTriangle,
  Eye,
  Save,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import type { AccAccount } from '../../shared/accounting';
import {
  PAYROLL_SETTLEMENT_CATEGORY_LABELS_FA,
  VAT_ITEM_STATUS_LABELS_FA,
  computeRealPayrollAccrualSummary,
  type AccPayrollSettlementLink,
  type AccVatChangeAuditEntry,
  type AccVatItemRule,
  type PayrollSettlementCategory,
  type VatItemStatus,
} from '../../shared/erpOperations';
import {
  bulkUpdateVatRulesApi,
  createPayrollSettlement,
  fetchPayrollSettlements,
  fetchVatAuditLog,
  fetchVatItemRules,
  saveVatItemRule,
} from '../../services/erpOperationsService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  accounts: AccAccount[];
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
  onChanged?: () => void;
}

export const VatAndPayrollControlPanel: React.FC<Props> = ({
  db,
  accounts,
  activeBranchId,
  activePeriodId,
  canApprove,
  onChanged,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<'vat_rules' | 'vat_audit' | 'payroll_settlements'>('vat_rules');
  const [loading, setLoading] = useState(false);

  const [vatRules, setVatRules] = useState<AccVatItemRule[]>([]);
  const [vatAudit, setVatAudit] = useState<AccVatChangeAuditEntry[]>([]);
  const [payrollLinks, setPayrollLinks] = useState<AccPayrollSettlementLink[]>([]);

  // Bulk VAT selection & preview
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [bulkStatus, setBulkStatus] = useState<VatItemStatus>('taxable');
  const [bulkSpecialRate, setBulkSpecialRate] = useState('');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkPreview, setBulkPreview] = useState<any[] | null>(null);
  const [searchProduct, setSearchProduct] = useState('');

  // Payroll settlement form
  const [selectedPayrollPeriodId, setSelectedPayrollPeriodId] = useState('');
  const [settleCategory, setSettleCategory] = useState<PayrollSettlementCategory>('salary');
  const [settleAmount, setSettleAmount] = useState('');
  const [settleDate, setSettleDate] = useState(getTodayJalali());
  const [settlePaymentAccId, setSettlePaymentAccId] = useState('');
  const [settleNotes, setSettleNotes] = useState('');

  const postableAccounts = accounts.filter((a) => a.isActive && a.isPostable);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rulesRes, auditRes, linksRes] = await Promise.all([
        fetchVatItemRules(activePeriodId, activeBranchId),
        fetchVatAuditLog(activePeriodId, activeBranchId, 100),
        fetchPayrollSettlements(activePeriodId, activeBranchId),
      ]);
      setVatRules(rulesRes.rules);
      setVatAudit(auditRes.entries);
      setPayrollLinks(linksRes.links);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری قواعد مالیاتی و تسویه حقوق');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const productRuleMap = useMemo(() => {
    const map = new Map<string, AccVatItemRule>();
    for (const r of vatRules) {
      if (r.targetType === 'product') map.set(r.targetId, r);
    }
    return map;
  }, [vatRules]);

  const filteredProducts = useMemo(() => {
    const q = searchProduct.trim().toLowerCase();
    return (db.products || []).filter(
      (p) => !q || p.name.toLowerCase().includes(q) || String(p.code || '').toLowerCase().includes(q)
    );
  }, [db.products, searchProduct]);

  const unspecifiedCount = useMemo(
    () =>
      (db.products || []).filter((p) => {
        const r = productRuleMap.get(p.id);
        return !r || r.vatStatus === 'unspecified';
      }).length,
    [db.products, productRuleMap]
  );

  const payrollSummaries = useMemo(() => {
    return (db.payrollPeriods || [])
      .filter((pp) => !pp.periodId || pp.periodId === activePeriodId)
      .map((pp) => {
        const items = (db.payrollItems || []).filter((it) => it.payrollPeriodId === pp.id);
        return computeRealPayrollAccrualSummary(pp, items);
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

  const handlePostPayrollSettlement = async () => {
    const pp = payrollSummaries.find((x) => x.payrollPeriodId === selectedPayrollPeriodId);
    if (!pp) {
      feedback.error('لطفاً ماه حقوق را انتخاب کنید.');
      return;
    }
    try {
      const res = await createPayrollSettlement(
        activePeriodId,
        {
          payrollPeriodId: pp.payrollPeriodId,
          payrollMonth: pp.month,
          payrollYear: pp.year,
          settlementCategory: settleCategory,
          amountRial: Number(settleAmount),
          paymentDate: settleDate,
          paymentAccountId: settlePaymentAccId || null,
          notes: settleNotes || null,
        },
        activeBranchId
      );
      feedback.success(
        `تسویه تعهد پرسنلی بدون دوباره‌شماری هزینه ثبت شد (سند ${res.link.journalVoucherNo}).`
      );
      setSettleAmount('');
      setSettleNotes('');
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت تسویه حقوق');
    }
  };

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
          {[
            { id: 'vat_rules', label: 'وضعیت مالیاتی کالاها و ویرایش گروهی', icon: <Percent className="w-3.5 h-3.5" /> },
            { id: 'vat_audit', label: 'تاریخچه تغییرات مالیاتی (قبل/بعد)', icon: <History className="w-3.5 h-3.5" /> },
            { id: 'payroll_settlements', label: 'تعهدات و تسویه حقوق و دستمزد', icon: <Users className="w-3.5 h-3.5" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                section === t.id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onClick={() => void loadAll()}
        >
          بروزرسانی
        </ErpButton>
      </div>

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
                sublabel: 'مشمول، معاف یا نرخ خاص',
                tone: 'default',
              },
            ]}
          />

          {/* Bulk Updater */}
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
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Eye className="w-3.5 h-3.5" />}
                  onClick={() => void handleBulkPreviewOrApply(true)}
                >
                  پیش‌نمایش تغییرات
                </ErpButton>
                <ErpButton
                  variant="primary"
                  size="sm"
                  icon={<Save className="w-3.5 h-3.5" />}
                  onClick={() => void handleBulkPreviewOrApply(false)}
                >
                  اعمال نهایی و ثبت تاریخچه
                </ErpButton>
              </div>
              {bulkPreview && (
                <div className="bg-slate-900 border border-sky-500/30 rounded-xl p-3 space-y-1.5">
                  <div className="font-bold text-sky-300">
                    پیش‌نمایش تغییر گروهی ({toPersianDigits(bulkPreview.length)} قلم):
                  </div>
                  <div className="max-h-40 overflow-y-auto divide-y divide-slate-800">
                    {bulkPreview.map((p) => (
                      <div key={p.targetId} className="py-1 flex justify-between">
                        <span>{p.targetName}</span>
                        <span className="text-amber-300">
                          {VAT_ITEM_STATUS_LABELS_FA[p.beforeStatus as VatItemStatus]} ←{' '}
                          <strong className="text-emerald-300">
                            {VAT_ITEM_STATUS_LABELS_FA[p.afterStatus as VatItemStatus]}
                          </strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Product VAT Table */}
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
                    <th className="p-2.5">تغییر سریع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredProducts.map((p) => {
                    const rule = productRuleMap.get(p.id);
                    const st: VatItemStatus = rule?.vatStatus || 'unspecified';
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
                            {st === 'special_rate' && rule?.specialRatePercent !== null
                              ? ` (${toPersianDigits(rule?.specialRatePercent)}٪)`
                              : ''}
                          </span>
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

      {/* VAT AUDIT HISTORY */}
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

      {/* REAL PAYROLL ACCRUALS & SETTLEMENTS */}
      {section === 'payroll_settlements' && (
        <div className="space-y-5">
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-3 bg-slate-900/80 border-b border-slate-800 text-xs font-black text-white">
              تفکیک واقعی تعهدات حقوق و دستمزد (جداکردن بیمه کارفرما ۲۳٪ از سهم کارگر ۷٪)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse tabular-nums">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-2.5">دوره حقوق</th>
                    <th className="p-2.5">وضعیت</th>
                    <th className="p-2.5">ناخالص حقوق</th>
                    <th className="p-2.5">بیمه کارفرما ۲۳٪ (هزینه)</th>
                    <th className="p-2.5">بیمه کارگر ۷٪</th>
                    <th className="p-2.5">مالیات حقوق</th>
                    <th className="p-2.5">خالص پرداختنی پرسنل</th>
                    <th className="p-2.5">توازن سند</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payrollSummaries.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-slate-500">
                        لیست حقوقی برای این دوره مالی یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    payrollSummaries.map((s) => (
                      <tr key={s.payrollPeriodId}>
                        <td className="p-2.5 font-bold text-white">{s.title}</td>
                        <td className="p-2.5">
                          <span className={s.isFinalized ? 'text-emerald-400 font-bold' : 'text-amber-300'}>
                            {s.status}
                          </span>
                        </td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.grossTotal)}</td>
                        <td className="p-2.5 font-mono text-sky-300">{formatWithCommas(s.employerInsurance23)}</td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.workerInsurance7)}</td>
                        <td className="p-2.5 font-mono">{formatWithCommas(s.payrollTax)}</td>
                        <td className="p-2.5 font-mono font-bold text-emerald-300">{formatWithCommas(s.netPayable)}</td>
                        <td className="p-2.5">
                          {s.isBalanced && s.isFinalized ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> آماده سند تعهد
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

          {/* Record Payroll Settlement (Dr Liability / Cr Bank-Cash, NEVER Expense) */}
          {canApprove && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-black text-emerald-300">
                ثبت پرداخت/تسویه تعهدات پرسنلی (بدهکار حساب بدهی / بستانکار بانک یا صندوق — بدون تکرار هزینه حقوق)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">ماه حقوق</label>
                  <select
                    value={selectedPayrollPeriodId}
                    onChange={(e) => setSelectedPayrollPeriodId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  >
                    <option value="">-- انتخاب ماه --</option>
                    {payrollSummaries.map((p) => (
                      <option key={p.payrollPeriodId} value={p.payrollPeriodId}>
                        {p.title}
                      </option>
                    ))}
                  </select>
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
                  <label className="block text-[11px] text-slate-400 mb-1">مبلغ (ریال)</label>
                  <input
                    type="number"
                    value={settleAmount}
                    onChange={(e) => setSettleAmount(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">تاریخ پرداخت</label>
                  <ShamsiDatePicker value={settleDate} onChange={setSettleDate} />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">حساب بانک/صندوق</label>
                  <select
                    value={settlePaymentAccId}
                    onChange={(e) => setSettlePaymentAccId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                  >
                    <option value="">پیش‌فرض بانک (1120)</option>
                    {postableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.title}
                      </option>
                    ))}
                  </select>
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
    </div>
  );
};
