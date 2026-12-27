/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Daily Provisional COGS Estimation, Theoretical vs Actual Material Consumption Reconciliation,
 * and Monthly Consolidated Actual COGS Closeout Panel.
 *
 * Mounted inside `CogsManagement.tsx` as «بهای برآوردی و بستن ماه».
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { SearchableSelect } from '../SearchableSelect';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  Lock,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import type {
  AccInventoryMovement,
  DailyCogsLedgerEntry,
  InventoryBalanceRow,
  MaterialVarianceDisposition,
  MonthlyCogsCloseoutRecord,
  MonthlyParentVarianceRow,
  MonthlySubItemConsumptionRow,
  PosInvoiceRecord,
} from '../../shared/erpOperations';
import {
  aggregateParentItemBalances,
  computeEstimatedDailyProductionAndConsumption,
  getFormulaEligibleItems,
  getSubItemsOf,
  isSubItem,
} from '../../shared/itemHierarchy';
import {
  executeMonthlyCogsCloseoutApi,
  fetchDailyCogsLedger,
  fetchInventoryBalances,
  fetchInventoryMovements,
  fetchMonthlyCogsCloseouts,
  fetchPosInvoices,
  reverseMonthlyCogsCloseoutApi,
} from '../../services/erpOperationsService';
import {
  formatWithCommas,
  getTodayJalali,
  toPersianDigits,
} from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
}

const JALALI_MONTHS = [
  { value: 1, label: 'فروردین' },
  { value: 2, label: 'اردیبهشت' },
  { value: 3, label: 'خرداد' },
  { value: 4, label: 'تیر' },
  { value: 5, label: 'مرداد' },
  { value: 6, label: 'شهریور' },
  { value: 7, label: 'مهر' },
  { value: 8, label: 'آبان' },
  { value: 9, label: 'آذر' },
  { value: 10, label: 'دی' },
  { value: 11, label: 'بهمن' },
  { value: 12, label: 'اسفند' },
];

const VARIANCE_CLASS_LABELS: Record<MaterialVarianceDisposition, string> = {
  pending_review: 'در انتظار بررسی (مسدودکننده بستن ماه)',
  normal_production_variance: 'تفاوت عادی مصرف تولید (تأییدشده)',
  waste_or_spoilage: 'ضایعات و پرت واقعی کارگاه',
  shortage_or_unrecorded: 'کسری انبار / مصرف ثبت‌نشده',
};

export const MonthlyCogsCloseoutPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  canApprove,
}) => {
  const feedback = useErpFeedback();
  const today = getTodayJalali();
  const [selectedYear, setSelectedYear] = useState<number>(() => Number(today.split('/')[0]) || 1405);
  const [selectedMonth, setSelectedMonth] = useState<number>(() => Number(today.split('/')[1]) || 1);
  const [subTab, setSubTab] = useState<'daily_estimate' | 'monthly_close' | 'daily_ledger'>('daily_estimate');

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [posInvoices, setPosInvoices] = useState<PosInvoiceRecord[]>([]);
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [movements, setMovements] = useState<AccInventoryMovement[]>([]);
  const [dailyLedger, setDailyLedger] = useState<DailyCogsLedgerEntry[]>([]);
  const [closeouts, setCloseouts] = useState<MonthlyCogsCloseoutRecord[]>([]);

  // Monthly close controls
  const [openingAuditId, setOpeningAuditId] = useState<string>('');
  const [closingAuditId, setClosingAuditId] = useState<string>('');
  const [closeDate, setCloseDate] = useState<string>(today);
  const [closeNotes, setCloseNotes] = useState<string>('');
  const [varianceDecisions, setVarianceDecisions] = useState<
    Record<string, { classification: MaterialVarianceDisposition; note: string }>
  >({});

  // Reversal modal
  const [reverseTarget, setReverseTarget] = useState<MonthlyCogsCloseoutRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const periodItems = useMemo(
    () => (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId),
    [db.items, activePeriodId]
  );

  const periodProducts = useMemo(
    () => (db.products || []).filter((p) => !p.periodId || p.periodId === activePeriodId),
    [db.products, activePeriodId]
  );

  const periodFormulas = useMemo(
    () => (db.productFormulas || []).filter((f) => !f.periodId || f.periodId === activePeriodId),
    [db.productFormulas, activePeriodId]
  );

  const periodEodSurplus = useMemo(
    () => (db.endOfDaySurplusRecords || []).filter((r) => !r.periodId || r.periodId === activePeriodId),
    [db.endOfDaySurplusRecords, activePeriodId]
  );

  const periodAudits = useMemo(
    () =>
      (db.stockCountAudits || [])
        .filter((a) => !a.periodId || a.periodId === activePeriodId)
        .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [db.stockCountAudits, activePeriodId]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [posRes, balRes, movRes, ledgerRes, closeRes] = await Promise.all([
        fetchPosInvoices(activePeriodId, activeBranchId).catch(() => ({ ok: true as const, invoices: [] })),
        fetchInventoryBalances(activePeriodId, activeBranchId).catch(() => ({ ok: true as const, rows: [] })),
        fetchInventoryMovements(activePeriodId, activeBranchId, { limit: 2000 }).catch(() => ({
          ok: true as const,
          movements: [],
        })),
        fetchDailyCogsLedger(activePeriodId, activeBranchId, {
          jalaliYear: selectedYear,
          jalaliMonth: selectedMonth,
        }).catch(() => ({ ok: true as const, entries: [] })),
        fetchMonthlyCogsCloseouts(activePeriodId, activeBranchId).catch(() => ({
          ok: true as const,
          closeouts: [],
        })),
      ]);
      setPosInvoices(posRes.invoices || []);
      setBalances(balRes.rows || []);
      setMovements(movRes.movements || []);
      setDailyLedger(ledgerRes.entries || []);
      setCloseouts(closeRes.closeouts || []);
    } finally {
      setLoading(false);
    }
  }, [activePeriodId, activeBranchId, selectedYear, selectedMonth]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Mid-period / interim audits are strictly for internal control and excluded from Monthly COGS
  const cogsEligibleAudits = useMemo(
    () => periodAudits.filter((a) => a.auditType !== 'mid_period' && a.auditType !== 'interim'),
    [periodAudits]
  );

  const openingBalanceMovements = useMemo(
    () => movements.filter((m) => m.itemKind === 'item' && m.movementType === 'opening_balance'),
    [movements]
  );

  // Auto-select opening (previous month's closing audit, or opening_balance if Month 1) & current month closing audit
  useEffect(() => {
    const prevMonthClosing =
      selectedMonth > 1
        ? cogsEligibleAudits.find(
            (a) =>
              a.auditType === 'closing' &&
              a.jalaliYear === selectedYear &&
              a.jalaliMonth === selectedMonth - 1
          )
        : undefined;
    const legacyOpening = cogsEligibleAudits.find(
      (a) => a.auditType === 'opening' && a.jalaliYear === selectedYear && a.jalaliMonth === selectedMonth
    );
    const curClosing = cogsEligibleAudits.find(
      (a) => a.auditType === 'closing' && a.jalaliYear === selectedYear && a.jalaliMonth === selectedMonth
    );
    setOpeningAuditId(prevMonthClosing?.id || legacyOpening?.id || '');
    setClosingAuditId(curClosing?.id || '');
  }, [cogsEligibleAudits, selectedYear, selectedMonth]);

  const aggregatedParents = useMemo(
    () => aggregateParentItemBalances(periodItems, balances),
    [periodItems, balances]
  );

  // 1) Daily Estimated Production & Theoretical Material Consumption (strictly from POS + EOD surplus, NEVER production schedule)
  const dailyEst = useMemo(
    () =>
      computeEstimatedDailyProductionAndConsumption({
        items: periodItems,
        products: periodProducts,
        formulas: periodFormulas,
        posInvoices,
        eodSurplusRecords: periodEodSurplus,
        aggregatedBalances: aggregatedParents,
        jalaliYear: selectedYear,
        jalaliMonth: selectedMonth,
      }),
    [
      periodItems,
      periodProducts,
      periodFormulas,
      posInvoices,
      periodEodSurplus,
      aggregatedParents,
      selectedYear,
      selectedMonth,
    ]
  );

  // 2) Monthly Sub-Item Actual Consumption Calculation:
  //    Actual Consumption = Opening + Purchases/In - Actual Closing Count - Other Issues/Returns
  const monthPrefix = `${selectedYear}/${String(selectedMonth).padStart(2, '0')}/`;

  const subItemConsumptionRows = useMemo<MonthlySubItemConsumptionRow[]>(() => {
    const openingCounts = new Map<string, { qty: number; val: number }>();
    const closingCounts = new Map<string, { qty: number; val: number }>();

    if (openingAuditId) {
      for (const sc of db.stockCounts || []) {
        if (sc.periodId && sc.periodId !== activePeriodId) continue;
        if (sc.entityKind === 'product') continue;
        if (sc.auditId === openingAuditId) {
          const cur = openingCounts.get(sc.itemId) || { qty: 0, val: 0 };
          cur.qty += Number(sc.totalCalculatedQty || 0);
          cur.val += Math.round(Number(sc.value || 0));
          openingCounts.set(sc.itemId, cur);
        }
      }
    } else {
      // No prior closing audit selected (e.g. Month 1): derive opening inventory from opening_balance movements
      // (created from prior fiscal year closing voucher; naturally 0 if none exist)
      for (const m of openingBalanceMovements) {
        const qtyDelta = Number(m.qtyDelta || 0);
        if (qtyDelta === 0) continue;
        const totalCost = Math.round(Number(m.totalCostRial || 0));
        const cur = openingCounts.get(m.itemId) || { qty: 0, val: 0 };
        cur.qty += qtyDelta;
        cur.val += Math.abs(totalCost);
        openingCounts.set(m.itemId, cur);
      }
    }

    for (const sc of db.stockCounts || []) {
      if (sc.periodId && sc.periodId !== activePeriodId) continue;
      if (sc.entityKind === 'product') continue;
      if (closingAuditId && sc.auditId === closingAuditId) {
        const cur = closingCounts.get(sc.itemId) || { qty: 0, val: 0 };
        cur.qty += Number(sc.totalCalculatedQty || 0);
        cur.val += Math.round(Number(sc.value || 0));
        closingCounts.set(sc.itemId, cur);
      }
    }

    const purchInMap = new Map<string, { qty: number; val: number }>();
    const otherOutMap = new Map<string, { qty: number; val: number }>();
    for (const m of movements) {
      if (m.itemKind !== 'item') continue;
      if (!m.effectiveDate || !m.effectiveDate.startsWith(monthPrefix)) continue;
      const qtyDelta = Number(m.qtyDelta || 0);
      const totalCost = Math.abs(Math.round(Number(m.totalCostRial || 0)));
      // Exclude opening_balance here so prior-year opening inventory is NEVER double-counted in monthly purchases
      if (qtyDelta > 0 && ['purchase_receipt', 'manual_receipt'].includes(m.movementType)) {
        const cur = purchInMap.get(m.itemId) || { qty: 0, val: 0 };
        cur.qty += qtyDelta;
        cur.val += totalCost;
        purchInMap.set(m.itemId, cur);
      } else if (
        qtyDelta < 0 &&
        ['purchase_return', 'waste_disposal', 'sale_issue', 'manual_issue'].includes(m.movementType)
      ) {
        const cur = otherOutMap.get(m.itemId) || { qty: 0, val: 0 };
        cur.qty += Math.abs(qtyDelta);
        cur.val += totalCost;
        otherOutMap.set(m.itemId, cur);
      }
    }

    const balByItem = new Map<string, { qty: number; val: number; avg: number }>();
    for (const b of balances) {
      if (b.itemKind !== 'item') continue;
      const cur = balByItem.get(b.itemId) || { qty: 0, val: 0, avg: 0 };
      cur.qty += Number(b.endingQty || 0);
      cur.val += Math.round(Number(b.endingValueRial || 0));
      cur.avg = cur.qty > 0.0001 ? Math.round(cur.val / cur.qty) : b.weightedAvgUnitCostRial || cur.avg;
      balByItem.set(b.itemId, cur);
    }

    const parentMap = new Map<string, (typeof periodItems)[number]>(periodItems.map((i) => [i.id, i]));
    const rows: MonthlySubItemConsumptionRow[] = [];

    for (const it of periodItems) {
      const hasChildren = getSubItemsOf(periodItems, it.id).length > 0;
      const opn = openingCounts.get(it.id) || { qty: 0, val: 0 };
      const cls = closingCounts.get(it.id);
      const pin = purchInMap.get(it.id) || { qty: 0, val: 0 };
      const oout = otherOutMap.get(it.id) || { qty: 0, val: 0 };
      const bal = balByItem.get(it.id) || { qty: 0, val: 0, avg: 0 };

      // Skip parent items that have sub-items AND zero legacy activity/stock (prevents double-counting!)
      if (hasChildren && opn.qty === 0 && pin.qty === 0 && (!cls || cls.qty === 0) && bal.qty === 0) {
        continue;
      }

      const closingBookQty = Number((opn.qty + pin.qty - oout.qty).toFixed(4));
      const closingActualQty = cls ? Number(cls.qty.toFixed(4)) : Number(bal.qty.toFixed(4));
      const stockCountVarianceQty = Number((closingActualQty - closingBookQty).toFixed(4));

      // Actual Consumption = Opening + Purchases/In - Actual Closing - Other Outs/Returns
      const actualConsumptionQty = Number(
        Math.max(0, opn.qty + pin.qty - closingActualQty - oout.qty).toFixed(4)
      );

      // Weighted Average Unit Cost strictly from Opening + Purchases value / qty (never simple supplier average!)
      const totalAvailQty = opn.qty + pin.qty;
      const totalAvailVal = opn.val + pin.val;
      const weightedAvgUnitCostRial =
        totalAvailQty > 0.0001
          ? Math.round(totalAvailVal / totalAvailQty)
          : bal.avg > 0
            ? bal.avg
            : Math.round(Number(it.price || 0));

      const actualConsumptionValueRial = Math.round(actualConsumptionQty * weightedAvgUnitCostRial);

      if (
        opn.qty === 0 &&
        pin.qty === 0 &&
        closingActualQty === 0 &&
        actualConsumptionQty === 0 &&
        !isSubItem(it)
      ) {
        continue;
      }

      const parentObj = it.parentItemId ? parentMap.get(String(it.parentItemId)) : null;

      rows.push({
        itemId: it.id,
        itemCode: it.code,
        itemName: it.name,
        parentItemId: it.parentItemId || null,
        parentItemName: parentObj?.name || null,
        unit: it.unit || 'کیلوگرم',
        openingQty: Number(opn.qty.toFixed(4)),
        openingValueRial: Math.round(opn.val),
        purchaseAndInQty: Number(pin.qty.toFixed(4)),
        purchaseAndInValueRial: Math.round(pin.val),
        otherOutAndReturnQty: Number(oout.qty.toFixed(4)),
        otherOutAndReturnValueRial: Math.round(oout.val),
        closingActualQty,
        closingBookQty,
        stockCountVarianceQty,
        actualConsumptionQty,
        weightedAvgUnitCostRial,
        actualConsumptionValueRial,
      });
    }

    return rows;
  }, [db.stockCounts, activePeriodId, openingAuditId, closingAuditId, movements, openingBalanceMovements, monthPrefix, balances, periodItems]);

  // 3) Parent-Level Theoretical vs Actual Consumption Variance (aggregates own legacy + all sub-items!)
  const parentVarianceRows = useMemo<MonthlyParentVarianceRow[]>(() => {
    const theoByParent = new Map<string, (typeof dailyEst.materialConsumptionRows)[number]>(
      dailyEst.materialConsumptionRows.map((r) => [r.parentItemId, r])
    );
    const parentItems = getFormulaEligibleItems(periodItems);
    const rows: MonthlyParentVarianceRow[] = [];

    for (const parent of parentItems) {
      const subRows = subItemConsumptionRows.filter(
        (s) => s.itemId === parent.id || s.parentItemId === parent.id
      );
      const theo = theoByParent.get(parent.id);
      if (subRows.length === 0 && !theo) continue;

      const openingQty = Number(subRows.reduce((a, b) => a + b.openingQty, 0).toFixed(4));
      const purchaseAndInQty = Number(subRows.reduce((a, b) => a + b.purchaseAndInQty, 0).toFixed(4));
      const closingActualQty = Number(subRows.reduce((a, b) => a + b.closingActualQty, 0).toFixed(4));
      const actualConsumptionQty = Number(subRows.reduce((a, b) => a + b.actualConsumptionQty, 0).toFixed(4));
      const actualCostRial = subRows.reduce((a, b) => a + b.actualConsumptionValueRial, 0);

      const weightedAvgUnitCostRial =
        actualConsumptionQty > 0.0001
          ? Math.round(actualCostRial / actualConsumptionQty)
          : theo?.weightedAvgUnitCostRial || Math.round(Number(parent.price || 0));

      const theoreticalFormulaQty = Number((theo?.theoreticalConsumedQty || 0).toFixed(4));
      const theoreticalCostRial = Math.round(theoreticalFormulaQty * weightedAvgUnitCostRial);
      const varianceQty = Number((actualConsumptionQty - theoreticalFormulaQty).toFixed(4));
      const varianceCostRial = Math.round(actualCostRial - theoreticalCostRial);

      const dec = varianceDecisions[parent.id];
      const defaultClass: MaterialVarianceDisposition =
        Math.abs(varianceQty) < 0.001 ? 'normal_production_variance' : 'pending_review';

      rows.push({
        parentItemId: parent.id,
        parentItemCode: parent.code,
        parentItemName: parent.name,
        unit: parent.unit || 'کیلوگرم',
        subItemCount: getSubItemsOf(periodItems, parent.id).length,
        openingQty,
        purchaseAndInQty,
        closingActualQty,
        actualConsumptionQty,
        theoreticalFormulaQty,
        varianceQty,
        weightedAvgUnitCostRial,
        theoreticalCostRial,
        actualCostRial,
        varianceCostRial,
        varianceClassification: dec?.classification || defaultClass,
        reviewNote: dec?.note || '',
      });
    }

    return rows;
  }, [periodItems, subItemConsumptionRows, dailyEst.materialConsumptionRows, varianceDecisions]);

  const unreviewedVarianceCount = useMemo(
    () =>
      parentVarianceRows.filter(
        (r) => Math.abs(r.varianceQty) >= 0.001 && r.varianceClassification === 'pending_review'
      ).length,
    [parentVarianceRows]
  );

  const activeCloseoutForMonth = useMemo(
    () =>
      closeouts.find(
        (c) => c.status === 'finalized' && c.jalaliYear === selectedYear && c.jalaliMonth === selectedMonth
      ) || null,
    [closeouts, selectedYear, selectedMonth]
  );

  const monthSummary = useMemo(() => {
    const provTotal = dailyLedger
      .filter((d) => d.costingStatus !== 'reversed')
      .reduce((s, d) => s + Number(d.provisionalTotalCogsRial || 0), 0);
    const actualTotal = parentVarianceRows.reduce((s, r) => s + r.actualCostRial, 0);
    const stdTotal = parentVarianceRows.reduce((s, r) => s + r.theoreticalCostRial, 0);
    const varTotal = parentVarianceRows.reduce((s, r) => s + r.varianceCostRial, 0);
    const estProfit = dailyEst.totalEstimatedPosRevenueRial - (actualTotal > 0 ? actualTotal : dailyEst.totalEstimatedMaterialCostRial);
    return { provTotal, actualTotal, stdTotal, varTotal, estProfit };
  }, [dailyLedger, parentVarianceRows, dailyEst]);

  const handleExecuteMonthlyClose = async () => {
    if (!canApprove) {
      feedback.error('فقط مدیر یا حسابدار تأییدکننده مجاز به بستن بهای تمام‌شده ماهانه است.');
      return;
    }
    if (unreviewedVarianceCount > 0) {
      feedback.error(
        `تعداد ${toPersianDigits(unreviewedVarianceCount)} قلم دارای مغایرت مصرف «در انتظار بررسی» است. ابتدا علت مغایرت هر کالا را مشخص کنید تا مغایرت بدون بررسی به مصرف عادی تبدیل نشود.`
      );
      return;
    }

    setBusy(true);
    try {
      const res = await executeMonthlyCogsCloseoutApi(
        activePeriodId,
        {
          jalaliYear: selectedYear,
          jalaliMonth: selectedMonth,
          closeDate,
          openingAuditId: openingAuditId || null,
          closingAuditId: closingAuditId || null,
          subItemBreakdown: subItemConsumptionRows,
          parentVarianceBreakdown: parentVarianceRows,
          notes: closeNotes.trim() || null,
        },
        activeBranchId
      );
      feedback.success(
        `بستن ماهانه ${res.closeout.monthLabel} با موفقیت انجام شد: ${toPersianDigits(
          res.closeout.adjustedDailyRecordCount
        )} رکورد بهای روزانه اصلاح و سند تجمیعی ماهانه شماره ${toPersianDigits(
          res.closeout.consolidatedVoucherNo || '—'
        )} صادر گردید.`
      );
      await loadAll();
      setSubTab('daily_ledger');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بستن بهای تمام‌شده ماهانه');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReverseCloseout = async () => {
    if (!reverseTarget) return;
    setBusy(true);
    try {
      await reverseMonthlyCogsCloseoutApi(
        activePeriodId,
        reverseTarget.id,
        reverseReason.trim() || 'برگشت بستن ماهانه جهت اصلاح شمارش یا نرخ‌ها',
        activeBranchId
      );
      feedback.success(`سند بستن ماهانه ${reverseTarget.closeNo} برگشت خورد و رکوردهای روزانه به حالت برآوردی بازگشتند.`);
      setReverseTarget(null);
      setReverseReason('');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت سند بستن ماهانه');
    } finally {
      setBusy(false);
    }
  };

  const selectedMonthName = JALALI_MONTHS.find((m) => m.value === selectedMonth)?.label || `ماه ${selectedMonth}`;

  return (
    <div className="space-y-5 text-right" dir="rtl">
      {/* Month selector & Policy banner */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Calculator className="h-5 w-5 text-emerald-500" />
              بهای تمام‌شده برآوردی روزانه و بستن واقعی ماهانه
              <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                {activeCloseoutForMonth ? 'بسته‌شده و نهایی' : 'برآوردی / موقت (بدون سند دفترکل روزانه)'}
              </span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              مصرف روزانه صرفاً از فروش قطعی صندوق + مازاد/برگشتی روزانه (بدون دخالت برنامه تولید) برآورد می‌شود و پس از انبارگردانی پایان ماه، بهای روزانه اصلاح و یک سند تجمیعی ماهانه در دفترکل صادر می‌گردد.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="number"
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value) || 1405)}
              className="w-20 px-2.5 py-1.5 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-bold text-center"
            />
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(Number(e.target.value))}
              className="px-3 py-1.5 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-bold"
            >
              {JALALI_MONTHS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            <ErpButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={loadAll}
              disabled={loading}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200 dark:border-slate-800 pt-3">
          <button
            type="button"
            onClick={() => setSubTab('daily_estimate')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
              subTab === 'daily_estimate'
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <TrendingUp className="h-4 w-4" />
            ۱. برآورد روزانه تولید، مصرف نظری و سود/زیان موقت
          </button>
          <button
            type="button"
            onClick={() => setSubTab('monthly_close')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
              subTab === 'monthly_close'
                ? 'bg-sky-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <Lock className="h-4 w-4" />
            ۲. تطبیق انبارگردانی، بررسی مغایرت و بستن ماه
            {unreviewedVarianceCount > 0 && !activeCloseoutForMonth && (
              <span className="px-1.5 py-0.5 rounded bg-rose-500 text-white text-[10px]">
                {toPersianDigits(unreviewedVarianceCount)}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('daily_ledger')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
              subTab === 'daily_ledger'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <ClipboardList className="h-4 w-4" />
            ۳. دفتر ردیابی بهای روزانه و اسناد بستن ماه ({toPersianDigits(dailyLedger.length)})
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <KpiStrip
        items={[
          {
            label: `فروش قطعی صندوق (${selectedMonthName})`,
            value: `${toPersianDigits(formatWithCommas(dailyEst.totalEstimatedPosRevenueRial))} ریال`,
            sublabel: `${toPersianDigits(dailyEst.dailyProductionRows.length)} ردیف روز-محصول`,
            tone: 'info',
          },
          {
            label: 'بهای مصرف نظری مواد (برآوردی/موقت)',
            value: `${toPersianDigits(formatWithCommas(dailyEst.totalEstimatedMaterialCostRial))} ریال`,
            sublabel: 'فرمول × تولید برآوردی (میانگین موزون)',
            tone: 'warning',
          },
          {
            label: activeCloseoutForMonth ? 'بهای تمام‌شده واقعی (بسته‌شده)' : 'بهای واقعی محاسباتی از شمارش',
            value: `${toPersianDigits(
              formatWithCommas(
                activeCloseoutForMonth ? activeCloseoutForMonth.totalFinalCogsRial : monthSummary.actualTotal
              )
            )} ریال`,
            sublabel: activeCloseoutForMonth
              ? `سند تجمیعی ${toPersianDigits(activeCloseoutForMonth.consolidatedVoucherNo || '—')}`
              : 'موجودی اول + خرید − شمارش پایان',
            tone: activeCloseoutForMonth ? 'success' : 'default',
          },
          {
            label: 'سود ناخالص برآوردی / محاسباتی ماه',
            value: `${toPersianDigits(formatWithCommas(monthSummary.estProfit))} ریال`,
            sublabel: activeCloseoutForMonth ? 'بر مبنای بهای واقعی نهایی' : 'برآوردی/موقت (در طول ماه)',
            tone: monthSummary.estProfit >= 0 ? 'success' : 'danger',
          },
        ]}
      />

      {/* ==================== TAB 1: DAILY ESTIMATE ==================== */}
      {subTab === 'daily_estimate' && (
        <div className="space-y-4">
          {/* Theoretical Material Consumption & Estimated Remaining Stock */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-black text-slate-900 dark:text-white">
                مصرف نظری مواد اولیه (کالاهای اصلی) و موجودی تقریبی باقی‌مانده — برآوردی/موقت
              </h4>
              <span className="text-[11px] font-bold text-amber-600 dark:text-amber-400">
                توجه: موجودی باقی‌مانده صرفاً برآوردی است و موجودی قطعی پس از شمارش پایان ماه تعیین می‌شود.
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 text-right">کالا اصلی</th>
                    <th className="px-3 py-2 text-left">موجودی در دسترس (تجمیعی)</th>
                    <th className="px-3 py-2 text-left">مصرف نظری (فرمول × تولید برآوردی)</th>
                    <th className="px-3 py-2 text-left">موجودی تقریبی باقی‌مانده (برآوردی)</th>
                    <th className="px-3 py-2 text-left">نرخ میانگین موزون (ریال)</th>
                    <th className="px-3 py-2 text-left">بهای مصرف برآوردی (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {dailyEst.materialConsumptionRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        فروش قطعی صندوق یا مازاد روزانه‌ای با فرمول محصول در {selectedMonthName} {toPersianDigits(selectedYear)} یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    dailyEst.materialConsumptionRows.map((row) => (
                      <tr key={row.parentItemId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-bold text-slate-900 dark:text-slate-100">
                          {row.parentItemName}{' '}
                          <span className="font-mono text-[10px] text-slate-400">({toPersianDigits(row.parentItemCode)})</span>
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums">
                          {toPersianDigits(formatWithCommas(row.openingPlusPurchasesQty))} {row.unit}
                        </td>
                        <td className="px-3 py-2 text-left font-bold tabular-nums text-amber-600 dark:text-amber-400">
                          {toPersianDigits(formatWithCommas(row.theoreticalConsumedQty))} {row.unit}
                        </td>
                        <td
                          className={`px-3 py-2 text-left font-bold tabular-nums ${
                            row.estimatedRemainingQty < 0 ? 'text-rose-600' : 'text-sky-600 dark:text-sky-400'
                          }`}
                        >
                          {toPersianDigits(formatWithCommas(row.estimatedRemainingQty))} {row.unit}
                          <span className="mr-1 text-[10px] font-normal text-slate-400">(برآوردی)</span>
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums">
                          {toPersianDigits(formatWithCommas(row.weightedAvgUnitCostRial))}
                        </td>
                        <td className="px-3 py-2 text-left font-bold tabular-nums text-slate-900 dark:text-white">
                          {toPersianDigits(formatWithCommas(row.estimatedCostRial))}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Daily Estimated Production Breakdown */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
            <h4 className="text-sm font-black text-slate-900 dark:text-white">
              تولید برآوردی روزانه محصولات (تفکیک فروش قطعی، مازاد قابل‌استفاده، برگشت به تولید و ضایعات)
            </h4>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 text-right">تاریخ</th>
                    <th className="px-3 py-2 text-right">محصول</th>
                    <th className="px-3 py-2 text-left">خالص فروش صندوق</th>
                    <th className="px-3 py-2 text-left">مازاد قابل‌استفاده</th>
                    <th className="px-3 py-2 text-left">برگشت به تولید (جدا)</th>
                    <th className="px-3 py-2 text-left">ضایعات روزانه</th>
                    <th className="px-3 py-2 text-left">تولید برآوردی روز</th>
                    <th className="px-3 py-2 text-left">بهای موقت فروش (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {dailyEst.dailyProductionRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        داده روزانه‌ای برای این ماه ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    dailyEst.dailyProductionRows.map((r, i) => (
                      <tr key={`${r.date}-${r.productId}-${i}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-mono">{toPersianDigits(r.date)}</td>
                        <td className="px-3 py-2 font-bold">{r.productName}</td>
                        <td className="px-3 py-2 text-left tabular-nums">{toPersianDigits(formatWithCommas(r.netPosSoldQty))}</td>
                        <td className="px-3 py-2 text-left tabular-nums text-emerald-600">{toPersianDigits(formatWithCommas(r.eodUsableSurplusQty))}</td>
                        <td className="px-3 py-2 text-left tabular-nums text-sky-600">{toPersianDigits(formatWithCommas(r.returnToProductionQty))}</td>
                        <td className="px-3 py-2 text-left tabular-nums text-rose-600">{toPersianDigits(formatWithCommas(r.wasteQty))}</td>
                        <td className="px-3 py-2 text-left font-black tabular-nums text-amber-600">
                          {toPersianDigits(formatWithCommas(r.estimatedProductionQty))} {r.unit}
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums">
                          {toPersianDigits(formatWithCommas(r.provisionalTotalCogsRial))}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: MONTHLY RECONCILIATION & CLOSEOUT ==================== */}
      {subTab === 'monthly_close' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  مبنای موجودی ابتدای ماه (پایان ماه قبل / افتتاحیه)
                </label>
                <SearchableSelect
                  value={openingAuditId}
                  onChange={setOpeningAuditId}
                  placeholder={
                    openingBalanceMovements.length > 0
                      ? `-- خودکار از سند/ورود افتتاحیه انبار (${toPersianDigits(openingBalanceMovements.length)} ردیف) --`
                      : '-- خودکار: بدون افتتاحیه / ابتدای دوره صفر --'
                  }
                  searchPlaceholder="جستجوی عنوان یا تاریخ انبارگردانی..."
                  options={[
                    {
                      value: '',
                      label:
                        openingBalanceMovements.length > 0
                          ? `-- خودکار از سند/ورود افتتاحیه انبار (${toPersianDigits(openingBalanceMovements.length)} ردیف) --`
                          : '-- خودکار: بدون افتتاحیه / ابتدای دوره صفر --',
                    },
                    ...cogsEligibleAudits.map((a) => ({
                      value: a.id,
                      label: `${a.title} (${toPersianDigits(a.date)})${a.auditType === 'closing' ? ' — پایان ماه' : ''}`,
                    })),
                  ]}
                  className="w-full"
                />
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                  {openingAuditId
                    ? 'بر مبنای انبارگردانی پایان ماه قبل / دوره انتخابی'
                    : openingBalanceMovements.length > 0
                      ? 'بر مبنای ورود افتتاحیه انبار (اختتامیه سال مالی قبل)'
                      : 'ماه اول بدون سال قبل: موجودی ابتدای ماه صفر لحاظ می‌شود'}
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  انبارگردانی پایان ماه *
                </label>
                <SearchableSelect
                  value={closingAuditId}
                  onChange={setClosingAuditId}
                  placeholder="-- انتخاب شمارش پایان ماه (میان‌دوره‌ای حذف شده) --"
                  searchPlaceholder="جستجوی عنوان یا تاریخ انبارگردانی..."
                  options={[
                    { value: '', label: '-- انتخاب شمارش پایان ماه (میان‌دوره‌ای حذف شده) --' },
                    ...cogsEligibleAudits.map((a) => ({
                      value: a.id,
                      label: `${a.title} (${toPersianDigits(a.date)})${a.auditType === 'closing' ? ' — پایان ماه' : ''}`,
                    })),
                  ]}
                  className="w-full"
                />
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                  شمارش‌های میان‌دوره‌ای (کنترل داخلی) در بستن بهای ماه لحاظ نمی‌شوند.
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  تاریخ سند تجمیعی پایان ماه
                </label>
                <ShamsiDatePicker value={closeDate} onChange={setCloseDate} />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  توضیحات بستن ماه
                </label>
                <input
                  type="text"
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                  placeholder="توضیحات تایید انبارگردانی و نرخ واقعی..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>

            {/* Parent Variance Review Table */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">
                  مقایسه مصرف واقعی (از انبارگردانی زیرکالاها) با مصرف نظری فرمول و بررسی مغایرت‌ها
                </h4>
                {unreviewedVarianceCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-600">
                    <AlertTriangle className="h-4 w-4" />
                    {toPersianDigits(unreviewedVarianceCount)} قلم مغایرت بررسی‌نشده (تعیین علت الزامی است)
                  </span>
                )}
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3 py-2 text-right">کالا اصلی</th>
                      <th className="px-3 py-2 text-left">مصرف واقعی</th>
                      <th className="px-3 py-2 text-left">مصرف نظری فرمول</th>
                      <th className="px-3 py-2 text-left">مغایرت (مقدار)</th>
                      <th className="px-3 py-2 text-left">میانگین موزون واقعی</th>
                      <th className="px-3 py-2 text-left">ارزش مغایرت (ریال)</th>
                      <th className="px-3 py-2 text-right">تعیین علت / وضعیت بررسی *</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {parentVarianceRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                          برای محاسبه مصرف واقعی، دوره انبارگردانی ابتدای/پایان ماه را انتخاب کنید.
                        </td>
                      </tr>
                    ) : (
                      parentVarianceRows.map((row) => {
                        const needsReview = Math.abs(row.varianceQty) >= 0.001;
                        return (
                          <tr key={row.parentItemId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-3 py-2 font-bold">
                              {row.parentItemName}
                              {row.subItemCount > 0 && (
                                <span className="mr-1.5 text-[10px] text-sky-600 font-normal">
                                  ({toPersianDigits(row.subItemCount)} زیرکالا)
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-left font-bold tabular-nums">
                              {toPersianDigits(formatWithCommas(row.actualConsumptionQty))} {row.unit}
                            </td>
                            <td className="px-3 py-2 text-left tabular-nums text-slate-500">
                              {toPersianDigits(formatWithCommas(row.theoreticalFormulaQty))} {row.unit}
                            </td>
                            <td
                              className={`px-3 py-2 text-left font-bold tabular-nums ${
                                Math.abs(row.varianceQty) < 0.001
                                  ? 'text-emerald-600'
                                  : row.varianceQty > 0
                                    ? 'text-rose-600'
                                    : 'text-sky-600'
                              }`}
                            >
                              {row.varianceQty > 0 ? '+' : ''}
                              {toPersianDigits(formatWithCommas(row.varianceQty))}
                            </td>
                            <td className="px-3 py-2 text-left tabular-nums">
                              {toPersianDigits(formatWithCommas(row.weightedAvgUnitCostRial))}
                            </td>
                            <td
                              className={`px-3 py-2 text-left font-bold tabular-nums ${
                                row.varianceCostRial > 0 ? 'text-rose-600' : 'text-emerald-600'
                              }`}
                            >
                              {row.varianceCostRial > 0 ? '+' : ''}
                              {toPersianDigits(formatWithCommas(row.varianceCostRial))}
                            </td>
                            <td className="px-3 py-2">
                              {needsReview ? (
                                <select
                                  value={row.varianceClassification}
                                  onChange={(e) =>
                                    setVarianceDecisions((prev) => ({
                                      ...prev,
                                      [row.parentItemId]: {
                                        classification: e.target.value as MaterialVarianceDisposition,
                                        note: prev[row.parentItemId]?.note || '',
                                      },
                                    }))
                                  }
                                  className={`w-full px-2 py-1 text-[11px] rounded-lg border ${
                                    row.varianceClassification === 'pending_review'
                                      ? 'border-rose-400 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200 font-bold'
                                      : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950'
                                  }`}
                                >
                                  {Object.entries(VARIANCE_CLASS_LABELS).map(([k, lbl]) => (
                                    <option key={k} value={k}>
                                      {lbl}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="text-[11px] text-emerald-600 font-bold">بدون مغایرت</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Sub-item detail table */}
            {subItemConsumptionRows.length > 0 && (
              <div className="space-y-2 pt-2">
                <h4 className="text-xs font-black text-slate-700 dark:text-slate-200">
                  جزئیات مصرف محاسباتی به تفکیک زیرکالا (موجودی اول + خرید − پایان واقعی − سایر خروج‌ها)
                </h4>
                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 max-h-72">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-50 dark:bg-slate-950 sticky top-0 text-slate-500">
                      <tr>
                        <th className="px-2.5 py-2 text-right">زیرکالا</th>
                        <th className="px-2.5 py-2 text-left">اول ماه</th>
                        <th className="px-2.5 py-2 text-left">خرید و ورود</th>
                        <th className="px-2.5 py-2 text-left">سایر خروج</th>
                        <th className="px-2.5 py-2 text-left">پایان واقعی</th>
                        <th className="px-2.5 py-2 text-left">مصرف واقعی</th>
                        <th className="px-2.5 py-2 text-left">نرخ میانگین موزون</th>
                        <th className="px-2.5 py-2 text-left">بهای مصرف (ریال)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {subItemConsumptionRows.map((s) => (
                        <tr key={s.itemId}>
                          <td className="px-2.5 py-1.5 font-bold">
                            {s.itemName}
                            {s.parentItemName && (
                              <span className="block text-[10px] font-normal text-slate-400">
                                والد: {s.parentItemName}
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-1.5 text-left tabular-nums">{toPersianDigits(formatWithCommas(s.openingQty))}</td>
                          <td className="px-2.5 py-1.5 text-left tabular-nums text-emerald-600">{toPersianDigits(formatWithCommas(s.purchaseAndInQty))}</td>
                          <td className="px-2.5 py-1.5 text-left tabular-nums text-amber-600">{toPersianDigits(formatWithCommas(s.otherOutAndReturnQty))}</td>
                          <td className="px-2.5 py-1.5 text-left tabular-nums text-sky-600">{toPersianDigits(formatWithCommas(s.closingActualQty))}</td>
                          <td className="px-2.5 py-1.5 text-left font-bold tabular-nums">{toPersianDigits(formatWithCommas(s.actualConsumptionQty))}</td>
                          <td className="px-2.5 py-1.5 text-left tabular-nums">{toPersianDigits(formatWithCommas(s.weightedAvgUnitCostRial))}</td>
                          <td className="px-2.5 py-1.5 text-left font-bold tabular-nums">{toPersianDigits(formatWithCommas(s.actualConsumptionValueRial))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500">
                {activeCloseoutForMonth ? (
                  <span className="text-emerald-600 font-bold">
                    این ماه قبلاً با شماره {toPersianDigits(activeCloseoutForMonth.closeNo)} (سند تجمیعی{' '}
                    {toPersianDigits(activeCloseoutForMonth.consolidatedVoucherNo || '—')}) بسته شده است.
                  </span>
                ) : (
                  <span>
                    پس از تأیید، تمام رکوردهای بهای روزانه این ماه با نرخ واقعی اصلاح و <strong>فقط یک سند تجمیعی ماهانه</strong> در دفترکل صادر می‌شود.
                  </span>
                )}
              </div>

              {!activeCloseoutForMonth && (
                <ErpButton
                  type="button"
                  variant="primary"
                  disabled={busy || !canApprove || unreviewedVarianceCount > 0}
                  onClick={handleExecuteMonthlyClose}
                  icon={<CheckCircle2 className="h-4 w-4" />}
                >
                  {busy
                    ? 'در حال اصلاح بهای روزانه و صدور سند تجمیعی...'
                    : `بستن ماه ${selectedMonthName} و صدور سند تجمیعی COGS`}
                </ErpButton>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: DAILY TRACEABILITY LEDGER & CLOSEOUT HISTORY ==================== */}
      {subTab === 'daily_ledger' && (
        <div className="space-y-4">
          {/* Monthly Closeouts History */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
            <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
              <FileSpreadsheet className="h-4 w-4 text-emerald-500" />
              اسناد تجمیعی بستن ماهانه بهای تمام‌شده
            </h4>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 text-right">شماره بستن / ماه</th>
                    <th className="px-3 py-2 text-left">جمع موقت روزانه</th>
                    <th className="px-3 py-2 text-left">بهای استاندارد</th>
                    <th className="px-3 py-2 text-left">مغایرت مصرف</th>
                    <th className="px-3 py-2 text-left">بهای نهایی کل</th>
                    <th className="px-3 py-2 text-center">سند تجمیعی دفترکل</th>
                    <th className="px-3 py-2 text-center">وضعیت / عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {closeouts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                        هنوز سند تجمیعی بستن ماهانه‌ای در این دوره صادر نشده است.
                      </td>
                    </tr>
                  ) : (
                    closeouts.map((c) => (
                      <tr key={c.id} className={c.status === 'reversed' ? 'opacity-60' : ''}>
                        <td className="px-3 py-2 font-bold">
                          <span className="font-mono">{toPersianDigits(c.closeNo)}</span> — {c.monthLabel}
                          <div className="text-[10px] font-normal text-slate-400">
                            {toPersianDigits(c.adjustedDailyRecordCount)} ردیف روزانه اصلاح‌شده
                          </div>
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums">
                          {toPersianDigits(formatWithCommas(c.totalProvisionalCogsRial))}
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums">
                          {toPersianDigits(formatWithCommas(c.totalFinalStandardCogsRial))}
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums text-amber-600">
                          {toPersianDigits(formatWithCommas(c.totalVarianceCogsRial))}
                        </td>
                        <td className="px-3 py-2 text-left font-black tabular-nums">
                          {toPersianDigits(formatWithCommas(c.totalFinalCogsRial))}
                        </td>
                        <td className="px-3 py-2 text-center font-mono">
                          {c.consolidatedVoucherNo ? `سند ${toPersianDigits(c.consolidatedVoucherNo)}` : '—'}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <div className="inline-flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                c.status === 'reversed'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-emerald-100 text-emerald-700'
                              }`}
                            >
                              {c.status === 'reversed' ? 'برگشت‌خورده' : 'قطعی'}
                            </span>
                            {c.status === 'finalized' && canApprove && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseTarget(c);
                                  setReverseReason('');
                                }}
                                title="برگشت سند تجمیعی و بازگشت ردیف‌های روزانه به موقت"
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Daily Traceable COGS Ledger */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
            <h4 className="text-sm font-black text-slate-900 dark:text-white">
              دفتر بهای تمام‌شده روزانه ({selectedMonthName} {toPersianDigits(selectedYear)}) — ردیابی فاکتور / خروج / موقت / نهایی
            </h4>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 text-right">تاریخ</th>
                    <th className="px-3 py-2 text-right">سند منبع (فاکتور/خروج)</th>
                    <th className="px-3 py-2 text-right">کالا / محصول</th>
                    <th className="px-3 py-2 text-left">مقدار</th>
                    <th className="px-3 py-2 text-left">بهای موقت (ریال)</th>
                    <th className="px-3 py-2 text-left">بهای نهایی واقعی</th>
                    <th className="px-3 py-2 text-left">تعدیل ماهانه</th>
                    <th className="px-3 py-2 text-center">وضعیت / سند ماهانه</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {dailyLedger.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        ردیف بهای روزانه‌ای برای این ماه ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    dailyLedger.map((d) => (
                      <tr key={d.id} className={d.costingStatus === 'reversed' ? 'opacity-50' : ''}>
                        <td className="px-3 py-2 font-mono">{toPersianDigits(d.effectiveDate)}</td>
                        <td className="px-3 py-2 font-mono font-bold">{toPersianDigits(d.sourceDocNo)}</td>
                        <td className="px-3 py-2 font-bold">{d.itemName}</td>
                        <td className="px-3 py-2 text-left tabular-nums">
                          {toPersianDigits(formatWithCommas(d.qty))} {d.unit}
                        </td>
                        <td className="px-3 py-2 text-left tabular-nums text-amber-600">
                          {toPersianDigits(formatWithCommas(d.provisionalTotalCogsRial))}
                        </td>
                        <td className="px-3 py-2 text-left font-bold tabular-nums text-emerald-600">
                          {d.finalTotalCogsRial !== null && d.finalTotalCogsRial !== undefined
                            ? toPersianDigits(formatWithCommas(d.finalTotalCogsRial))
                            : '— (موقت)'}
                        </td>
                        <td
                          className={`px-3 py-2 text-left font-bold tabular-nums ${
                            d.adjustmentDeltaRial > 0
                              ? 'text-rose-600'
                              : d.adjustmentDeltaRial < 0
                                ? 'text-sky-600'
                                : 'text-slate-400'
                          }`}
                        >
                          {d.costingStatus === 'finalized'
                            ? `${d.adjustmentDeltaRial > 0 ? '+' : ''}${toPersianDigits(formatWithCommas(d.adjustmentDeltaRial))}`
                            : '—'}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold ${
                              d.costingStatus === 'finalized'
                                ? 'bg-emerald-100 text-emerald-700'
                                : d.costingStatus === 'reversed'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {d.costingStatus === 'finalized'
                              ? `نهایی (سند ${toPersianDigits(d.monthlyCloseVoucherNo || '—')})`
                              : d.costingStatus === 'reversed'
                                ? 'برگشت‌خورده'
                                : 'برآوردی / موقت'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Reversal Modal */}
      {reverseTarget && (
        <UnifiedModal
          isOpen={Boolean(reverseTarget)}
          onClose={() => setReverseTarget(null)}
          title={`برگشت سند تجمیعی ماهانه ${toPersianDigits(reverseTarget.closeNo)}`}
          size="md"
        >
          <div className="space-y-4 text-right" dir="rtl">
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-3 text-xs text-amber-800 dark:text-amber-200">
              سند تجمیعی دفترکل به‌صورت رسمی برگشت (سند معکوس) می‌شود و هیچ سندی حذف نمی‌گردد؛ همچنین رکوردهای بهای روزانه این ماه برای محاسبه مجدد به وضعیت «برآوردی/موقت» بازمی‌گردند.
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">علت برگشت *</label>
              <textarea
                rows={3}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                placeholder="مثلاً اصلاح شمارش پایان ماه یک زیرکالا..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton type="button" variant="secondary" size="sm" onClick={() => setReverseTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton
                type="button"
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={handleConfirmReverseCloseout}
                icon={<RotateCcw className="h-4 w-4" />}
              >
                {busy ? 'در حال برگشت...' : 'تأیید برگشت بستن ماهانه'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};

export default MonthlyCogsCloseoutPanel;
