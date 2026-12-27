/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  MoreVertical,
  PlusSquare,
  RefreshCw,
  Share,
  ShieldAlert,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  variant?: 'erp' | 'editorial';
  label?: string;
  appName?: string;
}

interface PWAMobileInstallBannerProps {
  variant?: 'erp' | 'editorial';
  appName?: string;
  subtitle?: string;
  storageKey?: string;
}

const DISMISS_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

function isBannerDismissed(key: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

function dismissBanner(key: string) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, String(Date.now()));
  } catch {
    // ignore storage quota errors
  }
}

export const OfflineStatusBanner: React.FC<{ variant?: 'erp' | 'editorial' }> = ({
  variant = 'editorial',
}) => {
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      dir="rtl"
      className={
        variant === 'editorial'
          ? 'w-full bg-[#3A2418] text-[#FAF5EE] px-4 py-2 text-center text-xs font-medium flex items-center justify-center gap-2 border-b border-[#6A452C]'
          : 'w-full bg-amber-600 text-white px-4 py-1.5 text-center text-xs font-bold flex items-center justify-center gap-2'
      }
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>
        اتصال اینترنت قطع شده است — بخش‌های ذخیره‌شده همچنان قابل مشاهده هستند و پس از اتصال مجدد همگام‌سازی می‌شوند.
      </span>
    </div>
  );
};

interface InstallGuideModalProps {
  open: boolean;
  onClose: () => void;
  mode: 'ios' | 'android';
  variant: 'erp' | 'editorial';
  appName: string;
  isIOSSafari: boolean;
  isInAppBrowser: boolean;
  isSecureContext: boolean;
}

const InstallGuideModal: React.FC<InstallGuideModalProps> = ({
  open,
  onClose,
  mode,
  variant,
  appName,
  isIOSSafari,
  isInAppBrowser,
  isSecureContext,
}) => {
  const [copiedUrl, setCopiedUrl] = useState(false);

  if (!open) return null;

  const isEditorial = variant === 'editorial';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // ignore clipboard errors on restricted contexts
    }
  };

  return (
    <div
      className="fixed inset-0 overflow-y-auto z-[90] flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-sm p-0 sm:p-4"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'ios' ? 'راهنمای نصب روی آیفون و آیپد' : 'راهنمای نصب روی گوشی اندروید'}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl space-y-4 text-right ${
          isEditorial
            ? 'bg-[#FCF9F4] border border-[#E5D7C4] text-[#24160F]'
            : 'bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-900 dark:text-zinc-100'
        }`}
      >
        {/* Header */}
        <div
          className={`flex items-center justify-between pb-3 border-b ${
            isEditorial ? 'border-[#E7D9C6]' : 'border-slate-200 dark:border-zinc-800'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={isEditorial ? '/shop-icon-192.png' : '/pwa-192x192.png'}
              alt={appName}
              className="w-10 h-10 rounded-xl shadow-sm shrink-0 border border-black/10"
            />
            <div className="min-w-0">
              <h3 className="text-sm font-black truncate">
                {mode === 'ios' ? `نصب اپلیکیشن ${appName} روی آیفون` : `نصب اپلیکیشن ${appName} روی اندروید`}
              </h3>
              <p
                className={`text-[11px] mt-0.5 ${
                  isEditorial ? 'text-[#7A614E]' : 'text-slate-500 dark:text-zinc-400'
                }`}
              >
                نصب مستقل و تمام‌صفحه به‌صورت اپلیکیشن (بدون نوار مرورگر و بدون آیکون کروم)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="بستن"
            className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* In-app browser notice (Telegram / Instagram / WhatsApp) */}
        {isInAppBrowser && (
          <div className="rounded-xl p-3 bg-amber-500/12 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs leading-relaxed space-y-2">
            <div className="flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <span>
                شما صفحه را درون مرورگر داخلی پیام‌رسان باز کرده‌اید. برای نصب به‌صورت اپلیکیشن مستقل، ابتدا گزینه{' '}
                <strong>{mode === 'ios' ? 'Open in Safari' : 'Open in Chrome'}</strong> را انتخاب کنید یا لینک زیر را در مرورگر اصلی باز نمایید.
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopyUrl}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-[11px] cursor-pointer"
            >
              {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedUrl ? 'لینک کپی شد' : 'کپی لینک برای باز کردن در مرورگر'}</span>
            </button>
          </div>
        )}

        {/* Non-HTTPS notice for Android on local/VPS HTTP */}
        {mode === 'android' && !isSecureContext && (
          <div className="rounded-xl p-3 bg-sky-500/10 border border-sky-500/25 text-sky-900 dark:text-sky-200 text-xs leading-relaxed flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
            <span>
              برای نصب واقعی به‌صورت اپلیکیشن (WebAPK) در اندروید، آدرس سرور باید حتماً با <strong>HTTPS</strong> باز شود؛ روی HTTP مرورگر فقط میانبر کروم می‌سازد.
            </span>
          </div>
        )}

        {/* Step-by-step instructions */}
        {mode === 'ios' ? (
          <div className="space-y-2.5">
            {!isIOSSafari && !isInAppBrowser && (
              <p
                className={`text-xs rounded-xl p-2.5 border ${
                  isEditorial
                    ? 'bg-[#F5EDE1] border-[#E3D1B8] text-[#5A3E2A]'
                    : 'bg-slate-50 dark:bg-zinc-800/70 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300'
                }`}
              >
                در آیفون و آیپد، بهترین تجربه نصب از طریق مرورگر <strong>Safari</strong> انجام می‌شود (در Chrome نسخه جدید iOS نیز دکمه Share در نوار آدرس بالا قرار دارد).
              </p>
            )}

            <ol className="space-y-2.5 text-xs leading-relaxed">
              <li
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border ${
                  isEditorial
                    ? 'bg-[#F7F1E8] border-[#E7D9C6]'
                    : 'bg-slate-50 dark:bg-zinc-800/60 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                <span className="h-6 w-6 rounded-lg bg-emerald-600 text-white font-black flex items-center justify-center shrink-0 text-[11px]">
                  ۱
                </span>
                <div className="flex-1">
                  در نوار پایین مرورگر <strong>Safari</strong>، آیکون{' '}
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 font-bold mx-0.5 align-middle">
                    <Share className="h-3.5 w-3.5" />
                    Share
                  </span>{' '}
                  را لمس کنید.
                </div>
              </li>

              <li
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border ${
                  isEditorial
                    ? 'bg-[#F7F1E8] border-[#E7D9C6]'
                    : 'bg-slate-50 dark:bg-zinc-800/60 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                <span className="h-6 w-6 rounded-lg bg-emerald-600 text-white font-black flex items-center justify-center shrink-0 text-[11px]">
                  ۲
                </span>
                <div className="flex-1">
                  منو را کمی به بالا بکشید و گزینه{' '}
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold mx-0.5 align-middle">
                    <PlusSquare className="h-3.5 w-3.5" />
                    Add to Home Screen
                  </span>{' '}
                  را انتخاب نمایید.
                </div>
              </li>

              <li
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border ${
                  isEditorial
                    ? 'bg-[#F7F1E8] border-[#E7D9C6]'
                    : 'bg-slate-50 dark:bg-zinc-800/60 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                <span className="h-6 w-6 rounded-lg bg-emerald-600 text-white font-black flex items-center justify-center shrink-0 text-[11px]">
                  ۳
                </span>
                <div className="flex-1">
                  در بالای صفحه دکمه <strong>Add</strong> را بزنید تا آیکون <strong>{appName}</strong> به صفحه اصلی آیفون اضافه شود.
                </div>
              </li>
            </ol>
          </div>
        ) : (
          <div className="space-y-2.5">
            <ol className="space-y-2.5 text-xs leading-relaxed">
              <li
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border ${
                  isEditorial
                    ? 'bg-[#F7F1E8] border-[#E7D9C6]'
                    : 'bg-slate-50 dark:bg-zinc-800/60 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                <span className="h-6 w-6 rounded-lg bg-emerald-600 text-white font-black flex items-center justify-center shrink-0 text-[11px]">
                  ۱
                </span>
                <div className="flex-1">
                  در گوشه بالای مرورگر <strong>Chrome</strong> (یا Samsung Internet)، روی منوی سه‌نقطه{' '}
                  <span className="inline-flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-500/15 font-bold mx-0.5 align-middle">
                    <MoreVertical className="h-3.5 w-3.5" />
                  </span>{' '}
                  بزنید.
                </div>
              </li>

              <li
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border ${
                  isEditorial
                    ? 'bg-[#F7F1E8] border-[#E7D9C6]'
                    : 'bg-slate-50 dark:bg-zinc-800/60 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                <span className="h-6 w-6 rounded-lg bg-emerald-600 text-white font-black flex items-center justify-center shrink-0 text-[11px]">
                  ۲
                </span>
                <div className="flex-1">
                  گزینه <strong>Add to Home screen / نصب برنامه</strong> را بزنید و در پنجره بازشده حتماً گزینه{' '}
                  <strong className="text-emerald-600 dark:text-emerald-400">Install (نصب برنامه)</strong> را انتخاب کنید، <strong>نه</strong> «Create shortcut (ایجاد میانبر)».
                </div>
              </li>

              <li
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border ${
                  isEditorial
                    ? 'bg-[#F7F1E8] border-[#E7D9C6]'
                    : 'bg-slate-50 dark:bg-zinc-800/60 border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                <span className="h-6 w-6 rounded-lg bg-emerald-600 text-white font-black flex items-center justify-center shrink-0 text-[11px]">
                  ۳
                </span>
                <div className="flex-1">
                  روی <strong>Install / نصب</strong> بزنید تا بسته اپلیکیشن <strong>{appName}</strong> به‌صورت برنامه مستقل در لیست اپلیکیشن‌های گوشی اندروید نصب شود.
                </div>
              </li>
            </ol>

            {isSecureContext && (
              <div className="rounded-xl p-2.5 bg-emerald-500/10 border border-emerald-500/25 text-[11px] leading-relaxed text-emerald-900 dark:text-emerald-200 space-y-2">
                <p>
                  اگر مرورگر در لحظه اول فقط گزینه «ایجاد میانبر» را نشان داد، یک بار صفحه را بازخوانی کنید (برای ساخت بسته نصبی مستقل اندروید، دسترسی Chrome به سرویس Google Play لازم است).
                </p>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>بارگذاری مجدد برای فعال‌سازی نصب مستقیم</span>
                </button>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className={`w-full rounded-xl py-2.5 text-xs font-bold text-white cursor-pointer transition-colors ${
            isEditorial
              ? 'bg-[#24160F] hover:bg-[#3B251A]'
              : 'bg-emerald-600 hover:bg-emerald-500'
          }`}
        >
          متوجه شدم
        </button>
      </div>
    </div>
  );
};

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  fullWidth = false,
  variant = 'erp',
  label,
  appName,
}) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isIOSSafari,
    isInAppBrowser,
    isSecureContext,
    canShowInstallEntry,
    install,
  } = usePWAInstall();
  const [guideMode, setGuideMode] = useState<'ios' | 'android' | null>(null);

  if (isInstalled || !canShowInstallEntry) {
    return null;
  }

  const isEditorial = variant === 'editorial';
  const resolvedAppName = appName || (isEditorial ? 'فروشگاه گاتان' : 'گاتان ERP');

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    if (isIOS) {
      setGuideMode('ios');
      return;
    }
    if (isAndroid) {
      setGuideMode('android');
    }
  };

  const buttonLabel =
    label ||
    (isInstallable
      ? 'نصب اپلیکیشن'
      : isIOS
        ? compact
          ? 'نصب آیفون'
          : 'نصب روی آیفون'
        : compact
          ? 'نصب اپ'
          : 'نصب روی گوشی');

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`${fullWidth ? 'w-full justify-center' : ''} flex items-center gap-1.5 font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
          isInstallable
            ? isEditorial
              ? `rounded-full bg-[#24160F] hover:bg-[#3A2418] text-[#FBF7F1] border border-[#3E281C] shadow-xs ${
                  compact ? 'px-3 py-1.5 text-[11px] min-h-[34px]' : 'px-3.5 py-2 text-xs'
                }`
              : `rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm ${
                  compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-2 text-xs'
                }`
            : isEditorial
              ? `rounded-full border border-[#B07A48]/50 bg-[#F4E9DA] text-[#5B3922] hover:bg-[#EBDCBF] ${
                  compact ? 'px-3 py-1.5 text-[11px] min-h-[34px]' : 'px-3.5 py-2 text-xs'
                }`
              : `rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 ${
                  compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-2 text-xs'
                }`
        }`}
        title={
          isIOS
            ? `راهنمای نصب ${resolvedAppName} روی آیفون و آیپد`
            : `نصب ${resolvedAppName} روی گوشی موبایل برای دسترسی سریع`
        }
      >
        {isInstallable ? (
          <Download className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Smartphone className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{buttonLabel}</span>
      </button>

      <InstallGuideModal
        open={guideMode !== null}
        onClose={() => setGuideMode(null)}
        mode={guideMode || 'ios'}
        variant={variant}
        appName={resolvedAppName}
        isIOSSafari={isIOSSafari}
        isInAppBrowser={isInAppBrowser}
        isSecureContext={isSecureContext}
      />
    </>
  );
};

export const PWAMobileInstallBanner: React.FC<PWAMobileInstallBannerProps> = ({
  variant = 'erp',
  appName,
  subtitle,
  storageKey = 'gatan_pwa_banner_dismissed_v1',
}) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isMobile,
    isIOSSafari,
    isInAppBrowser,
    isSecureContext,
    install,
  } = usePWAInstall();
  const [dismissed, setDismissed] = useState<boolean>(() => isBannerDismissed(storageKey));
  const [guideMode, setGuideMode] = useState<'ios' | 'android' | null>(null);

  if (isInstalled || dismissed || !isMobile || (!isInstallable && !isIOS && !isAndroid)) {
    return null;
  }

  const isEditorial = variant === 'editorial';
  const resolvedAppName = appName || (isEditorial ? 'فروشگاه آنلاین گاتان' : 'اپلیکیشن گاتان ERP');
  const resolvedSubtitle =
    subtitle ||
    (isInstallable
      ? 'نصب مستقیم روی گوشی اندروید برای دسترسی سریع و تمام‌صفحه'
      : isIOS
        ? 'نصب سریع روی صفحه اصلی آیفون و آیپد'
        : 'افزودن به صفحه اصلی گوشی برای اجرای سریع‌تر');

  const handleAction = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) setDismissed(true);
      return;
    }
    setGuideMode(isIOS ? 'ios' : 'android');
  };

  const handleDismiss = () => {
    dismissBanner(storageKey);
    setDismissed(true);
  };

  return (
    <>
      <div
        dir="rtl"
        className="fixed bottom-0 inset-x-0 z-[55] lg:hidden px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1 pointer-events-none"
      >
        <div
          className={`pointer-events-auto max-w-md mx-auto rounded-2xl p-3 shadow-2xl border flex items-center gap-2.5 ${
            isEditorial
              ? 'bg-[#FCF9F4]/95 backdrop-blur-md border-[#DEC9AE] text-[#24160F]'
              : 'bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border-slate-200 dark:border-zinc-700/80 text-slate-900 dark:text-zinc-100'
          }`}
        >
          <img
            src={isEditorial ? '/shop-icon-192.png' : '/pwa-192x192.png'}
            alt={resolvedAppName}
            className="w-10 h-10 rounded-xl shadow-xs shrink-0 border border-black/10"
          />

          <div className="min-w-0 flex-1">
            <div className="text-xs font-black truncate">{resolvedAppName}</div>
            <div
              className={`text-[10.5px] leading-snug line-clamp-1 mt-0.5 ${
                isEditorial ? 'text-[#7A614E]' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              {resolvedSubtitle}
            </div>
          </div>

          <button
            type="button"
            onClick={handleAction}
            className={`px-3 py-2 rounded-xl text-[11px] font-black text-white shrink-0 flex items-center gap-1 cursor-pointer transition-colors shadow-xs ${
              isEditorial
                ? 'bg-[#24160F] hover:bg-[#3A2418]'
                : 'bg-emerald-600 hover:bg-emerald-500'
            }`}
          >
            {isInstallable ? (
              <>
                <Download className="h-3.5 w-3.5" />
                <span>نصب فوری</span>
              </>
            ) : (
              <>
                <Smartphone className="h-3.5 w-3.5" />
                <span>نصب</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="بستن پیشنهاد نصب"
            className="h-7 w-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <InstallGuideModal
        open={guideMode !== null}
        onClose={() => setGuideMode(null)}
        mode={guideMode || 'ios'}
        variant={variant}
        appName={resolvedAppName}
        isIOSSafari={isIOSSafari}
        isInAppBrowser={isInAppBrowser}
        isSecureContext={isSecureContext}
      />
    </>
  );
};

export const PWAUpdateToast: React.FC = () => {
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(() =>
    Boolean((window as unknown as { __gatanSwUpdateReady?: boolean }).__gatanSwUpdateReady)
  );

  useEffect(() => {
    const onReady = () => setUpdateAvailable(true);
    if ((window as unknown as { __gatanSwUpdateReady?: boolean }).__gatanSwUpdateReady) {
      setUpdateAvailable(true);
    }
    window.addEventListener('gatan-pwa-update-ready', onReady);
    return () => window.removeEventListener('gatan-pwa-update-ready', onReady);
  }, []);

  if (!updateAvailable) return null;

  const handleApplyUpdate = () => {
    const fn = (window as unknown as { __gatanApplySwUpdate?: (reloadPage?: boolean) => Promise<void> })
      .__gatanApplySwUpdate;
    if (typeof fn === 'function') {
      void fn(true);
    } else {
      window.location.reload();
    }
  };

  return (
    <div
      dir="rtl"
      className="fixed bottom-4 left-4 z-[60] max-w-xs rounded-2xl bg-zinc-900/95 text-white border border-emerald-500/40 shadow-2xl p-3 flex items-center gap-2.5 backdrop-blur-md"
    >
      <RefreshCw className="h-4 w-4 text-emerald-400 shrink-0" />
      <span className="text-xs font-bold leading-snug flex-1">نسخه جدید سامانه آماده نصب است</span>
      <button
        type="button"
        onClick={handleApplyUpdate}
        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black cursor-pointer shrink-0"
      >
        به‌روزرسانی
      </button>
      <button
        type="button"
        onClick={() => setUpdateAvailable(false)}
        aria-label="بستن"
        className="text-zinc-400 hover:text-white cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
