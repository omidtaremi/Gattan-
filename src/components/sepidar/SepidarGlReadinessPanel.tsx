/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent Read-Only GL Readiness & Bridge Visibility Panel inside Sepidar POS Management.
 *
 * Architectural invariants:
 * - Strictly preserves independence of Sepidar POS from the ERP Double-Entry GL engine:
 *   NEVER posts or mutates GL vouchers from Sepidar POS.
 * - Shows live read-only status across all 4 Sepidar GL document kinds:
 *   Sales/Returns, Split Receipts (Cash/POS/Bank), Payments, and Purchases.
 * - Surfaces unconfirmed raw Sepidar status codes (`sepidar_status_mappings`) and
 *   post-posting SHA-256 drift alerts so operators resolve blockers before accountants post.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import {
  fetchSepidarBridgePreview,
  type SepidarGlBridgeKind,
} from '../../services/accountingService';
import type { SepidarStatusMappingRecord } from '../../shared/sepidarPos';
import { ErpButton } from '../ui/UnifiedErpUi';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  statusMappings: SepidarStatusMappingRecord[];
  onNavigateStatusMapping: () => void;
}

interface KindSummary {
  kind: SepidarGlBridgeKind;
  title: string;
  bridgeEnabled: boolean;
  ownershipAllowed: boolean;
  quarantinedUnknownStatusCount: number;
  totalCount: number;
  readyCount: number;
  postedCount: number;
  blockedCount: number;
  driftCount: number;
  totalNetRial: number;
  cashRial: number;
  posRial: number;
  bankRial: number;
}

const KINDS: Array<{ kind: SepidarGlBridgeKind; title: string }> = [
  { kind: 'sepidar_sales', title: 'فروش و مرجوعی سپیدار' },
  { kind: 'sepidar_receipts', title: 'دریافت‌ها (نقد / POS / بانک)' },
  { kind: 'sepidar_payments', title: 'پرداخت‌ها (نقد / حواله / چک)' },
  { kind: 'sepidar_purchases', title: 'فاکتورهای خرید سپیدار' },
];

const formatRial = (n: number) => `${toPersianDigits(formatWithCommas(Math.round(n || 0)))} ریال`;

export const SepidarGlReadinessPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  statusMappings,
  onNavigateStatusMapping,
}) => {
  const [loading, setLoading] = useState(false);
  const [summaries, setSummaries] = useState<KindSummary[]>([]);
  const [noAccountingAccess, setNoAccountingAccess] = useState(false);

  const unconfirmedStatusCount = useMemo(
    () => statusMappings.filter((m) => !m.isConfirmed || m.mappedMeaning === 'unmapped').length,
    [statusMappings]
  );

  const loadSummaries = useCallback(async () => {
    if (!activePeriodId) return;
    setLoading(true);
    setNoAccountingAccess(false);
    try {
      const results = await Promise.all(
        KINDS.map(async ({ kind, title }) => {
          const res = await fetchSepidarBridgePreview(activePeriodId, kind, activeBranchId);
          const candidates = res.candidates || [];
          return {
            kind,
            title,
            bridgeEnabled: Boolean(res.bridgeEnabled),
            ownershipAllowed: Boolean(res.ownershipAllowed),
            quarantinedUnknownStatusCount: Number(res.quarantinedUnknownStatusCount || 0),
            totalCount: candidates.length,
            readyCount: candidates.filter((c: any) => c.postingStatus === 'ready').length,
            postedCount: candidates.filter((c: any) => c.postingStatus === 'posted').length,
            blockedCount: candidates.filter((c: any) => c.postingStatus === 'blocked').length,
            driftCount: candidates.filter((c: any) => c.postingStatus === 'drift_detected').length,
            totalNetRial: candidates.reduce((s: number, c: any) => s + Number(c.netAmountRial || 0), 0),
            cashRial: candidates.reduce((s: number, c: any) => s + Number(c.cashPartRial || 0), 0),
            posRial: candidates.reduce((s: number, c: any) => s + Number(c.posPartRial || 0), 0),
            bankRial: candidates.reduce((s: number, c: any) => s + Number(c.bankPartRial || 0), 0),
          } as KindSummary;
        })
      );
      setSummaries(results);
    } catch {
      setNoAccountingAccess(true);
      setSummaries([]);
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId]);

  useEffect(() => {
    void loadSummaries();
  }, [loadSummaries]);

  const totalQuarantined = useMemo(
    () => summaries.reduce((s, x) => s + x.quarantinedUnknownStatusCount, 0),
    [summaries]
  );
  const totalDrift = useMemo(
    () => summaries.reduce((s, x) => s + x.driftCount, 0),
    [summaries]
  );

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <BookOpen className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <span>آمادگی اسناد سپیدار برای دفترکل حسابداری دوبل ERP</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                فقط پایش (ایزوله از دفترکل)
              </span>
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5 leading-5">
              دریافت از صندوق سپیدار هیچ سند قطعی در دفترکل ثبت نمی‌کند. ثبت سند حسابداری صرفاً پس از تأیید کدهای وضعیت خام و فعال‌سازی پل در ماژول «حسابداری دوبل و دفترکل» انجام می‌شود.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {unconfirmedStatusCount > 0 && (
            <ErpButton
              size="sm"
              variant="secondary"
              icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
              onClick={onNavigateStatusMapping}
            >
              تأیید {toPersianDigits(String(unconfirmedStatusCount))} کد وضعیت خام
            </ErpButton>
          )}
          <ErpButton
            size="sm"
            variant="secondary"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadSummaries()}
            disabled={loading}
          >
            بروزرسانی
          </ErpButton>
        </div>
      </div>

      {/* Unconfirmed status or drift warning strip */}
      {(unconfirmedStatusCount > 0 || totalQuarantined > 0 || totalDrift > 0) && (
        <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {unconfirmedStatusCount > 0 && (
              <span>
                <strong>{toPersianDigits(String(unconfirmedStatusCount))}</strong> کد وضعیت خام سپیدار هنوز در جدول نگاشت تأیید نشده است.
              </span>
            )}
            {totalQuarantined > 0 && (
              <span>
                <strong>{toPersianDigits(String(totalQuarantined))}</strong> سند به دلیل وضعیت تأییدنشده در قرنطینه دفترکل است.
              </span>
            )}
            {totalDrift > 0 && (
              <span className="text-rose-700 dark:text-rose-300 font-bold">
                <strong>{toPersianDigits(String(totalDrift))}</strong> سند پس از ثبت در دفترکل تغییر کرده است (نیازمند سند برگشتی).
              </span>
            )}
          </div>
        </div>
      )}

      {noAccountingAccess ? (
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0" />
          <span>
            برای مشاهده جزئیات پل‌های دفترکل ERP، دسترسی ماژول حسابداری لازم است. وضعیت نگاشت کدهای خام سپیدار هم‌اکنون دارای{' '}
            <strong>{toPersianDigits(String(unconfirmedStatusCount))}</strong> کد نیازمند تأیید است.
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {summaries.map((s) => (
            <div
              key={s.kind}
              className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2 text-xs min-w-0"
            >
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="font-black text-slate-900 dark:text-slate-100 truncate">{s.title}</span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                    s.ownershipAllowed && s.bridgeEnabled
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {s.ownershipAllowed && s.bridgeEnabled ? 'پل فعال' : 'Staging Only'}
                </span>
              </div>

              <div dir="ltr" className="font-mono font-black tabular-nums break-words text-right text-sm text-cyan-700 dark:text-cyan-400">
                {formatRial(s.totalNetRial)}
              </div>

              {(s.kind === 'sepidar_receipts' || s.kind === 'sepidar_payments') && s.totalNetRial > 0 && (
                <div className="text-[10px] text-slate-500 font-mono tabular-nums leading-4 break-words">
                  نقد: <span dir="ltr" className="inline-block">{toPersianDigits(formatWithCommas(s.cashRial))}</span> | POS:{' '}
                  <span dir="ltr" className="inline-block">{toPersianDigits(formatWithCommas(s.posRial))}</span> | بانک:{' '}
                  <span dir="ltr" className="inline-block">{toPersianDigits(formatWithCommas(s.bankRial))}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px] border-t border-slate-200/70 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-400 truncate">
                  کل اسناد: <strong className="font-mono tabular-nums">{toPersianDigits(String(s.totalCount))}</strong>
                </span>
                <span className="text-emerald-600 dark:text-emerald-400 truncate">
                  ثبت‌شده: <strong className="font-mono tabular-nums">{toPersianDigits(String(s.postedCount))}</strong>
                </span>
                <span className="text-sky-600 dark:text-sky-400 truncate">
                  آماده ثبت: <strong className="font-mono tabular-nums">{toPersianDigits(String(s.readyCount))}</strong>
                </span>
                <span className={`truncate ${s.quarantinedUnknownStatusCount > 0 ? 'text-amber-600 dark:text-amber-400 font-bold' : 'text-slate-500'}`}>
                  قرنطینه وضعیت: <strong className="font-mono tabular-nums">{toPersianDigits(String(s.quarantinedUnknownStatusCount))}</strong>
                </span>
              </div>

              {s.driftCount > 0 && (
                <div className="text-[10px] text-rose-600 dark:text-rose-400 font-bold">
                  هشدار Drift پس از ثبت: {toPersianDigits(String(s.driftCount))} سند
                </div>
              )}
              {s.ownershipAllowed && s.bridgeEnabled && s.quarantinedUnknownStatusCount === 0 && s.driftCount === 0 && (
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>آماده انتقال کنترل‌شده از دفترکل</span>
                </div>
              )}
              {(!s.ownershipAllowed || !s.bridgeEnabled) && (
                <div className="text-[10px] text-slate-500 flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" />
                  <span>محافظت‌شده (بدون ثبت خودکار)</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
