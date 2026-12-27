/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fixed Assets Register List Tab with normalized Persian search,
 * SearchableSelect filters, QR label trigger, and quick lifecycle actions.
 */

import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Edit2,
  Eye,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  Search,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  AccAssetCostScope,
  AccAssetStatus,
  AccFixedAsset,
  AccFixedAssetCategory,
} from '../../../shared/accounting';
import type { Department } from '../../../types';
import {
  formatWithCommas,
  matchPersianString,
  toPersianDigits,
} from '../../../utils/persianUtils';
import SearchableSelect from '../../SearchableSelect';
import { ErpButton } from '../../ui/UnifiedErpUi';
import type { AssetLifecycleActionType } from './FixedAssetLifecycleModals';
import {
  formatAllocationsSummary,
  getMethodLabel,
  getStatusBadgeClass,
  getStatusLabel,
} from './fixedAssetUiUtils';

interface Props {
  assets: AccFixedAsset[];
  categories: AccFixedAssetCategory[];
  departments: Department[];
  canApprove: boolean;
  onCreate: () => void;
  onEdit: (asset: AccFixedAsset) => void;
  onViewCard: (asset: AccFixedAsset) => void;
  onShowQr: (asset: AccFixedAsset) => void;
  onLifecycleAction: (action: AssetLifecycleActionType, asset: AccFixedAsset) => void;
}

export const FixedAssetsListTab: React.FC<Props> = ({
  assets,
  categories,
  departments,
  canApprove,
  onCreate,
  onEdit,
  onViewCard,
  onShowQr,
  onLifecycleAction,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');

  const categoryOptions = useMemo(
    () => [
      { value: '', label: 'همه طبقات' },
      ...categories.map((c) => ({ value: c.id, label: `${c.code} — ${c.title}` })),
    ],
    [categories]
  );

  const statusOptions = useMemo(
    () => [
      { value: '', label: 'همه وضعیت‌ها' },
      ...(['active', 'paused', 'fully_depreciated', 'disposed', 'scrapped', 'under_review'] as AccAssetStatus[]).map(
        (s) => ({ value: s, label: getStatusLabel(s) })
      ),
    ],
    []
  );

  const scopeOptions = useMemo(
    () => [
      { value: '', label: 'همه مراکز هزینه' },
      { value: 'department' as AccAssetCostScope, label: 'دپارتمان مشخص' },
      { value: 'shared_production' as AccAssetCostScope, label: 'تولیدی مشترک' },
      { value: 'administrative' as AccAssetCostScope, label: 'بخش اداری' },
    ],
    []
  );

  const departmentOptions = useMemo(
    () => [
      { value: '', label: 'همه دپارتمان‌ها' },
      ...departments.map((d) => ({ value: d.id, label: d.name })),
    ],
    [departments]
  );

  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (categoryFilter && a.categoryId !== categoryFilter) return false;
      if (statusFilter && a.status !== statusFilter) return false;
      if (scopeFilter && a.costScope !== scopeFilter) return false;
      if (departmentFilter) {
        const matchesPrimary = a.departmentId === departmentFilter;
        const matchesSplit = (a.costAllocations || []).some(
          (al) => al.departmentId === departmentFilter
        );
        if (!matchesPrimary && !matchesSplit) return false;
      }
      if (search.trim()) {
        const haystack = [
          a.assetTag || '',
          a.assetCode || '',
          a.title,
          a.category,
          a.serialNumber || '',
          a.brandModel || '',
          a.locationText || a.location || '',
        ].join(' ');
        if (!matchPersianString(haystack, search)) return false;
      }
      return true;
    });
  }, [assets, categoryFilter, statusFilter, scopeFilter, departmentFilter, search]);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جستجو بر اساس پلاک، نام دارایی، سریال یا محل..."
            className="w-full pr-9 pl-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400">
            نمایش {toPersianDigits(filteredAssets.length)} از {toPersianDigits(assets.length)} قلم
          </span>
          {canApprove && (
            <ErpButton
              variant="primary"
              size="sm"
              icon={<Plus className="w-4 h-4" />}
              onClick={onCreate}
            >
              ثبت دارایی جدید
            </ErpButton>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 bg-slate-950/50 border border-slate-800 rounded-2xl p-3">
        <SearchableSelect
          options={categoryOptions}
          value={categoryFilter}
          onChange={(v) => setCategoryFilter(v)}
          placeholder="طبقه دارایی..."
        />
        <SearchableSelect
          options={statusOptions}
          value={statusFilter}
          onChange={(v) => setStatusFilter(v)}
          placeholder="وضعیت..."
        />
        <SearchableSelect
          options={scopeOptions}
          value={scopeFilter}
          onChange={(v) => setScopeFilter(v)}
          placeholder="محدوده مرکز هزینه..."
        />
        <SearchableSelect
          options={departmentOptions}
          value={departmentFilter}
          onChange={(v) => setDepartmentFilter(v)}
          placeholder="دپارتمان..."
        />
      </div>

      {/* Data Table */}
      <div className="overflow-x-auto bg-slate-950/60 border border-slate-800 rounded-2xl">
        <table className="w-full text-xs text-right border-collapse">
          <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="p-3">کد پلاک</th>
              <th className="p-3">عنوان دارایی</th>
              <th className="p-3">طبقه</th>
              <th className="p-3">تاریخ خرید</th>
              <th className="p-3">روش</th>
              <th className="p-3">تخصیص هزینه</th>
              <th className="p-3">بهای تمام‌شده</th>
              <th className="p-3">انباشته</th>
              <th className="p-3">ارزش دفتری (NBV)</th>
              <th className="p-3">وضعیت</th>
              <th className="p-3 text-center">عملیات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {filteredAssets.length === 0 ? (
              <tr>
                <td colSpan={11} className="p-10 text-center text-slate-500">
                  {assets.length === 0
                    ? 'هنوز دارایی ثابتی در این شعبه ثبت نشده است.'
                    : 'هیچ دارایی ثابتی با فیلترهای انتخابی مطابقت ندارد.'}
                </td>
              </tr>
            ) : (
              filteredAssets.map((a) => {
                const nbv = Math.max(0, a.acquisitionCost - a.accumulatedDepreciation);
                const isClosed = a.status === 'disposed' || a.status === 'scrapped';
                const isPaused = a.isDepreciationPaused || a.status === 'paused';
                return (
                  <tr key={a.id} className="hover:bg-slate-900/50 transition-colors">
                    <td className="p-3 font-mono font-black text-sky-300 whitespace-nowrap" dir="ltr">
                      {a.assetTag || a.assetCode}
                    </td>
                    <td className="p-3">
                      <div className="font-bold text-slate-100">{a.title}</div>
                      {(a.brandModel || a.serialNumber) && (
                        <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[190px]">
                          {[a.brandModel, a.serialNumber].filter(Boolean).join(' • ')}
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-slate-300 whitespace-nowrap">{a.category}</td>
                    <td className="p-3 font-mono text-slate-300 whitespace-nowrap" dir="ltr">
                      {toPersianDigits(a.acquisitionDate)}
                    </td>
                    <td className="p-3 text-slate-400 whitespace-nowrap">
                      {getMethodLabel(a.depreciationMethod)}
                    </td>
                    <td className="p-3 text-slate-300 max-w-[180px] truncate" title={formatAllocationsSummary(a, departments)}>
                      {formatAllocationsSummary(a, departments)}
                    </td>
                    <td className="p-3 font-mono tabular-nums text-slate-100 whitespace-nowrap" dir="ltr">
                      {formatWithCommas(a.acquisitionCost)}
                    </td>
                    <td className="p-3 font-mono tabular-nums text-amber-300 whitespace-nowrap" dir="ltr">
                      {formatWithCommas(a.accumulatedDepreciation)}
                    </td>
                    <td className="p-3 font-mono tabular-nums text-emerald-300 font-bold whitespace-nowrap" dir="ltr">
                      {formatWithCommas(nbv)}
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${getStatusBadgeClass(a.status)}`}>
                        {getStatusLabel(a.status)}
                      </span>
                    </td>
                    <td className="p-3">
                      <div className="flex items-center justify-center gap-1 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onViewCard(a)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 cursor-pointer"
                          title="کارت جامع دارایی"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onShowQr(a)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          title="برچسب QR پلاک"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                        </button>
                        {canApprove && !isClosed && (
                          <>
                            <button
                              type="button"
                              onClick={() => onEdit(a)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                              title="ویرایش دارایی"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onLifecycleAction('improvement', a)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-emerald-900/60 text-emerald-300 cursor-pointer"
                              title="اضافات و بهسازی"
                            >
                              <Wrench className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onLifecycleAction('transfer', a)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-sky-900/60 text-sky-300 cursor-pointer"
                              title="انتقال بخش / محل"
                            >
                              <ArrowRightLeft className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onLifecycleAction('pause', a)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-amber-900/60 text-amber-300 cursor-pointer"
                              title={isPaused ? 'ازسرگیری استهلاک' : 'توقف استهلاک'}
                            >
                              {isPaused ? (
                                <PlayCircle className="w-3.5 h-3.5" />
                              ) : (
                                <PauseCircle className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onLifecycleAction('dispose', a)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/60 text-rose-300 cursor-pointer"
                              title="واگذاری / اسقاط"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
