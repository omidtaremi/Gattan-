/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal for configuring custom display sort orders for:
 * 1) Social Security Insurance List (`insuranceSortOrder`)
 * 2) Saman Accounting List (`samanSortOrder`)
 *
 * Supports:
 * - Bulk Paste from Excel (National ID, Insurance Code, Employee Code, or Full Name)
 * - Manual Drag & Drop + Up/Down buttons
 * - Direct numeric input + sequential renumbering (1..N)
 * - Read-only lock when the financial period is locked
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ClipboardPaste,
  GripVertical,
  ListOrdered,
  Lock,
  Search,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  BookOpen,
  RotateCcw,
} from 'lucide-react';
import type { Personnel } from '../../types';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  CustomListOrderKind,
  matchPastedOrderLines,
  normalizePersianOrderKey,
  normalizeSortOrderValue,
  PasteOrderMatchResult,
  renumberSortOrders,
} from '../../utils/payrollSortOrder';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

export interface PayrollListOrderModalProps {
  open: boolean;
  initialTab?: CustomListOrderKind;
  onClose: () => void;
  periodPersonnel: Personnel[];
  isPeriodLocked: boolean;
  onSaveOrders: (
    updates: Record<string, { insuranceSortOrder?: number; samanSortOrder?: number }>
  ) => void;
}

type OrderMap = Record<string, number | undefined>;

export const PayrollListOrderModal: React.FC<PayrollListOrderModalProps> = ({
  open,
  initialTab = 'insurance',
  onClose,
  periodPersonnel,
  isPeriodLocked,
  onSaveOrders,
}) => {
  const feedback = useErpFeedback();
  const [activeTab, setActiveTab] = useState<CustomListOrderKind>(initialTab);
  const [insuranceOrders, setInsuranceOrders] = useState<OrderMap>({});
  const [samanOrders, setSamanOrders] = useState<OrderMap>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteReport, setPasteReport] = useState<PasteOrderMatchResult | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    const insMap: OrderMap = {};
    const samMap: OrderMap = {};
    periodPersonnel.forEach((p) => {
      insMap[p.id] = normalizeSortOrderValue(p.insuranceSortOrder);
      samMap[p.id] = normalizeSortOrderValue(p.samanSortOrder);
    });
    setInsuranceOrders(insMap);
    setSamanOrders(samMap);
    setSearchQuery('');
    setPasteText('');
    setPasteReport(null);
    setDraggedId(null);
    setDragOverId(null);
  }, [open, initialTab, periodPersonnel]);

  const currentMap = activeTab === 'insurance' ? insuranceOrders : samanOrders;
  const setCurrentMap = activeTab === 'insurance' ? setInsuranceOrders : setSamanOrders;

  // Sort personnel by current tab's order (numbered ascending first, then unnumbered)
  const orderedPersonnel = useMemo(() => {
    return periodPersonnel
      .map((p, idx) => ({
        person: p,
        idx,
        order: normalizeSortOrderValue(currentMap[p.id]),
      }))
      .sort((a, b) => {
        const aHas = a.order !== undefined;
        const bHas = b.order !== undefined;
        if (aHas && bHas) {
          if (a.order! !== b.order!) return a.order! - b.order!;
          return a.idx - b.idx;
        }
        if (aHas) return -1;
        if (bHas) return 1;
        return a.idx - b.idx;
      })
      .map((x) => x.person);
  }, [periodPersonnel, currentMap]);

  const visiblePersonnel = useMemo(() => {
    const q = normalizePersianOrderKey(searchQuery);
    if (!q) return orderedPersonnel;
    return orderedPersonnel.filter((p) => {
      const hay = normalizePersianOrderKey(
        `${p.firstName || ''} ${p.lastName || ''} ${p.employeeCode || ''} ${p.nationalId || ''} ${p.insuranceCode || ''}`
      );
      return hay.includes(q);
    });
  }, [orderedPersonnel, searchQuery]);

  const numberedCount = useMemo(
    () => periodPersonnel.filter((p) => normalizeSortOrderValue(currentMap[p.id]) !== undefined).length,
    [periodPersonnel, currentMap]
  );

  const handleApplyPaste = () => {
    if (isPeriodLocked) return;
    if (!pasteText.trim()) {
      feedback.info('ابتدا ستون کد ملی، شماره بیمه، کد پرسنلی یا نام پرسنل را از اکسل کپی و در کادر بالا جای‌گذاری کنید.');
      return;
    }
    const result = matchPastedOrderLines(pasteText, periodPersonnel);
    setPasteReport(result);

    if (result.matchedIds.length === 0) {
      feedback.warning('هیچ‌یک از ردیف‌های واردشده با پرسنل دوره فعال تطبیق پیدا نکرد.');
      return;
    }

    const nextOrders = renumberSortOrders(result.matchedIds);
    const updatedMap: OrderMap = {};
    periodPersonnel.forEach((p) => {
      updatedMap[p.id] = nextOrders[p.id];
    });
    setCurrentMap(updatedMap);
    feedback.success(
      `ترتیب ${toPersianDigits(result.matchedIds.length)} نفر با موفقیت از اکسل چیده شد.${
        result.unmatchedLines.length > 0
          ? ` (${toPersianDigits(result.unmatchedLines.length)} مورد تطبیق نیافت)`
          : ''
      }`
    );
  };

  const handleDirectOrderChange = (personId: string, rawVal: string) => {
    if (isPeriodLocked) return;
    const parsed = normalizeSortOrderValue(rawVal);
    setCurrentMap((prev) => ({
      ...prev,
      [personId]: parsed,
    }));
  };

  const handleMoveRow = (personId: string, direction: -1 | 1) => {
    if (isPeriodLocked) return;
    const ids = orderedPersonnel.map((p) => p.id);
    const idx = ids.indexOf(personId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return;
    const nextIds = [...ids];
    const [moved] = nextIds.splice(idx, 1);
    nextIds.splice(targetIdx, 0, moved);
    const numbered = renumberSortOrders(nextIds);
    const updatedMap: OrderMap = {};
    periodPersonnel.forEach((p) => {
      updatedMap[p.id] = numbered[p.id];
    });
    setCurrentMap(updatedMap);
  };

  const handleDropOnRow = (targetId: string) => {
    if (isPeriodLocked || !draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    const ids = orderedPersonnel.map((p) => p.id);
    const fromIdx = ids.indexOf(draggedId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    const nextIds = [...ids];
    const [moved] = nextIds.splice(fromIdx, 1);
    nextIds.splice(toIdx, 0, moved);
    const numbered = renumberSortOrders(nextIds);
    const updatedMap: OrderMap = {};
    periodPersonnel.forEach((p) => {
      updatedMap[p.id] = numbered[p.id];
    });
    setCurrentMap(updatedMap);
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleRenumberAll = () => {
    if (isPeriodLocked) return;
    const ids = orderedPersonnel.map((p) => p.id);
    const numbered = renumberSortOrders(ids);
    const updatedMap: OrderMap = {};
    periodPersonnel.forEach((p) => {
      updatedMap[p.id] = numbered[p.id];
    });
    setCurrentMap(updatedMap);
    feedback.success(`شماره ردیف ${toPersianDigits(ids.length)} نفر به‌صورت پیوسته (۱ تا ${toPersianDigits(ids.length)}) مرتب شد.`);
  };

  const handleClearCurrentOrders = () => {
    if (isPeriodLocked) return;
    const cleared: OrderMap = {};
    periodPersonnel.forEach((p) => {
      cleared[p.id] = undefined;
    });
    setCurrentMap(cleared);
    setPasteReport(null);
  };

  const handleSave = () => {
    if (isPeriodLocked) {
      onClose();
      return;
    }
    const updates: Record<string, { insuranceSortOrder?: number; samanSortOrder?: number }> = {};
    periodPersonnel.forEach((p) => {
      updates[p.id] = {
        insuranceSortOrder: normalizeSortOrderValue(insuranceOrders[p.id]),
        samanSortOrder: normalizeSortOrderValue(samanOrders[p.id]),
      };
    });
    onSaveOrders(updates);
    onClose();
  };

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title="تنظیم ترتیب لیست‌های بیمه و حسابداری سامان"
      subtitle="صرفاً ترتیب نمایش، چاپ و خروجی اکسل جدول محاسبه حقوق را تعیین می‌کند و هیچ تغییری در فرمول‌های حقوق ایجاد نمی‌کند."
      icon={<ListOrdered className="w-5 h-5" />}
      maxWidth="4xl"
      onSave={isPeriodLocked ? undefined : handleSave}
      saveLabel="ذخیره ترتیب لیست‌ها"
      saveDisabled={isPeriodLocked}
      cancelLabel={isPeriodLocked ? 'بستن' : 'انصراف'}
    >
      <div className="space-y-4 text-right" dir="rtl">
        {isPeriodLocked && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 flex items-center gap-2 text-xs font-bold text-amber-700 dark:text-amber-300">
            <Lock className="w-4 h-4 shrink-0" />
            <span>دوره مالی قفل شده است؛ این پنجره در حالت فقط-خواندنی قرار دارد.</span>
          </div>
        )}

        {/* 2 Tabs: Insurance List | Saman Accounting List */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="inline-flex items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => {
                setActiveTab('insurance');
                setPasteReport(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-extrabold transition-colors cursor-pointer ${
                activeTab === 'insurance'
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700/60'
              }`}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>ترتیب لیست بیمه</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('saman');
                setPasteReport(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-extrabold transition-colors cursor-pointer ${
                activeTab === 'saman'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700/60'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>ترتیب حسابداری سامان</span>
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>
              شماره‌گذاری‌شده:{' '}
              <strong className="font-extrabold text-slate-800 dark:text-slate-100 tabular-nums">
                {toPersianDigits(numberedCount)} از {toPersianDigits(periodPersonnel.length)} نفر
              </strong>
            </span>
          </div>
        </div>

        {/* Method 1: Bulk Paste from Excel */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800 dark:text-slate-100">
              <ClipboardPaste className="w-4 h-4 text-rose-500 shrink-0" />
              <span>تنظیم یک‌جا با کپی/پیست از اکسل</span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              ستون کد ملی، شماره بیمه، کد پرسنلی یا نام و نام خانوادگی را مستقیماً از اکسل Paste کنید
            </span>
          </div>

          <textarea
            rows={3}
            disabled={isPeriodLocked}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="هر نفر در یک خط (مثلاً ستون کد ملی یا نام و نام خانوادگی کپی‌شده از اکسل بیمه یا سامان)..."
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40 disabled:opacity-50 font-sans"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <ErpButton
                variant="primary"
                size="sm"
                disabled={isPeriodLocked || !pasteText.trim()}
                icon={<ClipboardPaste className="w-3.5 h-3.5" />}
                onClick={handleApplyPaste}
              >
                تطبیق خودکار و چیدمان ردیف‌ها
              </ErpButton>
              {pasteText && !isPeriodLocked && (
                <ErpButton
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setPasteText('');
                    setPasteReport(null);
                  }}
                >
                  پاک کردن کادر
                </ErpButton>
              )}
            </div>

            {pasteReport && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  تطبیق‌یافته: {toPersianDigits(pasteReport.matchedIds.length)} نفر
                </span>
                {pasteReport.unmatchedLines.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    تطبیق‌نیافته: {toPersianDigits(pasteReport.unmatchedLines.length)} مورد
                  </span>
                )}
              </div>
            )}
          </div>

          {pasteReport && pasteReport.unmatchedLines.length > 0 && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-200 space-y-1">
              <div className="font-extrabold">موارد تطبیق‌نیافته در پرسنل دوره فعال:</div>
              <div className="flex flex-wrap gap-1.5">
                {pasteReport.unmatchedLines.map((line, idx) => (
                  <span
                    key={`${line}-${idx}`}
                    className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/80 border border-amber-500/30 font-mono"
                  >
                    {line}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Toolbar for Manual Reorder + Renumbering */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو در نام، کد پرسنلی یا کد ملی..."
              className="w-full h-9 pr-8 pl-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={isPeriodLocked || orderedPersonnel.length === 0}
              icon={<ListOrdered className="w-3.5 h-3.5" />}
              onClick={handleRenumberAll}
            >
              مرتب‌سازی شماره‌ها (۱ تا آخر)
            </ErpButton>
            <ErpButton
              variant="ghost"
              size="sm"
              disabled={isPeriodLocked || numberedCount === 0}
              icon={<RotateCcw className="w-3.5 h-3.5" />}
              onClick={handleClearCurrentOrders}
            >
              پاک کردن شماره‌های این تب
            </ErpButton>
          </div>
        </div>

        {/* Method 2 & 3: Draggable / Up-Down / Direct Number Table */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-950">
            {visiblePersonnel.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">پرسنلی یافت نشد.</div>
            ) : (
              visiblePersonnel.map((p) => {
                const fullIdx = orderedPersonnel.findIndex((x) => x.id === p.id);
                const val = currentMap[p.id];
                const isDragOver = dragOverId === p.id && draggedId !== p.id;
                return (
                  <div
                    key={p.id}
                    draggable={!isPeriodLocked && !searchQuery.trim()}
                    onDragStart={() => setDraggedId(p.id)}
                    onDragOver={(e) => {
                      if (isPeriodLocked || searchQuery.trim()) return;
                      e.preventDefault();
                      setDragOverId(p.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverId === p.id) setDragOverId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnRow(p.id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDragOverId(null);
                    }}
                    className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs transition-colors ${
                      isDragOver
                        ? 'bg-rose-50 dark:bg-rose-950/40 ring-1 ring-inset ring-rose-500'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/70'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span
                        title={searchQuery.trim() ? 'برای جابه‌جایی با کشیدن، جستجو را پاک کنید' : 'بکشید و رها کنید'}
                        className={`text-slate-400 shrink-0 ${
                          !isPeriodLocked && !searchQuery.trim() ? 'cursor-grab active:cursor-grabbing' : 'opacity-30'
                        }`}
                      >
                        <GripVertical className="w-4 h-4" />
                      </span>

                      <input
                        type="number"
                        min={1}
                        disabled={isPeriodLocked}
                        value={val ?? ''}
                        placeholder="—"
                        onChange={(e) => handleDirectOrderChange(p.id, e.target.value)}
                        aria-label={`ردیف ${p.firstName} ${p.lastName || ''}`}
                        className="w-16 h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-center text-xs font-extrabold text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:ring-2 focus:ring-rose-500/40 disabled:opacity-50 shrink-0"
                      />

                      <div className="min-w-0 flex-1">
                        <div className="font-extrabold text-slate-900 dark:text-slate-100 truncate">
                          {p.firstName} {p.lastName || ''}
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                          <span>کد پرسنلی: {toPersianDigits(p.employeeCode || '-')}</span>
                          {p.nationalId && <span>کد ملی: {toPersianDigits(p.nationalId)}</span>}
                          {p.insuranceCode && <span>شماره بیمه: {toPersianDigits(p.insuranceCode)}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {val === undefined && (
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500 dark:text-slate-400 ml-1">
                          بدون ردیف
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isPeriodLocked || fullIdx <= 0}
                        onClick={() => handleMoveRow(p.id, -1)}
                        title="انتقال به بالا"
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isPeriodLocked || fullIdx < 0 || fullIdx >= orderedPersonnel.length - 1}
                        onClick={() => handleMoveRow(p.id, 1)}
                        title="انتقال به پایین"
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </UnifiedModal>
  );
};

export default PayrollListOrderModal;
