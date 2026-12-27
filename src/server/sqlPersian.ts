/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * PostgreSQL Persian/Arabic search normalization helpers aligned with
 * `src/utils/persianUtils.ts#normalizePersianString`.
 */

import { normalizePersianString } from '../utils/persianUtils.ts';

// 1-to-1 character translation map for PostgreSQL translate():
// - Persian digits (۰-۹) & Arabic-Indic digits (٠-٩) -> ASCII 0-9
// - Arabic/legacy yeh variants (ي، ى، ئ، ۍ، ێ، ے، ۓ) -> ی
// - Arabic/legacy kaf variants (ك، ڪ، ګ، ڬ، ڭ، ڮ) -> ک
// - Legacy gaf variants (ڰ، ڱ، ڲ، ڳ، ڴ) -> گ (preserves پ، چ، ژ، گ)
// - Alef variants (آ، أ، إ، ٱ) -> ا
// - Heh variants (ة، ۀ، ہ، ۂ، ە) -> ه
// - Waw variant (ؤ) -> و
// - ZWNJ (\u200c) and Persian/Arabic punctuation -> space
const PG_PERSIAN_FROM =
  '\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9' +
  '\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669' +
  '\u064A\u0649\u0626\u06CD\u06CE\u06D2\u06D3' +
  '\u0643\u06AA\u06AB\u06AC\u06AD\u06AE' +
  '\u06B0\u06B1\u06B2\u06B3\u06B4' +
  '\u0622\u0623\u0625\u0671' +
  '\u0629\u06C0\u06C1\u06C2\u06D5' +
  '\u0624' +
  '\u200C\u060C,\u061B;';

const PG_PERSIAN_TO =
  '0123456789' +
  '0123456789' +
  '\u06CC\u06CC\u06CC\u06CC\u06CC\u06CC\u06CC' +
  '\u06A9\u06A9\u06A9\u06A9\u06A9\u06A9' +
  '\u06AF\u06AF\u06AF\u06AF\u06AF' +
  '\u0627\u0627\u0627\u0627' +
  '\u0647\u0647\u0647\u0647\u0647' +
  '\u0648' +
  '     ';

// Strip tashkeel (diacritics), tatweel (کشیـده), and invisible bidi/BOM characters
const PG_STRIP_RE = '[\u064B-\u065F\u0670\u0640\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF]';

/**
 * Wraps a PostgreSQL text/nullable SQL expression with Persian/Arabic normalization:
 * - Converts Arabic/Persian character variants (ك/ي/ى/ئ/ؤ/أ/إ/آ/ٱ/ة/ۀ/ە)
 * - Preserves پ/چ/ژ/گ
 * - Converts Persian/Arabic digits (۰-۹ / ٠-٩) to ASCII 0-9
 * - Strips tashkeel, tatweel, and invisible bidi/BOM chars
 * - Replaces ZWNJ (\u200C) and collapses whitespace, lowercases
 *
 * NOTE: `expr` must be a trusted static SQL column/expression, never user input.
 */
export function pgNormalizePersianSql(expr: string): string {
  return `lower(btrim(regexp_replace(regexp_replace(translate(COALESCE((${expr})::text, ''), '${PG_PERSIAN_FROM}', '${PG_PERSIAN_TO}'), '${PG_STRIP_RE}', '', 'g'), '[[:space:]]+', ' ', 'g')))`;
}

/**
 * Normalizes a raw user search string using `normalizePersianString` for bound `$idx`
 * PostgreSQL LIKE/ILIKE parameters (`%${normalizePersianSearchParam(raw)}%`).
 */
export function normalizePersianSearchParam(raw: string): string {
  return normalizePersianString(raw);
}
