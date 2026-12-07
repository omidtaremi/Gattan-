/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GATTAN Unified Single-Page Online Storefront (Desktop 12-Col + Mobile Native)
 * Combines Hero, Stitch Category Strip, Featured Signatures, Full Interactive Catalog
 * (2-level categories/subcategories, collections, health attributes, search, wishlist filter),
 * Brand Story, Real Customer Reviews, and Stitch Photography Gallery on ONE seamless page.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Heart,
  Leaf,
  MapPin,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Truck,
  X,
} from 'lucide-react';
import type { CurrencyDisplayMode } from '../../shared/currency';
import type {
  OnlineProductReviewRecord,
  PublicCatalogAttribute,
  PublicCatalogCollection,
  PublicShopCatalogPayload,
  PublicShopProduct,
} from '../../shared/onlineStore';
import {
  GATAN_STITCH_GALLERY,
  GATAN_STUDIO_ASSETS,
  resolveCategoryStudioArtwork,
  sanitizeEditorialImageUrl,
} from '../PublicEditorialVisuals';
import { StorefrontProductCard } from './StorefrontProductCard';
import {
  SHOP_COPY,
  formatShopDigits,
  formatShopMoney,
  type ShopLang,
} from './shopI18n';

interface StorefrontSinglePageViewProps {
  catalog: PublicShopCatalogPayload;
  lang: ShopLang;
  currencyMode: CurrencyDisplayMode;
  attributesMap: Map<string, PublicCatalogAttribute>;
  wishlistIds: Set<string>;
  featuredReviews: OnlineProductReviewRecord[];
  activeCategoryId: string;
  activeSubcategoryId: string;
  activeCollectionId: string;
  selectedAttributeIds: string[];
  searchQuery: string;
  onlyAvailable: boolean;
  onlyWishlisted: boolean;
  filteredProducts: PublicShopProduct[];
  getProductCartCount: (productId: string) => number;
  onSelectCategory: (catId: string) => void;
  onSelectSubcategory: (subId: string) => void;
  onSelectCollection: (colId: string) => void;
  onToggleAttribute: (attrId: string) => void;
  onSearchChange: (q: string) => void;
  onToggleOnlyAvailable: () => void;
  onToggleOnlyWishlisted: () => void;
  onResetFilters: () => void;
  onToggleWishlist: (productId: string) => void;
  onOpenProduct: (product: PublicShopProduct) => void;
  onQuickAdd: (product: PublicShopProduct) => void;
  onDecrementSimple: (productId: string) => void;
  onOpenDigitalMenu: () => void;
  onOpenNearestBranch: () => void;
  onScrollToCatalog: () => void;
}

export const StorefrontSinglePageView: React.FC<StorefrontSinglePageViewProps> = ({
  catalog,
  lang,
  currencyMode,
  attributesMap,
  wishlistIds,
  featuredReviews,
  activeCategoryId,
  activeSubcategoryId,
  activeCollectionId,
  selectedAttributeIds,
  searchQuery,
  onlyAvailable,
  onlyWishlisted,
  filteredProducts,
  getProductCartCount,
  onSelectCategory,
  onSelectSubcategory,
  onSelectCollection,
  onToggleAttribute,
  onSearchChange,
  onToggleOnlyAvailable,
  onToggleOnlyWishlisted,
  onResetFilters,
  onToggleWishlist,
  onOpenProduct,
  onQuickAdd,
  onDecrementSimple,
  onOpenDigitalMenu,
  onOpenNearestBranch,
  onScrollToCatalog,
}) => {
  const t = SHOP_COPY[lang];
  const [heroImgSrc, setHeroImgSrc] = useState(() =>
    sanitizeEditorialImageUrl(catalog.appearance?.coverImageUrl, GATAN_STUDIO_ASSETS.shopHero)
  );
  const [storyImgSrc, setStoryImgSrc] = useState<string>(() =>
    sanitizeEditorialImageUrl(catalog.appearance?.storyImageUrl, GATAN_STUDIO_ASSETS.breadCraft)
  );

  useEffect(() => {
    setHeroImgSrc(
      sanitizeEditorialImageUrl(catalog.appearance?.coverImageUrl, GATAN_STUDIO_ASSETS.shopHero)
    );
  }, [catalog.appearance?.coverImageUrl]);

  useEffect(() => {
    setStoryImgSrc(
      sanitizeEditorialImageUrl(catalog.appearance?.storyImageUrl, GATAN_STUDIO_ASSETS.breadCraft)
    );
  }, [catalog.appearance?.storyImageUrl]);

  const categoryNameById = useMemo(
    () =>
      new Map<string, string>(
        catalog.categories.map((c) => [c.id, lang === 'en' ? c.nameEn || c.nameFa : c.nameFa])
      ),
    [catalog.categories, lang]
  );

  const collectionsMap = useMemo(() => {
    const m = new Map<string, PublicCatalogCollection>();
    for (const col of catalog.collections || []) {
      m.set(col.id, col);
    }
    return m;
  }, [catalog.collections]);

  const canAcceptOrders = catalog.storeEnabled && catalog.acceptingOrders;
  const availableCount = catalog.products.filter((p) => p.isAvailable).length;

  const hasAnyFilter =
    activeCategoryId !== 'all' ||
    activeSubcategoryId !== 'all' ||
    activeCollectionId !== 'all' ||
    selectedAttributeIds.length > 0 ||
    searchQuery.trim().length > 0 ||
    onlyAvailable ||
    onlyWishlisted;

  const featuredProducts = [...catalog.products]
    .filter((p) => p.isAvailable && p.featured)
    .slice(0, 6);

  const activeCategoryObj = catalog.categories.find((c) => c.id === activeCategoryId) || null;
  const subcategories = activeCategoryObj?.subcategories || [];

  const activeCollections = (catalog.collections || []).filter((c) => c.productCount > 0);
  const activeCollectionObj =
    activeCollectionId !== 'all'
      ? activeCollections.find((c) => c.id === activeCollectionId) || null
      : null;

  const categoryCards = catalog.categories.slice(0, 6).map((cat) => {
    const sampleProd = catalog.products.find((p) => p.categoryId === cat.id && sanitizeEditorialImageUrl(p.imageUrl));
    const fallback = resolveCategoryStudioArtwork('', `${cat.nameFa} ${cat.nameEn || ''}`);
    const cleanCatImg = sanitizeEditorialImageUrl(cat.imageUrl);
    const cleanProdImg = sanitizeEditorialImageUrl(sampleProd?.imageUrl);
    return {
      ...cat,
      displayName: lang === 'en' ? cat.nameEn || cat.nameFa : cat.nameFa,
      imageUrl: cleanCatImg || cleanProdImg || fallback.src,
      fallbackSrc: fallback.fallbackSrc,
    };
  });

  const resolvedHeroTitle =
    lang === 'en'
      ? catalog.appearance?.heroTitleEn?.trim() || ''
      : catalog.appearance?.heroTitleFa?.trim() || '';

  const resolvedHeroTagline =
    (lang === 'en'
      ? catalog.appearance?.taglineEn?.trim()
      : catalog.appearance?.taglineFa?.trim()) || t.heroSubtitleDefault;

  const resolvedStoryTitle =
    (lang === 'en'
      ? catalog.appearance?.storyTitleEn?.trim()
      : catalog.appearance?.storyTitleFa?.trim()) || t.storyTitle;

  const resolvedStoryBody =
    (lang === 'en'
      ? catalog.appearance?.storyBodyEn?.trim()
      : catalog.appearance?.storyBodyFa?.trim()) || t.storyBody;

  const resolvedGalleryItems = useMemo(() => {
    const custom = catalog.appearance?.galleryImages || [];
    return GATAN_STITCH_GALLERY.map((defItem, idx) => {
      const slot = custom[idx];
      return {
        id: slot?.id || defItem.id,
        src: sanitizeEditorialImageUrl(slot?.imageUrl, defItem.src),
        fallback: defItem.fallback,
        captionFa: slot?.captionFa?.trim() || defItem.captionFa,
        captionEn: slot?.captionEn?.trim() || defItem.captionEn,
      };
    });
  }, [catalog.appearance?.galleryImages]);

  const ArrowIcon = lang === 'fa' ? ArrowLeft : ArrowRight;

  return (
    <div className="bg-[#F7F1E7] text-[#2B170D]">
      {/* ================= 1. EDITORIAL SPLIT HERO ================= */}
      <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-10 lg:pt-10 lg:pb-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-center">
          {/* Copy Column */}
          <div className="lg:col-span-6 space-y-5 order-2 lg:order-1">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#FBF7F0] border border-[#D7C5B0] text-[12px] font-semibold text-[#493126]">
              <MapPin className="w-3.5 h-3.5 text-[#835426]" />
              <span>{catalog.branchName}</span>
              <span className="text-[#85866C]">·</span>
              <button
                type="button"
                onClick={onOpenNearestBranch}
                className="text-[#835426] hover:underline cursor-pointer"
              >
                {t.changeBranch}
              </button>
            </div>

            <h1 className="text-[30px] leading-[42px] sm:text-[38px] sm:leading-[52px] lg:text-[46px] lg:leading-[62px] font-bold text-[#493126] tracking-tight">
              {resolvedHeroTitle ? (
                resolvedHeroTitle
              ) : (
                <>
                  {t.heroTitleLead}{' '}
                  <span className="text-[#835426]">{t.heroTitleAccent}</span>
                </>
              )}
            </h1>

            <p className="text-[14.5px] lg:text-[16px] leading-7 lg:leading-8 text-[#5B4135] max-w-xl">
              {resolvedHeroTagline}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={onScrollToCatalog}
                className="min-h-[48px] px-6 py-3 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] text-[14px] font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
              >
                <span>{t.heroCtaShop}</span>
                <ArrowIcon className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onOpenDigitalMenu}
                className="min-h-[48px] px-5 py-3 rounded-lg bg-[#E8D8C3] hover:bg-[#DECBB3] text-[#493126] border border-[#D7C5B0] text-[14px] font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
              >
                <span>{t.heroCtaMenu}</span>
              </button>
            </div>

            {/* Operational Proof Strip */}
            <div className="pt-4 border-t border-[#D7C5B0] flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] font-medium text-[#5B4135]">
              {catalog.settings.openHour &&
                catalog.settings.closeHour &&
                catalog.settings.openHour !== catalog.settings.closeHour && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#835426]" />
                    <span className="tabular-nums">
                      {t.orderHours}: {formatShopDigits(catalog.settings.openHour, lang)} –{' '}
                      {formatShopDigits(catalog.settings.closeHour, lang)}
                    </span>
                  </span>
                )}
              {catalog.settings.defaultPrepMinutes > 0 && (
                <span className="tabular-nums">
                  {t.prepAvg}: {formatShopDigits(catalog.settings.defaultPrepMinutes, lang)} {t.minutes}
                </span>
              )}
              {catalog.settings.deliveryFreeAboveRial > 0 && (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Truck className="w-3.5 h-3.5 text-[#835426]" />
                  <span>
                    {t.freeDeliveryAbove}{' '}
                    {formatShopMoney(catalog.settings.deliveryFreeAboveRial, currencyMode, lang)}
                  </span>
                </span>
              )}
            </div>
          </div>

          {/* Stitch Editorial Photography Column */}
          <div className="lg:col-span-6 order-1 lg:order-2">
            <div className="relative rounded-2xl overflow-hidden border border-[#D7C5B0] bg-[#E8D8C3] aspect-[4/3] lg:aspect-[5/4]">
              <img
                src={heroImgSrc}
                alt="GATTAN Artisan Bakery & Café Shiraz"
                fetchPriority="high"
                referrerPolicy="no-referrer"
                onError={() => {
                  if (heroImgSrc !== GATAN_STUDIO_ASSETS.shopHeroLocalFallback) {
                    setHeroImgSrc(GATAN_STUDIO_ASSETS.shopHeroLocalFallback);
                  }
                }}
                className="w-full h-full object-cover"
              />
              <div className="absolute bottom-3 inset-x-3 sm:inset-x-auto sm:min-w-[260px] bg-[#F7F1E7] border border-[#D7C5B0] rounded-xl px-4 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="text-[11px] font-semibold text-[#835426]">{t.freshDaily}</div>
                  <div className="text-[13.5px] font-bold text-[#493126] mt-0.5 tabular-nums">
                    {formatShopDigits(availableCount, lang)} {t.readyProductsSuffix}
                  </div>
                </div>
                <span
                  className="gattan-brand-serif text-[13px] font-semibold tracking-[0.14em] text-[#493126]"
                  dir="ltr"
                >
                  GATTAN
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ================= 2. VISUAL CATEGORY SHOWCASE ================= */}
      {categoryCards.length > 0 && (
        <section className="bg-[#FBF7F0] border-y border-[#D7C5B0] py-10 lg:py-14">
          <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="text-[12px] font-semibold text-[#835426]">{t.browseByCategory}</p>
                <h2 className="text-[22px] lg:text-[28px] font-bold text-[#493126] mt-1">
                  {t.gattanCategories}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectCategory('all');
                  onScrollToCatalog();
                }}
                className="text-[13px] font-semibold text-[#493126] hover:text-[#835426] inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>{t.viewAll}</span>
                <ArrowIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 lg:gap-4">
              {categoryCards.map((cat) => {
                const isSelected = activeCategoryId === cat.id && !onlyWishlisted;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      onSelectCategory(cat.id);
                      onScrollToCatalog();
                    }}
                    className={`group bg-[#FFFFFF] border rounded-xl overflow-hidden text-start transition-colors cursor-pointer flex flex-col ${
                      isSelected ? 'border-[#493126] ring-1 ring-[#493126]' : 'border-[#D7C5B0] hover:border-[#85866C]'
                    }`}
                  >
                    <div className="aspect-[4/3] w-full overflow-hidden bg-[#F2E9DC]">
                      <img
                        src={cat.imageUrl}
                        alt={cat.displayName}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (img.dataset.fallbackApplied === '1') return;
                          img.dataset.fallbackApplied = '1';
                          img.src = cat.fallbackSrc;
                        }}
                        className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                      />
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <span className="text-[13px] font-bold text-[#493126] truncate">
                        {cat.displayName}
                      </span>
                      <span className="text-[11px] font-medium text-[#5B4135] tabular-nums shrink-0">
                        {formatShopDigits(cat.productCount, lang)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* ================= 3. FEATURED / SIGNATURE HIGHLIGHTS ================= */}
      {featuredProducts.length > 0 && !hasAnyFilter && (
        <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 pt-10 lg:pt-14 pb-4 space-y-6">
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="text-[12px] font-semibold text-[#835426] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t.featuredEyebrow}</span>
              </p>
              <h2 className="text-[22px] lg:text-[28px] font-bold text-[#493126] mt-1">
                {t.featuredTitle}
              </h2>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-5">
            {featuredProducts.map((prod) => (
              <StorefrontProductCard
                key={`feat-${prod.id}`}
                product={prod}
                lang={lang}
                categoryName={categoryNameById.get(prod.categoryId)}
                attributesMap={attributesMap}
                collectionsMap={collectionsMap}
                selectedAttributeIds={selectedAttributeIds}
                currencyMode={currencyMode}
                qtyInCart={getProductCartCount(prod.id)}
                isWishlisted={wishlistIds.has(prod.id)}
                onToggleWishlist={onToggleWishlist}
                onOpenProduct={onOpenProduct}
                onQuickAdd={onQuickAdd}
                onDecrementSimple={onDecrementSimple}
                canAcceptOrders={canAcceptOrders}
                compact={false}
              />
            ))}
          </div>
        </section>
      )}

      {/* ================= 4. UNIFIED INTERACTIVE FULL CATALOG ================= */}
      <section
        id="gattan-catalog-section"
        className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 space-y-6 scroll-mt-24"
      >
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-[#D7C5B0]">
          <div>
            <p className="text-[12px] font-semibold text-[#835426]">{t.catalogEyebrow}</p>
            <h2 className="text-[24px] lg:text-[30px] font-bold text-[#493126] mt-1">
              {onlyWishlisted
                ? t.onlyWishlisted
                : activeCategoryObj
                ? lang === 'en'
                  ? activeCategoryObj.nameEn || activeCategoryObj.nameFa
                  : activeCategoryObj.nameFa
                : t.catalogTitle}
              <span className="mx-2 text-[14px] font-medium text-[#5B4135] tabular-nums">
                ({formatShopDigits(filteredProducts.length, lang)} {t.itemsCountSuffix})
              </span>
            </h2>
          </div>

          {/* Search & Quick Filter Toggles */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-none sm:w-60">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t.searchPlaceholder}
                className={`w-full h-10 ${lang === 'fa' ? 'pr-9 pl-8' : 'pl-9 pr-8'} rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[13px] text-[#2B170D] focus:outline-none focus:border-[#493126]`}
              />
              <Search
                className={`w-4 h-4 text-[#5B4135] absolute ${lang === 'fa' ? 'right-3' : 'left-3'} top-1/2 -translate-y-1/2 pointer-events-none`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className={`absolute ${lang === 'fa' ? 'left-2.5' : 'right-2.5'} top-1/2 -translate-y-1/2 text-[#5B4135] hover:text-[#493126] cursor-pointer`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onToggleOnlyAvailable}
              className={`h-10 px-3 rounded-lg border text-[12px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                onlyAvailable
                  ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                  : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
              }`}
            >
              {t.onlyAvailable}
            </button>

            <button
              type="button"
              onClick={onToggleOnlyWishlisted}
              className={`h-10 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                onlyWishlisted
                  ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                  : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${onlyWishlisted ? 'fill-current' : ''}`} />
              <span>
                {t.onlyWishlisted}
                {wishlistIds.size > 0 ? ` (${formatShopDigits(wishlistIds.size, lang)})` : ''}
              </span>
            </button>

            {hasAnyFilter && (
              <button
                type="button"
                onClick={onResetFilters}
                className="h-10 px-3 rounded-lg bg-[#E8D8C3] text-[#493126] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer hover:bg-[#DECBB3] whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t.resetFilters}</span>
              </button>
            )}
          </div>
        </div>

        {/* Filter Bars: Main Categories + Subcategories + Collections + Health Attributes */}
        <div className="space-y-3">
          {/* Level 1: Main Categories */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
            <button
              type="button"
              onClick={() => onSelectCategory('all')}
              className={`h-10 px-4 rounded-lg border text-[13px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                activeCategoryId === 'all' && !onlyWishlisted
                  ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                  : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
              }`}
            >
              {t.allProducts}
            </button>
            {catalog.categories.map((cat) => {
              const active = activeCategoryId === cat.id && !onlyWishlisted;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => onSelectCategory(cat.id)}
                  className={`h-10 px-4 rounded-lg border text-[13px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                      : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                  }`}
                >
                  {lang === 'en' ? cat.nameEn || cat.nameFa : cat.nameFa}
                </button>
              );
            })}
          </div>

          {/* Level 2: Subcategories (when a parent category has subcategories) */}
          {subcategories.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
              <button
                type="button"
                onClick={() => onSelectSubcategory('all')}
                className={`h-8 px-3 rounded-md border text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSubcategoryId === 'all'
                    ? 'bg-[#E8D8C3] text-[#493126] border-[#493126]'
                    : 'bg-[#FBF7F0] text-[#5B4135] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                }`}
              >
                {t.allInCategory}
              </button>
              {subcategories.map((sub) => {
                const active = activeSubcategoryId === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => onSelectSubcategory(sub.id)}
                    className={`h-8 px-3 rounded-md border text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#E8D8C3] text-[#493126] border-[#493126]'
                        : 'bg-[#FBF7F0] text-[#5B4135] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                    }`}
                  >
                    {lang === 'en' ? sub.nameEn || sub.nameFa : sub.nameFa}
                  </button>
                );
              })}
            </div>
          )}

          {/* Consumption Occasions (موقعیت مصرف) Row */}
          {activeCollections.length > 0 && (
            <div className="p-3 sm:p-3.5 rounded-xl bg-[#FBF7F0] border border-[#D7C5B0] space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold text-[#835426] shrink-0">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{t.consumptionOccasions}:</span>
                </span>
                <button
                  type="button"
                  onClick={() => onSelectCollection('all')}
                  className={`h-8 px-3 rounded-md border text-[11.5px] font-semibold cursor-pointer transition-colors ${
                    activeCollectionId === 'all'
                      ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                      : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                  }`}
                >
                  {t.allCollections}
                </button>
                {activeCollections.map((col) => {
                  const active = activeCollectionId === col.id;
                  return (
                    <button
                      key={col.id}
                      type="button"
                      onClick={() => onSelectCollection(active ? 'all' : col.id)}
                      className={`h-8 px-3 rounded-md border text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#835426] text-[#FFFFFF] border-[#835426]'
                          : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                      }`}
                    >
                      <span>{lang === 'en' ? col.titleEn || col.titleFa : col.titleFa}</span>
                      <span className={`text-[10.5px] tabular-nums ${active ? 'opacity-85' : 'text-[#835426]'}`}>
                        ({formatShopDigits(col.productCount, lang)})
                      </span>
                    </button>
                  );
                })}
              </div>
              {activeCollectionObj &&
                (lang === 'en'
                  ? activeCollectionObj.descriptionEn || activeCollectionObj.descriptionFa
                  : activeCollectionObj.descriptionFa) && (
                  <p className="text-[12px] leading-6 text-[#5B4135] pt-1 border-t border-[#D7C5B0]/60">
                    {lang === 'en'
                      ? activeCollectionObj.descriptionEn || activeCollectionObj.descriptionFa
                      : activeCollectionObj.descriptionFa}
                  </p>
                )}
            </div>
          )}

          {/* Health & Dietary Attributes Filter Row */}
          {catalog.attributes && catalog.attributes.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="inline-flex items-center gap-1 text-[11.5px] font-bold text-[#474832] shrink-0">
                <Leaf className="w-3.5 h-3.5 text-[#5E6148]" />
                <span>{t.healthFiltersLabel}:</span>
              </span>
              {catalog.attributes.map((attr) => {
                const active = selectedAttributeIds.includes(attr.id);
                const isHealth = attr.kind === 'health';
                return (
                  <button
                    key={attr.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onToggleAttribute(attr.id)}
                    className={`h-8 px-3 rounded-md border text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                      active
                        ? isHealth
                          ? 'bg-[#474832] text-[#F7F1E7] border-[#474832]'
                          : 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                        : isHealth
                        ? 'bg-[#E4E4C6]/65 text-[#30321D] border-[#85866C]/35 hover:bg-[#E4E4C6]'
                        : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                    }`}
                  >
                    {isHealth && <Leaf className="w-3 h-3 shrink-0" />}
                    <span>{lang === 'en' ? attr.labelEn || attr.labelFa : attr.labelFa}</span>
                    {active && <X className="w-3 h-3 opacity-80" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Product Grid: 2-col Mobile, 3-col Desktop */}
        {filteredProducts.length === 0 ? (
          <div className="py-16 px-6 rounded-2xl bg-[#FBF7F0] border border-[#D7C5B0] text-center space-y-3">
            <h3 className="text-[17px] font-bold text-[#493126]">{t.emptyCatalogTitle}</h3>
            <p className="text-[13.5px] text-[#5B4135] max-w-md mx-auto leading-6">
              {t.emptyCatalogDesc}
            </p>
            <button
              type="button"
              onClick={onResetFilters}
              className="px-5 py-2.5 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] text-[13px] font-semibold cursor-pointer"
            >
              {t.resetFilters}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5">
            {filteredProducts.map((prod) => (
              <StorefrontProductCard
                key={prod.id}
                product={prod}
                lang={lang}
                categoryName={categoryNameById.get(prod.categoryId)}
                attributesMap={attributesMap}
                collectionsMap={collectionsMap}
                selectedAttributeIds={selectedAttributeIds}
                currencyMode={currencyMode}
                qtyInCart={getProductCartCount(prod.id)}
                isWishlisted={wishlistIds.has(prod.id)}
                onToggleWishlist={onToggleWishlist}
                onOpenProduct={onOpenProduct}
                onQuickAdd={onQuickAdd}
                onDecrementSimple={onDecrementSimple}
                canAcceptOrders={canAcceptOrders}
                compact={false}
              />
            ))}
          </div>
        )}
      </section>

      {/* ================= 5. BRAND STORY (STITCH ARTISAN BAKER) ================= */}
      <section
        id="gattan-story-section"
        className="bg-[#FBF7F0] border-y border-[#D7C5B0] py-12 lg:py-16 scroll-mt-24"
      >
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          <div className="lg:col-span-5">
            <div className="rounded-2xl overflow-hidden border border-[#D7C5B0] bg-[#E8D8C3] aspect-[4/3]">
              <img
                src={storyImgSrc}
                alt={resolvedStoryTitle}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => {
                  if (storyImgSrc !== GATAN_STUDIO_ASSETS.breadCraftLocalFallback) {
                    setStoryImgSrc(GATAN_STUDIO_ASSETS.breadCraftLocalFallback);
                  }
                }}
                className="w-full h-full object-cover"
              />
            </div>
          </div>

          <div className="lg:col-span-7 space-y-6">
            <div className="space-y-2">
              <p className="text-[12px] font-semibold text-[#835426]">{t.storyEyebrow}</p>
              <h2 className="text-[24px] lg:text-[32px] font-bold text-[#493126] leading-snug">
                {resolvedStoryTitle}
              </h2>
              <p className="text-[14.5px] leading-8 text-[#5B4135] pt-1">{resolvedStoryBody}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {[
                { title: t.pillar1Title, desc: t.pillar1Desc },
                { title: t.pillar2Title, desc: t.pillar2Desc },
                { title: t.pillar3Title, desc: t.pillar3Desc },
              ].map((pillar, i) => (
                <div
                  key={i}
                  className="p-4 rounded-xl bg-[#FFFFFF] border border-[#D7C5B0] space-y-1.5"
                >
                  <div className="text-[13.5px] font-bold text-[#493126]">{pillar.title}</div>
                  <p className="text-[12px] leading-6 text-[#5B4135]">{pillar.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ================= 6. REAL CUSTOMER REVIEWS (WHEN APPROVED REVIEWS EXIST) ================= */}
      {featuredReviews.length > 0 && (
        <section className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 pt-12 lg:pt-16 pb-6 space-y-6">
          <div>
            <p className="text-[12px] font-semibold text-[#835426]">{t.reviewsEyebrow}</p>
            <h2 className="text-[22px] lg:text-[28px] font-bold text-[#493126] mt-1">
              {t.reviewsTitle}
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {featuredReviews.slice(0, 3).map((rev) => (
              <div
                key={rev.id}
                className="p-5 rounded-xl bg-[#FFFFFF] border border-[#D7C5B0] flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-0.5 text-[#B98250]">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Star
                          key={n}
                          className={`w-3.5 h-3.5 ${n <= rev.rating ? 'fill-current' : 'opacity-25'}`}
                        />
                      ))}
                    </div>
                    {rev.verifiedPurchase && (
                      <span className="text-[10.5px] font-semibold text-[#30321D] bg-[#E4E4C6] px-2 py-0.5 rounded">
                        {t.verifiedBuyer}
                      </span>
                    )}
                  </div>
                  <p className="text-[13.5px] leading-7 text-[#2B170D]">“{rev.comment}”</p>
                </div>
                <div className="pt-3 border-t border-[#D7C5B0] flex items-center justify-between text-[12px]">
                  <span className="font-bold text-[#493126]">{rev.authorName}</span>
                  {rev.productName && (
                    <span className="text-[#835426] truncate max-w-[160px]">{rev.productName}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ================= 7. STITCH CRAFTSMANSHIP & PACKAGING GALLERY ================= */}
      <section
        id="gattan-gallery-section"
        className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16 space-y-6 scroll-mt-24"
      >
        <div>
          <p className="text-[12px] font-semibold text-[#835426]">{t.galleryEyebrow}</p>
          <h2 className="text-[22px] lg:text-[28px] font-bold text-[#493126] mt-1">
            {t.galleryTitle}
          </h2>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
          {resolvedGalleryItems.map((item) => (
            <figure
              key={item.id}
              className="group bg-[#FFFFFF] border border-[#D7C5B0] rounded-xl overflow-hidden flex flex-col"
            >
              <div className="aspect-square w-full overflow-hidden bg-[#F2E9DC]">
                <img
                  src={item.src}
                  alt={lang === 'en' ? item.captionEn : item.captionFa}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (img.dataset.fallbackApplied === '1') return;
                    img.dataset.fallbackApplied = '1';
                    img.src = item.fallback;
                  }}
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
              </div>
              <figcaption className="p-3 text-[12px] font-medium text-[#5B4135] leading-5">
                {lang === 'en' ? item.captionEn : item.captionFa}
              </figcaption>
            </figure>
          ))}
        </div>
      </section>
    </div>
  );
};
