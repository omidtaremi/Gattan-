/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Boxes,
  CalendarCheck2,
  ClipboardList,
  FileCheck2,
  HardHat,
  Lock,
  Siren,
  Users,
  Wrench,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  canAccessMaintenanceAccountingQueue,
  canAccessSubTabOrModule,
  canApproveMaintenanceAccounting,
  canApproveMaintenancePurchaseManager,
  canApproveMaintenanceWorkOrder,
  getMaintenanceAccessLevel,
} from '../../shared/rbac';
import { getPeriodMaintenanceSlice, parseAssetCodeFromQrOrQuery } from '../../utils/maintenanceEngine';
import { toPersianDigits } from '../../utils/persianUtils';
import { ModuleHeader, ModulePrimaryTabs, type TabOption } from '../ui/UnifiedErpUi';
import { AssetsView } from './AssetsView';
import { RequestsView } from './RequestsView';
import { WorkOrdersView } from './WorkOrdersView';
import { PmPlansView } from './PmPlansView';
import { SparePartsView } from './SparePartsView';
import { VendorsView } from './VendorsView';
import { TechnicianWorkspace } from './TechnicianWorkspace';
import { MaintenanceDashboard } from './MaintenanceDashboard';
import { AccountingReviewView } from './AccountingReviewView';
import { MaintenancePrintOverlay, type MaintenancePrintJob } from './MaintenancePrintViews';

export type MaintenanceSubTab =
  | 'dashboard'
  | 'technician'
  | 'requests'
  | 'work_orders'
  | 'pm_plans'
  | 'spare_parts'
  | 'accounting_review'
  | 'assets'
  | 'vendors';

interface MaintenanceManagementProps {
  db: AppDatabase;
  activePeriodId: string;
  currentUser: any;
  isPeriodLocked?: boolean;
  initialAssetQuery?: string;
  onClearInitialAssetQuery?: () => void;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
}

export const MaintenanceManagement: React.FC<MaintenanceManagementProps> = ({
  db,
  activePeriodId,
  currentUser,
  isPeriodLocked: isPeriodLockedProp,
  initialAssetQuery,
  onClearInitialAssetQuery,
  onUpdateDatabase,
}) => {
  const activePeriod = (db.periods || []).find((p) => p.id === activePeriodId);
  const periodName = activePeriod?.name || activePeriodId;
  const isPeriodLocked = Boolean(isPeriodLockedProp ?? activePeriod?.isLocked);

  const accessLevel = getMaintenanceAccessLevel(currentUser);
  const canApprove = canApproveMaintenanceWorkOrder(currentUser);
  const canApproveAcc = canApproveMaintenanceAccounting(currentUser);
  const canApproveMgr = canApproveMaintenancePurchaseManager(currentUser);
  const showAccountingQueue = canAccessMaintenanceAccountingQueue(currentUser);
  const canManageQr =
    canAccessSubTabOrModule(currentUser, 'maintenance', 'manage_qr') || accessLevel === 'maintenance_manager';
  const canConvertToWO = accessLevel === 'maintenance_manager' || accessLevel === 'maintenance_technician';
  const isAccountantOnly = accessLevel === 'none' && showAccountingQueue;

  const slice = useMemo(() => getPeriodMaintenanceSlice(db, activePeriodId), [db, activePeriodId]);

  const pendingFinancialCount = useMemo(
    () =>
      slice.purchaseRequests.filter(
        (r) =>
          r.status === 'pending_manager_approval' ||
          r.status === 'pending_accounting' ||
          r.status === 'accounting_approved'
      ).length,
    [slice.purchaseRequests]
  );

  const newRequestsCount = useMemo(
    () => slice.requests.filter((r) => r.status === 'new').length,
    [slice.requests]
  );

  const allowedTabs = useMemo<TabOption<MaintenanceSubTab>[]>(() => {
    const all: Array<TabOption<MaintenanceSubTab> & { show: boolean }> = [
      { id: 'dashboard', label: 'داشبورد KPI', icon: BarChart3, show: accessLevel === 'maintenance_manager' },
      { id: 'technician', label: 'کارتابل نت (موبایل)', icon: HardHat, show: !isAccountantOnly && accessLevel !== 'maintenance_reporter' },
      { id: 'requests', label: 'خرابی‌ها', icon: Siren, count: newRequestsCount || undefined, show: !isAccountantOnly },
      { id: 'work_orders', label: 'دستورات کار', icon: ClipboardList, show: !isAccountantOnly && accessLevel !== 'maintenance_reporter' },
      { id: 'pm_plans', label: 'نگهداری پیشگیرانه (PM)', icon: CalendarCheck2, show: !isAccountantOnly && accessLevel !== 'maintenance_reporter' },
      { id: 'spare_parts', label: 'قطعات یدکی و خرید مستقیم', icon: Boxes, show: !isAccountantOnly && accessLevel !== 'maintenance_reporter' },
      { id: 'accounting_review', label: 'بررسی مالی و تسویه نت', icon: FileCheck2, count: pendingFinancialCount || undefined, show: showAccountingQueue },
      { id: 'assets', label: 'تجهیزات و QR', icon: Wrench, show: accessLevel === 'maintenance_manager' },
      { id: 'vendors', label: 'پیمانکاران', icon: Users, show: accessLevel === 'maintenance_manager' },
    ];
    return all.filter((t) => t.show);
  }, [accessLevel, isAccountantOnly, showAccountingQueue, newRequestsCount, pendingFinancialCount]);

  const [activeSubTab, setActiveSubTab] = useState<MaintenanceSubTab>(() => {
    if (isAccountantOnly) return 'accounting_review';
    if (accessLevel === 'maintenance_reporter') return 'requests';
    if (accessLevel === 'maintenance_technician') return 'technician';
    return 'dashboard';
  });

  const [focusAssetCode, setFocusAssetCode] = useState<string | undefined>(undefined);
  const [quickReportAssetId, setQuickReportAssetId] = useState<string | undefined>(undefined);
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<string | undefined>(undefined);
  const [printJob, setPrintJob] = useState<MaintenancePrintJob | null>(null);

  // Deep-link handling when QR label is scanned
  useEffect(() => {
    if (!initialAssetQuery) return;
    const parsedCode = parseAssetCodeFromQrOrQuery(initialAssetQuery);
    if (!parsedCode) return;
    const match = slice.assets.find(
      (a) =>
        a.assetCode.toLowerCase() === parsedCode.toLowerCase() ||
        a.id.toLowerCase() === parsedCode.toLowerCase()
    );
    if (match) {
      if (accessLevel === 'maintenance_manager') {
        setFocusAssetCode(match.assetCode);
        setActiveSubTab('assets');
      } else if (!isAccountantOnly) {
        setQuickReportAssetId(match.id);
        setActiveSubTab('requests');
      }
    }
    onClearInitialAssetQuery?.();
  }, [initialAssetQuery, slice.assets, accessLevel, isAccountantOnly]);

  const handleQuickReport = (assetId: string) => {
    setQuickReportAssetId(assetId);
    setActiveSubTab('requests');
  };

  const handleOpenWorkOrder = (workOrderId: string) => {
    if (isAccountantOnly) return;
    setSelectedWorkOrderId(workOrderId);
    setActiveSubTab('work_orders');
  };

  const subtitle = `مدیریت تجهیزات، خرابی‌ها، دستورات کار، خرید مستقیم تنخواه و صف تسویه حسابداری${
    activePeriod?.startDate && activePeriod?.endDate
      ? ` · ${toPersianDigits(activePeriod.startDate)} تا ${toPersianDigits(activePeriod.endDate)}`
      : ''
  }`;

  return (
    <div dir="rtl" className="space-y-4">
      <ModuleHeader
        icon={Wrench}
        title="تعمیرات و نگهداری (نت / CMMS)"
        subtitle={subtitle}
        periodName={periodName}
        recordCount={slice.workOrders.length}
        recordLabel="دستور کار"
        rightExtra={
          isPeriodLocked ? (
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-xl px-3 py-1.5">
              <Lock className="h-3.5 w-3.5" />
              <span>دوره قفل شده و فقط-خواندنی است</span>
            </div>
          ) : undefined
        }
      />

      <div className="print:hidden">
        <ModulePrimaryTabs
          tabs={allowedTabs}
          activeTab={activeSubTab}
          onChange={setActiveSubTab}
        />
      </div>

      <div>
        {activeSubTab === 'dashboard' && (
          <MaintenanceDashboard
            db={db}
            periodId={activePeriodId}
            periodName={periodName}
            onPrint={setPrintJob}
          />
        )}
        {activeSubTab === 'technician' && (
          <TechnicianWorkspace
            db={db}
            periodId={activePeriodId}
            currentUser={currentUser}
            isPeriodLocked={isPeriodLocked}
            onUpdateDatabase={onUpdateDatabase}
            onPrint={setPrintJob}
            onOpenWorkOrder={handleOpenWorkOrder}
          />
        )}
        {activeSubTab === 'requests' && (
          <RequestsView
            db={db}
            periodId={activePeriodId}
            currentUser={currentUser}
            isPeriodLocked={isPeriodLocked}
            canConvertToWorkOrder={canConvertToWO}
            initialAssetId={quickReportAssetId}
            onClearInitialAsset={() => setQuickReportAssetId(undefined)}
            onUpdateDatabase={onUpdateDatabase}
            onOpenWorkOrder={handleOpenWorkOrder}
          />
        )}
        {activeSubTab === 'work_orders' && (
          <WorkOrdersView
            db={db}
            periodId={activePeriodId}
            currentUser={currentUser}
            isPeriodLocked={isPeriodLocked}
            canApprove={canApprove}
            canApproveManager={canApproveMgr}
            selectedWorkOrderId={selectedWorkOrderId}
            onClearSelectedWorkOrder={() => setSelectedWorkOrderId(undefined)}
            onUpdateDatabase={onUpdateDatabase}
            onPrint={setPrintJob}
          />
        )}
        {activeSubTab === 'pm_plans' && (
          <PmPlansView
            db={db}
            periodId={activePeriodId}
            currentUser={currentUser}
            isPeriodLocked={isPeriodLocked}
            onUpdateDatabase={onUpdateDatabase}
            onPrint={setPrintJob}
            onOpenWorkOrder={handleOpenWorkOrder}
          />
        )}
        {activeSubTab === 'spare_parts' && (
          <SparePartsView
            db={db}
            periodId={activePeriodId}
            currentUser={currentUser}
            isPeriodLocked={isPeriodLocked}
            canApproveManager={canApproveMgr}
            onUpdateDatabase={onUpdateDatabase}
            onPrint={setPrintJob}
            onOpenWorkOrder={handleOpenWorkOrder}
          />
        )}
        {activeSubTab === 'accounting_review' && (
          <AccountingReviewView
            db={db}
            periodId={activePeriodId}
            currentUser={currentUser}
            isPeriodLocked={isPeriodLocked}
            canApproveAccounting={canApproveAcc}
            canApproveManager={canApproveMgr}
            onUpdateDatabase={onUpdateDatabase}
            onOpenWorkOrder={isAccountantOnly ? undefined : handleOpenWorkOrder}
          />
        )}
        {activeSubTab === 'assets' && (
          <AssetsView
            db={db}
            periodId={activePeriodId}
            isPeriodLocked={isPeriodLocked}
            canManageQr={canManageQr}
            focusAssetCode={focusAssetCode}
            onClearFocusAsset={() => setFocusAssetCode(undefined)}
            onUpdateDatabase={onUpdateDatabase}
            onPrint={setPrintJob}
            onQuickReport={handleQuickReport}
          />
        )}
        {activeSubTab === 'vendors' && (
          <VendorsView
            db={db}
            periodId={activePeriodId}
            isPeriodLocked={isPeriodLocked}
            onUpdateDatabase={onUpdateDatabase}
          />
        )}
      </div>

      {printJob && (
        <MaintenancePrintOverlay
          job={printJob}
          db={db}
          periodId={activePeriodId}
          periodName={periodName}
          onClose={() => setPrintJob(null)}
        />
      )}
    </div>
  );
};
