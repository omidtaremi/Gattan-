/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configuration & manual trigger card for automatic, formula-safe
 * Sepidar POS -> Operational ERP synchronization.
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG,
  SEPIDAR_ENTITY_LABELS_FA,
  type SepidarAutoSyncConfig,
  type SepidarAutoSyncRunResult,
} from '../../shared/sepidarPos';
import {
  getSepidarAutoSyncConfigApi,
  getSepidarAutoSyncStatusApi,
  pollSepidarAutoSyncJobApi,
  runSepidarAutoSyncApi,
  saveSepidarAutoSyncConfigApi,
} from '../../services/sepidarPosService';
import { ErpButton, StatusText } from '../ui/UnifiedErpUi';

interface Props {
  branchId: string;
  isAdmin: boolean;
  onSyncCompleted?: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

const STAT_KEYS = [
  'item',
  'party',
  'bank_account',
  'pos',
  'cash',
  'sale_invoice',
  'receipt',
  'payment',
  'purchase_invoice',
  'offsetting',
] as const;

export const SepidarAutoSyncSettingsCard: React.FC<Props> = ({
  branchId,
  isAdmin,
  onSyncCompleted,
  onNotify,
}) => {
  const [config, setConfig] = useState<SepidarAutoSyncConfig>(DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string>('');
  const [lastResult, setLastResult] = useState<SepidarAutoSyncRunResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      getSepidarAutoSyncConfigApi(branchId),
      getSepidarAutoSyncStatusApi(branchId).catch(() => null),
    ])
      .then(([cfgRes, statusRes]) => {
        if (!active) return;
        setConfig({ ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG, ...(cfgRes.config || {}) });
        const job = statusRes?.job;
        if (job?.status === 'completed' && job.result) {
          setLastResult(job.result);
        } else if (job?.status === 'running') {
          setRunning(true);
          setProgressLabel(job.progressLabel || 'همگام‌سازی خودکار در حال اجراست...');
          void pollSepidarAutoSyncJobApi(branchId, {
            onProgress: (label) => {
              if (active) setProgressLabel(label);
            },
          })
            .then(async (pollRes) => {
              if (!active) return;
              setLastResult(pollRes.result);
              onNotify(pollRes.result.message || 'همگام‌سازی خودکار سپیدار انجام شد.', 'success');
              if (onSyncCompleted) await onSyncCompleted();
            })
            .catch((pollErr: any) => {
              if (active) onNotify(pollErr?.message || 'خطا در اجرای همگام‌سازی خودکار سپیدار', 'error');
            })
            .finally(() => {
              if (active) {
                setRunning(false);
                setProgressLabel('');
              }
            });
        }
      })
      .catch((err: any) => {
        if (!active) return;
        setLoadError(err?.message || 'خطا در دریافت تنظیمات همگام‌سازی خودکار');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [branchId]);

  const toggleField = (key: keyof SepidarAutoSyncConfig) => {
    if (!isAdmin) return;
    setConfig((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSave = async () => {
    if (!isAdmin) return;
    setSaving(true);
    try {
      const res = await saveSepidarAutoSyncConfigApi(config, branchId);
      setConfig({ ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG, ...(res.config || {}) });
      onNotify('تنظیمات همگام‌سازی خودکار سپیدار با موفقیت ذخیره شد.', 'success');
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ذخیره تنظیمات همگام‌سازی خودکار', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async (fullResync = false) => {
    if (!isAdmin) return;
    setRunning(true);
    setProgressLabel(
      fullResync
        ? 'در حال شروع بازهمگام‌سازی کامل دوره فعال...'
        : 'در حال شروع همگام‌سازی رکوردهای جدید و تغییریافته...'
    );
    try {
      const res = await runSepidarAutoSyncApi(branchId, {
        fullResync,
        onProgress: (label) => setProgressLabel(label),
      });
      setLastResult(res.result);
      onNotify(res.result.message || 'همگام‌سازی خودکار سپیدار انجام شد.', 'success');
      if (onSyncCompleted) {
        await onSyncCompleted();
      }
    } catch (err: any) {
      onNotify(err?.message || 'خطا در اجرای همگام‌سازی خودکار سپیدار', 'error');
    } finally {
      setRunning(false);
      setProgressLabel('');
    }
  };

  const toggleRows: Array<{
    key: keyof SepidarAutoSyncConfig;
    label: string;
    hint: string;
    group: 'master' | 'docs' | 'guards';
  }> = [
    {
      key: 'syncProducts',
      label: 'انتقال و تطبیق خودکار کالاها (محافظت کامل از فرمولاسیون)',
      hint: 'تطبیق کدهای دارای صفر پیشوند (مانند 0102 با 102) بدون تغییر accountId، واحد، نوع تأمین و فرمولاسیون.',
      group: 'master',
    },
    {
      key: 'updateExistingProductPrices',
      label: 'به‌روزرسانی خودکار قیمت فروش کالاهای متصل‌شده',
      hint: 'تغییرات قیمت فروش در سپیدار به صورت خودکار روی کالای ERP اعمال می‌شود.',
      group: 'master',
    },
    {
      key: 'updateExistingProductTitles',
      label: 'به‌روزرسانی عنوان کالاهای متصل‌شده از سپیدار',
      hint: 'در صورت غیرفعال بودن، نام فعلی کالا در ERP حفظ می‌شود.',
      group: 'master',
    },
    {
      key: 'syncCustomers',
      label: 'انتقال و به‌روزرسانی مشتریان و تأمین‌کنندگان',
      hint: 'به‌روزرسانی اطلاعات تماس، کد و وضعیت فعال مشتریان سپیدار.',
      group: 'master',
    },
    {
      key: 'onlyActiveOrNonZeroBalanceCustomers',
      label: 'فیلتر مشتریان غیرفعال (فقط مشتریان دارای مانده یا گردش در دوره)',
      hint: 'مشتریان با مانده صفر و بدون گردش در Staging می‌مانند و با اولین فاکتور/دریافت به‌صورت خودکار وارد می‌شوند.',
      group: 'guards',
    },
    {
      key: 'syncTreasuryMasters',
      label: 'انتقال خودکار صندوق‌ها، حساب‌های بانکی و دستگاه‌های کارت‌خوان (POS)',
      hint: 'ایجاد و به‌روزرسانی صندوق‌ها، بانک‌ها و کارت‌خوان‌های سپیدار با برچسب «سپیدار».',
      group: 'master',
    },
    {
      key: 'syncSaleInvoices',
      label: 'انتقال خودکار فاکتورها و برگشت از فروش به ماژول فروش',
      hint: 'به‌روزرسانی تراکنش‌های فروش و آمار ماهانه فروش کالاها (با پشتیبانی از ابطال و ویرایش بعدی).',
      group: 'docs',
    },
    {
      key: 'syncReceipts',
      label: 'انتقال خودکار دریافت‌های صندوق (چندکاناله ترکیبی: نقد + پوز + کارت‌به‌کارت)',
      hint: 'هر برگه دریافت سپیدار به‌صورت یکپارچه (1 به 1) با تفکیک ردیف‌های پرداخت ثبت می‌شود.',
      group: 'docs',
    },
    {
      key: 'syncPayments',
      label: 'انتقال خودکار پرداخت‌های خزانه‌داری',
      hint: 'ثبت برگه‌های پرداخت سپیدار در ماژول خزانه‌داری بدون صدور سند حسابداری خودکار.',
      group: 'docs',
    },
    {
      key: 'syncPurchaseInvoices',
      label: 'انتقال خودکار فاکتورهای خرید به تدارکات',
      hint: 'ثبت فاکتورهای خرید سپیدار صرفاً در ماژول تدارکات (بدون ایجاد حواله یا رسید انبار).',
      group: 'docs',
    },
    {
      key: 'syncOffsettings',
      label: 'انتقال خودکار تهاترهای طرف‌حساب',
      hint: 'ثبت اسناد تهاتر سپیدار در بخش تسویه و تهاتر خزانه‌داری.',
      group: 'docs',
    },
    {
      key: 'skipMonthsWithExistingNonSepidarSales',
      label: 'جلوگیری از دوباره‌شماری ماه‌های دارای فروش اکسل قبلی',
      hint: 'اگر در ماهی قبلاً فروش غیرسپیداری (اکسل) ثبت شده باشد، فروش سپیدار آن ماه روی آمار تکراری اضافه نمی‌شود.',
      group: 'guards',
    },
  ];

  return (
    <div className="rounded-2xl border border-cyan-200 dark:border-cyan-500/30 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
            <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
              همگام‌سازی خودکار با ماژول‌های عملیاتی ERP (بدون نیاز به تأیید دستی)
            </h3>
            <StatusText tone={config.enabled ? 'success' : 'neutral'}>
              {config.enabled ? 'خودکار: فعال' : 'خودکار: غیرفعال'}
            </StatusText>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            اطلاعات دریافت‌شده از سرویس ویندوزی سپیدار پس از ورود، به‌صورت خودکار و ایمن در ماژول‌های فروش، مشتریان،
            خزانه‌داری و تدارکات ERP با برچسب <strong className="text-cyan-700 dark:text-cyan-300">«سپیدار»</strong> ثبت و
            به‌روزرسانی می‌شوند.
          </p>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loading || saving}
              onClick={() => toggleField('enabled')}
              className={`h-9 px-3.5 rounded-xl text-xs font-black border transition-colors cursor-pointer ${
                config.enabled
                  ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {config.enabled ? 'همگام‌سازی خودکار فعال است' : 'فعال‌سازی همگام‌سازی خودکار'}
            </button>
            <ErpButton
              size="sm"
              variant="primary"
              disabled={loading || saving}
              icon={saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              onClick={handleSave}
            >
              ذخیره تنظیمات
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loading || running}
              icon={running ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              onClick={() => handleRunNow(false)}
            >
              همگام‌سازی جدیدها و تغییرات
            </ErpButton>
            <ErpButton
              size="sm"
              variant="ghost"
              disabled={loading || running}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />}
              onClick={() => handleRunNow(true)}
            >
              بازهمگام‌سازی کامل دوره فعال
            </ErpButton>
          </div>
        )}
      </div>

      {/* Hard Safety Guarantees Banner */}
      <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-500/25 bg-emerald-50/70 dark:bg-emerald-950/20 px-3.5 py-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-emerald-900 dark:text-emerald-200">
        <span className="inline-flex items-center gap-1.5 font-bold">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          تضمین‌های ایمنی فعال:
        </span>
        <span>• بدون ایجاد هیچ حرکت انباری (StockMovement)</span>
        <span>• بدون صدور خودکار سند حسابداری (Voucher)</span>
        <span>• حفظ کامل فرمولاسیون و کدهای حسابداری موجود</span>
        <span>• درج برچسب «سپیدار» روی تمام رکوردها</span>
        <span>• عدم انتشار خودکار در فروشگاه آنلاین</span>
      </div>

      {running && progressLabel && (
        <div className="rounded-xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/30 p-3 text-xs text-cyan-800 dark:text-cyan-200 flex items-center gap-2 font-bold">
          <RefreshCw className="w-4 h-4 shrink-0 animate-spin text-cyan-600 dark:text-cyan-400" />
          <span>{progressLabel}</span>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {loading ? (
        <div className="py-6 text-center text-xs text-slate-500">در حال بارگذاری تنظیمات همگام‌سازی خودکار...</div>
      ) : (
        <div className="space-y-4">
          {/* Start date guard */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                تاریخ شروع انتقال اسناد به ERP (اختیاری)
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                اسناد قبل از این تاریخ منتقل نمی‌شوند (مثلاً برای شروع تمیز از ابتدای سال یا ماه: <code className="font-mono">1405/01/01</code>). در صورت خالی بودن، تمام اسناد دوره فعال منتقل می‌شوند.
              </div>
            </div>
            <input
              type="text"
              dir="ltr"
              disabled={!isAdmin}
              placeholder="1405/01/01"
              value={config.autoSyncStartDate || ''}
              onChange={(e) => setConfig((prev) => ({ ...prev, autoSyncStartDate: e.target.value || null }))}
              className="w-full sm:w-44 h-9 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left text-slate-900 dark:text-slate-100 disabled:opacity-60"
            />
          </div>

          {/* Entity & Safety toggles grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {toggleRows.map((row) => {
              const checked = Boolean(config[row.key]);
              return (
                <label
                  key={String(row.key)}
                  className={`flex items-start gap-2.5 p-3 rounded-xl border transition-colors ${
                    isAdmin ? 'cursor-pointer' : 'cursor-default opacity-80'
                  } ${
                    checked
                      ? 'border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/40 dark:bg-cyan-950/15'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isAdmin}
                    checked={checked}
                    onChange={() => toggleField(row.key)}
                    className="mt-0.5 w-4 h-4 rounded accent-cyan-600 cursor-pointer shrink-0"
                  />
                  <span className="space-y-0.5 min-w-0">
                    <span className="block text-xs font-bold text-slate-800 dark:text-slate-100">{row.label}</span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {row.hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Last manual run summary */}
      {lastResult && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-black text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{lastResult.message}</span>
            </div>
            <span className="text-[11px] text-slate-500">
              دوره فعال: <strong>{lastResult.activePeriodName || lastResult.activePeriodId}</strong>
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
            {STAT_KEYS.map((k) => {
              const s = lastResult.stats[k];
              if (!s) return null;
              const sum = s.created + s.linked + s.updated + s.cancelled + s.needsReview;
              return (
                <div
                  key={k}
                  className="p-2 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-0.5"
                >
                  <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300 truncate">
                    {SEPIDAR_ENTITY_LABELS_FA[k]}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-2 gap-y-0.5">
                    {s.created > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{s.created} جدید</span>}
                    {s.linked > 0 && <span className="text-cyan-600 dark:text-cyan-400">{s.linked} اتصال</span>}
                    {s.updated > 0 && <span className="text-blue-600 dark:text-blue-400">{s.updated} ویرایش</span>}
                    {s.cancelled > 0 && <span className="text-rose-600 dark:text-rose-400">{s.cancelled} ابطال</span>}
                    {s.needsReview > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">{s.needsReview} نیازمند بررسی</span>
                    )}
                    {sum === 0 && <span>بدون تغییر ({s.skipped} ردشده)</span>}
                  </div>
                </div>
              );
            })}
          </div>

          {lastResult.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/20 p-2.5 text-[11px] text-amber-800 dark:text-amber-300 space-y-1">
              {lastResult.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
