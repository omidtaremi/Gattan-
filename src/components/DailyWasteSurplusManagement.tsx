/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Top-Level ERP Module: «مازاد و ضایعات روزانه» (`daily_waste_surplus`)
 * Consolidates:
 * 1) مازاد پایان روز، برگشتی و ضایعات تولید (`EndOfDaySurplusWasteTab`)
 * 2) تعیین تکلیف ۵گانه و ثبت ضایعات (`WasteSurplusDispositionPanel`)
 * 3) استاندارد ضریب تبدیل به ضایعات (`WasteConversionStandardPanel`)
 * 4) فروش ضایعات (`WasteSalesPanel`)
 */

import React, { useMemo, useState } from 'react';
import {
  Receipt,
  Recycle,
  Scale,
  ScanBarcode,
  Trash2,
} from 'lucide-react';
import type { AppDatabase, User } from '../types';
import {
  canAccessSubTab,
  canApproveAccountingVouchers,
} from '../shared/rbac';
import {
  ModuleHeader,
  ModulePrimaryTabs,
} from './ui/UnifiedErpUi';
import EndOfDaySurplusWasteTab from './EndOfDaySurplusWasteTab';
import { WasteSurplusDispositionPanel } from './erp/WasteSurplusDispositionPanel';
import { WasteConversionStandardPanel } from './erp/WasteConversionStandardPanel';
import { WasteSalesPanel } from './erp/WasteSalesPanel';

export type DailyWasteTabId =
  | 'eod_surplus'
  | 'waste_disposition'
  | 'conversion_standards'
  | 'waste_sales';

interface DailyWasteSurplusManagementProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  currentUser?: User | null;
  currentUserName?: string;
  activeBranchId?: string;
  activeBranchName?: string;
  onNavigateToProduction?: () => void;
}

export default function DailyWasteSurplusManagement({
  db,
  onUpdateDb,
  activePeriodId,
  currentUser = null,
  currentUserName = '',
  activeBranchId = 'main',
  activeBranchName = '',
  onNavigateToProduction,
}: DailyWasteSurplusManagementProps) {
  const activePeriodObj = useMemo(
    () => (db.periods || []).find((p) => p.id === activePeriodId),
    [db.periods, activePeriodId]
  );

  const pendingSurplusCount = useMemo(
    () =>
      (db.endOfDaySurplusRecords || []).filter(
        (r) => r && (!r.periodId || r.periodId === activePeriodId) && r.status === 'pending_approval'
      ).length,
    [db.endOfDaySurplusRecords, activePeriodId]
  );

  const pendingDispositionCount = useMemo(
    () =>
      (db.endOfDaySurplusRecords || []).filter(
        (r) =>
          r &&
          (!r.periodId || r.periodId === activePeriodId) &&
          r.status !== 'rejected' &&
          r.dispositionStatus !== 'disposed'
      ).length,
    [db.endOfDaySurplusRecords, activePeriodId]
  );

  const conversionRulesCount = useMemo(
    () =>
      (db.wasteConversionStandards || []).filter(
        (r) => r && (!r.periodId || r.periodId === activePeriodId)
      ).length,
    [db.wasteConversionStandards, activePeriodId]
  );

  const allTabs = useMemo(
    () => [
      {
        id: 'eod_surplus' as DailyWasteTabId,
        label: 'مازاد پایان روز، برگشتی و ضایعات تولید',
        icon: <ScanBarcode className="h-4 w-4" />,
        count: pendingSurplusCount,
      },
      {
        id: 'waste_disposition' as DailyWasteTabId,
        label: 'تعیین تکلیف ۵گانه و ثبت ضایعات',
        icon: <Trash2 className="h-4 w-4" />,
        count: pendingDispositionCount,
      },
      {
        id: 'conversion_standards' as DailyWasteTabId,
        label: 'استاندارد ضریب تبدیل به ضایعات',
        icon: <Scale className="h-4 w-4" />,
        count: conversionRulesCount,
      },
      {
        id: 'waste_sales' as DailyWasteTabId,
        label: 'فروش ضایعات',
        icon: <Receipt className="h-4 w-4" />,
      },
    ],
    [pendingSurplusCount, pendingDispositionCount, conversionRulesCount]
  );

  const visibleTabs = useMemo(() => {
    if (!currentUser) return allTabs;
    const allowed = allTabs.filter((t) => canAccessSubTab(currentUser, 'daily_waste_surplus', t.id));
    return allowed.length > 0 ? allowed : allTabs;
  }, [allTabs, currentUser]);

  const [activeTab, setActiveTab] = useState<DailyWasteTabId>(() => visibleTabs[0]?.id || 'eod_surplus');

  const effectiveTab = visibleTabs.some((t) => t.id === activeTab)
    ? activeTab
    : visibleTabs[0]?.id || 'eod_surplus';

  const canApprove = currentUser ? canApproveAccountingVouchers(currentUser) : true;

  return (
    <div className="space-y-6 animate-fadeIn pb-12 font-sans text-right" dir="rtl">
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<Recycle className="h-5 w-5" />}
          title="مازاد و ضایعات روزانه"
          subtitle="ثبت مازاد پایان روز، برگشت از فروش، ضایعات اتفاقی حین تولید، استاندارد ضریب تبدیل، تعیین تکلیف ۵گانه و فروش ضایعات"
          periodName={activePeriodObj?.name}
          recordCount={
            effectiveTab === 'eod_surplus'
              ? pendingSurplusCount
              : effectiveTab === 'waste_disposition'
              ? pendingDispositionCount
              : effectiveTab === 'conversion_standards'
              ? conversionRulesCount
              : undefined
          }
          recordLabel={
            effectiveTab === 'eod_surplus'
              ? 'مازاد در انتظار تأیید'
              : effectiveTab === 'waste_disposition'
              ? 'در انتظار تعیین تکلیف'
              : effectiveTab === 'conversion_standards'
              ? 'استاندارد ضریب فعال'
              : undefined
          }
        />

        <ModulePrimaryTabs
          activeId={effectiveTab}
          onChange={(id) => setActiveTab(id as DailyWasteTabId)}
          tabs={visibleTabs}
        />
      </div>

      {effectiveTab === 'eod_surplus' && (
        <EndOfDaySurplusWasteTab
          db={db}
          onUpdateDb={onUpdateDb}
          activePeriodId={activePeriodId}
          activePeriodName={activePeriodObj?.name}
          currentUser={currentUser}
          currentUserName={currentUserName}
          activeBranchId={activeBranchId || 'main'}
          activeBranchName={activeBranchName}
          onNavigateToDailyOrders={onNavigateToProduction}
        />
      )}

      {effectiveTab === 'waste_disposition' && (
        <WasteSurplusDispositionPanel
          db={db}
          onUpdateDb={onUpdateDb}
          activeBranchId={activeBranchId || 'main'}
          activePeriodId={activePeriodId}
          currentUserName={currentUserName}
          canApprove={canApprove}
          onNavigateToStandards={() => setActiveTab('conversion_standards')}
        />
      )}

      {effectiveTab === 'conversion_standards' && (
        <WasteConversionStandardPanel
          db={db}
          onUpdateDb={onUpdateDb}
          activePeriodId={activePeriodId}
          currentUserName={currentUserName}
        />
      )}

      {effectiveTab === 'waste_sales' && (
        <WasteSalesPanel
          db={db}
          activeBranchId={activeBranchId || 'main'}
          activePeriodId={activePeriodId}
          activeBranchName={activeBranchName}
          canApprove={canApprove}
        />
      )}
    </div>
  );
}
