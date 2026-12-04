/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GATTAN Product Detail & Add-to-Cart Modal Box (Req #14)
 * Stitch Design System: Warm Ivory (#F7F1E7), White (#FFFFFF), Soft Beige (#E8D8C3),
 * Chocolate Brown (#493126), Secondary Caramel (#835426), 1px #D7C5B0 hairlines, zero blur.
 * Preserves 100% of sale types, packaging options, product option groups, transparent
 * price breakdown, live stock caps, item notes, allergens, wishlist, and real backend reviews.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Heart,
  Leaf,
  MessageSquare,
  Minus,
  Package,
  Plus,
  ShoppingBag,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import type { CurrencyDisplayMode } from '../../shared/currency';
import {
  ALLERGEN_OPTIONS,
  DEFAULT_PRODUCT_ATTRIBUTES,
  DIETARY_OPTIONS,
} from '../../shared/digitalMenu';
import {
  calculateSaleTypeLinePricing,
  formatBaseQtyFa,
  getActiveSaleTypes,
  resolveDefaultSaleSelection,
  roundBaseQty,
  type OnlineProductReviewRecord,
  type ProductRatingSummary,
  type PublicCatalogAttribute,
  type PublicShopCatalogPayload,
  type PublicShopProduct,
  type ShopCustomerProfile,
} from '../../shared/onlineStore';
import {
  fetchProductReviewsApi,
  submitProductReviewApi,
} from '../../services/onlineStoreService';
import { resolveCategoryStudioArtwork } from '../PublicEditorialVisuals';
import { GattanBrandMark } from '../GattanBrandMark';
import {
  SHOP_COPY,
  formatShopDigits,
  formatShopMoney,
  type ShopLang,
} from './shopI18n';

export interface ProductDetailModalAddPayload {
  product: PublicShopProduct;
  quantity: number;
  saleTypeId?: string;
  packagingOptionId?: string;
  selectedOptionIds: Array<{ groupId: string; choiceId: string }>;
  itemNote: string;
}

interface StorefrontProductDetailModalProps {
  catalog: PublicShopCatalogPayload;
  product: PublicShopProduct | null;
  lang: ShopLang;
  currencyMode: CurrencyDisplayMode;
  attributesMap: Map<string, PublicCatalogAttribute>;
  existingCartBaseQty: number;
  isWishlisted: boolean;
  customer: ShopCustomerProfile | null;
  onClose: () => void;
  onToggleWishlist: (productId: string) => void;
  onAddToCart: (payload: ProductDetailModalAddPayload) => void;
  onRequireLoginForReview: () => void;
}

export const StorefrontProductDetailModal: React.FC<StorefrontProductDetailModalProps> = ({
  catalog,
  product,
  lang,
  currencyMode,
  attributesMap,
  existingCartBaseQty,
  isWishlisted,
  customer,
  onClose,
  onToggleWishlist,
  onAddToCart,
  onRequireLoginForReview,
}) => {
  const t = SHOP_COPY[lang];
  const [saleTypeId, setSaleTypeId] = useState('');
  const [packagingId, setPackagingId] = useState('');
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [quantity, setQuantity] = useState(1);
  const [itemNote, setItemNote] = useState('');
  const [imgStage, setImgStage] = useState<'primary' | 'stitch' | 'local' | 'mark'>('primary');
  const [activeTab, setActiveTab] = useState<'order' | 'reviews'>('order');

  // Real Backend Reviews
  const [reviews, setReviews] = useState<OnlineProductReviewRecord[]>([]);
  const [ratingSummary, setRatingSummary] = useState<ProductRatingSummary>({
    productId: '',
    avgRating: 0,
    reviewCount: 0,
  });
  const [loadingReviews, setLoadingReviews] = useState(false);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewAuthor, setReviewAuthor] = useState(customer?.fullName || '');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!product) return;
    const def = resolveDefaultSaleSelection(product.saleTypes);
    setSaleTypeId(def.saleType?.id || '');
    setPackagingId(def.packagingOption?.id || '');
    const initOpts: Record<string, string> = {};
    for (const grp of product.options || []) {
      if (grp.required && grp.choices.length > 0) {
        initOpts[grp.id] = grp.choices[0].id;
      }
    }
    setSelectedOptions(initOpts);
    setQuantity(1);
    setItemNote('');
    setImgStage(product.imageUrl ? 'primary' : 'stitch');
    setActiveTab('order');
    setReviewFeedback(null);
    setRatingSummary({
      productId: product.id,
      avgRating: product.ratingAvg || 0,
      reviewCount: product.reviewCount || 0,
    });
  }, [product]);

  useEffect(() => {
    if (customer?.fullName && !reviewAuthor) {
      setReviewAuthor(customer.fullName);
    }
  }, [customer?.fullName, reviewAuthor]);

  useEffect(() => {
    if (!product) return;
    let cancelled = false;
    setLoadingReviews(true);
    fetchProductReviewsApi(product.id, catalog.branchSlug || catalog.branchId)
      .then((res) => {
        if (cancelled) return;
        setReviews(res.reviews || []);
        if (res.summary) setRatingSummary(res.summary);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingReviews(false);
      });
    return () => {
      cancelled = true;
    };
  }, [product, catalog.branchId, catalog.branchSlug]);

  useEffect(() => {
    if (!product) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [product, onClose]);

  const activeSaleTypes = useMemo(
    () => (product ? getActiveSaleTypes(product.saleTypes) : []),
    [product]
  );

  const selectedSaleType = useMemo(
    () => activeSaleTypes.find((s) => s.id === saleTypeId) || activeSaleTypes[0] || null,
    [activeSaleTypes, saleTypeId]
  );

  const activePackagingOptions = selectedSaleType?.packagingOptions || [];
  const selectedPackaging = useMemo(
    () =>
      activePackagingOptions.find((p) => p.id === packagingId) ||
      activePackagingOptions.find((p) => p.isDefault) ||
      activePackagingOptions[0] ||
      null,
    [activePackagingOptions, packagingId]
  );

  const optionsDeltaRial = useMemo(() => {
    if (!product) return 0;
    let delta = 0;
    for (const grp of product.options || []) {
      const choiceId = selectedOptions[grp.id];
      const choice = grp.choices.find((c) => c.id === choiceId);
      if (choice) delta += Number(choice.priceDeltaRial || 0);
    }
    return delta;
  }, [product, selectedOptions]);

  const pricing = useMemo(() => {
    if (!product) {
      return {
        saleTypeBasePriceRial: 0,
        optionsDeltaRial: 0,
        packagingFeeRial: 0,
        lineBaseTotalRial: 0,
        linePackagingTotalRial: 0,
        lineTotalRial: 0,
        baseEquivalentPerUnit: 1,
        baseEquivalentTotal: 1,
      };
    }
    return calculateSaleTypeLinePricing({
      baseUnitPriceRial: product.priceRial,
      saleType: selectedSaleType,
      packagingOption: selectedPackaging,
      optionsDeltaRial,
      quantity,
      legacyPackagingFeeRial: product.packagingFeeRial || 0,
    });
  }, [product, selectedSaleType, selectedPackaging, optionsDeltaRial, quantity]);

  const maxAllowedQty = useMemo(() => {
    if (!product || !product.isAvailable) return 0;
    if (product.trackInventory && product.remainingQty !== null) {
      const avail = Math.max(0, roundBaseQty(product.remainingQty - existingCartBaseQty, 3));
      const byStock = Math.floor((avail + 1e-6) / Math.max(0.001, pricing.baseEquivalentPerUnit));
      return Math.max(0, Math.min(product.maxPerOrder, byStock));
    }
    return product.maxPerOrder;
  }, [product, existingCartBaseQty, pricing.baseEquivalentPerUnit]);

  useEffect(() => {
    if (maxAllowedQty > 0 && quantity > maxAllowedQty) {
      setQuantity(maxAllowedQty);
    }
  }, [maxAllowedQty, quantity]);

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product) return;
    if (!customer) {
      onRequireLoginForReview();
      return;
    }
    if (!reviewComment.trim() || reviewComment.trim().length < 4) {
      setReviewFeedback({
        type: 'err',
        text: lang === 'fa' ? 'لطفاً حداقل ۴ کاراکتر برای دیدگاه بنویسید.' : 'Please write at least 4 characters.',
      });
      return;
    }
    setReviewSubmitting(true);
    setReviewFeedback(null);
    try {
      const res = await submitProductReviewApi(product.id, {
        branchId: catalog.branchId,
        productName: product.nameFa,
        authorName: reviewAuthor.trim() || customer.fullName || 'مشتری گاتان',
        rating: reviewRating,
        comment: reviewComment.trim(),
      });
      setReviewComment('');
      setReviewFeedback({
        type: 'ok',
        text:
          lang === 'fa'
            ? res.messageFa || 'دیدگاه شما ثبت شد و پس از تأیید نمایش داده می‌شود.'
            : 'Thank you! Your review has been submitted for approval.',
      });
    } catch (err: any) {
      setReviewFeedback({
        type: 'err',
        text: err?.message || (lang === 'fa' ? 'خطا در ثبت دیدگاه.' : 'Could not submit review.'),
      });
    } finally {
      setReviewSubmitting(false);
    }
  };

  if (!product) return null;

  const category = catalog.categories.find((c) => c.id === product.categoryId);
  const categoryName = category
    ? lang === 'en'
      ? category.nameEn || category.nameFa
      : category.nameFa
    : '';
  const productTitle = lang === 'en' ? product.nameEn || product.nameFa : product.nameFa;
  const productDesc = lang === 'en' ? product.descriptionEn || product.descriptionFa : product.descriptionFa;
  const studioFallback = resolveCategoryStudioArtwork(
    `${product.nameFa} ${product.nameEn || ''}`,
    category?.nameFa || ''
  );
  const resolvedSrc =
    imgStage === 'primary'
      ? product.imageUrl
      : imgStage === 'stitch'
      ? studioFallback.src
      : imgStage === 'local'
      ? studioFallback.fallbackSrc
      : '';

  const canAcceptOrders = catalog.storeEnabled && catalog.acceptingOrders;
  const canAdd = product.isAvailable && canAcceptOrders && maxAllowedQty > 0;

  const secondaryTitle =
    lang === 'en'
      ? product.nameFa && product.nameFa !== productTitle
        ? product.nameFa
        : ''
      : product.nameEn && product.nameEn !== productTitle
      ? product.nameEn
      : '';

  const secondaryDesc =
    lang === 'en'
      ? product.descriptionFa && product.descriptionEn && product.descriptionFa !== product.descriptionEn
        ? product.descriptionFa
        : ''
      : product.descriptionEn && product.descriptionFa && product.descriptionEn !== product.descriptionFa
      ? product.descriptionEn
      : '';

  const healthFallbackSet = new Set([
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

  const productAttrs = (product.dietaryLabels || [])
    .map((id) => {
      const fromMap = attributesMap.get(id);
      if (fromMap) return fromMap;
      const fromDef = DEFAULT_PRODUCT_ATTRIBUTES.find((a) => a.id === id);
      if (fromDef) {
        return {
          id: fromDef.id,
          labelFa: fromDef.labelFa,
          labelEn: fromDef.labelEn,
          descriptionFa: fromDef.descriptionFa,
          descriptionEn: fromDef.descriptionEn,
          kind: fromDef.kind,
          productCount: 1,
        };
      }
      const fromLegacy = DIETARY_OPTIONS.find((d) => d.id === id);
      if (fromLegacy) {
        return {
          id: fromLegacy.id,
          labelFa: fromLegacy.labelFa,
          labelEn: fromLegacy.labelEn,
          kind: (healthFallbackSet.has(fromLegacy.id) ? 'health' : 'feature') as 'health' | 'feature',
          productCount: 1,
        };
      }
      return null;
    })
    .filter((a): a is PublicCatalogAttribute => Boolean(a));

  const productOccasions = (catalog.collections || []).filter((col) =>
    (product.collectionIds || []).includes(col.id) || (col.productIds || []).includes(product.id)
  );

  const weightLabelText = product.weightGrams
    ? `${formatShopDigits(product.weightGrams, lang)} ${lang === 'fa' ? 'گرم' : 'g'}`
    : product.unit || '';

  const handleConfirmAdd = () => {
    if (!canAdd) return;
    const optionEntries = Object.entries(selectedOptions)
      .filter(([, choiceId]) => Boolean(choiceId))
      .map(([groupId, choiceId]) => ({ groupId, choiceId }));
    onAddToCart({
      product,
      quantity: Math.max(1, Math.min(maxAllowedQty, quantity)),
      saleTypeId: selectedSaleType?.id,
      packagingOptionId: selectedPackaging?.id,
      selectedOptionIds: optionEntries,
      itemNote: itemNote.trim(),
    });
    onClose();
  };

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label={productTitle}
      >
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 bg-[#2B170D]/55"
        />

        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20, scale: 0.985 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full sm:max-w-2xl max-h-[92vh] bg-[#F7F1E7] border border-[#D7C5B0] rounded-t-2xl sm:rounded-2xl overflow-hidden flex flex-col text-[#2B170D]"
        >
          {/* Top Visual + Close & Wishlist Controls */}
          <div className="relative h-52 sm:h-64 w-full bg-[#F2E9DC] shrink-0 overflow-hidden border-b border-[#D7C5B0]">
            {imgStage !== 'mark' && resolvedSrc ? (
              <img
                src={resolvedSrc}
                alt={productTitle}
                referrerPolicy="no-referrer"
                onError={() => {
                  if (imgStage === 'primary') setImgStage('stitch');
                  else if (imgStage === 'stitch') setImgStage('local');
                  else setImgStage('mark');
                }}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-[#F2E9DC]">
                <GattanBrandMark size={48} variant="light" />
              </div>
            )}

            <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onClose}
                className="w-10 h-10 rounded-full bg-[#F7F1E7] border border-[#D7C5B0] text-[#493126] hover:bg-[#E8D8C3] flex items-center justify-center cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() => onToggleWishlist(product.id)}
                className={`w-10 h-10 rounded-full bg-[#F7F1E7] border border-[#D7C5B0] flex items-center justify-center cursor-pointer transition-colors ${
                  isWishlisted ? 'text-[#BA1A1A] border-[#BA1A1A]/40' : 'text-[#493126] hover:bg-[#E8D8C3]'
                }`}
                aria-label={t.wishlist}
              >
                <Heart className={`w-4 h-4 ${isWishlisted ? 'fill-current' : ''}`} />
              </button>
            </div>

            {!product.isAvailable && (
              <div className="absolute inset-0 bg-[#2B170D]/45 flex items-center justify-center">
                <span className="px-4 py-1.5 rounded-lg bg-[#F7F1E7] text-[#493126] text-xs font-bold border border-[#D7C5B0]">
                  {t.unavailable}
                </span>
              </div>
            )}
          </div>

          {/* Scrollable Details Body */}
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
            {/* Title, Category, Rating & SKU */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <div className="flex items-center gap-2 font-semibold text-[#835426]">
                  {categoryName && <span>{categoryName}</span>}
                  {product.code && (
                    <span className="gattan-mono text-[11px] text-[#5B4135]" dir="ltr">
                      #{product.code}
                    </span>
                  )}
                </div>
                {ratingSummary.reviewCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('reviews')}
                    className="inline-flex items-center gap-1 text-[#493126] font-bold cursor-pointer tabular-nums"
                  >
                    <Star className="w-3.5 h-3.5 fill-[#B98250] text-[#B98250]" />
                    <span>{formatShopDigits(ratingSummary.avgRating.toFixed(1), lang)}</span>
                    <span className="text-[#5B4135] font-normal">
                      ({formatShopDigits(ratingSummary.reviewCount, lang)})
                    </span>
                  </button>
                )}
              </div>

              <div className="space-y-1">
                <h2 className="text-[20px] sm:text-[22px] font-bold text-[#493126] leading-snug">
                  {productTitle}
                </h2>
                {secondaryTitle && (
                  <div
                    dir={lang === 'en' ? 'rtl' : 'ltr'}
                    className={`text-[12.5px] font-medium text-[#835426]/85 ${
                      lang === 'en' ? 'text-right' : 'text-left'
                    }`}
                  >
                    {secondaryTitle}
                  </div>
                )}
              </div>

              {/* Weight & Prep Time Facts */}
              {(weightLabelText || (product.prepMinutes && product.prepMinutes > 0)) && (
                <div className="flex flex-wrap items-center gap-3 text-[11.5px] font-medium text-[#5B4135]">
                  {weightLabelText && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#FBF7F0] border border-[#D7C5B0]">
                      <Package className="w-3 h-3 text-[#835426]" />
                      <span>
                        {t.weightLabel}: {weightLabelText}
                      </span>
                    </span>
                  )}
                  {product.prepMinutes && product.prepMinutes > 0 && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#FBF7F0] border border-[#D7C5B0] tabular-nums">
                      <Clock className="w-3 h-3 text-[#835426]" />
                      <span>
                        {t.prepTimeLabel}: {formatShopDigits(product.prepMinutes, lang)} {t.minutes}
                      </span>
                    </span>
                  )}
                </div>
              )}

              {/* Bilingual Descriptions (Full details in modal) */}
              {productDesc && (
                <p className="text-[13.5px] leading-7 text-[#5B4135]">{productDesc}</p>
              )}
              {secondaryDesc && (
                <p
                  dir={lang === 'en' ? 'rtl' : 'ltr'}
                  className={`text-[12px] leading-6 text-[#5B4135]/80 pt-1.5 border-t border-[#D7C5B0]/55 ${
                    lang === 'en' ? 'text-right' : 'text-left'
                  }`}
                >
                  {secondaryDesc}
                </p>
              )}

              {/* Dietary / Health Attributes & Optional Attribute Explanations */}
              {productAttrs.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#FBF7F0] border border-[#D7C5B0] space-y-2">
                  <div className="text-[11.5px] font-bold text-[#493126] flex items-center gap-1.5">
                    <Leaf className="w-3.5 h-3.5 text-[#5E6148]" />
                    <span>{t.attributesHeading}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {productAttrs.map((attr) => (
                      <span
                        key={attr.id}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                          attr.kind === 'health'
                            ? 'bg-[#E4E4C6] text-[#30321D] border-[#85866C]/30'
                            : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0]'
                        }`}
                      >
                        {attr.kind === 'health' && <Leaf className="w-3 h-3 shrink-0" />}
                        <span>{lang === 'en' ? attr.labelEn || attr.labelFa : attr.labelFa}</span>
                      </span>
                    ))}
                  </div>
                  {productAttrs.some((a) =>
                    Boolean(lang === 'en' ? a.descriptionEn || a.descriptionFa : a.descriptionFa)
                  ) && (
                    <div className="space-y-1 pt-1 border-t border-[#D7C5B0]/60">
                      {productAttrs.map((attr) => {
                        const desc = lang === 'en' ? attr.descriptionEn || attr.descriptionFa : attr.descriptionFa;
                        if (!desc) return null;
                        return (
                          <div key={`desc-${attr.id}`} className="text-[11.5px] leading-5 text-[#5B4135]">
                            <strong className="text-[#493126]">
                              {lang === 'en' ? attr.labelEn || attr.labelFa : attr.labelFa}:
                            </strong>{' '}
                            {desc}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Consumption Occasions (موقعیت مصرف) */}
              {productOccasions.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#FFFFFF] border border-[#D7C5B0] space-y-2">
                  <div className="text-[11.5px] font-bold text-[#835426] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{t.consumptionOccasions}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {productOccasions.map((occ) => (
                      <span
                        key={occ.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#E8D8C3]/70 border border-[#D7C5B0] text-[11px] font-semibold text-[#493126]"
                      >
                        <span>{lang === 'en' ? occ.titleEn || occ.titleFa : occ.titleFa}</span>
                      </span>
                    ))}
                  </div>
                  {productOccasions.some((occ) =>
                    Boolean(lang === 'en' ? occ.descriptionEn || occ.descriptionFa : occ.descriptionFa)
                  ) && (
                    <div className="space-y-1 pt-1 border-t border-[#D7C5B0]/55">
                      {productOccasions.map((occ) => {
                        const occDesc =
                          lang === 'en' ? occ.descriptionEn || occ.descriptionFa : occ.descriptionFa;
                        if (!occDesc) return null;
                        return (
                          <p key={`occ-desc-${occ.id}`} className="text-[11.5px] leading-5 text-[#5B4135]">
                            {occDesc}
                          </p>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Allergens Warning Card (Prominent in Details Header) */}
              {product.allergens && product.allergens.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#FBF7F0] border border-[#835426]/35 space-y-2">
                  <div className="text-[11.5px] font-bold text-[#835426] flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{t.allergensTitle}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {product.allergens.map((id) => {
                      const found = ALLERGEN_OPTIONS.find((a) => a.id === id);
                      const lbl = found ? (lang === 'en' ? found.labelEn : found.labelFa) : id;
                      return (
                        <span
                          key={id}
                          className="px-2.5 py-0.5 rounded-md bg-[#FFFFFF] border border-[#D7C5B0] text-[11px] font-semibold text-[#493126]"
                        >
                          {lbl}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Clean Tab Switcher: Order Config vs Customer Reviews */}
            <div className="flex items-center gap-2 border-b border-[#D7C5B0] pb-2.5">
              <button
                type="button"
                onClick={() => setActiveTab('order')}
                className={`px-3.5 py-2 rounded-lg text-[12.5px] font-bold transition-colors cursor-pointer ${
                  activeTab === 'order'
                    ? 'bg-[#493126] text-[#F7F1E7]'
                    : 'bg-[#FFFFFF] border border-[#D7C5B0] text-[#5B4135] hover:bg-[#E8D8C3]'
                }`}
              >
                {lang === 'fa' ? 'انتخاب و سفارش' : 'Configure & Order'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('reviews')}
                className={`px-3.5 py-2 rounded-lg text-[12.5px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeTab === 'reviews'
                    ? 'bg-[#493126] text-[#F7F1E7]'
                    : 'bg-[#FFFFFF] border border-[#D7C5B0] text-[#5B4135] hover:bg-[#E8D8C3]'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>
                  {t.reviewsTabTitle} ({formatShopDigits(ratingSummary.reviewCount, lang)})
                </span>
              </button>
            </div>

            {activeTab === 'order' ? (
              <div className="space-y-5">
                {/* 1. Sale Types (Weight / Pack / Piece) */}
                {activeSaleTypes.length > 0 && (
                  <div className="space-y-2.5">
                    <label className="block text-[13px] font-bold text-[#493126]">
                      {t.selectSaleType}
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {activeSaleTypes.map((st) => {
                        const selected = selectedSaleType?.id === st.id;
                        const stPrice = calculateSaleTypeLinePricing({
                          baseUnitPriceRial: product.priceRial,
                          saleType: st,
                          packagingOption: null,
                          optionsDeltaRial: 0,
                          quantity: 1,
                          legacyPackagingFeeRial: 0,
                        }).saleTypeBasePriceRial;
                        return (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => {
                              setSaleTypeId(st.id);
                              const defPkg =
                                st.packagingOptions.find((p) => p.isDefault) ||
                                st.packagingOptions[0] ||
                                null;
                              setPackagingId(defPkg?.id || '');
                            }}
                            className={`p-3 rounded-xl border text-start transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                              selected
                                ? 'bg-[#E8D8C3] border-[#493126] text-[#2B170D]'
                                : 'bg-[#FFFFFF] border-[#D7C5B0] hover:border-[#85866C] text-[#2B170D]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-[13px] font-bold truncate">{st.title}</div>
                              {st.description && (
                                <div className="text-[11px] text-[#5B4135] truncate mt-0.5">
                                  {st.description}
                                </div>
                              )}
                            </div>
                            <span className="text-[12.5px] font-bold text-[#493126] tabular-nums shrink-0">
                              {formatShopMoney(stPrice, currencyMode, lang)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 2. Packaging Options */}
                {activePackagingOptions.length > 0 && (
                  <div className="space-y-2.5">
                    <label className="text-[13px] font-bold text-[#493126] flex items-center gap-1.5">
                      <Package className="w-4 h-4 text-[#835426]" />
                      <span>{t.selectPackaging}</span>
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {activePackagingOptions.map((pkg) => {
                        const selected = selectedPackaging?.id === pkg.id;
                        return (
                          <button
                            key={pkg.id}
                            type="button"
                            onClick={() => setPackagingId(pkg.id)}
                            className={`p-3 rounded-xl border text-start transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                              selected
                                ? 'bg-[#E8D8C3] border-[#493126]'
                                : 'bg-[#FFFFFF] border-[#D7C5B0] hover:border-[#85866C]'
                            }`}
                          >
                            <span className="text-[12.5px] font-semibold truncate">{pkg.title}</span>
                            <span className="text-[12px] font-bold text-[#835426] tabular-nums shrink-0">
                              {pkg.feeRial > 0
                                ? `+${formatShopMoney(pkg.feeRial, currencyMode, lang)}`
                                : t.free}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 3. Custom Option Groups */}
                {(product.options || []).map((grp) => (
                  <div key={grp.id} className="space-y-2.5">
                    <div className="flex items-center justify-between text-[13px] font-bold text-[#493126]">
                      <span>{grp.title}</span>
                      {grp.required && (
                        <span className="text-[11px] font-semibold text-[#835426]">
                          {lang === 'fa' ? 'الزامی' : 'Required'}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {grp.choices.map((ch) => {
                        const active = selectedOptions[grp.id] === ch.id;
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() =>
                              setSelectedOptions((prev) => ({
                                ...prev,
                                [grp.id]:
                                  !grp.required && prev[grp.id] === ch.id ? '' : ch.id,
                              }))
                            }
                            className={`px-3 py-2 rounded-lg border text-[12.5px] font-semibold transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                                : 'bg-[#FFFFFF] text-[#2B170D] border-[#D7C5B0] hover:bg-[#E8D8C3]'
                            }`}
                          >
                            <span>{ch.label}</span>
                            {ch.priceDeltaRial > 0 && (
                              <span className="mx-1 opacity-85 tabular-nums">
                                (+{formatShopMoney(ch.priceDeltaRial, currencyMode, lang)})
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {/* 4. Item Note */}
                <div className="space-y-1.5">
                  <label className="block text-[12.5px] font-bold text-[#493126]">
                    {t.itemNoteLabel}
                  </label>
                  <input
                    type="text"
                    value={itemNote}
                    onChange={(e) => setItemNote(e.target.value)}
                    placeholder={t.itemNotePlaceholder}
                    className="w-full h-11 px-3.5 rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[13px] text-[#2B170D] placeholder-[#5B4135]/60 focus:outline-none focus:border-[#493126]"
                  />
                </div>

                {/* 5. Transparent Price Breakdown */}
                <div className="p-4 rounded-xl bg-[#FFFFFF] border border-[#D7C5B0] space-y-2 text-[12.5px]">
                  <div className="flex justify-between text-[#5B4135]">
                    <span>
                      {t.basePrice} ({formatShopDigits(quantity, lang)}×)
                    </span>
                    <span className="tabular-nums font-medium">
                      {formatShopMoney(pricing.saleTypeBasePriceRial * quantity, currencyMode, lang)}
                    </span>
                  </div>
                  {optionsDeltaRial > 0 && (
                    <div className="flex justify-between text-[#5B4135]">
                      <span>{t.optionsDelta}</span>
                      <span className="tabular-nums font-medium">
                        +{formatShopMoney(optionsDeltaRial * quantity, currencyMode, lang)}
                      </span>
                    </div>
                  )}
                  {pricing.linePackagingTotalRial > 0 && (
                    <div className="flex justify-between text-[#5B4135]">
                      <span>{t.packagingCost}</span>
                      <span className="tabular-nums font-medium">
                        +{formatShopMoney(pricing.linePackagingTotalRial, currencyMode, lang)}
                      </span>
                    </div>
                  )}
                  <div className="pt-2 border-t border-[#D7C5B0] flex justify-between text-[14px] font-bold text-[#493126]">
                    <span>{t.lineTotal}</span>
                    <span className="tabular-nums">
                      {formatShopMoney(pricing.lineTotalRial, currencyMode, lang)}
                    </span>
                  </div>
                  {product.trackInventory && product.remainingQty !== null && product.isAvailable && (
                    <div className="text-[11px] text-[#835426] pt-0.5 tabular-nums">
                      {t.maxStockHint}: {formatBaseQtyFa(product.remainingQty, product.unit)}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* Real Customer Reviews Tab */
              <div className="space-y-5">
                {loadingReviews ? (
                  <div className="py-8 text-center text-[13px] text-[#5B4135]">...</div>
                ) : reviews.length === 0 ? (
                  <div className="p-5 rounded-xl bg-[#FBF7F0] border border-[#D7C5B0] text-center text-[13px] text-[#5B4135]">
                    {t.noReviewsYet}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {reviews.map((rev) => (
                      <div
                        key={rev.id}
                        className="p-4 rounded-xl bg-[#FFFFFF] border border-[#D7C5B0] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] font-bold text-[#493126]">{rev.authorName}</span>
                            {rev.verifiedPurchase && (
                              <span className="px-2 py-0.5 rounded bg-[#E4E4C6] text-[#30321D] text-[10px] font-semibold">
                                {t.verifiedBuyer}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-0.5 text-[#B98250]">
                            {[1, 2, 3, 4, 5].map((n) => (
                              <Star
                                key={n}
                                className={`w-3.5 h-3.5 ${n <= rev.rating ? 'fill-current' : 'opacity-25'}`}
                              />
                            ))}
                          </div>
                        </div>
                        <p className="text-[13px] leading-6 text-[#5B4135]">{rev.comment}</p>
                        {rev.adminReply && (
                          <div className="p-2.5 rounded-lg bg-[#FBF7F0] border border-[#D7C5B0] text-[12px] text-[#493126]">
                            <strong>{lang === 'fa' ? 'پاسخ گاتان:' : 'GATTAN Reply:'}</strong> {rev.adminReply}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Submit Review Form */}
                <form
                  onSubmit={handleSubmitReview}
                  className="p-4 rounded-xl bg-[#FBF7F0] border border-[#D7C5B0] space-y-3"
                >
                  <div className="text-[13px] font-bold text-[#493126]">{t.writeReviewTitle}</div>

                  {!customer ? (
                    <button
                      type="button"
                      onClick={onRequireLoginForReview}
                      className="w-full py-2.5 px-4 rounded-lg bg-[#493126] text-[#F7F1E7] text-[12.5px] font-semibold cursor-pointer"
                    >
                      {t.loginToReview}
                    </button>
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setReviewRating(n)}
                            className="p-1 cursor-pointer text-[#B98250]"
                            aria-label={`${n} stars`}
                          >
                            <Star
                              className={`w-5 h-5 ${n <= reviewRating ? 'fill-current' : 'opacity-30'}`}
                            />
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={reviewAuthor}
                        onChange={(e) => setReviewAuthor(e.target.value)}
                        placeholder={t.yourName}
                        className="w-full h-10 px-3 rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[13px]"
                      />
                      <textarea
                        rows={3}
                        value={reviewComment}
                        onChange={(e) => setReviewComment(e.target.value)}
                        placeholder={t.yourReviewPlaceholder}
                        className="w-full p-3 rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[13px]"
                      />
                      {reviewFeedback && (
                        <div
                          className={`p-2.5 rounded-lg text-[12px] flex items-center gap-2 ${
                            reviewFeedback.type === 'ok'
                              ? 'bg-[#E4E4C6] text-[#30321D]'
                              : 'bg-[#FFDAD6] text-[#93000A]'
                          }`}
                        >
                          {reviewFeedback.type === 'ok' ? (
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                          ) : (
                            <AlertCircle className="w-4 h-4 shrink-0" />
                          )}
                          <span>{reviewFeedback.text}</span>
                        </div>
                      )}
                      <button
                        type="submit"
                        disabled={reviewSubmitting}
                        className="px-4 py-2.5 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] text-[12.5px] font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {reviewSubmitting ? '...' : t.submitReview}
                      </button>
                    </>
                  )}
                </form>
              </div>
            )}
          </div>

          {/* Sticky Bottom Purchase Bar */}
          <div className="p-4 sm:px-6 bg-[#FFFFFF] border-t border-[#D7C5B0] flex items-center justify-between gap-3 shrink-0">
            {/* Quantity Stepper */}
            <div className="flex items-center gap-1.5 bg-[#FBF7F0] border border-[#D7C5B0] rounded-lg p-1 shrink-0">
              <button
                type="button"
                disabled={!canAdd || quantity >= maxAllowedQty}
                onClick={() => setQuantity((q) => Math.min(maxAllowedQty, q + 1))}
                className="w-9 h-9 rounded-md bg-[#493126] text-[#F7F1E7] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                aria-label="+"
              >
                <Plus className="w-4 h-4" />
              </button>
              <span className="min-w-[28px] text-center text-[14px] font-bold text-[#493126] tabular-nums">
                {formatShopDigits(quantity, lang)}
              </span>
              <button
                type="button"
                disabled={quantity <= 1}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="w-9 h-9 rounded-md bg-[#FFFFFF] border border-[#D7C5B0] text-[#493126] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                aria-label="-"
              >
                <Minus className="w-4 h-4" />
              </button>
            </div>

            {/* Primary Add Button */}
            <button
              type="button"
              disabled={!canAdd}
              onClick={handleConfirmAdd}
              className="flex-1 min-h-[46px] px-5 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] font-bold text-[13.5px] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ShoppingBag className="w-4 h-4 shrink-0" />
              <span>
                {!product.isAvailable
                  ? t.unavailable
                  : !canAcceptOrders
                  ? t.outOfHours
                  : `${t.addSelectedToCart} · ${formatShopMoney(pricing.lineTotalRial, currencyMode, lang)}`}
              </span>
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
