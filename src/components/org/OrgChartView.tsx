/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  GitBranch,
  Layers,
  List,
  Lock,
  Plus,
  Printer,
  Trash2,
  Users,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  UserCheck,
  Edit2,
  Ban,
} from 'lucide-react';
import type {
  AppDatabase,
  OrgPosition,
  OrgPositionCostType,
  ProductionSection,
} from '../../types';
import {
  formatWithCommas,
  getTodayJalali,
  matchPersianString,
  toPersianDigits,
} from '../../utils/persianUtils';
import { createSimpleIdGenerator, getPrefixForCollection } from '../../utils/simpleId';
import {
  ORG_COST_TYPE_BADGE_CLASSES,
  ORG_COST_TYPE_LABELS,
  buildOrgTree,
  computePositionOccupancyMap,
  getDescendantPositionIds,
  getPeriodOrgPositions,
  getPositionDeleteProtection,
  reparentChildrenAndRemovePosition,
  wouldCreateHierarchyCycle,
  type OrgTreeNode,
  type PositionOccupancy,
} from '../../utils/orgChartEngine';
import {
  ErpButton,
  EmptyPeriodState,
  KpiStrip,
  RowActions,
  StatusText,
  UNIFIED_FILTER_LABEL_CLASS,
  UNIFIED_FILTER_SELECT_CLASS,
  UnifiedFilterBar,
  UnifiedModal,
  UnifiedToolbar,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
import { RialInput } from '../ui/RialInput';
import { useErpFeedback } from '../ui/ToastContext';

export interface OrgChartViewProps {
  db: AppDatabase;
  activePeriodId: string;
  isPeriodLocked: boolean;
  onUpdateDb: (updated: AppDatabase) => void;
  onOpenCopyModal?: () => void;
}

interface PositionFormState {
  id?: string;
  code: string;
  title: string;
  parentId: string;
  departmentId: string;
  productionSectionId: string;
  costType: OrgPositionCostType;
  headcountCapacity: number;
  jobSummary: string;
  defaultResponsibilityAllowance: number;
  isActive: boolean;
}

const EMPTY_FORM: PositionFormState = {
  code: '',
  title: '',
  parentId: '',
  departmentId: '',
  productionSectionId: '',
  costType: 'direct_production',
  headcountCapacity: 1,
  jobSummary: '',
  defaultResponsibilityAllowance: 0,
  isActive: true,
};

export const OrgChartView: React.FC<OrgChartViewProps> = ({
  db,
  activePeriodId,
  isPeriodLocked,
  onUpdateDb,
  onOpenCopyModal,
}) => {
  const feedback = useErpFeedback();
  const [viewMode, setViewMode] = useState<'tree' | 'table'>('tree');
  const [searchQuery, setSearchQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [costFilter, setCostFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [zoom, setZoom] = useState(1);

  // Add / Edit modal
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [form, setForm] = useState<PositionFormState>(EMPTY_FORM);

  // Occupants modal/drawer
  const [selectedPositionId, setSelectedPositionId] = useState<string | null>(null);

  // Delete protection modal
  const [deleteTarget, setDeleteTarget] = useState<OrgPosition | null>(null);
  const [reparentTargetId, setReparentTargetId] = useState<string>('');

  const activePeriod = useMemo(
    () => (db.periods || []).find((p) => p.id === activePeriodId),
    [db.periods, activePeriodId]
  );

  const periodPositions = useMemo(
    () => getPeriodOrgPositions(db, activePeriodId),
    [db.orgPositions, activePeriodId]
  );

  const periodDepartments = useMemo(
    () => (db.departments || []).filter((d) => d && d.periodId === activePeriodId),
    [db.departments, activePeriodId]
  );

  const periodSections = useMemo<ProductionSection[]>(
    () =>
      (db.productionSections || []).filter(
        (s) => s && (!s.periodId || s.periodId === activePeriodId)
      ),
    [db.productionSections, activePeriodId]
  );

  const periodContracts = useMemo(
    () => (db.personnelContracts || []).filter((c) => c && c.periodId === activePeriodId),
    [db.personnelContracts, activePeriodId]
  );

  const periodPersonnel = useMemo(
    () => (db.personnel || []).filter((p) => p && p.periodId === activePeriodId),
    [db.personnel, activePeriodId]
  );

  const deptById = useMemo(
    () => new Map(periodDepartments.map((d) => [d.id, d])),
    [periodDepartments]
  );
  const sectionById = useMemo(
    () => new Map(periodSections.map((s) => [s.id, s])),
    [periodSections]
  );
  const positionById = useMemo(
    () => new Map(periodPositions.map((p) => [p.id, p])),
    [periodPositions]
  );

  const occupancyMap = useMemo(
    () =>
      computePositionOccupancyMap(
        periodPositions,
        periodContracts,
        periodPersonnel,
        activePeriodId
      ),
    [periodPositions, periodContracts, periodPersonnel, activePeriodId]
  );

  const filteredPositions = useMemo(() => {
    const q = searchQuery.trim();
    return periodPositions.filter((pos) => {
      if (deptFilter && pos.departmentId !== deptFilter) return false;
      if (costFilter && pos.costType !== costFilter) return false;
      if (activeFilter === 'active' && !pos.isActive) return false;
      if (activeFilter === 'inactive' && pos.isActive) return false;
      if (q) {
        const deptName = pos.departmentId ? deptById.get(pos.departmentId)?.name || '' : '';
        const secName = pos.productionSectionId
          ? sectionById.get(pos.productionSectionId)?.name || ''
          : '';
        const matches =
          matchPersianString(pos.title, q) ||
          matchPersianString(pos.code || '', q) ||
          matchPersianString(deptName, q) ||
          matchPersianString(secName, q);
        if (!matches) return false;
      }
      return true;
    });
  }, [periodPositions, deptFilter, costFilter, activeFilter, searchQuery, deptById, sectionById]);

  const orgTree = useMemo(() => buildOrgTree(filteredPositions), [filteredPositions]);

  const kpiItems = useMemo(() => {
    const activePositions = periodPositions.filter((p) => p.isActive);
    const totalCapacity = activePositions.reduce(
      (sum, p) => sum + Math.max(1, Number(p.headcountCapacity || 1)),
      0
    );
    let totalFilled = 0;
    let understaffedPositions = 0;
    let overstaffedPositions = 0;
    for (const pos of activePositions) {
      const occ = occupancyMap.get(pos.id);
      if (!occ) continue;
      totalFilled += occ.activeCount;
      if (occ.status === 'understaffed') understaffedPositions += 1;
      else if (occ.status === 'overstaffed') overstaffedPositions += 1;
    }
    return [
      {
        label: 'کل سمت‌های فعال',
        value: toPersianDigits(activePositions.length),
      },
      {
        label: 'ظرفیت مصوب / شاغل',
        value: `${toPersianDigits(totalFilled)} / ${toPersianDigits(totalCapacity)} نفر`,
        tone: totalFilled >= totalCapacity ? ('success' as const) : ('warning' as const),
      },
      {
        label: 'سمت‌های دارای کمبود نیرو',
        value: toPersianDigits(understaffedPositions),
        tone: understaffedPositions > 0 ? ('warning' as const) : ('default' as const),
      },
      {
        label: 'سمت‌های بیش از ظرفیت',
        value: toPersianDigits(overstaffedPositions),
        tone: overstaffedPositions > 0 ? ('info' as const) : ('default' as const),
      },
    ];
  }, [periodPositions, occupancyMap]);

  const parentOptions = useMemo(() => {
    const excluded = new Set<string>();
    if (form.id) {
      excluded.add(form.id);
      getDescendantPositionIds(periodPositions, form.id).forEach((id) => excluded.add(id));
    }
    return [
      { value: '', label: '— بدون سمت مافوق (ریشه چارت) —' },
      ...periodPositions
        .filter((p) => !excluded.has(p.id))
        .map((p) => ({
          value: p.id,
          label: p.title,
          subLabel: [p.code, p.departmentId ? deptById.get(p.departmentId)?.name : '']
            .filter(Boolean)
            .join(' · '),
        })),
    ];
  }, [form.id, periodPositions, deptById]);

  const deptOptions = useMemo(
    () => [
      { value: '', label: '— نامشخص / عمومی —' },
      ...periodDepartments.map((d) => ({
        value: d.id,
        label: d.name,
        subLabel: d.code || undefined,
      })),
    ],
    [periodDepartments]
  );

  const sectionOptions = useMemo(() => {
    const filtered = form.departmentId
      ? periodSections.filter(
          (s) => !s.departmentCategoryId || s.departmentCategoryId === form.departmentId
        )
      : periodSections;
    return [
      { value: '', label: '— بدون زیربخش (کل دپارتمان) —' },
      ...filtered.map((s) => ({
        value: s.id,
        label: s.name,
        subLabel: s.departmentCategoryId
          ? deptById.get(s.departmentCategoryId)?.name
          : undefined,
      })),
    ];
  }, [form.departmentId, periodSections, deptById]);

  const openAddModal = (defaultParentId = '') => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است و امکان ایجاد سمت جدید وجود ندارد.');
      return;
    }
    setForm({ ...EMPTY_FORM, parentId: defaultParentId });
    setIsFormOpen(true);
  };

  const openEditModal = (pos: OrgPosition) => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است و امکان ویرایش سمت وجود ندارد.');
      return;
    }
    setForm({
      id: pos.id,
      code: pos.code || '',
      title: pos.title,
      parentId: pos.parentId || '',
      departmentId: pos.departmentId || '',
      productionSectionId: pos.productionSectionId || '',
      costType: pos.costType || 'direct_production',
      headcountCapacity: Math.max(1, Number(pos.headcountCapacity || 1)),
      jobSummary: pos.jobSummary || '',
      defaultResponsibilityAllowance: Math.max(
        0,
        Number(pos.defaultResponsibilityAllowance || 0)
      ),
      isActive: pos.isActive !== false,
    });
    setIsFormOpen(true);
  };

  const handleSavePosition = () => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است.');
      return;
    }
    const title = form.title.trim();
    if (!title) {
      feedback.warning('وارد کردن عنوان سمت الزامی است.');
      return;
    }
    if (form.parentId && wouldCreateHierarchyCycle(periodPositions, form.id, form.parentId)) {
      feedback.error('امکان قرار دادن یک سمت به‌عنوان زیرمجموعه خودش یا فرزندانش وجود ندارد.');
      return;
    }
    const capacity = Math.max(1, Math.round(Number(form.headcountCapacity || 1)));
    const nowIso = new Date().toISOString();
    const allPositions = [...(db.orgPositions || [])];

    if (form.id) {
      const next = allPositions.map((p) => {
        if (p.id !== form.id || p.periodId !== activePeriodId) return p;
        return {
          ...p,
          code: form.code.trim() || undefined,
          title,
          parentId: form.parentId || undefined,
          departmentId: form.departmentId || undefined,
          productionSectionId: form.productionSectionId || undefined,
          costType: form.costType,
          headcountCapacity: capacity,
          jobSummary: form.jobSummary.trim() || undefined,
          defaultResponsibilityAllowance:
            form.defaultResponsibilityAllowance > 0
              ? Math.round(form.defaultResponsibilityAllowance)
              : undefined,
          isActive: form.isActive,
          updatedAt: nowIso,
        };
      });
      onUpdateDb({ ...db, orgPositions: next });
      feedback.success('سمت سازمانی با موفقیت به‌روزرسانی شد.');
    } else {
      const genId = createSimpleIdGenerator(
        allPositions,
        getPrefixForCollection('orgPositions')
      );
      const created: OrgPosition = {
        id: genId(),
        periodId: activePeriodId,
        code: form.code.trim() || undefined,
        title,
        parentId: form.parentId || undefined,
        departmentId: form.departmentId || undefined,
        productionSectionId: form.productionSectionId || undefined,
        costType: form.costType,
        headcountCapacity: capacity,
        jobSummary: form.jobSummary.trim() || undefined,
        defaultResponsibilityAllowance:
          form.defaultResponsibilityAllowance > 0
            ? Math.round(form.defaultResponsibilityAllowance)
            : undefined,
        isActive: form.isActive,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      onUpdateDb({ ...db, orgPositions: [...allPositions, created] });
      feedback.success('سمت سازمانی جدید ایجاد شد.');
    }
    setIsFormOpen(false);
  };

  const requestDeletePosition = (pos: OrgPosition) => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است.');
      return;
    }
    setDeleteTarget(pos);
    setReparentTargetId(pos.parentId || '');
  };

  const deleteProtection = useMemo(() => {
    if (!deleteTarget) return null;
    return getPositionDeleteProtection(
      periodPositions,
      periodContracts,
      deleteTarget.id,
      activePeriodId
    );
  }, [deleteTarget, periodPositions, periodContracts, activePeriodId]);

  const handleDeactivateDeleteTarget = () => {
    if (!deleteTarget || isPeriodLocked) return;
    const nowIso = new Date().toISOString();
    const next = (db.orgPositions || []).map((p) =>
      p.id === deleteTarget.id && p.periodId === activePeriodId
        ? { ...p, isActive: false, updatedAt: nowIso }
        : p
    );
    onUpdateDb({ ...db, orgPositions: next });
    feedback.success(`سمت «${deleteTarget.title}» غیرفعال شد.`);
    setDeleteTarget(null);
  };

  const handleReparentAndDelete = () => {
    if (!deleteTarget || !deleteProtection || isPeriodLocked) return;
    if (deleteProtection.totalContractCount > 0) {
      feedback.warning(
        'این سمت به قراردادهای پرسنلی متصل است. برای حفظ سوابق، آن را غیرفعال کنید.'
      );
      return;
    }
    if (
      reparentTargetId &&
      wouldCreateHierarchyCycle(periodPositions, deleteTarget.id, reparentTargetId)
    ) {
      feedback.error('مقصد انتقال زیرمجموعه‌ها نامعتبر است.');
      return;
    }
    const next = reparentChildrenAndRemovePosition(
      db.orgPositions || [],
      deleteTarget.id,
      activePeriodId,
      reparentTargetId || undefined
    );
    onUpdateDb({ ...db, orgPositions: next });
    if (selectedPositionId === deleteTarget.id) setSelectedPositionId(null);
    feedback.success(
      deleteProtection.childCount > 0
        ? 'زیرمجموعه‌ها منتقل و سمت انتخابی حذف شد.'
        : 'سمت سازمانی حذف شد.'
    );
    setDeleteTarget(null);
  };

  const selectedPosition = selectedPositionId ? positionById.get(selectedPositionId) : undefined;
  const selectedOccupancy: PositionOccupancy | undefined = selectedPosition
    ? occupancyMap.get(selectedPosition.id)
    : undefined;

  const getCapacityStyle = (status: PositionOccupancy['status']) => {
    if (status === 'filled') {
      return {
        text: 'text-emerald-700 dark:text-emerald-300',
        bg: 'bg-emerald-500/10 border-emerald-500/30',
        dot: 'bg-emerald-500',
        label: 'تکمیل',
      };
    }
    if (status === 'overstaffed') {
      return {
        text: 'text-sky-700 dark:text-sky-300',
        bg: 'bg-sky-500/10 border-sky-500/30',
        dot: 'bg-sky-500',
        label: 'بیش از ظرفیت',
      };
    }
    return {
      text: 'text-amber-700 dark:text-amber-300',
      bg: 'bg-amber-500/10 border-amber-500/30',
      dot: 'bg-amber-500',
      label: 'کمبود نیرو',
    };
  };

  const renderTreeNode = (node: OrgTreeNode) => {
    const pos = node.position;
    const occ = occupancyMap.get(pos.id) || {
      positionId: pos.id,
      capacity: Math.max(1, Number(pos.headcountCapacity || 1)),
      activeCount: 0,
      status: 'understaffed' as const,
      occupants: [],
    };
    const capStyle = getCapacityStyle(occ.status);
    const deptName = pos.departmentId ? deptById.get(pos.departmentId)?.name : undefined;
    const secName = pos.productionSectionId
      ? sectionById.get(pos.productionSectionId)?.name
      : undefined;

    return (
      <div key={pos.id} className="flex flex-col items-center shrink-0">
        {/* Card */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => setSelectedPositionId(pos.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setSelectedPositionId(pos.id);
            }
          }}
          className={`group w-56 rounded-2xl border p-3.5 text-right transition-all cursor-pointer shadow-sm hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
            pos.isActive
              ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-rose-400 dark:hover:border-rose-500/70'
              : 'bg-slate-100/80 dark:bg-slate-950/70 border-dashed border-slate-300 dark:border-slate-700 opacity-75'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                {pos.title}
              </div>
              {pos.code && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                  {pos.code}
                </div>
              )}
            </div>
            {!pos.isActive && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                غیرفعال
              </span>
            )}
          </div>

          {(deptName || secName) && (
            <div className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 truncate">
              <Building2 className="w-3 h-3 shrink-0 text-slate-400" />
              <span className="truncate">
                {[deptName, secName].filter(Boolean).join(' / ')}
              </span>
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10.5px] font-bold ${ORG_COST_TYPE_BADGE_CLASSES[pos.costType]}`}
            >
              {pos.costType === 'direct_production'
                ? 'مستقیم'
                : pos.costType === 'indirect_production'
                  ? 'غیرمستقیم'
                  : 'اداری/فروش'}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-extrabold tabular-nums ${capStyle.bg} ${capStyle.text}`}
              title={`وضعیت ظرفیت: ${capStyle.label}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${capStyle.dot}`} />
              {toPersianDigits(occ.activeCount)} / {toPersianDigits(occ.capacity)} نفر
            </span>
          </div>

          {/* Quick hover actions (hidden in print) */}
          {!isPeriodLocked && (
            <div
              className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-1 print:hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                title="افزودن سمت زیرمجموعه"
                onClick={() => openAddModal(pos.id)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="ویرایش سمت"
                onClick={() => openEditModal(pos)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/50 transition-colors cursor-pointer"
              >
                <Edit2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="حذف / غیرفعال‌سازی"
                onClick={() => requestDeletePosition(pos)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Children connectors */}
        {node.children.length > 0 && (
          <div className="flex flex-col items-center">
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            <div className="relative flex items-start justify-center gap-5">
              {node.children.map((child, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === node.children.length - 1;
                const isOnly = node.children.length === 1;
                return (
                  <div key={child.position.id} className="relative flex flex-col items-center">
                    {!isOnly && (
                      <div
                        className="absolute top-0 h-px bg-slate-300 dark:bg-slate-600"
                        style={{
                          right: isFirst ? '50%' : '-10px',
                          left: isLast ? '50%' : '-10px',
                        }}
                      />
                    )}
                    <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
                    {renderTreeNode(child)}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 12mm; }
          body * { visibility: hidden; }
          .org-chart-print-area, .org-chart-print-area * { visibility: visible; }
          .org-chart-print-area {
            position: fixed;
            inset: 0;
            width: 100%;
            background: white !important;
            color: #0f172a !important;
            padding: 12px;
            overflow: visible !important;
          }
        }
      `}</style>

      {isPeriodLocked && (
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-xs font-bold print:hidden">
          <Lock className="w-4 h-4 shrink-0" />
          <span>
            این دوره مالی قفل است. چارت سازمانی و سمت‌ها در حالت فقط-خواندنی نمایش داده می‌شوند.
          </span>
        </div>
      )}

      <div className="print:hidden space-y-4">
        <KpiStrip items={kpiItems} />

        <UnifiedToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="جست‌وجو در عنوان، کد سمت، دپارتمان یا زیربخش..."
          onPrint={handlePrint}
          onAdd={() => openAddModal('')}
          addLabel="افزودن سمت جدید"
          addDisabled={isPeriodLocked}
          extraSecondaryActions={
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 p-1">
              <button
                type="button"
                onClick={() => setViewMode('tree')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  viewMode === 'tree'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>نمای درختی</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>نمای جدولی</span>
              </button>
            </div>
          }
        />

        <UnifiedFilterBar>
          <div className="flex flex-col gap-1 min-w-[160px]">
            <label className={UNIFIED_FILTER_LABEL_CLASS}>دپارتمان</label>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className={UNIFIED_FILTER_SELECT_CLASS}
            >
              <option value="">همه دپارتمان‌ها</option>
              {periodDepartments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1 min-w-[190px]">
            <label className={UNIFIED_FILTER_LABEL_CLASS}>نوع هزینه</label>
            <select
              value={costFilter}
              onChange={(e) => setCostFilter(e.target.value)}
              className={UNIFIED_FILTER_SELECT_CLASS}
            >
              <option value="">همه انواع هزینه</option>
              <option value="direct_production">{ORG_COST_TYPE_LABELS.direct_production}</option>
              <option value="indirect_production">
                {ORG_COST_TYPE_LABELS.indirect_production}
              </option>
              <option value="admin_sales">{ORG_COST_TYPE_LABELS.admin_sales}</option>
            </select>
          </div>

          <div className="flex flex-col gap-1 min-w-[140px]">
            <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت</label>
            <select
              value={activeFilter}
              onChange={(e) => setActiveFilter(e.target.value as 'all' | 'active' | 'inactive')}
              className={UNIFIED_FILTER_SELECT_CLASS}
            >
              <option value="all">همه</option>
              <option value="active">فقط فعال</option>
              <option value="inactive">فقط غیرفعال</option>
            </select>
          </div>

          {viewMode === 'tree' && (
            <div className="flex items-end gap-1.5 mr-auto">
              <ErpButton
                variant="secondary"
                size="sm"
                icon={ZoomOut}
                onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.1) * 10) / 10))}
                title="کوچک‌نمایی"
              />
              <span className="text-xs font-bold tabular-nums px-2 py-1.5 text-slate-700 dark:text-slate-300">
                {toPersianDigits(Math.round(zoom * 100))}٪
              </span>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={ZoomIn}
                onClick={() => setZoom((z) => Math.min(1.3, Math.round((z + 0.1) * 10) / 10))}
                title="بزرگ‌نمایی"
              />
              <ErpButton
                variant="ghost"
                size="sm"
                icon={RotateCcw}
                onClick={() => setZoom(1)}
                title="بازنشانی زوم"
              />
            </div>
          )}
        </UnifiedFilterBar>
      </div>

      {periodPositions.length === 0 ? (
        <EmptyPeriodState
          icon={Layers}
          title="هنوز سمتی در چارت سازمانی این دوره تعریف نشده است"
          description="می‌توانید سمت‌های سازمانی را به‌صورت درختی تعریف کنید یا از دوره مالی قبل انتقال دهید."
          onAdd={!isPeriodLocked ? () => openAddModal('') : undefined}
          addLabel="ایجاد اولین سمت"
          onCopyFromPeriod={!isPeriodLocked && onOpenCopyModal ? onOpenCopyModal : undefined}
        />
      ) : viewMode === 'tree' ? (
        <div className="org-chart-print-area rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 sm:p-6 overflow-x-auto">
          {/* Print Header (visible only on print) */}
          <div className="hidden print:flex items-center justify-between border-b border-slate-300 pb-3 mb-5">
            <div>
              <h1 className="text-lg font-black text-slate-900">چارت سازمانی مجموعه گاتان</h1>
              <p className="text-xs text-slate-600 mt-0.5">
                دوره مالی: {activePeriod?.name || activePeriodId}
              </p>
            </div>
            <div className="text-xs text-slate-600 tabular-nums">
              تاریخ چاپ: {toPersianDigits(getTodayJalali())}
            </div>
          </div>

          {orgTree.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              سمتی مطابق فیلترهای انتخاب‌شده یافت نشد.
            </div>
          ) : (
            <div
              className="min-w-max flex items-start justify-center gap-8 pb-4 transition-transform origin-top"
              style={{ transform: `scale(${zoom})` }}
            >
              {orgTree.map((root) => renderTreeNode(root))}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs text-right">
            <thead>
              <tr className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <th className="py-3 px-4 font-extrabold">کد</th>
                <th className="py-3 px-4 font-extrabold">عنوان سمت</th>
                <th className="py-3 px-4 font-extrabold">سمت مافوق</th>
                <th className="py-3 px-4 font-extrabold">دپارتمان / زیربخش</th>
                <th className="py-3 px-4 font-extrabold">نوع هزینه</th>
                <th className="py-3 px-4 font-extrabold">ظرفیت / شاغل</th>
                <th className="py-3 px-4 font-extrabold">حق مسئولیت پیش‌فرض</th>
                <th className="py-3 px-4 font-extrabold">وضعیت</th>
                <th className="py-3 px-4 font-extrabold text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredPositions.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    سمتی مطابق فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredPositions.map((pos) => {
                  const occ = occupancyMap.get(pos.id);
                  const capStyle = getCapacityStyle(occ?.status || 'understaffed');
                  const parentTitle = pos.parentId ? positionById.get(pos.parentId)?.title : '—';
                  const deptName = pos.departmentId ? deptById.get(pos.departmentId)?.name : '';
                  const secName = pos.productionSectionId
                    ? sectionById.get(pos.productionSectionId)?.name
                    : '';
                  return (
                    <tr
                      key={pos.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                        {pos.code || '—'}
                      </td>
                      <td className="py-3 px-4 font-bold text-slate-900 dark:text-slate-100">
                        <button
                          type="button"
                          onClick={() => setSelectedPositionId(pos.id)}
                          className="hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer text-right"
                        >
                          {pos.title}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                        {parentTitle || '—'}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                        {[deptName, secName].filter(Boolean).join(' / ') || '—'}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-lg border text-[10.5px] font-bold ${ORG_COST_TYPE_BADGE_CLASSES[pos.costType]}`}
                        >
                          {ORG_COST_TYPE_LABELS[pos.costType]}
                        </span>
                      </td>
                      <td className="py-3 px-4 tabular-nums">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-extrabold ${capStyle.bg} ${capStyle.text}`}
                        >
                          {toPersianDigits(occ?.activeCount || 0)} /{' '}
                          {toPersianDigits(occ?.capacity || pos.headcountCapacity)} نفر
                        </span>
                      </td>
                      <td className="py-3 px-4 tabular-nums text-slate-700 dark:text-slate-300">
                        {pos.defaultResponsibilityAllowance
                          ? `${formatWithCommas(pos.defaultResponsibilityAllowance)} ریال`
                          : '—'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText tone={pos.isActive ? 'success' : 'neutral'}>
                          {pos.isActive ? 'فعال' : 'غیرفعال'}
                        </StatusText>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex justify-center">
                          <RowActions
                            onEdit={!isPeriodLocked ? () => openEditModal(pos) : undefined}
                            onDelete={!isPeriodLocked ? () => requestDeletePosition(pos) : undefined}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Add / Edit Position Modal */}
      <UnifiedModal
        open={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        title={form.id ? 'ویرایش سمت سازمانی' : 'افزودن سمت سازمانی جدید'}
        subtitle={`دوره مالی: ${activePeriod?.name || activePeriodId}`}
        icon={GitBranch}
        maxWidth="2xl"
        onSave={handleSavePosition}
        saveLabel={form.id ? 'ذخیره تغییرات' : 'ثبت سمت'}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-right" dir="rtl">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              عنوان سمت <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="مثلاً: استادکار خشک‌کاری"
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              کد اختیاری سمت
            </label>
            <input
              type="text"
              value={form.code}
              onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
              placeholder="مثلاً: POS-101"
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              سمت مافوق (ساختار درختی)
            </label>
            <SearchableSelect
              options={parentOptions}
              value={form.parentId}
              onChange={(val) => setForm((f) => ({ ...f, parentId: val }))}
              placeholder="انتخاب سمت مافوق..."
              usePortal
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              دپارتمان اصلی
            </label>
            <SearchableSelect
              options={deptOptions}
              value={form.departmentId}
              onChange={(val) =>
                setForm((f) => ({
                  ...f,
                  departmentId: val,
                  productionSectionId:
                    f.productionSectionId &&
                    sectionById.get(f.productionSectionId)?.departmentCategoryId &&
                    sectionById.get(f.productionSectionId)?.departmentCategoryId !== val
                      ? ''
                      : f.productionSectionId,
                }))
              }
              placeholder="انتخاب دپارتمان..."
              usePortal
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              زیربخش تولید (اختیاری)
            </label>
            <SearchableSelect
              options={sectionOptions}
              value={form.productionSectionId}
              onChange={(val) => setForm((f) => ({ ...f, productionSectionId: val }))}
              placeholder="انتخاب زیربخش تولید..."
              usePortal
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              نوع شغل / هزینه (حسابداری و COGS)
            </label>
            <select
              value={form.costType}
              onChange={(e) =>
                setForm((f) => ({ ...f, costType: e.target.value as OrgPositionCostType }))
              }
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            >
              <option value="direct_production">{ORG_COST_TYPE_LABELS.direct_production}</option>
              <option value="indirect_production">
                {ORG_COST_TYPE_LABELS.indirect_production}
              </option>
              <option value="admin_sales">{ORG_COST_TYPE_LABELS.admin_sales}</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              ظرفیت مصوب نفرات (حداقل ۱)
            </label>
            <input
              type="number"
              min={1}
              value={form.headcountCapacity}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  headcountCapacity: Math.max(1, parseInt(e.target.value, 10) || 1),
                }))
              }
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              حق مسئولیت / سرپرستی پیش‌فرض (ریال - اختیاری)
            </label>
            <RialInput
              value={form.defaultResponsibilityAllowance}
              hideZero
              placeholder="مثلاً ۱۰,۰۰۰,۰۰۰"
              onValueChange={(num) =>
                setForm((f) => ({ ...f, defaultResponsibilityAllowance: num }))
              }
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </div>

          <div className="flex items-center gap-2 pt-5">
            <input
              id="org-pos-active"
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
              className="w-4 h-4 accent-rose-600 rounded"
            />
            <label
              htmlFor="org-pos-active"
              className="text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              سمت فعال و قابل انتخاب در قراردادها
            </label>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              شرح وظایف کوتاه (پیشنهاد خودکار در قرارداد)
            </label>
            <textarea
              rows={3}
              value={form.jobSummary}
              onChange={(e) => setForm((f) => ({ ...f, jobSummary: e.target.value }))}
              placeholder="خلاصه مسئولیت‌ها و وظایف اصلی این سمت..."
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </div>
        </div>
      </UnifiedModal>

      {/* Position Occupants Modal */}
      <UnifiedModal
        open={Boolean(selectedPosition)}
        onClose={() => setSelectedPositionId(null)}
        title={selectedPosition ? `پرسنل شاغل در سمت «${selectedPosition.title}»` : ''}
        subtitle={
          selectedOccupancy
            ? `${toPersianDigits(selectedOccupancy.activeCount)} از ${toPersianDigits(selectedOccupancy.capacity)} نفر ظرفیت مصوب`
            : undefined
        }
        icon={Users}
        maxWidth="lg"
        footer={
          selectedPosition && (
            <div className="flex items-center justify-between gap-2 w-full flex-wrap">
              <div className="flex items-center gap-2">
                {!isPeriodLocked && (
                  <>
                    <ErpButton
                      variant="secondary"
                      icon={Edit2}
                      onClick={() => {
                        setSelectedPositionId(null);
                        openEditModal(selectedPosition);
                      }}
                    >
                      ویرایش سمت
                    </ErpButton>
                    <ErpButton
                      variant="secondary"
                      icon={Plus}
                      onClick={() => {
                        setSelectedPositionId(null);
                        openAddModal(selectedPosition.id);
                      }}
                    >
                      افزودن زیرمجموعه
                    </ErpButton>
                  </>
                )}
              </div>
              <ErpButton variant="ghost" onClick={() => setSelectedPositionId(null)}>
                بستن
              </ErpButton>
            </div>
          )
        }
      >
        {selectedPosition && (
          <div className="space-y-4 text-right" dir="rtl">
            {selectedPosition.jobSummary && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                <span className="font-bold text-slate-800 dark:text-slate-200">شرح وظایف: </span>
                {selectedPosition.jobSummary}
              </div>
            )}
            {selectedOccupancy && selectedOccupancy.occupants.length > 0 ? (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                {selectedOccupancy.occupants.map((occ) => (
                  <li
                    key={occ.contractId}
                    className="p-3 bg-white dark:bg-slate-900 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
                        <UserCheck className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {occ.fullName}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          کد پرسنلی: {toPersianDigits(occ.employeeCode)}
                        </div>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {occ.contractStartDate && occ.contractEndDate
                        ? `${toPersianDigits(occ.contractStartDate)} تا ${toPersianDigits(occ.contractEndDate)}`
                        : 'قرارداد فعال'}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-300 dark:border-slate-700">
                هنوز پرسنل فعالی با قرارداد متصل به این سمت ثبت نشده است.
              </div>
            )}
          </div>
        )}
      </UnifiedModal>

      {/* Delete Protection Modal */}
      <UnifiedModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="مدیریت حذف / غیرفعال‌سازی سمت"
        icon={AlertTriangle}
        maxWidth="lg"
        footer={
          deleteTarget && deleteProtection ? (
            <div className="flex items-center justify-end gap-2 flex-wrap w-full">
              <ErpButton variant="ghost" onClick={() => setDeleteTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton
                variant="secondary"
                icon={Ban}
                onClick={handleDeactivateDeleteTarget}
              >
                غیرفعال‌سازی سمت
              </ErpButton>
              {deleteProtection.totalContractCount === 0 && (
                <ErpButton
                  variant="danger"
                  icon={Trash2}
                  onClick={handleReparentAndDelete}
                >
                  {deleteProtection.childCount > 0 ? 'انتقال زیرمجموعه‌ها و حذف' : 'حذف نهایی'}
                </ErpButton>
              )}
            </div>
          ) : undefined
        }
      >
        {deleteTarget && deleteProtection && (
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="p-3.5 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 space-y-1">
              <div className="font-black">سمت: «{deleteTarget.title}»</div>
              {deleteProtection.canHardDelete ? (
                <p>این سمت هیچ زیرمجموعه یا قرارداد متصلی در این دوره ندارد و می‌توانید آن را حذف کنید.</p>
              ) : (
                <ul className="list-disc pr-5 space-y-1 mt-1">
                  {deleteProtection.childCount > 0 && (
                    <li>
                      دارای <strong>{toPersianDigits(deleteProtection.childCount)} سمت زیرمجموعه</strong>{' '}
                      است. پیش از حذف می‌توانید آن‌ها را به سمت دیگری منتقل کنید.
                    </li>
                  )}
                  {deleteProtection.totalContractCount > 0 && (
                    <li>
                      به{' '}
                      <strong>{toPersianDigits(deleteProtection.totalContractCount)} قرارداد پرسنلی</strong>{' '}
                      (از جمله {toPersianDigits(deleteProtection.activeContractCount)} فعال) متصل است.
                      برای حفظ یکپارچگی سوابق، به‌جای حذف از گزینه «غیرفعال‌سازی» استفاده کنید.
                    </li>
                  )}
                </ul>
              )}
            </div>

            {deleteProtection.totalContractCount === 0 && deleteProtection.childCount > 0 && (
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  انتقال زیرمجموعه‌ها به سمت:
                </label>
                <SearchableSelect
                  options={[
                    { value: '', label: '— تبدیل به ریشه چارت (بدون مافوق) —' },
                    ...periodPositions
                      .filter(
                        (p) =>
                          p.id !== deleteTarget.id &&
                          !getDescendantPositionIds(periodPositions, deleteTarget.id).has(p.id)
                      )
                      .map((p) => ({ value: p.id, label: p.title, subLabel: p.code })),
                  ]}
                  value={reparentTargetId}
                  onChange={setReparentTargetId}
                  placeholder="انتخاب سمت مقصد..."
                  usePortal
                />
              </div>
            )}
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};
