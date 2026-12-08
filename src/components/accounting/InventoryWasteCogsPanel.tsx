/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unified Inventory Ledger, 5-Way Waste/Surplus & COGS GL Panel + Saman Reference CoA Browser.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  RefreshCw,
  Plus,
  ArrowLeftRight,
  ClipboardCheck,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Database,
  Save,
  Search,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import type { AccAccount } from '../../shared/accounting';
import {
  INVENTORY_MOVEMENT_LABELS_FA,
  WASTE_SURPLUS_CATEGORY_LABELS_FA,
  type AccInventoryMovement,
  type AccInventorySettings,
  type AccWasteSurplusEntry,
  type InventoryBalanceRow,
  type InventoryMovementType,
  type SamanCoaReferenceEntry,
  type WasteSurplusCategory,
} from '../../shared/erpOperations';
import {
  approveWasteSurplusApi,
  createWasteSurplusApi,
  fetchInventoryBalances,
  fetchInventoryMovements,
  fetchInventorySettings,
  fetchSamanCoaReference,
  fetchWasteSurplusData,
  postInventoryMovementApi,
  postStockCountAdjustApi,
  postWarehouseTransferApi,
  saveInventorySettingsApi,
} from '../../services/erpOperationsService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  accounts: AccAccount[];
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
  onChanged?: () => void;
}

type SubTab = 'balances' | 'movements' | 'waste' | 'settings' | 'saman_coa';

export const InventoryWasteCogsPanel: React.FC<Props> = ({
  db,
  accounts,
  activeBranchId,
  activePeriodId,
  canApprove,
  onChanged,
}) => {
  const feedback = useErpFeedback();
  const [subTab, setSubTab] = useState<SubTab>('balances');
  const [loading, setLoading] = useState(false);

  const [invSettings, setInvSettings] = useState<AccInventorySettings | null>(null);
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [totalInvValue, setTotalInvValue] = useState(0);
  const [negativeCount, setNegativeCount] = useState(0);
  const [movements, setMovements] = useState<AccInventoryMovement[]>([]);
  const [wasteEntries, setWasteEntries] = useState<AccWasteSurplusEntry[]>([]);
  const [wasteRecon, setWasteRecon] = useState<any>(null);

  // Saman Reference CoA paginated state
  const [samanCoa, setSamanCoa] = useState<SamanCoaReferenceEntry[]>([]);
  const [samanCoaTotal, setSamanCoaTotal] = useState(0);
  const [samanCoaPage, setSamanCoaPage] = useState(1);
  const [samanCoaTable, setSamanCoaTable] = useState('');
  const [samanCoaGorooh, setSamanCoaGorooh] = useState('');
  const [samanCoaGoroohList, setSamanCoaGoroohList] = useState<string[]>([]);
  const [samanCoaSearch, setSamanCoaSearch] = useState('');

  // New movement form
  const [movType, setMovType] = useState<InventoryMovementType>('opening_balance');
  const [movItemKind, setMovItemKind] = useState<'product' | 'item'>('product');
  const [movItemId, setMovItemId] = useState('');
  const [movWarehouseId, setMovWarehouseId] = useState(db.warehouses?.[0]?.id || 'main');
  const [movToWarehouseId, setMovToWarehouseId] = useState(db.warehouses?.[1]?.id || 'workshop');
  const [movQty, setMovQty] = useState('1');
  const [movUnitCost, setMovUnitCost] = useState('0');
  const [movDate, setMovDate] = useState(getTodayJalali());
  const [movReason, setMovReason] = useState('');
  const [movPostGl, setMovPostGl] = useState(true);

  // Stock count adjustment quick form
  const [scItemId, setScItemId] = useState('');
  const [scSystemQty, setScSystemQty] = useState('0');
  const [scCountedQty, setScCountedQty] = useState('0');
  const [scReason, setScReason] = useState('');

  // Waste / Surplus form
  const [wsCategory, setWsCategory] = useState<WasteSurplusCategory>('workshop_waste');
  const [wsDisposition, setWsDisposition] = useState<'restock_usable' | 'dispose_waste' | 'shortage_writeoff'>('dispose_waste');
  const [wsItemId, setWsItemId] = useState('');
  const [wsQty, setWsQty] = useState('1');
  const [wsUnitCost, setWsUnitCost] = useState('0');
  const [wsDate, setWsDate] = useState(getTodayJalali());
  const [wsDept, setWsDept] = useState('');
  const [wsReason, setWsReason] = useState('');

  const postableAccounts = accounts.filter((a) => a.isActive && a.isPostable);
  const warehouses = db.warehouses && db.warehouses.length > 0
    ? db.warehouses
    : [{ id: 'main', name: 'انبار مرکزی' }, { id: 'workshop', name: 'انبار کارگاه' }];

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [setRes, balRes, movRes, wsRes] = await Promise.all([
        fetchInventorySettings(activePeriodId, activeBranchId),
        fetchInventoryBalances(activePeriodId, activeBranchId),
        fetchInventoryMovements(activePeriodId, activeBranchId, { limit: 150 }),
        fetchWasteSurplusData(activePeriodId, activeBranchId),
      ]);
      setInvSettings(setRes.settings);
      setBalances(balRes.rows);
      setTotalInvValue(balRes.totalInventoryValueRial);
      setNegativeCount(balRes.negativeCount);
      setMovements(movRes.movements);
      setWasteEntries(wsRes.entries);
      setWasteRecon(wsRes.reconciliation);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری دفترکل یکپارچه انبار و ضایعات');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  const loadSamanCoa = useCallback(async () => {
    try {
      const res = await fetchSamanCoaReference(
        {
          sourceTable: samanCoaTable || undefined,
          goroohCode: samanCoaGorooh || undefined,
          search: samanCoaSearch || undefined,
          page: samanCoaPage,
          pageSize: 30,
        },
        activeBranchId
      );
      setSamanCoa(res.items);
      setSamanCoaTotal(res.total);
      setSamanCoaGoroohList(res.goroohList);
    } catch {
      // Optional view
    }
  }, [activeBranchId, samanCoaGorooh, samanCoaPage, samanCoaSearch, samanCoaTable]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (subTab === 'saman_coa') void loadSamanCoa();
  }, [subTab, loadSamanCoa]);

  const catalogOptions = movItemKind === 'product'
    ? (db.products || []).map((p) => ({
        id: p.id,
        code: p.code || p.id,
        name: p.name,
        unit: p.unit || 'عدد',
        cost: p.cogsPrice || p.purchaseCost || 0,
      }))
    : (db.items || []).map((i) => ({
        id: i.id,
        code: i.code || i.id,
        name: i.name,
        unit: i.unit || 'کیلو',
        cost: i.unitPrice || 0,
      }));

  const handlePostMovement = async () => {
    const item = catalogOptions.find((x) => x.id === movItemId);
    if (!item) {
      feedback.error('لطفاً کالا یا محصول را انتخاب کنید.');
      return;
    }
    const wh = warehouses.find((w) => w.id === movWarehouseId);
    try {
      if (movType === 'warehouse_transfer_out') {
        const toWh = warehouses.find((w) => w.id === movToWarehouseId);
        await postWarehouseTransferApi(
          activePeriodId,
          {
            itemKind: movItemKind,
            itemId: item.id,
            itemCode: item.code,
            itemName: item.name,
            fromWarehouseId: movWarehouseId,
            fromWarehouseName: wh?.name || movWarehouseId,
            toWarehouseId: movToWarehouseId,
            toWarehouseName: toWh?.name || movToWarehouseId,
            qty: Number(movQty),
            unit: item.unit,
            effectiveDate: movDate,
            reason: movReason || 'انتقال بین انبارها',
          },
          activeBranchId
        );
        feedback.success('انتقال بین انبارها با موفقیت ثبت شد.');
      } else {
        await postInventoryMovementApi(
          activePeriodId,
          {
            movementType: movType,
            itemKind: movItemKind,
            itemId: item.id,
            itemCode: item.code,
            itemName: item.name,
            warehouseId: movWarehouseId,
            warehouseName: wh?.name || movWarehouseId,
            qty: Number(movQty),
            unit: item.unit,
            unitCostRial: Number(movUnitCost) || item.cost,
            effectiveDate: movDate,
            sourceType: 'manual_ledger',
            sourceId: `${movType}-${Date.now()}`,
            sourceKey: `manual:${movType}:${item.id}:${movWarehouseId}:${Date.now()}`,
            reason: movReason || INVENTORY_MOVEMENT_LABELS_FA[movType],
            postToGl: movPostGl,
          },
          activeBranchId
        );
        feedback.success('گردش انبار با موفقیت در دفترکل یکپارچه ثبت شد.');
      }
      setMovReason('');
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت گردش انبار');
    }
  };

  const handleStockCountAdjust = async () => {
    const item = catalogOptions.find((x) => x.id === scItemId);
    if (!item) {
      feedback.error('کالا برای تعدیل انبارگردانی را انتخاب کنید.');
      return;
    }
    try {
      const res = await postStockCountAdjustApi(
        activePeriodId,
        {
          stockCountId: `SC-${Date.now()}`,
          itemKind: movItemKind,
          itemId: item.id,
          itemCode: item.code,
          itemName: item.name,
          warehouseId: movWarehouseId,
          systemQty: Number(scSystemQty),
          countedQty: Number(scCountedQty),
          unit: item.unit,
          unitCostRial: item.cost,
          effectiveDate: movDate,
          reason: scReason || 'تعدیل تاییدشده انبارگردانی',
          isApprovedByManager: canApprove,
        },
        activeBranchId
      );
      if (!res.movement) {
        feedback.success('اختلافی بین موجودی سیستم و شمارش وجود نداشت.');
      } else {
        feedback.success(`تعدیل انبارگردانی ثبت شد (${res.movement.journalVoucherNo || res.movement.movementNo}).`);
      }
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت تعدیل انبارگردانی');
    }
  };

  const handleCreateWaste = async () => {
    const prod = (db.products || []).find((p) => p.id === wsItemId);
    if (!prod) {
      feedback.error('لطفاً محصول را انتخاب کنید.');
      return;
    }
    try {
      await createWasteSurplusApi(
        activePeriodId,
        {
          category: wsCategory,
          disposition: wsDisposition,
          itemKind: 'product',
          itemId: prod.id,
          itemCode: prod.code || prod.id,
          itemName: prod.name,
          warehouseId: movWarehouseId,
          qty: Number(wsQty),
          unit: prod.unit || 'عدد',
          effectiveDate: wsDate,
          departmentName: wsDept || undefined,
          reason: wsReason,
          unitCostRial: Number(wsUnitCost) || prod.cogsPrice || prod.purchaseCost || 0,
        },
        activeBranchId
      );
      feedback.success('رکورد مازاد/برگشتی/ضایعات ثبت شد و آماده تأیید مالی است.');
      setWsReason('');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت مازاد/ضایعات');
    }
  };

  const handleApproveWaste = async (id: string) => {
    try {
      const res = await approveWasteSurplusApi(activePeriodId, id, activeBranchId);
      feedback.success(
        res.entry.journalVoucherNo
          ? `تأیید و سند حسابداری ${res.entry.journalVoucherNo} صادر شد.`
          : 'تأیید و در گردش انبار ثبت شد.'
      );
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید مازاد/ضایعات');
    }
  };

  const handleSaveSettings = async () => {
    if (!invSettings) return;
    try {
      await saveInventorySettingsApi(activePeriodId, invSettings, activeBranchId);
      feedback.success('تنظیمات ارزش‌گذاری انبار و حساب‌های بهای تمام‌شده ذخیره شد.');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات انبار');
    }
  };

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
          {[
            { id: 'balances', label: 'موجودی و ارزش لحظه‌ای', icon: <Boxes className="w-3.5 h-3.5" /> },
            { id: 'movements', label: 'کاردکس، انتقال و انبارگردانی', icon: <ArrowLeftRight className="w-3.5 h-3.5" /> },
            { id: 'waste', label: 'مازاد، برگشتی و ضایعات (۵گانه)', icon: <Trash2 className="w-3.5 h-3.5" /> },
            { id: 'settings', label: 'روش ارزش‌گذاری و حساب‌های COGS', icon: <ClipboardCheck className="w-3.5 h-3.5" /> },
            { id: 'saman_coa', label: 'کدینگ مرجع سامان (فقط‌خواندنی)', icon: <Database className="w-3.5 h-3.5" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as SubTab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                subTab === t.id
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onClick={() => void loadData()}
        >
          بروزرسانی
        </ErpButton>
      </div>

      <KpiStrip
        items={[
          {
            label: 'ارزش کل موجودی انبار (دفترکل انبار)',
            value: formatWithCommas(totalInvValue),
            sublabel: `ریال | روش: ${invSettings?.valuationMethod === 'standard_cost' ? 'هزینه استاندارد' : 'میانگین موزون'}`,
            tone: 'default',
          },
          {
            label: 'اقلام دارای موجودی منفی',
            value: toPersianDigits(negativeCount),
            sublabel: 'نیازمند بررسی کاردکس یا ثبت رسید',
            tone: negativeCount > 0 ? 'danger' : 'success',
          },
          {
            label: 'زیان ضایعات و کسری تأییدشده',
            value: formatWithCommas(wasteRecon?.totalApprovedWasteLossRial || 0),
            sublabel: 'ریال ثبت‌شده در دفترکل',
            tone: (wasteRecon?.totalApprovedWasteLossRial || 0) > 0 ? 'warning' : 'default',
          },
          {
            label: 'ارزش مازاد/برگشتی قابل استفاده',
            value: formatWithCommas(wasteRecon?.totalRestockedSurplusRial || 0),
            sublabel: 'ریال بازگشت‌یافته به انبار بدون ثبت زیان کاذب',
            tone: 'success',
          },
        ]}
      />

      {/* TAB 1: REAL-TIME BALANCES */}
      {subTab === 'balances' && (
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">کالا / محصول</th>
                  <th className="p-3">انبار</th>
                  <th className="p-3">اول دوره</th>
                  <th className="p-3">ورودی</th>
                  <th className="p-3">خروجی</th>
                  <th className="p-3">مانده فعلی</th>
                  <th className="p-3">بهای واحد میانگین (ریال)</th>
                  <th className="p-3">ارزش موجودی (ریال)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 tabular-nums">
                {balances.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500">
                      هنوز گردشی در دفترکل یکپارچه انبار برای این دوره ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  balances.map((r) => (
                    <tr key={`${r.itemKind}-${r.itemId}-${r.warehouseId}`} className="hover:bg-slate-900/50">
                      <td className="p-3">
                        <div className="font-bold text-white">{r.itemName}</div>
                        <div className="text-[10px] text-slate-400">
                          {r.itemKind === 'product' ? 'محصول' : 'ماده اولیه'} — {toPersianDigits(r.itemCode)}
                        </div>
                      </td>
                      <td className="p-3 text-slate-300">{r.warehouseName}</td>
                      <td className="p-3 font-mono">{toPersianDigits(r.openingQty)}</td>
                      <td className="p-3 font-mono text-emerald-400">+{toPersianDigits(r.inQty)}</td>
                      <td className="p-3 font-mono text-amber-300">-{toPersianDigits(r.outQty)}</td>
                      <td className={`p-3 font-mono font-black ${r.isNegative ? 'text-rose-400' : 'text-white'}`}>
                        {toPersianDigits(r.endingQty)} {r.unit}
                      </td>
                      <td className="p-3 font-mono text-sky-300">{formatWithCommas(r.weightedAvgUnitCostRial)}</td>
                      <td className="p-3 font-mono font-bold text-emerald-300">{formatWithCommas(r.endingValueRial)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: KARDEX + MOVEMENT ENTRY + STOCK COUNT ADJUSTMENT */}
      {subTab === 'movements' && (
        <div className="space-y-5">
          {canApprove && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                <div className="font-black text-sky-300 flex items-center gap-1.5">
                  <Plus className="w-4 h-4" />
                  ثبت گردش انبار یا انتقال بین انبارها (غیرقابل حذف)
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">نوع گردش</label>
                    <select
                      value={movType}
                      onChange={(e) => setMovType(e.target.value as InventoryMovementType)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      {Object.entries(INVENTORY_MOVEMENT_LABELS_FA)
                        .filter(([k]) => k !== 'warehouse_transfer_in')
                        .map(([k, lbl]) => (
                          <option key={k} value={k}>
                            {lbl}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">گروه قلم</label>
                    <select
                      value={movItemKind}
                      onChange={(e) => {
                        setMovItemKind(e.target.value as 'product' | 'item');
                        setMovItemId('');
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="product">محصول نهایی</option>
                      <option value="item">ماده اولیه / کالا</option>
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">انتخاب کالا / محصول</label>
                    <select
                      value={movItemId}
                      onChange={(e) => {
                        setMovItemId(e.target.value);
                        const found = catalogOptions.find((x) => x.id === e.target.value);
                        if (found) setMovUnitCost(String(found.cost || 0));
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="">-- انتخاب کنید --</option>
                      {catalogOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">انبار</label>
                    <select
                      value={movWarehouseId}
                      onChange={(e) => setMovWarehouseId(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {movType === 'warehouse_transfer_out' ? (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">انبار مقصد</label>
                      <select
                        value={movToWarehouseId}
                        onChange={(e) => setMovToWarehouseId(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                      >
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">تاریخ مؤثر</label>
                      <ShamsiDatePicker value={movDate} onChange={setMovDate} />
                    </div>
                  )}
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">مقدار</label>
                    <input
                      type="number"
                      step="0.01"
                      value={movQty}
                      onChange={(e) => setMovQty(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">بهای واحد (ریال)</label>
                    <input
                      type="number"
                      value={movUnitCost}
                      onChange={(e) => setMovUnitCost(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">شرح / علت</label>
                    <input
                      type="text"
                      value={movReason}
                      onChange={(e) => setMovReason(e.target.value)}
                      placeholder="شرح مستند گردش انبار..."
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={movPostGl}
                      onChange={(e) => setMovPostGl(e.target.checked)}
                      className="rounded border-slate-600"
                    />
                    <span>صدور خودکار سند دفترکل (در صورت اثر مالی)</span>
                  </label>
                  <ErpButton variant="primary" size="sm" onClick={handlePostMovement}>
                    ثبت گردش
                  </ErpButton>
                </div>
              </div>

              {/* Approved Stock Count Adjustment */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                <div className="font-black text-amber-300 flex items-center gap-1.5">
                  <ClipboardCheck className="w-4 h-4" />
                  تعدیل رسمی انبارگردانی (کسری / اضافی با سند دفترکل)
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  ثبت شمارش به تنهایی موجودی را تغییر نمی‌دهد؛ تنها پس از تایید مدیر/حسابدار، اختلاف شمارش به‌صورت سند کسری یا اضافی انبارگردانی ثبت می‌شود.
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">کالا / محصول</label>
                    <select
                      value={scItemId}
                      onChange={(e) => {
                        setScItemId(e.target.value);
                        const b = balances.find((x) => x.itemId === e.target.value && x.warehouseId === movWarehouseId);
                        setScSystemQty(String(b?.endingQty || 0));
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="">-- انتخاب کالا --</option>
                      {catalogOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">موجودی سیستم</label>
                    <input
                      type="number"
                      step="0.01"
                      value={scSystemQty}
                      onChange={(e) => setScSystemQty(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">موجودی شمارش‌شده</label>
                    <input
                      type="number"
                      step="0.01"
                      value={scCountedQty}
                      onChange={(e) => setScCountedQty(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">علت تعدیل انبارگردانی</label>
                    <input
                      type="text"
                      value={scReason}
                      onChange={(e) => setScReason(e.target.value)}
                      placeholder="گزارش شمارش پایان ماه..."
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    />
                  </div>
                </div>
                <div className="flex justify-end pt-2">
                  <ErpButton variant="primary" size="sm" onClick={handleStockCountAdjust}>
                    تأیید و صدور سند تعدیل انبارگردانی
                  </ErpButton>
                </div>
              </div>
            </div>
          )}

          {/* Kardex Table */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">شماره گردش</th>
                    <th className="p-2.5">تاریخ</th>
                    <th className="p-2.5">نوع گردش</th>
                    <th className="p-2.5">کالا / انبار</th>
                    <th className="p-2.5">مقدار</th>
                    <th className="p-2.5">بهای واحد</th>
                    <th className="p-2.5">بهای کل (ریال)</th>
                    <th className="p-2.5">شماره سند دفترکل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {movements.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-slate-500">
                        گردش انباری ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    [...movements].reverse().map((m) => (
                      <tr key={m.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 font-mono text-sky-300">{m.movementNo}</td>
                        <td className="p-2.5">{toPersianDigits(m.effectiveDate)}</td>
                        <td className="p-2.5 font-bold text-slate-200">{INVENTORY_MOVEMENT_LABELS_FA[m.movementType]}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{m.itemName}</div>
                          <div className="text-[10px] text-slate-400">{m.warehouseName}</div>
                        </td>
                        <td className={`p-2.5 font-mono font-bold ${m.qtyDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {m.qtyDelta >= 0 ? '+' : ''}{toPersianDigits(m.qtyDelta)} {m.unit}
                        </td>
                        <td className="p-2.5 font-mono">{formatWithCommas(m.unitCostRial)}</td>
                        <td className="p-2.5 font-mono font-bold text-amber-300">{formatWithCommas(m.totalCostRial)}</td>
                        <td className="p-2.5 font-mono text-emerald-300">{m.journalVoucherNo || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: 5-WAY WASTE, SURPLUS & PRODUCTION RETURNS */}
      {subTab === 'waste' && (
        <div className="space-y-5">
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
            <div className="font-black text-white">ثبت تفکیکی مازاد، برگشتی، ضایعات و کسری تولید (۵ دسته مستقل)</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">دسته‌بندی ۵گانه</label>
                <select
                  value={wsCategory}
                  onChange={(e) => {
                    const cat = e.target.value as WasteSurplusCategory;
                    setWsCategory(cat);
                    if (cat === 'eod_surplus' || cat === 'return_to_production') setWsDisposition('restock_usable');
                    else if (cat === 'production_shortage') setWsDisposition('shortage_writeoff');
                    else setWsDisposition('dispose_waste');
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
                  onChange={(e) => setWsDisposition(e.target.value as any)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="restock_usable">بازگشت قابل‌استفاده به انبار (بدون زیان)</option>
                  <option value="dispose_waste">حذف ضایعات (ثبت هزینه ضایعات)</option>
                  <option value="shortage_writeoff">ثبت کسری تولید (سند کسری)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">محصول</label>
                <select
                  value={wsItemId}
                  onChange={(e) => {
                    setWsItemId(e.target.value);
                    const p = (db.products || []).find((x) => x.id === e.target.value);
                    if (p) setWsUnitCost(String(p.cogsPrice || p.purchaseCost || 0));
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="">-- انتخاب محصول --</option>
                  {(db.products || []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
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
                  step="0.01"
                  value={wsQty}
                  onChange={(e) => setWsQty(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">بهای تمام‌شده واحد (ریال)</label>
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
              <div>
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
            <div className="flex justify-end">
              <ErpButton variant="primary" size="sm" onClick={handleCreateWaste}>
                ثبت در دفتر مازاد و ضایعات
              </ErpButton>
            </div>
          </div>

          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">شماره</th>
                    <th className="p-2.5">دسته ۵گانه</th>
                    <th className="p-2.5">محصول و دپارتمان</th>
                    <th className="p-2.5">مقدار</th>
                    <th className="p-2.5">ارزش بهای تمام‌شده</th>
                    <th className="p-2.5">سند دفترکل</th>
                    <th className="p-2.5">وضعیت / اقدام</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {wasteEntries.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        رکوردی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    wasteEntries.map((w) => (
                      <tr key={w.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 font-mono text-sky-300">{w.docNo}</td>
                        <td className="p-2.5 font-bold text-slate-200">{WASTE_SURPLUS_CATEGORY_LABELS_FA[w.category]}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{w.itemName}</div>
                          <div className="text-[10px] text-slate-400">{w.departmentName || 'عمومی'} — {w.reason}</div>
                        </td>
                        <td className="p-2.5 font-mono">{toPersianDigits(w.qty)} {w.unit}</td>
                        <td className="p-2.5 font-mono font-bold text-amber-300">{formatWithCommas(w.totalValueRial)} ریال</td>
                        <td className="p-2.5 font-mono text-emerald-300">{w.journalVoucherNo || '—'}</td>
                        <td className="p-2.5">
                          {w.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> تایید و ثبت‌شده
                            </span>
                          ) : canApprove ? (
                            <ErpButton variant="primary" size="sm" onClick={() => void handleApproveWaste(w.id)}>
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
        </div>
      )}

      {/* TAB 4: VALUATION & COGS GL SETTINGS */}
      {subTab === 'settings' && invSettings && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-black text-white">تنظیمات روش ارزش‌گذاری انبار، انبار صندوق (POS) و حساب‌های COGS (دوره‌محور)</h4>
            <span className={invSettings.isApproved ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
              {invSettings.isApproved ? 'تأییدشده توسط حسابدار' : 'در انتظار تأیید'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">روش ارزش‌گذاری انبار</label>
              <select
                value={invSettings.valuationMethod}
                onChange={(e) => setInvSettings({ ...invSettings, valuationMethod: e.target.value as any })}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                <option value="weighted_average">میانگین موزون (Weighted Average — فعال)</option>
                <option value="standard_cost" disabled>
                  هزینه استاندارد (غیرفعال تا پیاده‌سازی موتور انحراف قیمت خرید)
                </option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-sky-300 font-bold mb-1">
                انبار پیش‌فرض فروش صندوق سریع (POS) — الزامی
              </label>
              <select
                value={invSettings.posWarehouseId || ''}
                onChange={(e) => setInvSettings({ ...invSettings, posWarehouseId: e.target.value || null })}
                className="w-full bg-slate-900 border border-sky-500/50 rounded-xl px-3 py-2 text-white"
              >
                <option value="">-- انتخاب انبار صریح برای صندوق فروش --</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            {[
              { key: 'cogsAccountId', label: 'حساب بهای تمام‌شده کالای فروش‌رفته (COGS)' },
              { key: 'inventoryFinishedAccountId', label: 'حساب موجودی کالای ساخته/آماده فروش' },
              { key: 'inventoryRawAccountId', label: 'حساب موجودی مواد اولیه' },
              { key: 'wipAccountId', label: 'حساب کالای در جریان ساخت (WIP)' },
              { key: 'wasteLossAccountId', label: 'حساب هزینه ضایعات' },
              { key: 'shrinkageAccountId', label: 'حساب کسری انبارگردانی' },
              { key: 'overageAccountId', label: 'حساب اضافی انبارگردانی' },
            ].map((field) => (
              <div key={field.key}>
                <label className="block text-[11px] text-slate-400 mb-1">{field.label}</label>
                <select
                  value={(invSettings as any)[field.key] || ''}
                  onChange={(e) => setInvSettings({ ...invSettings, [field.key]: e.target.value || null })}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
                >
                  <option value="">پیش‌فرض کدینگ استاندارد</option>
                  {postableAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.title}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
            <label className="flex items-start gap-2 text-slate-300 cursor-pointer bg-slate-900/60 border border-slate-800 rounded-xl p-3">
              <input
                type="checkbox"
                checked={Boolean(invSettings.allowNegativeStock)}
                onChange={(e) => setInvSettings({ ...invSettings, allowNegativeStock: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                <strong className="text-amber-300 block">اجازه فروش/خروج با موجودی منفی (فقط با نقش مجاز)</strong>
                <span className="text-[11px] text-slate-400">
                  به‌صورت پیش‌فرض خاموش است؛ در صورت فعال‌سازی، خروج بیش از موجودی فقط برای مدیر/تأییدکننده مجاز بوده و در لاگ ممیزی ثبت می‌شود.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-slate-300 cursor-pointer bg-slate-900/60 border border-slate-800 rounded-xl p-3">
              <input
                type="checkbox"
                checked={invSettings.autoPostCogsOnPos !== false}
                onChange={(e) => setInvSettings({ ...invSettings, autoPostCogsOnPos: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                <strong className="text-emerald-300 block">صدور خودکار سند COGS هم‌زمان با نهایی‌سازی فاکتور POS</strong>
                <span className="text-[11px] text-slate-400">
                  بهای تمام‌شده میانگین موزون هر کالا هم‌زمان با خروج انبار در دفترکل ثبت می‌شود.
                </span>
              </span>
            </label>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-800">
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={invSettings.isApproved}
                onChange={(e) => setInvSettings({ ...invSettings, isApproved: e.target.checked })}
              />
              <span>تأیید رسمی روش ارزش‌گذاری و حساب‌های انبار/COGS برای این دوره</span>
            </label>
            {canApprove && (
              <ErpButton variant="primary" size="sm" icon={<Save className="w-4 h-4" />} onClick={handleSaveSettings}>
                ذخیره تنظیمات انبار و COGS
              </ErpButton>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: SAMAN INDEPENDENT READ-ONLY REFERENCE COA */}
      {subTab === 'saman_coa' && (
        <div className="space-y-4">
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
                <input
                  type="text"
                  value={samanCoaSearch}
                  onChange={(e) => {
                    setSamanCoaSearch(e.target.value);
                    setSamanCoaPage(1);
                  }}
                  placeholder="جستجو در کد یا عنوان حساب سامان..."
                  className="bg-slate-900 border border-slate-700 rounded-xl pr-8 pl-3 py-2 text-white w-64"
                />
              </div>
              <select
                value={samanCoaTable}
                onChange={(e) => {
                  setSamanCoaTable(e.target.value);
                  setSamanCoaPage(1);
                }}
                className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                <option value="">همه جداول مرجع (kol/moin/tafsili)</option>
                <option value="kol">حساب کل (kol)</option>
                <option value="moin">حساب معین (moin)</option>
                <option value="tafsili">حساب تفصیلی (tafsili)</option>
                <option value="Accounts">حساب‌ها (Accounts)</option>
              </select>
              <select
                value={samanCoaGorooh}
                onChange={(e) => {
                  setSamanCoaGorooh(e.target.value);
                  setSamanCoaPage(1);
                }}
                className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                <option value="">همه گروه‌ها (Gorooh)</option>
                {samanCoaGoroohList.map((g) => (
                  <option key={g} value={g}>
                    گروه {toPersianDigits(g)}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-slate-400">
              مجموع ردیف‌های کدینگ مرجع سامان: <strong className="text-white">{toPersianDigits(samanCoaTotal)}</strong>
            </div>
          </div>

          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">جدول منبع</th>
                    <th className="p-2.5">گروه (Gorooh)</th>
                    <th className="p-2.5">کد کل / معین / تفصیلی</th>
                    <th className="p-2.5">عنوان حساب در سامان</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {samanCoa.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-slate-500">
                        کدینگ مرجع سامان هنوز همگام‌سازی نشده است (این جدول کاملاً مستقل از کدینگ ERP و Staging اسناد است).
                      </td>
                    </tr>
                  ) : (
                    samanCoa.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 font-mono text-sky-300">{row.sourceTable}</td>
                        <td className="p-2.5 font-mono">{row.goroohCode || '—'}</td>
                        <td className="p-2.5 font-mono text-amber-300">
                          {[row.kolCode, row.moinCode, row.tafsiliCode].filter(Boolean).join(' / ') || '—'}
                        </td>
                        <td className="p-2.5 font-bold text-white">{row.title}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {samanCoaTotal > 30 && (
              <div className="p-3 border-t border-slate-800 flex items-center justify-between text-xs">
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={samanCoaPage <= 1}
                  onClick={() => setSamanCoaPage((p) => Math.max(1, p - 1))}
                >
                  صفحه قبل
                </ErpButton>
                <span className="text-slate-400">
                  صفحه {toPersianDigits(samanCoaPage)} از {toPersianDigits(Math.ceil(samanCoaTotal / 30))}
                </span>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={samanCoaPage * 30 >= samanCoaTotal}
                  onClick={() => setSamanCoaPage((p) => p + 1)}
                >
                  صفحه بعد
                </ErpButton>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
