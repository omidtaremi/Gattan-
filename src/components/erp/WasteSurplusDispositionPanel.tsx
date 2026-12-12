/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * 5-Category Waste, Surplus, Returns & Production Shortage Disposition Panel.
 * Mounted inside Production Planning & Orders (`ProductionPlanning.tsx`).
 *
 * Features:
 * - Pending Disposition Queue for End-of-Day Surplus & Returned Waste items
 *   (defaulting automatically to `eod_surplus` = «محصول اضافه پایان روز»)
 * - Single-row AND Batch Disposition posting to the official 5-category ledger
 *   (and optional immediate GL approval), linking each EOD record to its official docNo
 *   to guarantee zero double-disposition
 * - Direct manual 5-category entry form (period-filtered products + sale-price fallback when no BOM/COGS)
 * - Full 5-category ledger table + Expandable Daily Tree Report (CSV + Print)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ClipboardCheck,
  Download,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { AppDatabase, EndOfDaySurplusRecord } from '../../types';
import {
  WASTE_SURPLUS_CATEGORY_LABELS_FA,
  type AccWasteSurplusEntry,
  type WasteSurplusCategory,
} from '../../shared/erpOperations';
import {
  GENERAL_WAREHOUSE_ID,
  GENERAL_WAREHOUSE_NAME,
  type DailyWasteSurplusDayRow,
} from '../../shared/erpSuite';
import {
  approveWasteSurplusApi,
  createWasteSurplusApi,
  fetchWasteSurplusData,
} from '../../services/erpOperationsService';
import { fetchDailyWasteSurplusTree } from '../../services/erpSuiteService';
import {
  downloadCSV,
  formatWithCommas,
  getTodayJalali,
  printElement,
  toPersianDigits,
} from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

type DispositionType = 'restock_usable' | 'dispose_waste' | 'shortage_writeoff';

const DISPOSITION_LABELS_FA: Record<DispositionType, string> = {
  restock_usable: 'بازگشت قابل‌استفاده به انبار (بدون زیان)',
  dispose_waste: 'حذف ضایعات (ثبت هزینه ضایعات)',
  shortage_writeoff: 'ثبت کسری تولید (سند کسری)',
};

function defaultDispositionForCategory(cat: WasteSurplusCategory): DispositionType {
  if (cat === 'eod_surplus' || cat === 'return_to_production') return 'restock_usable';
  if (cat === 'production_shortage') return 'shortage_writeoff';
  return 'dispose_waste';
}

interface Props {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activeBranchId: string;
  activePeriodId: string;
  currentUserName?: string;
  canApprove: boolean;
}

interface RowDraft {
  category: WasteSurplusCategory;
  disposition: DispositionType;
  warehouseId: string;
  unitCostRial: number;
  reason: string;
}

export const WasteSurplusDispositionPanel: React.FC<Props> = ({
  db,
  onUpdateDb,
  activeBranchId,
  activePeriodId,
  currentUserName,
  canApprove,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Server ledger + daily tree
  const [wasteEntries, setWasteEntries] = useState<AccWasteSurplusEntry[]>([]);
  const [wasteRecon, setWasteRecon] = useState<any>(null);
  const [dailyTree, setDailyTree] = useState<DailyWasteSurplusDayRow[]>([]);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [treeDateFrom, setTreeDateFrom] = useState('');
  const [treeDateTo, setTreeDateTo] = useState('');
  const [treeCategoryFilter, setTreeCategoryFilter] = useState('');
  const [treeOnlyApproved, setTreeOnlyApproved] = useState(false);

  // Disposition queue UI state
  const [showDisposedHistory, setShowDisposedHistory] = useState(false);
  const [selectedEodIds, setSelectedEodIds] = useState<Set<string>>(new Set());
  const [rowDrafts, setRowDrafts] = useState<Record<string, RowDraft>>({});
  const [autoApproveOnDispose, setAutoApproveOnDispose] = useState<boolean>(canApprove);
  const [batchCategory, setBatchCategory] = useState<WasteSurplusCategory>('eod_surplus');
  const [batchDisposition, setBatchDisposition] = useState<DispositionType>('restock_usable');

  // Direct manual 5-category entry form
  const [showManualForm, setShowManualForm] = useState(false);
  const [wsCategory, setWsCategory] = useState<WasteSurplusCategory>('eod_surplus');
  const [wsDisposition, setWsDisposition] = useState<DispositionType>('restock_usable');
  const [wsItemId, setWsItemId] = useState('');
  const [wsWarehouseId, setWsWarehouseId] = useState(GENERAL_WAREHOUSE_ID);
  const [wsQty, setWsQty] = useState('1');
  const [wsUnitCost, setWsUnitCost] = useState('0');
  const [wsDate, setWsDate] = useState(getTodayJalali());
  const [wsDept, setWsDept] = useState('');
  const [wsReason, setWsReason] = useState('');

  // Active period products & warehouses
  const periodProducts = useMemo(
    () => (db.products || []).filter((p) => !p.periodId || p.periodId === activePeriodId),
    [db.products, activePeriodId]
  );

  const productsById = useMemo(() => {
    const map = new Map<string, (typeof periodProducts)[number]>();
    for (const p of periodProducts) map.set(p.id, p);
    for (const p of db.products || []) {
      if (!map.has(p.id)) map.set(p.id, p);
    }
    return map;
  }, [periodProducts, db.products]);

  const warehouses = useMemo(() => {
    const raw = (db.warehouses || []).filter((w) => !w.periodId || w.periodId === activePeriodId);
    const hasGeneral = raw.some((w) => String(w.id) === GENERAL_WAREHOUSE_ID || String(w.code) === '0');
    const list = raw.map((w) => ({ id: w.id, name: w.name }));
    if (!hasGeneral) {
      list.unshift({ id: GENERAL_WAREHOUSE_ID, name: GENERAL_WAREHOUSE_NAME });
    }
    return list;
  }, [db.warehouses, activePeriodId]);

  const resolveProductUnitCost = useCallback(
    (productId: string): number => {
      const p = productsById.get(productId);
      if (!p) return 0;
      const cogs = Number(p.cogsPrice || 0);
      if (cogs > 0) return Math.round(cogs);
      const purchase = Number(p.purchaseCost || 0);
      if (purchase > 0) return Math.round(purchase);
      // Fallback to sale price when produced product lacks formula / COGS
      const sale = Number(p.approvedPrice || p.salePrice || 0);
      return sale > 0 ? Math.round(sale) : 0;
    },
    [productsById]
  );

  // Period EOD Surplus / Returned Waste records
  const periodEodRecords = useMemo(
    () =>
      (db.endOfDaySurplusRecords || [])
        .filter((r) => r.periodId === activePeriodId && r.status !== 'rejected')
        .sort((a, b) => `${b.productionDate}|${b.recordedAt}`.localeCompare(`${a.productionDate}|${a.recordedAt}`)),
    [db.endOfDaySurplusRecords, activePeriodId]
  );

  const pendingEodRecords = useMemo(
    () => periodEodRecords.filter((r) => r.dispositionStatus !== 'disposed'),
    [periodEodRecords]
  );

  const disposedEodRecords = useMemo(
    () => periodEodRecords.filter((r) => r.dispositionStatus === 'disposed'),
    [periodEodRecords]
  );

  const getRowDraft = useCallback(
    (rec: EndOfDaySurplusRecord): RowDraft => {
      const existing = rowDrafts[rec.id];
      if (existing) return existing;
      const defaultCat: WasteSurplusCategory = rec.wasteSurplusCategory || 'eod_surplus';
      return {
        category: defaultCat,
        disposition: rec.wasteSurplusDisposition || defaultDispositionForCategory(defaultCat),
        warehouseId: GENERAL_WAREHOUSE_ID,
        unitCostRial: resolveProductUnitCost(rec.productId),
        reason:
          rec.notes?.trim() ||
          `تعیین تکلیف مازاد پایان روز (${rec.productionDate}) — ${rec.departmentName || 'تولید'}`,
      };
    },
    [rowDrafts, resolveProductUnitCost]
  );

  const updateRowDraft = (rec: EndOfDaySurplusRecord, patch: Partial<RowDraft>) => {
    setRowDrafts((prev) => {
      const base = prev[rec.id] || getRowDraft(rec);
      return { ...prev, [rec.id]: { ...base, ...patch } };
    });
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [wasteRes, treeRes] = await Promise.all([
        fetchWasteSurplusData(activePeriodId, activeBranchId).catch(() => null),
        fetchDailyWasteSurplusTree(
          activePeriodId,
          {
            dateFrom: treeDateFrom || undefined,
            dateTo: treeDateTo || undefined,
            category: (treeCategoryFilter as WasteSurplusCategory) || undefined,
            status: treeOnlyApproved ? 'approved' : undefined,
          },
          activeBranchId
        ).catch(() => null),
      ]);
      if (wasteRes?.ok) {
        setWasteEntries(wasteRes.entries || []);
        setWasteRecon(wasteRes.reconciliation || null);
      }
      if (treeRes?.ok && treeRes.report) {
        setDailyTree(treeRes.report.days || []);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری دفتر مازاد و ضایعات ۵گانه');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, treeDateFrom, treeDateTo, treeCategoryFilter, treeOnlyApproved, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Single EOD record disposition
  const disposeRecords = async (
    targets: Array<{ rec: EndOfDaySurplusRecord; draft: RowDraft }>
  ) => {
    if (targets.length === 0) return;
    setBusy(true);
    try {
      const nowIso = new Date().toISOString();
      const updatedMap = new Map<
        string,
        {
          category: WasteSurplusCategory;
          disposition: DispositionType;
          entryId: string;
          docNo: string;
        }
      >();
      let okCount = 0;
      let approvedCount = 0;
      const errors: string[] = [];

      for (const { rec, draft } of targets) {
        const qty = Number(rec.approvedQty ?? rec.recordedQty ?? 0);
        if (qty <= 0) {
          errors.push(`${rec.productName}: مقدار نامعتبر است.`);
          continue;
        }
        try {
          const createRes = await createWasteSurplusApi(
            activePeriodId,
            {
              category: draft.category,
              disposition: draft.disposition,
              itemKind: 'product',
              itemId: rec.productId,
              itemCode: rec.productCode || rec.productId,
              itemName: rec.productName,
              warehouseId: draft.warehouseId || GENERAL_WAREHOUSE_ID,
              qty,
              unit: rec.unit || 'عدد',
              effectiveDate: rec.productionDate || rec.recordedDate || getTodayJalali(),
              departmentId: rec.departmentId || undefined,
              departmentName: rec.departmentName || undefined,
              reason:
                draft.reason.trim() ||
                `تعیین تکلیف ${WASTE_SURPLUS_CATEGORY_LABELS_FA[draft.category]} (${rec.productionDate})`,
              unitCostRial: Math.max(0, Number(draft.unitCostRial || 0)),
              sourceKey: `eod_surplus_disp:${activePeriodId}:${rec.id}`,
            },
            activeBranchId
          );

          let finalEntry = createRes.entry;
          if (autoApproveOnDispose && canApprove && finalEntry?.id && finalEntry.status !== 'approved' && !createRes.queuedOffline) {
            try {
              const appRes = await approveWasteSurplusApi(activePeriodId, finalEntry.id, activeBranchId);
              if (appRes?.entry) {
                finalEntry = appRes.entry;
                approvedCount++;
              }
            } catch {
              // keep created draft entry if GL approval fails (user can approve manually from ledger below)
            }
          }

          updatedMap.set(rec.id, {
            category: draft.category,
            disposition: draft.disposition,
            entryId: finalEntry?.id || rec.id,
            docNo: finalEntry?.docNo || 'ثبت‌شده',
          });
          okCount++;
        } catch (err: any) {
          errors.push(`${rec.productName}: ${err?.message || 'خطا در ثبت'}`);
        }
      }

      if (updatedMap.size > 0) {
        const nextEodList = (db.endOfDaySurplusRecords || []).map((r) => {
          const info = updatedMap.get(r.id);
          if (!info) return r;
          return {
            ...r,
            wasteSurplusCategory: info.category,
            wasteSurplusDisposition: info.disposition,
            dispositionStatus: 'disposed' as const,
            dispositionEntryId: info.entryId,
            dispositionDocNo: info.docNo,
            disposedAt: nowIso,
            disposedBy: currentUserName || 'کاربر سیستم',
          };
        });
        onUpdateDb({ ...db, endOfDaySurplusRecords: nextEodList });
        setSelectedEodIds((prev) => {
          const next = new Set(prev);
          updatedMap.forEach((_, id) => next.delete(id));
          return next;
        });
      }

      if (okCount > 0) {
        feedback.success(
          `${toPersianDigits(okCount)} قلم در دفتر تفکیکی ۵گانه تعیین تکلیف و ثبت شد${
            approvedCount > 0 ? ` (${toPersianDigits(approvedCount)} سند مالی صادر گردید)` : ''
          }.`
        );
      }
      if (errors.length > 0) {
        feedback.error(errors.slice(0, 2).join(' | '));
      }
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleDisposeSingle = async (rec: EndOfDaySurplusRecord) => {
    await disposeRecords([{ rec, draft: getRowDraft(rec) }]);
  };

  const handleBatchDispose = async () => {
    const selected = pendingEodRecords.filter((r) => selectedEodIds.has(r.id));
    if (selected.length === 0) {
      feedback.error('لطفاً حداقل یک قلم را از فهرست انتخاب کنید.');
      return;
    }
    const targets = selected.map((rec) => {
      const existing = rowDrafts[rec.id];
      return {
        rec,
        draft: existing || {
          ...getRowDraft(rec),
          category: batchCategory,
          disposition: batchDisposition,
        },
      };
    });
    await disposeRecords(targets);
  };

  const applyBatchPresetToSelected = () => {
    if (selectedEodIds.size === 0) {
      feedback.info('ابتدا ردیف‌های مورد نظر را با تیک انتخاب کنید.');
      return;
    }
    setRowDrafts((prev) => {
      const next = { ...prev };
      for (const rec of pendingEodRecords) {
        if (!selectedEodIds.has(rec.id)) continue;
        const base = next[rec.id] || getRowDraft(rec);
        next[rec.id] = {
          ...base,
          category: batchCategory,
          disposition: batchDisposition,
        };
      }
      return next;
    });
    feedback.success('دسته ۵گانه و نوع تعیین تکلیف روی ردیف‌های انتخاب‌شده اعمال شد.');
  };

  const handleCreateManualWaste = async () => {
    const prod = productsById.get(wsItemId);
    if (!prod) {
      feedback.error('لطفاً محصول را انتخاب کنید.');
      return;
    }
    if (!wsReason.trim()) {
      feedback.error('درج علت ثبت الزامی است.');
      return;
    }
    const qtyNum = Number(wsQty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      feedback.error('مقدار باید عددی مثبت باشد.');
      return;
    }
    setBusy(true);
    try {
      const fallbackCost = resolveProductUnitCost(prod.id);
      const res = await createWasteSurplusApi(
        activePeriodId,
        {
          category: wsCategory,
          disposition: wsDisposition,
          itemKind: 'product',
          itemId: prod.id,
          itemCode: prod.code || prod.id,
          itemName: prod.name,
          warehouseId: wsWarehouseId || GENERAL_WAREHOUSE_ID,
          qty: qtyNum,
          unit: prod.unit || 'عدد',
          effectiveDate: wsDate,
          departmentName: wsDept || undefined,
          reason: wsReason.trim(),
          unitCostRial: Number(wsUnitCost) > 0 ? Number(wsUnitCost) : fallbackCost,
        },
        activeBranchId
      );
      feedback.success(
        res.queuedOffline
          ? `در صف آفلاین با شماره موقت ${res.entry.docNo} ثبت شد.`
          : `رکورد با شماره ${res.entry.docNo} در دفتر ۵گانه ثبت شد و آماده تأیید مالی است.`
      );
      setWsReason('');
      setShowManualForm(false);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت مازاد/ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveWaste = async (id: string) => {
    setBusy(true);
    try {
      const res = await approveWasteSurplusApi(activePeriodId, id, activeBranchId);
      feedback.success(
        res.entry.journalVoucherNo
          ? `تأیید و سند حسابداری ${res.entry.journalVoucherNo} صادر شد.`
          : 'تأیید و در گردش انبار ثبت شد.'
      );
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید مازاد/ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleExportDailyTreeCsv = () => {
    const header = [
      'تاریخ',
      'مازاد پایان روز (مقدار)',
      'مازاد پایان روز (ریال)',
      'برگشت به تولید (مقدار)',
      'برگشت به تولید (ریال)',
      'ضایعات کارگاهی (مقدار)',
      'ضایعات کارگاهی (ریال)',
      'ضایعات فروشگاهی (مقدار)',
      'ضایعات فروشگاهی (ریال)',
      'کسری تولید (مقدار)',
      'کسری تولید (ریال)',
      'جمع کل ریالی',
    ];
    const rows = dailyTree.map((d) => [
      d.date,
      d.eodSurplus.qty,
      d.eodSurplus.valueRial,
      d.returnToProduction.qty,
      d.returnToProduction.valueRial,
      d.workshopWaste.qty,
      d.workshopWaste.valueRial,
      d.customerReturnWaste.qty,
      d.customerReturnWaste.valueRial,
      d.productionShortage.qty,
      d.productionShortage.valueRial,
      d.totalValueRial,
    ]);
    downloadCSV(`daily_waste_surplus_tree_${activePeriodId}.csv`, header, rows);
  };

  const toggleDayExpand = (date: string) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };

  const allPendingSelected =
    pendingEodRecords.length > 0 && pendingEodRecords.every((r) => selectedEodIds.has(r.id));

  return (
    <div className="space-y-5 text-right" dir="rtl">
      {/* Top KPI Strip */}
      <KpiStrip
        items={[
          {
            label: 'اقلام مازاد پایان روز در انتظار تعیین تکلیف',
            value: toPersianDigits(pendingEodRecords.length),
            sublabel: 'پیش‌فرض: محصول اضافه پایان روز (۵گانه)',
            tone: pendingEodRecords.length > 0 ? 'warning' : 'success',
          },
          {
            label: 'اسناد ثبت‌شده در دفتر ۵گانه',
            value: toPersianDigits(wasteEntries.length),
            sublabel: `${toPersianDigits(disposedEodRecords.length)} مورد متصل از مازاد پایان روز`,
            tone: 'info',
          },
          {
            label: 'ارزش مازاد/برگشتی قابل استفاده',
            value: formatWithCommas(wasteRecon?.totalRestockedSurplusRial || 0),
            sublabel: 'ریال بازگشت‌یافته به انبار بدون ثبت زیان',
            tone: 'success',
          },
          {
            label: 'زیان ضایعات و کسری تأییدشده',
            value: formatWithCommas(wasteRecon?.totalApprovedWasteLossRial || 0),
            sublabel: 'ریال ثبت‌شده در دفترکل حسابداری',
            tone: (wasteRecon?.totalApprovedWasteLossRial || 0) > 0 ? 'danger' : 'default',
          },
        ]}
      />

      {/* SECTION 1: END-OF-DAY SURPLUS & RETURNED WASTE DISPOSITION QUEUE */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4 text-xs text-slate-100">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400">
              <ClipboardCheck className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-black text-white">
                تعیین تکلیف اقلام مازاد پایان روز و ضایعات برگشتی (دسته ۵گانه)
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                تمامی کالاهای ثبت‌شده در بخش مازاد پایان روز به‌صورت خودکار با دسته پیش‌فرض «محصول اضافه پایان روز» به این صف می‌آیند تا تعیین تکلیف و در دفتر انبار و حسابداری ثبت شوند.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              size="sm"
              variant="secondary"
              onClick={() => setShowDisposedHistory((v) => !v)}
            >
              {showDisposedHistory
                ? `بازگشت به در انتظارها (${toPersianDigits(pendingEodRecords.length)})`
                : `سوابق تعیین تکلیف شده (${toPersianDigits(disposedEodRecords.length)})`}
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loading}
              onClick={() => void loadData()}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {!showDisposedHistory && (
          <>
            {/* Batch Disposition Controls */}
            {pendingEodRecords.length > 0 && (
              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-300">
                    عملیات گروهی ({toPersianDigits(selectedEodIds.size)} انتخاب‌شده):
                  </span>
                  <select
                    value={batchCategory}
                    onChange={(e) => {
                      const cat = e.target.value as WasteSurplusCategory;
                      setBatchCategory(cat);
                      setBatchDisposition(defaultDispositionForCategory(cat));
                    }}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-white text-xs"
                  >
                    {Object.entries(WASTE_SURPLUS_CATEGORY_LABELS_FA).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                  <select
                    value={batchDisposition}
                    onChange={(e) => setBatchDisposition(e.target.value as DispositionType)}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-white text-xs"
                  >
                    {Object.entries(DISPOSITION_LABELS_FA).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                  <ErpButton size="sm" variant="secondary" onClick={applyBatchPresetToSelected}>
                    اعمال روی انتخاب‌شده‌ها
                  </ErpButton>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {canApprove && (
                    <label className="flex items-center gap-1.5 text-emerald-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoApproveOnDispose}
                        onChange={(e) => setAutoApproveOnDispose(e.target.checked)}
                      />
                      <span>تأیید و صدور خودکار سند مالی</span>
                    </label>
                  )}
                  <ErpButton
                    size="sm"
                    variant="primary"
                    disabled={busy || selectedEodIds.size === 0}
                    onClick={() => void handleBatchDispose()}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    تعیین تکلیف گروهی ({toPersianDigits(selectedEodIds.size)})
                  </ErpButton>
                </div>
              </div>
            )}

            <div className="overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5 text-center w-9">
                      <input
                        type="checkbox"
                        checked={allPendingSelected}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedEodIds(new Set(pendingEodRecords.map((r) => r.id)));
                          } else {
                            setSelectedEodIds(new Set());
                          }
                        }}
                      />
                    </th>
                    <th className="p-2.5">محصول و دپارتمان</th>
                    <th className="p-2.5">تاریخ / مقدار</th>
                    <th className="p-2.5">دسته مستقل ۵گانه</th>
                    <th className="p-2.5">تعیین تکلیف</th>
                    <th className="p-2.5">بهای واحد (ریال)</th>
                    <th className="p-2.5 text-center">اقدام</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {pendingEodRecords.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-emerald-400 font-bold">
                        تمامی اقلام مازاد پایان روز و ضایعات برگشتی این دوره تعیین تکلیف شده‌اند.
                      </td>
                    </tr>
                  ) : (
                    pendingEodRecords.map((rec) => {
                      const d = getRowDraft(rec);
                      const qty = Number(rec.approvedQty ?? rec.recordedQty ?? 0);
                      const checked = selectedEodIds.has(rec.id);
                      return (
                        <tr key={rec.id} className="hover:bg-slate-800/40">
                          <td className="p-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedEodIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(rec.id);
                                  else next.delete(rec.id);
                                  return next;
                                });
                              }}
                            />
                          </td>
                          <td className="p-2.5">
                            <div className="font-bold text-white">{rec.productName}</div>
                            <div className="text-[10px] text-slate-400">
                              {rec.departmentName || 'عمومی'} · ثبت توسط {rec.recordedBy}
                              {rec.status === 'approved' ? ' (تأیید سرپرست)' : ' (در انتظار سرپرست)'}
                            </div>
                          </td>
                          <td className="p-2.5 font-mono whitespace-nowrap">
                            <div className="text-sky-300">{toPersianDigits(rec.productionDate)}</div>
                            <div className="font-bold text-amber-300">
                              {toPersianDigits(qty)} {rec.unit}
                            </div>
                          </td>
                          <td className="p-2">
                            <select
                              value={d.category}
                              onChange={(e) => {
                                const cat = e.target.value as WasteSurplusCategory;
                                updateRowDraft(rec, {
                                  category: cat,
                                  disposition: defaultDispositionForCategory(cat),
                                });
                              }}
                              className="w-full min-w-[155px] bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white"
                            >
                              {Object.entries(WASTE_SURPLUS_CATEGORY_LABELS_FA).map(([k, lbl]) => (
                                <option key={k} value={k}>
                                  {lbl}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-2">
                            <select
                              value={d.disposition}
                              onChange={(e) =>
                                updateRowDraft(rec, { disposition: e.target.value as DispositionType })
                              }
                              className="w-full min-w-[180px] bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white"
                            >
                              {Object.entries(DISPOSITION_LABELS_FA).map(([k, lbl]) => (
                                <option key={k} value={k}>
                                  {lbl}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-2">
                            <input
                              type="number"
                              min={0}
                              value={d.unitCostRial}
                              onChange={(e) =>
                                updateRowDraft(rec, { unitCostRial: Math.max(0, Number(e.target.value || 0)) })
                              }
                              className="w-28 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono text-center"
                            />
                          </td>
                          <td className="p-2 text-center whitespace-nowrap">
                            <ErpButton
                              size="sm"
                              variant="primary"
                              disabled={busy}
                              onClick={() => void handleDisposeSingle(rec)}
                            >
                              ثبت تعیین تکلیف
                            </ErpButton>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {showDisposedHistory && (
          <div className="overflow-x-auto border border-slate-800 rounded-xl">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-2.5">محصول</th>
                  <th className="p-2.5">تاریخ تولید</th>
                  <th className="p-2.5">مقدار</th>
                  <th className="p-2.5">دسته ۵گانه نهایی</th>
                  <th className="p-2.5">نوع تعیین تکلیف</th>
                  <th className="p-2.5">شماره سند ۵گانه</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {disposedEodRecords.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-500">
                      هنوز ردیف تعیین تکلیف‌شده‌ای ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  disposedEodRecords.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-800/30">
                      <td className="p-2.5 font-bold text-white">{rec.productName}</td>
                      <td className="p-2.5 font-mono text-slate-300">{toPersianDigits(rec.productionDate)}</td>
                      <td className="p-2.5 font-mono">
                        {toPersianDigits(rec.approvedQty ?? rec.recordedQty)} {rec.unit}
                      </td>
                      <td className="p-2.5 text-sky-300 font-bold">
                        {WASTE_SURPLUS_CATEGORY_LABELS_FA[rec.wasteSurplusCategory || 'eod_surplus']}
                      </td>
                      <td className="p-2.5 text-slate-300">
                        {DISPOSITION_LABELS_FA[rec.wasteSurplusDisposition || 'restock_usable']}
                      </td>
                      <td className="p-2.5 font-mono font-bold text-emerald-400">
                        {rec.dispositionDocNo || 'ثبت‌شده'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SECTION 2: MANUAL 5-CATEGORY ENTRY FORM & LEDGER TABLE (Table-First UX) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4 text-xs text-slate-100">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-rose-400" />
            <div>
              <div className="font-black text-white text-sm">
                دفتر ثبت تفکیکی مازاد، برگشتی، ضایعات و کسری تولید (۵ دسته مستقل)
              </div>
              <div className="text-[11px] text-slate-400">
                ثبت مستقیم ضایعات کارگاه، برگشتی مشتری، کسری تولید یا مازاد و تأیید مالی جهت صدور سند در دفترکل
              </div>
            </div>
          </div>
          <ErpButton
            size="sm"
            variant={showManualForm ? 'secondary' : 'primary'}
            onClick={() => setShowManualForm((v) => !v)}
          >
            {showManualForm ? 'بازگشت به جدول اسناد' : (
              <>
                <Plus className="w-3.5 h-3.5" />
                ثبت دستی مورد جدید (۵گانه)
              </>
            )}
          </ErpButton>
        </div>

        {showManualForm ? (
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">دسته‌بندی ۵گانه</label>
                <select
                  value={wsCategory}
                  onChange={(e) => {
                    const cat = e.target.value as WasteSurplusCategory;
                    setWsCategory(cat);
                    setWsDisposition(defaultDispositionForCategory(cat));
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  {Object.entries(WASTE_SURPLUS_CATEGORY_LABELS_FA).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">تعیین تکلیف</label>
                <select
                  value={wsDisposition}
                  onChange={(e) => setWsDisposition(e.target.value as DispositionType)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  {Object.entries(DISPOSITION_LABELS_FA).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">محصول (دوره فعال)</label>
                <select
                  value={wsItemId}
                  onChange={(e) => {
                    setWsItemId(e.target.value);
                    setWsUnitCost(String(resolveProductUnitCost(e.target.value)));
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="">-- انتخاب محصول --</option>
                  {periodProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">انبار مرتبط</label>
                <select
                  value={wsWarehouseId}
                  onChange={(e) => setWsWarehouseId(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">تاریخ</label>
                <ShamsiDatePicker value={wsDate} onChange={setWsDate} />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">مقدار</label>
                <input
                  type="number"
                  step="any"
                  value={wsQty}
                  onChange={(e) => setWsQty(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">بهای تمام‌شده / فروش واحد (ریال)</label>
                <input
                  type="number"
                  value={wsUnitCost}
                  onChange={(e) => setWsUnitCost(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">دپارتمان / بخش</label>
                <input
                  type="text"
                  value={wsDept}
                  onChange={(e) => setWsDept(e.target.value)}
                  placeholder="شیرینی‌تر، نانوایی..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-4">
                <label className="block text-[11px] text-slate-400 mb-1">علت (الزامی)</label>
                <input
                  type="text"
                  value={wsReason}
                  onChange={(e) => setWsReason(e.target.value)}
                  placeholder="توضیح مستند..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowManualForm(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleCreateManualWaste()}>
                ثبت در دفتر مازاد و ضایعات
              </ErpButton>
            </div>
          </div>
        ) : (
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">شماره</th>
                    <th className="p-2.5">دسته ۵گانه</th>
                    <th className="p-2.5">محصول و دپارتمان</th>
                    <th className="p-2.5">مقدار</th>
                    <th className="p-2.5">ارزش ریالی</th>
                    <th className="p-2.5">سند دفترکل</th>
                    <th className="p-2.5">وضعیت / اقدام</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {wasteEntries.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        رکوردی در دفتر ۵گانه ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    wasteEntries.map((w) => (
                      <tr key={w.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 font-mono text-sky-300">{w.docNo}</td>
                        <td className="p-2.5 font-bold text-slate-200">
                          {WASTE_SURPLUS_CATEGORY_LABELS_FA[w.category]}
                        </td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{w.itemName}</div>
                          <div className="text-[10px] text-slate-400">
                            {w.departmentName || 'عمومی'} — {w.reason}
                          </div>
                        </td>
                        <td className="p-2.5 font-mono">
                          {toPersianDigits(w.qty)} {w.unit}
                        </td>
                        <td className="p-2.5 font-mono font-bold text-amber-300">
                          {formatWithCommas(w.totalValueRial)} ریال
                        </td>
                        <td className="p-2.5 font-mono text-emerald-300">
                          {w.journalVoucherNo || '—'}
                        </td>
                        <td className="p-2.5">
                          {w.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> تایید و ثبت‌شده
                            </span>
                          ) : canApprove ? (
                            <ErpButton
                              variant="primary"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleApproveWaste(w.id)}
                            >
                              تأیید و ثبت مالی
                            </ErpButton>
                          ) : (
                            <span className="text-amber-300">در انتظار تأیید</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* SECTION 3: DAILY EXPANDABLE 5-CATEGORY TREE REPORT */}
      <div
        id="daily-waste-surplus-tree-report"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs text-slate-100"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <div>
              <div className="font-black text-emerald-300 text-sm">
                گزارش درختی روزانه مازاد پایان روز، برگشتی و ضایعات (تفکیک ۵گانه مقداری و ریالی)
              </div>
              <div className="text-[11px] text-slate-400">
                هر روز شمسی در یک ردیف خلاصه؛ برای مشاهده ریز محصولات، انبار و سند دفترکل هر روز کلیک کنید.
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<Download className="w-3.5 h-3.5" />}
              onClick={handleExportDailyTreeCsv}
            >
              خروجی CSV
            </ErpButton>
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<Printer className="w-3.5 h-3.5" />}
              onClick={() =>
                printElement('daily-waste-surplus-tree-report', 'گزارش درختی روزانه مازاد، برگشتی و ضایعات')
              }
            >
              چاپ
            </ErpButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <ShamsiDatePicker value={treeDateFrom} onChange={setTreeDateFrom} placeholder="از تاریخ" />
          <ShamsiDatePicker value={treeDateTo} onChange={setTreeDateTo} placeholder="تا تاریخ" />
          <select
            value={treeCategoryFilter}
            onChange={(e) => setTreeCategoryFilter(e.target.value)}
            className="bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
          >
            <option value="">همه دسته‌های ۵گانه</option>
            {Object.entries(WASTE_SURPLUS_CATEGORY_LABELS_FA).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-slate-300 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={treeOnlyApproved}
              onChange={(e) => setTreeOnlyApproved(e.target.checked)}
            />
            <span>فقط ردیف‌های تأییدشده مالی</span>
          </label>
        </div>

        <div className="overflow-x-auto border border-slate-800 rounded-xl">
          <table className="w-full text-xs text-right border-collapse">
            <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2.5">تاریخ شمسی</th>
                <th className="p-2.5">مازاد پایان روز</th>
                <th className="p-2.5">برگشت به تولید</th>
                <th className="p-2.5">ضایعات کارگاهی</th>
                <th className="p-2.5">ضایعات فروشگاهی</th>
                <th className="p-2.5">کسری تولید</th>
                <th className="p-2.5">جمع ریالی روز</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 tabular-nums">
              {dailyTree.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-slate-500">
                    رکوردی در این بازه برای گزارش درختی روزانه یافت نشد.
                  </td>
                </tr>
              ) : (
                dailyTree.map((day) => {
                  const isOpen = expandedDays.has(day.date);
                  return (
                    <React.Fragment key={day.date}>
                      <tr
                        onClick={() => toggleDayExpand(day.date)}
                        className="hover:bg-slate-800/60 cursor-pointer font-bold"
                      >
                        <td className="p-2.5 text-sky-300 flex items-center gap-1.5">
                          {isOpen ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronLeft className="w-3.5 h-3.5" />
                          )}
                          <span>{toPersianDigits(day.date)}</span>
                          <span className="text-[10px] text-slate-400 font-normal">
                            ({toPersianDigits(day.entries.length)} ردیف)
                          </span>
                        </td>
                        <td className="p-2.5 text-emerald-300">
                          {toPersianDigits(day.eodSurplus.qty)} / {formatWithCommas(day.eodSurplus.valueRial)}
                        </td>
                        <td className="p-2.5 text-sky-300">
                          {toPersianDigits(day.returnToProduction.qty)} /{' '}
                          {formatWithCommas(day.returnToProduction.valueRial)}
                        </td>
                        <td className="p-2.5 text-amber-300">
                          {toPersianDigits(day.workshopWaste.qty)} / {formatWithCommas(day.workshopWaste.valueRial)}
                        </td>
                        <td className="p-2.5 text-rose-300">
                          {toPersianDigits(day.customerReturnWaste.qty)} /{' '}
                          {formatWithCommas(day.customerReturnWaste.valueRial)}
                        </td>
                        <td className="p-2.5 text-rose-400">
                          {toPersianDigits(day.productionShortage.qty)} /{' '}
                          {formatWithCommas(day.productionShortage.valueRial)}
                        </td>
                        <td className="p-2.5 font-mono text-white">
                          {formatWithCommas(day.totalValueRial)} ریال
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-950/50">
                          <td colSpan={7} className="p-3">
                            <div className="space-y-1.5 pr-4 border-r-2 border-sky-500/40">
                              {day.entries.map((it) => (
                                <div
                                  key={it.id}
                                  className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-slate-900/90 border border-slate-800/80 text-[11px]"
                                >
                                  <div>
                                    <span className="font-bold text-white">{it.itemName}</span>{' '}
                                    <span className="text-sky-300">
                                      [{WASTE_SURPLUS_CATEGORY_LABELS_FA[it.category]}]
                                    </span>
                                    <span className="text-slate-400 mr-2">
                                      {it.departmentName || 'عمومی'} · {it.reason}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-3 font-mono">
                                    <span>
                                      {toPersianDigits(it.qty)} {it.unit}
                                    </span>
                                    <span className="text-amber-300">
                                      {formatWithCommas(it.totalValueRial)} ریال
                                    </span>
                                    <span className="text-emerald-300">
                                      {it.journalVoucherNo || 'بدون سند'}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
