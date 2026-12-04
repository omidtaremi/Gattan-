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

const normalizeBarcodeDigits = (val: unknown): string => {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/\D/g, '');
};

const isWeightUnitLabel = (unit?: string): boolean => {
  const u = String(unit || '')
    .replace(/\u200C/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .trim()
    .toLowerCase();
  if (!u) return false;
  return (
    u === 'کیلو' ||
    u === 'کیلوگرم' ||
    u === 'گرم' ||
    u === 'kg' ||
    u === 'g' ||
    u === 'gr' ||
    u === 'gram' ||
    u.includes('کیلو') ||
    u.includes('گرم')
  );
};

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
    const pBarcode = safeStr(p.barcode)
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .trim()
      .replace(/[\s\-_]/g, '');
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
      itemCode: safeStr(exactMatch.sku || exactMatch.code || exactMatch.id),
      matchedProduct: exactMatch
    };
  }

  // ۲. آماده‌سازی کاندیداهای کد (پشتیبانی از بارکدخوان‌هایی که صفر پیشوند به EAN-13 اضافه می‌کنند)
  const codeCandidates: string[] = [cleanCode];
  if (cleanCode.length === 14 && /^02\d{12}$/.test(cleanCode)) {
    codeCandidates.push(cleanCode.slice(1));
  }

  // ترکیب پروفایل‌های تنظیم‌شده دوره + پروفایل‌های پیش‌فرض + الگوی استاندارد GS1 پیش‌کدهای ۲۰ تا ۲۹
  const configuredProfiles = Array.isArray(settings?.profiles)
    ? settings.profiles.filter((p): p is BarcodeProfile => Boolean(p && p.type !== 'simple'))
    : [];
  const candidateProfiles: BarcodeProfile[] = [];
  const seenSig = new Set<string>();

  const pushProfileUnique = (prof: BarcodeProfile) => {
    const prefix = normalizeBarcodeDigits(prof.prefix);
    if (!prefix) return;
    const codeLen = Math.max(1, Number(prof.itemCodeLength) || 5);
    const valLen = Math.max(1, Number(prof.valueLength) || 5);
    const sig = `${prefix}:${codeLen}:${valLen}:${prof.type}`;
    if (seenSig.has(sig)) return;
    seenSig.add(sig);
    candidateProfiles.push({
      ...prof,
      prefix,
      itemCodeLength: codeLen,
      valueLength: valLen,
    });
  };

  for (const prof of configuredProfiles) pushProfileUnique(prof);
  for (const prof of DEFAULT_BARCODE_PROFILES) {
    if (prof.type !== 'simple') pushProfileUnique(prof);
  }

  // پشتیبانی خودکار از تمام پیش‌کدهای استاندارد فروشگاهی/ترازویی ۲۰ تا ۲۹ (EAN-13: 2+5+5+1)
  for (const pfx of ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29']) {
    pushProfileUnique({
      id: `auto-gs1-${pfx}`,
      name: `الگوی استاندارد ترازو (پیش‌کد ${pfx})`,
      type: pfx === '22' || pfx === '23' ? 'count' : 'weighted',
      symbology: 'EAN-13',
      prefix: pfx,
      itemCodeLength: 5,
      valueLength: 5,
      hasCheckDigit: true,
      unitMultiplier: pfx === '22' || pfx === '23' ? 1 : 1000,
      description: 'الگوی خودکار EAN-13 فروشگاهی',
      isDefault: false,
      patternSample: `${pfx}CCCCCWWWWWC`,
    });
  }

  const doesCodeFieldMatch = (
    rawField: unknown,
    itemCodePart: string,
    itemCodeNum: number,
    prefix: string,
    codeLen: number
  ): boolean => {
    const digits = normalizeBarcodeDigits(rawField);
    if (!digits) return false;
    if (digits === itemCodePart) return true;
    if (digits.length <= codeLen && Number.isFinite(itemCodeNum) && parseInt(digits, 10) === itemCodeNum) {
      return true;
    }
    // مثلاً بارکد ثبت‌شده به صورت 2200125 یا 2000125 (پیش‌کد + ۵ رقم کد کالا)
    if (digits.length === prefix.length + codeLen && /^2\d/.test(digits)) {
      const sliced = digits.slice(prefix.length, prefix.length + codeLen);
      if (sliced === itemCodePart || (Number.isFinite(itemCodeNum) && parseInt(sliced, 10) === itemCodeNum)) {
        return true;
      }
    }
    // مثلاً بارکد ثبت‌شده به صورت نمونه کامل ۱۲ یا ۱۳ رقمی ترازو (2200125000000)
    if (digits.length >= 12 && /^2\d/.test(digits)) {
      const sliced = digits.slice(2, 2 + codeLen);
      if (sliced === itemCodePart || (Number.isFinite(itemCodeNum) && parseInt(sliced, 10) === itemCodeNum)) {
        return true;
      }
    }
    return false;
  };

  const findMatchedProductForVariableCode = (
    itemCodePart: string,
    itemCodeNum: number,
    prefix: string,
    codeLen: number
  ): Product | undefined => {
    const isCompositeProduct = (p: Product) =>
      p.barcodeType === 'weighted_composite' || p.barcodeType === 'count_composite';

    // اولویت ۱: محصولات دارای بارکد متغیر (وزنی/تعدادی) با تطابق کد شناسایی، PLU یا بارکد
    const rank1 = safeProducts.find((p) => {
      if (!isCompositeProduct(p)) return false;
      if (doesCodeFieldMatch(p.itemIdentifierCode, itemCodePart, itemCodeNum, prefix, codeLen)) return true;
      const pluNum = Number(p.dibalPluCode);
      if (Number.isFinite(pluNum) && pluNum > 0 && Number.isFinite(itemCodeNum) && pluNum === itemCodeNum) return true;
      if (doesCodeFieldMatch(p.barcode, itemCodePart, itemCodeNum, prefix, codeLen)) return true;
      return false;
    });
    if (rank1) return rank1;

    // اولویت ۲: هر محصولی با تطابق مستقیم itemIdentifierCode یا dibalPluCode
    const rank2 = safeProducts.find((p) => {
      if (doesCodeFieldMatch(p.itemIdentifierCode, itemCodePart, itemCodeNum, prefix, codeLen)) return true;
      const pluNum = Number(p.dibalPluCode);
      if (Number.isFinite(pluNum) && pluNum > 0 && Number.isFinite(itemCodeNum) && pluNum === itemCodeNum) return true;
      return false;
    });
    if (rank2) return rank2;

    // اولویت ۳: تطابق با فیلد barcode، sku یا code (برای کالاهای وزنی یا ساده دارای کد ترازو)
    const rank3 = safeProducts.find((p) => {
      if (doesCodeFieldMatch(p.barcode, itemCodePart, itemCodeNum, prefix, codeLen)) return true;
      const skuDigits = normalizeBarcodeDigits(p.sku);
      if (skuDigits && (skuDigits === itemCodePart || (skuDigits.length <= codeLen && Number.isFinite(itemCodeNum) && parseInt(skuDigits, 10) === itemCodeNum))) {
        return true;
      }
      if (isCompositeProduct(p) || isWeightUnitLabel(p.unit)) {
        const codeDigits = normalizeBarcodeDigits(p.code);
        if (codeDigits && (codeDigits === itemCodePart || (codeDigits.length <= codeLen && Number.isFinite(itemCodeNum) && parseInt(codeDigits, 10) === itemCodeNum))) {
          return true;
        }
      }
      return false;
    });
    return rank3;
  };

  let firstUnmatchedVariableResult: ParsedBarcodeResult | null = null;

  for (const candidateCode of codeCandidates) {
    for (const prof of candidateProfiles) {
      const prefix = safeStr(prof.prefix).trim();
      if (!prefix || !candidateCode.startsWith(prefix)) continue;

      const pLen = prefix.length;
      const codeLen = Math.max(1, Number(prof.itemCodeLength) || 5);
      const valLen = Math.max(1, Number(prof.valueLength) || 5);

      if (candidateCode.length < pLen + codeLen + valLen) continue;

      const itemCodePart = candidateCode.slice(pLen, pLen + codeLen);
      const itemCodeNum = parseInt(itemCodePart, 10);
      const valuePart = candidateCode.slice(pLen + codeLen, pLen + codeLen + valLen);
      const rawValueNum = parseInt(valuePart, 10);
      const safeRawValue = Number.isFinite(rawValueNum) ? rawValueNum : 0;
      const checkDigit = prof.hasCheckDigit
        ? candidateCode.slice(pLen + codeLen + valLen, pLen + codeLen + valLen + 1)
        : undefined;

      const matched = findMatchedProductForVariableCode(itemCodePart, itemCodeNum, prefix, codeLen);

      // نوع بارکد ثبت‌شده روی خود محصول (وزنی یا تعدادی) نسبت به پیش‌فرض پیش‌کد (مثلاً پیش‌کد ۲۲) اولویت دارد
      let effectiveType: 'weighted' | 'count' = prof.type === 'count' ? 'count' : 'weighted';
      if (matched) {
        if (matched.barcodeType === 'weighted_composite') {
          effectiveType = 'weighted';
        } else if (matched.barcodeType === 'count_composite') {
          effectiveType = 'count';
        } else if (isWeightUnitLabel(matched.unit)) {
          effectiveType = 'weighted';
        }
      }

      const parsedResult: ParsedBarcodeResult =
        effectiveType === 'weighted'
          ? (() => {
              const weightGram = safeRawValue;
              const mult = Number(prof.unitMultiplier);
              const safeMultiplier =
                prof.type === 'weighted' && Number.isFinite(mult) && mult > 1 ? mult : 1000;
              const weightKg = Number((weightGram / safeMultiplier).toFixed(3));
              return {
                rawBarcode: candidateCode,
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
            })()
          : {
              rawBarcode: candidateCode,
              isVariable: true,
              type: 'count',
              prefix,
              itemCode: itemCodePart,
              extractedCount: safeRawValue,
              checkDigit,
              matchedProduct: matched,
              matchedProfile: prof
            };

      if (matched) {
        return parsedResult;
      }
      if (!firstUnmatchedVariableResult) {
        firstUnmatchedVariableResult = parsedResult;
      }
    }
  }

  if (firstUnmatchedVariableResult) {
    return firstUnmatchedVariableResult;
  }

  // ۳. اگر الگوی متغیری یافت نشد، تلاش مجدد برای پیدا کردن در کالاهای ثبت شده
  const fallbackProduct = safeProducts.find((p) => {
    const bc = normalizeBarcodeDigits(p.barcode);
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
