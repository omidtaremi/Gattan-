/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared high-craft editorial imagery, theme derivation, fine-line brand motifs,
 * and animated order progress visuals for Gatan's customer-facing
 * Online Storefront (/shop) and Digital Menu (/menu).
 */

import React, { useRef } from 'react';
import { AnimatePresence, motion, useScroll, useTransform } from 'motion/react';
import defaultShopHero from '../assets/images/gatan_shop_hero_artisan_1795994291684.webp';
import defaultMenuCover from '../assets/images/gatan_cafe_menu_cover_1795330536825.webp';
import craftBreadPhoto from '../assets/images/gatan_craft_bread_story_1795994292305.webp';
import pastryShowcasePhoto from '../assets/images/gatan_pastry_showcase_1795994292488.webp';
import coffeeBarPhoto from '../assets/images/gatan_coffee_bar_craft_1795994293781.webp';
import type { FulfillmentType, OnlineOrderStatus } from '../shared/onlineStore';

export const STITCH_PHOTO_URLS = {
  heroBreakfast: defaultShopHero,
  brandStoryBaker: craftBreadPhoto,
  packagingBox: defaultMenuCover,
  catBread: craftBreadPhoto,
  catPastry: pastryShowcasePhoto,
  catCake: pastryShowcasePhoto,
  catFingerfood: defaultShopHero,
  catSandwich: craftBreadPhoto,
  catCafe: coffeeBarPhoto,
  almondCroissant: pastryShowcasePhoto,
  rusticSourdough: craftBreadPhoto,
  pistachioEclair: pastryShowcasePhoto,
  figHoneyTart: defaultMenuCover,
} as const;

export const GATAN_STUDIO_ASSETS = {
  shopHero: defaultShopHero,
  shopHeroLocalFallback: defaultShopHero,
  menuCover: defaultMenuCover,
  menuCoverLocalFallback: defaultMenuCover,
  breadCraft: craftBreadPhoto,
  breadCraftLocalFallback: craftBreadPhoto,
  pastryShowcase: pastryShowcasePhoto,
  pastryShowcaseLocalFallback: pastryShowcasePhoto,
  coffeeBar: coffeeBarPhoto,
  coffeeBarLocalFallback: coffeeBarPhoto,
  packagingBox: defaultMenuCover,
} as const;

/**
 * Protects storefront & digital menu imagery against expired external Stitch/Google
 * temporary links (`lh3.googleusercontent.com/aida/...` returning 403) and legacy
 * pre-WebP bundled `.jpg` paths that may have been persisted in older DB snapshots.
 * Leaves all user-uploaded `/uploads/...`, `data:image/...`, and valid custom URLs intact.
 */
export function sanitizeEditorialImageUrl(rawUrl?: string | null, fallback = ''): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return fallback;

  // Expired temporary Google Stitch / AI Studio signed URLs return HTTP 403
  if (/^https?:\/\/lh3\.googleusercontent\.com\/(aida|gg-dl|d)\//i.test(trimmed)) {
    return fallback;
  }

  // Legacy or stale-hash editorial asset paths persisted from earlier builds
  if (/(?:^|\/)(?:src\/)?assets\/(?:images\/)?gatan_shop_hero_artisan_[^/?#]+\.(?:jpe?g|png|webp)(?:[?#].*)?$/i.test(trimmed)) {
    return defaultShopHero;
  }
  if (/(?:^|\/)(?:src\/)?assets\/(?:images\/)?gatan_cafe_menu_cover_[^/?#]+\.(?:jpe?g|png|webp)(?:[?#].*)?$/i.test(trimmed)) {
    return defaultMenuCover;
  }
  if (/(?:^|\/)(?:src\/)?assets\/(?:images\/)?gatan_craft_bread_story_[^/?#]+\.(?:jpe?g|png|webp)(?:[?#].*)?$/i.test(trimmed)) {
    return craftBreadPhoto;
  }
  if (/(?:^|\/)(?:src\/)?assets\/(?:images\/)?gatan_pastry_showcase_[^/?#]+\.(?:jpe?g|png|webp)(?:[?#].*)?$/i.test(trimmed)) {
    return pastryShowcasePhoto;
  }
  if (/(?:^|\/)(?:src\/)?assets\/(?:images\/)?gatan_coffee_bar_craft_[^/?#]+\.(?:jpe?g|png|webp)(?:[?#].*)?$/i.test(trimmed)) {
    return coffeeBarPhoto;
  }

  return trimmed;
}

export const GATAN_STITCH_GALLERY = [
  {
    id: 'almond-croissant',
    src: pastryShowcasePhoto,
    fallback: pastryShowcasePhoto,
    captionFa: 'کروسان کره‌ای بادام — پخت تازه هر صبح',
    captionEn: 'Almond Butter Croissant — Fresh morning bake',
  },
  {
    id: 'packaging-box',
    src: defaultShopHero,
    fallback: defaultShopHero,
    captionFa: 'بسته‌بندی اختصاصی هدیه و ارسال امن گاتان',
    captionEn: 'Signature GATTAN gift & safe delivery box',
  },
  {
    id: 'sourdough-loaf',
    src: craftBreadPhoto,
    fallback: craftBreadPhoto,
    captionFa: 'نان خمیرترش ۲۴ ساعته در تنور سنگی',
    captionEn: '24-hour natural sourdough from the stone hearth',
  },
  {
    id: 'pistachio-eclair',
    src: coffeeBarPhoto,
    fallback: coffeeBarPhoto,
    captionFa: 'اکلر پسته و بار قهوه تخصصی گاتان',
    captionEn: 'Handcrafted pistachio eclair & specialty coffee bar',
  },
] as const;

export const GATAN_CRAFT_PILLARS = [
  {
    id: 'bakery',
    image: craftBreadPhoto,
    fallbackImage: craftBreadPhoto,
    eyebrowFa: 'نانوایی دست‌ساز گاتان شیراز',
    eyebrowEn: 'Artisan Boulangerie',
    titleFa: 'پخت تازه هر صبح برای خرید نان تازه در شیراز',
    titleEn: 'Baked fresh every morning with natural sourdough',
    descFa: 'نان‌های اروپایی با خمیرترش طبیعی، کروسان کره‌ای و وینوزری لایه‌لایه در نان و شیرینی گاتان شیراز.',
    descEn: 'Slow-fermented country loaves and laminated butter viennoiserie straight from the stone oven.',
  },
  {
    id: 'patisserie',
    image: pastryShowcasePhoto,
    fallbackImage: pastryShowcasePhoto,
    eyebrowFa: 'شیرینی و فینگرفود گاتان',
    eyebrowEn: 'Fine Pâtisserie & Fingerfood',
    titleFa: 'سفارش آنلاین شیرینی در شیراز با طعم‌های اصیل',
    titleEn: 'Refined pastries and savory party bites',
    descFa: 'اکلر پسته، تارت میوه‌ای تازه و سینی‌های فینگرفود مجلسی آماده پذیرایی و ارسال روزانه.',
    descEn: 'Pistachio eclairs, seasonal fruit tartlets, and curated savory trays crafted for gatherings.',
  },
  {
    id: 'cafe',
    image: coffeeBarPhoto,
    fallbackImage: coffeeBarPhoto,
    eyebrowFa: 'بار قهوه تخصصی',
    eyebrowEn: 'Specialty Coffee Bar',
    titleFa: 'کافه گاتان شیراز؛ رست تازه و عصاره‌گیری دقیق',
    titleEn: 'Small-batch roasts, poured with precision',
    descFa: 'انواع اسپرسو، نوشیدنی‌های سرد و گرم کافه هماهنگ با طعم شیرینی‌های روز گاتان در منوی دیجیتال کافه گاتان.',
    descEn: 'Balanced espresso drinks and cold brews crafted to pair effortlessly with our daily bake.',
  },
] as const;

/**
 * Matches a product/category without a custom ERP image to a cohesive self-hosted WebP
 * studio photograph so the catalog loads instantaneously with zero external CDN failures.
 */
export function resolveCategoryStudioArtwork(
  productName = '',
  categoryName = ''
): { src: string; fallbackSrc: string; isStudioFallback: true } {
  const hay = `${productName} ${categoryName}`.toLowerCase();

  if (
    /(قهوه|اسپرسو|لاته|کاپوچینو|موکا|آمریکانو|چای|دمنوش|نوشیدنی|شیک|آیس|سرد|کافه|ماچا|هات|کورتادو|coffee|espresso|latte|tea|drink|bar|cafe|mocha|matcha|cortado)/i.test(
      hay
    )
  ) {
    return { src: coffeeBarPhoto, fallbackSrc: coffeeBarPhoto, isStudioFallback: true };
  }

  if (/(ساندویچ|پنینی|برگر|تست مرغ|بیکن|ژامبون|sandwich|panini|wrap|club)/i.test(hay)) {
    return { src: craftBreadPhoto, fallbackSrc: craftBreadPhoto, isStudioFallback: true };
  }

  if (/(فینگر|مزه|سینی|پذیرایی|پارتی|رول|کیش|سمبوسه|finger|savory|canape|tray|catering|quiche)/i.test(hay)) {
    return { src: defaultShopHero, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
  }

  if (/(کیک|چیزکیک|چیز کیک|تولد|دسر|تیرامیسو|براونی|cake|cheesecake|tiramisu|dessert|brownie)/i.test(hay)) {
    return { src: pastryShowcasePhoto, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
  }

  if (/(تارت|اکلر|ماکارون|پسته|شیرینی|کوکی|پای|میل‌فوی|tart|eclair|macaron|pastry|cookie|pie)/i.test(hay)) {
    if (/(تارت|انجیر|میوه|tart|fig)/i.test(hay)) {
      return { src: defaultMenuCover, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
    }
    return { src: pastryShowcasePhoto, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
  }

  if (/(کروسان|دنش|رول دارچین|پین|croissant|danish|viennoiserie)/i.test(hay)) {
    return { src: pastryShowcasePhoto, fallbackSrc: craftBreadPhoto, isStudioFallback: true };
  }

  if (
    /(نان|باگت|تست|خمیر|سیمیت|فوکاچیا|بریوش|چاباتا|بیکری|صبحانه|bread|sourdough|baguette|bakery|brioche|bun|loaf)/i.test(
      hay
    )
  ) {
    return { src: craftBreadPhoto, fallbackSrc: craftBreadPhoto, isStudioFallback: true };
  }

  return { src: pastryShowcasePhoto, fallbackSrc: defaultShopHero, isStudioFallback: true };
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function parseHexColor(hex: string, fallback: RgbColor): RgbColor {
  const cleaned = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return fallback;
  return {
    r: parseInt(cleaned.slice(0, 2), 16),
    g: parseInt(cleaned.slice(2, 4), 16),
    b: parseInt(cleaned.slice(4, 6), 16),
  };
}

function rgbToHex({ r, g, b }: RgbColor): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixRgb(a: RgbColor, b: RgbColor, weightB: number): RgbColor {
  const w = Math.max(0, Math.min(1, weightB));
  return {
    r: a.r * (1 - w) + b.r * w,
    g: a.g * (1 - w) + b.g * w,
    b: a.b * (1 - w) + b.b * w,
  };
}

function rgbaString(c: RgbColor, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha})`;
}

function relativeLuminance({ r, g, b }: RgbColor): number {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export interface DerivedEditorialTheme {
  canvas: string;
  canvasFrosted: string;
  surface: string;
  surfaceSoft: string;
  placeholderStart: string;
  placeholderEnd: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  accent: string;
  accentSoft: string;
  hairline: string;
  cardShadow: string;
  cardShadowHover: string;
  buttonText: string;
  isDarkCanvas: boolean;
}

export function deriveEditorialTheme(
  bgHex: string,
  inkHex: string,
  accentHex: string
): DerivedEditorialTheme {
  const bgRgb = parseHexColor(bgHex, { r: 247, g: 241, b: 231 });
  const inkRgb = parseHexColor(inkHex, { r: 73, g: 49, b: 38 });
  const accentRgb = parseHexColor(accentHex, { r: 185, g: 130, b: 80 });
  const white: RgbColor = { r: 255, g: 255, b: 255 };

  const bgLum = relativeLuminance(bgRgb);
  const isDarkCanvas = bgLum < 0.42;

  const surfaceRgb = isDarkCanvas ? mixRgb(bgRgb, white, 0.07) : mixRgb(bgRgb, white, 0.82);
  const surfaceSoftRgb = mixRgb(bgRgb, inkRgb, isDarkCanvas ? 0.12 : 0.045);
  const placeholderStartRgb = mixRgb(bgRgb, white, isDarkCanvas ? 0.05 : 0.4);
  const placeholderEndRgb = mixRgb(bgRgb, inkRgb, isDarkCanvas ? 0.16 : 0.085);

  const inkMutedRgb = mixRgb(inkRgb, bgRgb, 0.28);
  const inkSubtleRgb = mixRgb(inkRgb, bgRgb, 0.48);

  const inkLum = relativeLuminance(inkRgb);
  const buttonText = inkLum > 0.55 ? '#1F1610' : '#FCF9F4';

  return {
    canvas: rgbToHex(bgRgb),
    canvasFrosted: rgbaString(bgRgb, 0.9),
    surface: rgbToHex(surfaceRgb),
    surfaceSoft: rgbToHex(surfaceSoftRgb),
    placeholderStart: rgbToHex(placeholderStartRgb),
    placeholderEnd: rgbToHex(placeholderEndRgb),
    ink: rgbToHex(inkRgb),
    inkMuted: rgbToHex(inkMutedRgb),
    inkSubtle: rgbToHex(inkSubtleRgb),
    accent: rgbToHex(accentRgb),
    accentSoft: rgbaString(accentRgb, 0.13),
    hairline: rgbaString(inkRgb, isDarkCanvas ? 0.14 : 0.09),
    cardShadow: isDarkCanvas
      ? `0 14px 34px -18px rgba(0, 0, 0, 0.55), 0 0 0 1px ${rgbaString(inkRgb, 0.09)}`
      : `0 12px 32px -22px ${rgbaString(inkRgb, 0.18)}, 0 1px 2px ${rgbaString(inkRgb, 0.045)}`,
    cardShadowHover: isDarkCanvas
      ? `0 22px 46px -20px rgba(0, 0, 0, 0.72), 0 0 0 1px ${rgbaString(accentRgb, 0.28)}`
      : `0 22px 44px -20px ${rgbaString(inkRgb, 0.25)}, 0 2px 8px ${rgbaString(inkRgb, 0.06)}`,
    buttonText,
    isDarkCanvas,
  };
}

/**
 * Compositor-only rolling numeric/price transition (<=180ms) for cart totals,
 * item counts, and live product detail prices.
 */
export const AnimatedRollingValue: React.FC<{
  valueKey: string | number;
  children: React.ReactNode;
  className?: string;
}> = ({ valueKey, children, className = '' }) => (
  <span className={`inline-flex overflow-hidden align-middle ${className}`}>
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={String(valueKey)}
        initial={{ opacity: 0, y: 7 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -7 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="inline-block tabular-nums"
      >
        {children}
      </motion.span>
    </AnimatePresence>
  </span>
);

/**
 * Minimal architectural botanical/wheat emblem used only for graceful fallback art
 * and quiet editorial dividers (zero cartoon clutter).
 */
export const GatanWheatEmblem: React.FC<{ className?: string; color?: string }> = ({
  className = 'w-7 h-7',
  color = 'currentColor',
}) => (
  <svg
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M18 31V7"
      stroke={color}
      strokeWidth="1.25"
      strokeLinecap="round"
    />
    <path
      d="M18 10C15 9.5 13 7.5 12.5 5C15.2 5.4 17.2 7.2 18 10Z"
      stroke={color}
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M18 10C21 9.5 23 7.5 23.5 5C20.8 5.4 18.8 7.2 18 10Z"
      stroke={color}
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M18 16.5C14.5 16 12 13.7 11.4 10.8C14.4 11.2 17 13.4 18 16.5Z"
      stroke={color}
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M18 16.5C21.5 16 24 13.7 24.6 10.8C21.6 11.2 19 13.4 18 16.5Z"
      stroke={color}
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M18 23C14.6 22.5 12.3 20.4 11.8 17.5C14.7 18 17 20.1 18 23Z"
      stroke={color}
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M18 23C21.4 22.5 23.7 20.4 24.2 17.5C21.3 18 19 20.1 18 23Z"
      stroke={color}
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
  </svg>
);

export const GatanMinimalDivider: React.FC<{ hairlineColor: string; accentColor: string }> = ({
  hairlineColor,
  accentColor,
}) => (
  <div className="flex items-center gap-4 my-2" aria-hidden="true">
    <span className="flex-1 h-[1px]" style={{ backgroundColor: hairlineColor }} />
    <GatanWheatEmblem className="w-5 h-5 opacity-45 shrink-0" color={accentColor} />
    <span className="flex-1 h-[1px]" style={{ backgroundColor: hairlineColor }} />
  </div>
);

const StageIcon: React.FC<{ stageKey: string; reached: boolean }> = ({ stageKey, reached }) => {
  const strokeW = reached ? 1.8 : 1.5;
  switch (stageKey) {
    case 'new':
      return (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
          <path
            d="M4 2.5h8v11l-2-1.2-2 1.2-2-1.2-2 1.2v-11Z"
            stroke="currentColor"
            strokeWidth={strokeW}
            strokeLinejoin="round"
          />
          <path d="M6 6h4M6 8.5h3" stroke="currentColor" strokeWidth={strokeW} strokeLinecap="round" />
        </svg>
      );
    case 'confirmed':
      return (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
          <motion.path
            d="M3.5 8.2L6.6 11.2L12.5 5"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.35 }}
          />
        </svg>
      );
    case 'preparing':
      return (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
          <path
            d="M3 10.5h10M4.5 10.5a3.5 3.5 0 0 1 7 0M8 4.2v1.3M5.3 5.3l.8.9M10.7 5.3l-.8.9"
            stroke="currentColor"
            strokeWidth={strokeW}
            strokeLinecap="round"
          />
        </svg>
      );
    case 'out_for_delivery':
      return (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
          <circle cx="4.5" cy="11.5" r="1.7" stroke="currentColor" strokeWidth={strokeW} />
          <circle cx="11.8" cy="11.5" r="1.7" stroke="currentColor" strokeWidth={strokeW} />
          <path
            d="M6.2 11.5h3.9M4.5 9.8 6.5 6h2.8l1.6 3.8M8.8 4.5h1.8"
            stroke="currentColor"
            strokeWidth={strokeW}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'ready':
      return (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
          <path
            d="M3.5 6h9l-.8 7H4.3L3.5 6ZM6 6V4.8a2 2 0 1 1 4 0V6"
            stroke="currentColor"
            strokeWidth={strokeW}
            strokeLinejoin="round"
          />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
          <motion.path
            d="M3.2 8.4 6.5 11.5 12.8 4.8"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.4 }}
          />
        </svg>
      );
  }
};

export const GatanOrderStatusStepper: React.FC<{
  status: OnlineOrderStatus;
  fulfillmentType: FulfillmentType;
  inkColor: string;
  accentColor: string;
  hairlineColor: string;
}> = ({ status, fulfillmentType, inkColor, accentColor, hairlineColor }) => {
  if (status === 'cancelled') {
    return (
      <div className="p-3.5 rounded-xl bg-rose-50/90 border border-rose-200/80 text-rose-900 text-xs font-medium text-center">
        این سفارش لغو شده است. در صورت نیاز با پشتیبانی شعبه تماس بگیرید.
      </div>
    );
  }

  const steps =
    fulfillmentType === 'delivery'
      ? [
          { key: 'new', label: 'ثبت سفارش' },
          { key: 'confirmed', label: 'تأیید شعبه' },
          { key: 'preparing', label: 'در حال آماده‌سازی' },
          { key: 'out_for_delivery', label: 'ارسال با پیک' },
          { key: 'delivered', label: 'تحویل شد' },
        ]
      : [
          { key: 'new', label: 'ثبت سفارش' },
          { key: 'confirmed', label: 'تأیید شعبه' },
          { key: 'preparing', label: 'در حال آماده‌سازی' },
          { key: 'ready', label: 'آماده تحویل' },
          { key: 'completed', label: 'تحویل شد' },
        ];

  const rankMap: Record<OnlineOrderStatus, number> = {
    pending_payment: 0,
    new: 0,
    confirmed: 1,
    preparing: 2,
    ready: fulfillmentType === 'pickup' ? 3 : 2,
    out_for_delivery: 3,
    delivered: 4,
    completed: 4,
    cancelled: -1,
  };

  const activeIdx = rankMap[status] ?? 0;
  const progressPercent = (activeIdx / (steps.length - 1)) * 100;
  const isFinished = activeIdx >= steps.length - 1;

  return (
    <div className="py-3">
      <div className="relative">
        {/* Track */}
        <div
          className="absolute top-[17px] inset-x-5 h-[2px] rounded-full"
          style={{ backgroundColor: hairlineColor }}
        />
        {/* Animated Fill (RTL right-to-left) */}
        <motion.div
          className="absolute top-[17px] right-5 h-[2px] rounded-full origin-right"
          style={{ backgroundColor: accentColor, width: 'calc(100% - 2.5rem)' }}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: Math.max(0.04, progressPercent / 100) }}
          transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1] }}
        />

        <div className="relative grid grid-cols-5 gap-1">
          {steps.map((step, idx) => {
            const reached = idx <= activeIdx;
            const current = idx === activeIdx;
            return (
              <div key={step.key} className="flex flex-col items-center text-center gap-2">
                <div className="relative flex items-center justify-center">
                  {current && !isFinished && (
                    <motion.span
                      aria-hidden="true"
                      className="absolute inset-0 rounded-full"
                      style={{ border: `1.5px solid ${accentColor}` }}
                      initial={{ scale: 1, opacity: 0.65 }}
                      animate={{ scale: 1.55, opacity: 0 }}
                      transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
                    />
                  )}
                  <motion.div
                    initial={false}
                    animate={{
                      scale: current ? 1.1 : 1,
                      backgroundColor: reached ? inkColor : '#FAF6EF',
                      borderColor: current ? accentColor : reached ? inkColor : hairlineColor,
                    }}
                    transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                    className="relative z-10 w-9 h-9 rounded-full border-[1.5px] flex items-center justify-center"
                    style={{ color: reached ? '#FAF6EF' : inkColor }}
                  >
                    <StageIcon stageKey={step.key} reached={reached} />
                  </motion.div>
                </div>
                <span
                  className={`text-[10.5px] sm:text-[11px] leading-tight transition-opacity ${
                    current ? 'font-bold opacity-100' : reached ? 'font-medium opacity-80' : 'opacity-45'
                  }`}
                >
                  {step.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/**
 * Self-contained parallax hero frame whose target ref is unconditionally hydrated
 * on first mount, avoiding Motion's "Target ref is defined but not hydrated" error
 * when parent pages render loading states or switch views.
 */
export const ParallaxHeroFrame: React.FC<{
  src: string;
  alt: string;
  onError?: () => void;
  className?: string;
  overlayGradient: string;
  children: React.ReactNode;
}> = ({ src, alt, onError, className = '', overlayGradient, children }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start start', 'end start'],
  });
  const imageY = useTransform(scrollYProgress, [0, 1], ['0%', '14%']);
  const imageScale = useTransform(scrollYProgress, [0, 1], [1.02, 1.1]);

  return (
    <div ref={containerRef} className={className}>
      <motion.img
        src={src}
        alt={alt}
        fetchPriority="high"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={onError}
        style={{ y: imageY, scale: imageScale }}
        className="absolute inset-0 w-full h-full object-cover object-center gatan-hero-kenburns"
      />
      <div
        className="absolute inset-0"
        style={{ background: overlayGradient }}
      />
      {children}
    </div>
  );
};

