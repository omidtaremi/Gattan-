/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Unified Multi-Channel Receipt Payment Lines Editor.
 * Default method for new lines is POS (`pos`), freely changeable per row.
 * Supports restricting `allowedMethods` per module (Treasury, Production Orders, Quick POS, etc.).
 */

import React from 'react';
import {
  Banknote,
  CreditCard,
  FileText,
  Landmark,
  Plus,
  Trash2,
  Vault,
} from 'lucide-react';
import type {
  BankAccount,
  CashDrawer,
  PosTerminal,
  TreasuryReceiptPaymentLine,
} from '../../types';
import {
  DEFAULT_RECEIPT_CHANNEL_METHOD,
  createDefaultPaymentLine,
  type TreasuryReceiptChannelMethod,
} from '../../shared/treasuryReceipt';
import {
  formatWithCommas,
  getRelativeJalaliDate,
  parseNumber,
  toPersianDigits,
} from '../../utils/persianUtils';

export interface UnifiedReceiptPaymentLinesEditorProps {
  lines: TreasuryReceiptPaymentLine[];
  onChange: (nextLines: TreasuryReceiptPaymentLine[]) => void;
  allowedMethods?: TreasuryReceiptChannelMethod[];
  defaultMethod?: TreasuryReceiptChannelMethod;
  posTerminals: PosTerminal[];
  bankAccounts: BankAccount[];
  cashDrawers: CashDrawer[];
  defaultDrawerName?: string;
  /** Optional target total (e.g. order/invoice total) to display remaining balance & auto-fill new lines */
  targetAmountRial?: number;
  /** Allow zero-amount first line (e.g. optional prepayment on production orders) */
  allowZeroTotal?: boolean;
  /** Compact spacing for embedded panels (like production order modal) */
  compact?: boolean;
  title?: string;
  subtitle?: string;
}

const METHOD_META: Record<
  TreasuryReceiptChannelMethod,
  { label: string; shortLabel: string; icon: React.ReactNode; activeClass: string }
> = {
  pos: {
    label: 'کارت‌خوان (POS)',
    shortLabel: 'کارت‌خوان',
    icon: <CreditCard className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />,
    activeClass: 'border-cyan-200 dark:border-cyan-500/40 bg-cyan-50 dark:bg-cyan-500/10 text-cyan-700 dark:text-cyan-200',
  },
  cash: {
    label: 'نقدی (صندوق)',
    shortLabel: 'نقدی',
    icon: <Vault className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />,
    activeClass: 'border-amber-200 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-200',
  },
  bank_transfer: {
    label: 'کارت‌به‌کارت / حواله بانکی',
    shortLabel: 'حواله / کارت‌به‌کارت',
    icon: <Landmark className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />,
    activeClass: 'border-emerald-200 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-200',
  },
  cheque: {
    label: 'چک صیادی',
    shortLabel: 'چک',
    icon: <FileText className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />,
    activeClass: 'border-rose-200 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-200',
  },
};

const DEFAULT_ALLOWED_METHODS: TreasuryReceiptChannelMethod[] = ['pos', 'cash', 'bank_transfer', 'cheque'];

export const UnifiedReceiptPaymentLinesEditor: React.FC<UnifiedReceiptPaymentLinesEditorProps> = ({
  lines,
  onChange,
  allowedMethods = DEFAULT_ALLOWED_METHODS,
  defaultMethod = DEFAULT_RECEIPT_CHANNEL_METHOD,
  posTerminals,
  bankAccounts,
  cashDrawers,
  defaultDrawerName = '',
  targetAmountRial,
  allowZeroTotal = false,
  compact = false,
  title = 'ردیف‌های دریافت وجه (تک‌کاناله یا چندکاناله)',
  subtitle = 'پیش‌فرض روی کارت‌خوان است؛ می‌توانید روش هر ردیف را تغییر دهید یا چند کانال پرداخت اضافه کنید.',
}) => {
  const safeAllowed: TreasuryReceiptChannelMethod[] =
    allowedMethods.length > 0 ? allowedMethods : DEFAULT_ALLOWED_METHODS;
  const effectiveDefault: TreasuryReceiptChannelMethod = safeAllowed.includes(defaultMethod)
    ? defaultMethod
    : safeAllowed[0];

  const totalAllocated = lines.reduce((sum, l) => sum + (Math.round(Number(l.amount) || 0)), 0);
  const remainingTarget =
    typeof targetAmountRial === 'number' ? Math.max(0, Math.round(targetAmountRial) - totalAllocated) : undefined;

  const buildDefaults = () => ({
    posTerminals,
    defaultPosTerminalId: posTerminals[0]?.id,
    defaultCashDrawerId: cashDrawers[0]?.id,
    defaultBankAccountId: bankAccounts[0]?.id,
    defaultDrawerName,
    defaultDueDate: getRelativeJalaliDate(30),
  });

  const handleAddLine = (preferredMethod?: TreasuryReceiptChannelMethod) => {
    const usedMethods = new Set(lines.map((l) => l.method));
    const nextMethod =
      preferredMethod && safeAllowed.includes(preferredMethod)
        ? preferredMethod
        : safeAllowed.find((m) => !usedMethods.has(m)) || effectiveDefault;

    const newLine = createDefaultPaymentLine(
      {
        method: nextMethod,
        amount: remainingTarget && remainingTarget > 0 ? remainingTarget : 0,
      },
      buildDefaults()
    );
    onChange([...lines, newLine]);
  };

  const handleRemoveLine = (index: number) => {
    if (lines.length <= 1) {
      if (allowZeroTotal) {
        onChange([createDefaultPaymentLine({ method: effectiveDefault, amount: 0 }, buildDefaults())]);
      }
      return;
    }
    onChange(lines.filter((_, i) => i !== index));
  };

  const updateLine = (index: number, updater: (cur: TreasuryReceiptPaymentLine) => TreasuryReceiptPaymentLine) => {
    onChange(lines.map((ln, i) => (i === index ? updater(ln) : ln)));
  };

  const handleMethodChange = (index: number, nextMethod: TreasuryReceiptChannelMethod) => {
    updateLine(index, (cur) => {
      const fresh = createDefaultPaymentLine(
        {
          id: cur.id,
          method: nextMethod,
          amount: cur.amount,
          description: cur.description,
        },
        buildDefaults()
      );
      return fresh;
    });
  };

  return (
    <div
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 ${
        compact ? 'p-3.5 space-y-3' : 'p-4 space-y-3.5'
      }`}
    >
      {/* Header & Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
            <Banknote className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{title}</span>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono">
              {toPersianDigits(lines.length)} ردیف
            </span>
          </div>
          {subtitle && <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] flex items-center gap-1.5">
            <span className="text-slate-600 dark:text-slate-400">جمع دریافتی:</span>
            <strong className="font-mono font-black text-emerald-700 dark:text-emerald-400 text-xs">
              {toPersianDigits(formatWithCommas(totalAllocated))} ریال
            </strong>
          </div>
          <button
            type="button"
            onClick={() => handleAddLine()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-500/15 dark:hover:bg-cyan-500/25 border border-cyan-200 dark:border-cyan-500/35 text-cyan-700 dark:text-cyan-300 text-[11px] font-bold transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>افزودن ردیف پرداخت</span>
          </button>
        </div>
      </div>

      {/* Payment Lines */}
      <div className="space-y-2.5">
        {lines.map((line, idx) => {
          const meta = METHOD_META[line.method] || METHOD_META.pos;
          return (
            <div
              key={line.id || idx}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5 shadow-xs dark:shadow-none"
            >
              {/* Primary Row: Row #, Method, Amount, Delete */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                <div className="md:col-span-4 space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1">
                      {meta.icon}
                      <span>روش پرداخت (ردیف {toPersianDigits(idx + 1)})</span>
                    </span>
                  </label>
                  <select
                    value={line.method}
                    onChange={(e) => handleMethodChange(idx, e.target.value as TreasuryReceiptChannelMethod)}
                    className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 focus:border-cyan-500 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white font-bold outline-none transition-colors"
                  >
                    {safeAllowed.map((m) => (
                      <option key={m} value={m}>
                        {METHOD_META[m].label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-4 space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400 flex items-center justify-between">
                    <span>مبلغ این ردیف (ریال)</span>
                    {remainingTarget !== undefined && remainingTarget > 0 && line.amount === 0 && (
                      <button
                        type="button"
                        onClick={() => updateLine(idx, (cur) => ({ ...cur, amount: remainingTarget }))}
                        className="text-[10px] text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer font-bold"
                      >
                        تکمیل مانده ({toPersianDigits(formatWithCommas(remainingTarget))})
                      </button>
                    )}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={line.amount > 0 ? formatWithCommas(line.amount) : ''}
                    placeholder="0"
                    onChange={(e) =>
                      updateLine(idx, (cur) => ({
                        ...cur,
                        amount: Math.max(0, Math.round(parseNumber(e.target.value) || 0)),
                      }))
                    }
                    className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs font-mono font-black text-emerald-700 dark:text-emerald-400 text-left outline-none transition-colors"
                  />
                </div>

                {/* Channel-specific primary selector */}
                <div className="md:col-span-3 space-y-1">
                  {line.method === 'pos' && (
                    <>
                      <label className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400 block">دستگاه کارت‌خوان (POS)</label>
                      <select
                        value={line.posTerminalId || ''}
                        onChange={(e) => {
                          const tid = e.target.value;
                          const matchedPos = posTerminals.find((t) => t.id === tid);
                          updateLine(idx, (cur) => ({
                            ...cur,
                            posTerminalId: tid || undefined,
                            bankAccountId: matchedPos?.bankAccountId || cur.bankAccountId,
                          }));
                        }}
                        className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 focus:border-cyan-500 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white outline-none"
                      >
                        <option value="">-- انتخاب کارت‌خوان --</option>
                        {posTerminals.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.pspName} ({toPersianDigits(t.terminalId)})
                          </option>
                        ))}
                      </select>
                    </>
                  )}

                  {line.method === 'cash' && (
                    <>
                      <label className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400 block">صندوق نقدی مقصد</label>
                      <select
                        value={line.cashDrawerId || ''}
                        onChange={(e) =>
                          updateLine(idx, (cur) => ({ ...cur, cashDrawerId: e.target.value || undefined }))
                        }
                        className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 focus:border-amber-500 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white outline-none"
                      >
                        <option value="">-- انتخاب صندوق --</option>
                        {cashDrawers.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.code})
                          </option>
                        ))}
                      </select>
                    </>
                  )}

                  {line.method === 'bank_transfer' && (
                    <>
                      <label className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400 block">حساب بانکی مقصد</label>
                      <select
                        value={line.bankAccountId || ''}
                        onChange={(e) =>
                          updateLine(idx, (cur) => ({ ...cur, bankAccountId: e.target.value || undefined }))
                        }
                        className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 focus:border-emerald-500 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white outline-none"
                      >
                        <option value="">-- انتخاب حساب بانکی --</option>
                        {bankAccounts.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.bankName} - {b.accountNo}
                          </option>
                        ))}
                      </select>
                    </>
                  )}

                  {line.method === 'cheque' && (
                    <>
                      <label className="text-[10.5px] font-bold text-slate-600 dark:text-slate-400 block">بانک صادرکننده چک</label>
                      <input
                        type="text"
                        value={line.chequeDetails?.bankName || ''}
                        placeholder="مثلاً بانک ملت"
                        onChange={(e) =>
                          updateLine(idx, (cur) => ({
                            ...cur,
                            chequeDetails: {
                              chequeNo: cur.chequeDetails?.chequeNo || '',
                              sayadNo: cur.chequeDetails?.sayadNo || '',
                              dueDate: cur.chequeDetails?.dueDate || getRelativeJalaliDate(30),
                              bankName: e.target.value,
                              drawerName: cur.chequeDetails?.drawerName || defaultDrawerName,
                              status: cur.chequeDetails?.status || 'pending',
                            },
                          }))
                        }
                        className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 focus:border-rose-500 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white outline-none"
                      />
                    </>
                  )}
                </div>

                <div className="md:col-span-1 flex justify-end">
                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveLine(idx)}
                      title="حذف ردیف پرداخت"
                      className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 border border-rose-200 dark:border-rose-500/25 text-rose-600 dark:text-rose-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Channel-specific secondary details */}
              {line.method === 'pos' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">شماره پیگیری / ارجاع (RRN)</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={line.posTrackingNo || ''}
                      placeholder="اختیاری"
                      onChange={(e) => updateLine(idx, (cur) => ({ ...cur, posTrackingNo: e.target.value }))}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-900 dark:text-white text-left outline-none focus:border-cyan-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">حساب بانکی واریز پوز</label>
                    <select
                      value={line.bankAccountId || ''}
                      onChange={(e) =>
                        updateLine(idx, (cur) => ({ ...cur, bankAccountId: e.target.value || undefined }))
                      }
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-900 dark:text-white outline-none focus:border-cyan-500"
                    >
                      <option value="">(خودکار از تنظیمات دستگاه پوز)</option>
                      {bankAccounts.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.bankName} - {b.accountNo}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {line.method === 'bank_transfer' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">شماره پیگیری / فیش بانکی</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={line.bankTransferRef || ''}
                      placeholder="شماره ارجاع کارت‌به‌کارت یا پایا/ساتنا"
                      onChange={(e) => updateLine(idx, (cur) => ({ ...cur, bankTransferRef: e.target.value }))}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-900 dark:text-white text-left outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">توضیح ردیف (اختیاری)</label>
                    <input
                      type="text"
                      value={line.description || ''}
                      placeholder="یادداشت کوتاه"
                      onChange={(e) => updateLine(idx, (cur) => ({ ...cur, description: e.target.value }))}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              )}

              {line.method === 'cheque' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">شماره چک</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={line.chequeDetails?.chequeNo || ''}
                      placeholder="شماره برگه چک"
                      onChange={(e) =>
                        updateLine(idx, (cur) => ({
                          ...cur,
                          chequeDetails: {
                            chequeNo: e.target.value,
                            sayadNo: cur.chequeDetails?.sayadNo || '',
                            dueDate: cur.chequeDetails?.dueDate || getRelativeJalaliDate(30),
                            bankName: cur.chequeDetails?.bankName || 'بانک ملت',
                            drawerName: cur.chequeDetails?.drawerName || defaultDrawerName,
                            status: cur.chequeDetails?.status || 'pending',
                          },
                        }))
                      }
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-900 dark:text-white text-left outline-none focus:border-rose-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">شناسه صیادی (۱۶ رقمی)</label>
                    <input
                      type="text"
                      dir="ltr"
                      maxLength={16}
                      value={line.chequeDetails?.sayadNo || ''}
                      placeholder="16 رقم صیادی"
                      onChange={(e) =>
                        updateLine(idx, (cur) => ({
                          ...cur,
                          chequeDetails: {
                            chequeNo: cur.chequeDetails?.chequeNo || '',
                            sayadNo: e.target.value,
                            dueDate: cur.chequeDetails?.dueDate || getRelativeJalaliDate(30),
                            bankName: cur.chequeDetails?.bankName || 'بانک ملت',
                            drawerName: cur.chequeDetails?.drawerName || defaultDrawerName,
                            status: cur.chequeDetails?.status || 'pending',
                          },
                        }))
                      }
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-900 dark:text-white text-left outline-none focus:border-rose-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">تاریخ سررسید (شمسی)</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={line.chequeDetails?.dueDate || ''}
                      placeholder="1405/02/15"
                      onChange={(e) =>
                        updateLine(idx, (cur) => ({
                          ...cur,
                          chequeDetails: {
                            chequeNo: cur.chequeDetails?.chequeNo || '',
                            sayadNo: cur.chequeDetails?.sayadNo || '',
                            dueDate: e.target.value,
                            bankName: cur.chequeDetails?.bankName || 'بانک ملت',
                            drawerName: cur.chequeDetails?.drawerName || defaultDrawerName,
                            status: cur.chequeDetails?.status || 'pending',
                          },
                        }))
                      }
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-900 dark:text-white text-left outline-none focus:border-rose-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-slate-600 dark:text-slate-400 block">صاحب حساب / صادرکننده</label>
                    <input
                      type="text"
                      value={line.chequeDetails?.drawerName || ''}
                      placeholder={defaultDrawerName || 'نام صادرکننده چک'}
                      onChange={(e) =>
                        updateLine(idx, (cur) => ({
                          ...cur,
                          chequeDetails: {
                            chequeNo: cur.chequeDetails?.chequeNo || '',
                            sayadNo: cur.chequeDetails?.sayadNo || '',
                            dueDate: cur.chequeDetails?.dueDate || getRelativeJalaliDate(30),
                            bankName: cur.chequeDetails?.bankName || 'بانک ملت',
                            drawerName: e.target.value,
                            status: cur.chequeDetails?.status || 'pending',
                          },
                        }))
                      }
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-900 dark:text-white outline-none focus:border-rose-500"
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default UnifiedReceiptPaymentLinesEditor;
