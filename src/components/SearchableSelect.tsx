/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable RTL Persian Searchable Combobox for ERP dropdowns (Inventory, Sales, Payroll, Saman, Sepidar).
 * Normalizes Persian/Arabic letters (ي/ی, ك/ک, آ/ا, ة/ه), Persian/Arabic digits, and ZWNJ.
 * Supports optional React Portal rendering (`usePortal`) and `variant="dark" | "light" | "default"`.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { matchPersianString, normalizePersianString } from '../utils/persianUtils';

export interface SearchableSelectOption {
  value: string;
  label: string;
  subLabel?: string;
  searchText?: string;
  disabled?: boolean;
  group?: string;
}

export interface SearchableSelectProps {
  id?: string;
  options: SearchableSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  variant?: 'default' | 'light' | 'dark';
  usePortal?: boolean;
}

export function normalizePersianQuery(input: string): string {
  return normalizePersianString(input);
}

export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  id,
  options,
  value,
  onChange,
  placeholder = 'انتخاب کنید...',
  searchPlaceholder = 'جستجوی فارسی نام یا کد حسابداری...',
  emptyText = 'موردی با این جستجو یافت نشد.',
  disabled = false,
  className = '',
  variant = 'default',
  usePortal = true,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const HIDDEN_PORTAL_STYLE: React.CSSProperties = {
    position: 'fixed',
    top: -9999,
    left: -9999,
    visibility: 'hidden',
    zIndex: 9999,
  };
  const [portalStyle, setPortalStyle] = useState<React.CSSProperties>(HIDDEN_PORTAL_STYLE);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = normalizePersianString(query);
    if (!q) return options;
    return options.filter((opt) =>
      matchPersianString(
        `${opt.label} ${opt.subLabel || ''} ${opt.searchText || ''} ${opt.value}`,
        q
      )
    );
  }, [options, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const listEl = listRef.current;
    const activeEl = listEl.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`
    );
    if (!activeEl) return;
    const itemTop = activeEl.offsetTop;
    const itemBottom = itemTop + activeEl.offsetHeight;
    if (itemTop < listEl.scrollTop) {
      listEl.scrollTop = itemTop;
    } else if (itemBottom > listEl.scrollTop + listEl.clientHeight) {
      listEl.scrollTop = itemBottom - listEl.clientHeight;
    }
  }, [activeIndex, open, filteredOptions.length]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 10);
    const onOutside = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!dropdownRef.current || !dropdownRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onOutside);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !usePortal || !triggerRef.current) {
      if (!open && usePortal) {
        setPortalStyle({
          position: 'fixed',
          top: -9999,
          left: -9999,
          visibility: 'hidden',
          zIndex: 9999,
        });
      }
      return;
    }
    const updatePosition = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < 240 && rect.top > spaceBelow;
      const margin = 8;
      const maxWidth = Math.max(160, window.innerWidth - margin * 2);
      const desiredWidth = Math.min(Math.max(rect.width, 240), maxWidth);
      const clampedLeft = Math.min(
        Math.max(margin, rect.left),
        Math.max(margin, window.innerWidth - desiredWidth - margin)
      );
      setPortalStyle({
        position: 'fixed',
        left: clampedLeft,
        width: desiredWidth,
        visibility: 'visible',
        zIndex: 9999,
        ...(openUp
          ? { bottom: window.innerHeight - rect.top + 4 }
          : { top: rect.bottom + 4 }),
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, usePortal]);

  const handleSelect = (opt: SearchableSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) =>
        filteredOptions.length > 0 ? Math.min(prev + 1, filteredOptions.length - 1) : 0
      );
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (e.key === 'Enter' && filteredOptions[activeIndex]) {
      e.preventDefault();
      handleSelect(filteredOptions[activeIndex]);
    }
  };

  const isDarkVariant = variant === 'dark';

  const triggerClass = isDarkVariant
    ? 'w-full min-h-[36px] px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-900 text-xs text-right flex items-center justify-between gap-2 transition-colors text-slate-100 hover:border-rose-500 cursor-pointer'
    : 'w-full min-h-[36px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-right flex items-center justify-between gap-2 transition-colors hover:border-rose-400 dark:hover:border-rose-500 cursor-pointer';

  const menuContainerClass = isDarkVariant
    ? 'rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden'
    : 'rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden';

  const dropdownMenu = (
    <div
      ref={dropdownRef}
      style={usePortal ? portalStyle : undefined}
      className={
        usePortal
          ? menuContainerClass
          : `absolute right-0 left-0 mt-1 z-50 ${menuContainerClass}`
      }
      dir="rtl"
    >
      <div
        className={`p-2 border-b ${
          isDarkVariant
            ? 'border-slate-800 bg-slate-950/90'
            : 'border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/80'
        }`}
      >
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={searchPlaceholder}
            className={
              isDarkVariant
                ? 'w-full h-8 pr-8 pl-7 rounded-lg border border-slate-700 bg-slate-900 text-xs text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40'
                : 'w-full h-8 pr-8 pl-7 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-rose-500/40'
            }
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="absolute left-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              aria-label="پاک کردن جستجو"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div ref={listRef} className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
        {filteredOptions.length === 0 ? (
          <div className="px-3 py-5 text-center text-[11px] text-slate-400">
            {emptyText}
          </div>
        ) : (
          filteredOptions.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIndex;
            const prevGroup = idx > 0 ? filteredOptions[idx - 1].group : undefined;
            const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
            return (
              <React.Fragment key={`${opt.value}-${idx}`}>
                {showGroupHeader && (
                  <div
                    className={`px-3 py-1.5 text-[10.5px] font-black select-none sticky top-0 z-10 ${
                      isDarkVariant
                        ? 'bg-slate-950 text-amber-400 border-b border-slate-800'
                        : 'bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-amber-400 border-b border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {opt.group}
                  </div>
                )}
                <button
                  data-option-index={idx}
                  type="button"
                  disabled={opt.disabled}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => handleSelect(opt)}
                  className={`w-full px-3 py-2 text-right flex items-center justify-between gap-2 text-xs transition-colors ${
                    opt.disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  } ${
                  isSelected
                    ? isDarkVariant
                      ? 'bg-rose-950/50 text-rose-300 font-bold'
                      : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold'
                    : isActive
                      ? isDarkVariant
                        ? 'bg-slate-800 text-slate-100'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                      : isDarkVariant
                        ? 'text-slate-200 hover:bg-slate-800/70'
                        : 'text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate">{opt.label}</div>
                  {opt.subLabel && (
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate mt-0.5">
                      {opt.subLabel}
                    </div>
                  )}
                </div>
                {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400" />}
                </button>
              </React.Fragment>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div ref={containerRef} className={`relative ${className}`} dir="rtl">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={`${triggerClass} ${
          disabled ? 'opacity-60 cursor-not-allowed' : ''
        } ${open ? 'ring-2 ring-rose-500/40 border-rose-500' : ''}`}
      >
        <span
          className={`truncate ${
            selectedOption
              ? isDarkVariant
                ? 'text-slate-100 font-bold'
                : 'text-slate-900 dark:text-slate-100 font-bold'
              : 'text-slate-400 dark:text-slate-500'
          }`}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {selectedOption && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              title="پاک کردن انتخاب"
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
                setQuery('');
              }}
              className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-3 h-3" />
            </span>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
              open ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {open && (usePortal && typeof document !== 'undefined' ? createPortal(dropdownMenu, document.body) : dropdownMenu)}
    </div>
  );
};

export default SearchableSelect;
