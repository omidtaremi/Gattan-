/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Public Digital Café Menu (/menu, /menu/:branchSlug)
 * Editorial luxury boulangerie & patisserie experience with bespoke studio photography,
 * spring-driven category glides, scroll parallax hero, and bilingual FA/EN typography.
 */

import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'motion/react';
import { Search, X, RefreshCw, ArrowUpLeft, ArrowUpRight, ShoppingBag } from 'lucide-react';
import {
  ALLERGEN_OPTIONS,
  DIETARY_OPTIONS,
  buildPublicDigitalMenuPayload,
  type DigitalMenuLanguage,
  type PublicDigitalMenuPayload,
  type PublicMenuCategory,
  type PublicMenuProduct,
} from '../shared/digitalMenu';
import { fetchPublicDigitalMenu } from '../services/postgresSyncService';
import { getLocalBranches, loadDatabaseAsync } from '../db';
import { DEFAULT_BRANCH_ID } from '../shared/branches';
import { toPersianDigits } from '../utils/persianUtils';
import {
  GATAN_STUDIO_ASSETS,
  GATAN_CRAFT_PILLARS,
  GatanWheatEmblem,
  ParallaxHeroFrame,
  deriveEditorialTheme,
  resolveCategoryStudioArtwork,
} from './PublicEditorialVisuals';
import { OfflineStatusBanner, PWAInstallButton } from './ui/PWAInstallButton';
import {
  ROUTE_SEO_DEFAULTS,
  applyPageSeo,
  buildMenuJsonLd,
  type SeoMenuSectionItem,
} from '../utils/seo';

const LANG_STORAGE_KEY = 'gatan_public_menu_lang';

const EASE_EDITORIAL = [0.16, 1, 0.3, 1] as const;

const UI_COPY = {
  fa: {
    allCategories: 'همه',
    searchPlaceholder: 'جستجو در منو، نام نان، شیرینی یا نوشیدنی...',
    searchAria: 'جستجو در منو',
    clearSearch: 'پاک کردن جستجو',
    featuredTitle: 'پیشنهاد سرآشپز',
    featuredSubtitle: 'منتخب روزانه گاتان',
    craftSubtitle: 'داستان پخت و کافه',
    craftTitle: 'هنر پخت تازه و طعم اصیل',
    unavailableLabel: 'موقتاً ناموجود',
    featuredLabel: 'پیشنهاد ویژه',
    currencyToman: 'تومان',
    currencyRial: 'ریال',
    unitPiece: 'عدد',
    unitKg: 'کیلوگرم',
    weightUnit: 'گرم',
    priceAskWaiter: 'استعلام از سالن',
    allergensTitle: 'مواد حساسیت‌زا',
    dietaryTitle: 'ویژگی‌ها',
    closeModal: 'بستن',
    emptySearchTitle: 'موردی یافت نشد',
    emptySearchBody: 'عبارت دیگری جستجو کنید یا دسته‌بندی دیگری را ببینید.',
    resetFilters: 'نمایش تمام منو',
    emptyMenuTitle: 'منو در حال آماده‌سازی است',
    emptyMenuBody: 'برای آشنایی با محصولات تازه امروز، از همکاران سالن راهنمایی بخواهید.',
    disabledTitle: 'منوی دیجیتال موقتاً در دسترس نیست',
    disabledBody: 'لطفاً برای مشاهده منوی امروز با همکاران سالن گفتگو بفرمایید.',
    errorTitle: 'خطا در بارگذاری منو',
    retry: 'تلاش مجدد',
    loadingText: 'در حال آماده‌سازی منو...',
    perUnitPrefix: 'هر',
    orderOnline: 'سفارش آنلاین',
    orderOnlineFromDetail: 'سفارش آنلاین از فروشگاه گاتان',
    viewDetails: 'جزئیات',
    itemsCountSuffix: 'محصول',
    exploreMenu: 'مشاهده منو',
  },
  en: {
    allCategories: 'All',
    searchPlaceholder: 'Search breads, pastries, or specialty coffee...',
    searchAria: 'Search menu',
    clearSearch: 'Clear search',
    featuredTitle: "Chef's Selection",
    featuredSubtitle: 'Daily artisanal highlights',
    craftSubtitle: 'Our Craft',
    craftTitle: 'Baked Fresh Every Morning',
    unavailableLabel: 'Unavailable',
    featuredLabel: 'Signature',
    currencyToman: 'Toman',
    currencyRial: 'IRR',
    unitPiece: 'pc',
    unitKg: 'kg',
    weightUnit: 'g',
    priceAskWaiter: 'Ask server',
    allergensTitle: 'Allergens',
    dietaryTitle: 'Notes',
    closeModal: 'Close',
    emptySearchTitle: 'No matching items',
    emptySearchBody: 'Try a different keyword or browse another category.',
    resetFilters: 'View full menu',
    emptyMenuTitle: 'Our menu is being curated',
    emptyMenuBody: 'Please ask our café team about today’s freshly baked selection.',
    disabledTitle: 'Digital menu is temporarily paused',
    disabledBody: 'Please ask a member of our café team for today’s menu.',
    errorTitle: 'Unable to load the menu',
    retry: 'Try again',
    loadingText: 'Preparing the menu...',
    perUnitPrefix: 'per',
    orderOnline: 'Order Online',
    orderOnlineFromDetail: 'Order online from Gatan Shop',
    viewDetails: 'Details',
    itemsCountSuffix: 'items',
    exploreMenu: 'Explore Menu',
  },
} as const;

function getSavedLanguage(): DigitalMenuLanguage | null {
  try {
    const val = localStorage.getItem(LANG_STORAGE_KEY);
    if (val === 'fa' || val === 'en') return val;
  } catch {
    // ignore storage restriction
  }
  return null;
}

function saveLanguage(lang: DigitalMenuLanguage): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // ignore storage restriction
  }
}

function getAllergenLabel(id: string, lang: DigitalMenuLanguage): string {
  const found = ALLERGEN_OPTIONS.find((a) => a.id === id);
  if (!found) return id;
  return lang === 'en' ? found.labelEn : found.labelFa;
}

function getDietaryLabel(id: string, lang: DigitalMenuLanguage): string {
  const found = DIETARY_OPTIONS.find((d) => d.id === id);
  if (!found) return id;
  return lang === 'en' ? found.labelEn : found.labelFa;
}

export default function PublicDigitalMenu({ branchParam }: { branchParam?: string } = {}) {
  const [menu, setMenu] = useState<PublicDigitalMenuPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lang, setLang] = useState<DigitalMenuLanguage>(() => getSavedLanguage() || 'fa');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeProduct, setActiveProduct] = useState<PublicMenuProduct | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [failedProductImages, setFailedProductImages] = useState<Record<string, boolean>>({});
  const [failedFallbackImages, setFailedFallbackImages] = useState<Record<string, boolean>>({});

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const tabButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const menuSectionRef = useRef<HTMLElement | null>(null);

  const loadMenu = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const apiRes = await fetchPublicDigitalMenu(branchParam);
      if (apiRes.ok && apiRes.mode === 'postgres' && apiRes.menu) {
        setMenu(apiRes.menu);
        if (!getSavedLanguage() && apiRes.menu.appearance.defaultLanguage) {
          setLang(apiRes.menu.appearance.defaultLanguage);
        }
        setLoading(false);
        return;
      }

      const localBranches = getLocalBranches();
      const needle = String(branchParam || '').trim().toLowerCase();
      const matchedBranch = needle
        ? localBranches.find(
            (b) => b.id.toLowerCase() === needle || b.slug.toLowerCase() === needle
          )
        : localBranches.find((b) => b.isDefault) || localBranches[0];
      const targetBranchId = matchedBranch?.id || DEFAULT_BRANCH_ID;
      const localDb = await loadDatabaseAsync(targetBranchId);
      const localMenu = buildPublicDigitalMenuPayload({
        periods: localDb.periods,
        productCategories: localDb.productCategories,
        products: localDb.products,
        digitalMenu: localDb.digitalMenu,
      });
      setMenu(localMenu);
      if (!getSavedLanguage() && localMenu.appearance.defaultLanguage) {
        setLang(localMenu.appearance.defaultLanguage);
      }
    } catch (err: any) {
      setError(err?.message || 'خطا در بارگذاری اطلاعات منو');
    } finally {
      setLoading(false);
    }
  }, [branchParam]);

  useEffect(() => {
    loadMenu();
  }, [loadMenu]);

  const theme = useMemo(
    () =>
      deriveEditorialTheme(
        menu?.appearance.backgroundColor || '#F7F3EC',
        menu?.appearance.primaryColor || '#2D1F17',
        menu?.appearance.secondaryColor || '#A9713D'
      ),
    [
      menu?.appearance.backgroundColor,
      menu?.appearance.primaryColor,
      menu?.appearance.secondaryColor,
    ]
  );

  // Isolate /menu completely from ERP dark/light global overrides & sync document body canvas
  useEffect(() => {
    const html = document.documentElement;
    const prevClasses = html.className;
    const prevDir = html.getAttribute('dir') || 'rtl';
    const prevLang = html.getAttribute('lang') || 'fa';
    const prevTitle = document.title;
    const prevBodyBg = document.body.style.backgroundColor;
    const prevBodyColor = document.body.style.color;

    html.classList.remove('dark', 'light');
    html.classList.add('public-menu-mode');

    return () => {
      html.className = prevClasses;
      html.setAttribute('dir', prevDir);
      html.setAttribute('lang', prevLang);
      document.title = prevTitle;
      document.body.style.backgroundColor = prevBodyBg;
      document.body.style.color = prevBodyColor;
    };
  }, []);

  useEffect(() => {
    document.body.style.backgroundColor = theme.canvas;
    document.body.style.color = theme.ink;
  }, [theme.canvas, theme.ink]);

  useEffect(() => {
    const html = document.documentElement;
    html.setAttribute('dir', lang === 'fa' ? 'rtl' : 'ltr');
    html.setAttribute('lang', lang);

    const sections: SeoMenuSectionItem[] = (menu?.categories || []).map((cat) => {
      const catItems = (menu?.products || []).filter((p) => p.categoryId === cat.id);
      return {
        name: cat.nameFa || cat.nameEn,
        description: cat.descriptionFa || undefined,
        items: catItems.map((item) => ({
          name: item.nameFa || item.nameEn,
          description: item.descriptionFa || undefined,
          priceRial: menu?.appearance.showPrices ? item.priceRial : undefined,
          isAvailable: item.isAvailable,
        })),
      };
    });

    const jsonLd = buildMenuJsonLd(
      {
        name: menu?.appearance.cafeNameFa || undefined,
        description: ROUTE_SEO_DEFAULTS.menu.description,
        addressFa: menu?.appearance.addressFa || undefined,
        phoneDisplay: menu?.appearance.phoneDisplay || undefined,
        instagramHandle: menu?.appearance.instagramHandle || undefined,
        imageUrl: menu?.appearance.coverImageUrl || undefined,
        logoUrl: menu?.appearance.logoUrl || undefined,
      },
      sections
    );

    applyPageSeo({
      title:
        lang === 'en'
          ? `${menu?.appearance.cafeNameEn || 'Gatan Cafe Shiraz'} — Digital Menu`
          : ROUTE_SEO_DEFAULTS.menu.title,
      description: ROUTE_SEO_DEFAULTS.menu.description,
      canonical: ROUTE_SEO_DEFAULTS.menu.canonical,
      robots: ROUTE_SEO_DEFAULTS.menu.robots,
      ogUrl: ROUTE_SEO_DEFAULTS.menu.canonical,
      ogImage: menu?.appearance.coverImageUrl || undefined,
      lang,
      dir: lang === 'fa' ? 'rtl' : 'ltr',
      jsonLd,
    });
  }, [lang, menu]);

  useEffect(() => {
    if (searchOpen) {
      const id = window.setTimeout(() => searchInputRef.current?.focus(), 80);
      return () => window.clearTimeout(id);
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!activeProduct) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveProduct(null);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeProduct]);

  const handleLanguageChange = (nextLang: DigitalMenuLanguage) => {
    setLang(nextLang);
    saveLanguage(nextLang);
  };

  const handleSelectCategory = (catId: string) => {
    setSelectedCategoryId(catId);
    const btn = tabButtonRefs.current[catId];
    if (btn) {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  };

  const t = UI_COPY[lang];
  const isRtl = lang === 'fa';
  const shopHref = branchParam ? `/?branch=${encodeURIComponent(branchParam)}` : '/';

  const getCategoryTitle = useCallback(
    (cat: PublicMenuCategory) => (lang === 'en' ? cat.nameEn || cat.nameFa : cat.nameFa),
    [lang]
  );

  const getCategoryDesc = useCallback(
    (cat: PublicMenuCategory) => (lang === 'en' ? cat.descriptionEn || '' : cat.descriptionFa || ''),
    [lang]
  );

  const getProductTitle = useCallback(
    (prod: PublicMenuProduct) => (lang === 'en' ? prod.nameEn || prod.nameFa : prod.nameFa),
    [lang]
  );

  const getProductDesc = useCallback(
    (prod: PublicMenuProduct) =>
      lang === 'en' ? prod.descriptionEn || prod.descriptionFa || '' : prod.descriptionFa || '',
    [lang]
  );

  const formatPrice = useCallback(
    (prod: PublicMenuProduct) => {
      if (!menu?.appearance.showPrices) return null;
      if (!prod.displayPrice || prod.displayPrice <= 0) {
        return { amount: t.priceAskWaiter, unit: '' };
      }
      const formattedNumber =
        lang === 'fa'
          ? toPersianDigits(prod.displayPrice.toLocaleString('en-US'))
          : prod.displayPrice.toLocaleString('en-US');
      const currency =
        menu.appearance.currencyMode === 'rial' ? t.currencyRial : t.currencyToman;
      return { amount: formattedNumber, unit: currency };
    },
    [lang, menu?.appearance.currencyMode, menu?.appearance.showPrices, t]
  );

  const formatUnitText = useCallback(
    (prod: PublicMenuProduct) => {
      const unitWord = prod.unit === 'کیلو' ? t.unitKg : t.unitPiece;
      const weightText =
        prod.weightGrams && prod.weightGrams > 0
          ? lang === 'fa'
            ? `${toPersianDigits(prod.weightGrams)} ${t.weightUnit}`
            : `${prod.weightGrams}${t.weightUnit}`
          : '';
      return weightText ? `${t.perUnitPrefix} ${unitWord} · ${weightText}` : `${t.perUnitPrefix} ${unitWord}`;
    },
    [lang, t]
  );

  const categoryMap = useMemo(() => {
    const map = new Map<string, PublicMenuCategory>();
    if (menu) {
      for (const c of menu.categories) map.set(c.id, c);
    }
    return map;
  }, [menu]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredProducts = useMemo(() => {
    if (!menu) return [];
    return menu.products.filter((prod) => {
      if (selectedCategoryId !== 'all' && prod.categoryId !== selectedCategoryId) return false;
      if (!normalizedQuery) return true;
      const cat = categoryMap.get(prod.categoryId);
      const haystack = [
        prod.nameFa,
        prod.nameEn,
        prod.descriptionFa,
        prod.descriptionEn,
        cat?.nameFa || '',
        cat?.nameEn || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [menu, selectedCategoryId, normalizedQuery, categoryMap]);

  const featuredProducts = useMemo(() => {
    if (!menu || !menu.appearance.showFeaturedSection) return [];
    if (normalizedQuery || selectedCategoryId !== 'all') return [];
    return menu.products.filter((p) => p.featured);
  }, [menu, normalizedQuery, selectedCategoryId]);

  const groupedSections = useMemo(() => {
    if (!menu) return [];
    const byCat = new Map<string, PublicMenuProduct[]>();
    for (const p of filteredProducts) {
      const key = p.categoryId || '__uncategorized__';
      const arr = byCat.get(key) || [];
      arr.push(p);
      byCat.set(key, arr);
    }

    const sections: Array<{
      id: string;
      title: string;
      description: string;
      products: PublicMenuProduct[];
    }> = [];

    for (const cat of menu.categories) {
      const items = byCat.get(cat.id);
      if (items && items.length > 0) {
        sections.push({
          id: cat.id,
          title: getCategoryTitle(cat),
          description: getCategoryDesc(cat),
          products: items,
        });
        byCat.delete(cat.id);
      }
    }

    for (const [key, items] of byCat.entries()) {
      if (items.length > 0) {
        sections.push({
          id: key,
          title: lang === 'en' ? 'More' : 'سایر موارد',
          description: '',
          products: items,
        });
      }
    }

    return sections;
  }, [menu, filteredProducts, getCategoryTitle, getCategoryDesc, lang]);

  // Loading Skeleton
  if (loading) {
    return (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="min-h-screen flex flex-col"
        style={{ backgroundColor: theme.canvas, color: theme.ink }}
      >
        <div className="max-w-6xl w-full mx-auto px-5 sm:px-8 py-6 flex items-center justify-between">
          <div className="h-5 w-36 rounded-md animate-pulse" style={{ backgroundColor: theme.surfaceSoft }} />
          <div className="h-9 w-28 rounded-lg animate-pulse" style={{ backgroundColor: theme.surfaceSoft }} />
        </div>
        <div className="max-w-6xl w-full mx-auto px-5 sm:px-8 space-y-8">
          <div className="h-64 sm:h-80 rounded-[26px] animate-pulse" style={{ backgroundColor: theme.surfaceSoft }} />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div
                key={n}
                className="rounded-[20px] overflow-hidden"
                style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
              >
                <div className="aspect-[4/3] animate-pulse" style={{ backgroundColor: theme.surfaceSoft }} />
                <div className="p-5 space-y-3">
                  <div className="h-4 w-2/3 rounded animate-pulse" style={{ backgroundColor: theme.surfaceSoft }} />
                  <div className="h-3 w-full rounded animate-pulse" style={{ backgroundColor: theme.surfaceSoft }} />
                  <div className="h-4 w-1/3 rounded animate-pulse mt-3" style={{ backgroundColor: theme.surfaceSoft }} />
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-center text-xs py-10" style={{ color: theme.inkSubtle }}>
          {t.loadingText}
        </p>
      </div>
    );
  }

  // Error State
  if (error || !menu) {
    return (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="min-h-screen flex items-center justify-center p-6"
        style={{ backgroundColor: theme.canvas, color: theme.ink }}
      >
        <div className="max-w-sm w-full text-center space-y-5">
          <GatanWheatEmblem className="w-10 h-10 mx-auto opacity-60" color={theme.accent} />
          <h1 className="text-xl font-semibold">{t.errorTitle}</h1>
          {error && (
            <p className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={loadMenu}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium cursor-pointer transition-transform active:scale-[0.98]"
            style={{ backgroundColor: theme.ink, color: theme.buttonText }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t.retry}</span>
          </button>
        </div>
      </div>
    );
  }

  // Disabled State
  if (!menu.enabled) {
    return (
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="min-h-screen flex flex-col items-center justify-center p-8 text-center"
        style={{ backgroundColor: theme.canvas, color: theme.ink }}
      >
        <div className="max-w-md w-full space-y-5">
          <GatanWheatEmblem className="w-10 h-10 mx-auto" color={theme.accent} />
          <h1
            className={`font-semibold ${
              lang === 'en' ? 'menu-display-en text-4xl tracking-wide' : 'menu-display-fa text-2xl'
            }`}
          >
            {lang === 'en' ? menu.appearance.cafeNameEn : menu.appearance.cafeNameFa}
          </h1>
          <p className="text-sm font-medium">{t.disabledTitle}</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
            {t.disabledBody}
          </p>
          <div className="pt-2 flex items-center justify-center gap-4">
            <a
              href={shopHref}
              className="px-5 py-2.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-90"
              style={{ backgroundColor: theme.ink, color: theme.buttonText }}
            >
              {t.orderOnline}
            </a>
            <button
              type="button"
              onClick={() => handleLanguageChange(lang === 'fa' ? 'en' : 'fa')}
              className="text-xs font-medium underline underline-offset-4 cursor-pointer"
              style={{ color: theme.accent }}
            >
              {lang === 'fa' ? 'English' : 'فارسی'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const cafeTitle = lang === 'en' ? menu.appearance.cafeNameEn : menu.appearance.cafeNameFa;
  const cafeTagline = lang === 'en' ? menu.appearance.taglineEn : menu.appearance.taglineFa;
  const cafeHours = lang === 'en' ? menu.appearance.hoursEn : menu.appearance.hoursFa;
  const cafeAddress = lang === 'en' ? menu.appearance.addressEn : menu.appearance.addressFa;
  const waiterNotice = lang === 'en' ? menu.appearance.waiterNoticeEn : menu.appearance.waiterNoticeFa;
  const resolvedCoverSrc =
    menu.appearance.coverImageUrl && !coverFailed
      ? menu.appearance.coverImageUrl
      : GATAN_STUDIO_ASSETS.shopHero;

  const renderProductVisual = (
    product: PublicMenuProduct,
    title: string,
    aspectClass = 'aspect-[4/3]'
  ) => {
    const cat = categoryMap.get(product.categoryId);
    const hasUploaded = Boolean(product.imageUrl) && !failedProductImages[product.id];
    const studioFallback = resolveCategoryStudioArtwork(
      `${product.nameFa} ${product.nameEn}`,
      `${cat?.nameFa || ''} ${cat?.nameEn || ''}`
    );
    const fallbackFailed = Boolean(failedFallbackImages[product.id]);

    return (
      <div
        className={`relative ${aspectClass} w-full overflow-hidden`}
        style={{ backgroundColor: theme.surfaceSoft }}
      >
        {hasUploaded ? (
          <img
            src={product.imageUrl}
            alt={
              lang === 'en'
                ? `${title} | Gatan Cafe Shiraz Menu`
                : `${title} | منوی دیجیتال کافه گاتان شیراز`
            }
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() =>
              setFailedProductImages((prev) => ({ ...prev, [product.id]: true }))
            }
            className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.055] ${
              !product.isAvailable ? 'grayscale-[45%]' : ''
            }`}
          />
        ) : !fallbackFailed ? (
          <>
            <img
              src={studioFallback.src}
              alt={
                lang === 'en'
                  ? `${title} | Gatan Cafe Shiraz Menu`
                  : `${title} | منوی دیجیتال کافه گاتان شیراز`
              }
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() =>
                setFailedFallbackImages((prev) => ({ ...prev, [product.id]: true }))
              }
              className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.055] ${
                !product.isAvailable ? 'grayscale-[45%]' : 'brightness-[0.96] contrast-[0.98]'
              }`}
            />
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'linear-gradient(180deg, rgba(28,19,14,0.03) 0%, rgba(28,19,14,0.28) 100%)',
              }}
            />
          </>
        ) : (
          <div
            className="w-full h-full flex flex-col items-center justify-center px-6 text-center select-none"
            style={{
              background: `linear-gradient(145deg, ${theme.placeholderStart} 0%, ${theme.placeholderEnd} 100%)`,
            }}
          >
            <GatanWheatEmblem className="w-9 h-9 opacity-40" color={theme.accent} />
            <span
              className={`mt-2 text-xs opacity-50 line-clamp-1 ${
                lang === 'en' ? 'menu-display-en text-sm italic tracking-wide' : 'font-medium'
              }`}
              style={{ color: theme.ink }}
            >
              {title}
            </span>
          </div>
        )}

        {/* Quiet frosted indicator strictly for unavailable state */}
        {!product.isAvailable && (
          <div
            className={`absolute top-3 ${
              isRtl ? 'right-3' : 'left-3'
            } px-2.5 py-1 rounded-lg text-[11px] font-medium backdrop-blur-md`}
            style={{
              backgroundColor: 'rgba(24, 16, 11, 0.78)',
              color: '#FAF6F0',
            }}
          >
            {t.unavailableLabel}
          </div>
        )}
      </div>
    );
  };

  const renderProductCard = (product: PublicMenuProduct, idx: number, compactFeatured = false) => {
    const title = getProductTitle(product);
    const description = getProductDesc(product);
    const price = formatPrice(product);
    const dietaryTexts = product.dietaryLabels
      .slice(0, 2)
      .map((id) => getDietaryLabel(id, lang));
    const cardKey = `${compactFeatured ? 'feat-' : ''}${product.id}`;

    return (
      <motion.article
        key={cardKey}
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.1 }}
        transition={{
          duration: 0.42,
          delay: Math.min(idx, 5) * 0.045,
          ease: EASE_EDITORIAL,
        }}
        whileHover={{ y: -4 }}
        onClick={() => setActiveProduct(product)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setActiveProduct(product);
          }
        }}
        className={`group rounded-[20px] overflow-hidden cursor-pointer focus-visible:outline-none flex flex-col transition-shadow duration-300 ${
          !product.isAvailable ? 'opacity-70' : ''
        } ${compactFeatured ? 'w-[282px] sm:w-[318px] shrink-0' : 'w-full'}`}
        style={{
          backgroundColor: theme.surface,
          boxShadow: theme.cardShadow,
        }}
      >
        {renderProductVisual(product, title, 'aspect-[4/3]')}

        <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            {product.featured && !compactFeatured && product.isAvailable && (
              <div
                className="text-[11px] font-medium tracking-wide"
                style={{ color: theme.accent }}
              >
                {t.featuredLabel}
              </div>
            )}

            <h3
              className={`leading-snug line-clamp-2 ${
                lang === 'en'
                  ? 'text-[17px] font-semibold tracking-[-0.015em]'
                  : 'text-[15.5px] sm:text-[16px] font-semibold'
              }`}
              style={{ color: theme.ink }}
            >
              {title}
            </h3>

            {description && (
              <p
                className="text-[12.5px] sm:text-[13px] leading-[1.7] line-clamp-2"
                style={{ color: theme.inkMuted }}
              >
                {description}
              </p>
            )}

            {dietaryTexts.length > 0 && (
              <p className="text-[11px] font-medium pt-0.5" style={{ color: theme.accent }}>
                {dietaryTexts.join(' · ')}
              </p>
            )}
          </div>

          <div
            className="flex items-baseline justify-between gap-3 pt-3"
            style={{ borderTop: `1px solid ${theme.hairline}` }}
          >
            {price ? (
              <div className="flex items-baseline gap-1.5 tabular-nums">
                <span
                  className="text-[16px] sm:text-[17px] font-bold tracking-tight"
                  style={{ color: theme.ink }}
                >
                  {price.amount}
                </span>
                {price.unit && (
                  <span className="text-[11.5px] font-medium" style={{ color: theme.accent }}>
                    {price.unit}
                  </span>
                )}
              </div>
            ) : (
              <span />
            )}

            <span className="text-[11px] tabular-nums shrink-0" style={{ color: theme.inkSubtle }}>
              {formatUnitText(product)}
            </span>
          </div>
        </div>
      </motion.article>
    );
  };

  const footerMetaItems: Array<{ key: string; node: React.ReactNode }> = [];
  if (cafeHours) footerMetaItems.push({ key: 'hours', node: <span>{cafeHours}</span> });
  if (menu.appearance.phoneDisplay) {
    footerMetaItems.push({
      key: 'phone',
      node: (
        <a
          href={`tel:${menu.appearance.phoneDisplay.replace(/[^+\d]/g, '')}`}
          className="hover:underline underline-offset-4 tabular-nums transition-opacity hover:opacity-80"
          dir="ltr"
        >
          {menu.appearance.phoneDisplay}
        </a>
      ),
    });
  }
  if (menu.appearance.instagramHandle) {
    footerMetaItems.push({
      key: 'ig',
      node: (
        <a
          href={`https://instagram.com/${encodeURIComponent(menu.appearance.instagramHandle)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:underline underline-offset-4 transition-opacity hover:opacity-80"
          dir="ltr"
        >
          @{menu.appearance.instagramHandle}
        </a>
      ),
    });
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="min-h-screen flex flex-col relative"
        style={{ backgroundColor: theme.canvas, color: theme.ink }}
      >
        {/* Subtle Warm Editorial Paper Grain */}
        <div
          className="pointer-events-none fixed inset-0 gatan-editorial-grain opacity-50 z-0"
          aria-hidden="true"
        />

        {/* Offline PWA Status Indicator */}
        <OfflineStatusBanner variant="editorial" />

        {/* ================= 3-ZONE EDITORIAL HEADER ================= */}
        <header className="relative z-20 w-full">
          <div className="max-w-6xl mx-auto h-16 sm:h-[74px] px-5 sm:px-8 flex items-center justify-between gap-6">
            {/* Zone 1: Single-line Brand Wordmark */}
            <div className="flex items-center gap-3 min-w-0 shrink-0">
              {menu.appearance.logoUrl && !logoFailed && (
                <img
                  src={menu.appearance.logoUrl}
                  alt={cafeTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="h-9 w-9 rounded-full object-cover shrink-0"
                />
              )}
              <span
                className={`whitespace-nowrap truncate max-w-[180px] sm:max-w-none ${
                  lang === 'en'
                    ? 'menu-display-en text-2xl sm:text-[26px] font-semibold tracking-wide'
                    : 'menu-display-fa text-[16px] sm:text-lg font-bold tracking-tight'
                }`}
                style={{ color: theme.ink }}
              >
                {cafeTitle}
              </span>
            </div>

            {/* Zone 2: Clean Typographic Navigation Utilities */}
            <div className="flex items-center gap-3 sm:gap-5">
              <PWAInstallButton
                variant="editorial"
                compact
                label={lang === 'en' ? 'Install App' : 'نصب اپ'}
              />
              <button
                type="button"
                onClick={() => {
                  if (searchOpen && searchQuery) setSearchQuery('');
                  setSearchOpen((prev) => !prev);
                }}
                aria-label={t.searchAria}
                aria-expanded={searchOpen}
                className="h-10 w-10 rounded-full flex items-center justify-center cursor-pointer transition-transform active:scale-95 hover:opacity-75"
                style={{ color: searchOpen ? theme.accent : theme.ink }}
              >
                {searchOpen ? <X className="h-[18px] w-[18px]" /> : <Search className="h-[18px] w-[18px]" />}
              </button>

              <div
                className="flex items-center gap-2 text-xs select-none"
                role="group"
                aria-label="Language switcher"
              >
                <button
                  type="button"
                  onClick={() => handleLanguageChange('fa')}
                  className="py-2 px-1 cursor-pointer transition-opacity whitespace-nowrap shrink-0"
                  style={{
                    color: lang === 'fa' ? theme.ink : theme.inkSubtle,
                    fontWeight: lang === 'fa' ? 700 : 400,
                  }}
                >
                  فارسی
                </button>
                <span aria-hidden="true" style={{ color: theme.hairline }}>
                  /
                </span>
                <button
                  type="button"
                  onClick={() => handleLanguageChange('en')}
                  className="py-2 px-1 cursor-pointer transition-opacity whitespace-nowrap shrink-0 tracking-wide"
                  style={{
                    color: lang === 'en' ? theme.ink : theme.inkSubtle,
                    fontWeight: lang === 'en' ? 600 : 400,
                  }}
                >
                  EN
                </button>
              </div>
            </div>

            {/* Zone 3: Single Primary Action */}
            <div className="shrink-0">
              <motion.a
                href={shopHref}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.97 }}
                transition={{ duration: 0.16 }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0"
                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>{t.orderOnline}</span>
              </motion.a>
            </div>
          </div>

          {/* Animated Collapsible Search Drawer */}
          <AnimatePresence initial={false}>
            {(searchOpen || searchQuery.length > 0) && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: EASE_EDITORIAL }}
                className="max-w-6xl mx-auto px-5 sm:px-8 pb-4"
              >
                <div className="relative max-w-xl">
                  <Search
                    className={`h-4 w-4 absolute top-1/2 -translate-y-1/2 pointer-events-none ${
                      isRtl ? 'right-4' : 'left-4'
                    }`}
                    style={{ color: theme.inkSubtle }}
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t.searchPlaceholder}
                    aria-label={t.searchPlaceholder}
                    className={`w-full h-11 rounded-xl text-sm focus:outline-none ${
                      isRtl ? 'pr-11 pl-10' : 'pl-11 pr-10'
                    }`}
                    style={{
                      backgroundColor: theme.surface,
                      color: theme.ink,
                      boxShadow: theme.cardShadow,
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label={t.clearSearch}
                      className={`h-8 w-8 rounded-full flex items-center justify-center absolute top-1/2 -translate-y-1/2 cursor-pointer transition-opacity hover:opacity-70 ${
                        isRtl ? 'left-2' : 'right-2'
                      }`}
                      style={{ color: theme.inkSubtle }}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </header>

        {/* ================= CINEMATIC PARALLAX EDITORIAL HERO ================= */}
        <section className="relative z-10 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-1 pb-7 sm:pb-9">
          <ParallaxHeroFrame
            src={resolvedCoverSrc}
            alt={
              lang === 'en'
                ? `${cafeTitle} — Digital Cafe & Bakery Menu`
                : 'منوی دیجیتال کافه گاتان شیراز — انواع نوشیدنی، نان و شیرینی تازه'
            }
            onError={() => setCoverFailed(true)}
            overlayGradient="linear-gradient(180deg, rgba(24, 16, 11, 0.08) 0%, rgba(24, 16, 11, 0.34) 48%, rgba(20, 13, 9, 0.86) 100%)"
            className="relative rounded-[26px] overflow-hidden min-h-[270px] sm:min-h-[370px] lg:min-h-[410px] flex items-end"
          >

            <div className="relative z-10 w-full p-6 sm:p-10 lg:p-12 text-[#FAF6F0] flex flex-col md:flex-row md:items-end justify-between gap-6">
              <div className="space-y-3 max-w-2xl">
                {cafeHours && (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.45, ease: EASE_EDITORIAL }}
                    className="text-[11.5px] sm:text-xs text-[#E8D5BC] tracking-wide"
                  >
                    {cafeHours}
                  </motion.div>
                )}

                <motion.h1
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.55, delay: 0.06, ease: EASE_EDITORIAL }}
                  className={`leading-[1.18] [text-wrap:balance] ${
                    lang === 'en'
                      ? 'menu-display-en text-4xl sm:text-5xl lg:text-[56px] font-medium tracking-wide'
                      : 'menu-display-fa text-2xl sm:text-4xl lg:text-[42px] font-bold'
                  }`}
                >
                  {cafeTitle}
                </motion.h1>

                {cafeTagline && (
                  <motion.p
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.55, delay: 0.14, ease: EASE_EDITORIAL }}
                    className="text-xs sm:text-[15px] text-[#F5EFE7]/90 max-w-xl leading-relaxed font-normal"
                  >
                    {cafeTagline}
                  </motion.p>
                )}
              </div>

              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.2, ease: EASE_EDITORIAL }}
                className="flex items-center gap-3 shrink-0"
              >
                <button
                  type="button"
                  onClick={() =>
                    menuSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  }
                  className="px-5 py-2.5 rounded-xl text-xs font-semibold backdrop-blur-md cursor-pointer transition-colors hover:bg-white/25 whitespace-nowrap"
                  style={{
                    backgroundColor: 'rgba(250, 246, 240, 0.16)',
                    border: '1px solid rgba(250, 246, 240, 0.28)',
                    color: '#FAF6F0',
                  }}
                >
                  {t.exploreMenu}
                </button>
              </motion.div>
            </div>
          </ParallaxHeroFrame>
        </section>

        {/* ================= STICKY SPRING-SLIDING CATEGORY BAR (<= 52px) ================= */}
        {menu.categories.length > 0 && (
          <nav
            aria-label="Menu categories"
            className="sticky top-0 z-30 backdrop-blur-xl"
            style={{
              backgroundColor: theme.canvasFrosted,
              borderBottom: `1px solid ${theme.hairline}`,
            }}
          >
            <div className="max-w-6xl mx-auto px-5 sm:px-8">
              <div
                className="flex items-center gap-7 sm:gap-9 overflow-x-auto no-scrollbar scroll-smooth"
                role="tablist"
              >
                {[{ id: 'all', label: t.allCategories }, ...menu.categories.map((c) => ({ id: c.id, label: getCategoryTitle(c) }))].map(
                  (tab) => {
                    const active = selectedCategoryId === tab.id;
                    return (
                      <button
                        key={tab.id}
                        ref={(el) => {
                          tabButtonRefs.current[tab.id] = el;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => handleSelectCategory(tab.id)}
                        className="relative shrink-0 h-[50px] inline-flex items-center text-[13.5px] sm:text-sm whitespace-nowrap cursor-pointer transition-colors duration-200 focus-visible:outline-none"
                        style={{
                          color: active ? theme.ink : theme.inkSubtle,
                          fontWeight: active ? 700 : 400,
                        }}
                      >
                        <span>{tab.label}</span>
                        {active && (
                          <motion.span
                            layoutId="menu-cat-indicator"
                            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                            className="absolute bottom-0 inset-x-0 h-[2.5px] rounded-full"
                            style={{ backgroundColor: theme.accent }}
                          />
                        )}
                      </button>
                    );
                  }
                )}
              </div>
            </div>
          </nav>
        )}

        {/* ================= MAIN MENU GALLERY ================= */}
        <main
          ref={menuSectionRef}
          className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-8 sm:pt-12 pb-6 space-y-14 sm:space-y-16"
        >
          {/* 1. Chef's Selection Horizontal Editorial Showcase */}
          {featuredProducts.length > 0 && (
            <section className="space-y-5">
              <div className="px-1 flex items-end justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-[11px] font-medium tracking-wider" style={{ color: theme.accent }}>
                    {t.featuredSubtitle}
                  </div>
                  <h2
                    className={`${
                      lang === 'en'
                        ? 'menu-display-en text-3xl sm:text-[36px] font-medium'
                        : 'menu-display-fa text-xl sm:text-2xl font-bold'
                    }`}
                    style={{ color: theme.ink }}
                  >
                    {t.featuredTitle}
                  </h2>
                </div>
              </div>

              <div className="flex gap-5 sm:gap-6 overflow-x-auto no-scrollbar pb-3 -mx-1 px-1">
                {featuredProducts.map((prod, idx) => renderProductCard(prod, idx, true))}
              </div>
            </section>
          )}

          {/* 2. Categorized Product Grid */}
          {menu.products.length === 0 ? (
            <div className="py-20 text-center space-y-3 max-w-sm mx-auto">
              <GatanWheatEmblem className="w-9 h-9 mx-auto opacity-60" color={theme.accent} />
              <h2 className="text-base font-semibold" style={{ color: theme.ink }}>
                {t.emptyMenuTitle}
              </h2>
              <p className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
                {t.emptyMenuBody}
              </p>
            </div>
          ) : groupedSections.length === 0 ? (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              className="py-16 text-center space-y-4 max-w-sm mx-auto"
            >
              <h2 className="text-base font-semibold" style={{ color: theme.ink }}>
                {t.emptySearchTitle}
              </h2>
              <p className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
                {t.emptySearchBody}
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedCategoryId('all');
                }}
                className="mt-2 px-5 py-2.5 rounded-xl text-xs font-medium cursor-pointer transition-opacity hover:opacity-85"
                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
              >
                {t.resetFilters}
              </button>
            </motion.div>
          ) : (
            <div className="space-y-14 sm:space-y-16">
              {groupedSections.map((section) => (
                <section key={section.id} className="space-y-5 sm:space-y-6">
                  <div className="px-1 space-y-1.5">
                    <div className="flex items-center gap-4">
                      <h2
                        className={`${
                          lang === 'en'
                            ? 'menu-display-en text-3xl sm:text-[36px] font-medium'
                            : 'menu-display-fa text-xl sm:text-2xl font-bold'
                        }`}
                        style={{ color: theme.ink }}
                      >
                        {section.title}
                      </h2>
                      <span
                        className="flex-1 h-[1px]"
                        style={{ backgroundColor: theme.hairline }}
                        aria-hidden="true"
                      />
                      <span
                        className="text-xs tabular-nums shrink-0"
                        style={{ color: theme.inkSubtle }}
                      >
                        {lang === 'fa' ? toPersianDigits(section.products.length) : section.products.length}{' '}
                        {t.itemsCountSuffix}
                      </span>
                    </div>
                    {section.description && (
                      <p
                        className="text-xs sm:text-[13.5px] leading-relaxed max-w-2xl"
                        style={{ color: theme.inkMuted }}
                      >
                        {section.description}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-7">
                    {section.products.map((prod, idx) => renderProductCard(prod, idx, false))}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* 3. Quiet Editorial Craftsmanship Showcase */}
          <section
            className="pt-10 sm:pt-14 space-y-7"
            style={{ borderTop: `1px solid ${theme.hairline}` }}
          >
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div className="space-y-1">
                <div className="text-[11px] font-medium tracking-wider" style={{ color: theme.accent }}>
                  {t.craftSubtitle}
                </div>
                <h2
                  className={`[text-wrap:balance] ${
                    lang === 'en'
                      ? 'menu-display-en text-3xl sm:text-[36px] font-medium'
                      : 'menu-display-fa text-xl sm:text-2xl font-bold'
                  }`}
                >
                  {t.craftTitle}
                </h2>
              </div>
              <a
                href={shopHref}
                className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline underline-offset-4 whitespace-nowrap"
                style={{ color: theme.accent }}
              >
                <span>{t.orderOnline}</span>
                {isRtl ? <ArrowUpLeft className="w-3.5 h-3.5" /> : <ArrowUpRight className="w-3.5 h-3.5" />}
              </a>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-7">
              {GATAN_CRAFT_PILLARS.map((pillar, idx) => (
                <motion.div
                  key={pillar.id}
                  initial={{ opacity: 0, y: 18 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.2 }}
                  transition={{ duration: 0.48, delay: idx * 0.08, ease: EASE_EDITORIAL }}
                  className="group space-y-3.5"
                >
                  <div className="aspect-[4/3] rounded-[20px] overflow-hidden" style={{ backgroundColor: theme.surfaceSoft }}>
                    <img
                      src={pillar.image}
                      alt={lang === 'en' ? pillar.titleEn : pillar.titleFa}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.045]"
                    />
                  </div>
                  <div className="space-y-1 px-0.5">
                    <div className="text-[11px] font-medium" style={{ color: theme.accent }}>
                      {lang === 'en' ? pillar.eyebrowEn : pillar.eyebrowFa}
                    </div>
                    <h3 className="text-sm sm:text-[15px] font-bold leading-snug">
                      {lang === 'en' ? pillar.titleEn : pillar.titleFa}
                    </h3>
                    <p className="text-xs leading-[1.75]" style={{ color: theme.inkMuted }}>
                      {lang === 'en' ? pillar.descEn : pillar.descFa}
                    </p>
                  </div>
                </motion.div>
              ))}
            </div>
          </section>
        </main>

        {/* ================= QUIET MINIMAL EDITORIAL FOOTER ================= */}
        <footer className="relative z-10 mt-14 sm:mt-20" style={{ borderTop: `1px solid ${theme.hairline}` }}>
          <div className="max-w-6xl mx-auto px-5 sm:px-8 py-10 sm:py-12 space-y-5 text-center sm:text-start">
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
              <div className="space-y-1.5">
                <div
                  className={`${
                    lang === 'en'
                      ? 'menu-display-en text-2xl font-semibold'
                      : 'menu-display-fa text-base font-bold'
                  }`}
                  style={{ color: theme.ink }}
                >
                  {cafeTitle}
                </div>
                {waiterNotice && (
                  <p className="text-xs leading-relaxed max-w-md mx-auto sm:mx-0" style={{ color: theme.inkMuted }}>
                    {waiterNotice}
                  </p>
                )}
              </div>

              {footerMetaItems.length > 0 && (
                <div
                  className="flex flex-wrap items-center justify-center sm:justify-end gap-x-2.5 gap-y-1.5 text-xs"
                  style={{ color: theme.inkMuted }}
                >
                  {footerMetaItems.map((item, idx) => (
                    <React.Fragment key={item.key}>
                      {idx > 0 && (
                        <span aria-hidden="true" style={{ color: theme.accent }}>
                          ·
                        </span>
                      )}
                      {item.node}
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>

            {cafeAddress && (
              <p className="text-xs leading-relaxed" style={{ color: theme.inkSubtle }}>
                {cafeAddress}
              </p>
            )}

            <div
              className="pt-4 flex flex-col sm:flex-row items-center justify-center sm:justify-between gap-3 text-[11.5px]"
              style={{
                borderTop: `1px solid ${theme.hairline}`,
                color: theme.inkSubtle,
              }}
            >
              <span className="truncate max-w-xl">
                {lang === 'en'
                  ? cafeTagline || 'Gatan Cafe & Bakery Shiraz — Digital Menu'
                  : cafeTagline || 'منوی دیجیتال کافه گاتان شیراز؛ مشاهده قیمت نوشیدنی، نان و شیرینی تازه'}
              </span>
              <div className="flex items-center gap-4">
                <a
                  href={shopHref}
                  className="font-medium hover:underline underline-offset-4"
                  style={{ color: theme.ink }}
                >
                  {t.orderOnline}
                </a>
                <span aria-hidden="true" style={{ color: theme.hairline }}>
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => handleLanguageChange(lang === 'fa' ? 'en' : 'fa')}
                  className="cursor-pointer transition-opacity hover:opacity-75 font-medium"
                  style={{ color: theme.accent }}
                >
                  {lang === 'fa' ? 'English Menu' : 'منوی فارسی'}
                </button>
              </div>
            </div>
          </div>
        </footer>

        {/* ================= SPRING-ANIMATED PRODUCT DETAIL SHEET ================= */}
        <AnimatePresence>
          {activeProduct && (
            <motion.div
              key="menu-detail-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-6"
              style={{ backgroundColor: 'rgba(20, 14, 10, 0.58)', backdropFilter: 'blur(6px)' }}
              onClick={() => setActiveProduct(null)}
              role="dialog"
              aria-modal="true"
              aria-label={getProductTitle(activeProduct)}
            >
              <motion.div
                key="menu-detail-sheet"
                initial={{ opacity: 0, y: 40, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 28, scale: 0.98 }}
                transition={{ type: 'spring', stiffness: 360, damping: 32 }}
                onClick={(e) => e.stopPropagation()}
                className="w-full sm:max-w-[520px] max-h-[90vh] overflow-y-auto rounded-t-[28px] sm:rounded-[26px] flex flex-col"
                style={{
                  backgroundColor: theme.canvas,
                  color: theme.ink,
                  boxShadow: '0 28px 72px -20px rgba(15, 10, 6, 0.5)',
                }}
              >
                <div className="relative">
                  {renderProductVisual(activeProduct, getProductTitle(activeProduct), 'aspect-[16/11]')}

                  <button
                    type="button"
                    onClick={() => setActiveProduct(null)}
                    aria-label={t.closeModal}
                    className={`absolute top-4 ${
                      isRtl ? 'left-4' : 'right-4'
                    } h-10 w-10 rounded-full flex items-center justify-center backdrop-blur-md cursor-pointer transition-transform active:scale-95`}
                    style={{
                      backgroundColor: 'rgba(24, 16, 11, 0.62)',
                      color: '#FAF6F0',
                    }}
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="p-6 sm:p-7 space-y-5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="font-medium tracking-wide" style={{ color: theme.accent }}>
                      {categoryMap.get(activeProduct.categoryId)
                        ? getCategoryTitle(categoryMap.get(activeProduct.categoryId)!)
                        : ''}
                    </span>
                    {!activeProduct.isAvailable && (
                      <span className="font-medium" style={{ color: theme.inkMuted }}>
                        {t.unavailableLabel}
                      </span>
                    )}
                  </div>

                  <div className="space-y-1">
                    <h2
                      className={`leading-snug ${
                        lang === 'en'
                          ? 'menu-display-en text-3xl sm:text-[34px] font-semibold'
                          : 'menu-display-fa text-xl sm:text-2xl font-bold'
                      }`}
                      style={{ color: theme.ink }}
                    >
                      {getProductTitle(activeProduct)}
                    </h2>
                    {lang === 'fa' && activeProduct.nameEn && (
                      <p className="menu-display-en text-base italic" style={{ color: theme.inkSubtle }} dir="ltr">
                        {activeProduct.nameEn}
                      </p>
                    )}
                    {lang === 'en' && activeProduct.nameEn && activeProduct.nameFa !== activeProduct.nameEn && (
                      <p className="text-xs" style={{ color: theme.inkSubtle }} dir="rtl">
                        {activeProduct.nameFa}
                      </p>
                    )}
                  </div>

                  {formatPrice(activeProduct) && (
                    <div
                      className="flex items-baseline justify-between gap-4 py-4"
                      style={{
                        borderTop: `1px solid ${theme.hairline}`,
                        borderBottom: `1px solid ${theme.hairline}`,
                      }}
                    >
                      <div className="flex items-baseline gap-2 tabular-nums">
                        <span className="text-2xl font-bold" style={{ color: theme.ink }}>
                          {formatPrice(activeProduct)!.amount}
                        </span>
                        {formatPrice(activeProduct)!.unit && (
                          <span className="text-xs font-medium" style={{ color: theme.accent }}>
                            {formatPrice(activeProduct)!.unit}
                          </span>
                        )}
                      </div>
                      <span className="text-xs tabular-nums" style={{ color: theme.inkSubtle }}>
                        {formatUnitText(activeProduct)}
                      </span>
                    </div>
                  )}

                  {getProductDesc(activeProduct) && (
                    <p
                      className="text-[13.5px] sm:text-sm leading-[1.85] whitespace-pre-line"
                      style={{ color: theme.inkMuted }}
                    >
                      {getProductDesc(activeProduct)}
                    </p>
                  )}

                  {(activeProduct.dietaryLabels.length > 0 || activeProduct.allergens.length > 0) && (
                    <div className="space-y-3 pt-1">
                      {activeProduct.dietaryLabels.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium" style={{ color: theme.inkSubtle }}>
                            {t.dietaryTitle}
                          </div>
                          <p className="text-xs font-medium" style={{ color: theme.accent }}>
                            {activeProduct.dietaryLabels.map((id) => getDietaryLabel(id, lang)).join(' · ')}
                          </p>
                        </div>
                      )}

                      {activeProduct.allergens.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium" style={{ color: theme.inkSubtle }}>
                            {t.allergensTitle}
                          </div>
                          <p className="text-xs" style={{ color: theme.inkMuted }}>
                            {activeProduct.allergens.map((id) => getAllergenLabel(id, lang)).join(' · ')}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pt-2">
                    <a
                      href={shopHref}
                      className="w-full py-3.5 px-5 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-opacity hover:opacity-92"
                      style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                    >
                      <ShoppingBag className="w-4 h-4" />
                      <span>{t.orderOnlineFromDetail}</span>
                    </a>
                  </div>

                  {waiterNotice && (
                    <p
                      className="pt-3 text-[11.5px] leading-relaxed"
                      style={{
                        borderTop: `1px solid ${theme.hairline}`,
                        color: theme.inkSubtle,
                      }}
                    >
                      {waiterNotice}
                    </p>
                  )}
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
