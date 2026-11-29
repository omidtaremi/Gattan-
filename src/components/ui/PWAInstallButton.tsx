/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  fullWidth = false,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`${
          fullWidth ? 'w-full justify-center' : ''
        } flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-2 text-xs'
        }`}
        title="نصب اپلیکیشن گاتان روی گوشی یا سیستم برای اجرای آفلاین و سریع‌تر"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>نصب اپلیکیشن</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`${
            fullWidth ? 'w-full justify-center' : ''
          } flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-2 text-xs'
          }`}
          title="راهنمای نصب روی آیفون و آیپد"
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0" />
          <span>نصب در آیفون</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
            dir="rtl"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-5 shadow-2xl space-y-3 text-right">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2.5">
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-emerald-500" />
                  نصب سامانه گاتان روی آیفون / آیپد
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="space-y-2 text-xs text-slate-700 dark:text-zinc-300 leading-relaxed list-decimal list-inside">
                <li>
                  در مرورگر Safari دکمه <strong className="text-slate-900 dark:text-white">Share</strong> (مربع با فلش رو به بالا) را لمس کنید.
                </li>
                <li>
                  به پایین اسکرول کرده و گزینه <strong className="text-slate-900 dark:text-white">Add to Home Screen</strong> را انتخاب نمایید.
                </li>
                <li>
                  دکمه <strong className="text-emerald-600 dark:text-emerald-400">Add</strong> را بزنید تا اپ گاتان با قابلیت کار آفلاین به صفحه اصلی اضافه شود.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 py-2 text-xs font-bold text-white cursor-pointer transition-colors"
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
