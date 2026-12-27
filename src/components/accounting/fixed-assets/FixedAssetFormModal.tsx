/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fixed Asset Create / Edit Modal (Iranian Std 11 / Article 149).
 * - Depreciation strictly starts from acquisitionDate (single unified schedule).
 * - Auto-suggested & manually editable <BRANCH>-<GROUP>-<SEQ> assetTag.
 * - Cost allocation to department / shared_production / administrative + optional % split summing to 100%.
 * - No custodian / personnel tracking fields.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Building2, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import {
  computeAssetMonthlyDepreciation,
  type AccAccount,
  type AccAssetCostAllocation,
  type AccAssetCostScope,
  type AccAssetDepreciationMethod,
  type AccFixedAsset,
  type AccFixedAssetCategory,
} from '../../../shared/accounting';
import type { Department } from '../../../types';
import {
  saveFixedAssetApi,
  suggestNextAssetTagApi,
} from '../../../services/accountingService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../../utils/persianUtils';
import ShamsiDatePicker from '../../ShamsiDatePicker';
import SearchableSelect from '../../SearchableSelect';
import { RialInput } from '../../ui/RialInput';
import { ErpButton, UnifiedModal } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';
import { inferCurrentJalaliMonth, inferCurrentJalaliYear } from './fixedAssetUiUtils';

interface Props {
  open: boolean;
  editingAsset: AccFixedAsset | null;
  activeBranchId: string;
  activePeriodId: string;
  categories: AccFixedAssetCategory[];
  accounts: AccAccount[];
  departments: Department[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}

interface AllocationDraftRow {
  id: string;
  scope: AccAssetCostScope;
  departmentId: string;
  percent: string;
}

export const FixedAssetFormModal: React.FC<Props> = ({
  open,
  editingAsset,
  activeBranchId,
  activePeriodId,
  categories,
  accounts,
  departments,
  onClose,
  onSaved,
}) => {
  const feedback = useErpFeedback();
  const [saving, setSaving] = useState(false);
  const [suggestingTag, setSuggestingTag] = useState(false);

  const [categoryId, setCategoryId] = useState('');
  const [assetTag, setAssetTag] = useState('');
  const [title, setTitle] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [brandModel, setBrandModel] = useState('');
  const [locationText, setLocationText] = useState('');
  const [acquisitionDate, setAcquisitionDate] = useState(getTodayJalali());
  const [acquisitionCost, setAcquisitionCost] = useState(0);
  const [salvageValue, setSalvageValue] = useState(0);
  const [depreciationMethod, setDepreciationMethod] = useState<AccAssetDepreciationMethod>('straight_line');
  const [usefulLifeMonths, setUsefulLifeMonths] = useState(60);
  const [depreciationRatePercent, setDepreciationRatePercent] = useState('');
  const [assetAccountId, setAssetAccountId] = useState('');
  const [accumDepAccountId, setAccumDepAccountId] = useState('');
  const [depExpenseAccountId, setDepExpenseAccountId] = useState('');

  // Cost allocation
  const [useSplit, setUseSplit] = useState(false);
  const [costScope, setCostScope] = useState<AccAssetCostScope>('department');
  const [departmentId, setDepartmentId] = useState('');
  const [splitRows, setSplitRows] = useState<AllocationDraftRow[]>([]);

  // Optional GL acquisition voucher on creation
  const [createAcquisitionVoucher, setCreateAcquisitionVoucher] = useState(false);
  const [acquisitionVoucherDate, setAcquisitionVoucherDate] = useState(getTodayJalali());
  const [counterpartyAccountId, setCounterpartyAccountId] = useState('');
  const [notes, setNotes] = useState('');

  const postableOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const activeCategories = useMemo(
    () => categories.filter((c) => c.isActive || c.id === categoryId),
    [categories, categoryId]
  );

  const categoryOptions = useMemo(
    () =>
      activeCategories.map((c) => ({
        value: c.id,
        label: `${c.code} — ${c.title}`,
      })),
    [activeCategories]
  );

  const departmentOptions = useMemo(
    () => departments.map((d) => ({ value: d.id, label: d.name })),
    [departments]
  );

  const suggestTag = async (catId?: string) => {
    setSuggestingTag(true);
    try {
      const res = await suggestNextAssetTagApi(catId || undefined, activeBranchId);
      setAssetTag(res.assetTag);
    } catch {
      // ignore silent suggestion error
    } finally {
      setSuggestingTag(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (editingAsset) {
      setCategoryId(editingAsset.categoryId || '');
      setAssetTag(editingAsset.assetTag || editingAsset.assetCode || '');
      setTitle(editingAsset.title || '');
      setSerialNumber(editingAsset.serialNumber || '');
      setBrandModel(editingAsset.brandModel || '');
      setLocationText(editingAsset.locationText || editingAsset.location || '');
      setAcquisitionDate(editingAsset.acquisitionDate || getTodayJalali());
      setAcquisitionCost(editingAsset.acquisitionCost || 0);
      setSalvageValue(editingAsset.salvageValue || 0);
      setDepreciationMethod(
        editingAsset.depreciationMethod === 'declining_balance'
          ? 'declining_balance'
          : 'straight_line'
      );
      setUsefulLifeMonths(editingAsset.usefulLifeMonths || 60);
      setDepreciationRatePercent(
        editingAsset.depreciationRatePercent !== null &&
          editingAsset.depreciationRatePercent !== undefined
          ? String(editingAsset.depreciationRatePercent)
          : ''
      );
      setAssetAccountId(editingAsset.assetAccountId || '');
      setAccumDepAccountId(editingAsset.accumulatedDepAccountId || '');
      setDepExpenseAccountId(editingAsset.depExpenseAccountId || '');
      setCostScope(editingAsset.costScope || 'department');
      setDepartmentId(editingAsset.departmentId || departments[0]?.id || '');
      const existingAllocs = editingAsset.costAllocations || [];
      if (existingAllocs.length > 0) {
        setUseSplit(true);
        setSplitRows(
          existingAllocs.map((a, idx) => ({
            id: `row_${idx}_${Date.now()}`,
            scope: a.scope,
            departmentId: a.departmentId || departments[0]?.id || '',
            percent: String(a.percent),
          }))
        );
      } else {
        setUseSplit(false);
        setSplitRows([]);
      }
      setCreateAcquisitionVoucher(false);
      setCounterpartyAccountId('');
      setNotes(editingAsset.notes || '');
    } else {
      const firstCat = categories.find((c) => c.isActive) || categories[0];
      const defAsset =
        firstCat?.defaultAssetAccountId ||
        accounts.find((a) => a.isPostable && a.code === '2101')?.id ||
        accounts.find((a) => a.isPostable && a.code.startsWith('21'))?.id ||
        '';
      const defAccum =
        firstCat?.defaultAccumDepAccountId ||
        accounts.find((a) => a.isPostable && a.code === '2201')?.id ||
        accounts.find((a) => a.isPostable && a.code.startsWith('22'))?.id ||
        '';
      const defExp =
        firstCat?.defaultDepExpenseAccountId ||
        accounts.find((a) => a.isPostable && a.code === '7302')?.id ||
        accounts.find((a) => a.isPostable && a.category === 'expense')?.id ||
        '';
      const defCounterparty =
        accounts.find((a) => a.isPostable && a.code.startsWith('1102'))?.id ||
        accounts.find((a) => a.isPostable && a.code.startsWith('1101'))?.id ||
        '';

      setCategoryId(firstCat?.id || '');
      setTitle('');
      setSerialNumber('');
      setBrandModel('');
      setLocationText('');
      const today = getTodayJalali();
      setAcquisitionDate(today);
      setAcquisitionVoucherDate(today);
      setAcquisitionCost(0);
      setSalvageValue(0);
      setDepreciationMethod(firstCat?.defaultMethod || 'straight_line');
      setUsefulLifeMonths(firstCat?.defaultUsefulLifeMonths || 60);
      setDepreciationRatePercent(
        firstCat?.defaultRatePercent ? String(firstCat.defaultRatePercent) : '20'
      );
      setAssetAccountId(defAsset);
      setAccumDepAccountId(defAccum);
      setDepExpenseAccountId(defExp);
      setUseSplit(false);
      setCostScope(departments.length > 0 ? 'department' : 'shared_production');
      setDepartmentId(departments[0]?.id || '');
      setSplitRows([
        {
          id: 'r1',
          scope: departments.length > 0 ? 'department' : 'shared_production',
          departmentId: departments[0]?.id || '',
          percent: '60',
        },
        {
          id: 'r2',
          scope: 'administrative',
          departmentId: '',
          percent: '40',
        },
      ]);
      setCreateAcquisitionVoucher(false);
      setCounterpartyAccountId(defCounterparty);
      setNotes('');
      void suggestTag(firstCat?.id);
    }
  }, [open, editingAsset, categories, accounts, departments, activeBranchId]);

  const handleCategoryChange = (nextCatId: string) => {
    setCategoryId(nextCatId);
    const cat = categories.find((c) => c.id === nextCatId);
    if (cat) {
      setDepreciationMethod(cat.defaultMethod);
      setUsefulLifeMonths(cat.defaultUsefulLifeMonths);
      setDepreciationRatePercent(
        cat.defaultRatePercent !== null && cat.defaultRatePercent !== undefined
          ? String(cat.defaultRatePercent)
          : ''
      );
      if (cat.defaultAssetAccountId) setAssetAccountId(cat.defaultAssetAccountId);
      if (cat.defaultAccumDepAccountId) setAccumDepAccountId(cat.defaultAccumDepAccountId);
      if (cat.defaultDepExpenseAccountId) setDepExpenseAccountId(cat.defaultDepExpenseAccountId);
    }
    if (!editingAsset) {
      void suggestTag(nextCatId);
    }
  };

  const splitPercentTotal = useMemo(
    () => splitRows.reduce((s, r) => s + (Number(r.percent) || 0), 0),
    [splitRows]
  );

  // Live preview of depreciable base, NBV, and monthly depreciation
  const previewCalc = useMemo(() => {
    const depreciableBase = Math.max(0, acquisitionCost - salvageValue);
    const accum = editingAsset?.accumulatedDepreciation || 0;
    const nbv = Math.max(0, acquisitionCost - accum);
    const previewAsset: AccFixedAsset = {
      id: editingAsset?.id || 'preview',
      branchId: activeBranchId,
      assetCode: assetTag || 'PREVIEW',
      assetTag: assetTag || 'PREVIEW',
      title: title || 'پیش‌نمایش',
      category: '',
      acquisitionDate,
      acquisitionCost,
      salvageValue,
      usefulLifeMonths: Math.max(1, usefulLifeMonths || 1),
      depreciationMethod,
      depreciationRatePercent: depreciationRatePercent.trim()
        ? Number(depreciationRatePercent)
        : null,
      costScope,
      status: editingAsset?.status || 'active',
      accumulatedDepreciation: accum,
      createdAt: '',
      updatedAt: '',
    };
    const dep = computeAssetMonthlyDepreciation(
      previewAsset,
      inferCurrentJalaliYear(activePeriodId),
      inferCurrentJalaliMonth(),
      accum
    );
    return { depreciableBase, nbv, monthly: dep.monthlyAmount, skipReason: dep.skipReason };
  }, [
    acquisitionCost,
    salvageValue,
    acquisitionDate,
    usefulLifeMonths,
    depreciationMethod,
    depreciationRatePercent,
    costScope,
    editingAsset,
    activeBranchId,
    activePeriodId,
    assetTag,
    title,
  ]);

  const addSplitRow = () => {
    setSplitRows((prev) => [
      ...prev,
      {
        id: `r_${Date.now()}_${Math.random()}`,
        scope: 'department',
        departmentId: departments[0]?.id || '',
        percent: '0',
      },
    ]);
  };

  const handleSave = async () => {
    if (!title.trim()) {
      feedback.warning('عنوان دارایی ثابت الزامی است.');
      return;
    }
    if (!acquisitionDate.trim() || !/^\d{4}\/\d{2}\/\d{2}$/.test(acquisitionDate.trim())) {
      feedback.warning('تاریخ خرید شمسی (YYYY/MM/DD) الزامی است.');
      return;
    }
    if (acquisitionCost <= 0) {
      feedback.warning('بهای تمام‌شده (قیمت خرید) باید بزرگ‌تر از صفر باشد.');
      return;
    }
    if (salvageValue >= acquisitionCost) {
      feedback.warning('ارزش اسقاط باید کمتر از بهای تمام‌شده باشد.');
      return;
    }
    if (!assetAccountId || !accumDepAccountId || !depExpenseAccountId) {
      feedback.warning('تعیین هر سه حساب دارایی، استهلاک انباشته و هزینه استهلاک الزامی است.');
      return;
    }

    let costAllocations: AccAssetCostAllocation[] = [];
    if (useSplit) {
      if (Math.abs(splitPercentTotal - 100) > 0.01) {
        feedback.warning('مجموع درصد تسهیم مرکز هزینه باید دقیقاً برابر ۱۰۰٪ باشد.');
        return;
      }
      costAllocations = splitRows.map((r) => {
        const depObj =
          r.scope === 'department' ? departments.find((d) => d.id === r.departmentId) : undefined;
        return {
          scope: r.scope,
          departmentId: r.scope === 'department' ? r.departmentId || null : null,
          departmentName: depObj?.name || null,
          percent: Number(r.percent) || 0,
        };
      });
      if (costAllocations.some((a) => a.scope === 'department' && !a.departmentId)) {
        feedback.warning('برای ردیف‌های تسهیم دپارتمانی، انتخاب دپارتمان الزامی است.');
        return;
      }
    } else if (costScope === 'department' && !departmentId) {
      feedback.warning('انتخاب دپارتمان تخصیص هزینه الزامی است.');
      return;
    }

    if (!editingAsset && createAcquisitionVoucher && !counterpartyAccountId) {
      feedback.warning('برای صدور سند حسابداری خرید، انتخاب حساب طرف مقابل الزامی است.');
      return;
    }

    const selectedCat = categories.find((c) => c.id === categoryId);

    setSaving(true);
    try {
      const res = await saveFixedAssetApi(
        {
          id: editingAsset?.id,
          assetTag: assetTag.trim().toUpperCase() || undefined,
          assetCode: assetTag.trim().toUpperCase() || undefined,
          title: title.trim(),
          categoryId: categoryId || null,
          category: selectedCat?.title || editingAsset?.category || 'عمومی',
          serialNumber: serialNumber.trim() || null,
          brandModel: brandModel.trim() || null,
          locationText: locationText.trim() || null,
          acquisitionDate: acquisitionDate.trim(),
          acquisitionCost,
          salvageValue,
          usefulLifeMonths: Math.max(1, Math.round(usefulLifeMonths || 1)),
          depreciationMethod,
          depreciationRatePercent: depreciationRatePercent.trim()
            ? Number(depreciationRatePercent)
            : null,
          assetAccountId,
          accumulatedDepAccountId: accumDepAccountId,
          depExpenseAccountId,
          costScope: useSplit ? costAllocations[0].scope : costScope,
          departmentId: useSplit
            ? costAllocations[0].departmentId
            : costScope === 'department'
              ? departmentId
              : null,
          costAllocations,
          notes: notes.trim() || null,
          createAcquisitionVoucher: !editingAsset && createAcquisitionVoucher,
          periodId: activePeriodId,
          acquisitionVoucherDate: acquisitionVoucherDate.trim(),
          counterpartyAccountId: counterpartyAccountId || undefined,
        },
        activeBranchId
      );
      feedback.success(
        res.acquisitionVoucherNo
          ? `دارایی ثابت ذخیره شد و سند خرید شماره ${toPersianDigits(res.acquisitionVoucherNo)} صادر گردید.`
          : editingAsset
            ? 'اطلاعات دارایی ثابت بروزرسانی شد.'
            : 'دارایی ثابت جدید با موفقیت ثبت شد.'
      );
      await onSaved();
      onClose();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره دارایی ثابت');
    } finally {
      setSaving(false);
    }
  };

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title={editingAsset ? 'ویرایش دارایی ثابت' : 'ثبت دارایی ثابت جدید'}
      subtitle="مبنای شروع استهلاک: تاریخ خرید (acquisition_date) — استاندارد حسابداری شماره ۱۱ و ماده ۱۴۹"
      icon={<Building2 className="w-5 h-5" />}
      maxWidth="2xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <div className="text-[11px] text-slate-400 flex items-center gap-3">
            <span>
              مبنای استهلاک‌پذیر:{' '}
              <strong className="text-white font-mono" dir="ltr">
                {formatWithCommas(previewCalc.depreciableBase)}
              </strong>{' '}
              ریال
            </span>
            <span>
              برآورد استهلاک ماه جاری:{' '}
              <strong className="text-emerald-300 font-mono" dir="ltr">
                {formatWithCommas(previewCalc.monthly)}
              </strong>{' '}
              ریال
            </span>
          </div>
          <div className="flex items-center gap-2">
            <ErpButton variant="secondary" size="sm" onClick={onClose}>
              انصراف
            </ErpButton>
            <ErpButton variant="primary" size="sm" onClick={handleSave} disabled={saving}>
              {saving ? 'در حال ذخیره...' : editingAsset ? 'ذخیره تغییرات' : 'ثبت دارایی ثابت'}
            </ErpButton>
          </div>
        </div>
      }
    >
      <div className="space-y-5 text-xs">
        {/* Identity & Tag */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div>
            <label className="block font-bold text-slate-300 mb-1">طبقه دارایی (ماده ۱۴۹)</label>
            <SearchableSelect
              options={categoryOptions}
              value={categoryId}
              onChange={(v) => handleCategoryChange(v)}
              placeholder="انتخاب طبقه..."
            />
          </div>

          <div>
            <label className="block font-bold text-slate-300 mb-1">
              کد پلاک یکتا (قابل ویرایش دستی)
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                dir="ltr"
                value={assetTag}
                onChange={(e) => setAssetTag(e.target.value.toUpperCase())}
                placeholder="B1-MCH-0001"
                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sky-300 font-mono font-bold focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void suggestTag(categoryId)}
                disabled={suggestingTag}
                title="پیشنهاد خودکار پلاک"
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${suggestingTag ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="sm:col-span-2 lg:col-span-1">
            <label className="block font-bold text-slate-300 mb-1">عنوان دارایی ثابت *</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: فر کانوکشن ۶ طبقه"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-300 mb-1">برند / مدل</label>
            <input
              type="text"
              value={brandModel}
              onChange={(e) => setBrandModel(e.target.value)}
              placeholder="اختیاری"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-300 mb-1">شماره سریال / فنی</label>
            <input
              type="text"
              dir="ltr"
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
              placeholder="اختیاری"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-300 mb-1">محل استقرار فیزیکی</label>
            <input
              type="text"
              value={locationText}
              onChange={(e) => setLocationText(e.target.value)}
              placeholder="مثال: سالن تولید طبقه همکف"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Financial & Depreciation Parameters */}
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="text-xs font-black text-emerald-300">
            مشخصات مالی و استهلاک (یکپارچه — شروع دقیقاً از تاریخ خرید)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block font-bold text-slate-300 mb-1">تاریخ خرید (مبنای شروع استهلاک) *</label>
              <ShamsiDatePicker value={acquisitionDate} onChange={setAcquisitionDate} />
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">بهای تمام‌شده / قیمت خرید (ریال) *</label>
              <RialInput
                value={acquisitionCost}
                onValueChange={setAcquisitionCost}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">ارزش اسقاط (ریال)</label>
              <RialInput
                value={salvageValue}
                onValueChange={setSalvageValue}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">روش استهلاک</label>
              <select
                value={depreciationMethod}
                onChange={(e) => setDepreciationMethod(e.target.value as AccAssetDepreciationMethod)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
              >
                <option value="straight_line">خط مستقیم (ماده ۱۴۹)</option>
                <option value="declining_balance">نزولی (درصدی)</option>
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">عمر مفید (ماه)</label>
              <input
                type="number"
                dir="ltr"
                min={1}
                value={usefulLifeMonths}
                onChange={(e) => setUsefulLifeMonths(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">
                نرخ استهلاک سالانه (٪)
                {depreciationMethod === 'declining_balance' && (
                  <span className="text-amber-300 mr-1">(اختیاری در نزولی)</span>
                )}
              </label>
              <input
                type="number"
                dir="ltr"
                step="0.01"
                min={0.01}
                max={100}
                value={depreciationRatePercent}
                onChange={(e) => setDepreciationRatePercent(e.target.value)}
                placeholder="20"
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="bg-slate-900/70 rounded-xl p-2.5 border border-slate-800">
              <div className="text-[11px] text-slate-400">مبنای استهلاک‌پذیر</div>
              <div className="font-mono font-bold text-slate-100 mt-0.5" dir="ltr">
                {formatWithCommas(previewCalc.depreciableBase)}
              </div>
            </div>
            <div className="bg-slate-900/70 rounded-xl p-2.5 border border-slate-800">
              <div className="text-[11px] text-slate-400">ارزش دفتری خالص (NBV)</div>
              <div className="font-mono font-bold text-sky-300 mt-0.5" dir="ltr">
                {formatWithCommas(previewCalc.nbv)}
              </div>
            </div>
            <div className="bg-slate-900/70 rounded-xl p-2.5 border border-slate-800">
              <div className="text-[11px] text-slate-400">برآورد استهلاک ماه جاری</div>
              <div className="font-mono font-bold text-emerald-300 mt-0.5" dir="ltr">
                {formatWithCommas(previewCalc.monthly)}
              </div>
              {previewCalc.skipReason && (
                <div className="text-[10px] text-amber-300 mt-0.5">{previewCalc.skipReason}</div>
              )}
            </div>
          </div>
        </div>

        {/* Cost Allocation (COGS / Admin) */}
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-black text-sky-300">
              تخصیص هزینه استهلاک (برای محاسبه دقیق بهای تمام‌شده COGS)
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useSplit}
                onChange={(e) => setUseSplit(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-emerald-500"
              />
              <span>تسهیم درصدی بین چند بخش (جمع ۱۰۰٪)</span>
            </label>
          </div>

          {!useSplit ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-300 mb-1">مرکز هزینه اصلی</label>
                <select
                  value={costScope}
                  onChange={(e) => setCostScope(e.target.value as AccAssetCostScope)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="department">دپارتمان مشخص (تولیدی / فروش)</option>
                  <option value="shared_production">تولیدی مشترک</option>
                  <option value="administrative">بخش اداری</option>
                </select>
              </div>
              {costScope === 'department' && (
                <div>
                  <label className="block font-bold text-slate-300 mb-1">انتخاب دپارتمان *</label>
                  <SearchableSelect
                    options={departmentOptions}
                    value={departmentId}
                    onChange={(v) => setDepartmentId(v)}
                    placeholder="انتخاب دپارتمان..."
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {splitRows.map((row, idx) => (
                <div
                  key={row.id}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-slate-900/60 p-2 rounded-xl border border-slate-800"
                >
                  <div className="sm:col-span-4">
                    <select
                      value={row.scope}
                      onChange={(e) =>
                        setSplitRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id
                              ? { ...r, scope: e.target.value as AccAssetCostScope }
                              : r
                          )
                        )
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                    >
                      <option value="department">دپارتمان</option>
                      <option value="shared_production">تولیدی مشترک</option>
                      <option value="administrative">اداری</option>
                    </select>
                  </div>
                  <div className="sm:col-span-5">
                    {row.scope === 'department' ? (
                      <SearchableSelect
                        options={departmentOptions}
                        value={row.departmentId}
                        onChange={(v) =>
                          setSplitRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, departmentId: v } : r))
                          )
                        }
                        placeholder="انتخاب دپارتمان..."
                      />
                    ) : (
                      <div className="text-[11px] text-slate-400 px-2">
                        {row.scope === 'shared_production' ? 'سربار تولیدی مشترک' : 'هزینه اداری'}
                      </div>
                    )}
                  </div>
                  <div className="sm:col-span-2 flex items-center gap-1">
                    <input
                      type="number"
                      dir="ltr"
                      min={0}
                      max={100}
                      step="0.01"
                      value={row.percent}
                      onChange={(e) =>
                        setSplitRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, percent: e.target.value } : r))
                        )
                      }
                      className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white font-mono text-xs"
                    />
                    <span className="text-slate-400">%</span>
                  </div>
                  <div className="sm:col-span-1 text-left">
                    {splitRows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSplitRows((prev) => prev.filter((r) => r.id !== row.id))}
                        className="p-1.5 rounded-lg bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                        title={`حذف ردیف ${idx + 1}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={addSplitRow}
                >
                  افزودن ردیف تسهیم
                </ErpButton>
                <span
                  className={`text-xs font-bold ${
                    Math.abs(splitPercentTotal - 100) <= 0.01
                      ? 'text-emerald-300'
                      : 'text-rose-300'
                  }`}
                >
                  جمع درصدها: {toPersianDigits(Math.round(splitPercentTotal * 100) / 100)}٪
                </span>
              </div>
            </div>
          )}
        </div>

        {/* COA Account Mapping */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          <div>
            <label className="block font-bold text-slate-300 mb-1">حساب معین دارایی ثابت *</label>
            <SearchableSelect
              options={postableOptions}
              value={assetAccountId}
              onChange={(v) => setAssetAccountId(v)}
              placeholder="انتخاب حساب دارایی..."
            />
          </div>
          <div>
            <label className="block font-bold text-slate-300 mb-1">حساب استهلاک انباشته *</label>
            <SearchableSelect
              options={postableOptions}
              value={accumDepAccountId}
              onChange={(v) => setAccumDepAccountId(v)}
              placeholder="انتخاب حساب انباشته..."
            />
          </div>
          <div>
            <label className="block font-bold text-slate-300 mb-1">حساب هزینه استهلاک *</label>
            <SearchableSelect
              options={postableOptions}
              value={depExpenseAccountId}
              onChange={(v) => setDepExpenseAccountId(v)}
              placeholder="انتخاب حساب هزینه..."
            />
          </div>
        </div>

        {/* Optional Acquisition GL Voucher on Creation */}
        {!editingAsset && (
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
            <label className="flex items-center gap-2 font-bold text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={createAcquisitionVoucher}
                onChange={(e) => setCreateAcquisitionVoucher(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-emerald-500"
              />
              <Sparkles className="w-4 h-4 text-amber-300" />
              <span>صدور خودکار سند حسابداری خرید در دفترکل (بدهکار: دارایی / بستانکار: طرف مقابل)</span>
            </label>
            {createAcquisitionVoucher && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">تاریخ سند خرید</label>
                  <ShamsiDatePicker
                    value={acquisitionVoucherDate}
                    onChange={setAcquisitionVoucherDate}
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    حساب طرف مقابل (بانک / صندوق / حساب پرداختنی) *
                  </label>
                  <SearchableSelect
                    options={postableOptions}
                    value={counterpartyAccountId}
                    onChange={(v) => setCounterpartyAccountId(v)}
                    placeholder="انتخاب حساب طرف مقابل..."
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Notes */}
        <div>
          <label className="block font-bold text-slate-300 mb-1">توضیحات</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="توضیحات فنی یا حسابداری دارایی..."
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none resize-none"
          />
        </div>
      </div>
    </UnifiedModal>
  );
};
