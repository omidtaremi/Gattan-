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
  HardHat,
  Lock,
  Siren,
  Users,
  Wrench,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  canAccessSubTabOrModule,
  canApproveMaintenanceWorkOrder,
  getMaintenanceAccessLevel,
} from '../../shared/rbac';
import { getPeriodMaintenanceSlice, parseAssetCodeFromQrOrQuery } from '../../utils/maintenanceEngine';
import { toPersianDigits } from '../../utils/persianUtils';
import { AssetsView } from './AssetsView';
import { RequestsView } from './RequestsView';
import { WorkOrdersView } from './WorkOrdersView';
import { PmPlansView } from './PmPlansView';
import { SparePartsView } from './SparePartsView';
import { VendorsView } from './VendorsView';
import { TechnicianWorkspace } from './TechnicianWorkspace';
import { MaintenanceDashboard } from './MaintenanceDashboard';
import { MaintenancePrintOverlay, type MaintenancePrintJob } from './MaintenancePrintViews';

export type MaintenanceSubTab =
  | 'dashboard'
  | 'technician'
  | 'requests'
  | 'work_orders'
  | 'pm_plans'
  | 'spare_parts'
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
  const canManageQr = canAccessSubTabOrModule(currentUser, 'maintenance', 'manage_qr') || accessLevel === 'maintenance_manager';
  const canConvertToWO = accessLevel === 'maintenance_manager' || accessLevel === 'maintenance_technician';

  const slice = useMemo(() => getPeriodMaintenanceSlice(db, activePeriodId), [db, activePeriodId]);

  const allowedTabs = useMemo<Array<{ id: MaintenanceSubTab; label: string; icon: React.ComponentType<any> }>>(() => {
    const all: Array<{ id: MaintenanceSubTab; label: string; icon: React.ComponentType<any>; show: boolean }> = [
      { id: 'dashboard', label: 'داشبورد KPI', icon: BarChart3, show: accessLevel === 'maintenance_manager' },
      { id: 'technician', label: 'کارتابل نت (موبایل)', icon: HardHat, show: accessLevel !== 'maintenance_reporter' },
      { id: 'requests', label: `خرابی‌ها (${toPersianDigits(slice.requests.filter((r) => r.status === 'new').length)})`, icon: Siren, show: true },
      { id: 'work_orders', label: 'دستورات کار', icon: ClipboardList, show: accessLevel !== 'maintenance_reporter' },
      { id: 'pm_plans', label: 'نگهداری پیشگیرانه (PM)', icon: CalendarCheck2, show: accessLevel !== 'maintenance_reporter' },
      { id: 'spare_parts', label: 'قطعات یدکی', icon: Boxes, show: accessLevel !== 'maintenance_reporter' },
      { id: 'assets', label: 'تجهیزات و QR', icon: Wrench, show: accessLevel === 'maintenance_manager' },
      { id: 'vendors', label: 'پیمانکاران', icon: Users, show: accessLevel === 'maintenance_manager' },
    ];
    return all.filter((t) => t.show);
  }, [accessLevel, slice.requests]);

  const [activeSubTab, setActiveSubTab] = useState<MaintenanceSubTab>(() =>
    accessLevel === 'maintenance_reporter'
      ? 'requests'
      : accessLevel === 'maintenance_technician'
        ? 'technician'
        : 'dashboard'
  );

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
      } else {
        setQuickReportAssetId(match.id);
        setActiveSubTab('requests');
      }
    }
    onClearInitialAssetQuery?.();
  }, [initialAssetQuery, slice.assets, accessLevel]);

  const handleQuickReport = (assetId: string) => {
    setQuickReportAssetId(assetId);
    setActiveSubTab('requests');
  };

  const handleOpenWorkOrder = (workOrderId: string) => {
    setSelectedWorkOrderId(workOrderId);
    setActiveSubTab('work_orders');
  };

  return (
    <div dir="rtl" className="space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-zinc-800">
        <div>
          <h2 className="text-lg font-black text-slate-900 dark:text-zinc-100 flex items-center gap-2">
            <Wrench className="h-5 w-5 text-emerald-600" />
            <span>تعمیرات و نگهداری (نت / CMMS)</span>
          </h2>
          <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 mt-0.5 tabular-nums">
            دوره مالی فعال: {periodName}
            {activePeriod?.startDate && activePeriod?.endDate
              ? ` (${toPersianDigits(activePeriod.startDate)} تا ${toPersianDigits(activePeriod.endDate)})`
              : ''}
            {' · '}
            تفکیک کامل دوره‌ای
          </p>
        </div>

        {isPeriodLocked && (
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-lg px-3 py-1.5">
            <Lock className="h-3.5 w-3.5" />
            <span>دوره قفل شده و فقط-خواندنی است</span>
          </div>
        )}
      </div>

      {/* Sub-Tabs Navigation */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 print:hidden">
        {allowedTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-colors cursor-pointer ${
                active
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Sub-View */}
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
            onUpdateDatabase={onUpdateDatabase}
            onPrint={setPrintJob}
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

      {/* A4 Print Overlay */}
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
