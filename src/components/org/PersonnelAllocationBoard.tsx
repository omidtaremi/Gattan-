/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  GripVertical,
  Lock,
  PieChart,
  Plus,
  Scale,
  Trash2,
  Unlink,
  Users,
} from 'lucide-react';
import type {
  AppDatabase,
  Department,
  Personnel,
  PersonnelAllocation,
  ProductionSection,
} from '../../types';
import { matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  assignEmployeeSingleDestination,
  computeEmployeeAllocationSummary,
  computeSectionStaffingMap,
  getEffectiveSharePercent,
  getPeriodOrgPositions,
  normalizeEmployeeAllocationShares,
  replaceEmployeeSplitAllocations,
  unassignEmployeeInPeriod,
} from '../../utils/orgChartEngine';
import {
  getPeriodPersonnelCapabilities,
  setPeriodPersonnelCapabilities,
} from '../../utils/periodIsolation';
import {
  ErpButton,
  KpiStrip,
  UNIFIED_FILTER_LABEL_CLASS,
  UNIFIED_FILTER_SELECT_CLASS,
  UnifiedFilterBar,
  UnifiedModal,
  UnifiedToolbar,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
import { useErpFeedback } from '../ui/ToastContext';

export interface PersonnelAllocationBoardProps {
  db: AppDatabase;
  activePeriodId: string;
  isPeriodLocked: boolean;
  onUpdateDb: (updated: AppDatabase) => void;
}

interface SplitRowDraft {
  key: string;
  departmentCategoryId: string;
  productionSectionId: string;
  sharePercent: number;
}

type StatusFilter = 'all' | 'unassigned' | 'assigned' | 'invalid_share';

export const PersonnelAllocationBoard: React.FC<PersonnelAllocationBoardProps> = ({
  db,
  activePeriodId,
  isPeriodLocked,
  onUpdateDb,
}) => {
  const feedback = useErpFeedback();
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Drag & Drop state
  const [draggingEmpCode, setDraggingEmpCode] = useState<string | null>(null);
  const [activeDropZone, setActiveDropZone] = useState<string | null>(null);

  // Transfer / Split modal state
  const [splitEmpCode, setSplitEmpCode] = useState<string | null>(null);
  const [splitRows, setSplitRows] = useState<SplitRowDraft[]>([]);
  const [autoAddCapability, setAutoAddCapability] = useState<boolean>(true);

  const activePeriod = useMemo(
    () => (db.periods || []).find((p) => p.id === activePeriodId),
    [db.periods, activePeriodId]
  );

  const periodPersonnel = useMemo<Personnel[]>(
    () =>
      (db.personnel || []).filter(
        (p) => p && p.periodId === activePeriodId && p.isActive !== false && p.employeeCode
      ),
    [db.personnel, activePeriodId]
  );

  const activeEmployeeCodes = useMemo(
    () => new Set(periodPersonnel.map((p) => String(p.employeeCode || '').trim())),
    [periodPersonnel]
  );

  const periodDepartments = useMemo<Department[]>(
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

  const periodOrgPositions = useMemo(
    () => getPeriodOrgPositions(db, activePeriodId),
    [db.orgPositions, activePeriodId]
  );

  const posById = useMemo(
    () => new Map(periodOrgPositions.map((p) => [p.id, p])),
    [periodOrgPositions]
  );

  const activeContractByEmpCode = useMemo(() => {
    const map = new Map<string, string>();
    (db.personnelContracts || [])
      .filter((c) => c && c.periodId === activePeriodId && c.isActive !== false)
      .forEach((c) => {
        const code = String(c.employeeCode || '').trim();
        if (code && c.positionId) {
          map.set(code, c.positionId);
        }
      });
    return map;
  }, [db.personnelContracts, activePeriodId]);

  const getEmployeeDisplayRole = (emp: Personnel): string => {
    const posId = activeContractByEmpCode.get(String(emp.employeeCode || '').trim());
    if (posId && posById.has(posId)) {
      return posById.get(posId)!.title;
    }
    return emp.role || '—';
  };

  const getEmployeeFullName = (emp: Personnel): string =>
    emp.fullName || `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || emp.employeeCode;

  const allAllocations = useMemo<PersonnelAllocation[]>(
    () => (Array.isArray(db.personnelAllocations) ? db.personnelAllocations : []),
    [db.personnelAllocations]
  );

  const summaryByEmpCode = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeEmployeeAllocationSummary>>();
    for (const emp of periodPersonnel) {
      const code = String(emp.employeeCode || '').trim();
      map.set(code, computeEmployeeAllocationSummary(code, allAllocations, activePeriodId));
    }
    return map;
  }, [periodPersonnel, allAllocations, activePeriodId]);

  const sectionStaffingMap = useMemo(
    () =>
      computeSectionStaffingMap(
        periodSections,
        allAllocations,
        activeEmployeeCodes,
        activePeriodId
      ),
    [periodSections, allAllocations, activeEmployeeCodes, activePeriodId]
  );

  const roleFilterOptions = useMemo(() => {
    const set = new Set<string>();
    for (const emp of periodPersonnel) {
      const role = getEmployeeDisplayRole(emp);
      if (role && role !== '—') set.add(role);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fa'));
  }, [periodPersonnel, activeContractByEmpCode, posById]);

  const filteredPersonnel = useMemo(() => {
    const q = searchQuery.trim();
    return periodPersonnel.filter((emp) => {
      const code = String(emp.employeeCode || '').trim();
      const name = getEmployeeFullName(emp);
      const role = getEmployeeDisplayRole(emp);
      const summary = summaryByEmpCode.get(code);

      if (roleFilter && role !== roleFilter) return false;
      if (statusFilter === 'unassigned' && summary?.isAssigned) return false;
      if (statusFilter === 'assigned' && !summary?.isAssigned) return false;
      if (statusFilter === 'invalid_share' && !summary?.isInvalidShare) return false;

      if (q) {
        return (
          matchPersianString(name, q) ||
          matchPersianString(code, q) ||
          matchPersianString(role, q)
        );
      }
      return true;
    });
  }, [periodPersonnel, searchQuery, roleFilter, statusFilter, summaryByEmpCode, activeContractByEmpCode, posById]);

  const filteredCodeSet = useMemo(
    () => new Set(filteredPersonnel.map((p) => String(p.employeeCode || '').trim())),
    [filteredPersonnel]
  );

  const empByCode = useMemo(
    () => new Map(periodPersonnel.map((p) => [String(p.employeeCode || '').trim(), p])),
    [periodPersonnel]
  );

  const unassignedEmployees = useMemo(
    () =>
      filteredPersonnel.filter((emp) => {
        const summary = summaryByEmpCode.get(String(emp.employeeCode || '').trim());
        return !summary?.isAssigned;
      }),
    [filteredPersonnel, summaryByEmpCode]
  );

  const sectionsByDeptId = useMemo(() => {
    const map = new Map<string, ProductionSection[]>();
    for (const sec of periodSections) {
      if (!sec.departmentCategoryId) continue;
      const arr = map.get(sec.departmentCategoryId) || [];
      arr.push(sec);
      map.set(sec.departmentCategoryId, arr);
    }
    return map;
  }, [periodSections]);

  const kpiItems = useMemo(() => {
    let assigned = 0;
    let unassigned = 0;
    let invalidShare = 0;
    for (const emp of periodPersonnel) {
      const s = summaryByEmpCode.get(String(emp.employeeCode || '').trim());
      if (!s?.isAssigned) unassigned += 1;
      else {
        assigned += 1;
        if (s.isInvalidShare) invalidShare += 1;
      }
    }
    return [
      { label: 'کل پرسنل فعال', value: toPersianDigits(periodPersonnel.length) },
      {
        label: 'تخصیص‌یافته',
        value: toPersianDigits(assigned),
        tone: 'success' as const,
      },
      {
        label: 'بدون تخصیص',
        value: toPersianDigits(unassigned),
        tone: unassigned > 0 ? ('warning' as const) : ('default' as const),
      },
      {
        label: 'تخصیص ناقص ≠ ۱۰۰٪',
        value: toPersianDigits(invalidShare),
        tone: invalidShare > 0 ? ('danger' as const) : ('default' as const),
      },
    ];
  }, [periodPersonnel, summaryByEmpCode]);

  const deptSelectOptions = useMemo(
    () => periodDepartments.map((d) => ({ value: d.id, label: d.name })),
    [periodDepartments]
  );

  const getSectionOptionsForDept = (deptId: string) => [
    { value: '', label: '— تخصیص مستقیم به دپارتمان —' },
    ...(sectionsByDeptId.get(deptId) || []).map((s) => ({
      value: s.id,
      label: s.name,
    })),
  ];

  const appendCapabilitiesIfEnabled = (
    baseDb: AppDatabase,
    empCode: string,
    sectionIds: string[]
  ): AppDatabase => {
    if (!autoAddCapability) return baseDb;
    const validIds = Array.from(new Set(sectionIds.map((id) => String(id || '').trim()).filter(Boolean)));
    if (validIds.length === 0) return baseDb;

    const currentMap = getPeriodPersonnelCapabilities(baseDb, activePeriodId) || {};
    const existingMapCaps = Array.isArray(currentMap[empCode]) ? currentMap[empCode] : [];
    const nextMapCaps = Array.from(new Set([...existingMapCaps, ...validIds]));

    let dbWithMap = baseDb;
    if (nextMapCaps.length !== existingMapCaps.length) {
      dbWithMap = setPeriodPersonnelCapabilities(baseDb, activePeriodId, {
        ...currentMap,
        [empCode]: nextMapCaps,
      });
    }

    const updatedPersonnel = (dbWithMap.personnel || []).map((p) => {
      if (p.periodId === activePeriodId && p.employeeCode === empCode) {
        const existingEmpCaps = Array.isArray(p.capabilities) ? p.capabilities : [];
        const merged = Array.from(new Set([...existingEmpCaps, ...validIds]));
        return merged.length !== existingEmpCaps.length ? { ...p, capabilities: merged } : p;
      }
      return p;
    });

    return { ...dbWithMap, personnel: updatedPersonnel };
  };

  // Atomic updates scoped strictly to activePeriodId
  const handleDropToDestination = (
    empCode: string,
    departmentCategoryId: string,
    productionSectionId?: string
  ) => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است و امکان تغییر تخصیص وجود ندارد.');
      return;
    }
    const next = assignEmployeeSingleDestination(
      allAllocations,
      activePeriodId,
      empCode,
      departmentCategoryId,
      productionSectionId
    );
    const updatedDb = appendCapabilitiesIfEnabled(
      { ...db, personnelAllocations: next },
      empCode,
      productionSectionId ? [productionSectionId] : []
    );
    onUpdateDb(updatedDb);
    const empName = empByCode.get(empCode) ? getEmployeeFullName(empByCode.get(empCode)!) : empCode;
    const deptName = periodDepartments.find((d) => d.id === departmentCategoryId)?.name || '';
    const secName = productionSectionId
      ? periodSections.find((s) => s.id === productionSectionId)?.name || ''
      : '';
    feedback.success(
      `«${empName}» به ${secName ? `${deptName} / ${secName}` : deptName} منتقل شد.`
    );
  };

  const handleDropToUnassigned = (empCode: string) => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است.');
      return;
    }
    const next = unassignEmployeeInPeriod(allAllocations, activePeriodId, empCode);
    onUpdateDb({ ...db, personnelAllocations: next });
    feedback.success('تخصیص پرسنل در این دوره لغو شد.');
  };

  const handleNormalizeEmployee = (empCode: string) => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است.');
      return;
    }
    const next = normalizeEmployeeAllocationShares(allAllocations, empCode, activePeriodId);
    onUpdateDb({ ...db, personnelAllocations: next });
    feedback.success('سهم‌های پرسنل به مجموع ۱۰۰٪ نرمال‌سازی شد.');
  };

  const openSplitModal = (empCode: string) => {
    if (isPeriodLocked) {
      feedback.warning('دوره مالی فعال قفل است.');
      return;
    }
    const summary = summaryByEmpCode.get(empCode);
    if (summary && summary.allocations.length > 0) {
      const equalFallback = Math.round(100 / summary.allocations.length);
      setSplitRows(
        summary.allocations.map((a, idx) => ({
          key: `${a.id}-${idx}`,
          departmentCategoryId: a.departmentCategoryId,
          productionSectionId: a.productionSectionId || '',
          sharePercent:
            summary.allocations.length > 1 &&
            summary.allocations.every((x) => x.sharePercent === undefined)
              ? equalFallback
              : getEffectiveSharePercent(a),
        }))
      );
    } else {
      setSplitRows([
        {
          key: `row-${Date.now()}`,
          departmentCategoryId: periodDepartments[0]?.id || '',
          productionSectionId: '',
          sharePercent: 100,
        },
      ]);
    }
    setSplitEmpCode(empCode);
  };

  const splitTotalPercent = useMemo(
    () =>
      Math.round(
        splitRows.reduce((sum, r) => sum + (Number(r.sharePercent) || 0), 0) * 100
      ) / 100,
    [splitRows]
  );

  const handleNormalizeDraftRows = () => {
    if (splitRows.length === 0) return;
    const weights = splitRows.map((r) => (Number(r.sharePercent) > 0 ? Number(r.sharePercent) : 1));
    const total = weights.reduce((s, w) => s + w, 0);
    const scaled = weights.map((w) => Math.floor((w / total) * 100));
    let remainder = 100 - scaled.reduce((s, v) => s + v, 0);
    const order = weights
      .map((w, i) => ({ i, frac: (w / total) * 100 - scaled[i] }))
      .sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < order.length && remainder > 0; k++) {
      scaled[order[k].i] += 1;
      remainder -= 1;
    }
    setSplitRows((prev) => prev.map((r, i) => ({ ...r, sharePercent: scaled[i] })));
  };

  const handleSaveSplit = () => {
    if (!splitEmpCode || isPeriodLocked) return;
    const validRows = splitRows.filter(
      (r) => r.departmentCategoryId && Number(r.sharePercent) > 0
    );
    if (validRows.length === 0) {
      feedback.warning('حداقل یک دپارتمان با درصد سهم بزرگ‌تر از صفر وارد کنید.');
      return;
    }
    const next = replaceEmployeeSplitAllocations(
      allAllocations,
      activePeriodId,
      splitEmpCode,
      validRows.map((r) => ({
        departmentCategoryId: r.departmentCategoryId,
        productionSectionId: r.productionSectionId || undefined,
        sharePercent: Number(r.sharePercent),
      }))
    );
    const updatedDb = appendCapabilitiesIfEnabled(
      { ...db, personnelAllocations: next },
      splitEmpCode,
      validRows.map((r) => r.productionSectionId).filter(Boolean)
    );
    onUpdateDb(updatedDb);
    const sum = Math.round(validRows.reduce((s, r) => s + Number(r.sharePercent), 0) * 100) / 100;
    if (Math.abs(sum - 100) > 0.01) {
      feedback.warning(
        `تخصیص ذخیره شد، اما مجموع سهم‌ها (${toPersianDigits(sum)}٪) با ۱۰۰٪ برابر نیست.`
      );
    } else {
      feedback.success('تخصیص و تقسیم سهم پرسنل ذخیره شد.');
    }
    setSplitEmpCode(null);
  };

  const renderEmployeeCard = (emp: Personnel, currentAlloc?: PersonnelAllocation) => {
    const code = String(emp.employeeCode || '').trim();
    const summary = summaryByEmpCode.get(code);
    const roleLabel = getEmployeeDisplayRole(emp);
    const sharePct = currentAlloc ? getEffectiveSharePercent(currentAlloc) : 0;
    const isMulti = (summary?.allocations.length || 0) > 1;
    const isInvalid = Boolean(summary?.isInvalidShare);

    return (
      <div
        key={currentAlloc ? `${code}-${currentAlloc.id}` : code}
        draggable={!isPeriodLocked}
        onDragStart={(e) => {
          if (isPeriodLocked) {
            e.preventDefault();
            return;
          }
          setDraggingEmpCode(code);
          e.dataTransfer.setData('text/plain', code);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          setDraggingEmpCode(null);
          setActiveDropZone(null);
        }}
        className={`group rounded-xl border p-2.5 transition-all select-none ${
          isInvalid
            ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-400 dark:border-amber-600/70'
            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-rose-400 dark:hover:border-rose-500/70'
        } ${!isPeriodLocked ? 'cursor-grab active:cursor-grabbing' : ''} ${
          draggingEmpCode === code ? 'opacity-50 ring-2 ring-rose-500' : ''
        }`}
      >
        <div className="flex items-start gap-2">
          {!isPeriodLocked && (
            <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                {getEmployeeFullName(emp)}
              </div>
              {currentAlloc && (isMulti || sharePct !== 100) && (
                <span className="text-[10.5px] font-black tabular-nums px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-700 dark:text-rose-300 shrink-0">
                  {toPersianDigits(sharePct)}٪
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5 tabular-nums">
              {toPersianDigits(code)} · {roleLabel}
            </div>
          </div>
        </div>

        {isInvalid && summary && (
          <div className="mt-2 flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 text-[10.5px] font-bold">
            <span className="inline-flex items-center gap-1 tabular-nums">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              مجموع: {toPersianDigits(summary.totalSharePercent)}٪
            </span>
            {!isPeriodLocked && (
              <button
                type="button"
                onClick={() => handleNormalizeEmployee(code)}
                className="underline hover:no-underline cursor-pointer shrink-0"
              >
                نرمال‌سازی
              </button>
            )}
          </div>
        )}

        {!isPeriodLocked && (
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => openSplitModal(code)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
            >
              <ArrowLeftRight className="w-3 h-3" />
              <span>انتقال / تقسیم سهم</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  const makeDropHandlers = (zoneKey: string, onDropCode: (code: string) => void) => ({
    onDragOver: (e: React.DragEvent) => {
      if (isPeriodLocked) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (activeDropZone !== zoneKey) setActiveDropZone(zoneKey);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        if (activeDropZone === zoneKey) setActiveDropZone(null);
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (isPeriodLocked) return;
      e.preventDefault();
      const code = e.dataTransfer.getData('text/plain') || draggingEmpCode;
      setActiveDropZone(null);
      setDraggingEmpCode(null);
      if (code) onDropCode(code);
    },
  });

  const periodAllocs = useMemo(
    () => allAllocations.filter((a) => a && a.periodId === activePeriodId),
    [allAllocations, activePeriodId]
  );

  const splitEmployee = splitEmpCode ? empByCode.get(splitEmpCode) : undefined;

  return (
    <div className="space-y-5 text-right" dir="rtl">
      {isPeriodLocked && (
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-xs font-bold">
          <Lock className="w-4 h-4 shrink-0" />
          <span>
            این دوره مالی قفل است. جابه‌جایی و تغییر تخصیص پرسنل غیرفعال بوده و بُرد فقط-خواندنی است.
          </span>
        </div>
      )}

      <KpiStrip items={kpiItems} />

      <UnifiedToolbar
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="جست‌وجو بر اساس نام، کد پرسنلی یا سمت..."
      />

      <UnifiedFilterBar>
        <div className="flex flex-col gap-1 min-w-[180px]">
          <label className={UNIFIED_FILTER_LABEL_CLASS}>سمت سازمانی</label>
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className={UNIFIED_FILTER_SELECT_CLASS}
          >
            <option value="">همه سمت‌ها</option>
            {roleFilterOptions.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1 min-w-[180px]">
          <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت تخصیص</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className={UNIFIED_FILTER_SELECT_CLASS}
          >
            <option value="all">همه پرسنل</option>
            <option value="unassigned">بدون تخصیص</option>
            <option value="assigned">تخصیص‌یافته</option>
            <option value="invalid_share">تخصیص ناقص (≠ ۱۰۰٪)</option>
          </select>
        </div>

        <label className="flex items-center gap-2 self-end pb-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoAddCapability}
            onChange={(e) => setAutoAddCapability(e.target.checked)}
            className="rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
          />
          <span>افزودن خودکار زیربخش به توانمندی پرسنل</span>
        </label>
      </UnifiedFilterBar>

      {periodDepartments.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center text-xs text-slate-500 dark:text-slate-400">
          هنوز دپارتمانی در دوره مالی «{activePeriod?.name || activePeriodId}» تعریف نشده است. ابتدا
          دپارتمان‌های تولید را ایجاد کنید.
        </div>
      ) : (
        <div className="flex flex-col lg:flex-row gap-4 items-start overflow-x-auto pb-2">
          {/* Fixed Column: Unassigned Employees */}
          <div
            {...makeDropHandlers('unassigned', handleDropToUnassigned)}
            className={`w-full lg:w-72 shrink-0 rounded-2xl border p-3.5 space-y-3 transition-colors ${
              activeDropZone === 'unassigned'
                ? 'border-rose-500 bg-rose-50/70 dark:bg-rose-950/30 ring-2 ring-rose-500/40'
                : 'border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-slate-950/60'
            }`}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-amber-200/80 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-black text-amber-900 dark:text-amber-300">
                <Users className="w-4 h-4 shrink-0" />
                <span>پرسنل بدون تخصیص</span>
              </div>
              <span className="text-[11px] font-black tabular-nums px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-800 dark:text-amber-200">
                {toPersianDigits(unassignedEmployees.length)}
              </span>
            </div>
            <div className="space-y-2 max-h-[60vh] overflow-y-auto pl-0.5">
              {unassignedEmployees.length === 0 ? (
                <div className="py-6 text-center text-[11px] text-slate-500 dark:text-slate-400">
                  همه پرسنل فیلترشده تخصیص یافته‌اند.
                </div>
              ) : (
                unassignedEmployees.map((emp) => renderEmployeeCard(emp))
              )}
            </div>
          </div>

          {/* Department Columns */}
          <div className="flex-1 flex flex-col md:flex-row gap-4 min-w-0">
            {periodDepartments.map((dept) => {
              const directAllocs = periodAllocs.filter(
                (a) =>
                  a.departmentCategoryId === dept.id &&
                  !a.productionSectionId &&
                  filteredCodeSet.has(String(a.employeeCode || '').trim())
              );
              const deptSections = sectionsByDeptId.get(dept.id) || [];
              const deptZoneKey = `dept:${dept.id}`;

              const uniqueDeptEmps = new Set(
                periodAllocs
                  .filter(
                    (a) =>
                      a.departmentCategoryId === dept.id &&
                      activeEmployeeCodes.has(String(a.employeeCode || '').trim())
                  )
                  .map((a) => String(a.employeeCode || '').trim())
              );

              return (
                <div
                  key={dept.id}
                  className="w-full md:w-80 shrink-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                    <div className="flex items-center gap-2 min-w-0">
                      <Building2 className="w-4 h-4 text-rose-500 shrink-0" />
                      <h4 className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                        {dept.name}
                      </h4>
                    </div>
                    <span className="text-[11px] font-bold tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                      {toPersianDigits(uniqueDeptEmps.size)} نفر
                    </span>
                  </div>

                  {/* Direct department drop zone */}
                  <div
                    {...makeDropHandlers(deptZoneKey, (code) =>
                      handleDropToDestination(code, dept.id, undefined)
                    )}
                    className={`rounded-xl border border-dashed p-2.5 space-y-2 transition-colors min-h-[76px] ${
                      activeDropZone === deptZoneKey
                        ? 'border-rose-500 bg-rose-50/70 dark:bg-rose-950/30 ring-2 ring-rose-500/40'
                        : 'border-slate-300 dark:border-slate-700 bg-white/50 dark:bg-slate-900/40'
                    }`}
                  >
                    <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                      تخصیص مستقیم به دپارتمان ({toPersianDigits(directAllocs.length)})
                    </div>
                    {directAllocs.map((alloc) => {
                      const emp = empByCode.get(String(alloc.employeeCode || '').trim());
                      return emp ? renderEmployeeCard(emp, alloc) : null;
                    })}
                  </div>

                  {/* Nested Production Sections */}
                  {deptSections.map((sec) => {
                    const secZoneKey = `sec:${dept.id}:${sec.id}`;
                    const secAllocs = periodAllocs.filter(
                      (a) =>
                        a.productionSectionId === sec.id &&
                        filteredCodeSet.has(String(a.employeeCode || '').trim())
                    );
                    const stat = sectionStaffingMap.get(sec.id) || {
                      sectionId: sec.id,
                      minStaff: Math.max(0, Number(sec.minStaff || 0)),
                      headcount: 0,
                      weightedFte: 0,
                      isUnderstaffed: false,
                    };

                    return (
                      <div
                        key={sec.id}
                        {...makeDropHandlers(secZoneKey, (code) =>
                          handleDropToDestination(code, dept.id, sec.id)
                        )}
                        className={`rounded-xl border p-2.5 space-y-2 transition-colors ${
                          activeDropZone === secZoneKey
                            ? 'border-rose-500 bg-rose-50/70 dark:bg-rose-950/30 ring-2 ring-rose-500/40'
                            : stat.isUnderstaffed
                              ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50/30 dark:bg-rose-950/15'
                              : 'border-emerald-200 dark:border-emerald-800/60 bg-white dark:bg-slate-900/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-200 truncate">
                            {sec.name}
                          </span>
                          <span
                            className={`text-[10.5px] font-extrabold tabular-nums px-2 py-0.5 rounded-lg border shrink-0 ${
                              stat.isUnderstaffed
                                ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            }`}
                          >
                            {toPersianDigits(stat.headcount)}
                            {stat.minStaff > 0 ? ` / ${toPersianDigits(stat.minStaff)}` : ''} نفر
                          </span>
                        </div>
                        {secAllocs.length === 0 ? (
                          <div className="py-2 text-center text-[10.5px] text-slate-400 dark:text-slate-500">
                            پرسنل را اینجا رها کنید
                          </div>
                        ) : (
                          secAllocs.map((alloc) => {
                            const emp = empByCode.get(String(alloc.employeeCode || '').trim());
                            return emp ? renderEmployeeCard(emp, alloc) : null;
                          })
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Transfer / Split Share Modal */}
      <UnifiedModal
        open={Boolean(splitEmpCode)}
        onClose={() => setSplitEmpCode(null)}
        title={
          splitEmployee
            ? `انتقال و تقسیم سهم — ${getEmployeeFullName(splitEmployee)}`
            : 'انتقال و تقسیم سهم'
        }
        subtitle={
          splitEmployee
            ? `کد پرسنلی: ${toPersianDigits(splitEmployee.employeeCode)}`
            : undefined
        }
        icon={PieChart}
        maxWidth="2xl"
        footer={
          <div className="flex items-center justify-between gap-2 flex-wrap w-full">
            <ErpButton
              variant="secondary"
              icon={Unlink}
              onClick={() => {
                if (splitEmpCode) handleDropToUnassigned(splitEmpCode);
                setSplitEmpCode(null);
              }}
            >
              بازگشت به بدون تخصیص
            </ErpButton>
            <div className="flex items-center gap-2">
              <ErpButton variant="ghost" onClick={() => setSplitEmpCode(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" onClick={handleSaveSplit}>
                ذخیره تخصیص
              </ErpButton>
            </div>
          </div>
        }
      >
        <div className="space-y-4 text-right" dir="rtl">
          <div className="space-y-3">
            {splitRows.map((row) => (
              <div
                key={row.key}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 items-end"
              >
                <div className="sm:col-span-5 space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    دپارتمان
                  </label>
                  <SearchableSelect
                    options={deptSelectOptions}
                    value={row.departmentCategoryId}
                    onChange={(val) =>
                      setSplitRows((prev) =>
                        prev.map((r) =>
                          r.key === row.key
                            ? { ...r, departmentCategoryId: val, productionSectionId: '' }
                            : r
                        )
                      )
                    }
                    placeholder="انتخاب دپارتمان..."
                    usePortal
                  />
                </div>

                <div className="sm:col-span-4 space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    زیربخش تولید (اختیاری)
                  </label>
                  <SearchableSelect
                    options={getSectionOptionsForDept(row.departmentCategoryId)}
                    value={row.productionSectionId}
                    onChange={(val) =>
                      setSplitRows((prev) =>
                        prev.map((r) =>
                          r.key === row.key ? { ...r, productionSectionId: val } : r
                        )
                      )
                    }
                    placeholder="مستقیم دپارتمان..."
                    usePortal
                  />
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    سهم (٪)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={row.sharePercent}
                    onChange={(e) =>
                      setSplitRows((prev) =>
                        prev.map((r) =>
                          r.key === row.key
                            ? { ...r, sharePercent: Math.max(0, Number(e.target.value) || 0) }
                            : r
                        )
                      )
                    }
                    className="w-full h-10 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold tabular-nums text-center text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div className="sm:col-span-1 flex justify-end">
                  <button
                    type="button"
                    disabled={splitRows.length <= 1}
                    onClick={() => setSplitRows((prev) => prev.filter((r) => r.key !== row.key))}
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 disabled:opacity-30 cursor-pointer"
                    title="حذف ردیف"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-slate-200 dark:border-slate-800">
            <ErpButton
              variant="secondary"
              size="sm"
              icon={Plus}
              onClick={() =>
                setSplitRows((prev) => [
                  ...prev,
                  {
                    key: `row-${Date.now()}-${prev.length}`,
                    departmentCategoryId: periodDepartments[0]?.id || '',
                    productionSectionId: '',
                    sharePercent: Math.max(0, 100 - splitTotalPercent),
                  },
                ])
              }
            >
              افزودن مقصد دیگر
            </ErpButton>

            <div className="flex items-center gap-3">
              <span
                className={`text-xs font-black tabular-nums ${
                  Math.abs(splitTotalPercent - 100) > 0.01
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                مجموع: {toPersianDigits(splitTotalPercent)}٪
              </span>
              {Math.abs(splitTotalPercent - 100) > 0.01 && (
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={Scale}
                  onClick={handleNormalizeDraftRows}
                >
                  نرمال‌سازی خودکار به ۱۰۰٪
                </ErpButton>
              )}
            </div>
          </div>

          <label className="flex items-center gap-2 pt-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoAddCapability}
              onChange={(e) => setAutoAddCapability(e.target.checked)}
              className="rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
            />
            <span>افزودن خودکار این زیربخش به توانمندی پرسنل (بدون حذف توانمندی‌های قبلی)</span>
          </label>
        </div>
      </UnifiedModal>
    </div>
  );
};
