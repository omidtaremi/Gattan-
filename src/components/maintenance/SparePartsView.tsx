/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  Plus,
  Printer,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenancePartMovement,
  MaintenancePurchaseRequest,
  MaintenanceSparePart,
  MaintenanceUrgency,
} from '../../types';
import {
  PART_MOVEMENT_LABELS,
  applyPartMovementToDatabase,
  getLowStockSpareParts,
  getPeriodMaintenanceSlice,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface SparePartsViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
}

export const SparePartsView: React.FC<SparePartsViewProps> = ({
  db,
  periodId,
  currentUser,
  isPeriodLocked,
  onUpdateDatabase,
  onPrint,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);
  const lowStockParts = useMemo(() => getLowStockSpareParts(slice.spareParts), [slice.spareParts]);

  const [subView, setSubView] = useState<'stock' | 'movements' | 'purchase_requests'>('stock');

  // Create spare part modal
  const [showPartForm, setShowPartForm] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('عدد');
  const [category, setCategory] = useState('');
  const [initialQty, setInitialQty] = useState('0');
  const [reorderPoint, setReorderPoint] = useState('2');
  const [unitCost, setUnitCost] = useState('0');
  const [location, setLocation] = useState('');

  // Movement modal
  const [movePart, setMovePart] = useState<MaintenanceSparePart | null>(null);
  const [moveType, setMoveType] = useState<MaintenancePartMovement['type']>('purchase');
  const [moveQty, setMoveQty] = useState('1');
  const [moveCost, setMoveCost] = useState('');
  const [moveNote, setMoveNote] = useState('');

  // Purchase request modal
  const [reqPart, setReqPart] = useState<MaintenanceSparePart | null>(null);
  const [reqQty, setReqQty] = useState('2');
  const [reqUrgency, setReqUrgency] = useState<MaintenanceUrgency>('urgent');
  const [reqReason, setReqReason] = useState('');

  const handleSavePart = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked || !name.trim()) return;
    const allParts = Array.isArray(db.maintenanceSpareParts) ? [...db.maintenanceSpareParts] : [];
    const partCode = code.trim() || `SP-${String(slice.spareParts.length + 1).padStart(3, '0')}`;
    if (slice.spareParts.some((p) => p.code.toLowerCase() === partCode.toLowerCase())) {
      toast.warning(`کد قطعه «${partCode}» تکراری است.`);
      return;
    }

    const partId = createSimpleIdGenerator(allParts, 'msp')();
    const startQty = Math.max(0, Number(initialQty) || 0);
    const startCost = Math.max(0, Math.round(Number(unitCost) || 0));
    const nowIso = new Date().toISOString();

    const part: MaintenanceSparePart = {
      id: partId,
      periodId,
      code: partCode,
      name: name.trim(),
      unit: unit.trim() || 'عدد',
      category: category.trim() || undefined,
      currentStock: 0,
      reorderPoint: Math.max(0, Number(reorderPoint) || 0),
      unitCost: startCost,
      location: location.trim() || undefined,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    let workingDb: AppDatabase = {
      ...db,
      maintenanceSpareParts: [...allParts, part],
    };

    if (startQty > 0) {
      workingDb = applyPartMovementToDatabase(workingDb, {
        periodId,
        sparePartId: partId,
        type: 'opening',
        quantity: startQty,
        unitCost: startCost,
        date: getTodayJalali(),
        notes: 'موجودی اولیه هنگام تعریف قطعه',
        createdBy: currentUser?.fullName || currentUser?.username,
      }).updatedDb;
    }

    onUpdateDatabase(workingDb);
    toast.success(`قطعه «${part.name}» ثبت شد.`);
    setShowPartForm(false);
    setCode('');
    setName('');
    setCategory('');
    setInitialQty('0');
    setUnitCost('0');
    setLocation('');
  };

  const handleSaveMovement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!movePart || isPeriodLocked) return;
    try {
      const { updatedDb } = applyPartMovementToDatabase(db, {
        periodId,
        sparePartId: movePart.id,
        type: moveType,
        quantity: Number(moveQty),
        unitCost: moveCost ? Number(moveCost) : undefined,
        date: getTodayJalali(),
        notes: moveNote.trim() || undefined,
        createdBy: currentUser?.fullName || currentUser?.username,
      });
      onUpdateDatabase(updatedDb);
      toast.success('گردش انبار قطعه یدکی ثبت شد.');
      setMovePart(null);
      setMoveQty('1');
      setMoveCost('');
      setMoveNote('');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت گردش انبار.');
    }
  };

  const handleCreatePurchaseRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqPart || isPeriodLocked) return;
    const allPRs = Array.isArray(db.maintenancePurchaseRequests) ? [...db.maintenancePurchaseRequests] : [];
    const prId = createSimpleIdGenerator(allPRs, 'mpr')();
    const nowIso = new Date().toISOString();

    const newPr: MaintenancePurchaseRequest = {
      id: prId,
      periodId,
      sparePartId: reqPart.id,
      partName: reqPart.name,
      unit: reqPart.unit,
      requestedQty: Math.max(1, Number(reqQty) || 1),
      estimatedUnitCost: reqPart.unitCost,
      urgency: reqUrgency,
      reason: reqReason.trim() || `موجودی زیر نقطه سفارش (${reqPart.currentStock} <= ${reqPart.reorderPoint})`,
      requestedBy: currentUser?.fullName || currentUser?.username,
      requestedAt: getTodayJalali(),
      status: 'requested',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onUpdateDatabase({
      ...db,
      maintenancePurchaseRequests: [...allPRs, newPr],
    });
    toast.success(`درخواست خرید برای «${reqPart.name}» ثبت شد.`);
    setReqPart(null);
    setReqReason('');
    setSubView('purchase_requests');
  };

  const handleDeletePart = async (part: MaintenanceSparePart) => {
    if (isPeriodLocked) return;
    const ok = await toast.confirm({
      title: 'حذف قطعه یدکی',
      message: `آیا قطعه «${part.name}» حذف شود؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!ok) return;
    onUpdateDatabase({
      ...db,
      maintenanceSpareParts: (db.maintenanceSpareParts || []).filter((p) => p.id !== part.id),
    });
    toast.success('قطعه حذف شد.');
  };

  const partName = (id: string) => slice.spareParts.find((p) => p.id === id)?.name || id;

  return (
    <div className="space-y-4">
      {lowStockParts.length > 0 && (
        <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{toPersianDigits(lowStockParts.length)} قلم قطعه یدکی به نقطه سفارش یا زیر آن رسیده‌اند.</span>
          </div>
          <span className="text-[11px] opacity-85">
            {lowStockParts.slice(0, 3).map((p) => p.name).join('، ')}
            {lowStockParts.length > 3 ? ' و...' : ''}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 border-b border-slate-200 dark:border-zinc-800">
          {([
            ['stock', `موجودی (${toPersianDigits(slice.spareParts.length)})`],
            ['movements', `گردش انبار (${toPersianDigits(slice.partMovements.length)})`],
            ['purchase_requests', `درخواست خرید قطعه (${toPersianDigits(slice.purchaseRequests.length)})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubView(key)}
              className={`px-3 py-2 text-xs font-bold border-b-2 transition-colors cursor-pointer ${
                subView === key
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onPrint({ type: 'spare_parts_report' })}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>گزارش چاپی</span>
          </button>
          <button
            type="button"
            disabled={isPeriodLocked}
            onClick={() => setShowPartForm(true)}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>تعریف قطعه یدکی</span>
          </button>
        </div>
      </div>

      {subView === 'stock' && (
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 text-slate-600 dark:text-zinc-400">
                  <th className="py-3 px-3 font-bold">کد</th>
                  <th className="py-3 px-3 font-bold">نام قطعه / محل</th>
                  <th className="py-3 px-3 font-bold">موجودی فعلی</th>
                  <th className="py-3 px-3 font-bold">نقطه سفارش</th>
                  <th className="py-3 px-3 font-bold">میانگین بهای واحد</th>
                  <th className="py-3 px-3 font-bold">ارزش کل (ریال)</th>
                  <th className="py-3 px-3 font-bold text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {slice.spareParts.length === 0 ? (
                  <tr><td colSpan={7} className="py-10 text-center text-slate-500">قطعه یدکی در این دوره ثبت نشده است.</td></tr>
                ) : slice.spareParts.map((part) => {
                  const isLow = Number(part.currentStock) <= Number(part.reorderPoint);
                  return (
                    <tr key={part.id} className={isLow ? 'bg-amber-50/40 dark:bg-amber-950/10' : ''}>
                      <td className="py-3 px-3 font-bold tabular-nums">{part.code}</td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-slate-900 dark:text-zinc-100">{part.name}</div>
                        <div className="text-[11px] text-slate-500">{[part.category, part.location].filter(Boolean).join(' · ') || '—'}</div>
                      </td>
                      <td className={`py-3 px-3 font-black tabular-nums ${isLow ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                        {toPersianDigits(part.currentStock)} {part.unit}
                      </td>
                      <td className="py-3 px-3 tabular-nums text-slate-600 dark:text-zinc-300">{toPersianDigits(part.reorderPoint)} {part.unit}</td>
                      <td className="py-3 px-3 tabular-nums">{formatWithCommas(part.unitCost)}</td>
                      <td className="py-3 px-3 tabular-nums font-bold">{formatWithCommas(Math.round(part.currentStock * part.unitCost))}</td>
                      <td className="py-3 px-3">
                        <div className="flex items-center justify-end gap-1">
                          {!isPeriodLocked && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setMovePart(part);
                                  setMoveType('purchase');
                                  setMoveCost(String(part.unitCost || ''));
                                }}
                                title="ورود / خرید"
                                className="p-1.5 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 cursor-pointer"
                              >
                                <ArrowDownCircle className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMovePart(part);
                                  setMoveType('adjustment_out');
                                  setMoveCost('');
                                }}
                                title="خروج / تعدیل کاهشی"
                                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                              >
                                <ArrowUpCircle className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReqPart(part);
                                  setReqQty(String(Math.max(1, part.reorderPoint - part.currentStock + 2)));
                                }}
                                title="درخواست خرید قطعه"
                                className="p-1.5 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-950/40 text-amber-600 dark:text-amber-400 cursor-pointer"
                              >
                                <ShoppingCart className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePart(part)}
                                title="حذف"
                                className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subView === 'movements' && (
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 text-slate-600 dark:text-zinc-400">
                  <th className="py-3 px-3 font-bold">تاریخ</th>
                  <th className="py-3 px-3 font-bold">قطعه</th>
                  <th className="py-3 px-3 font-bold">نوع حرکت</th>
                  <th className="py-3 px-3 font-bold">مقدار</th>
                  <th className="py-3 px-3 font-bold">مبلغ کل (ریال)</th>
                  <th className="py-3 px-3 font-bold">شرح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {slice.partMovements.length === 0 ? (
                  <tr><td colSpan={6} className="py-10 text-center text-slate-500">گردش انباری ثبت نشده است.</td></tr>
                ) : [...slice.partMovements].reverse().map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 px-3 tabular-nums">{toPersianDigits(m.date)}</td>
                    <td className="py-2.5 px-3 font-bold">{partName(m.sparePartId)}</td>
                    <td className="py-2.5 px-3">{PART_MOVEMENT_LABELS[m.type]}</td>
                    <td className="py-2.5 px-3 tabular-nums font-bold">{toPersianDigits(m.quantity)}</td>
                    <td className="py-2.5 px-3 tabular-nums">{formatWithCommas(m.totalCost)}</td>
                    <td className="py-2.5 px-3 text-slate-500">{m.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subView === 'purchase_requests' && (
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 text-slate-600 dark:text-zinc-400">
                  <th className="py-3 px-3 font-bold">تاریخ</th>
                  <th className="py-3 px-3 font-bold">قطعه</th>
                  <th className="py-3 px-3 font-bold">تعداد درخواستی</th>
                  <th className="py-3 px-3 font-bold">علت</th>
                  <th className="py-3 px-3 font-bold">وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {slice.purchaseRequests.length === 0 ? (
                  <tr><td colSpan={5} className="py-10 text-center text-slate-500">درخواست خرید قطعه‌ای ثبت نشده است.</td></tr>
                ) : [...slice.purchaseRequests].reverse().map((pr) => (
                  <tr key={pr.id}>
                    <td className="py-2.5 px-3 tabular-nums">{toPersianDigits(pr.requestedAt)}</td>
                    <td className="py-2.5 px-3 font-bold">{pr.partName}</td>
                    <td className="py-2.5 px-3 tabular-nums">{toPersianDigits(pr.requestedQty)} {pr.unit || ''}</td>
                    <td className="py-2.5 px-3 text-slate-500">{pr.reason || '—'}</td>
                    <td className="py-2.5 px-3 font-bold">
                      {!isPeriodLocked ? (
                        <select
                          value={pr.status}
                          onChange={(e) => {
                            const nextPRs = (db.maintenancePurchaseRequests || []).map((x) =>
                              x.id === pr.id ? { ...x, status: e.target.value as MaintenancePurchaseRequest['status'] } : x
                            );
                            onUpdateDatabase({ ...db, maintenancePurchaseRequests: nextPRs });
                          }}
                          className="px-2 py-1 rounded border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[11px]"
                        >
                          <option value="requested">درخواست‌شده</option>
                          <option value="approved">تأییدشده</option>
                          <option value="ordered">سفارش داده‌شده</option>
                          <option value="received">تحویل گرفته‌شده</option>
                          <option value="cancelled">لغوشده</option>
                        </select>
                      ) : pr.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Spare Part Modal */}
      {showPartForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSavePart} className="w-full max-w-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">تعریف قطعه یدکی جدید</h3>
              <button type="button" onClick={() => setShowPartForm(false)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold mb-1">کد قطعه</label>
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="SP-001" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
              </div>
              <div>
                <label className="block font-bold mb-1">واحد</label>
                <input value={unit} onChange={(e) => setUnit(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div className="col-span-2">
                <label className="block font-bold mb-1">نام قطعه یدکی *</label>
                <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً واشر هدگروپ اسپرسو / ترموکوپل فر" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">موجودی اولیه</label>
                <input type="number" min="0" step="any" value={initialQty} onChange={(e) => setInitialQty(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
              </div>
              <div>
                <label className="block font-bold mb-1">نقطه سفارش</label>
                <input type="number" min="0" step="any" value={reorderPoint} onChange={(e) => setReorderPoint(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
              </div>
              <div>
                <label className="block font-bold mb-1">بهای واحد (ریال)</label>
                <input type="number" min="0" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
              </div>
              <div>
                <label className="block font-bold mb-1">محل نگهداری</label>
                <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="قفسه A2" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setShowPartForm(false)} className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer">انصراف</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer">ذخیره قطعه</button>
            </div>
          </form>
        </div>
      )}

      {/* Movement Modal */}
      {movePart && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSaveMovement} className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">ثبت گردش: {movePart.name}</h3>
              <button type="button" onClick={() => setMovePart(null)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">نوع حرکت</label>
                <select value={moveType} onChange={(e) => setMoveType(e.target.value as MaintenancePartMovement['type'])} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                  <option value="purchase">خرید / ورود به انبار</option>
                  <option value="adjustment_in">تعدیل افزایشی</option>
                  <option value="adjustment_out">تعدیل کاهشی</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">مقدار ({movePart.unit})</label>
                <input required type="number" min="0.1" step="any" value={moveQty} onChange={(e) => setMoveQty(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
              </div>
              {(moveType === 'purchase' || moveType === 'adjustment_in') && (
                <div>
                  <label className="block font-bold mb-1">بهای خرید واحد (ریال)</label>
                  <input type="number" min="0" value={moveCost} onChange={(e) => setMoveCost(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
                </div>
              )}
              <div>
                <label className="block font-bold mb-1">توضیحات</label>
                <input value={moveNote} onChange={(e) => setMoveNote(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setMovePart(null)} className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer">انصراف</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer">ثبت</button>
            </div>
          </form>
        </div>
      )}

      {/* Purchase Request Modal */}
      {reqPart && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreatePurchaseRequest} className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">درخواست خرید: {reqPart.name}</h3>
              <button type="button" onClick={() => setReqPart(null)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">تعداد درخواستی ({reqPart.unit})</label>
                <input required type="number" min="1" value={reqQty} onChange={(e) => setReqQty(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
              </div>
              <div>
                <label className="block font-bold mb-1">فوریت</label>
                <select value={reqUrgency} onChange={(e) => setReqUrgency(e.target.value as MaintenanceUrgency)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                  <option value="critical">بحرانی</option>
                  <option value="urgent">فوری</option>
                  <option value="normal">معمولی</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">توضیح</label>
                <input value={reqReason} onChange={(e) => setReqReason(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setReqPart(null)} className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer">انصراف</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-bold cursor-pointer">ثبت درخواست خرید</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
