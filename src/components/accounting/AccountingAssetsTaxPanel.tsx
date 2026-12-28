/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Period Tax & VAT Governance Settings Panel (تنظیمات مالیات و ارزش افزوده دوره).
 * Note: Fixed Assets & Depreciation was promoted to the dedicated top-level
 * FixedAssetsWorkspace module (دارایی‌های ثابت) to avoid duplicate UI.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Save,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type { AccAccount, AccTaxSettings } from '../../shared/accounting';
import {
  fetchTaxSummary,
  saveTaxSettingsApi,
} from '../../services/accountingService';
import { formatWithCommas } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  canApprove: boolean;
  refreshKey?: number;
  onRefreshAccounting?: () => Promise<void>;
}

export const AccountingAssetsTaxPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  accounts,
  canApprove,
  refreshKey,
  onRefreshAccounting,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);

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
      const tRes = await fetchTaxSummary(activePeriodId, activeBranchId);
      setTaxSummary(tRes);
      setTaxDraft(tRes.settings);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری تنظیمات مالیات و ارزش افزوده');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  const handleSaveTax = async () => {
    if (!taxDraft) return;
    try {
      await saveTaxSettingsApi(
        activePeriodId,
        {
          isApproved: taxDraft.isApproved,
          vatRatePercent: taxDraft.vatRatePercent,
          validFromDate: taxDraft.validFromDate,
          validToDate: taxDraft.validToDate,
          vatInputAccountId: taxDraft.vatInputAccountId,
          vatOutputAccountId: taxDraft.vatOutputAccountId,
          vatNonCreditableAccountId: taxDraft.vatNonCreditableAccountId,
          withholdingTaxAccountId: taxDraft.withholdingTaxAccountId,
          payrollTaxAccountId: taxDraft.payrollTaxAccountId,
          employerInsuranceExpenseAccountId: taxDraft.employerInsuranceExpenseAccountId,
          employerInsurancePayableAccountId: taxDraft.employerInsurancePayableAccountId,
          workerInsurancePayableAccountId: taxDraft.workerInsurancePayableAccountId,
          otherDeductionsPayableAccountId: taxDraft.otherDeductionsPayableAccountId,
          notes: taxDraft.notes,
        },
        activeBranchId
      );
      feedback.success('تنظیمات مالیاتی دوره ذخیره شد.');
      await loadData();
      if (onRefreshAccounting) {
        await onRefreshAccounting();
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات مالیاتی');
    }
  };

  if (!taxDraft) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        {loading ? 'در حال بارگذاری تنظیمات مالیاتی دوره...' : 'تنظیمات مالیاتی دوره یافت نشد.'}
      </div>
    );
  }

  return (
    <div className="space-y-5 text-right" dir="rtl">
      {refreshKey === undefined && (
        <div className="flex justify-end">
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadData()}
          >
            بروزرسانی
          </ErpButton>
        </div>
      )}

      <KpiStrip
        items={[
          {
            label: 'ارزش افزوده فروش (بدهی به دولت)',
            value: formatWithCommas(taxSummary?.vatOutputTotal || 0),
            sublabel: 'ریال',
            tone: 'warning',
          },
          {
            label: 'ارزش افزوده خرید (اعتبار مالیاتی)',
            value: formatWithCommas(taxSummary?.vatInputTotal || 0),
            sublabel: 'ریال',
            tone: 'default',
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
        <div className="flex flex-wrap items-center justify-between gap-2">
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
  );
};
