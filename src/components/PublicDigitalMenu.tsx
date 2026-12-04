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
import { Search, X, RefreshCw, ArrowUpLeft, ArrowUpRight, ShoppingBag, Leaf, Sparkles, RotateCcw } from 'lucide-react';
import {
  ALLERGEN_OPTIONS,
  DIETARY_OPTIONS,
  buildPublicDigitalMenuPayload,
  type DigitalMenuLanguage,
  type PublicCatalogAttribute,
  type PublicCatalogCollection,
  type PublicDigitalMenuPayload,
  type PublicMenuCategory,
  type PublicMenuProduct,
  type PublicMenuSubcategory,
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
import { GattanBrandLockup, GattanBrandMark } from './GattanBrandMark';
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
    allInCategoryPrefix: 'همه محصولات',
    collectionsHeading: 'مجموعه‌ها و پیشنهادهای مصرف',
    allCollections: 'همه مجموعه‌ها',
    clearFilters: 'پاک کردن فیلترها',
    collectionsTitle: 'مجموعه‌ها',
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
    allInCategoryPrefix: 'All in',
    collectionsHeading: 'Curated Selections',
    allCollections: 'All selections',
    clearFilters: 'Clear filters',
    collectionsTitle: 'Collections',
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
  const initialQueryParams = useMemo(() => {
    const raw = typeof window !== 'undefined' ? window.location.search : '';
    const sp = new URLSearchParams(raw);
    const readSafe = (key: string) => (sp.get(key) || '').trim().slice(0, 80);
    const cat = readSafe('cat') || 'all';
    const sub = cat !== 'all' ? readSafe('sub') || 'all' : 'all';
    const col = readSafe('col') || 'all';
    const attrs = (sp.get('attr') || '')
      .split(',')
      .map((s) => s.trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 12);
    return { cat, sub, col, attrs };
  }, []);

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(initialQueryParams.cat);
  const [selectedSubcategoryId, setSelectedSubcategoryId] = useState<string>(initialQueryParams.sub);
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>(initialQueryParams.col);
  const [selectedAttributeIds, setSelectedAttributeIds] = useState<string[]>(initialQueryParams.attrs);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeProduct, setActiveProduct] = useState<PublicMenuProduct | null>(null);
  const [coverStage, setCoverStage] = useState<'custom' | 'stitch' | 'local'>('custom');
  const [failedProductImages, setFailedProductImages] = useState<Record<string, boolean>>({});
  const [failedStitchImages, setFailedStitchImages] = useState<Record<string, boolean>>({});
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
    () => deriveEditorialTheme('#F7F1E7', '#493126', '#B98250'),
    []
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
          priceRial: menu?.appearance.showPrices ? item.priceRials : undefined,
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
    setSelectedSubcategoryId('all');
    const btn = tabButtonRefs.current[catId];
    if (btn) {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  };

  const handleToggleAttribute = useCallback((attrId: string) => {
    setSelectedAttributeIds((prev) =>
      prev.includes(attrId) ? prev.filter((id) => id !== attrId) : [...prev, attrId]
    );
  }, []);

  const resetAllFilters = useCallback(() => {
    setSearchQuery('');
    setSelectedCategoryId('all');
    setSelectedSubcategoryId('all');
    setSelectedCollectionId('all');
    setSelectedAttributeIds([]);
  }, []);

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

  const subcategoryMap = useMemo(() => {
    const map = new Map<string, PublicMenuSubcategory>();
    if (menu) {
      for (const c of menu.categories) {
        for (const s of c.subcategories || []) map.set(s.id, s);
      }
    }
    return map;
  }, [menu]);

  const attributeMap = useMemo(() => {
    const map = new Map<string, PublicCatalogAttribute>();
    if (menu) {
      for (const a of menu.attributes || []) map.set(a.id, a);
    }
    return map;
  }, [menu]);

  const collectionMap = useMemo(() => {
    const map = new Map<string, PublicCatalogCollection>();
    if (menu) {
      for (const col of menu.collections || []) map.set(col.id, col);
    }
    return map;
  }, [menu]);

  const getSubcategoryTitle = useCallback(
    (sub: PublicMenuSubcategory) => (lang === 'en' ? sub.nameEn || sub.nameFa : sub.nameFa),
    [lang]
  );

  const getSubcategoryDesc = useCallback(
    (sub: PublicMenuSubcategory) => (lang === 'en' ? sub.descriptionEn || '' : sub.descriptionFa || ''),
    [lang]
  );

  const getAttributeTitle = useCallback(
    (attrId: string) => {
      const def = attributeMap.get(attrId);
      if (def) return lang === 'en' ? def.labelEn || def.labelFa : def.labelFa;
      return getDietaryLabel(attrId, lang);
    },
    [attributeMap, lang]
  );

  const getAttributeDesc = useCallback(
    (attr: PublicCatalogAttribute) =>
      lang === 'en' ? attr.descriptionEn || attr.descriptionFa || '' : attr.descriptionFa || '',
    [lang]
  );

  const getCollectionTitle = useCallback(
    (col: PublicCatalogCollection) => (lang === 'en' ? col.titleEn || col.titleFa : col.titleFa),
    [lang]
  );

  const getCollectionDesc = useCallback(
    (col: PublicCatalogCollection) =>
      lang === 'en' ? col.descriptionEn || col.descriptionFa || '' : col.descriptionFa || '',
    [lang]
  );

  // Sanitize filter IDs when menu payload loads
  useEffect(() => {
    if (!menu) return;
    if (selectedCategoryId !== 'all') {
      const cat = menu.categories.find((c) => c.id === selectedCategoryId);
      if (!cat) {
        setSelectedCategoryId('all');
        setSelectedSubcategoryId('all');
      } else if (
        selectedSubcategoryId !== 'all' &&
        !(cat.subcategories || []).some((s) => s.id === selectedSubcategoryId)
      ) {
        setSelectedSubcategoryId('all');
      }
    } else if (selectedSubcategoryId !== 'all') {
      setSelectedSubcategoryId('all');
    }
    if (
      selectedCollectionId !== 'all' &&
      !(menu.collections || []).some((c) => c.id === selectedCollectionId)
    ) {
      setSelectedCollectionId('all');
    }
    const validAttrs = new Set((menu.attributes || []).map((a) => a.id));
    setSelectedAttributeIds((prev) => {
      const next = prev.filter((id) => validAttrs.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [menu, selectedCategoryId, selectedSubcategoryId, selectedCollectionId]);

  // Gently reflect active menu filters into URL query string
  useEffect(() => {
    if (typeof window === 'undefined' || !menu) return;
    try {
      const url = new URL(window.location.href);
      if (selectedCategoryId !== 'all') url.searchParams.set('cat', selectedCategoryId);
      else url.searchParams.delete('cat');
      if (selectedCategoryId !== 'all' && selectedSubcategoryId !== 'all') {
        url.searchParams.set('sub', selectedSubcategoryId);
      } else {
        url.searchParams.delete('sub');
      }
      if (selectedCollectionId !== 'all') url.searchParams.set('col', selectedCollectionId);
      else url.searchParams.delete('col');
      if (selectedAttributeIds.length > 0) {
        url.searchParams.set('attr', selectedAttributeIds.join(','));
      } else {
        url.searchParams.delete('attr');
      }
      const nextHref = `${url.pathname}${url.search}${url.hash}`;
      const currHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextHref !== currHref) {
        window.history.replaceState(window.history.state, '', nextHref);
      }
    } catch {
      // ignore history errors
    }
  }, [menu, selectedCategoryId, selectedSubcategoryId, selectedCollectionId, selectedAttributeIds]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const hasActiveFilters = useMemo(
    () =>
      Boolean(normalizedQuery) ||
      selectedCategoryId !== 'all' ||
      selectedSubcategoryId !== 'all' ||
      selectedCollectionId !== 'all' ||
      selectedAttributeIds.length > 0,
    [
      normalizedQuery,
      selectedCategoryId,
      selectedSubcategoryId,
      selectedCollectionId,
      selectedAttributeIds,
    ]
  );

  const selectedMainCategory = useMemo(
    () => (selectedCategoryId !== 'all' ? categoryMap.get(selectedCategoryId) || null : null),
    [selectedCategoryId, categoryMap]
  );

  // Single-subcategory simplification: hide redundant sub-bar if 0 subs or all products live in 1 sub
  const visibleSubcategoryBar = useMemo(() => {
    if (!selectedMainCategory) return null;
    const subs = selectedMainCategory.subcategories || [];
    if (subs.length === 0) return null;
    if (subs.length === 1 && subs[0].productCount >= selectedMainCategory.productCount) {
      return null;
    }
    return {
      parent: selectedMainCategory,
      subcategories: subs,
    };
  }, [selectedMainCategory]);

  const activeCollectionObj = useMemo(
    () => (selectedCollectionId !== 'all' ? collectionMap.get(selectedCollectionId) || null : null),
    [selectedCollectionId, collectionMap]
  );

  const filteredProducts = useMemo(() => {
    if (!menu) return [];
    return menu.products.filter((prod) => {
      if (selectedCategoryId !== 'all' && prod.categoryId !== selectedCategoryId) return false;
      if (selectedSubcategoryId !== 'all' && prod.subcategoryId !== selectedSubcategoryId) return false;
      if (selectedCollectionId !== 'all' && !(prod.collectionIds || []).includes(selectedCollectionId)) {
        return false;
      }
      if (
        selectedAttributeIds.length > 0 &&
        !selectedAttributeIds.every((attrId) => prod.dietaryLabels.includes(attrId))
      ) {
        return false;
      }
      if (!normalizedQuery) return true;
      const cat = categoryMap.get(prod.categoryId);
      const sub = prod.subcategoryId ? subcategoryMap.get(prod.subcategoryId) : undefined;
      const attrTexts = prod.dietaryLabels.map((id) => getAttributeTitle(id)).join(' ');
      const haystack = [
        prod.nameFa,
        prod.nameEn,
        prod.descriptionFa,
        prod.descriptionEn,
        cat?.nameFa || '',
        cat?.nameEn || '',
        sub?.nameFa || '',
        sub?.nameEn || '',
        attrTexts,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [
    menu,
    selectedCategoryId,
    selectedSubcategoryId,
    selectedCollectionId,
    selectedAttributeIds,
    normalizedQuery,
    categoryMap,
    subcategoryMap,
    getAttributeTitle,
  ]);

  const featuredProducts = useMemo(() => {
    if (!menu || !menu.appearance.showFeaturedSection) return [];
    if (hasActiveFilters) return [];
    return menu.products.filter((p) => p.featured);
  }, [menu, hasActiveFilters]);

  const groupedSections = useMemo(() => {
    if (!menu) return [];
    if (selectedMainCategory && selectedSubcategoryId !== 'all') {
      const sub = subcategoryMap.get(selectedSubcategoryId);
      if (sub && filteredProducts.length > 0) {
        return [
          {
            id: `${selectedMainCategory.id}:${sub.id}`,
            title: `${getCategoryTitle(selectedMainCategory)} › ${getSubcategoryTitle(sub)}`,
            description: getSubcategoryDesc(sub) || getCategoryDesc(selectedMainCategory),
            products: filteredProducts,
          },
        ];
      }
    }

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
  }, [
    menu,
    filteredProducts,
    selectedMainCategory,
    selectedSubcategoryId,
    subcategoryMap,
    getCategoryTitle,
    getCategoryDesc,
    getSubcategoryTitle,
    getSubcategoryDesc,
    lang,
  ]);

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
    coverStage === 'custom' && menu.appearance.coverImageUrl
      ? menu.appearance.coverImageUrl
      : coverStage !== 'local'
      ? GATAN_STUDIO_ASSETS.shopHero
      : GATAN_STUDIO_ASSETS.shopHeroLocalFallback;

  const handleCoverError = () => {
    setCoverStage((prev) => {
      if (prev === 'custom' && menu.appearance.coverImageUrl) return 'stitch';
      return 'local';
    });
  };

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
    const stitchFailed = Boolean(failedStitchImages[product.id]);
    const fallbackFailed = Boolean(failedFallbackImages[product.id]);

    return (
      <div
        className={`relative ${aspectClass} w-full overflow-hidden`}
        style={{ backgroundColor: '#F2E9DC' }}
      >
        {hasUploaded ? (
          <img
            src={product.imageUrl}
            alt={
              lang === 'en'
                ? `${title} | GATTAN Cafe Shiraz Menu`
                : `${title} | منوی دیجیتال کافه گاتان شیراز`
            }
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() =>
              setFailedProductImages((prev) => ({ ...prev, [product.id]: true }))
            }
            className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.05] ${
              !product.isAvailable ? 'grayscale-[45%]' : ''
            }`}
          />
        ) : !stitchFailed ? (
          <img
            src={studioFallback.src}
            alt={
              lang === 'en'
                ? `${title} | GATTAN Cafe Shiraz Menu`
                : `${title} | منوی دیجیتال کافه گاتان شیراز`
            }
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() =>
              setFailedStitchImages((prev) => ({ ...prev, [product.id]: true }))
            }
            className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.05] ${
              !product.isAvailable ? 'grayscale-[45%]' : ''
            }`}
          />
        ) : !fallbackFailed ? (
          <img
            src={studioFallback.fallbackSrc}
            alt={
              lang === 'en'
                ? `${title} | GATTAN Cafe Shiraz Menu`
                : `${title} | منوی دیجیتال کافه گاتان شیراز`
            }
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() =>
              setFailedFallbackImages((prev) => ({ ...prev, [product.id]: true }))
            }
            className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.05] ${
              !product.isAvailable ? 'grayscale-[45%]' : ''
            }`}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center px-6 text-center select-none bg-[#E8D8C3]">
            <GattanBrandMark size={38} variant="light" />
            <span
              className={`mt-2 text-xs opacity-65 line-clamp-1 ${
                lang === 'en' ? 'menu-display-en text-sm italic tracking-wide' : 'font-medium'
              }`}
              style={{ color: '#493126' }}
            >
              {title}
            </span>
          </div>
        )}

        {/* Crisp solid indicator strictly for unavailable state (zero glassmorphism) */}
        {!product.isAvailable && (
          <div
            className={`absolute top-3 ${
              isRtl ? 'right-3' : 'left-3'
            } px-2.5 py-1 rounded-md text-[11px] font-semibold`}
            style={{
              backgroundColor: '#493126',
              color: '#F7F1E7',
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
    const subObj = product.subcategoryId ? subcategoryMap.get(product.subcategoryId) : undefined;
    const subLabel = subObj ? getSubcategoryTitle(subObj) : '';
    const cardAttrIds = [...product.dietaryLabels]
      .sort((a, b) => {
        const aSel = selectedAttributeIds.includes(a) ? 0 : 1;
        const bSel = selectedAttributeIds.includes(b) ? 0 : 1;
        if (aSel !== bSel) return aSel - bSel;
        const aHealth = attributeMap.get(a)?.kind === 'health' ? 0 : 1;
        const bHealth = attributeMap.get(b)?.kind === 'health' ? 0 : 1;
        return aHealth - bHealth;
      })
      .slice(0, 2);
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
        className={`group rounded-xl overflow-hidden cursor-pointer focus-visible:outline-none flex flex-col border transition-colors duration-200 ${
          !product.isAvailable ? 'opacity-70' : ''
        } ${compactFeatured ? 'w-[282px] sm:w-[318px] shrink-0' : 'w-full'}`}
        style={{
          backgroundColor: '#FFFFFF',
          borderColor: '#D7C5B0',
        }}
      >
        {renderProductVisual(product, title, 'aspect-[4/3]')}

        <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            {((product.featured && !compactFeatured && product.isAvailable) || subLabel) && (
              <div
                className="text-[11px] font-semibold tracking-wide truncate"
                style={{ color: '#835426' }}
              >
                {[
                  product.featured && !compactFeatured && product.isAvailable ? t.featuredLabel : null,
                  subLabel || null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}

            <h3
              className={`leading-snug line-clamp-2 ${
                lang === 'en'
                  ? 'text-[17px] font-semibold tracking-[-0.015em]'
                  : 'text-[15.5px] sm:text-[16px] font-bold'
              }`}
              style={{ color: '#493126' }}
            >
              {title}
            </h3>

            {description && (
              <p
                className="text-[12.5px] sm:text-[13px] leading-[1.7] line-clamp-2"
                style={{ color: '#5B4135' }}
              >
                {description}
              </p>
            )}

            {cardAttrIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {cardAttrIds.map((attrId) => {
                  const isHealth = attributeMap.get(attrId)?.kind === 'health';
                  return (
                    <span
                      key={attrId}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium"
                      style={
                        isHealth
                          ? {
                              backgroundColor: '#EEF0E6',
                              color: '#5E6148',
                            }
                          : {
                              backgroundColor: '#E8D8C3',
                              color: '#493126',
                            }
                      }
                    >
                      {isHealth && <Leaf className="w-2.5 h-2.5 shrink-0" />}
                      <span>{getAttributeTitle(attrId)}</span>
                    </span>
                  );
                })}
              </div>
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

        {/* ================= GATTAN STITCH EDITORIAL HEADER (ZERO BLUR) ================= */}
        <header
          className="relative z-20 w-full border-b"
          style={{ backgroundColor: '#F7F1E7', borderColor: '#D7C5B0' }}
        >
          <div className="max-w-6xl mx-auto h-16 sm:h-20 px-4 sm:px-8 flex items-center justify-between gap-4">
            {/* Zone 1: Direction 02 Brand Mark & Wordmark */}
            <div className="flex items-center gap-3 min-w-0 shrink-0">
              <GattanBrandLockup
                size="sm"
                subtitle={lang === 'en' ? 'Digital Menu' : 'منوی دیجیتال کافه'}
              />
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

        {/* ================= STITCH EDITORIAL HERO ================= */}
        <section className="relative z-10 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-4 pb-7 sm:pb-9">
          <ParallaxHeroFrame
            src={resolvedCoverSrc}
            alt={
              lang === 'en'
                ? `${cafeTitle} — Digital Cafe & Bakery Menu`
                : 'منوی دیجیتال کافه گاتان شیراز — انواع نوشیدنی، نان و شیرینی تازه'
            }
            onError={handleCoverError}
            overlayGradient="linear-gradient(180deg, rgba(43, 23, 13, 0.08) 0%, rgba(43, 23, 13, 0.36) 48%, rgba(43, 23, 13, 0.86) 100%)"
            className="relative rounded-2xl border border-[#D7C5B0] overflow-hidden min-h-[270px] sm:min-h-[360px] lg:min-h-[400px] flex items-end"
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
                  className="px-5 py-2.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors hover:bg-[#E8D8C3] whitespace-nowrap"
                  style={{
                    backgroundColor: '#F7F1E7',
                    border: '1px solid #D7C5B0',
                    color: '#493126',
                  }}
                >
                  {t.exploreMenu}
                </button>
              </motion.div>
            </div>
          </ParallaxHeroFrame>
        </section>

        {/* ================= STICKY SPRING-SLIDING CATEGORY BAR (SOLID IVORY, ZERO BLUR) ================= */}
        {menu.categories.length > 0 && (
          <nav
            aria-label="Menu categories"
            className="sticky top-0 z-30"
            style={{
              backgroundColor: '#F7F1E7',
              borderBottom: '1px solid #D7C5B0',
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

            {/* Conditional Secondary Subcategory Bar (single-subcategory simplified) */}
            {visibleSubcategoryBar && (
              <div style={{ borderTop: `1px solid ${theme.hairline}` }}>
                <div className="max-w-6xl mx-auto px-5 sm:px-8 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => setSelectedSubcategoryId('all')}
                    className="shrink-0 px-3 py-1.5 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                    style={
                      selectedSubcategoryId === 'all'
                        ? {
                            backgroundColor: theme.ink,
                            color: theme.buttonText,
                          }
                        : {
                            backgroundColor: theme.surface,
                            color: theme.inkMuted,
                            border: `1px solid ${theme.hairline}`,
                          }
                    }
                  >
                    {t.allInCategoryPrefix} {getCategoryTitle(visibleSubcategoryBar.parent)}
                  </button>
                  {visibleSubcategoryBar.subcategories.map((sub) => {
                    const active = selectedSubcategoryId === sub.id;
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => setSelectedSubcategoryId(sub.id)}
                        className="shrink-0 px-3 py-1.5 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                        style={
                          active
                            ? {
                                backgroundColor: theme.accent,
                                color: '#FFFDF9',
                              }
                            : {
                                backgroundColor: theme.surface,
                                color: theme.inkMuted,
                                border: `1px solid ${theme.hairline}`,
                              }
                        }
                      >
                        <span>{getSubcategoryTitle(sub)}</span>
                        <span className="text-[10.5px] opacity-75 tabular-nums">
                          ({lang === 'fa' ? toPersianDigits(sub.productCount) : sub.productCount})
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </nav>
        )}

        {/* ================= MAIN MENU GALLERY ================= */}
        <main
          ref={menuSectionRef}
          className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 pt-6 sm:pt-10 pb-6 space-y-10 sm:space-y-14"
        >
          {/* Curated Collections & Configurable Attribute Filters (shown only when non-empty) */}
          {((menu.collections || []).length > 0 ||
            (menu.attributes || []).length > 0 ||
            hasActiveFilters) && (
            <section className="space-y-3.5">
              {(menu.collections || []).length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <div
                      className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold"
                      style={{ color: theme.inkMuted }}
                    >
                      <Sparkles className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                      <span>{t.collectionsHeading}</span>
                    </div>
                    {activeCollectionObj && (
                      <button
                        type="button"
                        onClick={() => setSelectedCollectionId('all')}
                        className="text-[11px] font-medium underline underline-offset-4 cursor-pointer"
                        style={{ color: theme.accent }}
                      >
                        {t.allCollections}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 px-1">
                    {(menu.collections || []).map((col) => {
                      const active = selectedCollectionId === col.id;
                      return (
                        <button
                          key={col.id}
                          type="button"
                          onClick={() =>
                            setSelectedCollectionId((prev) => (prev === col.id ? 'all' : col.id))
                          }
                          className="shrink-0 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap inline-flex items-center gap-2 border"
                          style={
                            active
                              ? {
                                  backgroundColor: theme.ink,
                                  borderColor: theme.ink,
                                  color: theme.buttonText,
                                }
                              : {
                                  backgroundColor: theme.surface,
                                  borderColor: theme.hairline,
                                  color: theme.ink,
                                }
                          }
                        >
                          <span>{getCollectionTitle(col)}</span>
                          <span className="text-[10.5px] opacity-70 tabular-nums">
                            {lang === 'fa' ? toPersianDigits(col.productCount) : col.productCount}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {activeCollectionObj && getCollectionDesc(activeCollectionObj) && (
                    <p
                      className="text-xs leading-relaxed px-3.5 py-2 rounded-xl border"
                      style={{
                        backgroundColor: theme.surface,
                        borderColor: theme.hairline,
                        color: theme.inkMuted,
                      }}
                    >
                      {getCollectionDesc(activeCollectionObj)}
                    </p>
                  )}
                </div>
              )}

              {((menu.attributes || []).length > 0 || hasActiveFilters) && (
                <div className="flex flex-wrap items-center gap-2 px-1">
                  {(menu.attributes || []).map((attr) => {
                    const active = selectedAttributeIds.includes(attr.id);
                    const isHealth = attr.kind === 'health';
                    return (
                      <button
                        key={attr.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleToggleAttribute(attr.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11.5px] font-medium border transition-colors cursor-pointer"
                        style={
                          active
                            ? isHealth
                              ? {
                                  backgroundColor: '#474832',
                                  borderColor: '#474832',
                                  color: '#F7F1E7',
                                }
                              : {
                                  backgroundColor: '#835426',
                                  borderColor: '#835426',
                                  color: '#FFFFFF',
                                }
                            : {
                                backgroundColor: '#FFFFFF',
                                borderColor: '#D7C5B0',
                                color: '#5B4135',
                              }
                        }
                      >
                        {isHealth && <Leaf className="w-3 h-3 shrink-0" />}
                        <span>{lang === 'en' ? attr.labelEn || attr.labelFa : attr.labelFa}</span>
                        {active && <X className="w-3 h-3 opacity-80" />}
                      </button>
                    );
                  })}

                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={resetAllFilters}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11.5px] font-semibold cursor-pointer transition-opacity hover:opacity-80"
                      style={{ color: theme.accent }}
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{t.clearFilters}</span>
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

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
                onClick={resetAllFilters}
                className="mt-2 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-medium cursor-pointer transition-opacity hover:opacity-85"
                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t.resetFilters}</span>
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
                  {(lang === 'en'
                    ? menu.appearance.storyTitleEn?.trim()
                    : menu.appearance.storyTitleFa?.trim()) || t.craftTitle}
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

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-6">
              {GATAN_CRAFT_PILLARS.map((pillar, idx) => {
                const customSlot = menu.appearance.galleryImages?.[idx];
                const pillarImgSrc =
                  customSlot?.imageUrl ||
                  (idx === 0 && menu.appearance.storyImageUrl ? menu.appearance.storyImageUrl : '') ||
                  pillar.image;
                const pillarTitle =
                  (lang === 'en' ? customSlot?.captionEn?.trim() : customSlot?.captionFa?.trim()) ||
                  (lang === 'en' ? pillar.titleEn : pillar.titleFa);
                return (
                  <motion.div
                    key={pillar.id}
                    initial={{ opacity: 0, y: 18 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, amount: 0.2 }}
                    transition={{ duration: 0.48, delay: idx * 0.08, ease: EASE_EDITORIAL }}
                    className="group rounded-2xl bg-[#FFFFFF] border border-[#D7C5B0] overflow-hidden flex flex-col"
                  >
                    <div className="aspect-[4/3] overflow-hidden bg-[#F2E9DC]">
                      <img
                        src={pillarImgSrc}
                        alt={pillarTitle}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (img.dataset.fallbackApplied) return;
                          img.dataset.fallbackApplied = '1';
                          img.src = pillar.fallbackImage;
                        }}
                        className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.045]"
                      />
                    </div>
                    <div className="p-4 sm:p-5 space-y-1.5">
                      <div className="text-[11px] font-semibold tracking-wider text-[#835426]">
                        {lang === 'en' ? pillar.eyebrowEn : pillar.eyebrowFa}
                      </div>
                      <h3 className="text-sm sm:text-[15.5px] font-bold leading-snug text-[#493126]">
                        {pillarTitle}
                      </h3>
                      <p className="text-xs leading-[1.75] text-[#5B4135]">
                        {lang === 'en' ? pillar.descEn : pillar.descFa}
                      </p>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          </section>
        </main>

        {/* ================= GATTAN DARK CHOCOLATE EDITORIAL FOOTER ================= */}
        <footer
          className="relative z-10 mt-14 sm:mt-20 border-t"
          style={{ backgroundColor: '#493126', borderColor: '#5B4135', color: '#F7F1E7' }}
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8 py-10 sm:py-12 space-y-5 text-center sm:text-start">
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
              <div className="space-y-2">
                <div className="inline-flex items-center gap-2.5">
                  <GattanBrandMark size={34} variant="dark" />
                  <span
                    className={`${
                      lang === 'en'
                        ? 'gattan-brand-serif text-xl font-semibold tracking-[0.14em]'
                        : 'text-base font-bold'
                    }`}
                    style={{ color: '#F7F1E7' }}
                  >
                    {cafeTitle}
                  </span>
                </div>
                {waiterNotice && (
                  <p className="text-xs leading-relaxed max-w-md mx-auto sm:mx-0 text-[#E8D8C3]">
                    {waiterNotice}
                  </p>
                )}
              </div>

              {footerMetaItems.length > 0 && (
                <div className="flex flex-wrap items-center justify-center sm:justify-end gap-x-2.5 gap-y-1.5 text-xs text-[#E8D8C3]">
                  {footerMetaItems.map((item, idx) => (
                    <React.Fragment key={item.key}>
                      {idx > 0 && (
                        <span aria-hidden="true" className="text-[#B98250]">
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
              <p className="text-xs leading-relaxed text-[#E8D8C3]/85">
                {cafeAddress}
              </p>
            )}

            <div className="pt-4 flex flex-col sm:flex-row items-center justify-center sm:justify-between gap-3 text-[11.5px] border-t border-[#E8D8C3]/20 text-[#E8D8C3]/80">
              <span className="truncate max-w-xl">
                {lang === 'en'
                  ? cafeTagline || 'GATTAN Cafe & Artisan Bakery Shiraz — Digital Menu'
                  : cafeTagline || 'منوی دیجیتال کافه گاتان شیراز؛ مشاهده قیمت نوشیدنی، نان و شیرینی تازه'}
              </span>
              <div className="flex items-center gap-4">
                <a
                  href={shopHref}
                  className="font-semibold hover:underline underline-offset-4 text-[#F7F1E7]"
                >
                  {t.orderOnline}
                </a>
                <span aria-hidden="true" className="text-[#E8D8C3]/40">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => handleLanguageChange(lang === 'fa' ? 'en' : 'fa')}
                  className="cursor-pointer transition-opacity hover:opacity-80 font-semibold text-[#E8D8C3]"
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
              style={{ backgroundColor: 'rgba(43, 23, 13, 0.56)' }}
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
                className="w-full sm:max-w-[520px] max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl flex flex-col border"
                style={{
                  backgroundColor: '#F7F1E7',
                  borderColor: '#D7C5B0',
                  color: '#2B170D',
                  boxShadow: '0 24px 60px -20px rgba(43, 23, 13, 0.45)',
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
                    } h-10 w-10 rounded-full flex items-center justify-center cursor-pointer transition-transform active:scale-95`}
                    style={{
                      backgroundColor: '#493126',
                      color: '#F7F1E7',
                    }}
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="p-6 sm:p-7 space-y-5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="font-medium tracking-wide" style={{ color: theme.accent }}>
                      {[
                        categoryMap.get(activeProduct.categoryId)
                          ? getCategoryTitle(categoryMap.get(activeProduct.categoryId)!)
                          : '',
                        activeProduct.subcategoryId && subcategoryMap.get(activeProduct.subcategoryId)
                          ? getSubcategoryTitle(subcategoryMap.get(activeProduct.subcategoryId)!)
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' › ')}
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

                  {(activeProduct.dietaryLabels.length > 0 ||
                    activeProduct.allergens.length > 0 ||
                    (activeProduct.collectionIds || []).some((cid) => collectionMap.has(cid))) && (
                    <div className="space-y-3 pt-1">
                      {activeProduct.dietaryLabels.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium" style={{ color: theme.inkSubtle }}>
                            {t.dietaryTitle}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {activeProduct.dietaryLabels.map((id) => {
                              const def = attributeMap.get(id);
                              const isHealth = def?.kind === 'health';
                              return (
                                <span
                                  key={id}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium"
                                  style={
                                    isHealth
                                      ? {
                                          backgroundColor: '#E4E4C6',
                                          color: '#30321D',
                                        }
                                      : {
                                          backgroundColor: '#E8D8C3',
                                          color: '#493126',
                                        }
                                  }
                                >
                                  {isHealth && <Leaf className="w-3 h-3 shrink-0" />}
                                  <span>{getAttributeTitle(id)}</span>
                                </span>
                              );
                            })}
                          </div>
                          {activeProduct.dietaryLabels
                            .map((id) => attributeMap.get(id))
                            .filter((def): def is PublicCatalogAttribute =>
                              Boolean(def && getAttributeDesc(def))
                            )
                            .map((def) => (
                              <p
                                key={`desc-${def.id}`}
                                className="text-[11.5px] leading-relaxed"
                                style={{ color: theme.inkMuted }}
                              >
                                <span className="font-semibold" style={{ color: theme.ink }}>
                                  {getAttributeTitle(def.id)}:{' '}
                                </span>
                                {getAttributeDesc(def)}
                              </p>
                            ))}
                        </div>
                      )}

                      {(activeProduct.collectionIds || []).some((cid) => collectionMap.has(cid)) && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium" style={{ color: theme.inkSubtle }}>
                            {t.collectionsTitle}
                          </div>
                          <p className="text-xs" style={{ color: theme.inkMuted }}>
                            {(activeProduct.collectionIds || [])
                              .map((cid) => {
                                const col = collectionMap.get(cid);
                                return col ? getCollectionTitle(col) : null;
                              })
                              .filter(Boolean)
                              .join(' · ')}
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
                      href={`${shopHref}${shopHref.includes('?') ? '&' : '?'}product=${encodeURIComponent(
                        activeProduct.id
                      )}`}
                      className="w-full py-3.5 px-5 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors hover:bg-[#3A261D]"
                      style={{ backgroundColor: '#493126', color: '#F7F1E7' }}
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
