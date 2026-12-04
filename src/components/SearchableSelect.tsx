/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, ChevronDown, Check, X } from 'lucide-react';
import { matchPersianString, toPersianDigits } from '../utils/persianUtils';

export interface SearchableSelectOption {
  value: string;
  label: string;
  searchText?: string;
}

interface SearchableSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  variant?: 'light' | 'dark';
  className?: string;
  disabled?: boolean;
  usePortal?: boolean;
}

interface PortalCoords {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

export default function SearchableSelect({
  id,
  value,
  onChange,
  options,
  placeholder = 'انتخاب کنید...',
  searchPlaceholder = 'جستجو در بین گزینه‌ها...',
  emptyText = 'موردی یافت نشد.',
  variant = 'light',
  className = '',
  disabled = false,
  usePortal = false,
}: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [portalCoords, setPortalCoords] = useState<PortalCoords | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isDark = variant === 'dark';

  // Deduplicate options by value to prevent duplicate UI elements
  const uniqueOptions = React.useMemo(() => {
    const seen = new Set<string>();
    return options.filter((opt) => {
      if (!opt || opt.value === undefined || opt.value === null) return false;
      const key = String(opt.value);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [options]);

  // Find currently selected option
  const selectedOption = uniqueOptions.find((opt) => opt.value === value);

  // Filter options based on query (full Persian/Arabic/digit/ZWNJ/multi-word normalization)
  const filteredOptions = React.useMemo(() => {
    if (!searchQuery.trim()) return uniqueOptions;
    return uniqueOptions.filter(
      (opt) =>
        matchPersianString(opt.label, searchQuery) ||
        (opt.searchText ? matchPersianString(opt.searchText, searchQuery) : false)
    );
  }, [uniqueOptions, searchQuery]);

  useEffect(() => {
    setActiveIndex(0);
  }, [searchQuery, isOpen]);

  useEffect(() => {
    if (isOpen) {
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 10);
    }
  }, [isOpen]);

  const updatePortalPosition = useCallback(() => {
    if (!usePortal || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const width = Math.min(Math.max(rect.width, 260), viewportW - 16);
    let left = rect.right - width;
    left = Math.max(8, Math.min(left, viewportW - width - 8));

    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const preferredHeight = 296;

    if (spaceBelow < 180 && spaceAbove > spaceBelow) {
      setPortalCoords({
        bottom: viewportH - rect.top + 4,
        left,
        width,
        maxHeight: Math.min(preferredHeight, Math.max(140, spaceAbove)),
      });
    } else {
      setPortalCoords({
        top: rect.bottom + 4,
        left,
        width,
        maxHeight: Math.min(preferredHeight, Math.max(140, spaceBelow)),
      });
    }
  }, [usePortal]);

  useEffect(() => {
    if (!isOpen || !usePortal) return;
    updatePortalPosition();
    window.addEventListener('resize', updatePortalPosition);
    window.addEventListener('scroll', updatePortalPosition, true);
    return () => {
      window.removeEventListener('resize', updatePortalPosition);
      window.removeEventListener('scroll', updatePortalPosition, true);
    };
  }, [isOpen, usePortal, updatePortalPosition]);

  // Handle click outside to close the dropdown (supports both inline and portal dropdowns)
  useEffect(() => {
    if (!isOpen) return;
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      const inContainer = containerRef.current?.contains(target);
      const inDropdown = dropdownRef.current?.contains(target);
      if (!inContainer && !inDropdown) {
        setIsOpen(false);
        setSearchQuery('');
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleSelect = (val: string) => {
    onChange(val);
    setIsOpen(false);
    setSearchQuery('');
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      setSearchQuery('');
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filteredOptions.length > 0 ? (prev + 1) % filteredOptions.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        filteredOptions.length > 0 ? (prev - 1 + filteredOptions.length) % filteredOptions.length : 0
      );
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[activeIndex] || filteredOptions[0];
      if (target) handleSelect(target.value);
    }
  };

  const dropdownContent = isOpen ? (
    <div
      ref={dropdownRef}
      dir="rtl"
      lang="fa"
      style={
        usePortal && portalCoords
          ? {
              position: 'fixed',
              top: portalCoords.top,
              bottom: portalCoords.bottom,
              left: portalCoords.left,
              width: portalCoords.width,
              maxHeight: portalCoords.maxHeight,
              zIndex: 9999,
            }
          : undefined
      }
      className={`${
        usePortal ? 'fixed' : 'absolute z-50 mt-1 w-full min-w-[220px] max-h-72'
      } rounded-xl shadow-2xl overflow-hidden animate-fade-in flex flex-col text-right ${
        isDark
          ? 'bg-slate-900 border border-slate-700'
          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
      }`}
    >
      {/* Search box */}
      <div
        className={`p-2 border-b flex items-center gap-2 shrink-0 ${
          isDark
            ? 'border-slate-800 bg-slate-950'
            : 'border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950'
        }`}
      >
        <Search className="h-3.5 w-3.5 flex-shrink-0 text-slate-400" />
        <input
          ref={searchInputRef}
          type="text"
          dir="rtl"
          lang="fa"
          placeholder={searchPlaceholder}
          className={`w-full bg-transparent border-none text-xs outline-none py-1 focus:ring-0 font-sans text-right ${
            isDark
              ? 'text-slate-100 placeholder-slate-500'
              : 'text-slate-800 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500'
          }`}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              searchInputRef.current?.focus();
            }}
            className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            title="پاک کردن جستجو"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Match count indicator when searching */}
      {searchQuery.trim() !== '' && (
        <div
          className={`px-3 py-1 text-[10px] font-bold border-b ${
            isDark
              ? 'bg-slate-950/60 border-slate-800 text-slate-400'
              : 'bg-slate-50/70 dark:bg-slate-950/60 border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400'
          }`}
        >
          {toPersianDigits(filteredOptions.length)} نتیجه از {toPersianDigits(uniqueOptions.length)} مورد
        </div>
      )}

      {/* List of options */}
      <div
        className={`overflow-y-auto flex-1 py-1 max-h-56 divide-y ${
          isDark
            ? 'divide-slate-800/60'
            : 'divide-slate-50 dark:divide-slate-800/60'
        }`}
      >
        {filteredOptions.length > 0 ? (
          filteredOptions.map((opt, optIdx) => {
            const isSelected = opt.value === value;
            const isHighlighted = optIdx === activeIndex;
            return (
              <button
                key={`${opt.value}-${optIdx}`}
                type="button"
                onMouseEnter={() => setActiveIndex(optIdx)}
                onClick={() => handleSelect(opt.value)}
                className={`w-full text-right px-3.5 py-2.5 text-xs font-sans flex items-center justify-between gap-2 transition-all cursor-pointer ${
                  isDark
                    ? isSelected
                      ? 'bg-rose-500/20 text-rose-200 font-black'
                      : isHighlighted
                        ? 'bg-slate-800 text-white font-bold'
                        : 'text-slate-200 hover:bg-slate-800 hover:text-white font-bold'
                    : isSelected
                      ? 'bg-rose-50 dark:bg-rose-500/20 text-rose-700 dark:text-rose-200 font-black'
                      : isHighlighted
                        ? 'bg-rose-50/60 dark:bg-slate-800 text-rose-950 dark:text-white font-bold'
                        : 'text-slate-900 dark:text-slate-200 hover:bg-rose-50/50 dark:hover:bg-slate-800 hover:text-rose-950 dark:hover:text-white font-bold'
                }`}
              >
                <span className="whitespace-normal break-words leading-relaxed text-right">{opt.label}</span>
                {isSelected && (
                  <Check
                    className={`h-3.5 w-3.5 flex-shrink-0 ${
                      isDark ? 'text-rose-400' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  />
                )}
              </button>
            );
          })
        ) : (
          <div className="px-4 py-4 text-center text-xs font-sans text-slate-400">
            {emptyText}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={`relative inline-block w-full text-right ${className}`} dir="rtl" lang="fa">
      <button
        ref={buttonRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full flex items-center justify-between px-3 py-2 text-xs transition-all font-sans cursor-pointer outline-none ${
          isDark
            ? 'rounded-xl border border-slate-800 bg-slate-950 hover:border-slate-700 text-white font-bold focus:border-rose-600 focus:ring-1 focus:ring-rose-500/30'
            : 'rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-950 dark:text-slate-100 font-bold focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500'
        } ${
          disabled
            ? isDark
              ? 'opacity-50 cursor-not-allowed bg-slate-900'
              : 'opacity-50 cursor-not-allowed bg-slate-50 dark:bg-slate-900'
            : ''
        }`}
      >
        <span className="truncate">
          {selectedOption ? (
            selectedOption.label
          ) : (
            <span className="text-slate-400 font-normal">{placeholder}</span>
          )}
        </span>
        <ChevronDown
          className={`h-4 w-4 flex-shrink-0 mr-2 transition-transform text-slate-400 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {usePortal && typeof document !== 'undefined'
        ? dropdownContent && portalCoords
          ? createPortal(dropdownContent, document.body)
          : null
        : dropdownContent}
    </div>
  );
}
