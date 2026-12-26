import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Calendar,
  Minus,
  ShoppingBasket,
  Store,
  TrendingDown,
} from 'lucide-react';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import type {
  AbcClass,
  AbcClassificationResult,
  ChannelBreakdownResult,
  MarketBasketResult,
  MomDeltaResult,
} from './salesAnalyticsHelpers';

const round2 = (n: number): number =>
  Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;

const fmtNum = (n: number): string => formatWithCommas(round2(n));
const fmtFa = (n: number): string => toPersianDigits(round2(n));

export const MomDeltaBadge: React.FC<{
  delta: MomDeltaResult | null;
  label?: string;
}> = ({ delta, label = 'نسبت به ماه قبل' }) => {
  if (!delta) return null;
  if (delta.pct === null) {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
        <Minus className="h-3 w-3 shrink-0" />
        <span>—</span>
      </span>
    );
  }

  const isUp = delta.direction === 'up';
  const isDown = delta.direction === 'down';
  const colorCls = isUp
    ? 'text-emerald-400'
    : isDown
    ? 'text-rose-400'
    : 'text-slate-400';

  return (
    <span
      title={`${label}: ${fmtFa(delta.prevValue)}`}
      className={`inline-flex items-center gap-0.5 text-[10px] font-bold font-mono tabular-nums whitespace-nowrap shrink-0 ${colorCls}`}
    >
      {isUp && <ArrowUpRight className="h-3 w-3 shrink-0" />}
      {isDown && <ArrowDownRight className="h-3 w-3 shrink-0" />}
      {!isUp && !isDown && <Minus className="h-3 w-3 shrink-0" />}
      <span>
        {isUp ? '+' : ''}
        {fmtFa(delta.pct)}٪
      </span>
    </span>
  );
};

export const EmptySalesState: React.FC<{
  periodLabel: string;
  canSwitchToAllYear: boolean;
  hasCatalogProducts: boolean;
  onSwitchToAllYear: () => void;
  onLoadDemo: () => void;
}> = ({
  periodLabel,
  canSwitchToAllYear,
  hasCatalogProducts,
  onSwitchToAllYear,
  onLoadDemo,
}) => (
  <div
    className="bg-slate-950/60 border border-slate-800 rounded-2xl p-8 sm:p-10 text-center space-y-4"
    dir="rtl"
  >
    <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-400">
      <BarChart3 className="h-6 w-6" />
    </div>
    <div className="space-y-1.5 max-w-md mx-auto">
      <h3 className="text-sm font-bold text-slate-100">
        هیچ تراکنش فروشی برای {periodLabel} ثبت نشده است
      </h3>
      <p className="text-xs text-slate-400 leading-relaxed">
        برای مشاهده نمودارها، تحلیل ABC و ساعات پیک، بازه زمانی دیگری انتخاب کنید یا فاکتورهای این دوره را ثبت نمایید.
      </p>
    </div>
    <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
      {canSwitchToAllYear && (
        <button
          type="button"
          onClick={onSwitchToAllYear}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Calendar className="h-3.5 w-3.5" />
          مشاهده کل سال
        </button>
      )}
      {hasCatalogProducts && (
        <button
          type="button"
          onClick={onLoadDemo}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          نمایش داده نمونه
        </button>
      )}
    </div>
  </div>
);

export const ChannelBreakdownCard: React.FC<{
  data: ChannelBreakdownResult;
}> = ({ data }) => {
  if (!data.hasSourceMetadata && !data.hasDiscountOrReturnData) {
    return null;
  }

  return (
    <div className="bg-slate-950/50 border border-slate-800 p-4 sm:p-5 rounded-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
          <Store className="h-4 w-4 text-sky-400 shrink-0" />
          <span>تفکیک کانال‌های فروش، تخفیف‌ها و مرجوعی</span>
        </h3>
        {data.hasDiscountOrReturnData && (
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
            <span>
              تخفیف: <strong className="text-amber-400">{fmtNum(data.totalDiscount)}</strong> ریال ({fmtFa(data.discountRatioPct)}٪)
            </span>
            <span className="text-slate-700">·</span>
            <span>
              مرجوعی: <strong className="text-rose-400">{fmtNum(data.totalReturns)}</strong> ریال ({fmtFa(data.returnRatioPct)}٪)
            </span>
          </div>
        )}
      </div>

      {data.rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-right text-[11px] border-collapse min-w-[520px]">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-2 px-2 font-semibold">کانال / منبع</th>
                <th className="py-2 px-2 text-center font-semibold">تعداد فاکتور</th>
                <th className="py-2 px-2 text-center font-semibold">فروش خالص (ریال)</th>
                <th className="py-2 px-2 text-center font-semibold">تخفیف (ریال)</th>
                <th className="py-2 px-2 text-center font-semibold">مرجوعی (ریال)</th>
                <th className="py-2 px-2 text-center font-semibold">سهم</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {data.rows.map((row) => (
                <tr key={row.key} className="hover:bg-slate-900/50 transition-colors">
                  <td className="py-2.5 px-2 font-bold text-slate-200">{row.label}</td>
                  <td className="py-2.5 px-2 text-center font-mono tabular-nums text-slate-300">
                    {toPersianDigits(row.invoiceCount)}
                  </td>
                  <td className="py-2.5 px-2 text-center font-mono tabular-nums font-bold text-emerald-400">
                    {fmtNum(row.netSales)}
                  </td>
                  <td className="py-2.5 px-2 text-center font-mono tabular-nums text-amber-400">
                    {row.discountTotal > 0 ? fmtNum(row.discountTotal) : '—'}
                  </td>
                  <td className="py-2.5 px-2 text-center font-mono tabular-nums text-rose-400">
                    {row.returnTotal > 0 ? fmtNum(row.returnTotal) : '—'}
                  </td>
                  <td className="py-2.5 px-2 text-center font-mono tabular-nums text-slate-300">
                    {fmtFa(row.sharePct)}٪
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export const AbcAndSlowMovingPanel: React.FC<{
  abc: AbcClassificationResult;
}> = ({ abc }) => {
  const [abcFilter, setAbcFilter] = useState<'ALL' | AbcClass>('ALL');
  const [viewMode, setViewMode] = useState<'abc' | 'slow'>('abc');

  const visibleRows = useMemo(() => {
    if (viewMode === 'slow') {
      return abc.slowMoving.slice(0, 25);
    }
    const base =
      abcFilter === 'ALL'
        ? abc.ranked.filter((r) => r.amount > 0)
        : abc.ranked.filter((r) => r.abcClass === abcFilter);
    return base.slice(0, 25);
  }, [abc, abcFilter, viewMode]);

  const classColor = (cls: AbcClass) => {
    if (cls === 'A') return 'text-emerald-400 font-bold';
    if (cls === 'B') return 'text-amber-400 font-bold';
    return 'text-slate-400 font-bold';
  };

  return (
    <div className="bg-slate-950/50 border border-slate-800 p-4 sm:p-5 rounded-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
            {viewMode === 'abc' ? (
              <BarChart3 className="h-4 w-4 text-emerald-400 shrink-0" />
            ) : (
              <TrendingDown className="h-4 w-4 text-amber-400 shrink-0" />
            )}
            <span>تحلیل پارتو (ABC) و کالاهای کم‌گردش</span>
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
            کلاس A: {toPersianDigits(abc.counts.A)} · کلاس B: {toPersianDigits(abc.counts.B)} · کلاس C: {toPersianDigits(abc.counts.C)} · بدون فروش: {toPersianDigits(abc.counts.zero)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-900 border border-slate-800 p-0.5 rounded-xl">
            <button
              type="button"
              onClick={() => setViewMode('abc')}
              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                viewMode === 'abc'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              طبقه‌بندی ABC
            </button>
            <button
              type="button"
              onClick={() => setViewMode('slow')}
              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                viewMode === 'slow'
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              کالاهای کم‌گردش ({toPersianDigits(abc.slowMoving.length)})
            </button>
          </div>

          {viewMode === 'abc' && (
            <div className="inline-flex bg-slate-900 border border-slate-800 p-0.5 rounded-xl">
              {(['ALL', 'A', 'B', 'C'] as const).map((cls) => (
                <button
                  key={cls}
                  type="button"
                  onClick={() => setAbcFilter(cls)}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    abcFilter === cls
                      ? 'bg-rose-600/20 text-rose-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {cls === 'ALL' ? 'همه' : cls}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {visibleRows.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-400">
          کالایی در این گروه یافت نشد.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-right text-[11px] border-collapse min-w-[600px]">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-2 px-2 font-semibold">کالا</th>
                <th className="py-2 px-2 text-center font-semibold">دپارتمان</th>
                <th className="py-2 px-2 text-center font-semibold">کلاس</th>
                <th className="py-2 px-2 text-center font-semibold">فاکتور</th>
                <th className="py-2 px-2 text-center font-semibold">تعداد</th>
                <th className="py-2 px-2 text-center font-semibold">فروش (ریال)</th>
                <th className="py-2 px-2 text-center font-semibold">سهم / تجمعی</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {visibleRows.map((p) => (
                <tr key={p.id} className="hover:bg-slate-900/50 transition-colors">
                  <td className="py-2 px-2 font-bold text-slate-200 max-w-[180px] truncate">
                    {p.name}
                    {p.isZeroSale && (
                      <AlertTriangle className="inline-block h-3 w-3 text-amber-400 mr-1.5" />
                    )}
                  </td>
                  <td className="py-2 px-2 text-center text-slate-400 max-w-[120px] truncate">
                    {p.categoryName}
                  </td>
                  <td className={`py-2 px-2 text-center font-mono ${classColor(p.abcClass)}`}>
                    {p.abcClass}
                  </td>
                  <td className="py-2 px-2 text-center font-mono tabular-nums text-slate-300">
                    {toPersianDigits(p.invoiceCount)}
                  </td>
                  <td className="py-2 px-2 text-center font-mono tabular-nums text-slate-300">
                    {fmtFa(p.qty)} {p.unit}
                  </td>
                  <td className="py-2 px-2 text-center font-mono tabular-nums font-bold text-slate-100">
                    {fmtNum(p.amount)}
                  </td>
                  <td className="py-2 px-2 text-center font-mono tabular-nums text-slate-400">
                    {fmtFa(p.sharePct)}٪ / {fmtFa(p.cumSharePct)}٪
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export const MarketBasketCard: React.FC<{
  data: MarketBasketResult;
}> = ({ data }) => (
  <div className="bg-slate-950/50 border border-slate-800 p-4 sm:p-5 rounded-2xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
      <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
        <ShoppingBasket className="h-4 w-4 text-indigo-400 shrink-0" />
        <span>کالاهای هم‌خرید (Market Basket)</span>
      </h3>
      <span className="text-[11px] font-mono tabular-nums text-slate-400">
        {toPersianDigits(data.multiItemInvoices)} فاکتور چندکالایی از {toPersianDigits(data.totalInvoices)} فاکتور
      </span>
    </div>

    {data.pairs.length === 0 ? (
      <div className="py-8 text-center text-xs text-slate-400">
        فاکتور چندکالایی برای استخراج الگوی هم‌خریدی در این بازه وجود ندارد.
      </div>
    ) : (
      <div className="overflow-x-auto">
        <table className="w-full text-right text-[11px] border-collapse min-w-[480px]">
          <thead>
            <tr className="text-slate-400 border-b border-slate-800">
              <th className="py-2 px-2 font-semibold w-10 text-center">#</th>
              <th className="py-2 px-2 font-semibold">زوج کالاهای خریداری‌شده با هم</th>
              <th className="py-2 px-2 text-center font-semibold">تکرار</th>
              <th className="py-2 px-2 text-center font-semibold">سهم از فاکتورهای چندکالایی</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {data.pairs.map((pair, idx) => (
              <tr key={pair.key} className="hover:bg-slate-900/50 transition-colors">
                <td className="py-2 px-2 text-center font-mono text-slate-500">
                  {toPersianDigits(idx + 1)}
                </td>
                <td className="py-2 px-2 text-slate-200 font-semibold">
                  <span>{pair.productAName}</span>
                  <span className="text-slate-500 mx-1.5">+</span>
                  <span>{pair.productBName}</span>
                </td>
                <td className="py-2 px-2 text-center font-mono tabular-nums font-bold text-indigo-300">
                  {toPersianDigits(pair.pairCount)} فاکتور
                </td>
                <td className="py-2 px-2 text-center font-mono tabular-nums text-emerald-400">
                  {fmtFa(pair.shareOfMultiItemPct)}٪
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);
