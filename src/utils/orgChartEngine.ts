/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AppDatabase,
  OrgPosition,
  OrgPositionCostType,
  Personnel,
  PersonnelAllocation,
  PersonnelContract,
  ProductionSection,
} from '../types';
import { createSimpleIdGenerator, getPrefixForCollection } from './simpleId.ts';

export const ORG_COST_TYPE_LABELS: Record<OrgPositionCostType, string> = {
  direct_production: 'تولیدی مستقیم',
  indirect_production: 'تولیدی غیرمستقیم / سرپرستی کارگاه',
  admin_sales: 'اداری، مالی و فروش',
};

export const ORG_COST_TYPE_BADGE_CLASSES: Record<OrgPositionCostType, string> = {
  direct_production:
    'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  indirect_production:
    'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
  admin_sales:
    'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25',
};

export type PositionCapacityStatus = 'filled' | 'understaffed' | 'overstaffed';

export interface PositionOccupancy {
  positionId: string;
  capacity: number;
  activeCount: number;
  status: PositionCapacityStatus;
  occupants: Array<{
    employeeCode: string;
    fullName: string;
    contractId: string;
    contractStartDate?: string;
    contractEndDate?: string;
    isPersonnelActive: boolean;
  }>;
}

export interface OrgTreeNode {
  position: OrgPosition;
  children: OrgTreeNode[];
  depth: number;
}

/** Returns org positions strictly belonging to the given fiscal period. */
export function getPeriodOrgPositions(
  db: Pick<AppDatabase, 'orgPositions'>,
  periodId: string
): OrgPosition[] {
  if (!periodId) return [];
  return (db.orgPositions || []).filter((pos) => pos && pos.periodId === periodId);
}

/** Returns all descendant IDs of a node inside the same period, guarded against any pre-existing cycles. */
export function getDescendantPositionIds(
  positions: ReadonlyArray<OrgPosition>,
  rootId: string
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const pos of positions) {
    if (!pos.parentId) continue;
    const list = childrenByParent.get(pos.parentId) || [];
    list.push(pos.id);
    childrenByParent.set(pos.parentId, list);
  }
  const visited = new Set<string>();
  const stack = [...(childrenByParent.get(rootId) || [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur) || cur === rootId) continue;
    visited.add(cur);
    const next = childrenByParent.get(cur);
    if (next) stack.push(...next);
  }
  return visited;
}

/**
 * Checks whether assigning `candidateParentId` as the parent of `nodeId`
 * would introduce a hierarchy cycle (including self-parenting).
 */
export function wouldCreateHierarchyCycle(
  positions: ReadonlyArray<OrgPosition>,
  nodeId: string | undefined,
  candidateParentId: string | undefined
): boolean {
  if (!nodeId || !candidateParentId) return false;
  if (nodeId === candidateParentId) return true;
  const descendants = getDescendantPositionIds(positions, nodeId);
  if (descendants.has(candidateParentId)) return true;

  // Walk up from candidateParentId defensively in case existing data contains a partial loop
  const parentMap = new Map(positions.map((p) => [p.id, p.parentId]));
  const seen = new Set<string>();
  let cur: string | undefined = candidateParentId;
  while (cur) {
    if (cur === nodeId) return true;
    if (seen.has(cur)) break;
    seen.add(cur);
    cur = parentMap.get(cur);
  }
  return false;
}

/** Builds an auto-layout forest of OrgTreeNodes ordered by code/title. */
export function buildOrgTree(positions: ReadonlyArray<OrgPosition>): OrgTreeNode[] {
  const byId = new Map<string, OrgPosition>();
  for (const p of positions) {
    byId.set(p.id, p);
  }

  const sortFn = (a: OrgPosition, b: OrgPosition) => {
    const codeA = (a.code || '').trim();
    const codeB = (b.code || '').trim();
    if (codeA && codeB && codeA !== codeB) {
      return codeA.localeCompare(codeB, 'fa', { numeric: true });
    }
    return (a.title || '').localeCompare(b.title || '', 'fa');
  };

  const childrenByParent = new Map<string, OrgPosition[]>();
  const roots: OrgPosition[] = [];

  for (const p of positions) {
    if (!p.parentId || p.parentId === p.id || !byId.has(p.parentId)) {
      roots.push(p);
    } else {
      const list = childrenByParent.get(p.parentId) || [];
      list.push(p);
      childrenByParent.set(p.parentId, list);
    }
  }

  roots.sort(sortFn);
  for (const list of childrenByParent.values()) {
    list.sort(sortFn);
  }

  const seenInPath = new Set<string>();
  const buildNode = (pos: OrgPosition, depth: number): OrgTreeNode => {
    seenInPath.add(pos.id);
    const rawChildren = childrenByParent.get(pos.id) || [];
    const children: OrgTreeNode[] = [];
    for (const child of rawChildren) {
      if (seenInPath.has(child.id)) continue;
      children.push(buildNode(child, depth + 1));
    }
    seenInPath.delete(pos.id);
    return { position: pos, children, depth };
  };

  return roots.map((r) => buildNode(r, 0));
}

function getLatestActiveContractsByEmployee(
  contracts: ReadonlyArray<PersonnelContract>,
  periodId: string
): Map<string, PersonnelContract> {
  const periodContracts = contracts.filter((c) => c && c.periodId === periodId);
  const byEmp = new Map<string, PersonnelContract[]>();
  for (const c of periodContracts) {
    const code = String(c.employeeCode || '').trim();
    if (!code) continue;
    const arr = byEmp.get(code) || [];
    arr.push(c);
    byEmp.set(code, arr);
  }

  const activeMap = new Map<string, PersonnelContract>();
  for (const [code, list] of byEmp.entries()) {
    // Prefer explicitly active contracts, picking latest contractEndDate / createdAt
    const activeOnes = list.filter((c) => c.isActive !== false);
    const pool = activeOnes;
    if (pool.length === 0) continue;
    const sorted = [...pool].sort((a, b) => {
      const endCmp = String(b.contractEndDate || '').localeCompare(String(a.contractEndDate || ''));
      if (endCmp !== 0) return endCmp;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    activeMap.set(code, sorted[0]);
  }
  return activeMap;
}

/**
 * Computes live active-employee occupancy vs `headcountCapacity` for every OrgPosition in `periodId`.
 * Only active personnel with an active contract linked via `positionId` are counted.
 */
export function computePositionOccupancyMap(
  positions: ReadonlyArray<OrgPosition>,
  contracts: ReadonlyArray<PersonnelContract>,
  personnel: ReadonlyArray<Personnel>,
  periodId: string
): Map<string, PositionOccupancy> {
  const personnelByCode = new Map<string, Personnel>();
  for (const emp of personnel) {
    if (!emp || emp.periodId !== periodId) continue;
    const code = String(emp.employeeCode || '').trim();
    if (code) personnelByCode.set(code, emp);
  }

  const activeContractsByEmp = getLatestActiveContractsByEmployee(contracts, periodId);
  const occupantsByPos = new Map<string, PositionOccupancy['occupants']>();

  for (const [empCode, contract] of activeContractsByEmp.entries()) {
    if (!contract.positionId) continue;
    const emp = personnelByCode.get(empCode);
    const isPersonnelActive = emp ? emp.isActive !== false : true;
    if (!isPersonnelActive) continue;

    const fullName =
      emp?.fullName ||
      `${emp?.firstName || ''} ${emp?.lastName || ''}`.trim() ||
      contract.fullName ||
      empCode;

    const list = occupantsByPos.get(contract.positionId) || [];
    list.push({
      employeeCode: empCode,
      fullName,
      contractId: contract.id,
      contractStartDate: contract.contractStartDate,
      contractEndDate: contract.contractEndDate,
      isPersonnelActive,
    });
    occupantsByPos.set(contract.positionId, list);
  }

  const result = new Map<string, PositionOccupancy>();
  for (const pos of positions) {
    if (pos.periodId !== periodId) continue;
    const occupants = (occupantsByPos.get(pos.id) || []).sort((a, b) =>
      a.fullName.localeCompare(b.fullName, 'fa')
    );
    const capacity = Math.max(1, Math.round(Number(pos.headcountCapacity || 1)));
    const activeCount = occupants.length;
    const status: PositionCapacityStatus =
      activeCount < capacity
        ? 'understaffed'
        : activeCount > capacity
          ? 'overstaffed'
          : 'filled';
    result.set(pos.id, {
      positionId: pos.id,
      capacity,
      activeCount,
      status,
      occupants,
    });
  }
  return result;
}

export interface PositionDeleteProtection {
  childCount: number;
  activeContractCount: number;
  totalContractCount: number;
  canHardDelete: boolean;
}

export function getPositionDeleteProtection(
  positions: ReadonlyArray<OrgPosition>,
  contracts: ReadonlyArray<PersonnelContract>,
  positionId: string,
  periodId: string
): PositionDeleteProtection {
  const childCount = positions.filter(
    (p) => p.periodId === periodId && p.parentId === positionId
  ).length;
  const linkedContracts = contracts.filter(
    (c) => c.periodId === periodId && c.positionId === positionId
  );
  const activeContractCount = linkedContracts.filter((c) => c.isActive !== false).length;
  return {
    childCount,
    activeContractCount,
    totalContractCount: linkedContracts.length,
    canHardDelete: childCount === 0 && linkedContracts.length === 0,
  };
}

/** Moves direct children of `targetId` to `newParentId` (or root when undefined) and removes `targetId`. */
export function reparentChildrenAndRemovePosition(
  allPositions: ReadonlyArray<OrgPosition>,
  targetId: string,
  periodId: string,
  newParentId?: string
): OrgPosition[] {
  const nowIso = new Date().toISOString();
  const safeNewParent = newParentId && newParentId !== targetId ? newParentId : undefined;
  return allPositions
    .filter((p) => !(p.id === targetId && p.periodId === periodId))
    .map((p) => {
      if (p.periodId === periodId && p.parentId === targetId) {
        return { ...p, parentId: safeNewParent, updatedAt: nowIso };
      }
      return p;
    });
}

// ============================================================================
// Graphical Personnel Allocation Board Helpers
// ============================================================================

/** Legacy records without `sharePercent` default to 100%. */
export function getEffectiveSharePercent(alloc: Pick<PersonnelAllocation, 'sharePercent'>): number {
  const raw = Number(alloc.sharePercent);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 100) / 100;
  }
  return 100;
}

export interface EmployeeAllocationSummary {
  employeeCode: string;
  allocations: PersonnelAllocation[];
  totalSharePercent: number;
  isAssigned: boolean;
  isBalanced: boolean; // True when unassigned OR total === 100%
  isInvalidShare: boolean; // True when assigned AND total !== 100%
}

export function computeEmployeeAllocationSummary(
  employeeCode: string,
  allAllocations: ReadonlyArray<PersonnelAllocation>,
  periodId: string
): EmployeeAllocationSummary {
  const code = String(employeeCode || '').trim();
  const empAllocs = allAllocations.filter(
    (a) => a && a.periodId === periodId && String(a.employeeCode || '').trim() === code
  );
  if (empAllocs.length === 0) {
    return {
      employeeCode: code,
      allocations: [],
      totalSharePercent: 0,
      isAssigned: false,
      isBalanced: true,
      isInvalidShare: false,
    };
  }
  const totalRaw = empAllocs.reduce((sum, a) => {
    // If legacy multi-row employee has no sharePercent specified on any row, treat evenly
    if (empAllocs.length > 1 && empAllocs.every((x) => x.sharePercent === undefined)) {
      return sum + 100 / empAllocs.length;
    }
    return sum + getEffectiveSharePercent(a);
  }, 0);
  const totalSharePercent = Math.round(totalRaw * 100) / 100;
  const isInvalidShare = Math.abs(totalSharePercent - 100) > 0.01;
  return {
    employeeCode: code,
    allocations: empAllocs,
    totalSharePercent,
    isAssigned: true,
    isBalanced: !isInvalidShare,
    isInvalidShare,
  };
}

/**
 * Normalizes an employee's allocations in `periodId` so their `sharePercent` values sum to exactly 100%.
 * Preserves relative weights when positive, otherwise splits equally. Leaves all other periods untouched.
 */
export function normalizeEmployeeAllocationShares(
  allAllocations: ReadonlyArray<PersonnelAllocation>,
  employeeCode: string,
  periodId: string
): PersonnelAllocation[] {
  const code = String(employeeCode || '').trim();
  const targetIndices: number[] = [];
  allAllocations.forEach((a, idx) => {
    if (a && a.periodId === periodId && String(a.employeeCode || '').trim() === code) {
      targetIndices.push(idx);
    }
  });
  if (targetIndices.length === 0) return [...allAllocations];

  const weights = targetIndices.map((idx) => {
    const raw = Number(allAllocations[idx].sharePercent);
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  });
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  const nowIso = new Date().toISOString();

  const scaled = weights.map((w) => Math.floor((w / totalWeight) * 100));
  let remainder = 100 - scaled.reduce((s, v) => s + v, 0);
  // Distribute remainder +1 to rows with highest fractional parts so total === 100
  const fracOrder = weights
    .map((w, i) => ({ i, frac: (w / totalWeight) * 100 - scaled[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < fracOrder.length && remainder > 0; k++) {
    scaled[fracOrder[k].i] += 1;
    remainder -= 1;
  }

  const next = [...allAllocations];
  targetIndices.forEach((idx, i) => {
    next[idx] = {
      ...next[idx],
      sharePercent: scaled[i],
      updatedAt: nowIso,
    };
  });
  return next;
}

/** Atomically assigns an employee to a single department/section at 100% share within `periodId`. */
export function assignEmployeeSingleDestination(
  allAllocations: ReadonlyArray<PersonnelAllocation>,
  periodId: string,
  employeeCode: string,
  departmentCategoryId: string,
  productionSectionId?: string
): PersonnelAllocation[] {
  const code = String(employeeCode || '').trim();
  const remaining = allAllocations.filter(
    (a) => !(a.periodId === periodId && String(a.employeeCode || '').trim() === code)
  );
  const genId = createSimpleIdGenerator(remaining, getPrefixForCollection('personnelAllocations'));
  const nextRow: PersonnelAllocation = {
    id: genId(),
    periodId,
    employeeCode: code,
    departmentCategoryId,
    productionSectionId: productionSectionId || undefined,
    sharePercent: 100,
    updatedAt: new Date().toISOString(),
  };
  return [...remaining, nextRow];
}

/** Atomically unassigns an employee within `periodId` only. */
export function unassignEmployeeInPeriod(
  allAllocations: ReadonlyArray<PersonnelAllocation>,
  periodId: string,
  employeeCode: string
): PersonnelAllocation[] {
  const code = String(employeeCode || '').trim();
  return allAllocations.filter(
    (a) => !(a.periodId === periodId && String(a.employeeCode || '').trim() === code)
  );
}

/** Atomically replaces an employee's multi-destination split allocations within `periodId`. */
export function replaceEmployeeSplitAllocations(
  allAllocations: ReadonlyArray<PersonnelAllocation>,
  periodId: string,
  employeeCode: string,
  splits: Array<{
    departmentCategoryId: string;
    productionSectionId?: string;
    sharePercent: number;
  }>
): PersonnelAllocation[] {
  const code = String(employeeCode || '').trim();
  const remaining = allAllocations.filter(
    (a) => !(a.periodId === periodId && String(a.employeeCode || '').trim() === code)
  );
  const genId = createSimpleIdGenerator(remaining, getPrefixForCollection('personnelAllocations'));
  const nowIso = new Date().toISOString();

  const added: PersonnelAllocation[] = splits
    .filter((s) => s.departmentCategoryId && Number(s.sharePercent) > 0)
    .map((s) => ({
      id: genId(),
      periodId,
      employeeCode: code,
      departmentCategoryId: s.departmentCategoryId,
      productionSectionId: s.productionSectionId || undefined,
      sharePercent: Math.round(Number(s.sharePercent) * 100) / 100,
      updatedAt: nowIso,
    }));

  return [...remaining, ...added];
}

export interface SectionStaffingStat {
  sectionId: string;
  minStaff: number;
  headcount: number;
  weightedFte: number;
  isUnderstaffed: boolean;
}

export function computeSectionStaffingMap(
  sections: ReadonlyArray<ProductionSection>,
  allAllocations: ReadonlyArray<PersonnelAllocation>,
  activeEmployeeCodes: ReadonlySet<string>,
  periodId: string
): Map<string, SectionStaffingStat> {
  const periodAllocs = allAllocations.filter((a) => a && a.periodId === periodId && a.productionSectionId);
  const result = new Map<string, SectionStaffingStat>();

  for (const sec of sections) {
    if (sec.periodId && sec.periodId !== periodId) continue;
    const rows = periodAllocs.filter(
      (a) =>
        a.productionSectionId === sec.id &&
        activeEmployeeCodes.has(String(a.employeeCode || '').trim())
    );
    const uniqueEmps = new Set(rows.map((r) => String(r.employeeCode || '').trim()));
    const weightedFteRaw = rows.reduce((sum, r) => sum + getEffectiveSharePercent(r) / 100, 0);
    const weightedFte = Math.round(weightedFteRaw * 100) / 100;
    const minStaff = Math.max(0, Number(sec.minStaff || 0));
    result.set(sec.id, {
      sectionId: sec.id,
      minStaff,
      headcount: uniqueEmps.size,
      weightedFte,
      isUnderstaffed: minStaff > 0 && uniqueEmps.size < minStaff,
    });
  }
  return result;
}
