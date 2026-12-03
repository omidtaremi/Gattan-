/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, ChevronDown, Check } from 'lucide-react';
import { matchPersianString } from '../utils/persianUtils';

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
  const [portalCoords, setPortalCoords] = useState<PortalCoords | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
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

  // Filter options based on query (handles Persian/Arabic characters gracefully)
  const filteredOptions = React.useMemo(() => {
    if (!searchQuery.trim()) return uniqueOptions;
    return uniqueOptions.filter((opt) =>
      matchPersianString(opt.searchText || opt.label, searchQuery)
    );
  }, [uniqueOptions, searchQuery]);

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
    const preferredHeight = 288;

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

  const dropdownContent = isOpen ? (
    <div
      ref={dropdownRef}
      dir="rtl"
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
        usePortal ? 'fixed' : 'absolute z-50 mt-1 w-full max-h-72'
      } rounded-xl shadow-2xl overflow-hidden animate-fade-in flex flex-col text-right ${
        isDark
          ? 'bg-slate-900 border border-slate-700'
          : 'bg-white border border-slate-200'
      }`}
    >
      {/* Search box */}
      <div
        className={`p-2 border-b flex items-center gap-2 shrink-0 ${
          isDark ? 'border-slate-800 bg-slate-950' : 'border-slate-100 bg-slate-50'
        }`}
      >
        <Search className={`h-3.5 w-3.5 flex-shrink-0 ${isDark ? 'text-slate-400' : 'text-slate-405'}`} />
        <input
          type="text"
          placeholder={searchPlaceholder}
          className={`w-full bg-transparent border-none text-xs outline-none py-1 focus:ring-0 font-sans ${
            isDark ? 'text-slate-100 placeholder-slate-500' : 'text-slate-800 placeholder-slate-400'
          }`}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          autoFocus
        />
      </div>

      {/* List of options */}
      <div
        className={`overflow-y-auto flex-1 py-1 max-h-56 divide-y ${
          isDark ? 'divide-slate-800/60' : 'divide-slate-50'
        }`}
      >
        {filteredOptions.length > 0 ? (
          filteredOptions.map((opt, optIdx) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={`${opt.value}-${optIdx}`}
                type="button"
                onClick={() => handleSelect(opt.value)}
                className={`w-full text-right px-3.5 py-2.5 text-xs font-sans flex items-center justify-between gap-2 transition-all cursor-pointer ${
                  isDark
                    ? isSelected
                      ? 'bg-rose-500/20 text-rose-200 font-black'
                      : 'text-slate-200 hover:bg-slate-800 hover:text-white font-bold'
                    : isSelected
                      ? 'bg-rose-50 text-rose-700 font-black'
                      : 'text-slate-900 hover:bg-rose-50/50 hover:text-rose-950 font-bold'
                }`}
              >
                <span className="whitespace-normal break-words leading-relaxed text-right">{opt.label}</span>
                {isSelected && <Check className={`h-3.5 w-3.5 flex-shrink-0 ${isDark ? 'text-rose-400' : 'text-rose-600'}`} />}
              </button>
            );
          })
        ) : (
          <div className={`px-4 py-4 text-center text-xs font-sans ${isDark ? 'text-slate-400' : 'text-slate-400'}`}>
            {emptyText}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={`relative inline-block w-full text-right ${className}`} dir="rtl">
      <button
        ref={buttonRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full flex items-center justify-between px-3 py-2 text-xs transition-all font-sans cursor-pointer outline-none ${
          isDark
            ? 'rounded-xl border border-slate-800 bg-slate-950 hover:border-slate-700 text-white font-bold focus:border-rose-600 focus:ring-1 focus:ring-rose-500/30'
            : 'rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-950 font-black focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500'
        } ${
          disabled ? (isDark ? 'opacity-50 cursor-not-allowed bg-slate-900' : 'opacity-50 cursor-not-allowed bg-slate-50') : ''
        }`}
      >
        <span className="truncate">
          {selectedOption ? (
            selectedOption.label
          ) : (
            <span className={isDark ? 'text-slate-400 font-normal' : 'text-slate-400'}>{placeholder}</span>
          )}
        </span>
        <ChevronDown className={`h-4 w-4 flex-shrink-0 mr-2 transition-transform ${isOpen ? 'rotate-180' : ''} ${isDark ? 'text-slate-400' : 'text-slate-400'}`} />
      </button>

      {usePortal && typeof document !== 'undefined'
        ? (dropdownContent && portalCoords ? createPortal(dropdownContent, document.body) : null)
        : dropdownContent}
    </div>
  );
}
