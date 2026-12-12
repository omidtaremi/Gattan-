/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Offline-First ERP Outbox Status Bar & Queue Inspector.
 * Completely hidden during normal online operation with an empty queue.
 * Appears only when offline or when local ERP operations are waiting to receive official server numbers.
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  ListChecks,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  flushOfflineErpQueue,
  removeOfflineErpOp,
  retryFailedOfflineOps,
  startOfflineErpAutoSync,
  subscribeOfflineErpQueue,
  type OfflineErpQueueSnapshot,
  type OfflineSyncMapping,
} from '../../utils/offlineErpQueue';
import { toPersianDigits } from '../../utils/persianUtils';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

export const OfflineErpQueueBanner: React.FC = () => {
  const feedback = useErpFeedback();
  const [snap, setSnap] = useState<OfflineErpQueueSnapshot>({
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    isSyncing: false,
    operations: [],
    pendingCount: 0,
    failedCount: 0,
    recentMappings: [],
  });
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    const stopAuto = startOfflineErpAutoSync();
    const unsub = subscribeOfflineErpQueue((next) => setSnap(next));

    const onSynced = (ev: Event) => {
      const detail = (ev as CustomEvent<{ syncedCount: number; mappings: OfflineSyncMapping[] }>).detail;
      if (detail && detail.syncedCount > 0) {
        const sample = detail.mappings?.[0];
        const detailTxt =
          sample && sample.officialDocNo && sample.officialDocNo !== sample.tempDocNo
            ? ` (نمونه: ${sample.tempDocNo} ← ${sample.officialDocNo})`
            : '';
        feedback.success(
          `${toPersianDigits(detail.syncedCount)} سند ثبت‌شده در حالت آفلاین با سرور همگام‌سازی و شماره یکتا دریافت کردند${detailTxt}.`
        );
      }
    };

    window.addEventListener('gatan:erp-offline-synced', onSynced);
    return () => {
      window.removeEventListener('gatan:erp-offline-synced', onSynced);
      unsub();
      stopAuto();
    };
  }, [feedback]);

  const shouldRender = !snap.isOnline || snap.pendingCount > 0 || snap.failedCount > 0;
  if (!shouldRender && !showModal) return null;

  const handleManualSync = async () => {
    const res = await flushOfflineErpQueue();
    if (res.syncedCount === 0 && res.remainingCount > 0) {
      feedback.info('همچنان ارتباط با سرور برقرار نشده یا اسناد در انتظار بررسی هستند.');
    }
  };

  return (
    <>
      {shouldRender && (
        <div
          className={`mb-3 rounded-2xl border px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
            !snap.isOnline
              ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-300 dark:border-amber-500/40 text-amber-900 dark:text-amber-200'
              : snap.failedCount > 0
                ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-300 dark:border-rose-500/40 text-rose-900 dark:text-rose-200'
                : 'bg-indigo-50 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40 text-indigo-900 dark:text-indigo-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {!snap.isOnline ? (
              <CloudOff className="w-4 h-4 shrink-0" />
            ) : snap.failedCount > 0 ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <RefreshCw className={`w-4 h-4 shrink-0 ${snap.isSyncing ? 'animate-spin' : ''}`} />
            )}
            <div className="font-bold">
              {!snap.isOnline
                ? 'حالت آفلاین فعال است — عملیات ERP متوقف نمی‌شود و با شماره موقت محلی ذخیره می‌گردد.'
                : snap.isSyncing
                  ? 'در حال ارسال اسناد آفلاین به سرور و دریافت شماره‌های رسمی یکتا...'
                  : 'اسناد ثبت‌شده در حالت آفلاین آماده همگام‌سازی با سرور هستند.'}
              {(snap.pendingCount > 0 || snap.failedCount > 0) && (
                <span className="mr-2 font-normal opacity-90">
                  ({toPersianDigits(snap.pendingCount)} در صف انتظار
                  {snap.failedCount > 0 ? ` • ${toPersianDigits(snap.failedCount)} نیازمند بررسی` : ''})
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <ErpButton size="sm" variant="secondary" onClick={() => setShowModal(true)}>
              <ListChecks className="w-3.5 h-3.5" />
              مشاهده صف
            </ErpButton>
            {snap.isOnline && (snap.pendingCount > 0 || snap.failedCount > 0) && (
              <ErpButton
                size="sm"
                variant="primary"
                disabled={snap.isSyncing}
                onClick={() => void handleManualSync()}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${snap.isSyncing ? 'animate-spin' : ''}`} />
                همگام‌سازی اکنون
              </ErpButton>
            )}
          </div>
        </div>
      )}

      {showModal && (
        <UnifiedModal
          isOpen={true}
          onClose={() => setShowModal(false)}
          title="صف ثبت آفلاین و همگام‌سازی خودکار اسناد ERP"
          size="lg"
        >
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <span>
                در زمان قطعی سرور، اسناد عملیاتی با شناسه موقت (<code className="font-mono">TEMP-...</code>) در حافظه محلی ذخیره می‌شوند و به محض برقراری ارتباط به ترتیب ثبت ارسال شده و شماره یکتای رسمی سرور را دریافت می‌کنند.
              </span>
              <div className="flex items-center gap-1.5">
                {snap.failedCount > 0 && (
                  <ErpButton size="sm" variant="secondary" onClick={() => void retryFailedOfflineOps()}>
                    <RotateCcw className="w-3.5 h-3.5" />
                    تلاش مجدد خطاها
                  </ErpButton>
                )}
                <ErpButton
                  size="sm"
                  variant="primary"
                  disabled={!snap.isOnline || snap.isSyncing || snap.pendingCount === 0}
                  onClick={() => void handleManualSync()}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${snap.isSyncing ? 'animate-spin' : ''}`} />
                  ارسال صف به سرور
                </ErpButton>
              </div>
            </div>

            {snap.operations.length === 0 ? (
              <div className="p-6 text-center text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 rounded-xl flex items-center justify-center gap-2 font-bold">
                <CheckCircle2 className="w-4 h-4" />
                صف آفلاین خالی است و تمامی اسناد با سرور همگام‌سازی شده‌اند.
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-64 overflow-y-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 sticky top-0">
                    <tr>
                      <th className="py-2 px-3">شماره موقت</th>
                      <th className="py-2 px-3">نوع سند</th>
                      <th className="py-2 px-3">وضعیت</th>
                      <th className="py-2 px-3">خطا / توضیح</th>
                      <th className="py-2 px-2 text-center">حذف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {snap.operations.map((op) => (
                      <tr key={op.id}>
                        <td className="py-2 px-3 font-mono font-bold text-indigo-700 dark:text-indigo-300">
                          {op.tempDocNo}
                        </td>
                        <td className="py-2 px-3 font-bold">{op.docTypeLabel}</td>
                        <td className="py-2 px-3">
                          {op.status === 'failed' ? (
                            <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 font-bold">
                              خطای اعتبارسنجی
                            </span>
                          ) : op.status === 'syncing' ? (
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-700 font-bold">
                              در حال ارسال
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">
                              در صف انتظار
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-slate-500 max-w-xs truncate" title={op.lastError || ''}>
                          {op.lastError || 'در انتظار اتصال به سرور'}
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => void removeOfflineErpOp(op.id)}
                            title="حذف این مورد از صف آفلاین"
                            className="p-1 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {snap.recentMappings.length > 0 && (
              <div className="space-y-2">
                <h4 className="font-bold text-slate-700 dark:text-slate-200">
                  تاریخچه تبدیل شماره‌های موقت به شماره‌های رسمی سرور
                </h4>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-40 overflow-y-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 sticky top-0">
                      <tr>
                        <th className="py-1.5 px-3">نوع سند</th>
                        <th className="py-1.5 px-3">شماره موقت محلی</th>
                        <th className="py-1.5 px-3">شماره یکتای رسمی سرور</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {snap.recentMappings.slice(0, 12).map((m, idx) => (
                        <tr key={`${m.tempDocNo}-${idx}`}>
                          <td className="py-1.5 px-3">{m.docTypeLabel}</td>
                          <td className="py-1.5 px-3 font-mono text-slate-500">{m.tempDocNo}</td>
                          <td className="py-1.5 px-3 font-mono font-bold text-emerald-700 dark:text-emerald-400">
                            {m.officialDocNo}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </UnifiedModal>
      )}
    </>
  );
};
