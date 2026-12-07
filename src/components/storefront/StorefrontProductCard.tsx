/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GATTAN Editorial Product Card (Desktop 4:3 + Mobile Compact 2-Column 1:1)
 * Follows DESIGN.md: surface-container-lowest (#FFFFFF), 1px outline-variant (#D7C5B0),
 * zero glassmorphism, tabular numerals, wishlist heart, real rating, inline stepper for
 * simple products in cart, and click-to-open Product Detail Modal for all items.
 */

import React, { useEffect, useState } from 'react';
import { Heart, Leaf, Minus, Plus, SlidersHorizontal, Sparkles, Star, Trash2 } from 'lucide-react';
import type { CurrencyDisplayMode } from '../../shared/currency';
import { DEFAULT_PRODUCT_ATTRIBUTES, DIETARY_OPTIONS } from '../../shared/digitalMenu';
import {
  getActiveSaleTypes,
  getProductStartingPriceRial,
  type PublicCatalogAttribute,
  type PublicCatalogCollection,
  type PublicShopProduct,
} from '../../shared/onlineStore';
import {
  resolveCategoryStudioArtwork,
  sanitizeEditorialImageUrl,
} from '../PublicEditorialVisuals';
import { GattanBrandMark } from '../GattanBrandMark';
import {
  SHOP_COPY,
  formatShopDigits,
  formatShopMoney,
  type ShopLang,
} from './shopI18n';

export interface StorefrontProductCardProps {
  product: PublicShopProduct;
  lang: ShopLang;
  categoryName?: string;
  attributesMap?: Map<string, PublicCatalogAttribute>;
  collectionsMap?: Map<string, PublicCatalogCollection>;
  selectedAttributeIds?: string[];
  currencyMode: CurrencyDisplayMode;
  qtyInCart?: number;
  isWishlisted: boolean;
  onToggleWishlist: (productId: string) => void;
  onOpenProduct: (product: PublicShopProduct) => void;
  onQuickAdd: (product: PublicShopProduct) => void;
  onDecrementSimple?: (productId: string) => void;
  canAcceptOrders: boolean;
  compact?: boolean;
}

const HEALTH_FALLBACK_IDS = new Set([
  'vegetarian',
  'vegan',
  'sugar_free',
  'gluten_free',
  'low_sugar',
  'whole_grain',
  'high_fiber',
  'high_protein',
  'natural_sourdough',
]);

function resolveCardAttribute(
  id: string,
  attributesMap?: Map<string, PublicCatalogAttribute>
): { id: string; labelFa: string; labelEn: string; kind: 'health' | 'feature' } | null {
  const fromMap = attributesMap?.get(id);
  if (fromMap) {
    return {
      id: fromMap.id,
      labelFa: fromMap.labelFa,
      labelEn: fromMap.labelEn || fromMap.labelFa,
      kind: fromMap.kind === 'health' ? 'health' : 'feature',
    };
  }
  const fromDefault = DEFAULT_PRODUCT_ATTRIBUTES.find((a) => a.id === id);
  if (fromDefault) {
    return {
      id: fromDefault.id,
      labelFa: fromDefault.labelFa,
      labelEn: fromDefault.labelEn || fromDefault.labelFa,
      kind: fromDefault.kind,
    };
  }
  const fromLegacy = DIETARY_OPTIONS.find((d) => d.id === id);
  if (fromLegacy) {
    return {
      id: fromLegacy.id,
      labelFa: fromLegacy.labelFa,
      labelEn: fromLegacy.labelEn,
      kind: HEALTH_FALLBACK_IDS.has(fromLegacy.id) ? 'health' : 'feature',
    };
  }
  return null;
}

export const StorefrontProductCard: React.FC<StorefrontProductCardProps> = ({
  product,
  lang,
  categoryName,
  attributesMap,
  collectionsMap,
  selectedAttributeIds = [],
  currencyMode,
  qtyInCart = 0,
  isWishlisted,
  onToggleWishlist,
  onOpenProduct,
  onQuickAdd,
  onDecrementSimple,
  canAcceptOrders,
  compact = false,
}) => {
  const t = SHOP_COPY[lang];
  const studioFallback = resolveCategoryStudioArtwork(
    `${product.nameFa} ${product.nameEn || ''}`,
    categoryName || ''
  );
  const cleanPrimaryUrl = sanitizeEditorialImageUrl(product.imageUrl);
  const [imgStage, setImgStage] = useState<'primary' | 'studio' | 'local' | 'mark'>(
    cleanPrimaryUrl ? 'primary' : 'studio'
  );

  useEffect(() => {
    setImgStage(cleanPrimaryUrl ? 'primary' : 'studio');
  }, [product.id, cleanPrimaryUrl]);

  const resolvedSrc =
    imgStage === 'primary'
      ? cleanPrimaryUrl
      : imgStage === 'studio'
      ? studioFallback.src
      : imgStage === 'local'
      ? studioFallback.fallbackSrc
      : '';

  const activeSaleTypes = getActiveSaleTypes(product.saleTypes);
  const startingPriceInfo = getProductStartingPriceRial(
    product.priceRial,
    activeSaleTypes,
    product.packagingFeeRial || 0
  );
  const startingPrice = startingPriceInfo.minTotalRial;
  const hasConfigurableChoices =
    activeSaleTypes.length > 0 ||
    (product.options && product.options.length > 0);

  const productTitle = lang === 'en' ? product.nameEn || product.nameFa : product.nameFa;

  const resolvedAttrs = (product.dietaryLabels || [])
    .map((id) => resolveCardAttribute(id, attributesMap))
    .filter((a): a is NonNullable<typeof a> => Boolean(a))
    .sort((a, b) => {
      const aSel = selectedAttributeIds.includes(a.id) ? 0 : 1;
      const bSel = selectedAttributeIds.includes(b.id) ? 0 : 1;
      if (aSel !== bSel) return aSel - bSel;
      const aHealth = a.kind === 'health' ? 0 : 1;
      const bHealth = b.kind === 'health' ? 0 : 1;
      return aHealth - bHealth;
    });

  const visibleCardAttrs = resolvedAttrs.slice(0, compact ? 2 : 3);
  const extraAttrCount = Math.max(0, resolvedAttrs.length - visibleCardAttrs.length);

  const primaryOccasion = (product.collectionIds || [])
    .map((cid) => collectionsMap?.get(cid))
    .find(Boolean);

  const imageBadgeText = !product.isAvailable
    ? t.unavailable
    : product.featured
    ? t.gattanPick
    : null;

  return (
    <article
      className={`group bg-[#FFFFFF] border rounded-xl overflow-hidden flex flex-col justify-between transition-colors duration-150 ${
        qtyInCart > 0 ? 'border-[#835426]' : 'border-[#D7C5B0] hover:border-[#85866C]'
      } ${!product.isAvailable ? 'opacity-75' : ''}`}
    >
      <div>
        {/* Media Container */}
        <div
          onClick={() => onOpenProduct(product)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenProduct(product);
            }
          }}
          className={`relative w-full overflow-hidden bg-[#F2E9DC] cursor-pointer ${
            compact ? 'aspect-square' : 'aspect-[4/3]'
          }`}
        >
          {imgStage !== 'mark' && resolvedSrc ? (
            <img
              src={resolvedSrc}
              alt={`${productTitle}${categoryName ? ` — ${categoryName}` : ''} | GATTAN`}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => {
                if (imgStage === 'primary') setImgStage('studio');
                else if (imgStage === 'studio' && studioFallback.fallbackSrc !== studioFallback.src) {
                  setImgStage('local');
                } else setImgStage('mark');
              }}
              className={`w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-105 ${
                !product.isAvailable ? 'grayscale-[45%]' : ''
              }`}
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-[#F2E9DC] text-[#493126] p-4 text-center">
              <GattanBrandMark size={38} variant="light" />
              <span className="text-[11px] font-medium text-[#5B4135] line-clamp-1">
                {productTitle}
              </span>
            </div>
          )}

          {/* Single Disciplined Image Badge (Unavailable or Chef's Pick) */}
          {imageBadgeText && (
            <span
              className={`absolute ${
                compact
                  ? `top-2 ${lang === 'fa' ? 'right-2' : 'left-2'} px-2 py-0.5 text-[10px]`
                  : `top-3 ${lang === 'fa' ? 'right-3' : 'left-3'} px-2.5 py-1 text-[11px]`
              } rounded-md font-semibold border ${
                !product.isAvailable
                  ? 'bg-[#FFDAD6] text-[#93000A] border-[#BA1A1A]/25'
                  : 'bg-[#F7F1E7] text-[#493126] border-[#D7C5B0]'
              }`}
            >
              {imageBadgeText}
            </span>
          )}

          {/* Wishlist Toggle */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleWishlist(product.id);
            }}
            aria-label={t.wishlist}
            className={`absolute ${
              compact
                ? `top-2 ${lang === 'fa' ? 'left-2' : 'right-2'} w-8 h-8`
                : `top-3 ${lang === 'fa' ? 'left-3' : 'right-3'} w-9 h-9`
            } rounded-full bg-[#FFFFFF] border border-[#D7C5B0] flex items-center justify-center transition-colors duration-150 cursor-pointer ${
              isWishlisted
                ? 'text-[#BA1A1A] border-[#BA1A1A]/40'
                : 'text-[#493126] hover:bg-[#493126] hover:text-[#F7F1E7]'
            }`}
          >
            <Heart className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} ${isWishlisted ? 'fill-current' : ''}`} />
          </button>
        </div>

        {/* Body */}
        <div
          onClick={() => onOpenProduct(product)}
          className={`${compact ? 'p-3 space-y-1.5' : 'p-4 lg:p-5 space-y-2'} cursor-pointer`}
        >
          {(categoryName || (product.reviewCount && product.reviewCount > 0 && product.ratingAvg)) && (
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#835426]">
              <span className="truncate">{categoryName || ''}</span>
              {product.reviewCount && product.reviewCount > 0 && product.ratingAvg ? (
                <span className="inline-flex items-center gap-0.5 text-[#493126] tabular-nums shrink-0">
                  <Star className="w-3 h-3 fill-[#B98250] text-[#B98250]" />
                  <span>{formatShopDigits(product.ratingAvg.toFixed(1), lang)}</span>
                </span>
              ) : null}
            </div>
          )}

          <h3
            className={`${
              compact ? 'text-[13.5px] leading-snug line-clamp-1' : 'text-[15.5px] sm:text-[16px] leading-snug line-clamp-2'
            } font-bold text-[#2B170D] group-hover:text-[#493126]`}
          >
            {productTitle}
          </h3>

          {/* Concise Dietary / Health Tags + Consumption Occasion Badge on Card */}
          {(visibleCardAttrs.length > 0 || primaryOccasion) && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {visibleCardAttrs.map((attr) => (
                <span
                  key={attr.id}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] sm:text-[10.5px] font-semibold border ${
                    attr.kind === 'health'
                      ? 'bg-[#E4E4C6] text-[#30321D] border-[#85866C]/30'
                      : 'bg-[#FBF7F0] text-[#493126] border-[#D7C5B0]'
                  }`}
                >
                  {attr.kind === 'health' && <Leaf className="w-2.5 h-2.5 shrink-0" />}
                  <span>{lang === 'en' ? attr.labelEn : attr.labelFa}</span>
                </span>
              ))}
              {primaryOccasion && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] sm:text-[10.5px] font-semibold bg-[#E8D8C3]/75 text-[#835426] border border-[#D7C5B0]">
                  <Sparkles className="w-2.5 h-2.5 shrink-0" />
                  <span>
                    {lang === 'en'
                      ? primaryOccasion.titleEn || primaryOccasion.titleFa
                      : primaryOccasion.titleFa}
                  </span>
                </span>
              )}
              {extraAttrCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold text-[#5B4135] bg-[#F2E9DC]">
                  +{formatShopDigits(extraAttrCount, lang)}
                </span>
              )}
            </div>
          )}

          <div className="pt-1 flex items-baseline justify-between gap-2">
            <span
              className={`${
                compact ? 'text-[13px]' : 'text-[15px]'
              } font-bold text-[#493126] tabular-nums`}
            >
              {hasConfigurableChoices && !compact ? t.fromPrice : ''}
              {formatShopMoney(startingPrice, currencyMode, lang)}
            </span>
            {product.trackInventory &&
              product.remainingQty !== null &&
              product.isAvailable &&
              product.remainingQty <= 5 && (
                <span className="text-[10.5px] font-semibold text-[#835426] tabular-nums">
                  {formatShopDigits(product.remainingQty, lang)} {t.remainingSuffix}
                </span>
              )}
          </div>
        </div>
      </div>

      {/* Action Footer — Preserves Exact Current Behavior (Inline Stepper for Simple Items, Detail Modal for Configurable) */}
      <div className={compact ? 'px-3 pb-3' : 'px-4 lg:px-5 pb-4 lg:pb-5'}>
        {qtyInCart > 0 && !hasConfigurableChoices && canAcceptOrders && product.isAvailable ? (
          <div className="w-full min-h-[42px] px-1.5 rounded-lg bg-[#FBF7F0] border border-[#835426]/50 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onQuickAdd(product)}
              className="w-8 h-8 rounded-md bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] flex items-center justify-center cursor-pointer transition-colors"
              aria-label="+"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onOpenProduct(product)}
              className="text-[13px] font-bold text-[#493126] tabular-nums cursor-pointer px-2"
              title={productTitle}
            >
              {formatShopDigits(qtyInCart, lang)}
            </button>
            <button
              type="button"
              onClick={() => onDecrementSimple?.(product.id)}
              className="w-8 h-8 rounded-md bg-[#FFFFFF] border border-[#D7C5B0] hover:bg-[#E8D8C3] text-[#493126] flex items-center justify-center cursor-pointer transition-colors"
              aria-label="-"
            >
              {qtyInCart === 1 ? <Trash2 className="w-3.5 h-3.5" /> : <Minus className="w-4 h-4" />}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!product.isAvailable || !canAcceptOrders}
            onClick={() => {
              if (hasConfigurableChoices) {
                onOpenProduct(product);
              } else {
                onQuickAdd(product);
              }
            }}
            className={`w-full ${
              compact ? 'min-h-[40px] text-[12px] px-2.5' : 'min-h-[44px] text-[13px] px-4'
            } rounded-lg font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              !product.isAvailable
                ? 'bg-[#F2E9DC] text-[#5B4135] border border-[#D7C5B0]'
                : hasConfigurableChoices
                ? 'bg-[#FBF7F0] text-[#493126] border border-[#D7C5B0] hover:bg-[#E8D8C3]'
                : 'bg-[#493126] text-[#F7F1E7] hover:bg-[#835426]'
            }`}
          >
            {!product.isAvailable ? (
              <span>{t.unavailable}</span>
            ) : !canAcceptOrders ? (
              <span>{t.outOfHours}</span>
            ) : hasConfigurableChoices ? (
              <>
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {qtyInCart > 0
                    ? `${compact ? t.selectShort : t.selectAndBuy} (${formatShopDigits(qtyInCart, lang)})`
                    : compact
                    ? t.selectShort
                    : t.selectAndBuy}
                </span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4 shrink-0" />
                <span>{compact ? t.addShort : t.addToCart}</span>
              </>
            )}
          </button>
        )}
      </div>
    </article>
  );
};
