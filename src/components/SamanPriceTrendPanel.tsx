/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Price Fluctuation & Supplier Rate Comparison Panel for Saman Approved Price History.
 * Works directly on approved `SamanPriceHistoryRecord[]` (strictly in Rials).
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Building2, Minus, TrendingUp } from 'lucide-react';
import { toPersianDigits } from '../utils/persianUtils';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';
import type { SamanPriceHistoryRecord } from '../shared/samanAccounting';

const JALALI_MONTH_NAMES = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

function formatRial(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}${toPersianDigits(Math.round(Math.abs(value)).toLocaleString('en-US'))} ریال`;
}

interface SamanPriceTrendPanelProps {
  history: SamanPriceHistoryRecord[];
}

interface ItemGroupOption {
  key: string;
  erpTargetType: 'item' | 'product';
  erpTargetId: string;
  name: string;
  accountId: string;
  itemKind: 'raw_material' | 'purchased_product';
  records: SamanPriceHistoryRecord[];
}

export const SamanPriceTrendPanel: React.FC<SamanPriceTrendPanelProps> = ({ history }) => {
  const [selectedItemKey, setSelectedItemKey] = useState<string>('');
  const [viewMode, setViewMode] = useState<'chronological' | 'monthly'>('chronological');
  const [activePointIdx, setActivePointIdx] = useState<number | null>(null);

  const itemGroups = useMemo<ItemGroupOption[]>(() => {
    const map = new Map<string, ItemGroupOption>();
    for (const h of history) {
      if (!Number.isFinite(h.unitPriceRial) || h.unitPriceRial <= 0) continue;
      const key = `${h.erpTargetType}:${h.erpTargetId}`;
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          erpTargetType: h.erpTargetType,
          erpTargetId: h.erpTargetId,
          name: h.erpTargetName || h.erpTargetId,
          accountId: h.erpAccountId || '—',
          itemKind: h.itemKind,
          records: [],
        };
        map.set(key, g);
      }
      g.records.push(h);
    }
    const list = Array.from(map.values());
    for (const g of list) {
      g.records.sort((a, b) => {
        const da = a.purchaseDateJalali || '';
        const db = b.purchaseDateJalali || '';
        if (da !== db) return da.localeCompare(db);
        return a.id - b.id;
      });
    }
    return list.sort((a, b) => b.records.length - a.records.length || a.name.localeCompare(b.name, 'fa'));
  }, [history]);

  useEffect(() => {
    if (itemGroups.length === 0) {
      setSelectedItemKey('');
      return;
    }
    if (!selectedItemKey || !itemGroups.some((g) => g.key === selectedItemKey)) {
      setSelectedItemKey(itemGroups[0].key);
    }
  }, [itemGroups, selectedItemKey]);

  const selectOptions = useMemo<SearchableSelectOption[]>(
    () =>
      itemGroups.map((g) => ({
        value: g.key,
        label: g.name,
        subLabel: `کد: ${toPersianDigits(g.accountId)} · ${toPersianDigits(String(g.records.length))} سابقه قیمت`,
        searchText: `${g.name} ${g.accountId} ${g.erpTargetId}`,
      })),
    [itemGroups]
  );

  const activeGroup = useMemo(
    () => itemGroups.find((g) => g.key === selectedItemKey) || itemGroups[0] || null,
    [itemGroups, selectedItemKey]
  );

  const stats = useMemo(() => {
    if (!activeGroup || activeGroup.records.length === 0) return null;
    const recs = activeGroup.records;
    const first = recs[0];
    const last = recs[recs.length - 1];
    let minRec = recs[0];
    let maxRec = recs[0];
    let totalWeightedAmt = 0;
    let totalQty = 0;

    for (const r of recs) {
      if (r.unitPriceRial < minRec.unitPriceRial) minRec = r;
      if (r.unitPriceRial > maxRec.unitPriceRial) maxRec = r;
      const q = Math.abs(Number(r.quantity || 0));
      if (q > 0) {
        totalWeightedAmt += r.unitPriceRial * q;
        totalQty += q;
      }
    }

    const diffRial = last.unitPriceRial - first.unitPriceRial;
    const diffPct =
      first.unitPriceRial > 0 ? Number(((diffRial / first.unitPriceRial) * 100).toFixed(1)) : 0;
    const weightedAvg =
      totalQty > 0
        ? Math.round(totalWeightedAmt / totalQty)
        : Math.round(recs.reduce((s, r) => s + r.unitPriceRial, 0) / recs.length);

    // Monthly weighted average breakdown (1..12)
    const monthlyPoints: Array<{
      month: number;
      label: string;
      avgPriceRial: number;
      count: number;
      totalQty: number;
      supplierHint: string;
    }> = [];
    for (let m = 1; m <= 12; m++) {
      const mRecs = recs.filter((r) => {
        if (r.jalaliMonth) return r.jalaliMonth === m;
        if (r.purchaseDateJalali) {
          const parts = r.purchaseDateJalali.split('/');
          return Number(parts[1]) === m;
        }
        return false;
      });
      if (mRecs.length === 0) continue;
      let mAmt = 0;
      let mQty = 0;
      for (const r of mRecs) {
        const q = Math.abs(Number(r.quantity || 0));
        if (q > 0) {
          mAmt += r.unitPriceRial * q;
          mQty += q;
        }
      }
      const avgPriceRial =
        mQty > 0
          ? Math.round(mAmt / mQty)
          : Math.round(mRecs.reduce((s, r) => s + r.unitPriceRial, 0) / mRecs.length);
      monthlyPoints.push({
        month: m,
        label: JALALI_MONTH_NAMES[m - 1],
        avgPriceRial,
        count: mRecs.length,
        totalQty: Number(mQty.toFixed(2)),
        supplierHint: mRecs[mRecs.length - 1]?.supplierName || '—',
      });
    }

    // Supplier comparison
    const supMap = new Map<
      string,
      {
        name: string;
        code: string;
        count: number;
        minPrice: number;
        maxPrice: number;
        weightedAmt: number;
        totalQty: number;
        sumPrice: number;
        lastDate: string;
        lastPrice: number;
      }
    >();
    for (const r of recs) {
      const sKey = r.supplierCode || r.supplierName || 'نامشخص';
      let entry = supMap.get(sKey);
      if (!entry) {
        entry = {
          name: r.supplierName || 'تأمین‌کننده نامشخص',
          code: r.supplierCode || '—',
          count: 0,
          minPrice: r.unitPriceRial,
          maxPrice: r.unitPriceRial,
          weightedAmt: 0,
          totalQty: 0,
          sumPrice: 0,
          lastDate: r.purchaseDateJalali || '—',
          lastPrice: r.unitPriceRial,
        };
        supMap.set(sKey, entry);
      }
      entry.count += 1;
      if (r.unitPriceRial < entry.minPrice) entry.minPrice = r.unitPriceRial;
      if (r.unitPriceRial > entry.maxPrice) entry.maxPrice = r.unitPriceRial;
      const q = Math.abs(Number(r.quantity || 0));
      if (q > 0) {
        entry.weightedAmt += r.unitPriceRial * q;
        entry.totalQty += q;
      }
      entry.sumPrice += r.unitPriceRial;
      entry.lastDate = r.purchaseDateJalali || entry.lastDate;
      entry.lastPrice = r.unitPriceRial;
    }

    const suppliers = Array.from(supMap.values())
      .map((s) => ({
        ...s,
        avgPrice: s.totalQty > 0 ? Math.round(s.weightedAmt / s.totalQty) : Math.round(s.sumPrice / s.count),
      }))
      .sort((a, b) => a.avgPrice - b.avgPrice);

    return {
      first,
      last,
      minRec,
      maxRec,
      diffRial,
      diffPct,
      weightedAvg,
      monthlyPoints,
      suppliers,
    };
  }, [activeGroup]);

  const chartSeries = useMemo(() => {
    if (!activeGroup || !stats) return [];
    if (viewMode === 'monthly') {
      return stats.monthlyPoints.map((m) => ({
        label: m.label,
        subLabel: `${toPersianDigits(String(m.count))} خرید`,
        priceRial: m.avgPriceRial,
        supplier: m.supplierHint,
        sanadRef: `میانگین وزنی ماه ${m.label}`,
        qtyLabel: m.totalQty > 0 ? toPersianDigits(String(m.totalQty)) : '—',
      }));
    }
    return activeGroup.records.map((r) => ({
      label: r.purchaseDateJalali ? toPersianDigits(r.purchaseDateJalali.slice(5)) : `#${r.id}`,
      subLabel: r.purchaseDateJalali ? toPersianDigits(r.purchaseDateJalali) : '—',
      priceRial: r.unitPriceRial,
      supplier: r.supplierName || 'تأمین‌کننده نامشخص',
      sanadRef: r.sanadRef || `سند ${r.sanadCode}`,
      qtyLabel: `${toPersianDigits(String(r.quantity))} ${r.unitLabel ? `(${r.unitLabel})` : ''}`,
    }));
  }, [activeGroup, stats, viewMode]);

  useEffect(() => {
    setActivePointIdx(chartSeries.length > 0 ? chartSeries.length - 1 : null);
  }, [chartSeries.length, selectedItemKey, viewMode]);

  if (itemGroups.length === 0 || !activeGroup || !stats) {
    return null;
  }

  // SVG chart coordinates
  const svgWidth = 680;
  const svgHeight = 200;
  const padLeft = 20;
  const padRight = 20;
  const padTop = 22;
  const padBottom = 34;
  const innerW = svgWidth - padLeft - padRight;
  const innerH = svgHeight - padTop - padBottom;

  const prices = chartSeries.map((p) => p.priceRial);
  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  const spread = rawMax - rawMin;
  const yMin = spread > 0 ? rawMin - spread * 0.12 : rawMin * 0.85;
  const yMax = spread > 0 ? rawMax + spread * 0.12 : rawMax * 1.15;
  const ySpan = Math.max(1, yMax - yMin);

  const coords = chartSeries.map((pt, idx) => {
    const x =
      chartSeries.length === 1
        ? padLeft + innerW / 2
        : padLeft + (idx / (chartSeries.length - 1)) * innerW;
    const y = padTop + innerH - ((pt.priceRial - yMin) / ySpan) * innerH;
    return { x, y, ...pt, idx };
  });

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath =
    coords.length > 1
      ? `M ${coords[0].x.toFixed(1)},${(padTop + innerH).toFixed(1)} ` +
        coords.map((c) => `L ${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ') +
        ` L ${coords[coords.length - 1].x.toFixed(1)},${(padTop + innerH).toFixed(1)} Z`
      : '';

  const focusedPoint =
    activePointIdx !== null && coords[activePointIdx]
      ? coords[activePointIdx]
      : coords[coords.length - 1] || null;
  const prevFocusedPoint =
    focusedPoint && focusedPoint.idx > 0 ? coords[focusedPoint.idx - 1] : null;
  const stepDiffRial =
    focusedPoint && prevFocusedPoint ? focusedPoint.priceRial - prevFocusedPoint.priceRial : null;
  const stepDiffPct =
    stepDiffRial !== null && prevFocusedPoint && prevFocusedPoint.priceRial > 0
      ? Number(((stepDiffRial / prevFocusedPoint.priceRial) * 100).toFixed(1))
      : null;

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-500" />
            روند نوسان قیمت خرید کالا در طول سال و مقایسه نرخ تأمین‌کنندگان
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            کالا را انتخاب کنید تا تغییرات فی خرید تأییدشده (ریال) و اختلاف قیمت بین تأمین‌کنندگان را مشاهده کنید.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            options={selectOptions}
            value={activeGroup.key}
            onChange={(val) => setSelectedItemKey(val)}
            placeholder="جستجو و انتخاب کالا..."
            searchPlaceholder="جستجوی فارسی نام یا کد حسابداری کالا..."
            className="w-[260px] sm:w-[300px]"
          />
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-0.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setViewMode('chronological')}
              className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                viewMode === 'chronological'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              تاریخی (سند به سند)
            </button>
            <button
              type="button"
              onClick={() => setViewMode('monthly')}
              className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                viewMode === 'monthly'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              میانگین ماهانه
            </button>
          </div>
        </div>
      </div>

      {/* 4 Summary Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] text-slate-500">آخرین فی خرید تأییدشده</div>
          <div className="text-sm font-black text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {formatRial(stats.last.unitPriceRial)}
          </div>
          <div className="text-[10px] text-slate-500 font-mono mt-0.5">
            تاریخ: {stats.last.purchaseDateJalali ? toPersianDigits(stats.last.purchaseDateJalali) : '—'} · میانگین کل: {formatRial(stats.weightedAvg)}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] text-slate-500">کمترین فی خرید (بهترین نرخ)</div>
          <div className="text-sm font-black text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
            {formatRial(stats.minRec.unitPriceRial)}
          </div>
          <div className="text-[10px] text-slate-500 truncate mt-0.5">
            {stats.minRec.supplierName || '—'} · {stats.minRec.purchaseDateJalali ? toPersianDigits(stats.minRec.purchaseDateJalali) : ''}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] text-slate-500">بیشترین فی خرید در دوره</div>
          <div className="text-sm font-black text-rose-700 dark:text-rose-400 mt-1 tabular-nums">
            {formatRial(stats.maxRec.unitPriceRial)}
          </div>
          <div className="text-[10px] text-slate-500 truncate mt-0.5">
            {stats.maxRec.supplierName || '—'} · {stats.maxRec.purchaseDateJalali ? toPersianDigits(stats.maxRec.purchaseDateJalali) : ''}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] text-slate-500">نوسان از اولین تا آخرین خرید</div>
          <div
            className={`text-sm font-black mt-1 flex items-center gap-1 tabular-nums ${
              stats.diffRial > 0
                ? 'text-rose-600 dark:text-rose-400'
                : stats.diffRial < 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {stats.diffRial > 0 ? (
              <ArrowUpRight className="w-4 h-4 shrink-0" />
            ) : stats.diffRial < 0 ? (
              <ArrowDownRight className="w-4 h-4 shrink-0" />
            ) : (
              <Minus className="w-4 h-4 shrink-0" />
            )}
            <span>
              {stats.diffPct > 0 ? '+' : ''}
              {toPersianDigits(String(stats.diffPct))}٪
            </span>
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
            اختلاف: {stats.diffRial > 0 ? '+' : ''}
            {formatRial(stats.diffRial)} ({toPersianDigits(String(activeGroup.records.length))} خرید)
          </div>
        </div>
      </div>

      {/* Interactive SVG Trend Chart + Supplier Comparison */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2.5">
          {focusedPoint && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                  {focusedPoint.subLabel}
                </span>
                <span className="font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatRial(focusedPoint.priceRial)}
                </span>
                <span className="text-slate-500">{focusedPoint.sanadRef}</span>
                <span className="text-slate-600 dark:text-slate-300">تأمین‌کننده: {focusedPoint.supplier}</span>
              </div>
              {stepDiffRial !== null && (
                <span
                  className={`font-bold tabular-nums ${
                    stepDiffRial > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : stepDiffRial < 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500'
                  }`}
                >
                  نسبت به خرید قبل: {stepDiffRial > 0 ? '+' : ''}
                  {formatRial(stepDiffRial)}
                  {stepDiffPct !== null ? ` (${stepDiffPct > 0 ? '+' : ''}${toPersianDigits(String(stepDiffPct))}٪)` : ''}
                </span>
              )}
            </div>
          )}

          <div className="w-full overflow-x-auto" dir="ltr">
            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full min-w-[440px] h-48 select-none"
              role="img"
              aria-label={`نمودار روند قیمت ${activeGroup.name}`}
            >
              <defs>
                <linearGradient id="samanPriceAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {/* Horizontal grid guides */}
              {[0, 0.5, 1].map((ratio) => {
                const gy = padTop + innerH * ratio;
                return (
                  <line
                    key={ratio}
                    x1={padLeft}
                    y1={gy}
                    x2={svgWidth - padRight}
                    y2={gy}
                    stroke="currentColor"
                    className="text-slate-200 dark:text-slate-800"
                    strokeDasharray="3 3"
                  />
                );
              })}

              {areaPath && <path d={areaPath} fill="url(#samanPriceAreaGrad)" />}
              {coords.length > 1 && (
                <polyline
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={polylinePoints}
                />
              )}

              {coords.map((pt) => {
                const isActive = focusedPoint?.idx === pt.idx;
                const showLabel =
                  coords.length <= 10 ||
                  pt.idx === 0 ||
                  pt.idx === coords.length - 1 ||
                  pt.idx % Math.ceil(coords.length / 8) === 0;
                return (
                  <g
                    key={pt.idx}
                    className="cursor-pointer"
                    onMouseEnter={() => setActivePointIdx(pt.idx)}
                    onClick={() => setActivePointIdx(pt.idx)}
                  >
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isActive ? 6 : 4}
                      fill={isActive ? '#059669' : '#10b981'}
                      stroke="#ffffff"
                      strokeWidth="2"
                    />
                    {showLabel && (
                      <text
                        x={pt.x}
                        y={svgHeight - 10}
                        textAnchor="middle"
                        className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                      >
                        {pt.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
          <p className="text-[10px] text-slate-500">
            برای مشاهده جزئیات دقیق هر خرید (تاریخ، سند، تأمین‌کننده و اختلاف با نرخ قبلی)، نشانگر را روی نقاط نمودار ببرید یا کلیک کنید.
          </p>
        </div>

        {/* Supplier Rate Comparison */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2.5">
          <h4 className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 text-amber-500" />
            مقایسه نرخ تأمین‌کنندگان این کالا ({toPersianDigits(String(stats.suppliers.length))})
          </h4>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-[11px] max-h-56 overflow-y-auto">
            {stats.suppliers.map((sp, idx) => (
              <div key={`${sp.code}-${idx}`} className="py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                    {sp.name}
                    {idx === 0 && stats.suppliers.length > 1 && (
                      <span className="mr-1.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                        بهترین میانگین
                      </span>
                    )}
                  </span>
                  <span className="font-black text-emerald-700 dark:text-emerald-400 whitespace-nowrap tabular-nums">
                    {formatRial(sp.avgPrice)}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 flex flex-wrap items-center justify-between gap-1">
                  <span>
                    {toPersianDigits(String(sp.count))} خرید · آخرین: {toPersianDigits(sp.lastDate)}
                  </span>
                  <span className="tabular-nums">
                    بازه: {formatRial(sp.minPrice)} تا {formatRial(sp.maxPrice)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SamanPriceTrendPanel;
