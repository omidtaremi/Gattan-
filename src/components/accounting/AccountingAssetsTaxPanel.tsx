/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 7: Fixed Assets, Straight-Line Monthly Depreciation & Tax/VAT Governance Panel.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RialInput } from '../ui/RialInput';
import {
  Building2,
  Percent,
  Plus,
  Calculator,
  CheckCircle2,
  Save,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type { AccAccount, AccDepreciationRun, AccFixedAsset, AccTaxSettings } from '../../shared/accounting';
import {
  fetchDepreciationData,
  fetchFixedAssets,
  fetchTaxSummary,
  postMonthlyDepreciationApi,
  saveFixedAssetApi,
  saveTaxSettingsApi,
} from '../../services/accountingService';
import { formatWithCommas, getTodayJalali, parseNumber, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  canApprove: boolean;
  defaultSection?: 'assets' | 'tax';
  onRefreshAccounting: () => Promise<void>;
}

export const AccountingAssetsTaxPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  accounts,
  canApprove,
  defaultSection = 'assets',
  onRefreshAccounting,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<'assets' | 'tax'>(defaultSection);
  const [loading, setLoading] = useState(false);

  // Assets & Depreciation
  const [assets, setAssets] = useState<AccFixedAsset[]>([]);
  const [depMonth, setDepMonth] = useState<number>(1);
  const [depDate, setDepDate] = useState<string>(getTodayJalali());
  const [depPreview, setDepPreview] = useState<any[]>([]);
  const [depRuns, setDepRuns] = useState<AccDepreciationRun[]>([]);
  const [showAssetModal, setShowAssetModal] = useState(false);

  // Asset form
  const [assetCode, setAssetCode] = useState('');
  const [assetTitle, setAssetTitle] = useState('');
  const [assetCategory, setAssetCategory] = useState('ماشین‌آلات و تجهیزات تولید');
  const [acqDate, setAcqDate] = useState(getTodayJalali());
  const [costAmount, setCostAmount] = useState(0);
  const [salvageValue, setSalvageValue] = useState(0);
  const [usefulLifeMonths, setUsefulLifeMonths] = useState(60);
  const [assetAccountId, setAssetAccountId] = useState('');
  const [accDepAccountId, setAccDepAccountId] = useState('');
  const [depExpAccountId, setDepExpAccountId] = useState('');
  const [assetCostCenter, setAssetCostCenter] = useState('کارگاه و تولید');

  // Tax
  const [taxSummary, setTaxSummary] = useState<any>(null);
  const [taxDraft, setTaxDraft] = useState<AccTaxSettings | null>(null);

  const postableOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [aRes, dRes, tRes] = await Promise.all([
        fetchFixedAssets(activeBranchId),
        fetchDepreciationData(activePeriodId, depMonth, activeBranchId),
        fetchTaxSummary(activePeriodId, activeBranchId),
      ]);
      setAssets(aRes.assets || []);
      setDepPreview(dRes.preview || []);
      setDepRuns(dRes.runs || []);
      setTaxSummary(tRes);
      setTaxDraft(tRes.settings);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری دارایی ثابت و مالیات');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, depMonth, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openNewAssetModal = () => {
    const defAsset = accounts.find((a) => a.code === '2101') || accounts.find((a) => a.code.startsWith('21') && a.isPostable);
    const defAccDep = accounts.find((a) => a.code === '2201') || accounts.find((a) => a.code.startsWith('22') && a.isPostable);
    const defDepExp = accounts.find((a) => a.code === '7302') || accounts.find((a) => a.category === 'expense' && a.isPostable);
    setAssetCode(`FA-${assets.length + 101}`);
    setAssetTitle('');
    setAssetCategory('ماشین‌آلات و تجهیزات تولید');
    setAcqDate(getTodayJalali());
    setCostAmount(0);
    setSalvageValue(0);
    setUsefulLifeMonths(60);
    setAssetAccountId(defAsset?.id || '');
    setAccDepAccountId(defAccDep?.id || '');
    setDepExpAccountId(defDepExp?.id || '');
    setAssetCostCenter('کارگاه و تولید');
    setShowAssetModal(true);
  };

  const handleSaveAsset = async () => {
    try {
      await saveFixedAssetApi(
        {
          assetCode,
          title: assetTitle,
          category: assetCategory,
          acquisitionDate: acqDate,
          costAmount,
          salvageValue,
          usefulLifeMonths,
          assetAccountId,
          accumulatedDepAccountId: accDepAccountId,
          depExpenseAccountId: depExpAccountId,
          costCenter: assetCostCenter,
        },
        activeBranchId
      );
      feedback.success('دارایی ثابت در دفتر اموال ثبت شد.');
      setShowAssetModal(false);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت دارایی ثابت');
    }
  };

  const handlePostDepreciation = async () => {
    try {
      const res = await postMonthlyDepreciationApi(activePeriodId, depMonth, depDate, activeBranchId);
      feedback.success(
        `سند استهلاک ماه ${PERSIAN_MONTHS[depMonth - 1]} برای ${toPersianDigits(res.postedAssets)} دارایی با شماره ${res.journalVoucherNo} در دفترکل قطعی شد.`
      );
      await Promise.all([loadData(), onRefreshAccounting()]);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند استهلاک');
    }
  };

  const handleSaveTax = async () => {
    if (!taxDraft) return;
    try {
      await saveTaxSettingsApi(
        activePeriodId,
        {
          isApproved: taxDraft.isApproved,
          vatRatePercent: taxDraft.vatRatePercent,
          vatInputAccountId: taxDraft.vatInputAccountId,
          vatOutputAccountId: taxDraft.vatOutputAccountId,
          withholdingTaxAccountId: taxDraft.withholdingTaxAccountId,
          payrollTaxAccountId: taxDraft.payrollTaxAccountId,
          notes: taxDraft.notes,
        },
        activeBranchId
      );
      feedback.success('تنظیمات مالیاتی دوره ذخیره شد.');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات مالیاتی');
    }
  };

  const eligibleDepTotal = depPreview
    .filter((p) => !p.alreadyPosted)
    .reduce((s, p) => s + Number(p.monthlyAmount || 0), 0);

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSection('assets')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 border ${
              section === 'assets'
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-950 border-slate-800 text-slate-400'
            }`}
          >
            <Building2 className="w-4 h-4" />
            دارایی‌های ثابت و استهلاک ({toPersianDigits(assets.length)})
          </button>
          <button
            type="button"
            onClick={() => setSection('tax')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 border ${
              section === 'tax'
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-950 border-slate-800 text-slate-400'
            }`}
          >
            <Percent className="w-4 h-4" />
            تنظیمات و گزارش مالیات / ارزش افزوده
          </button>
        </div>
        <div className="flex gap-2">
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadData()}
          >
            بروزرسانی
          </ErpButton>
          {section === 'assets' && canApprove && (
            <ErpButton variant="primary" size="sm" icon={<Plus className="w-4 h-4" />} onClick={openNewAssetModal}>
              ثبت دارایی ثابت جدید
            </ErpButton>
          )}
        </div>
      </div>

      {/* SECTION 1: FIXED ASSETS & DEPRECIATION */}
      {section === 'assets' && (
        <div className="space-y-5">
          {/* Asset Register */}
          <div className="overflow-x-auto bg-slate-950/70 border border-slate-800 rounded-2xl">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">کد اموال</th>
                  <th className="p-3">عنوان و طبقه</th>
                  <th className="p-3">تاریخ تحصیل</th>
                  <th className="p-3">بهای تمام‌شده (ریال)</th>
                  <th className="p-3">عمر مفید</th>
                  <th className="p-3">استهلاک انباشته</th>
                  <th className="p-3">ارزش دفتری</th>
                  <th className="p-3">وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {assets.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-6 text-center text-slate-500">
                      هنوز دارایی ثابتی در دفتر اموال ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  assets.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-900/50">
                      <td className="p-3 font-mono font-bold text-sky-300">{toPersianDigits(a.assetCode)}</td>
                      <td className="p-3">
                        <div className="font-bold text-white">{a.title}</div>
                        <div className="text-[10px] text-slate-400">{a.category}</div>
                      </td>
                      <td className="p-3">{toPersianDigits(a.acquisitionDate)}</td>
                      <td className="p-3 font-mono font-bold text-amber-300">{formatWithCommas(a.acquisitionCost)}</td>
                      <td className="p-3">{toPersianDigits(a.usefulLifeMonths || 60)} ماه</td>
                      <td className="p-3 font-mono text-rose-300">{formatWithCommas(a.accumulatedDepreciation)}</td>
                      <td className="p-3 font-mono font-bold text-emerald-300">
                        {formatWithCommas(Math.max(0, a.acquisitionCost - a.accumulatedDepreciation))}
                      </td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded-lg bg-slate-800 text-slate-200 text-[10px] font-bold">
                          {a.status === 'active'
                            ? 'فعال'
                            : a.status === 'fully_depreciated'
                              ? 'کاملاً مستهلک'
                              : 'اسقاط/فروش'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Monthly Straight-Line Depreciation Runner */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 mb-1">ماه استهلاک</label>
                  <select
                    value={depMonth}
                    onChange={(e) => setDepMonth(Number(e.target.value))}
                    className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    {PERSIAN_MONTHS.map((m, idx) => (
                      <option key={idx + 1} value={idx + 1}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 mb-1">تاریخ سند استهلاک</label>
                  <ShamsiDatePicker value={depDate} onChange={setDepDate} />
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="text-xs">
                  جمع استهلاک قابل ثبت ماه:{' '}
                  <strong className="font-mono text-amber-300">{formatWithCommas(eligibleDepTotal)} ریال</strong>
                </div>
                {canApprove && (
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={eligibleDepTotal <= 0}
                    icon={<Calculator className="w-4 h-4" />}
                    onClick={handlePostDepreciation}
                  >
                    صدور سند استهلاک ماه در دفترکل
                  </ErpButton>
                )}
              </div>
            </div>

            {depRuns.length > 0 && (
              <div className="text-xs text-slate-300 border-t border-slate-800 pt-3">
                <div className="font-bold text-emerald-400 mb-2">
                  سوابق استهلاک ثبت‌شده در دوره ({toPersianDigits(depRuns.length)} ردیف)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {depRuns.slice(0, 9).map((r) => (
                    <div
                      key={r.id}
                      className="bg-slate-900/70 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between"
                    >
                      <span>
                        {PERSIAN_MONTHS[r.jalaliMonth - 1]} — {r.assetTitle}
                      </span>
                      <span className="font-mono text-emerald-300 font-bold">
                        {formatWithCommas(r.depreciationAmount)} ({r.journalVoucherNo})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 2: TAX & VAT SETTINGS & REPORT */}
      {section === 'tax' && taxDraft && (
        <div className="space-y-5">
          <KpiStrip
            items={[
              {
                label: 'ارزش افزوده خرید (بدهکار)',
                value: formatWithCommas(taxSummary?.vatInputTotal || 0),
                sublabel: 'ریال از دفترکل قطعی',
                tone: 'default',
              },
              {
                label: 'ارزش افزوده فروش (بستانکار)',
                value: formatWithCommas(taxSummary?.vatOutputTotal || 0),
                sublabel: 'ریال از دفترکل قطعی',
                tone: 'warning',
              },
              {
                label: 'خالص ارزش افزوده پرداختنی / (بستانکار)',
                value: formatWithCommas(taxSummary?.netVatPayable || 0),
                sublabel: 'ریال',
                tone: (taxSummary?.netVatPayable || 0) > 0 ? 'danger' : 'success',
              },
              {
                label: 'مالیات حقوق و تکلیفی پرداختنی',
                value: formatWithCommas(taxSummary?.payrollAndWithholdingPayable || 0),
                sublabel: `مالیات ثبت‌شده در دفتر هزینه: ${formatWithCommas(taxSummary?.expenseTaxRecorded || 0)}`,
                tone: 'default',
              },
            ]}
          />

          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400" />
                تنظیمات مالیاتی و نرخ ارزش افزوده دوره (بدون حدس خودکار)
              </h3>
              <span
                className={`px-2.5 py-1 rounded-lg text-xs font-black ${
                  taxDraft.isApproved ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {taxDraft.isApproved ? 'تأییدشده توسط حسابدار' : 'تأییدنشده (غیرفعال)'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  نرخ صریح مالیات بر ارزش افزوده (درصد)
                </label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  value={taxDraft.vatRatePercent ?? ''}
                  onChange={(e) =>
                    setTaxDraft({
                      ...taxDraft,
                      vatRatePercent: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                  placeholder="مثال: 10 (بدون مقدار پیش‌فرض)"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">تاریخ شروع اعتبار نرخ مالیات</label>
                <ShamsiDatePicker
                  value={taxDraft.validFromDate || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, validFromDate: v || null })}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">تاریخ پایان اعتبار نرخ مالیات</label>
                <ShamsiDatePicker
                  value={taxDraft.validToDate || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, validToDate: v || null })}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب ارزش افزوده خرید (قابل اعتبار)</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.vatInputAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, vatInputAccountId: v || null })}
                  placeholder="حساب 1402..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب ارزش افزوده فروش</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.vatOutputAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, vatOutputAccountId: v || null })}
                  placeholder="حساب 3204..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب ارزش افزوده غیرقابل اعتبار (هزینه)</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.vatNonCreditableAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, vatNonCreditableAccountId: v || null })}
                  placeholder="حساب هزینه مالیات غیرقابل اعتبار..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب مالیات حقوق و تکلیفی</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.payrollTaxAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, payrollTaxAccountId: v || null })}
                  placeholder="حساب 3203..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب هزینه بیمه سهم کارفرما (۲۳٪)</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.employerInsuranceExpenseAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, employerInsuranceExpenseAccountId: v || null })}
                  placeholder="حساب هزینه بیمه کارفرما..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب بدهی بیمه سهم کارفرما (۲۳٪)</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.employerInsurancePayableAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, employerInsurancePayableAccountId: v || null })}
                  placeholder="حساب بدهی تامین اجتماعی کارفرما..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب بدهی بیمه سهم کارگر (۷٪)</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.workerInsurancePayableAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, workerInsurancePayableAccountId: v || null })}
                  placeholder="حساب بدهی تامین اجتماعی کارگر..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب سایر کسورات پرداختنی پرسنل</label>
                <SearchableSelect
                  options={[{ value: '', label: 'انتخاب حساب...' }, ...postableOptions]}
                  value={taxDraft.otherDeductionsPayableAccountId || ''}
                  onChange={(v) => setTaxDraft({ ...taxDraft, otherDeductionsPayableAccountId: v || null })}
                  placeholder="حساب بیمه تکمیلی / سایر کسورات..."
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={taxDraft.isApproved}
                onChange={(e) => setTaxDraft({ ...taxDraft, isApproved: e.target.checked })}
                className="rounded accent-emerald-500"
              />
              <span className="font-bold">تأیید رسمی نرخ و حساب‌های مالیاتی این دوره توسط حسابدار مجاز</span>
            </label>

            {canApprove && (
              <div className="flex justify-end">
                <ErpButton variant="primary" size="sm" icon={<Save className="w-4 h-4" />} onClick={handleSaveTax}>
                  ذخیره تنظیمات مالیاتی
                </ErpButton>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ADD FIXED ASSET MODAL */}
      {showAssetModal && (
        <UnifiedModal
          isOpen={showAssetModal}
          onClose={() => setShowAssetModal(false)}
          title="ثبت دارایی ثابت جدید"
          maxWidthClass="max-w-2xl"
        >
          <div className="space-y-3.5 text-right text-xs" dir="rtl">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">کد اموال *</label>
                <input
                  type="text"
                  value={assetCode}
                  onChange={(e) => setAssetCode(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-300 mb-1">عنوان دارایی *</label>
                <input
                  type="text"
                  value={assetTitle}
                  onChange={(e) => setAssetTitle(e.target.value)}
                  placeholder="مثال: فر قنادی صنعتی مدل ۲۰۲۶"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">تاریخ تحصیل</label>
                <ShamsiDatePicker value={acqDate} onChange={setAcqDate} />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">بهای تمام‌شده (ریال) *</label>
                <RialInput
                  value={costAmount}
                  onValueChange={setCostAmount}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">عمر مفید (ماه) *</label>
                <input
                  type="number"
                  min={1}
                  value={usefulLifeMonths}
                  onChange={(e) => setUsefulLifeMonths(parseNumber(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب دارایی ثابت *</label>
                <SearchableSelect options={postableOptions} value={assetAccountId} onChange={setAssetAccountId} placeholder="حساب 2101..." />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب استهلاک انباشته *</label>
                <SearchableSelect options={postableOptions} value={accDepAccountId} onChange={setAccDepAccountId} placeholder="حساب 2201..." />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب هزینه استهلاک *</label>
                <SearchableSelect options={postableOptions} value={depExpAccountId} onChange={setDepExpAccountId} placeholder="حساب 7302..." />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowAssetModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" icon={<CheckCircle2 className="w-4 h-4" />} onClick={handleSaveAsset}>
                ثبت دارایی ثابت
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
