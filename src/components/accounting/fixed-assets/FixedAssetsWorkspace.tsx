/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Dedicated Top-Level Fixed Assets & Depreciation Workspace (دارایی‌های ثابت و استهلاک)
 * Compliant with Iranian Accounting Standard No. 11 & Article 149 Direct Taxes Act.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calculator,
  FileBarChart2,
  FolderTree,
  RefreshCw,
} from 'lucide-react';
import {
  computeAssetMonthlyDepreciation,
  type AccAccount,
  type AccFixedAsset,
  type AccFixedAssetCategory,
} from '../../../shared/accounting';
import type { AppDatabase } from '../../../types';
import {
  fetchFixedAssetCategories,
  fetchFixedAssets,
} from '../../../services/accountingService';
import { formatWithCommas, toPersianDigits } from '../../../utils/persianUtils';
import { ErpButton, KpiStrip } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';
import { FixedAssetsListTab } from './FixedAssetsListTab';
import { FixedAssetDepreciationTab } from './FixedAssetDepreciationTab';
import { FixedAssetCategoriesTab } from './FixedAssetCategoriesTab';
import { FixedAssetReportsTab } from './FixedAssetReportsTab';
import { FixedAssetFormModal } from './FixedAssetFormModal';
import { FixedAssetCardModal } from './FixedAssetCardModal';
import { FixedAssetQrLabelModal } from './FixedAssetQrLabelModal';
import {
  FixedAssetLifecycleModals,
  type AssetLifecycleActionType,
} from './FixedAssetLifecycleModals';
import { inferCurrentJalaliMonth, inferCurrentJalaliYear } from './fixedAssetUiUtils';

type SubTabId = 'list' | 'depreciation' | 'categories' | 'reports';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  canApprove: boolean;
  refreshKey?: number;
  onRefreshAccounting: () => Promise<void>;
}

export const FixedAssetsWorkspace: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  accounts,
  canApprove,
  refreshKey,
  onRefreshAccounting,
}) => {
  const feedback = useErpFeedback();
  const [subTab, setSubTab] = useState<SubTabId>('list');
  const [loading, setLoading] = useState(false);

  const [assets, setAssets] = useState<AccFixedAsset[]>([]);
  const [categories, setCategories] = useState<AccFixedAssetCategory[]>([]);

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<AccFixedAsset | null>(null);
  const [cardAssetId, setCardAssetId] = useState<string | null>(null);
  const [qrAsset, setQrAsset] = useState<AccFixedAsset | null>(null);
  const [lifecycleState, setLifecycleState] = useState<{
    action: AssetLifecycleActionType | null;
    asset: AccFixedAsset | null;
  }>({ action: null, asset: null });

  const departments = useMemo(
    () => (db.departments || []).filter((d) => !d.periodId || d.periodId === activePeriodId),
    [db.departments, activePeriodId]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [aRes, cRes] = await Promise.all([
        fetchFixedAssets(activeBranchId),
        fetchFixedAssetCategories(activeBranchId),
      ]);
      setAssets(aRes.assets || []);
      setCategories(cRes.categories || []);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری اطلاعات دارایی‌های ثابت');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  const handleRefreshAll = useCallback(async () => {
    await loadData();
    await onRefreshAccounting();
  }, [loadData, onRefreshAccounting]);

  const kpis = useMemo(() => {
    const activeAssets = assets.filter(
      (a) => a.status !== 'disposed' && a.status !== 'scrapped'
    );
    const totalCost = activeAssets.reduce((s, a) => s + a.acquisitionCost, 0);
    const totalAccum = activeAssets.reduce((s, a) => s + a.accumulatedDepreciation, 0);
    const nbv = Math.max(0, totalCost - totalAccum);
    const y = inferCurrentJalaliYear(activePeriodId);
    const m = inferCurrentJalaliMonth();
    const monthlyCurrent = activeAssets.reduce(
      (s, a) => s + computeAssetMonthlyDepreciation(a, y, m).monthlyAmount,
      0
    );
    return {
      activeCount: activeAssets.length,
      totalCount: assets.length,
      totalCost,
      totalAccum,
      nbv,
      monthlyCurrent,
    };
  }, [assets, activePeriodId]);

  const subTabs: Array<{ id: SubTabId; label: string; icon: React.ReactNode }> = [
    { id: 'list', label: 'فهرست دارایی‌ها', icon: <Building2 className="w-4 h-4" /> },
    { id: 'depreciation', label: 'استهلاک ماهانه و سالانه', icon: <Calculator className="w-4 h-4" /> },
    { id: 'categories', label: 'طبقات (ماده ۱۴۹)', icon: <FolderTree className="w-4 h-4" /> },
    { id: 'reports', label: 'دفتر و گزارش‌ها', icon: <FileBarChart2 className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black text-white flex items-center gap-2">
            <Building2 className="w-5 h-5 text-emerald-400" />
            دارایی‌های ثابت و استهلاک (استاندارد ۱۱ / ماده ۱۴۹)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            دفتر یکپارچه اموال با مبنای شروع استهلاک از تاریخ خرید، تسهیم مرکز هزینه و صدور خودکار اسناد دوبل متوازن.
          </p>
        </div>

        {refreshKey === undefined && (
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadData()}
          >
            بروزرسانی
          </ErpButton>
        )}
      </div>

      {/* KPI Strip (dir="ltr" handled automatically inside KpiStrip) */}
      <KpiStrip
        items={[
          {
            label: 'جمع بهای تمام‌شده فعال',
            value: formatWithCommas(kpis.totalCost),
            sublabel: `ریال | ${toPersianDigits(kpis.activeCount)} از ${toPersianDigits(kpis.totalCount)} قلم`,
            tone: 'default',
          },
          {
            label: 'استهلاک انباشته',
            value: formatWithCommas(kpis.totalAccum),
            sublabel: 'ریال تجمعی دارایی‌های فعال',
            tone: 'warning',
          },
          {
            label: 'ارزش دفتری خالص (NBV)',
            value: formatWithCommas(kpis.nbv),
            sublabel: 'بهای تمام‌شده منهای استهلاک انباشته',
            tone: 'success',
          },
          {
            label: 'استهلاک ماه جاری',
            value: formatWithCommas(kpis.monthlyCurrent),
            sublabel: 'ریال برآوردی (مبنا: تاریخ خرید)',
            tone: 'default',
          },
        ]}
      />

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 p-2 rounded-2xl bg-slate-950/70 border border-slate-800 print:hidden">
        {subTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors cursor-pointer ${
              subTab === t.id
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {/* Sub-Tab Views */}
      {subTab === 'list' && (
        <FixedAssetsListTab
          assets={assets}
          categories={categories}
          departments={departments}
          canApprove={canApprove}
          onCreate={() => {
            setEditingAsset(null);
            setFormOpen(true);
          }}
          onEdit={(asset) => {
            setEditingAsset(asset);
            setFormOpen(true);
          }}
          onViewCard={(asset) => setCardAssetId(asset.id)}
          onShowQr={(asset) => setQrAsset(asset)}
          onLifecycleAction={(action, asset) => setLifecycleState({ action, asset })}
        />
      )}

      {subTab === 'depreciation' && (
        <FixedAssetDepreciationTab
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          departments={departments}
          canApprove={canApprove}
          onChanged={handleRefreshAll}
        />
      )}

      {subTab === 'categories' && (
        <FixedAssetCategoriesTab
          activeBranchId={activeBranchId}
          categories={categories}
          accounts={accounts}
          canApprove={canApprove}
          onRefresh={loadData}
        />
      )}

      {subTab === 'reports' && (
        <FixedAssetReportsTab
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          departments={departments}
          refreshKey={refreshKey}
        />
      )}

      {/* Modals */}
      <FixedAssetFormModal
        open={formOpen}
        editingAsset={editingAsset}
        activeBranchId={activeBranchId}
        activePeriodId={activePeriodId}
        categories={categories}
        accounts={accounts}
        departments={departments}
        onClose={() => {
          setFormOpen(false);
          setEditingAsset(null);
        }}
        onSaved={handleRefreshAll}
      />

      <FixedAssetCardModal
        open={Boolean(cardAssetId)}
        assetId={cardAssetId}
        activeBranchId={activeBranchId}
        departments={departments}
        onClose={() => setCardAssetId(null)}
      />

      <FixedAssetQrLabelModal
        open={Boolean(qrAsset)}
        asset={qrAsset}
        departments={departments}
        onClose={() => setQrAsset(null)}
      />

      <FixedAssetLifecycleModals
        action={lifecycleState.action}
        asset={lifecycleState.asset}
        activeBranchId={activeBranchId}
        activePeriodId={activePeriodId}
        accounts={accounts}
        departments={departments}
        onClose={() => setLifecycleState({ action: null, asset: null })}
        onDone={handleRefreshAll}
      />
    </div>
  );
};
