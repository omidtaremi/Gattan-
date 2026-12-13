/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Standardized Rial monetary textbox with live 3-digit thousand separators (e.g. 1,250,000).
 * Accepts Persian, Arabic, and English digits, handles copy-paste with commas/spaces,
 * and preserves caret position naturally when editing in the middle of a number.
 */

import React, { forwardRef, useLayoutEffect, useRef } from 'react';
import { toEnglishDigits } from '../../utils/persianUtils';

export interface RialInputFormatOptions {
  allowNegative?: boolean;
  allowDecimal?: boolean;
  hideZero?: boolean;
}

/**
 * Strips non-numeric characters (preserving optional leading `-` and single `.`)
 * and normalizes Persian/Arabic digits to ASCII digits.
 */
export function sanitizeRialDigits(
  input: string | number | null | undefined,
  opts?: RialInputFormatOptions
): string {
  if (input === null || input === undefined) return '';
  const allowNegative = Boolean(opts?.allowNegative);
  const allowDecimal = Boolean(opts?.allowDecimal);

  let s = toEnglishDigits(String(input)).trim();
  if (!s) return '';

  // Handle Persian decimal slash/comma if decimal allowed, otherwise strip commas/spaces
  const isNeg = allowNegative && s.startsWith('-');
  s = s.replace(/[,،\s\u066C\u200C]/g, '');

  if (allowDecimal) {
    // Allow at most one decimal dot
    s = s.replace(/[^0-9.]/g, '');
    const firstDot = s.indexOf('.');
    if (firstDot !== -1) {
      s = s.slice(0, firstDot + 1) + s.slice(firstDot + 1).replace(/\./g, '');
    }
  } else {
    // If a numeric value like "150000.0" comes from JS state, keep integer part before dot
    if (/^-?\d+\.\d+$/.test(s)) {
      s = String(Math.round(Number(s)));
    }
    s = s.replace(/[^0-9]/g, '');
  }

  // Strip redundant leading zeros (keep single "0" or "0.xxx")
  if (s.length > 1 && s.startsWith('0') && !s.startsWith('0.')) {
    s = s.replace(/^0+/, '') || '0';
  }

  if (isNeg) {
    return s ? `-${s}` : '-';
  }
  return s;
}

/**
 * Formats a numeric or raw-digit string with 3-digit comma separators (ASCII digits for clean LTR entry).
 */
export function formatRialInputDisplay(
  value: number | string | null | undefined,
  opts?: RialInputFormatOptions
): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number' && !Number.isFinite(value)) return '';

  const raw = sanitizeRialDigits(value, opts);
  if (!raw) return '';
  if (raw === '-') return '-';

  if (opts?.hideZero && (raw === '0' || raw === '-0')) {
    return '';
  }

  const isNeg = raw.startsWith('-');
  const unsigned = isNeg ? raw.slice(1) : raw;
  const dotIdx = unsigned.indexOf('.');
  const intPart = dotIdx === -1 ? unsigned : unsigned.slice(0, dotIdx);
  const decPart = dotIdx === -1 ? '' : unsigned.slice(dotIdx);

  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${isNeg ? '-' : ''}${groupedInt}${decPart}`;
}

export function parseRialDigitsToNumber(raw: string): number {
  if (!raw || raw === '-' || raw === '.' || raw === '-.') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export interface RialInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: number | string | null | undefined;
  /** Called with numeric value (0 if empty) and clean unformatted digit string ('' if empty) */
  onValueChange?: (numValue: number, rawDigits: string) => void;
  /** Called with number or null (null when cleared) and clean unformatted digit string */
  onNumericChange?: (numValue: number | null, rawDigits: string) => void;
  /** Called with clean unformatted digit string (e.g. '' or '1500000') for string-backed form states */
  onRawChange?: (rawDigits: string) => void;
  allowNegative?: boolean;
  allowDecimal?: boolean;
  /** When true, displays empty string instead of '0' when value === 0 */
  hideZero?: boolean;
  /** Optional legacy-style onChange receiving synthetic event whose target.value is raw unformatted digits */
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export const RialInput = forwardRef<HTMLInputElement, RialInputProps>(
  (
    {
      value,
      onValueChange,
      onNumericChange,
      onRawChange,
      onChange,
      allowNegative = false,
      allowDecimal = false,
      hideZero = false,
      dir = 'ltr',
      inputMode,
      className = '',
      ...rest
    },
    forwardedRef
  ) => {
    const innerRef = useRef<HTMLInputElement | null>(null);
    const pendingCaretDigitsRef = useRef<number | null>(null);

    const setRef = (el: HTMLInputElement | null) => {
      innerRef.current = el;
      if (typeof forwardedRef === 'function') forwardedRef(el);
      else if (forwardedRef) forwardedRef.current = el;
    };

    const displayValue = formatRialInputDisplay(value, {
      allowNegative,
      allowDecimal,
      hideZero,
    });

    // Restore caret position based on count of meaningful characters before caret
    useLayoutEffect(() => {
      const targetDigitsBefore = pendingCaretDigitsRef.current;
      if (targetDigitsBefore === null) return;
      pendingCaretDigitsRef.current = null;

      const el = innerRef.current;
      if (!el || document.activeElement !== el) return;

      let count = 0;
      let caretPos = displayValue.length;
      for (let i = 0; i < displayValue.length; i++) {
        if (count >= targetDigitsBefore) {
          caretPos = i;
          break;
        }
        const ch = displayValue[i];
        if ((ch >= '0' && ch <= '9') || ch === '-' || ch === '.') {
          count += 1;
        }
      }
      if (count >= targetDigitsBefore && caretPos === displayValue.length) {
        caretPos = displayValue.length;
      }
      try {
        el.setSelectionRange(caretPos, caretPos);
      } catch {
        // Ignore selection errors on detached inputs
      }
    }, [displayValue]);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const rawInput = e.target.value;
      const selStart = e.target.selectionStart ?? rawInput.length;

      // Count how many meaningful chars (digits, optional '-', optional '.') precede the caret
      const prefix = toEnglishDigits(rawInput.slice(0, selStart));
      let meaningfulBefore = 0;
      for (let i = 0; i < prefix.length; i++) {
        const ch = prefix[i];
        if ((ch >= '0' && ch <= '9') || (allowNegative && ch === '-') || (allowDecimal && ch === '.')) {
          meaningfulBefore += 1;
        }
      }
      pendingCaretDigitsRef.current = meaningfulBefore;

      const rawDigits = sanitizeRialDigits(rawInput, { allowNegative, allowDecimal });
      const isEmpty = rawDigits === '' || rawDigits === '-' || rawDigits === '.' || rawDigits === '-.';
      const numVal = isEmpty ? 0 : parseRialDigitsToNumber(rawDigits);

      if (onRawChange) onRawChange(rawDigits);
      if (onValueChange) onValueChange(numVal, rawDigits);
      if (onNumericChange) onNumericChange(isEmpty ? null : numVal, rawDigits);
      if (onChange) {
        // Provide a shallow cloned event with raw unformatted digits for drop-in compatibility
        const syntheticEvent = {
          ...e,
          target: { ...e.target, value: rawDigits },
          currentTarget: { ...e.currentTarget, value: rawDigits },
        } as React.ChangeEvent<HTMLInputElement>;
        onChange(syntheticEvent);
      }
    };

    return (
      <input
        {...rest}
        ref={setRef}
        type="text"
        inputMode={inputMode ?? (allowDecimal ? 'decimal' : 'numeric')}
        dir={dir}
        value={displayValue}
        onChange={handleChange}
        autoComplete={rest.autoComplete ?? 'off'}
        className={`tabular-nums ${className}`}
      />
    );
  }
);

RialInput.displayName = 'RialInput';
