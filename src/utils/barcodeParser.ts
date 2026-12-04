import { Product, BarcodeSettings, BarcodeProfile } from '../types';

export interface ParsedBarcodeResult {
  rawBarcode: string;
  isVariable: boolean;
  type: 'weighted' | 'count' | 'simple' | 'unknown';
  prefix?: string;
  itemCode?: string;
  extractedWeightKg?: number; // وزن خالص استخراج شده برحسب کیلوگرم
  extractedWeightGram?: number; // وزن به گرم
  extractedCount?: number; // تعداد عددی
  checkDigit?: string;
  matchedProduct?: Product;
  matchedProfile?: BarcodeProfile;
  error?: string;
}

export const DEFAULT_BARCODE_PROFILES: BarcodeProfile[] = [
  {
    id: 'prof-dibal-weighted-ean13',
    name: 'ترازوی دیبال (EAN-13 وزنی برحسب گرم)',
    type: 'weighted',
    symbology: 'EAN-13',
    prefix: '20',
    itemCodeLength: 5,
    valueLength: 5,
    hasCheckDigit: true,
    unitMultiplier: 1000, // گرم به کیلوگرم
    description: 'فرمت استاندارد 20CCCCWWWWWC (پیش‌کد 20، 5 رقم کد کالا، 5 رقم وزن به گرم، 1 رقم چک‌سام)',
    isDefault: true,
    patternSample: '20 00123 01500 4 (کد ۱۲۳ با وزن ۱.۵۰۰ کیلوگرم)'
  },
  {
    id: 'prof-dibal-weighted-alt-ean13',
    name: 'ترازوی دیبال ۲ (EAN-13 با پیش‌کد ۲۱)',
    type: 'weighted',
    symbology: 'EAN-13',
    prefix: '21',
    itemCodeLength: 5,
    valueLength: 5,
    hasCheckDigit: true,
    unitMultiplier: 1000,
    description: 'فرمت پیش‌کد جایگزین ۲۱ برای غرفه‌ها یا ترازوهای سری دوم',
    isDefault: false,
    patternSample: '21 00045 00750 8 (کد ۴۵ با وزن ۷۵۰ گرم)'
  },
  {
    id: 'prof-dibal-count-ean13',
    name: 'ترازوی دیبال (EAN-13 تعدادی / بسته‌ای)',
    type: 'count',
    symbology: 'EAN-13',
    prefix: '22',
    itemCodeLength: 5,
    valueLength: 5,
    hasCheckDigit: true,
    unitMultiplier: 1,
    description: 'فرمت استاندارد 22CCCCQQQQQC (پیش‌کد 22، 5 رقم کد کالا، 5 رقم تعداد عددی)',
    isDefault: true,
    patternSample: '22 00088 00004 2 (کد ۸۸ با تعداد ۴ عدد/بسته)'
  },
  {
    id: 'prof-simple-ean13',
    name: 'بارکد ثابت شرکتی (EAN-13 / EAN-8 / Code-128)',
    type: 'simple',
    symbology: 'EAN-13',
    prefix: '',
    itemCodeLength: 13,
    valueLength: 0,
    hasCheckDigit: true,
    unitMultiplier: 1,
    description: 'بارکد ثابت چاپی روی بسته‌بندی کالا بدون داده متغیر وزن',
    isDefault: true,
    patternSample: '6260123456789 (بارکد استاندارد کالا)'
  }
];

export const DEFAULT_BARCODE_SETTINGS: BarcodeSettings = {
  defaultWeightedPrefix: '20',
  defaultCountPrefix: '22',
  defaultSimpleLength: 13,
  autoParseOnScan: true,
  enableSoundOnScan: true,
  profiles: DEFAULT_BARCODE_PROFILES
};

// تابع محاسبه Check Digit الگوریتم EAN-13
export function calculateEAN13CheckDigit(code12Digits: string): number {
  if (code12Digits.length < 12) return 0;
  const digits = code12Digits.slice(0, 12).split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += i % 2 === 0 ? digits[i] : digits[i] * 3;
  }
  const mod = sum % 10;
  return mod === 0 ? 0 : 10 - mod;
}

// تابع ساخت بارکد نمونه وزنی ترازوی دیبال
export function generateSampleDibalBarcode(
  itemCode: string | number,
  weightInGramsOrCount: number,
  type: 'weighted' | 'count' = 'weighted',
  prefix: string = type === 'weighted' ? '20' : '22'
): string {
  const cleanItem = String(itemCode).replace(/\D/g, '').padStart(5, '0').slice(-5);
  const cleanVal = String(Math.round(weightInGramsOrCount)).replace(/\D/g, '').padStart(5, '0').slice(-5);
  const base12 = `${prefix}${cleanItem}${cleanVal}`;
  const checkDigit = calculateEAN13CheckDigit(base12);
  return `${base12}${checkDigit}`;
}

// تابع آنالیزور و دیکودر جامع بارکد ورودی با تطبیق کاتالوگ محصولات
export function parseScannedBarcode(
  rawInput: string,
  products: Product[] = [],
  settings: BarcodeSettings = DEFAULT_BARCODE_SETTINGS
): ParsedBarcodeResult {
  const safeStr = (val: unknown): string => {
    if (val === null || val === undefined) return '';
    return String(val);
  };

  // Strip ASCII control characters injected by some HID hardware scanners (STX/ETX/CR/LF/TAB)
  const cleanCode = safeStr(rawInput)
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .trim()
    .replace(/[\s\-_]/g, '');

  const safeProducts = Array.isArray(products) ? products.filter(Boolean) : [];

  if (!cleanCode) {
    return {
      rawBarcode: safeStr(rawInput),
      isVariable: false,
      type: 'unknown',
      error: 'بارکد وارد شده خالی است.'
    };
  }

  // ۱. بررسی تطابق دقیق با بارکد ثابت محصولات
  const exactMatch = safeProducts.find((p) => {
    const pBarcode = safeStr(p.barcode).trim();
    return Boolean(pBarcode) && pBarcode === cleanCode;
  });
  if (
    exactMatch &&
    exactMatch.barcodeType !== 'weighted_composite' &&
    exactMatch.barcodeType !== 'count_composite'
  ) {
    return {
      rawBarcode: cleanCode,
      isVariable: false,
      type: 'simple',
      itemCode: safeStr(exactMatch.sku || exactMatch.id),
      matchedProduct: exactMatch
    };
  }

  // ۲. بررسی بارکدهای متغیر وزنی یا تعدادی بر اساس پروفایل‌ها
  const profiles =
    Array.isArray(settings?.profiles) && settings.profiles.length > 0
      ? settings.profiles.filter(Boolean)
      : DEFAULT_BARCODE_PROFILES;

  for (const prof of profiles) {
    if (!prof || prof.type === 'simple') continue;

    const prefix = safeStr(prof.prefix).trim();
    if (prefix && cleanCode.startsWith(prefix)) {
      const pLen = prefix.length;
      const codeLen = Math.max(1, Number(prof.itemCodeLength) || 5);
      const valLen = Math.max(1, Number(prof.valueLength) || 5);

      // اگر طول بارکد منطبق با الگوی متغیر باشد
      if (cleanCode.length >= pLen + codeLen + valLen) {
        const itemCodePart = cleanCode.slice(pLen, pLen + codeLen);
        const itemCodeNum = parseInt(itemCodePart, 10);
        const valuePart = cleanCode.slice(pLen + codeLen, pLen + codeLen + valLen);
        const rawValueNum = parseInt(valuePart, 10);
        const safeRawValue = Number.isFinite(rawValueNum) ? rawValueNum : 0;
        const checkDigit = prof.hasCheckDigit
          ? cleanCode.slice(pLen + codeLen + valLen, pLen + codeLen + valLen + 1)
          : undefined;

        // جستجوی کالا بر اساس فیلدهای مختلف (همه با تبدیل امن به رشته)
        const matched = safeProducts.find((p) => {
          const idCode = safeStr(p.itemIdentifierCode).trim();
          if (idCode && idCode === itemCodePart) return true;
          if (idCode && Number.isFinite(itemCodeNum) && parseInt(idCode, 10) === itemCodeNum) return true;

          const pluNum = Number(p.dibalPluCode);
          if (Number.isFinite(pluNum) && pluNum > 0 && Number.isFinite(itemCodeNum) && pluNum === itemCodeNum) {
            return true;
          }

          const skuDigits = safeStr(p.sku).replace(/\D/g, '');
          if (skuDigits && Number.isFinite(itemCodeNum) && skuDigits === String(itemCodeNum)) return true;

          const barcodeDigits = safeStr(p.barcode).replace(/\D/g, '');
          if (barcodeDigits && barcodeDigits === itemCodePart) return true;

          return false;
        });

        if (prof.type === 'weighted') {
          const weightGram = safeRawValue;
          const mult = Number(prof.unitMultiplier);
          const safeMultiplier = Number.isFinite(mult) && mult > 0 ? mult : 1000;
          const weightKg = Number((weightGram / safeMultiplier).toFixed(3));
          return {
            rawBarcode: cleanCode,
            isVariable: true,
            type: 'weighted',
            prefix,
            itemCode: itemCodePart,
            extractedWeightGram: weightGram,
            extractedWeightKg: Number.isFinite(weightKg) ? weightKg : 0,
            checkDigit,
            matchedProduct: matched,
            matchedProfile: prof
          };
        } else if (prof.type === 'count') {
          return {
            rawBarcode: cleanCode,
            isVariable: true,
            type: 'count',
            prefix,
            itemCode: itemCodePart,
            extractedCount: safeRawValue,
            checkDigit,
            matchedProduct: matched,
            matchedProfile: prof
          };
        }
      }
    }
  }

  // ۳. اگر الگوی متغیری یافت نشد، تلاش مجدد برای پیدا کردن در کالاهای ثبت شده
  const fallbackProduct = safeProducts.find((p) => {
    const bc = safeStr(p.barcode).trim();
    const sk = safeStr(p.sku).trim();
    const cd = safeStr(p.code).trim();
    return (bc && bc === cleanCode) || (sk && sk === cleanCode) || (cd && cd === cleanCode);
  });
  return {
    rawBarcode: cleanCode,
    isVariable: false,
    type: fallbackProduct ? 'simple' : 'unknown',
    itemCode: cleanCode,
    matchedProduct: fallbackProduct,
    error: fallbackProduct ? undefined : 'کالایی با این بارکد یا کد متغیر در سیستم یافت نشد.'
  };
}
