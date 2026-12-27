/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Article 149 Fixed Asset Categories Management Tab.
 */

import React, { useMemo, useState } from 'react';
import { Edit2, FolderTree, Plus, Sparkles } from 'lucide-react';
import type {
  AccAccount,
  AccAssetDepreciationMethod,
  AccFixedAssetCategory,
} from '../../../shared/accounting';
import {
  saveFixedAssetCategoryApi,
  seedDefaultFixedAssetCategoriesApi,
} from '../../../services/accountingService';
import { toPersianDigits } from '../../../utils/persianUtils';
import SearchableSelect from '../../SearchableSelect';
import { ErpButton, UnifiedModal } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';
import { getMethodLabel } from './fixedAssetUiUtils';

interface Props {
  activeBranchId: string;
  categories: AccFixedAssetCategory[];
  accounts: AccAccount[];
  canApprove: boolean;
  onRefresh: () => Promise<void>;
}

export const FixedAssetCategoriesTab: React.FC<Props> = ({
  activeBranchId,
  categories,
  accounts,
  canApprove,
  onRefresh,
}) => {
  const feedback = useErpFeedback();
  const [seeding, setSeeding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [defaultMethod, setDefaultMethod] = useState<AccAssetDepreciationMethod>('straight_line');
  const [defaultLifeMonths, setDefaultLifeMonths] = useState(60);
  const [defaultRatePercent, setDefaultRatePercent] = useState('');
  const [defaultAssetAccountId, setDefaultAssetAccountId] = useState('');
  const [defaultAccumDepAccountId, setDefaultAccumDepAccountId] = useState('');
  const [defaultDepExpenseAccountId, setDefaultDepExpenseAccountId] = useState('');
  const [isActive, setIsActive] = useState(true);

  const postableOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const accountTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of accounts) map.set(a.id, `${a.code} — ${a.title}`);
    return map;
  }, [accounts]);

  const openCreate = () => {
    setEditingId(null);
    setCode('');
    setTitle('');
    setDefaultMethod('straight_line');
    setDefaultLifeMonths(60);
    setDefaultRatePercent('20');
    setDefaultAssetAccountId(
      accounts.find((a) => a.isPostable && a.code === '2101')?.id || ''
    );
    setDefaultAccumDepAccountId(
      accounts.find((a) => a.isPostable && a.code === '2201')?.id || ''
    );
    setDefaultDepExpenseAccountId(
      accounts.find((a) => a.isPostable && a.code === '7302')?.id || ''
    );
    setIsActive(true);
    setModalOpen(true);
  };

  const openEdit = (cat: AccFixedAssetCategory) => {
    setEditingId(cat.id);
    setCode(cat.code);
    setTitle(cat.title);
    setDefaultMethod(cat.defaultMethod);
    setDefaultLifeMonths(cat.defaultUsefulLifeMonths);
    setDefaultRatePercent(
      cat.defaultRatePercent !== null && cat.defaultRatePercent !== undefined
        ? String(cat.defaultRatePercent)
        : ''
    );
    setDefaultAssetAccountId(cat.defaultAssetAccountId || '');
    setDefaultAccumDepAccountId(cat.defaultAccumDepAccountId || '');
    setDefaultDepExpenseAccountId(cat.defaultDepExpenseAccountId || '');
    setIsActive(cat.isActive);
    setModalOpen(true);
  };

  const handleSeedDefaults = async () => {
    setSeeding(true);
    try {
      const res = await seedDefaultFixedAssetCategoriesApi(activeBranchId);
      feedback.success(
        res.createdCount > 0
          ? `${toPersianDigits(res.createdCount)} طبقه پیش‌فرض ماده ۱۴۹ افزوده شد.`
          : 'همه طبقات پیش‌فرض ماده ۱۴۹ از قبل تعریف شده‌اند.'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ایجاد طبقات پیش‌فرض');
    } finally {
      setSeeding(false);
    }
  };

  const handleSave = async () => {
    if (!code.trim() || !title.trim()) {
      feedback.warning('کد کوتاه انگلیسی و عنوان فارسی طبقه الزامی است.');
      return;
    }
    setSaving(true);
    try {
      await saveFixedAssetCategoryApi(
        {
          id: editingId || undefined,
          code: code.trim().toUpperCase(),
          title: title.trim(),
          defaultMethod,
          defaultUsefulLifeMonths: Math.max(1, Number(defaultLifeMonths) || 60),
          defaultRatePercent: defaultRatePercent.trim() ? Number(defaultRatePercent) : null,
          defaultAssetAccountId: defaultAssetAccountId || null,
          defaultAccumDepAccountId: defaultAccumDepAccountId || null,
          defaultDepExpenseAccountId: defaultDepExpenseAccountId || null,
          isActive,
        },
        activeBranchId
      );
      feedback.success(editingId ? 'طبقه دارایی بروزرسانی شد.' : 'طبقه دارایی جدید ثبت شد.');
      setModalOpen(false);
      await onRefresh();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره طبقه دارایی');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-sky-400" />
            طبقات دارایی ثابت (ماده ۱۴۹ قانون مالیات‌های مستقیم)
          </h3>
          <p className="text-xs text-slate-400">
            پیش‌فرض روش استهلاک، عمر مفید، نرخ سالانه و حساب‌های معین هر گروه جهت پر شدن خودکار در فرم ثبت دارایی.
          </p>
        </div>

        {canApprove && (
          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<Sparkles className="w-4 h-4" />}
              onClick={handleSeedDefaults}
              disabled={seeding}
            >
              افزودن طبقات پیش‌فرض ماده ۱۴۹
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              icon={<Plus className="w-4 h-4" />}
              onClick={openCreate}
            >
              طبقه جدید
            </ErpButton>
          </div>
        )}
      </div>

      <div className="overflow-x-auto bg-slate-950/60 border border-slate-800 rounded-2xl">
        <table className="w-full text-xs text-right border-collapse">
          <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="p-3">کد گروه</th>
              <th className="p-3">عنوان طبقه</th>
              <th className="p-3">روش پیش‌فرض</th>
              <th className="p-3">عمر مفید</th>
              <th className="p-3">نرخ سالانه</th>
              <th className="p-3">حساب دارایی</th>
              <th className="p-3">حساب انباشته</th>
              <th className="p-3">حساب هزینه استهلاک</th>
              <th className="p-3">وضعیت</th>
              {canApprove && <th className="p-3 text-center">ویرایش</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {categories.length === 0 ? (
              <tr>
                <td colSpan={canApprove ? 10 : 9} className="p-8 text-center text-slate-500">
                  هنوز طبقه‌ای تعریف نشده است. روی دکمه «افزودن طبقات پیش‌فرض ماده ۱۴۹» کلیک کنید.
                </td>
              </tr>
            ) : (
              categories.map((cat) => (
                <tr key={cat.id} className="hover:bg-slate-900/50">
                  <td className="p-3 font-mono font-black text-sky-300" dir="ltr">
                    {cat.code}
                  </td>
                  <td className="p-3 font-bold text-slate-100">{cat.title}</td>
                  <td className="p-3 text-slate-300">{getMethodLabel(cat.defaultMethod)}</td>
                  <td className="p-3 tabular-nums text-slate-200">
                    {toPersianDigits(cat.defaultUsefulLifeMonths)} ماه
                    <span className="text-[11px] text-slate-500 mr-1">
                      ({toPersianDigits(Math.round((cat.defaultUsefulLifeMonths / 12) * 10) / 10)} سال)
                    </span>
                  </td>
                  <td className="p-3 tabular-nums text-emerald-300" dir="ltr">
                    {cat.defaultRatePercent !== null && cat.defaultRatePercent !== undefined
                      ? `${toPersianDigits(cat.defaultRatePercent)}%`
                      : '—'}
                  </td>
                  <td className="p-3 text-slate-300 truncate max-w-[160px]">
                    {cat.defaultAssetAccountId
                      ? accountTitleById.get(cat.defaultAssetAccountId) || '—'
                      : '—'}
                  </td>
                  <td className="p-3 text-slate-300 truncate max-w-[160px]">
                    {cat.defaultAccumDepAccountId
                      ? accountTitleById.get(cat.defaultAccumDepAccountId) || '—'
                      : '—'}
                  </td>
                  <td className="p-3 text-slate-300 truncate max-w-[160px]">
                    {cat.defaultDepExpenseAccountId
                      ? accountTitleById.get(cat.defaultDepExpenseAccountId) || '—'
                      : '—'}
                  </td>
                  <td className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                        cat.isActive
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-slate-700/40 text-slate-400 border border-slate-600/40'
                      }`}
                    >
                      {cat.isActive ? 'فعال' : 'غیرفعال'}
                    </span>
                  </td>
                  {canApprove && (
                    <td className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => openEdit(cat)}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer"
                        title="ویرایش طبقه"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <UnifiedModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? 'ویرایش طبقه دارایی ثابت' : 'افزودن طبقه دارایی ثابت'}
        subtitle="کد گروه در الگوی پلاک <BRANCH>-<GROUP>-<SEQ> استفاده می‌شود"
        icon={<FolderTree className="w-5 h-5" />}
        maxWidth="lg"
        footer={
          <div className="flex items-center justify-end gap-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
              انصراف
            </ErpButton>
            <ErpButton variant="primary" size="sm" onClick={handleSave} disabled={saving}>
              {saving ? 'در حال ذخیره...' : 'ذخیره طبقه'}
            </ErpButton>
          </div>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block font-bold text-slate-300 mb-1">کد گروه (لاتین کوتاه، مثال: MCH)</label>
            <input
              type="text"
              dir="ltr"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              placeholder="MCH"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-300 mb-1">عنوان طبقه (فارسی)</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="ماشین‌آلات و تجهیزات تولید"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-300 mb-1">روش پیش‌فرض استهلاک</label>
            <select
              value={defaultMethod}
              onChange={(e) => setDefaultMethod(e.target.value as AccAssetDepreciationMethod)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="straight_line">خط مستقیم (ماده ۱۴۹)</option>
              <option value="declining_balance">نزولی (درصدی)</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-bold text-slate-300 mb-1">عمر مفید (ماه)</label>
              <input
                type="number"
                dir="ltr"
                min={1}
                value={defaultLifeMonths}
                onChange={(e) => setDefaultLifeMonths(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">نرخ سالانه (٪)</label>
              <input
                type="number"
                dir="ltr"
                step="0.01"
                min={0.01}
                max={100}
                value={defaultRatePercent}
                onChange={(e) => setDefaultRatePercent(e.target.value)}
                placeholder="20"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="sm:col-span-2">
            <label className="block font-bold text-slate-300 mb-1">حساب معین پیش‌فرض دارایی ثابت</label>
            <SearchableSelect
              options={postableOptions}
              value={defaultAssetAccountId}
              onChange={(v) => setDefaultAssetAccountId(v)}
              placeholder="انتخاب حساب دارایی..."
            />
          </div>
          <div>
            <label className="block font-bold text-slate-300 mb-1">حساب پیش‌فرض استهلاک انباشته</label>
            <SearchableSelect
              options={postableOptions}
              value={defaultAccumDepAccountId}
              onChange={(v) => setDefaultAccumDepAccountId(v)}
              placeholder="انتخاب حساب انباشته..."
            />
          </div>
          <div>
            <label className="block font-bold text-slate-300 mb-1">حساب پیش‌فرض هزینه استهلاک</label>
            <SearchableSelect
              options={postableOptions}
              value={defaultDepExpenseAccountId}
              onChange={(v) => setDefaultDepExpenseAccountId(v)}
              placeholder="انتخاب حساب هزینه..."
            />
          </div>
          <label className="sm:col-span-2 flex items-center gap-2 text-slate-200 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
            />
            <span>این طبقه فعال و قابل انتخاب در ثبت دارایی جدید است</span>
          </label>
        </div>
      </UnifiedModal>
    </div>
  );
};
