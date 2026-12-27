/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared formatting, label, and helper utilities for the Fixed Assets & Depreciation module.
 */

import {
  ACC_ASSET_COST_SCOPE_LABELS_FA,
  ACC_ASSET_METHOD_LABELS_FA,
  ACC_ASSET_STATUS_LABELS_FA,
  type AccAssetCostAllocation,
  type AccAssetCostScope,
  type AccAssetDepreciationMethod,
  type AccAssetStatus,
  type AccFixedAsset,
} from '../../../shared/accounting';
import type { Department } from '../../../types';
import { getTodayJalali, toPersianDigits } from '../../../utils/persianUtils';

export const PERSIAN_MONTHS = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
] as const;

export function getStatusBadgeClass(status: AccAssetStatus): string {
  switch (status) {
    case 'active':
      return 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
    case 'paused':
      return 'bg-amber-500/15 text-amber-300 border border-amber-500/30';
    case 'fully_depreciated':
      return 'bg-sky-500/15 text-sky-300 border border-sky-500/30';
    case 'disposed':
      return 'bg-slate-600/25 text-slate-300 border border-slate-500/40';
    case 'scrapped':
      return 'bg-rose-500/15 text-rose-300 border border-rose-500/30';
    case 'under_review':
    default:
      return 'bg-violet-500/15 text-violet-300 border border-violet-500/30';
  }
}

export function getStatusLabel(status: AccAssetStatus): string {
  return ACC_ASSET_STATUS_LABELS_FA[status] || status;
}

export function getMethodLabel(method: AccFixedAsset['depreciationMethod'] | string): string {
  if (method === 'straight_line' || method === 'declining_balance') {
    return ACC_ASSET_METHOD_LABELS_FA[method as AccAssetDepreciationMethod];
  }
  return 'نامشخص';
}

export function formatScopeLabel(
  scope: AccAssetCostScope,
  departmentId: string | null | undefined,
  departments: Department[]
): string {
  if (scope === 'shared_production') return ACC_ASSET_COST_SCOPE_LABELS_FA.shared_production;
  if (scope === 'administrative') return ACC_ASSET_COST_SCOPE_LABELS_FA.administrative;
  if (departmentId) {
    const dep = departments.find((d) => d.id === departmentId);
    return dep ? `دپارتمان: ${dep.name}` : `دپارتمان: ${departmentId}`;
  }
  return ACC_ASSET_COST_SCOPE_LABELS_FA.department;
}

export function formatCostCenterKeyLabel(
  costCenter: string,
  scope: AccAssetCostScope,
  departmentId: string | null | undefined,
  departments: Department[]
): string {
  if (costCenter === 'shared_production' || scope === 'shared_production') {
    return 'تولیدی مشترک';
  }
  if (costCenter === 'administrative' || scope === 'administrative') {
    return 'بخش اداری';
  }
  const cleanId =
    departmentId || (costCenter.startsWith('dept:') ? costCenter.slice(5) : costCenter);
  const dep = departments.find((d) => d.id === cleanId);
  return dep ? `دپارتمان: ${dep.name}` : cleanId ? `دپارتمان: ${cleanId}` : 'دپارتمان';
}

export function formatAllocationsSummary(
  asset: Pick<AccFixedAsset, 'costScope' | 'departmentId' | 'costAllocations'>,
  departments: Department[]
): string {
  const allocs: AccAssetCostAllocation[] = Array.isArray(asset.costAllocations)
    ? asset.costAllocations
    : [];
  if (allocs.length > 0) {
    return allocs
      .map((a) => {
        const lbl =
          a.scope === 'shared_production'
            ? 'تولیدی مشترک'
            : a.scope === 'administrative'
              ? 'اداری'
              : a.departmentName ||
                departments.find((d) => d.id === a.departmentId)?.name ||
                a.departmentId ||
                'دپارتمان';
        return `${lbl} (${toPersianDigits(a.percent)}٪)`;
      })
      .join(' + ');
  }
  return formatScopeLabel(asset.costScope, asset.departmentId, departments);
}

export function inferCurrentJalaliYear(periodId?: string): number {
  const m = String(periodId || '').match(/(1[34]\d{2})/);
  if (m) return Number(m[1]);
  const tm = getTodayJalali().match(/^(\d{4})\//);
  return tm ? Number(tm[1]) : 1405;
}

export function inferCurrentJalaliMonth(): number {
  const tm = getTodayJalali().match(/^\d{4}\/(\d{2})\//);
  const n = tm ? Number(tm[1]) : 1;
  return n >= 1 && n <= 12 ? n : 1;
}

export function buildJalaliDateForYearMonth(year: number, month: number, day = 29): string {
  const safeDay = month <= 6 ? Math.min(31, day) : month <= 11 ? Math.min(30, day) : Math.min(29, day);
  return `${year}/${String(month).padStart(2, '0')}/${String(safeDay).padStart(2, '0')}`;
}
