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
  heroBreakfast:
    'https://lh3.googleusercontent.com/aida/ALJJyrCRREisPr6r05M0admqenZBuLkBusPljTop4baDFqQKYB4v57r6AJfX6vOhaMHuMaFXsAeifcDPFSxNd3RxZP1k7SYeiyO8Nc5aSzA8A-UNmYLKVVT8NYLRU_bWGsvHJ_7EPW-0tph0GX-tI7OuYWMvG5Ho7370Kcu7oiFU2E72UQX_CTN9qeieUxjQDpXeCRZlBIf6Q-2q30uIhe4pNuCScQuKjRPrG3FjtBppuBzOuSpEihiGrmMrMnQe',
  brandStoryBaker:
    'https://lh3.googleusercontent.com/aida/ALJJyrBWdUtGtdX5kjQEIVaz3YXk11eq0GD-2gtDdoNrLbIfzcsxMZLY1CVwRnRBscIo_0JMQujhadZTsYXDAjah0Mdlr8-Qmop0grVcYmb-2_BYYIbJ8sz5nqaVyACnVw6zxXSiXO2jVxrBm-BfId9rMXo4oioHQdVlawTNWn9W51ZhdMW6gBH9W8NtBxnpcHRaL95Ihn5I9yX1aiiIlafzzMeMmFpl1g5hnfN4VYexu8HvneyYHS71e1JOvQ',
  packagingBox:
    'https://lh3.googleusercontent.com/aida/ALJJyrCpcsFH1kgmxvYebVBdH3Ikk0kFtfTDUDyabEmSyX6Y5YmQEF5gJNRBPP8e7uwq7nPZXHVu9o--qIVSWYBLv2eGIDHkkQCV3jeIEf4RpD7Gf5Luj7SG40T-7pIXukOqZ8htlfaF_fEsj4kKnEvmct3hZyN6LZuGvvoEPgqYyasqynAuO1nZDV54ZFAGNbrN8eIYOJSiThZEgP4CvyJAvc0TkSMooqhbJ432CnCOupKplscSx0hvFy52MinVqUQ',
  catBread:
    'https://lh3.googleusercontent.com/aida/ALJJyrB7NDz_saWwpcU-KbKqjGaIdwuzvA829X0Mlu4C1DgP0wNUceq4r0Etv52zhgZyQQNHcz-XJ1b-LVRno3F-ZkLPdue1dU1W9_0XcpWqDaKPjidVf1DnBYarEShWKS8zazLYEMiuGEm5yuaWIiVpGSSP4Uo-bAxeF1afp4UQEHm9dReInX8oC8M6S4Gphs_nFUzdrovjFj1CerOnhnygpgv0lpazcAVPKQgM8q1_Y77Li4oQ',
  catPastry:
    'https://lh3.googleusercontent.com/aida/ALJJyrCbA-L2ur0px9KcCqpfRPX-w1ThrBMjj5hKhHB9YuuI1sHyglWYh-kh6P34GyEJBN_rtfvC2qj3h-xMa5gm2UCW5tPlgPCRHg-XvSOeoISz0fzP5D3lPYP2u8TyGhledYfT0fz2EmkYRXU9sQuUrR6xoP6WvtbCp8s0Y_8_gv7fiKTotbjdVPdLDFyajN_9poLbCHNTf7Jv23Uw5mf8DvvqZlHiFwoOtMtsmhoEVXHKESRVBg',
  catCake:
    'https://lh3.googleusercontent.com/aida/ALJJyrB3eKyQNXaqmpsuigwikEgM1BVrkOjtEDTB5jhArVDHVTufP_T_eC1lt7QhVu1dt_G-6kdGPpUyaEuCDIKwHHwXlp1dBpFI7n-ZkpDb8jDvh4gLNZruHAf_km_o5q0s2e1qjrFhD5twIsLO7e2HYwsS0ClFhT34TnpuCm1hktFmgUHowqADVfjLAaEK23pOaZlk_7ZFXY6JJqm6-uQgyGukJ3NjaD_7JcTROEIcUoXTzA',
  catFingerfood:
    'https://lh3.googleusercontent.com/aida/ALJJyrA7s7PcB6p-Z27-XvPYt2F6s0VOZ-20aNGjRZtwr3hCOI3AHVryYJsXUcwhlVNp5bK0NW1vlDefF0eIxh_vZCUfbZ_uo_Zxf6tDqaM-lsZ6n0lpLdEahTtWdnVGej6L-tQsBmxquNc4WelZGBFLfGwdXav-10X8XYpz9vvQeCJFGsOwIAaLVj0IPl0dyZnleF7oLzYXoqt-wnOHWjuyeE2ngErTRYMrJ84TxD263yk8hzAObNi-C0fI',
  catSandwich:
    'https://lh3.googleusercontent.com/aida/ALJJyrCTiZuU4mp1utEPUeXbm6d3zmH9wVZsCHej41sMqmVbUrW2o2eHq-XO4wfkE4mWLwfyFZO2Dtw11ftiaVFq2OP9qqfIhrykbaJZEn0eEbJPxv9_ntApNz3rKwB4lswY0YHjxaL_eLretEj2HwdynkXBBgWY_Ya7QJxBUuTaZl7s-RNIkQ5806R_JmWP-TELgL6vekazG1ieSqKOwFQIlh2qpU-GDGfpz_J1IzSJoylFCRD7FiE',
  catCafe:
    'https://lh3.googleusercontent.com/aida/ALJJyrDV8Qjl7qYBojBu77C8Y6ahPuTjJRP0Ryxigb5o3bmMTKEDmDaAGF0Tk2RJesKp0WQEjHp7ne81ebZp--FzNOUUtH1cX8BqOztDzETpYWW9jeYRQ7ttd2t38U2loBM5seigS2OTQ34vfOAJ3BQyXH6zbqdPSqRVELHDAGmgMhbG_WUgmcrLi6jzpkH4h0wiUwT8X1qKqOl-4PYfCJB_z92sAmXDbTcdNPI2iJaeA4sqiNQHxH4A7AL_SWM',
  almondCroissant:
    'https://lh3.googleusercontent.com/aida/ALJJyrDeCvFlajwZkAoR3HGuIF7VHwpBdcGviAEXDGs5FU7bavwyQCpdzwi8SqeYTj4KMg4n7fFWDdiBcf5qLdw4kDy0KShvfLCgTaPfTb4KqC6JxnXtETOj6u8JL71DeHCiCP4U-sYbDbHyOFj6wVPtwaeiLlZ6rZYWSQ7AoPpAXRMS3umOy5Gq12xASaG7ceYHDWwpOygZvfpLHN1BDZvRWBOnj6PVR_GztnSwiWm23OBU5d_dnxFg3aKcbpFAOX3Yqg',
  rusticSourdough:
    'https://lh3.googleusercontent.com/aida/ALJJyrDS8CX-DjH2iDc46Cx1SO0ZBEK7BmfTRf_vNXKmCra7jrHmtpVXjao7eZxXGUjnCzBWMdr12iKVBt3TZyRydzSzoIXCKaAui9HMTUsjPrfRDmEZO20VeYsXt0pFgadDzceRAqnauu9sC_YdDGHxISzlaw7_1dKSxJI9m5X3qrbinF0impQkVz92HGrv5FbJfRbm00ugfCJSbJQL4mLTwEbcPGufZYEXH8fzd5ba3cTdreldy39qcXhFsK1IC2WCQjA',
  pistachioEclair:
    'https://lh3.googleusercontent.com/aida/ALJJyrAPCuBCupIEt6IHelk3dCZWn1x4BdZrgtzU_jfHv9xi8uqLloHuqMSdNZsmOj2wqDR4-bxlDG0Bn12-EWxLwvkUWReg5QNbdGRymlRkRX-v1cX9MNKHBDXME8bOpk21lDdg8fbVX_AY3l4A5sjrqquFFpABexy-1QWwjm73PLihrzPJr64bGg2cJsQV3dS2-QzkVJCk7_JWaSvytnYyYuTTO1tjAmYSU3YR_bb5lc2C1fX4wCGTxK4lCpyGi-aO',
  figHoneyTart:
    'https://lh3.googleusercontent.com/aida/ALJJyrCpmnYA5mNXhi2Bz6GESTIuPdPxXozdGW6ukXqezlBZ5zYiBuYYqoDOBCkLYxtuGJl6sc3Vj8MbTgZvvq4dHXStIIjhDkcbmpHtWIFRMg187JGk8FdzeQkHdA_-w4IK8W9tjmxuD_Rp6JSUgd6E--OJQfzQWJ_5QJgdoPsPz6FNW21leC_W6WqH5VSyZlh1sXY15og03Prm5R3ZjUji3xf0OEAEVzI4lsbDyAJwMqNLHV_LmC1Ehg',
} as const;

export const GATAN_STUDIO_ASSETS = {
  shopHero: STITCH_PHOTO_URLS.heroBreakfast,
  shopHeroLocalFallback: defaultShopHero,
  menuCover: STITCH_PHOTO_URLS.catCafe,
  menuCoverLocalFallback: defaultMenuCover,
  breadCraft: STITCH_PHOTO_URLS.brandStoryBaker,
  breadCraftLocalFallback: craftBreadPhoto,
  pastryShowcase: STITCH_PHOTO_URLS.catPastry,
  pastryShowcaseLocalFallback: pastryShowcasePhoto,
  coffeeBar: STITCH_PHOTO_URLS.catCafe,
  coffeeBarLocalFallback: coffeeBarPhoto,
  packagingBox: STITCH_PHOTO_URLS.packagingBox,
} as const;

export const GATAN_STITCH_GALLERY = [
  {
    id: 'almond-croissant',
    src: STITCH_PHOTO_URLS.almondCroissant,
    fallback: pastryShowcasePhoto,
    captionFa: 'کروسان کره‌ای بادام — پخت تازه هر صبح',
    captionEn: 'Almond Butter Croissant — Fresh morning bake',
  },
  {
    id: 'packaging-box',
    src: STITCH_PHOTO_URLS.packagingBox,
    fallback: defaultShopHero,
    captionFa: 'بسته‌بندی اختصاصی هدیه و ارسال امن گاتان',
    captionEn: 'Signature GATTAN gift & safe delivery box',
  },
  {
    id: 'sourdough-loaf',
    src: STITCH_PHOTO_URLS.rusticSourdough,
    fallback: craftBreadPhoto,
    captionFa: 'نان خمیرترش ۲۴ ساعته در تنور سنگی',
    captionEn: '24-hour natural sourdough from the stone hearth',
  },
  {
    id: 'pistachio-eclair',
    src: STITCH_PHOTO_URLS.pistachioEclair,
    fallback: pastryShowcasePhoto,
    captionFa: 'اکلر پسته و شیرینی‌های دست‌ساز فرانسوی',
    captionEn: 'Handcrafted pistachio eclair & fine pâtisserie',
  },
] as const;

export const GATAN_CRAFT_PILLARS = [
  {
    id: 'bakery',
    image: STITCH_PHOTO_URLS.rusticSourdough,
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
    image: STITCH_PHOTO_URLS.pistachioEclair,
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
    image: STITCH_PHOTO_URLS.catCafe,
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
 * Matches a product/category without a custom ERP image to a cohesive GATTAN Stitch
 * photograph so the catalog never shows sterile empty placeholders.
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
    return { src: STITCH_PHOTO_URLS.catCafe, fallbackSrc: coffeeBarPhoto, isStudioFallback: true };
  }

  if (/(ساندویچ|پنینی|برگر|تست مرغ|بیکن|ژامبون|sandwich|panini|wrap|club)/i.test(hay)) {
    return { src: STITCH_PHOTO_URLS.catSandwich, fallbackSrc: craftBreadPhoto, isStudioFallback: true };
  }

  if (/(فینگر|مزه|سینی|پذیرایی|پارتی|رول|کیش|سمبوسه|finger|savory|canape|tray|catering|quiche)/i.test(hay)) {
    return { src: STITCH_PHOTO_URLS.catFingerfood, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
  }

  if (/(کیک|چیزکیک|چیز کیک|تولد|دسر|تیرامیسو|براونی|cake|cheesecake|tiramisu|dessert|brownie)/i.test(hay)) {
    return { src: STITCH_PHOTO_URLS.catCake, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
  }

  if (/(تارت|اکلر|ماکارون|پسته|شیرینی|کوکی|پای|میل‌فوی|tart|eclair|macaron|pastry|cookie|pie)/i.test(hay)) {
    if (/(تارت|انجیر|میوه|tart|fig)/i.test(hay)) {
      return { src: STITCH_PHOTO_URLS.figHoneyTart, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
    }
    if (/(اکلر|پسته|eclair|pistachio)/i.test(hay)) {
      return { src: STITCH_PHOTO_URLS.pistachioEclair, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
    }
    return { src: STITCH_PHOTO_URLS.catPastry, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
  }

  if (/(کروسان|دنش|رول دارچین|پین|croissant|danish|viennoiserie)/i.test(hay)) {
    return { src: STITCH_PHOTO_URLS.almondCroissant, fallbackSrc: craftBreadPhoto, isStudioFallback: true };
  }

  if (
    /(نان|باگت|تست|خمیر|سیمیت|فوکاچیا|بریوش|چاباتا|بیکری|صبحانه|bread|sourdough|baguette|bakery|brioche|bun|loaf)/i.test(
      hay
    )
  ) {
    return { src: STITCH_PHOTO_URLS.catBread, fallbackSrc: craftBreadPhoto, isStudioFallback: true };
  }

  return { src: STITCH_PHOTO_URLS.catPastry, fallbackSrc: pastryShowcasePhoto, isStudioFallback: true };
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

