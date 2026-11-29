/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  variant?: 'erp' | 'editorial';
  label?: string;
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
      <span>اتصال اینترنت قطع شده است — بخش‌های ذخیره‌شده همچنان قابل مشاهده هستند و پس از اتصال مجدد همگام‌سازی می‌شوند.</span>
    </div>
  );
};

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  fullWidth = false,
  variant = 'erp',
  label,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const isEditorial = variant === 'editorial';

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`${fullWidth ? 'w-full justify-center' : ''} flex items-center gap-1.5 font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
          isEditorial
            ? `rounded-full bg-[#24160F] hover:bg-[#3A2418] text-[#FBF7F1] border border-[#3E281C] shadow-xs ${
                compact ? 'px-3 py-1.5 text-[11px] min-h-[34px]' : 'px-3.5 py-2 text-xs'
              }`
            : `rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm ${
                compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-2 text-xs'
              }`
        }`}
        title="نصب اپلیکیشن گاتان روی گوشی یا سیستم برای اجرای سریع‌تر"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{label || 'نصب اپلیکیشن'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`${fullWidth ? 'w-full justify-center' : ''} flex items-center gap-1.5 font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            isEditorial
              ? `rounded-full border border-[#B07A48]/50 bg-[#F4E9DA] text-[#5B3922] hover:bg-[#EBDCBF] ${
                  compact ? 'px-3 py-1.5 text-[11px] min-h-[34px]' : 'px-3.5 py-2 text-xs'
                }`
              : `rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 ${
                  compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-2 text-xs'
                }`
          }`}
          title="راهنمای نصب روی آیفون و آیپد"
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0" />
          <span>{label || 'نصب در آیفون'}</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
            dir="rtl"
          >
            <div
              className={`w-full max-w-sm rounded-2xl p-5 shadow-2xl space-y-3 text-right ${
                isEditorial
                  ? 'bg-[#FCF9F4] border border-[#E5D7C4] text-[#24160F]'
                  : 'bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800'
              }`}
            >
              <div
                className={`flex items-center justify-between pb-2.5 border-b ${
                  isEditorial ? 'border-[#E7D9C6]' : 'border-slate-200 dark:border-zinc-800'
                }`}
              >
                <h3
                  className={`text-sm font-black flex items-center gap-2 ${
                    isEditorial ? 'text-[#24160F]' : 'text-slate-900 dark:text-white'
                  }`}
                >
                  <Smartphone
                    className={`h-4 w-4 ${isEditorial ? 'text-[#9F6836]' : 'text-emerald-500'}`}
                  />
                  نصب اپلیکیشن گاتان روی آیفون / آیپد
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol
                className={`space-y-2 text-xs leading-relaxed list-decimal list-inside ${
                  isEditorial ? 'text-[#5A4435]' : 'text-slate-700 dark:text-zinc-300'
                }`}
              >
                <li>
                  در مرورگر Safari دکمه <strong className="font-bold">Share</strong> (مربع با فلش رو به بالا) را لمس کنید.
                </li>
                <li>
                  به پایین اسکرول کرده و گزینه <strong className="font-bold">Add to Home Screen</strong> را انتخاب نمایید.
                </li>
                <li>
                  دکمه <strong className="font-bold">Add</strong> را بزنید تا اپ گاتان به صفحه اصلی گوشی اضافه شود.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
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
        )}
      </>
    );
  }

  return null;
};
