/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared high-craft editorial imagery, theme derivation, fine-line brand motifs,
 * and animated order progress visuals for Gatan's customer-facing
 * Online Storefront (/shop) and Digital Menu (/menu).
 */

import React from 'react';
import { motion } from 'motion/react';
import defaultShopHero from '../assets/images/gatan_shop_hero_artisan_1795994291684.jpg';
import defaultMenuCover from '../assets/images/gatan_cafe_menu_cover_1795330536825.jpg';
import craftBreadPhoto from '../assets/images/gatan_craft_bread_story_1795994292305.jpg';
import pastryShowcasePhoto from '../assets/images/gatan_pastry_showcase_1795994292488.jpg';
import coffeeBarPhoto from '../assets/images/gatan_coffee_bar_craft_1795994293781.jpg';
import type { FulfillmentType, OnlineOrderStatus } from '../shared/onlineStore';

export const GATAN_STUDIO_ASSETS = {
  shopHero: defaultShopHero,
  menuCover: defaultMenuCover,
  breadCraft: craftBreadPhoto,
  pastryShowcase: pastryShowcasePhoto,
  coffeeBar: coffeeBarPhoto,
} as const;

export const GATAN_CRAFT_PILLARS = [
  {
    id: 'bakery',
    image: craftBreadPhoto,
    eyebrowFa: 'نانوایی دست‌ساز',
    eyebrowEn: 'Artisan Boulangerie',
    titleFa: 'پخت تازه هر صبح با خمیرترش طبیعی',
    titleEn: 'Baked fresh every morning with natural sourdough',
    descFa: 'نان‌های اروپایی، کروسان کره‌ای و وینوزری لایه‌لایه با تخمیر آرام و کره تازه.',
    descEn: 'Slow-fermented country loaves and laminated butter viennoiserie straight from the stone oven.',
  },
  {
    id: 'patisserie',
    image: pastryShowcasePhoto,
    eyebrowFa: 'شیرینی و فینگرفود',
    eyebrowEn: 'Fine Pâtisserie & Fingerfood',
    titleFa: 'طعم‌های اصیل در قالبی ظریف و مدرن',
    titleEn: 'Refined pastries and savory party bites',
    descFa: 'اکلر پسته، تارت میوه‌ای تازه و سینی‌های فینگرفود مجلسی آماده پذیرایی.',
    descEn: 'Pistachio eclairs, seasonal fruit tartlets, and curated savory trays crafted for gatherings.',
  },
  {
    id: 'cafe',
    image: coffeeBarPhoto,
    eyebrowFa: 'بار قهوه تخصصی',
    eyebrowEn: 'Specialty Coffee Bar',
    titleFa: 'رست تازه و عصاره‌گیری دقیق هر فنجان',
    titleEn: 'Small-batch roasts, poured with precision',
    descFa: 'انواع اسپرسو، نوشیدنی‌های سرد و گرم کافه هماهنگ با طعم شیرینی‌های روز گاتان.',
    descEn: 'Balanced espresso drinks and cold brews crafted to pair effortlessly with our daily bake.',
  },
] as const;

/**
 * Matches a product/category without a custom ERP image to a cohesive Gatan
 * studio photograph so the catalog never shows sterile empty placeholders.
 */
export function resolveCategoryStudioArtwork(
  productName = '',
  categoryName = ''
): { src: string; isStudioFallback: true } {
  const hay = `${productName} ${categoryName}`.toLowerCase();

  if (
    /(قهوه|اسپرسو|لاته|کاپوچینو|موکا|آمریکانو|چای|دمنوش|نوشیدنی|شیک|آیس|سرد|کافه|ماچا|هات|coffee|espresso|latte|tea|drink|bar|cafe|mocha|matcha)/i.test(
      hay
    )
  ) {
    return { src: coffeeBarPhoto, isStudioFallback: true };
  }

  if (
    /(نان|کروسان|باگت|تست|خمیر|سیمیت|فوکاچیا|بریوش|چاباتا|بیکری|صبحانه|bread|sourdough|croissant|baguette|bakery|brioche|danish|bun)/i.test(
      hay
    )
  ) {
    return { src: craftBreadPhoto, isStudioFallback: true };
  }

  return { src: pastryShowcasePhoto, isStudioFallback: true };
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
  const bgRgb = parseHexColor(bgHex, { r: 247, g: 243, b: 236 });
  const inkRgb = parseHexColor(inkHex, { r: 45, g: 31, b: 23 });
  const accentRgb = parseHexColor(accentHex, { r: 169, g: 113, b: 61 });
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
          { key: 'preparing', label: 'آماده‌سازی' },
          { key: 'out_for_delivery', label: 'ارسال با پیک' },
          { key: 'delivered', label: 'تحویل شد' },
        ]
      : [
          { key: 'new', label: 'ثبت سفارش' },
          { key: 'confirmed', label: 'تأیید شعبه' },
          { key: 'preparing', label: 'آماده‌سازی' },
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

  return (
    <div className="py-2">
      <div className="relative">
        {/* Track */}
        <div
          className="absolute top-3.5 inset-x-4 h-[2px] rounded-full"
          style={{ backgroundColor: hairlineColor }}
        />
        {/* Animated Fill (RTL right-to-left) */}
        <motion.div
          className="absolute top-3.5 right-4 h-[2px] rounded-full origin-right"
          style={{ backgroundColor: accentColor, width: 'calc(100% - 2rem)' }}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: Math.max(0.05, progressPercent / 100) }}
          transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1] }}
        />

        <div className="relative grid grid-cols-5 gap-1">
          {steps.map((step, idx) => {
            const reached = idx <= activeIdx;
            const current = idx === activeIdx;
            return (
              <div key={step.key} className="flex flex-col items-center text-center gap-2">
                <motion.div
                  initial={false}
                  animate={{
                    scale: current ? 1.12 : 1,
                    backgroundColor: reached ? inkColor : '#FAF6EF',
                    borderColor: reached ? inkColor : hairlineColor,
                  }}
                  transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                  className="w-7 h-7 rounded-full border-[1.5px] flex items-center justify-center text-[11px] font-bold"
                  style={{ color: reached ? '#FAF6EF' : inkColor }}
                >
                  {reached ? (
                    <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none">
                      <motion.path
                        d="M3.5 8.2L6.6 11.2L12.5 5"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        initial={{ pathLength: 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ duration: 0.35, delay: idx * 0.06 }}
                      />
                    </svg>
                  ) : (
                    <span className="opacity-45 text-[10px]">{idx + 1}</span>
                  )}
                </motion.div>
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
