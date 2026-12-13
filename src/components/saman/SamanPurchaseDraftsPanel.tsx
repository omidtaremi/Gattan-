/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Scoped Saman -> ERP Purchase Draft Preview & Approval Panel.
 *
 * Enforces:
 * - Scoped mapping strictly per (branchId, installationId, periodId) — never name-only matching.
 * - Preview/Draft first; ERP purchase invoices & inventory receipts are created ONLY after explicit user confirmation.
 * - Numeric conversionFactor (default 1) converting Saman purchase unit -> Sub-Item primary unit in Rials.
 * - Deduplication via unique sourceKey; never updates catalog price automatically.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  DownloadCloud,
  Filter,
  Lock,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { AppDatabase, Item } from '../../types';
import type { SamanAgentRecord } from '../../shared/samanAccounting';
import type { SamanPurchaseDraftRow } from '../../shared/erpOperations';
import { GENERAL_WAREHOUSE_ID, GENERAL_WAREHOUSE_NAME } from '../../shared/erpSuite';
import { getParentItemOf, getPurchasableItems, isSubItem } from '../../shared/itemHierarchy';
import {
  approveSamanPurchaseDraftsApi,
  fetchSamanPurchaseDraftsApi,
  rematchSamanLedgerMappingsApi,
} from '../../services/samanService';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface SamanPurchaseDraftsPanelProps {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  agents: SamanAgentRecord[];
  onImportedSuccess?: () => Promise<void> | void;
}

interface RowEditOverride {
  erpItemId?: string;
  conversionFactor?: number;
}

export const SamanPurchaseDraftsPanel: React.FC<SamanPurchaseDraftsPanelProps> = ({
  db,
  activeBranchId,
  activePeriodId,
  agents,
  onImportedSuccess,
}) => {
  const feedback = useErpFeedback();

  const [drafts, setDrafts] = useState<SamanPurchaseDraftRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [rematching, setRematching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedInstallationId, setSelectedInstallationId] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'imported'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [warehouseId, setWarehouseId] = useState<string>(GENERAL_WAREHOUSE_ID);

  const [rowOverrides, setRowOverrides] = useState<Record<string, RowEditOverride>>({});
  const [selectedSourceKeys, setSelectedSourceKeys] = useState<Record<string, boolean>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  const periodItems = useMemo<Item[]>(() => {
    return (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId);
  }, [db.items, activePeriodId]);

  const purchasableItems = useMemo<Item[]>(() => {
    return getPurchasableItems(periodItems);
  }, [periodItems]);

  const itemById = useMemo(() => {
    const map = new Map<string, Item>();
    periodItems.forEach((it) => map.set(it.id, it));
    return map;
  }, [periodItems]);

  const warehouses = useMemo(() => {
    const list = (db.warehouses || [])
      .filter((w) => !w.periodId || w.periodId === activePeriodId)
      .map((w) => ({ id: String(w.id), name: w.name || `انبار ${w.code || w.id}` }));
    const hasGeneral = list.some((w) => w.id === GENERAL_WAREHOUSE_ID);
    if (!hasGeneral) {
      list.unshift({ id: GENERAL_WAREHOUSE_ID, name: GENERAL_WAREHOUSE_NAME });
    }
    return list;
  }, [db.warehouses, activePeriodId]);

  const activeWarehouseName = useMemo(() => {
    return warehouses.find((w) => w.id === warehouseId)?.name || GENERAL_WAREHOUSE_NAME;
  }, [warehouses, warehouseId]);

  const loadDrafts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await fetchSamanPurchaseDraftsApi(
        {
          periodId: activePeriodId,
          installationId: selectedInstallationId || undefined,
          erpItems: periodItems,
        },
        activeBranchId
      );
      setDrafts(rows);
      setSelectedSourceKeys({});
    } catch (err: any) {
      const msg = err?.message || 'خطا در دریافت پیش‌نویس خریدهای سامان.';
      setLoadError(msg);
      feedback.toast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, selectedInstallationId, periodItems, feedback]);

  useEffect(() => {
    void loadDrafts();
  }, [loadDrafts]);

  const handleRematchDrafts = async () => {
    setRematching(true);
    try {
      const res = await rematchSamanLedgerMappingsApi(
        {
          periodId: activePeriodId,
          installationId: selectedInstallationId || undefined,
        },
        activeBranchId
      );
      feedback.toast(
        `تطبیق مجدد انجام شد: ${toPersianDigits(res.matchedCandidates)} از ${toPersianDigits(
          res.totalCandidates
        )} کالا تطبیق یافت.`,
        'success'
      );
      await loadDrafts();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در اجرای تطبیق مجدد.', 'error');
    } finally {
      setRematching(false);
    }
  };

  const getEffectiveMapping = useCallback(
    (row: SamanPurchaseDraftRow) => {
      const ov = rowOverrides[row.sourceKey];
      const erpItemId = ov?.erpItemId !== undefined ? ov.erpItemId : row.mappedErpItemId || '';
      const item = erpItemId ? itemById.get(erpItemId) || null : null;
      const defaultFactor =
        ov?.conversionFactor !== undefined
          ? ov.conversionFactor
          : row.conversionFactor > 0
          ? row.conversionFactor
          : Number(item?.purchaseConversionFactor || item?.weightPerPackage || 1) || 1;
      const conversionFactor = Number.isFinite(defaultFactor) && defaultFactor > 0 ? defaultFactor : 1;
      const convertedQty = Number((Number(row.samanQty || 0) * conversionFactor).toFixed(4));
      const convertedUnitCostRial =
        convertedQty > 0 ? Math.round(Number(row.samanTotalAmountRial || 0) / convertedQty) : 0;
      const parentItem = item ? getParentItemOf(periodItems, item) : null;

      return {
        erpItemId,
        item,
        parentItem,
        conversionFactor,
        convertedQty,
        convertedUnitCostRial,
      };
    },
    [rowOverrides, itemById, periodItems]
  );

  const filteredDrafts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return drafts.filter((row) => {
      if (statusFilter === 'pending' && row.alreadyImported) return false;
      if (statusFilter === 'imported' && !row.alreadyImported) return false;
      if (!q) return true;
      const hay = [
        row.sanadCode,
        row.samanCode,
        row.samanName,
        row.supplierName || '',
        row.purchaseDateJalali,
        row.mappedErpItemName || '',
        row.importedPurchaseDocNo || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [drafts, statusFilter, searchQuery]);

  const stats = useMemo(() => {
    let pending = 0;
    let readyMapped = 0;
    let imported = 0;
    let selectedCount = 0;
    let selectedTotalRial = 0;

    for (const row of drafts) {
      if (row.alreadyImported) {
        imported += 1;
        continue;
      }
      pending += 1;
      const eff = getEffectiveMapping(row);
      if (eff.erpItemId && eff.item && eff.conversionFactor > 0 && row.samanQty > 0) {
        readyMapped += 1;
      }
      if (selectedSourceKeys[row.sourceKey]) {
        selectedCount += 1;
        selectedTotalRial += Number(row.samanTotalAmountRial || 0);
      }
    }

    return {
      total: drafts.length,
      pending,
      readyMapped,
      imported,
      selectedCount,
      selectedTotalRial,
    };
  }, [drafts, getEffectiveMapping, selectedSourceKeys]);

  const handleToggleSelectRow = (row: SamanPurchaseDraftRow) => {
    if (row.alreadyImported) return;
    const eff = getEffectiveMapping(row);
    if (!eff.erpItemId || !eff.item) {
      feedback.toast('ابتدا زیرکالای مقصد ERP را برای این ردیف انتخاب کنید.', 'warning');
      return;
    }
    setSelectedSourceKeys((prev) => ({
      ...prev,
      [row.sourceKey]: !prev[row.sourceKey],
    }));
  };

  const handleSelectAllReady = () => {
    const next: Record<string, boolean> = {};
    for (const row of filteredDrafts) {
      if (row.alreadyImported) continue;
      const eff = getEffectiveMapping(row);
      if (eff.erpItemId && eff.item && eff.conversionFactor > 0 && row.samanQty > 0) {
        next[row.sourceKey] = true;
      }
    }
    setSelectedSourceKeys(next);
  };

  const handleClearSelection = () => {
    setSelectedSourceKeys({});
  };

  const selectedDraftPayloads = useMemo(() => {
    return drafts
      .filter((row) => !row.alreadyImported && selectedSourceKeys[row.sourceKey])
      .map((row) => {
        const eff = getEffectiveMapping(row);
        if (!eff.item || !eff.erpItemId) return null;
        return {
          stagingId: row.stagingId,
          installationId: row.installationId,
          sanadCode: row.sanadCode,
          radifSerial: row.radifSerial,
          purchaseDateJalali: row.purchaseDateJalali,
          samanTafsiliId: row.samanTafsiliId,
          samanCode: row.samanCode,
          samanName: row.samanName,
          samanUnit: row.samanUnit,
          samanQty: Number(row.samanQty || 0),
          samanTotalAmountRial: Math.round(Number(row.samanTotalAmountRial || 0)),
          supplierName: row.supplierName || null,
          erpItemId: eff.item.id,
          erpItemCode: eff.item.code || eff.item.id,
          erpItemName: eff.item.name,
          erpItemUnit: eff.item.unit || 'عدد',
          conversionFactor: eff.conversionFactor,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [drafts, selectedSourceKeys, getEffectiveMapping]);

  const handleConfirmImport = async () => {
    if (selectedDraftPayloads.length === 0) {
      feedback.toast('هیچ ردیف معتبر دارای زیرکالای مقصد انتخاب نشده است.', 'warning');
      return;
    }
    setImporting(true);
    try {
      const res = await approveSamanPurchaseDraftsApi(
        {
          periodId: activePeriodId,
          warehouseId,
          warehouseName: activeWarehouseName,
          drafts: selectedDraftPayloads,
        },
        activeBranchId
      );
      const importedCount = res.imported?.length || 0;
      const skippedCount = res.skipped?.length || 0;
      if (importedCount > 0) {
        feedback.toast(
          `${toPersianDigits(importedCount)} ردیف خرید سامان با موفقیت به فاکتور خرید و رسید انبار ERP منتقل شد${
            skippedCount > 0 ? ` (${toPersianDigits(skippedCount)} ردیف تکراری/نامعتبر رد شد)` : ''
          }.`,
          'success'
        );
      } else {
        feedback.toast(
          `هیچ ردیف جدیدی ثبت نشد (${toPersianDigits(skippedCount)} ردیف رد شد).`,
          'warning'
        );
      }
      setConfirmOpen(false);
      await loadDrafts();
      if (onImportedSuccess) {
        await onImportedSuccess();
      }
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در تایید و انتقال پیش‌نویس خریدهای سامان.', 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4 text-right font-sans" dir="rtl">
      {/* Scope & Safety Banner */}
      <div className="rounded-2xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs leading-6">
            <div className="font-black text-indigo-950 dark:text-indigo-100">
              انتقال کنترل‌شده پیش‌نویس خریدهای سامان به زیرکالاهای ERP (ریال)
            </div>
            <p className="text-indigo-900/85 dark:text-indigo-200/85">
              نگاشت صرفاً بر مبنای <strong>کد حسابداری سامان</strong> در محدوده{' '}
              <span className="font-mono font-bold">شعبه / نصب عامل / دوره مالی</span> انجام می‌شود (تطبیق صرفاً با نام غیرفعال است).
              مبالغ واقعی هر خرید روی رسید انبار همان زیرکالا ثبت می‌شود و قیمت شناسنامه کالا به‌صورت خودکار تغییر نمی‌کند.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <ErpButton
            variant="primary"
            size="sm"
            icon={<ArrowLeftRight className={`w-3.5 h-3.5 ${rematching ? 'animate-spin' : ''}`} />}
            onClick={() => void handleRematchDrafts()}
            disabled={rematching || loading}
          >
            {rematching ? 'در حال تطبیق مجدد...' : 'تطبیق مجدد'}
          </ErpButton>
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadDrafts()}
            disabled={loading || rematching}
          >
            بارگذاری پیش‌نویس‌ها
          </ErpButton>
        </div>
      </div>

      {/* KPI Summary */}
      <KpiStrip
        items={[
          { label: 'کل ردیف‌های خرید سامان', value: toPersianDigits(stats.total), tone: 'default' },
          { label: 'در انتظار تایید', value: toPersianDigits(stats.pending), tone: 'warning' },
          { label: 'آماده انتقال (نگاشت‌شده)', value: toPersianDigits(stats.readyMapped), tone: 'info' },
          { label: 'منتقل‌شده به ERP', value: toPersianDigits(stats.imported), tone: 'success' },
        ]}
      />

      {/* Filter & Action Toolbar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
              نصب / عامل ویندوزی سامان
            </label>
            <select
              value={selectedInstallationId}
              onChange={(e) => setSelectedInstallationId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">همه عامل‌های این شعبه</option>
              {agents.map((ag) => (
                <option key={ag.installationId} value={ag.installationId}>
                  {ag.label} ({ag.installationId.slice(0, 8)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
              فیلتر وضعیت انتقال
            </label>
            <div className="flex rounded-xl border border-slate-300 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-950 text-xs">
              {[
                { id: 'pending', label: 'در انتظار' },
                { id: 'imported', label: 'منتقل‌شده' },
                { id: 'all', label: 'همه' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id as typeof statusFilter)}
                  className={`flex-1 py-2 font-bold transition-colors cursor-pointer ${
                    statusFilter === opt.id
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
              انبار مقصد رسید خرید ERP
            </label>
            <select
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            >
              {warehouses.map((wh) => (
                <option key={wh.id} value={wh.id}>
                  {wh.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
              جستجو در سند، کد یا نام کالا
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="شماره سند، کد تفصیلی، نام..."
                className="w-full pr-8 pl-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <ErpButton variant="secondary" size="sm" onClick={handleSelectAllReady}>
              انتخاب همه ردیف‌های نگاشت‌شده
            </ErpButton>
            {stats.selectedCount > 0 && (
              <ErpButton variant="ghost" size="sm" onClick={handleClearSelection}>
                پاک کردن انتخاب ({toPersianDigits(stats.selectedCount)})
              </ErpButton>
            )}
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              <Filter className="w-3 h-3 inline ml-1" />
              نمایش {toPersianDigits(filteredDrafts.length)} ردیف
            </span>
          </div>

          <div className="flex items-center gap-2">
            {stats.selectedCount > 0 && (
              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                جمع انتخابی: {formatWithCommas(Math.round(stats.selectedTotalRial))} ریال
              </span>
            )}
            <ErpButton
              variant="primary"
              size="sm"
              icon={<DownloadCloud className="w-4 h-4" />}
              disabled={selectedDraftPayloads.length === 0 || importing}
              onClick={() => setConfirmOpen(true)}
            >
              تأیید و انتقال {selectedDraftPayloads.length > 0 ? `(${toPersianDigits(selectedDraftPayloads.length)})` : ''} به ERP
            </ErpButton>
          </div>
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Drafts Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
              <tr>
                <th className="py-3 px-3 text-center w-10">انتخاب</th>
                <th className="py-3 px-3">تاریخ / سند سامان</th>
                <th className="py-3 px-3">کد و شرح خرید سامان</th>
                <th className="py-3 px-3 text-center">مقدار و مبلغ سامان (ریال)</th>
                <th className="py-3 px-3 min-w-[230px]">زیرکالا / کالای مقصد ERP</th>
                <th className="py-3 px-3 text-center w-28">ضریب تبدیل</th>
                <th className="py-3 px-3 text-center">نتیجه ورود به ERP</th>
                <th className="py-3 px-3 text-center">وضعیت</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading && drafts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    در حال بارگذاری پیش‌نویس خریدهای سامان...
                  </td>
                </tr>
              ) : filteredDrafts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    هیچ ردیف خریدی در این فیلتر یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredDrafts.map((row) => {
                  const eff = getEffectiveMapping(row);
                  const isChecked = !!selectedSourceKeys[row.sourceKey];
                  const isLocked = row.alreadyImported;

                  return (
                    <tr
                      key={row.sourceKey}
                      className={`transition-colors ${
                        isLocked
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/10'
                          : isChecked
                          ? 'bg-indigo-50/60 dark:bg-indigo-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-3 text-center">
                        {isLocked ? (
                          <Lock className="w-4 h-4 text-emerald-600 mx-auto" />
                        ) : (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleSelectRow(row)}
                            className="h-4 w-4 rounded text-indigo-600 cursor-pointer"
                          />
                        )}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-800 dark:text-slate-100">
                          {toPersianDigits(row.purchaseDateJalali || '-')}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          سند {toPersianDigits(row.sanadCode)} · ردیف {toPersianDigits(row.radifSerial)}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-800 dark:text-slate-100">
                          {row.samanName || 'بدون عنوان'}
                        </div>
                        <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="font-mono bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                            کد سامان: {toPersianDigits(row.samanCode || row.samanTafsiliId)}
                          </span>
                          {row.supplierName && <span>تأمین‌کننده: {row.supplierName}</span>}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <div className="font-bold text-slate-800 dark:text-slate-100">
                          {toPersianDigits(formatWithCommas(Number(row.samanQty || 0)))} {row.samanUnit || 'واحد'}
                        </div>
                        <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 font-mono">
                          {formatWithCommas(Math.round(Number(row.samanTotalAmountRial || 0)))} ریال
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        {isLocked ? (
                          <div className="text-slate-700 dark:text-slate-200 font-bold">
                            {row.mappedErpItemName || eff.item?.name || 'ثبت‌شده'}
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <select
                              value={eff.erpItemId}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                const picked = nextId ? itemById.get(nextId) : null;
                                const autoFactor =
                                  Number(picked?.purchaseConversionFactor || picked?.weightPerPackage || 1) || 1;
                                setRowOverrides((prev) => ({
                                  ...prev,
                                  [row.sourceKey]: {
                                    ...prev[row.sourceKey],
                                    erpItemId: nextId,
                                    conversionFactor:
                                      prev[row.sourceKey]?.conversionFactor ?? autoFactor,
                                  },
                                }));
                              }}
                              className={`w-full px-2.5 py-1.5 rounded-lg border text-xs ${
                                eff.erpItemId
                                  ? 'border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950'
                                  : 'border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20'
                              } text-slate-900 dark:text-slate-100`}
                            >
                              <option value="">-- انتخاب زیرکالا / کالای قابل خرید --</option>
                              {purchasableItems.map((it) => {
                                const parent = isSubItem(it) ? getParentItemOf(periodItems, it) : null;
                                const codeBadge = it.samanAccountingCode
                                  ? ` [سامان: ${it.samanAccountingCode}]`
                                  : '';
                                return (
                                  <option key={it.id} value={it.id}>
                                    {parent ? `${parent.name} ⟵ ` : ''}
                                    {it.name} ({it.unit || 'عدد'})
                                    {codeBadge}
                                  </option>
                                );
                              })}
                            </select>
                            {eff.parentItem && (
                              <div className="text-[10px] text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                                <Package className="w-3 h-3" />
                                کالا اصلی: {eff.parentItem.name}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-center">
                        {isLocked ? (
                          <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                            ×{toPersianDigits(eff.conversionFactor)}
                          </span>
                        ) : (
                          <input
                            type="number"
                            step="any"
                            min={0.0001}
                            dir="ltr"
                            value={eff.conversionFactor}
                            onChange={(e) => {
                              const parsed = Number(e.target.value);
                              setRowOverrides((prev) => ({
                                ...prev,
                                [row.sourceKey]: {
                                  ...prev[row.sourceKey],
                                  conversionFactor: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
                                },
                              }));
                            }}
                            className="w-20 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-center text-slate-900 dark:text-slate-100"
                          />
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        {eff.item ? (
                          <div>
                            <div className="font-bold text-emerald-700 dark:text-emerald-400 flex items-center justify-center gap-1">
                              <ArrowLeftRight className="w-3 h-3" />
                              {toPersianDigits(formatWithCommas(eff.convertedQty))} {eff.item.unit || 'عدد'}
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              فی واقعی: {formatWithCommas(eff.convertedUnitCostRial)} ریال
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] text-amber-600 dark:text-amber-400">
                            نیازمند انتخاب کالا
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        {isLocked ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold">
                            <CheckCircle2 className="w-3 h-3" />
                            ثبت‌شده ({toPersianDigits(row.importedPurchaseDocNo || 'ERP')})
                          </span>
                        ) : eff.item ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 text-[10px] font-bold">
                            آماده تایید
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                            بدون نگاشت کدی
                          </span>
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

      {/* Explicit Confirmation Modal */}
      <UnifiedModal
        isOpen={confirmOpen}
        onClose={() => !importing && setConfirmOpen(false)}
        title="تأیید نهایی انتقال پیش‌نویس خریدهای سامان به ERP"
        size="md"
      >
        <div className="space-y-4 text-xs leading-6 text-slate-700 dark:text-slate-200" dir="rtl">
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              با تأیید این مرحله، برای <strong>{toPersianDigits(selectedDraftPayloads.length)} ردیف انتخاب‌شده</strong>،
              فاکتور خرید و رسید مستقیم انبار در <strong>{activeWarehouseName}</strong> با مبلغ کل{' '}
              <strong className="font-mono">{formatWithCommas(Math.round(stats.selectedTotalRial))} ریال</strong>{' '}
              صادر می‌شود. نگاشت کدی سامان به زیرکالا در محدوده همین شعبه و دوره ذخیره شده و از ثبت تکراری جلوگیری می‌گردد.
            </div>
          </div>

          <div className="max-h-52 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
            {selectedDraftPayloads.map((d) => {
              const converted = Number((d.samanQty * d.conversionFactor).toFixed(4));
              return (
                <div key={`${d.sanadCode}:${d.radifSerial}`} className="p-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">{d.erpItemName}</div>
                    <div className="text-[10px] text-slate-500">
                      سند {toPersianDigits(d.sanadCode)} · {toPersianDigits(d.samanQty)} {d.samanUnit} × {toPersianDigits(d.conversionFactor)} ={' '}
                      {toPersianDigits(converted)} {d.erpItemUnit}
                    </div>
                  </div>
                  <div className="font-mono font-bold text-indigo-700 dark:text-indigo-300 shrink-0">
                    {formatWithCommas(d.samanTotalAmountRial)} ریال
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setConfirmOpen(false)} disabled={importing}>
              انصراف
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              icon={<DownloadCloud className="w-4 h-4" />}
              onClick={() => void handleConfirmImport()}
              disabled={importing}
            >
              {importing ? 'در حال ثبت خرید و رسید...' : 'تأیید و ثبت نهایی در ERP'}
            </ErpButton>
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};

export default SamanPurchaseDraftsPanel;
