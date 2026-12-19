/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Public Online Storefront (/shop, /shop/:branchSlug) & Live Order Tracker (/shop/track)
 * Boutique artisan boulangerie & patisserie retail storefront with editorial photography,
 * spring micro-interactions, morphing cart steppers, animated slide-over bag, and live
 * order progress visualization. Fully isolated from ERP dark/light overrides.
 */

import React, { Suspense, lazy, useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'motion/react';
import {
  Truck,
  Store,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  MapPin,
  CreditCard,
  ArrowRight,
  RefreshCw,
  Navigation,
  Crosshair,
  ShieldCheck,
  Calendar,
  Loader2,
  BookmarkPlus,
  Tag,
  Wallet,
  Gift,
  X,
} from 'lucide-react';
import {
  DIETARY_OPTIONS,
  buildPublicDigitalMenuPayload,
} from '../shared/digitalMenu';
import { formatMoneyFa, toFaDigits } from '../shared/currency';
import {
  DELIVERY_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  calculateAutoDeliveryQuote,
  calculateSaleTypeLinePricing,
  formatBaseQtyFa,
  getActiveSaleTypes,
  isValidGeoCoord,
  isValidIranianMobile,
  normalizeIranianMobile,
  resolveDefaultSaleSelection,
  roundBaseQty,
  type AutoDeliveryQuote,
  type FulfillmentType,
  type OnlineOrderRecord,
  type OnlinePaymentMethod,
  type OnlineProductReviewRecord,
  type ProductPackagingOption,
  type ProductSaleTypeConfig,
  type PromoValidationResult,
  type PublicCatalogAttribute,
  type PublicMenuSubcategory,
  type PublicShopCatalogPayload,
  type PublicShopProduct,
  type ShopBranchGeoInfo,
  type ShopCustomerAddress,
  type ShopCustomerProfile,
} from '../shared/onlineStore';
import {
  addCustomerWishlistApi,
  fetchAutoDeliveryQuoteApi,
  fetchCustomerWishlistApi,
  fetchFeaturedReviewsApi,
  fetchPublicBranchesGeoApi,
  fetchPublicShopCatalog,
  fetchShopCustomerMeApi,
  mergeCustomerWishlistApi,
  removeCustomerWishlistApi,
  submitPublicOnlineOrder,
  trackPublicOrderApi,
  updateShopCustomerProfileApi,
  validatePromoCodeApi,
} from '../services/onlineStoreService';
import { previewShopCashbackAndWalletApi } from '../services/cashbackWalletService';
import {
  formatIranJalaliDateTime,
  type OrderWalletAndCashbackPreview,
} from '../shared/cashbackWallet';
import { DEFAULT_BRANCH_ID } from '../shared/branches';
import {
  AnimatedRollingValue,
  GatanOrderStatusStepper,
  GatanWheatEmblem,
  deriveEditorialTheme,
  resolveCategoryStudioArtwork,
  sanitizeEditorialImageUrl,
} from './PublicEditorialVisuals';
import { OfflineStatusBanner, PWAMobileInstallBanner } from './ui/PWAInstallButton';

const LocationMapPicker = lazy(() =>
  import('./LocationMapPicker').then((m) => ({ default: m.LocationMapPicker }))
);
const ShopCustomerAccountModal = lazy(() =>
  import('./ShopCustomerAccountModal').then((m) => ({ default: m.ShopCustomerAccountModal }))
);
const ShopNearestBranchModal = lazy(() =>
  import('./ShopNearestBranchModal').then((m) => ({ default: m.ShopNearestBranchModal }))
);
import {
  StorefrontFooter,
  StorefrontHeader,
  StorefrontMobileBottomNav,
  type StorefrontViewMode,
} from './storefront/StorefrontHeaderFooter';
import { StorefrontSinglePageView } from './storefront/StorefrontSinglePageView';
import {
  StorefrontProductDetailModal,
  type ProductDetailModalAddPayload,
} from './storefront/StorefrontProductDetailModal';
import { StorefrontCartDrawer } from './storefront/StorefrontCartDrawer';
import {
  SHOP_COPY,
  formatShopDigits,
  formatShopMoney,
  readSavedShopLang,
  saveShopLang,
  type ShopLang,
} from './storefront/shopI18n';
import {
  ROUTE_SEO_DEFAULTS,
  applyPageSeo,
  buildStoreJsonLd,
  type SeoProductItem,
} from '../utils/seo';

interface CartEntry {
  key: string;
  product: PublicShopProduct;
  quantity: number;
  saleTypeId?: string;
  saleTypeTitle?: string;
  baseEquivalentPerUnit: number;
  packagingOptionId?: string;
  packagingTitle?: string;
  packagingFeeRial: number;
  saleTypeBasePriceRial: number;
  selectedOptionIds: Array<{ groupId: string; choiceId: string }>;
  selectedOptionLabels: Array<{ groupTitle: string; choiceLabel: string; priceDeltaRial: number }>;
  itemNote: string;
}

interface PublicOnlineStoreProps {
  branchParam?: string;
  initialView?: 'shop' | 'track';
  searchStr?: string;
}

const CART_STORAGE_KEY = 'gatan_online_shop_cart_v1';
const WISHLIST_STORAGE_KEY = 'gatan_online_wishlist_v1';
const EASE_EDITORIAL = [0.16, 1, 0.3, 1] as const;

function readGuestWishlist(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(WISHLIST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeGuestWishlist(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(ids.slice(0, 100)));
  } catch {
    // ignore storage quota
  }
}

function buildCartKey(
  productId: string,
  options: Array<{ groupId: string; choiceId: string }>,
  note: string,
  saleTypeId = '',
  packagingOptionId = ''
): string {
  const optSig = [...options]
    .sort((a, b) => a.groupId.localeCompare(b.groupId))
    .map((o) => `${o.groupId}=${o.choiceId}`)
    .join('&');
  return `${productId}::${saleTypeId}::${packagingOptionId}::${optSig}::${note.trim()}`;
}

function getCartBaseQtyForProduct(
  entries: CartEntry[],
  productId: string,
  excludeKey?: string
): number {
  let sum = 0;
  for (const c of entries) {
    if (c.product.id !== productId) continue;
    if (excludeKey && c.key === excludeKey) continue;
    sum += (c.baseEquivalentPerUnit || 1) * c.quantity;
  }
  return roundBaseQty(sum, 3);
}

function getMaxQtyAllowedForProduct(
  product: PublicShopProduct,
  baseEquivalentPerUnit: number,
  otherBaseQtyInCart: number
): number {
  if (!product.isAvailable) return 0;
  if (product.trackInventory && product.remainingQty !== null) {
    const avail = Math.max(0, roundBaseQty(product.remainingQty - otherBaseQtyInCart, 3));
    const maxByStock = Math.floor((avail + 1e-6) / Math.max(0.001, baseEquivalentPerUnit));
    return Math.max(0, Math.min(product.maxPerOrder, maxByStock));
  }
  return product.maxPerOrder;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `gtn-chk-${crypto.randomUUID()}`;
  }
  return `gtn-chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function PublicOnlineStore({
  branchParam,
  initialView = 'shop',
  searchStr = '',
}: PublicOnlineStoreProps) {
  const [view, setView] = useState<'shop' | 'checkout' | 'confirmation' | 'track'>(initialView);
  const [selectedBranch, setSelectedBranch] = useState<string>(branchParam || '');
  const [branches, setBranches] = useState<Array<{ id: string; name: string; slug: string }>>([]);
  const [catalog, setCatalog] = useState<PublicShopCatalogPayload | null>(null);
  const [serverMode, setServerMode] = useState<'postgres' | 'local'>('postgres');
  const [localFallbackErp, setLocalFallbackErp] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Bilingual FA/EN state (persisted in localStorage, shared with digital menu)
  const [lang, setLang] = useState<ShopLang>(() => readSavedShopLang());
  const handleToggleLang = useCallback(() => {
    setLang((prev) => {
      const next: ShopLang = prev === 'fa' ? 'en' : 'fa';
      saveShopLang(next);
      return next;
    });
  }, []);
  const tShop = SHOP_COPY[lang];

  // Catalog Filters (initialized from URL query params product/cat/sub/col/attr/view)
  const initialQueryParams = useMemo(() => {
    const raw = searchStr || (typeof window !== 'undefined' ? window.location.search : '');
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
    const prodId = readSafe('product');
    const qView = readSafe('view');
    return {
      cat,
      sub,
      col,
      attrs,
      prodId,
      initWishlist: qView === 'wishlist',
      initCartOpen: qView === 'cart',
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [activeCategoryId, setActiveCategoryId] = useState<string>(initialQueryParams.cat);
  const [activeSubcategoryId, setActiveSubcategoryId] = useState<string>(initialQueryParams.sub);
  const [activeCollectionId, setActiveCollectionId] = useState<string>(initialQueryParams.col);
  const [selectedAttributeIds, setSelectedAttributeIds] = useState<string[]>(initialQueryParams.attrs);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [onlyWishlisted, setOnlyWishlisted] = useState<boolean>(initialQueryParams.initWishlist);
  const initialProductAppliedRef = useRef(false);

  // Wishlist, Promo Code & Featured Reviews (Real Backend Synced)
  const [wishlistIds, setWishlistIds] = useState<Set<string>>(() => new Set(readGuestWishlist()));
  const [appliedPromo, setAppliedPromo] = useState<PromoValidationResult | null>(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [checkoutPromoInput, setCheckoutPromoInput] = useState('');
  const [featuredReviews, setFeaturedReviews] = useState<OnlineProductReviewRecord[]>([]);

  // Cart & Product Detail Modal Box (Req #14)
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [cartOpen, setCartOpen] = useState<boolean>(initialQueryParams.initCartOpen);
  const [cartToast, setCartToast] = useState<{ text: string; thumbSrc: string } | null>(null);
  const [detailProduct, setDetailProduct] = useState<PublicShopProduct | null>(null);
  const [failedProductImages] = useState<Record<string, boolean>>({});

  // Customer Account (SMS OTP Auth)
  const [customer, setCustomer] = useState<ShopCustomerProfile | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authReasonBanner, setAuthReasonBanner] = useState<string | null>(null);
  const [pendingCheckoutAfterAuth, setPendingCheckoutAfterAuth] = useState(false);

  // Nearest Branch & Map Location / Auto Delivery Quote
  const [branchesGeo, setBranchesGeo] = useState<ShopBranchGeoInfo[]>([]);
  const [nearestBranchModalOpen, setNearestBranchModalOpen] = useState(false);
  const [customerLat, setCustomerLat] = useState<number | null>(null);
  const [customerLng, setCustomerLng] = useState<number | null>(null);
  const [selectedSavedAddrId, setSelectedSavedAddrId] = useState<string>('');
  const [saveAddressToProfile, setSaveAddressToProfile] = useState(true);
  const [newAddressLabel, setNewAddressLabel] = useState('منزل');
  const [autoQuote, setAutoQuote] = useState<AutoDeliveryQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);

  // Checkout Form
  const [fulfillmentType, setFulfillmentType] = useState<FulfillmentType>('delivery');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryNotes, setDeliveryNotes] = useState('');
  const [requestedSlot, setRequestedSlot] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<OnlinePaymentMethod>('pos_on_delivery');
  const [marketingSmsOptIn, setMarketingSmsOptIn] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey()
  );
  const [useWalletCredit, setUseWalletCredit] = useState(false);
  const [cashbackWalletPreview, setCashbackWalletPreview] =
    useState<OrderWalletAndCashbackPreview | null>(null);
  const [walletPreviewLoading, setWalletPreviewLoading] = useState(false);

  // Post-Order Confirmation
  const [confirmedResult, setConfirmedResult] = useState<{
    order: OnlineOrderRecord;
    trackingToken: string;
    trackingUrl: string;
    paymentError?: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Tracking State
  const [trackCode, setTrackCode] = useState('');
  const [trackMobileLast4, setTrackMobileLast4] = useState('');
  const [trackToken, setTrackToken] = useState('');
  const [trackPaymentBanner, setTrackPaymentBanner] = useState<{
    status: 'success' | 'failed';
    message: string;
    ref?: string;
    cashbackRewardRial?: number;
    cashbackExpiresAt?: string;
    cashbackCampaignName?: string;
  } | null>(null);
  const [trackedOrder, setTrackedOrder] = useState<
    (Omit<OnlineOrderRecord, 'staffNotes' | 'customerMobile'> & { customerMobileMasked: string }) | null
  >(null);
  const [trackLoading, setTrackLoading] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);

  const cartToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const theme = useMemo(
    () => deriveEditorialTheme('#F7F1E7', '#493126', '#B98250'),
    []
  );

  // Isolate /shop completely from ERP dark/light global CSS overrides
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
    const html = document.documentElement;
    html.setAttribute('dir', lang === 'fa' ? 'rtl' : 'ltr');
    html.setAttribute('lang', lang);
  }, [lang]);

  useEffect(() => {
    document.body.style.backgroundColor = theme.canvas;
    document.body.style.color = theme.ink;
  }, [theme.canvas, theme.ink]);

  // Keep page SEO metadata, canonical URL, Open Graph, Twitter Card & Schema.org JSON-LD synchronized
  useEffect(() => {
    if (view === 'track' || view === 'checkout') {
      applyPageSeo({
        title:
          view === 'track'
            ? ROUTE_SEO_DEFAULTS.track.title
            : 'تکمیل سفارش آنلاین | کافه نان و شیرینی گاتان شیراز',
        description: ROUTE_SEO_DEFAULTS.track.description,
        canonical: null,
        robots: ROUTE_SEO_DEFAULTS.track.robots,
        lang,
        dir: lang === 'fa' ? 'rtl' : 'ltr',
        jsonLd: null,
      });
      return;
    }

    const activeBranchGeo = branchesGeo.find((b) => b.id === catalog?.branchId);
    const catMap = new Map<string, string>();
    (catalog?.categories || []).forEach((c) => catMap.set(c.id, c.nameFa));

    const seoProducts: SeoProductItem[] = (catalog?.products || []).map((p) => ({
      id: p.id,
      name: p.nameFa,
      description: p.descriptionFa,
      imageUrl: p.imageUrl,
      categoryName: catMap.get(p.categoryId),
      priceRial: p.priceRial,
      isAvailable: p.isAvailable,
    }));

    const jsonLd = buildStoreJsonLd(
      {
        name: catalog?.appearance.cafeNameFa || undefined,
        description: ROUTE_SEO_DEFAULTS.store.description,
        addressFa: catalog?.appearance.addressFa || undefined,
        phoneDisplay: catalog?.appearance.phoneDisplay || undefined,
        instagramHandle: catalog?.appearance.instagramHandle || undefined,
        imageUrl: catalog?.appearance.coverImageUrl || undefined,
        logoUrl: catalog?.appearance.logoUrl || undefined,
        lat: activeBranchGeo?.lat ?? null,
        lng: activeBranchGeo?.lng ?? null,
      },
      seoProducts
    );

    applyPageSeo({
      title: ROUTE_SEO_DEFAULTS.store.title,
      description: ROUTE_SEO_DEFAULTS.store.description,
      canonical: ROUTE_SEO_DEFAULTS.store.canonical,
      robots: ROUTE_SEO_DEFAULTS.store.robots,
      ogUrl: ROUTE_SEO_DEFAULTS.store.canonical,
      ogImage: catalog?.appearance.coverImageUrl || undefined,
      lang,
      dir: lang === 'fa' ? 'rtl' : 'ltr',
      jsonLd,
    });
  }, [view, catalog, branchesGeo, lang]);

  // Escape closes modals/drawers
  useEffect(() => {
    if (!detailProduct && !cartOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDetailProduct(null);
        setCartOpen(false);
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [detailProduct, cartOpen]);

  // Load branches list + geo directory + existing authenticated customer session
  useEffect(() => {
    let active = true;
    fetch('/api/branches/public', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (data) => {
        const res = Array.isArray(data?.branches) ? data.branches : [];
        if (active && res.length > 0) {
          setBranches(res.map((b: any) => ({ id: b.id, name: b.name, slug: b.slug })));
        } else if (active) {
          const { getLocalBranches } = await import('../db');
          const local = getLocalBranches();
          setBranches(local.map((b) => ({ id: b.id, name: b.name, slug: b.slug })));
        }
      })
      .catch(async () => {
        if (active) {
          const { getLocalBranches } = await import('../db');
          const local = getLocalBranches();
          setBranches(local.map((b) => ({ id: b.id, name: b.name, slug: b.slug })));
        }
      });

    fetchPublicBranchesGeoApi()
      .then((res) => {
        if (active && Array.isArray(res.branches)) {
          setBranchesGeo(res.branches);
        }
      })
      .catch(() => {
        // non-blocking
      });

    fetchShopCustomerMeApi()
      .then((res) => {
        if (!active || !res.customer) return;
        const prof = res.customer;
        setCustomer(prof);
        setCustomerName((prev) => prev || prof.fullName || '');
        setCustomerMobile(prof.mobile || '');
        setMarketingSmsOptIn(Boolean(prof.marketingSmsOptIn));
        const defAddr =
          prof.savedAddresses.find((a) => a.isDefault) || prof.savedAddresses[0] || null;
        if (defAddr && isValidGeoCoord(defAddr.lat, defAddr.lng)) {
          setCustomerLat((prev) => (prev === null ? defAddr.lat : prev));
          setCustomerLng((prev) => (prev === null ? defAddr.lng : prev));
          setDeliveryAddress((prev) => prev || defAddr.address || '');
          setSelectedSavedAddrId((prev) => prev || defAddr.id);
        }
      })
      .catch(() => {
        // guest visitor
      });

    return () => {
      active = false;
    };
  }, []);

  // Parse query params for /shop/track
  useEffect(() => {
    try {
      const qs = new URLSearchParams(searchStr || (typeof window !== 'undefined' ? window.location.search : ''));
      const qCode = (qs.get('code') || '').trim();
      const qToken = (qs.get('token') || '').trim();
      const qPay = (qs.get('payment') || '').trim();
      const qMsg = (qs.get('msg') || '').trim();
      const qRef = (qs.get('ref') || '').trim();
      const qCashback = Math.max(0, Math.round(Number(qs.get('cashback') || 0)));
      const qCashbackExp = (qs.get('cashbackExp') || '').trim();
      const qCashbackName = (qs.get('cashbackName') || '').trim();

      if (qPay === 'success') {
        setTrackPaymentBanner({
          status: 'success',
          message: 'پرداخت آنلاین شما با موفقیت تأیید شد و سفارش در صف آماده‌سازی قرار گرفت.',
          ref: qRef || undefined,
          cashbackRewardRial: qCashback > 0 ? qCashback : undefined,
          cashbackExpiresAt: qCashbackExp || undefined,
          cashbackCampaignName: qCashbackName || undefined,
        });
      } else if (qPay === 'failed') {
        setTrackPaymentBanner({
          status: 'failed',
          message: qMsg || 'پرداخت آنلاین تکمیل نشد. در صورت کسر وجه، مبلغ توسط بانک مسترد می‌گردد.',
        });
      }

      if (qCode) {
        setTrackCode(qCode);
        if (qToken) setTrackToken(qToken);
        setView('track');
        if (qToken) {
          setTrackLoading(true);
          trackPublicOrderApi({ code: qCode, token: qToken })
            .then((r) => setTrackedOrder(r.order))
            .catch((e) => setTrackError(e?.message || 'سفارش یافت نشد.'))
            .finally(() => setTrackLoading(false));
        }
      }
    } catch {
      // ignore
    }
  }, [searchStr]);

  // Load storefront catalog
  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetchPublicShopCatalog(selectedBranch || undefined);
      setServerMode(resp.mode);
      let finalCatalog = resp.catalog;

      if (resp.mode === 'local' && finalCatalog.products.length === 0) {
        try {
          const { loadDatabaseAsync } = await import('../db');
          const localDb = await loadDatabaseAsync(selectedBranch || DEFAULT_BRANCH_ID);
          const erpData = {
            periods: localDb.periods || [],
            productCategories: localDb.productCategories || [],
            products: localDb.products || [],
            digitalMenu: localDb.digitalMenu || null,
          };
          setLocalFallbackErp(erpData);
          const menuPayload = buildPublicDigitalMenuPayload({ ...erpData, channel: 'online' });
          const localProducts: PublicShopProduct[] = menuPayload.products
            .filter((p) => p.priceRials > 0)
            .map((mp) => ({
              id: mp.id,
              categoryId: mp.categoryId,
              subcategoryId: mp.subcategoryId || null,
              collectionIds: mp.collectionIds || [],
              code: mp.code,
              nameFa: mp.nameFa,
              nameEn: mp.nameEn,
              descriptionFa: mp.descriptionFa,
              descriptionEn: mp.descriptionEn,
              imageUrl: mp.imageUrl,
              priceRial: mp.priceRials,
              packagingFeeRial: mp.onlinePackagingFeeRial || 0,
              unit: mp.unit,
              weightGrams: mp.weightGrams,
              featured: mp.featured,
              isAvailable: mp.isAvailable,
              trackInventory: false,
              remainingQty: null,
              prepMinutes: finalCatalog.settings.defaultPrepMinutes,
              maxPerOrder: 20,
              isCustomOrder: false,
              allergens: mp.allergens,
              dietaryLabels: mp.dietaryLabels,
              options: [],
              saleTypes: getActiveSaleTypes(mp.saleTypes),
              displayOrder: mp.displayOrder,
            }));

          const localProductIds = new Set(localProducts.map((p) => p.id));
          const localAttrCounts = new Map<string, number>();
          for (const p of localProducts) {
            for (const aid of p.dietaryLabels) {
              localAttrCounts.set(aid, (localAttrCounts.get(aid) || 0) + 1);
            }
          }

          finalCatalog = {
            ...finalCatalog,
            appearance: {
              ...finalCatalog.appearance,
              cafeNameFa: menuPayload.appearance.cafeNameFa,
              cafeNameEn: menuPayload.appearance.cafeNameEn,
              taglineFa: menuPayload.appearance.taglineFa,
              taglineEn: menuPayload.appearance.taglineEn,
              heroTitleFa: menuPayload.appearance.heroTitleFa,
              heroTitleEn: menuPayload.appearance.heroTitleEn,
              storyTitleFa: menuPayload.appearance.storyTitleFa,
              storyTitleEn: menuPayload.appearance.storyTitleEn,
              storyBodyFa: menuPayload.appearance.storyBodyFa,
              storyBodyEn: menuPayload.appearance.storyBodyEn,
              logoUrl: menuPayload.appearance.logoUrl,
              coverImageUrl: menuPayload.appearance.coverImageUrl,
              storyImageUrl: menuPayload.appearance.storyImageUrl,
              galleryImages: menuPayload.appearance.galleryImages,
              addressFa: finalCatalog.settings.pickupAddressFa || menuPayload.appearance.addressFa,
              addressEn: menuPayload.appearance.addressEn,
              hoursFa: menuPayload.appearance.hoursFa,
              hoursEn: menuPayload.appearance.hoursEn,
              phoneDisplay: finalCatalog.settings.supportPhone || menuPayload.appearance.phoneDisplay,
            },
            categories: menuPayload.categories
              .map((c) => {
                const subcats: PublicMenuSubcategory[] = (c.subcategories || [])
                  .map((sub) => ({
                    ...sub,
                    productCount: localProducts.filter(
                      (p) => p.categoryId === c.id && p.subcategoryId === sub.id
                    ).length,
                  }))
                  .filter((sub) => sub.productCount > 0);
                return {
                  id: c.id,
                  nameFa: c.nameFa,
                  nameEn: c.nameEn,
                  descriptionFa: c.descriptionFa,
                  imageUrl: c.imageUrl,
                  productCount: localProducts.filter((p) => p.categoryId === c.id).length,
                  subcategories: subcats,
                };
              })
              .filter((c) => c.productCount > 0),
            attributes: (menuPayload.attributes || [])
              .map((a) => ({ ...a, productCount: localAttrCounts.get(a.id) || 0 }))
              .filter((a) => a.productCount > 0),
            collections: (menuPayload.collections || [])
              .map((col) => {
                const validIds = col.productIds.filter((pid) => localProductIds.has(pid));
                return { ...col, productIds: validIds, productCount: validIds.length };
              })
              .filter((col) => col.productCount > 0),
            products: localProducts,
          };
        } catch {
          // ignore local DB errors
        }
      }

      setCatalog(finalCatalog);

      const s = finalCatalog.settings;
      if (!s.allowDelivery && s.allowPickup) setFulfillmentType('pickup');
      if (s.timeSlots.length > 0) setRequestedSlot((prev) => prev || s.timeSlots[0]);
      if (finalCatalog.availablePaymentMethods.length > 0) {
        setPaymentMethod((prev) =>
          finalCatalog.availablePaymentMethods.some((m) => m.method === prev && m.enabled)
            ? prev
            : finalCatalog.availablePaymentMethods[0].method
        );
      }
    } catch (err: any) {
      setError(err?.message || 'خطا در بارگذاری فروشگاه آنلاین');
    } finally {
      setLoading(false);
    }
  }, [selectedBranch]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  // Open product detail modal if URL contains ?product=<id> on initial load
  useEffect(() => {
    if (!catalog || initialProductAppliedRef.current || !initialQueryParams.prodId) return;
    initialProductAppliedRef.current = true;
    const found = catalog.products.find((p) => p.id === initialQueryParams.prodId);
    if (found) setDetailProduct(found);
  }, [catalog, initialQueryParams.prodId]);

  // Clear applied promo immediately if branch admin disables promo codes
  useEffect(() => {
    if (catalog?.settings?.allowPromoCodes === false && (appliedPromo || promoError)) {
      setAppliedPromo(null);
      setPromoError(null);
    }
  }, [catalog?.settings?.allowPromoCodes, appliedPromo, promoError]);

  // Fetch approved featured customer reviews for homepage
  useEffect(() => {
    if (!catalog?.branchId) return;
    let cancelled = false;
    fetchFeaturedReviewsApi(catalog.branchId, 6)
      .then((res) => {
        if (!cancelled && Array.isArray(res.reviews)) {
          setFeaturedReviews(res.reviews);
        }
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      cancelled = true;
    };
  }, [catalog?.branchId]);

  // Sync wishlist with backend when customer is authenticated (merges guest favorites on login)
  useEffect(() => {
    if (!customer) return;
    let cancelled = false;
    const guestIds = readGuestWishlist();
    const syncPromise =
      guestIds.length > 0
        ? mergeCustomerWishlistApi(guestIds)
        : fetchCustomerWishlistApi();
    syncPromise
      .then((res) => {
        if (cancelled) return;
        const nextIds = Array.isArray(res.productIds) ? res.productIds : [];
        setWishlistIds(new Set(nextIds));
        writeGuestWishlist(nextIds);
      })
      .catch(() => {
        // fallback to guest list silently
      });
    return () => {
      cancelled = true;
    };
  }, [customer?.id]);

  const handleToggleWishlist = useCallback(
    (productId: string) => {
      setWishlistIds((prev) => {
        const next = new Set<string>(prev);
        const existed = next.has(productId);
        if (existed) next.delete(productId);
        else next.add(productId);
        const arr = Array.from(next);
        writeGuestWishlist(arr);
        if (customer) {
          (existed
            ? removeCustomerWishlistApi(productId)
            : addCustomerWishlistApi(productId)
          ).catch(() => {});
        }
        return next;
      });
    },
    [customer]
  );

  // Persist lightweight cart in localStorage per branch
  useEffect(() => {
    if (!catalog) return;
    try {
      const raw = localStorage.getItem(`${CART_STORAGE_KEY}_${catalog.branchId}`);
      if (!raw) return;
      const saved = JSON.parse(raw) as Array<{
        productId: string;
        quantity: number;
        saleTypeId?: string;
        packagingOptionId?: string;
        selectedOptionIds: Array<{ groupId: string; choiceId: string }>;
        itemNote: string;
      }>;
      if (!Array.isArray(saved)) return;
      const prodMap = new Map<string, PublicShopProduct>(
        catalog.products.map((p) => [p.id, p])
      );
      const hydrated: CartEntry[] = [];
      for (const s of saved) {
        const prod = prodMap.get(s.productId);
        if (!prod || !prod.isAvailable) continue;

        const activeSaleTypes = getActiveSaleTypes(prod.saleTypes);
        let chosenSaleType: ProductSaleTypeConfig | null = null;
        let chosenPkg: ProductPackagingOption | null = null;

        if (activeSaleTypes.length > 0) {
          chosenSaleType =
            (s.saleTypeId ? activeSaleTypes.find((st) => st.id === s.saleTypeId) : null) ||
            resolveDefaultSaleSelection(activeSaleTypes).saleType;
          if (!chosenSaleType) continue;
          const activePkgs = chosenSaleType.packagingOptions;
          if (activePkgs.length === 1) {
            chosenPkg = activePkgs[0];
          } else if (activePkgs.length > 1) {
            chosenPkg =
              (s.packagingOptionId
                ? activePkgs.find((pk) => pk.id === s.packagingOptionId)
                : null) ||
              activePkgs.find((pk) => pk.isDefault) ||
              activePkgs[0] ||
              null;
          }
        }

        const labels: CartEntry['selectedOptionLabels'] = [];
        for (const opt of s.selectedOptionIds || []) {
          const grp = prod.options.find((g) => g.id === opt.groupId);
          const ch = grp?.choices.find((c) => c.id === opt.choiceId);
          if (grp && ch) {
            labels.push({
              groupTitle: grp.title,
              choiceLabel: ch.label,
              priceDeltaRial: ch.priceDeltaRial,
            });
          }
        }
        const optDelta = labels.reduce((sum, o) => sum + o.priceDeltaRial, 0);
        const pricing = calculateSaleTypeLinePricing({
          baseUnitPriceRial: prod.priceRial,
          saleType: chosenSaleType,
          packagingOption: chosenPkg,
          optionsDeltaRial: optDelta,
          quantity: 1,
          legacyPackagingFeeRial: prod.packagingFeeRial || 0,
        });

        const otherBaseQty = getCartBaseQtyForProduct(hydrated, prod.id);
        const maxQty = getMaxQtyAllowedForProduct(
          prod,
          pricing.baseEquivalentPerUnit,
          otherBaseQty
        );
        if (maxQty <= 0) continue;

        hydrated.push({
          key: buildCartKey(
            prod.id,
            s.selectedOptionIds || [],
            s.itemNote || '',
            chosenSaleType?.id || '',
            chosenPkg?.id || ''
          ),
          product: prod,
          quantity: Math.max(1, Math.min(maxQty, Number(s.quantity || 1))),
          saleTypeId: chosenSaleType?.id,
          saleTypeTitle: chosenSaleType?.title,
          baseEquivalentPerUnit: pricing.baseEquivalentPerUnit,
          packagingOptionId: chosenPkg?.id,
          packagingTitle: chosenPkg?.title,
          packagingFeeRial: pricing.packagingFeeRial,
          saleTypeBasePriceRial: pricing.saleTypeBasePriceRial,
          selectedOptionIds: s.selectedOptionIds || [],
          selectedOptionLabels: labels,
          itemNote: s.itemNote || '',
        });
      }
      if (hydrated.length > 0) setCart(hydrated);
    } catch {
      // ignore corrupted storage
    }
  }, [catalog?.branchId]);

  useEffect(() => {
    if (!catalog) return;
    try {
      const compact = cart.map((c) => ({
        productId: c.product.id,
        quantity: c.quantity,
        saleTypeId: c.saleTypeId,
        packagingOptionId: c.packagingOptionId,
        selectedOptionIds: c.selectedOptionIds,
        itemNote: c.itemNote,
      }));
      localStorage.setItem(`${CART_STORAGE_KEY}_${catalog.branchId}`, JSON.stringify(compact));
    } catch {
      // ignore quota
    }
  }, [cart, catalog?.branchId]);

  const currencyMode = catalog?.settings.currencyMode || 'toman';

  const categoryNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of catalog?.categories || []) map.set(c.id, c.nameFa);
    return map;
  }, [catalog?.categories]);

  const subcategoryNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of catalog?.categories || []) {
      for (const s of c.subcategories || []) {
        map.set(s.id, s.nameFa);
      }
    }
    return map;
  }, [catalog?.categories]);

  const attributeMap = useMemo(() => {
    const map = new Map<string, PublicCatalogAttribute>();
    for (const attr of catalog?.attributes || []) map.set(attr.id, attr);
    return map;
  }, [catalog?.attributes]);

  const resolveAttributeLabel = useCallback(
    (attrId: string) =>
      attributeMap.get(attrId)?.labelFa ||
      DIETARY_OPTIONS.find((d) => d.id === attrId)?.labelFa ||
      attrId,
    [attributeMap]
  );

  // Sanitize filter state whenever catalog changes (guards against stale URL params)
  useEffect(() => {
    if (!catalog) return;
    if (activeCategoryId !== 'all') {
      const cat = catalog.categories.find((c) => c.id === activeCategoryId);
      if (!cat) {
        setActiveCategoryId('all');
        setActiveSubcategoryId('all');
      } else if (
        activeSubcategoryId !== 'all' &&
        !(cat.subcategories || []).some((s) => s.id === activeSubcategoryId)
      ) {
        setActiveSubcategoryId('all');
      }
    } else if (activeSubcategoryId !== 'all') {
      setActiveSubcategoryId('all');
    }
    if (
      activeCollectionId !== 'all' &&
      !(catalog.collections || []).some((c) => c.id === activeCollectionId)
    ) {
      setActiveCollectionId('all');
    }
    const validAttrIds = new Set((catalog.attributes || []).map((a) => a.id));
    setSelectedAttributeIds((prev) => {
      const next = prev.filter((id) => validAttrIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [catalog, activeCategoryId, activeSubcategoryId, activeCollectionId]);

  // Gently reflect active storefront filters & open modal product into URL query string
  useEffect(() => {
    if (view !== 'shop' || typeof window === 'undefined' || !catalog) return;
    try {
      const url = new URL(window.location.href);
      if (detailProduct?.id) {
        url.searchParams.set('product', detailProduct.id);
      } else {
        url.searchParams.delete('product');
      }
      if (onlyWishlisted) {
        url.searchParams.set('view', 'wishlist');
      } else {
        url.searchParams.delete('view');
      }
      if (activeCategoryId !== 'all') url.searchParams.set('cat', activeCategoryId);
      else url.searchParams.delete('cat');
      if (activeCategoryId !== 'all' && activeSubcategoryId !== 'all') {
        url.searchParams.set('sub', activeSubcategoryId);
      } else {
        url.searchParams.delete('sub');
      }
      if (activeCollectionId !== 'all') url.searchParams.set('col', activeCollectionId);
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
      // ignore history errors in sandboxed iframes
    }
  }, [
    view,
    detailProduct?.id,
    onlyWishlisted,
    catalog,
    activeCategoryId,
    activeSubcategoryId,
    activeCollectionId,
    selectedAttributeIds,
  ]);

  const handleSelectMainCategory = useCallback((catId: string) => {
    setActiveCategoryId(catId);
    setActiveSubcategoryId('all');
  }, []);

  const handleToggleAttribute = useCallback((attrId: string) => {
    setSelectedAttributeIds((prev) =>
      prev.includes(attrId) ? prev.filter((id) => id !== attrId) : [...prev, attrId]
    );
  }, []);

  const resetCatalogFilters = useCallback(() => {
    setActiveCategoryId('all');
    setActiveSubcategoryId('all');
    setActiveCollectionId('all');
    setSelectedAttributeIds([]);
    setSearchQuery('');
    setOnlyAvailable(false);
    setOnlyWishlisted(false);
  }, []);

  const resolveProductThumbSrc = useCallback(
    (product: PublicShopProduct) => {
      const cleanUrl = !failedProductImages[product.id]
        ? sanitizeEditorialImageUrl(product.imageUrl)
        : '';
      if (cleanUrl) return cleanUrl;
      const catName = categoryNameMap.get(product.categoryId) || '';
      return resolveCategoryStudioArtwork(`${product.nameFa} ${product.nameEn}`, catName).src;
    },
    [failedProductImages, categoryNameMap]
  );

  const showCartFeedback = (product: PublicShopProduct, suffix?: string) => {
    const title = lang === 'en' ? product.nameEn || product.nameFa : product.nameFa;
    setCartToast({
      text:
        lang === 'en'
          ? suffix
            ? `Added "${title} — ${suffix}"`
            : `Added "${title}" to bag`
          : suffix
          ? `«${title} — ${suffix}» به سبد اضافه شد`
          : `«${title}» به سبد اضافه شد`,
      thumbSrc: resolveProductThumbSrc(product),
    });
    if (cartToastTimerRef.current) clearTimeout(cartToastTimerRef.current);
    cartToastTimerRef.current = setTimeout(() => setCartToast(null), 2600);
  };

  const addToCart = (
    product: PublicShopProduct,
    quantity = 1,
    selectedOptionIds: Array<{ groupId: string; choiceId: string }> = [],
    itemNote = '',
    saleTypeId?: string,
    packagingOptionId?: string
  ) => {
    if (!product.isAvailable) return;
    const activeSaleTypes = getActiveSaleTypes(product.saleTypes);
    let chosenSaleType: ProductSaleTypeConfig | null = null;
    let chosenPkg: ProductPackagingOption | null = null;

    if (activeSaleTypes.length > 0) {
      chosenSaleType =
        (saleTypeId ? activeSaleTypes.find((s) => s.id === saleTypeId) : null) ||
        resolveDefaultSaleSelection(activeSaleTypes).saleType;
      if (!chosenSaleType) return;
      const activePkgs = chosenSaleType.packagingOptions;
      if (activePkgs.length === 1) {
        chosenPkg = activePkgs[0];
      } else if (activePkgs.length > 1) {
        chosenPkg =
          (packagingOptionId ? activePkgs.find((p) => p.id === packagingOptionId) : null) ||
          activePkgs.find((p) => p.isDefault) ||
          activePkgs[0] ||
          null;
      }
    }

    const labels: CartEntry['selectedOptionLabels'] = [];
    for (const opt of selectedOptionIds) {
      const grp = product.options.find((g) => g.id === opt.groupId);
      const ch = grp?.choices.find((c) => c.id === opt.choiceId);
      if (grp && ch) {
        labels.push({
          groupTitle: grp.title,
          choiceLabel: ch.label,
          priceDeltaRial: ch.priceDeltaRial,
        });
      }
    }
    const optDelta = labels.reduce((s, o) => s + o.priceDeltaRial, 0);
    const pricing = calculateSaleTypeLinePricing({
      baseUnitPriceRial: product.priceRial,
      saleType: chosenSaleType,
      packagingOption: chosenPkg,
      optionsDeltaRial: optDelta,
      quantity: 1,
      legacyPackagingFeeRial: product.packagingFeeRial || 0,
    });

    const key = buildCartKey(
      product.id,
      selectedOptionIds,
      itemNote,
      chosenSaleType?.id || '',
      chosenPkg?.id || ''
    );

    let added = false;
    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      const otherBaseQty = getCartBaseQtyForProduct(prev, product.id, existing ? key : undefined);
      const maxAllowed = getMaxQtyAllowedForProduct(
        product,
        pricing.baseEquivalentPerUnit,
        otherBaseQty
      );
      if (maxAllowed <= 0) return prev;

      if (existing) {
        const nextQty = Math.min(maxAllowed, existing.quantity + quantity);
        if (nextQty <= existing.quantity) return prev;
        added = true;
        return prev.map((c) => (c.key === key ? { ...c, quantity: nextQty } : c));
      }
      added = true;
      return [
        ...prev,
        {
          key,
          product,
          quantity: Math.max(1, Math.min(maxAllowed, quantity)),
          saleTypeId: chosenSaleType?.id,
          saleTypeTitle: chosenSaleType?.title,
          baseEquivalentPerUnit: pricing.baseEquivalentPerUnit,
          packagingOptionId: chosenPkg?.id,
          packagingTitle: chosenPkg?.title,
          packagingFeeRial: pricing.packagingFeeRial,
          saleTypeBasePriceRial: pricing.saleTypeBasePriceRial,
          selectedOptionIds,
          selectedOptionLabels: labels,
          itemNote: itemNote.trim(),
        },
      ];
    });
    if (added) {
      showCartFeedback(
        product,
        [chosenSaleType?.title, chosenPkg?.title].filter(Boolean).join(' · ') || undefined
      );
    }
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) => {
      const target = prev.find((c) => c.key === key);
      if (!target) return prev;
      const otherBaseQty = getCartBaseQtyForProduct(prev, target.product.id, key);
      const maxAllowed = getMaxQtyAllowedForProduct(
        target.product,
        target.baseEquivalentPerUnit || 1,
        otherBaseQty
      );
      return prev
        .map((c) => {
          if (c.key !== key) return c;
          const next = c.quantity + delta;
          if (next <= 0) return null;
          return { ...c, quantity: Math.min(maxAllowed, next) };
        })
        .filter(Boolean) as CartEntry[];
    });
  };

  const getProductCartCount = (productId: string) =>
    cart.filter((c) => c.product.id === productId).reduce((s, c) => s + c.quantity, 0);

  const filteredProducts = useMemo(() => {
    if (!catalog) return [];
    const q = searchQuery.trim().toLowerCase();
    return catalog.products.filter((p) => {
      if (onlyWishlisted && !wishlistIds.has(p.id)) return false;
      if (activeCategoryId !== 'all' && p.categoryId !== activeCategoryId) return false;
      if (activeSubcategoryId !== 'all' && p.subcategoryId !== activeSubcategoryId) return false;
      if (activeCollectionId !== 'all' && !(p.collectionIds || []).includes(activeCollectionId)) {
        return false;
      }
      if (
        selectedAttributeIds.length > 0 &&
        !selectedAttributeIds.every((attrId) => p.dietaryLabels.includes(attrId))
      ) {
        return false;
      }
      if (onlyAvailable && !p.isAvailable) return false;
      if (q) {
        const catName = categoryNameMap.get(p.categoryId) || '';
        const subName = p.subcategoryId ? subcategoryNameMap.get(p.subcategoryId) || '' : '';
        const attrNames = p.dietaryLabels.map((id) => resolveAttributeLabel(id)).join(' ');
        const hay = `${p.nameFa} ${p.nameEn} ${p.descriptionFa} ${p.descriptionEn || ''} ${p.code} ${catName} ${subName} ${attrNames}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    catalog,
    onlyWishlisted,
    wishlistIds,
    activeCategoryId,
    activeSubcategoryId,
    activeCollectionId,
    selectedAttributeIds,
    onlyAvailable,
    searchQuery,
    categoryNameMap,
    subcategoryNameMap,
    resolveAttributeLabel,
  ]);

  const activeBranchCoords = useMemo(() => {
    if (catalog && isValidGeoCoord(catalog.settings.branchLat, catalog.settings.branchLng)) {
      return {
        lat: Number(catalog.settings.branchLat),
        lng: Number(catalog.settings.branchLng),
        name: catalog.branchName,
      };
    }
    const geoMatch = branchesGeo.find(
      (b) => b.id === catalog?.branchId || b.slug === selectedBranch
    );
    if (geoMatch && isValidGeoCoord(geoMatch.lat, geoMatch.lng)) {
      return {
        lat: Number(geoMatch.lat),
        lng: Number(geoMatch.lng),
        name: geoMatch.name,
      };
    }
    return null;
  }, [catalog, branchesGeo, selectedBranch]);

  const cartItemsStats = useMemo(() => {
    let itemsCount = 0;
    let subtotalRial = 0;
    let itemsPackagingFeeRial = 0;
    for (const c of cart) {
      itemsCount += c.quantity;
      const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
      subtotalRial += (c.saleTypeBasePriceRial + optDelta) * c.quantity;
      itemsPackagingFeeRial += (c.packagingFeeRial || 0) * c.quantity;
    }
    return { itemsCount, subtotalRial, itemsPackagingFeeRial };
  }, [cart]);

  // Automatic delivery quote calculation from active branch to customer map pin
  useEffect(() => {
    if (
      fulfillmentType !== 'delivery' ||
      !catalog ||
      !isValidGeoCoord(customerLat, customerLng)
    ) {
      setAutoQuote(null);
      setQuoteLoading(false);
      return;
    }

    const latNum = Number(customerLat);
    const lngNum = Number(customerLng);
    const immediate = calculateAutoDeliveryQuote({
      settings: catalog.settings,
      customerLat: latNum,
      customerLng: lngNum,
      subtotalRial: cartItemsStats.subtotalRial,
    });
    setAutoQuote(immediate);

    let cancelled = false;
    setQuoteLoading(true);
    const timer = setTimeout(() => {
      fetchAutoDeliveryQuoteApi({
        branchId: catalog.branchId,
        customerLat: latNum,
        customerLng: lngNum,
        subtotalRial: cartItemsStats.subtotalRial,
      })
        .then((res) => {
          if (!cancelled && res.quote) setAutoQuote(res.quote);
        })
        .catch(() => {
          // keep immediate local quote if offline
        })
        .finally(() => {
          if (!cancelled) setQuoteLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fulfillmentType, catalog, customerLat, customerLng, cartItemsStats.subtotalRial]);

  // Re-validate applied promo code whenever cart subtotal changes
  useEffect(() => {
    if (!appliedPromo?.valid || !appliedPromo.code || !catalog) return;
    if (catalog.settings.allowPromoCodes === false || cartItemsStats.subtotalRial <= 0) {
      setAppliedPromo(null);
      setPromoError(null);
      return;
    }
    let cancelled = false;
    validatePromoCodeApi({
      branchId: catalog.branchId,
      code: appliedPromo.code,
      subtotalRial: cartItemsStats.subtotalRial,
      customerMobile: customer?.mobile || customerMobile || undefined,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.valid) {
          setAppliedPromo(res);
          setPromoError(null);
        } else {
          setAppliedPromo(null);
          setPromoError(res.messageFa || 'کد تخفیف دیگر برای این مبلغ سبد معتبر نیست.');
        }
      })
      .catch(() => {
        // keep current until user re-validates or checkout verifies server-side
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartItemsStats.subtotalRial, catalog?.branchId, catalog?.settings?.allowPromoCodes]);

  const handleValidatePromo = useCallback(
    async (rawCode: string) => {
      if (!catalog) return;
      if (catalog.settings.allowPromoCodes === false) {
        setAppliedPromo(null);
        setPromoError(
          lang === 'en'
            ? 'Promo codes are currently disabled for this branch.'
            : 'استفاده از کد تخفیف در حال حاضر برای این شعبه غیرفعال است.'
        );
        return;
      }
      const trimmed = rawCode.trim();
      if (!trimmed) {
        setPromoError(lang === 'en' ? 'Please enter a promo code.' : 'لطفاً کد تخفیف را وارد کنید.');
        return;
      }
      setPromoLoading(true);
      setPromoError(null);
      try {
        const res = await validatePromoCodeApi({
          branchId: catalog.branchId,
          code: trimmed,
          subtotalRial: cartItemsStats.subtotalRial,
          customerMobile: customer?.mobile || customerMobile || undefined,
        });
        if (res.valid) {
          setAppliedPromo(res);
          setPromoError(null);
        } else {
          setAppliedPromo(null);
          setPromoError(res.messageFa || (lang === 'en' ? 'Invalid promo code.' : 'کد تخفیف معتبر نیست.'));
        }
      } catch (err: any) {
        setAppliedPromo(null);
        setPromoError(
          err?.message || (lang === 'en' ? 'Failed to verify promo code.' : 'خطا در بررسی کد تخفیف.')
        );
      } finally {
        setPromoLoading(false);
      }
    },
    [catalog, cartItemsStats.subtotalRial, customer?.mobile, customerMobile, lang]
  );

  const handleClearPromo = useCallback(() => {
    setAppliedPromo(null);
    setPromoError(null);
  }, []);

  const cartSummary = useMemo(() => {
    const { itemsCount, subtotalRial, itemsPackagingFeeRial } = cartItemsStats;
    const deliveryFeeRial =
      fulfillmentType === 'delivery' && autoQuote?.deliverable ? autoQuote.feeRial : 0;
    const packagingFeeRial = (catalog?.settings.packagingFeeRial || 0) + itemsPackagingFeeRial;
    const promoEnabled = catalog?.settings.allowPromoCodes !== false;
    const discountRial =
      promoEnabled && appliedPromo?.valid && appliedPromo.discountRial > 0
        ? Math.min(appliedPromo.discountRial, subtotalRial)
        : 0;
    const totalRial = Math.max(0, subtotalRial - discountRial + deliveryFeeRial + packagingFeeRial);

    const freeThresholdRial =
      fulfillmentType === 'delivery' &&
      catalog?.settings.deliveryFreeAboveRial &&
      catalog.settings.deliveryFreeAboveRial > 0
        ? catalog.settings.deliveryFreeAboveRial
        : 0;
    const remainingForFreeDelivery =
      freeThresholdRial > 0 ? Math.max(0, freeThresholdRial - subtotalRial) : 0;

    return {
      itemsCount,
      subtotalRial,
      discountRial,
      deliveryFeeRial,
      packagingFeeRial,
      totalRial,
      freeThresholdRial,
      remainingForFreeDelivery,
    };
  }, [cartItemsStats, catalog, fulfillmentType, autoQuote, appliedPromo]);

  // Fetch live wallet availability and estimated cashback preview while in checkout
  useEffect(() => {
    if (view !== 'checkout' || !catalog || cart.length === 0) {
      setCashbackWalletPreview(null);
      if (cart.length === 0) setUseWalletCredit(false);
      return;
    }
    if (!customer) {
      setUseWalletCredit(false);
    }

    let cancelled = false;
    const lines = cart.map((c) => {
      const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
      return {
        productId: c.product.id,
        netLineRial: Math.max(0, Math.round((c.saleTypeBasePriceRial + optDelta) * c.quantity)),
      };
    });

    setWalletPreviewLoading(true);
    const timer = window.setTimeout(() => {
      previewShopCashbackAndWalletApi({
        branchId: catalog.branchId,
        lines,
        orderProductsSubtotalRial: cartSummary.subtotalRial,
        promoDiscountRial: cartSummary.discountRial,
        deliveryFeeRial: cartSummary.deliveryFeeRial,
        packagingFeeRial: cartSummary.packagingFeeRial,
        useWalletCredit: Boolean(customer && useWalletCredit),
      })
        .then((preview) => {
          if (!cancelled) {
            setCashbackWalletPreview(preview);
            if (preview.availableWalletRial <= 0 && useWalletCredit) {
              setUseWalletCredit(false);
            }
          }
        })
        .catch(() => {
          if (!cancelled) setCashbackWalletPreview(null);
        })
        .finally(() => {
          if (!cancelled) setWalletPreviewLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    view,
    catalog,
    cart,
    cartSummary.subtotalRial,
    cartSummary.discountRial,
    cartSummary.deliveryFeeRial,
    cartSummary.packagingFeeRial,
    customer,
    useWalletCredit,
  ]);

  const checkoutWalletAppliedRial =
    customer && useWalletCredit && cashbackWalletPreview
      ? Math.min(cashbackWalletPreview.appliedWalletRial, cartSummary.totalRial)
      : 0;
  const checkoutFinalPayableRial = Math.max(0, cartSummary.totalRial - checkoutWalletAppliedRial);

  const handleCustomerAuthChange = (nextCustomer: ShopCustomerProfile | null) => {
    setCustomer(nextCustomer);
    if (nextCustomer) {
      setCustomerName(nextCustomer.fullName || '');
      setCustomerMobile(nextCustomer.mobile || '');
      setMarketingSmsOptIn(Boolean(nextCustomer.marketingSmsOptIn));
      const defAddr =
        nextCustomer.savedAddresses.find((a) => a.isDefault) ||
        nextCustomer.savedAddresses[0] ||
        null;
      if (defAddr && !isValidGeoCoord(customerLat, customerLng)) {
        setCustomerLat(defAddr.lat);
        setCustomerLng(defAddr.lng);
        setDeliveryAddress((prev) => prev || defAddr.address);
        setSelectedSavedAddrId(defAddr.id);
      }
      if (pendingCheckoutAfterAuth && nextCustomer.fullName.trim().length >= 2) {
        setPendingCheckoutAfterAuth(false);
        setAuthReasonBanner(null);
        setAuthModalOpen(false);
        setCheckoutError(null);
        setView('checkout');
        if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      setPendingCheckoutAfterAuth(false);
    }
  };

  const handleApplySavedAddress = (addr: ShopCustomerAddress) => {
    setSelectedSavedAddrId(addr.id);
    setCustomerLat(addr.lat);
    setCustomerLng(addr.lng);
    setDeliveryAddress(addr.address);
    setSaveAddressToProfile(false);
  };

  const handleProceedToCheckout = () => {
    setCheckoutError(null);
    const loginRequired = catalog?.settings.requireCustomerLogin !== false;
    if (loginRequired && (!customer || customer.fullName.trim().length < 2)) {
      setPendingCheckoutAfterAuth(true);
      setAuthReasonBanner(
        'برای ثبت سفارش آنلاین، لطفاً ابتدا شماره موبایل خود را با کد پیامکی تأیید و نام خود را تکمیل کنید.'
      );
      setCartOpen(false);
      setAuthModalOpen(true);
      return;
    }
    setCartOpen(false);
    setView('checkout');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catalog) return;
    setCheckoutError(null);

    const loginRequired = catalog.settings.requireCustomerLogin !== false;
    if (loginRequired && (!customer || customer.fullName.trim().length < 2)) {
      setPendingCheckoutAfterAuth(true);
      setAuthReasonBanner('برای ثبت نهایی سفارش، احراز هویت پیامکی مشتری الزامی است.');
      setAuthModalOpen(true);
      return;
    }

    if (cart.length === 0) {
      setCheckoutError('سبد خرید شما خالی است.');
      return;
    }
    if (catalog.settings.minOrderRial > 0 && cartSummary.subtotalRial < catalog.settings.minOrderRial) {
      setCheckoutError(
        `حداقل مبلغ سفارش ${formatMoneyFa(catalog.settings.minOrderRial, currencyMode)} است.`
      );
      return;
    }
    const finalName = (customerName || customer?.fullName || '').trim();
    if (finalName.length < 2) {
      setCheckoutError('لطفاً نام و نام خانوادگی خود را وارد کنید.');
      return;
    }
    const normMobile = normalizeIranianMobile(customer?.mobile || customerMobile);
    if (!isValidIranianMobile(normMobile)) {
      setCheckoutError('شماره موبایل معتبر نیست (مثال: 09123456789).');
      return;
    }
    if (fulfillmentType === 'delivery') {
      if (!isValidGeoCoord(customerLat, customerLng)) {
        setCheckoutError(
          'لطفاً موقعیت تحویل را روی نقشه انتخاب کنید تا هزینه ارسال پیک به‌صورت خودکار محاسبه شود.'
        );
        return;
      }
      if (autoQuote && !autoQuote.deliverable) {
        setCheckoutError(
          autoQuote.reason ||
            'موقعیت انتخابی خارج از محدوده ارسال این شعبه است. می‌توانید نزدیک‌ترین شعبه را انتخاب کنید.'
        );
        return;
      }
      if (deliveryAddress.trim().length < 8) {
        setCheckoutError('لطفاً آدرس کامل تحویل (پلاک و واحد) را وارد کنید.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const resp = await submitPublicOnlineOrder({
        branchId: catalog.branchId,
        idempotencyKey: checkoutIdempotencyKey,
        customerName: finalName,
        customerMobile: normMobile,
        customerBirthdayJalali: customer?.birthdayJalali || undefined,
        fulfillmentType,
        paymentMethod,
        deliveryAddress: fulfillmentType === 'delivery' ? deliveryAddress.trim() : undefined,
        deliveryNotes: deliveryNotes.trim(),
        customerLat: fulfillmentType === 'delivery' ? Number(customerLat) : undefined,
        customerLng: fulfillmentType === 'delivery' ? Number(customerLng) : undefined,
        requestedSlot,
        marketingSmsOptIn,
        promoCode:
          catalog.settings.allowPromoCodes !== false && appliedPromo?.valid
            ? appliedPromo.code
            : undefined,
        useWalletCredit: Boolean(customer && useWalletCredit && checkoutWalletAppliedRial > 0),
        walletCreditRial:
          customer && useWalletCredit && checkoutWalletAppliedRial > 0
            ? checkoutWalletAppliedRial
            : undefined,
        items: cart.map((c) => ({
          productId: c.product.id,
          quantity: c.quantity,
          saleTypeId: c.saleTypeId,
          packagingOptionId: c.packagingOptionId,
          selectedOptionIds: c.selectedOptionIds,
          itemNote: c.itemNote,
        })),
        fallbackErpData: serverMode === 'local' ? localFallbackErp : undefined,
      });

      // Optionally save new map location to customer profile in background
      if (
        customer &&
        fulfillmentType === 'delivery' &&
        saveAddressToProfile &&
        isValidGeoCoord(customerLat, customerLng) &&
        deliveryAddress.trim().length >= 8
      ) {
        const alreadyExists = customer.savedAddresses.some(
          (a) =>
            Math.abs(a.lat - Number(customerLat)) < 0.0005 &&
            Math.abs(a.lng - Number(customerLng)) < 0.0005
        );
        if (!alreadyExists && customer.savedAddresses.length < 10) {
          const nextAddresses: ShopCustomerAddress[] = [
            ...customer.savedAddresses,
            {
              id: `addr-${Date.now().toString(36)}`,
              label: newAddressLabel.trim() || 'آدرس جدید',
              address: deliveryAddress.trim(),
              lat: Number(customerLat),
              lng: Number(customerLng),
              isDefault: customer.savedAddresses.length === 0,
            },
          ];
          updateShopCustomerProfileApi({ savedAddresses: nextAddresses })
            .then((u) => {
              if (u.customer) setCustomer(u.customer);
            })
            .catch(() => {});
        }
      }

      setCart([]);
      setAppliedPromo(null);
      setPromoError(null);
      setUseWalletCredit(false);
      setCashbackWalletPreview(null);
      setCheckoutIdempotencyKey(generateIdempotencyKey());

      if (resp.paymentRedirectUrl) {
        window.location.href = resp.paymentRedirectUrl;
        return;
      }

      setConfirmedResult({
        order: resp.order,
        trackingToken: resp.trackingToken,
        trackingUrl: resp.trackingUrl,
        paymentError: resp.paymentError,
      });
      setTrackCode(resp.order.publicOrderCode);
      setTrackToken(resp.trackingToken);
      setView('confirmation');
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      loadCatalog();
    } catch (err: any) {
      setCheckoutError(err?.message || 'خطا در ثبت سفارش. لطفاً مجدداً تلاش کنید.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTrackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTrackError(null);
    if (!trackCode.trim()) {
      setTrackError('لطفاً کد سفارش را وارد کنید.');
      return;
    }
    if (!trackToken.trim() && trackMobileLast4.trim().length < 4) {
      setTrackError('لطفاً ۴ رقم آخر شماره موبایل یا لینک پیگیری سفارش را وارد کنید.');
      return;
    }
    setTrackLoading(true);
    try {
      const res = await trackPublicOrderApi({
        code: trackCode.trim(),
        token: trackToken.trim() || undefined,
        mobileLast4: trackMobileLast4.trim() || undefined,
      });
      setTrackedOrder(res.order);
    } catch (err: any) {
      setTrackedOrder(null);
      setTrackError(err?.message || 'سفارشی با این مشخصات یافت نشد.');
    } finally {
      setTrackLoading(false);
    }
  };

  const navigateTo = (nextView: 'shop' | 'track') => {
    setView(nextView);
    if (typeof window !== 'undefined') {
      const target =
        nextView === 'track'
          ? '/track'
          : selectedBranch
          ? `/?branch=${encodeURIComponent(selectedBranch)}`
          : '/';
      window.history.pushState({}, '', target);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleScrollToSection = useCallback((sectionId: 'top' | 'catalog' | 'story' | 'gallery') => {
    setView('shop');
    if (typeof window === 'undefined') return;
    if (sectionId === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const domId =
      sectionId === 'catalog'
        ? 'gattan-catalog-section'
        : sectionId === 'story'
        ? 'gattan-story-section'
        : 'gattan-gallery-section';
    window.setTimeout(() => {
      const el = document.getElementById(domId);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }, []);

  const handleNavigateStorefrontView = useCallback(
    (next: StorefrontViewMode) => {
      if (next === 'track') {
        navigateTo('track');
        return;
      }
      if (next === 'checkout') {
        handleProceedToCheckout();
        return;
      }
      if (next === 'confirmation') {
        setView('confirmation');
        return;
      }
      if (next === 'cart') {
        setCartOpen(true);
        return;
      }
      if (next === 'wishlist') {
        setView('shop');
        setOnlyWishlisted(true);
        handleScrollToSection('catalog');
        return;
      }
      if (next === 'catalog') {
        handleScrollToSection('catalog');
        return;
      }
      handleScrollToSection('top');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedBranch, customer, catalog, handleScrollToSection]
  );

  const handleOpenProductModal = useCallback((prod: PublicShopProduct) => {
    setDetailProduct(prod);
  }, []);

  const handleQuickAddProduct = useCallback(
    (prod: PublicShopProduct) => {
      if (!prod.isAvailable) return;
      const activeSaleTypes = getActiveSaleTypes(prod.saleTypes);
      const hasConfigurable =
        activeSaleTypes.length > 0 || (prod.options && prod.options.length > 0);
      if (hasConfigurable) {
        setDetailProduct(prod);
        return;
      }
      addToCart(prod, 1, [], '');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleDecrementSimpleProduct = useCallback(
    (productId: string) => {
      const entry = cart.find((c) => c.product.id === productId);
      if (entry) updateCartQty(entry.key, -1);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart]
  );

  const handleDetailAddToCart = useCallback(
    (payload: ProductDetailModalAddPayload) => {
      addToCart(
        payload.product,
        payload.quantity,
        payload.selectedOptionIds,
        payload.itemNote,
        payload.saleTypeId,
        payload.packagingOptionId
      );
      setDetailProduct(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleRemoveCartItem = useCallback((key: string) => {
    setCart((prev) => prev.filter((c) => c.key !== key));
  }, []);

  const handleClearCart = useCallback(() => {
    setCart([]);
    setAppliedPromo(null);
    setPromoError(null);
  }, []);

  const handleToggleWishlistFilter = useCallback(() => {
    setView('shop');
    setOnlyWishlisted((prev) => {
      const next = !prev;
      if (next) {
        window.setTimeout(() => {
          document.getElementById('gattan-catalog-section')?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        }, 60);
      }
      return next;
    });
  }, []);

  const handleSelectBranchFromHeader = useCallback(
    (slugOrId: string) => {
      if (slugOrId === selectedBranch) return;
      setSelectedBranch(slugOrId);
      setCart([]);
      setAppliedPromo(null);
      setPromoError(null);
      setActiveCategoryId('all');
      setActiveSubcategoryId('all');
      setActiveCollectionId('all');
      setSelectedAttributeIds([]);
      setOnlyWishlisted(false);
      setDetailProduct(null);
      setView('shop');
      if (typeof window !== 'undefined') {
        window.history.pushState({}, '', `/?branch=${encodeURIComponent(slugOrId)}`);
      }
    },
    [selectedBranch]
  );

  const activeStorefrontView: StorefrontViewMode = view === 'shop' ? 'home' : view;

  const openDigitalMenuPage = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.location.href = selectedBranch
        ? `/menu/${encodeURIComponent(selectedBranch)}`
        : '/menu';
    }
  }, [selectedBranch]);

  const openErpPortalPage = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.location.href = '/erp';
    }
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div
        dir={lang === 'fa' ? 'rtl' : 'ltr'}
        className="min-h-screen w-full max-w-full overflow-x-clip flex flex-col font-sans relative selection:bg-[#E8D8C3] selection:text-[#2B170D]"
        style={{ backgroundColor: theme.canvas, color: theme.ink }}
      >
        {/* Offline PWA Banner */}
        <OfflineStatusBanner variant="editorial" />

        {/* ================= GATTAN STITCH SINGLE-PAGE BILINGUAL HEADER ================= */}
        <StorefrontHeader
          catalog={catalog}
          lang={lang}
          onToggleLang={handleToggleLang}
          view={activeStorefrontView}
          activeCategoryId={activeCategoryId}
          onlyWishlisted={onlyWishlisted}
          searchQuery={searchQuery}
          onSearchChange={(q) => setSearchQuery(q)}
          onSubmitSearch={() => handleScrollToSection('catalog')}
          cartCount={cartSummary.itemsCount}
          wishlistCount={wishlistIds.size}
          customer={customer}
          branches={branches}
          selectedBranch={selectedBranch}
          onSelectBranch={handleSelectBranchFromHeader}
          onOpenNearestBranch={() => setNearestBranchModalOpen(true)}
          onNavigateView={handleNavigateStorefrontView}
          onOpenCartDrawer={() => setCartOpen(true)}
          onToggleWishlistFilter={handleToggleWishlistFilter}
          onSelectCategoryNav={(catId) => {
            setActiveCategoryId(catId);
            setActiveSubcategoryId('all');
            setOnlyWishlisted(false);
            handleScrollToSection('catalog');
          }}
          onScrollToSection={handleScrollToSection}
          onOpenCustomerModal={() => {
            setAuthReasonBanner(null);
            setPendingCheckoutAfterAuth(false);
            setAuthModalOpen(true);
          }}
          onOpenDigitalMenu={openDigitalMenuPage}
          onOpenErpPortal={openErpPortalPage}
        />

        {/* ================= MAIN VIEW ROUTER ================= */}
        <main className="relative z-10 flex-1 w-full min-w-0">
          {loading && !catalog ? (
            <div className="max-w-6xl mx-auto px-4 sm:px-8 py-8 space-y-8">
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
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : error && !catalog ? (
            <div className="max-w-lg mx-auto px-4 py-24 text-center space-y-4">
              <GatanWheatEmblem className="w-10 h-10 mx-auto opacity-60" color={theme.accent} />
              <p className="text-sm font-semibold">{error}</p>
              <button
                type="button"
                onClick={loadCatalog}
                className="px-5 py-2.5 rounded-xl text-xs font-bold cursor-pointer inline-flex items-center gap-2"
                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>تلاش مجدد</span>
              </button>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              {view === 'track' ? (
                /* ================= LIVE ORDER TRACKER ================= */
                <motion.section
                  key="view-track"
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.28, ease: EASE_EDITORIAL }}
                  className="max-w-2xl mx-auto px-4 sm:px-6 py-10 space-y-6"
                >
                  {trackPaymentBanner && (
                    <motion.div
                      initial={{ opacity: 0, y: -8 }}
                      animate={{ opacity: 1, y: 0 }}
                      className={`p-4 rounded-2xl border flex items-start gap-3 ${
                        trackPaymentBanner.status === 'success'
                          ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                          : 'bg-rose-50/90 border-rose-200 text-rose-950'
                      }`}
                    >
                      {trackPaymentBanner.status === 'success' ? (
                        <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-emerald-600" />
                      ) : (
                        <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-rose-600" />
                      )}
                      <div className="text-xs sm:text-sm space-y-1">
                        <div className="font-bold">{trackPaymentBanner.message}</div>
                        {trackPaymentBanner.ref && (
                          <div className="opacity-80">
                            کد پیگیری بانکی: <strong dir="ltr">{trackPaymentBanner.ref}</strong>
                          </div>
                        )}
                        {trackPaymentBanner.status === 'success' &&
                          (trackPaymentBanner.cashbackRewardRial || 0) > 0 && (
                            <div className="mt-2 rounded-xl bg-emerald-100/80 border border-emerald-300 px-3 py-2 text-emerald-950 flex items-start gap-2 text-xs">
                              <Gift className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                              <div>
                                <strong>
                                  پاداش کش‌بک {formatMoneyFa(trackPaymentBanner.cashbackRewardRial || 0, currencyMode)}
                                </strong>{' '}
                                {trackPaymentBanner.cashbackCampaignName
                                  ? `از کمپین «${trackPaymentBanner.cashbackCampaignName}» `
                                  : ''}
                                به کیف پول شما واریز شد و هم‌اکنون قابل استفاده است.
                                {trackPaymentBanner.cashbackExpiresAt && (
                                  <span className="block text-[11px] opacity-80 mt-0.5">
                                    مهلت استفاده تا: {formatIranJalaliDateTime(trackPaymentBanner.cashbackExpiresAt)}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                      </div>
                    </motion.div>
                  )}

                  <div
                    className="rounded-[24px] p-6 sm:p-8 space-y-5"
                    style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                  >
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium" style={{ color: theme.accent }}>
                        رهگیری لحظه‌ای سفارش
                      </div>
                      <h1 className="text-xl sm:text-2xl font-bold">پیگیری زنده سفارش آنلاین</h1>
                      <p className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
                        کد سفارش (مثلاً GTN-4K9M2P) و ۴ رقم آخر شماره موبایل خود را وارد کنید.
                      </p>
                    </div>

                    <form onSubmit={handleTrackSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        dir="ltr"
                        value={trackCode}
                        onChange={(e) => setTrackCode(e.target.value.toUpperCase())}
                        placeholder="GTN-XXXXXX"
                        className="px-3.5 py-2.5 rounded-xl border text-sm font-mono focus:outline-none"
                        style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                      />
                      <input
                        type="text"
                        dir="ltr"
                        maxLength={4}
                        value={trackMobileLast4}
                        onChange={(e) => setTrackMobileLast4(e.target.value)}
                        placeholder="۴ رقم آخر موبایل"
                        className="px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none"
                        style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                      />
                      <motion.button
                        type="submit"
                        whileTap={{ scale: 0.97 }}
                        disabled={trackLoading}
                        className="px-4 py-2.5 rounded-xl text-sm font-bold cursor-pointer disabled:opacity-60"
                        style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                      >
                        {trackLoading ? 'در حال جستجو...' : 'مشاهده وضعیت'}
                      </motion.button>
                    </form>

                    {trackError && (
                      <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
                        {trackError}
                      </div>
                    )}
                  </div>

                  {trackedOrder && (
                    <motion.div
                      initial={{ opacity: 0, y: 14 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.35, ease: EASE_EDITORIAL }}
                      className="rounded-[24px] p-6 sm:p-8 space-y-6"
                      style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                    >
                      <div
                        className="flex flex-wrap items-center justify-between gap-3 pb-4"
                        style={{ borderBottom: `1px solid ${theme.hairline}` }}
                      >
                        <div>
                          <div className="text-[11px]" style={{ color: theme.inkSubtle }}>
                            کد سفارش
                          </div>
                          <div className="text-lg font-bold font-mono tracking-wider" dir="ltr">
                            {trackedOrder.publicOrderCode}
                          </div>
                        </div>
                        <div className="text-left space-y-0.5">
                          <div className="text-sm font-bold" style={{ color: theme.accent }}>
                            {ORDER_STATUS_LABELS[trackedOrder.orderStatus]}
                          </div>
                          <div className="text-[11px]" style={{ color: theme.inkMuted }}>
                            پرداخت: {PAYMENT_STATUS_LABELS[trackedOrder.paymentStatus]}
                          </div>
                        </div>
                      </div>

                      {/* Animated 5-Stage Visual Order Progress Stepper */}
                      <GatanOrderStatusStepper
                        status={trackedOrder.orderStatus}
                        fulfillmentType={trackedOrder.fulfillmentType}
                        inkColor={theme.ink}
                        accentColor={theme.accent}
                        hairlineColor={theme.hairline}
                      />

                      {/* Order Items */}
                      <div className="space-y-2.5 pt-2" style={{ borderTop: `1px solid ${theme.hairline}` }}>
                        <div className="text-xs font-bold" style={{ color: theme.inkMuted }}>
                          اقلام سفارش
                        </div>
                        {trackedOrder.items.map((it) => {
                          const pkgTotal = it.packagingTotalRial || 0;
                          const baseLine = it.lineBaseTotalRial ?? it.lineTotalRial - pkgTotal;
                          return (
                            <div
                              key={it.id}
                              className="flex items-start justify-between gap-3 py-2 text-sm"
                              style={{ borderBottom: `1px solid ${theme.hairline}` }}
                            >
                              <div className="space-y-0.5">
                                <div className="font-medium flex flex-wrap items-center gap-1.5">
                                  <span>
                                    {toFaDigits(it.quantity)} × {it.productName}
                                  </span>
                                  {it.saleTypeTitle && (
                                    <span
                                      className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] font-bold"
                                      style={{ backgroundColor: theme.accentSoft, color: theme.accent }}
                                    >
                                      {it.saleTypeTitle}
                                    </span>
                                  )}
                                </div>
                                {it.packagingTitle && (
                                  <div className="text-[11px]" style={{ color: theme.inkMuted }}>
                                    بسته‌بندی: {it.packagingTitle}
                                    {pkgTotal > 0 ? ` (+${formatMoneyFa(pkgTotal, currencyMode)})` : ' (رایگان)'}
                                  </div>
                                )}
                                {it.saleTypeTitle && it.baseEquivalentTotal && (
                                  <div className="text-[10.5px]" style={{ color: theme.inkSubtle }}>
                                    معادل {formatBaseQtyFa(it.baseEquivalentTotal, it.unit)}
                                  </div>
                                )}
                                {it.selectedOptions.length > 0 && (
                                  <div className="text-[11px] mt-0.5" style={{ color: theme.inkMuted }}>
                                    {it.selectedOptions.map((o) => `${o.groupTitle}: ${o.choiceLabel}`).join(' · ')}
                                  </div>
                                )}
                              </div>
                              <div className="text-left shrink-0">
                                <div className="font-semibold tabular-nums">
                                  {formatMoneyFa(it.lineTotalRial, currencyMode)}
                                </div>
                                {pkgTotal > 0 && (
                                  <div className="text-[10px] tabular-nums" style={{ color: theme.inkSubtle }}>
                                    پایه {formatMoneyFa(baseLine, currencyMode)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                        <div className="pt-2 space-y-1 text-xs">
                          <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                            <span>جمع پایه اقلام</span>
                            <span className="tabular-nums">
                              {formatMoneyFa(trackedOrder.subtotalRial, currencyMode)}
                            </span>
                          </div>
                          {trackedOrder.packagingFeeRial > 0 && (
                            <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                              <span>هزینه بسته‌بندی</span>
                              <span className="tabular-nums">
                                {formatMoneyFa(trackedOrder.packagingFeeRial, currencyMode)}
                              </span>
                            </div>
                          )}
                          {trackedOrder.deliveryFeeRial > 0 && (
                            <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                              <span>هزینه ارسال پیک</span>
                              <span className="tabular-nums">
                                {formatMoneyFa(trackedOrder.deliveryFeeRial, currencyMode)}
                              </span>
                            </div>
                          )}
                          {(trackedOrder.discountRial || 0) > 0 && (
                            <div className="flex justify-between text-emerald-700 font-semibold">
                              <span>کد تخفیف</span>
                              <span className="tabular-nums">
                                − {formatMoneyFa(trackedOrder.discountRial, currencyMode)}
                              </span>
                            </div>
                          )}
                          {(trackedOrder.walletCreditUsedRial || 0) > 0 && (
                            <div className="flex justify-between text-emerald-700 font-semibold">
                              <span>کسر از اعتبار کیف پول</span>
                              <span className="tabular-nums">
                                − {formatMoneyFa(trackedOrder.walletCreditUsedRial || 0, currencyMode)}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between text-sm font-bold pt-1">
                            <span>مبلغ قابل پرداخت نهایی</span>
                            <span className="tabular-nums">
                              {formatMoneyFa(trackedOrder.totalRial, currencyMode)}
                            </span>
                          </div>
                          {(trackedOrder.cashbackRewardRial || 0) > 0 && (
                            <div className="mt-2.5 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2.5 text-emerald-950 flex items-start gap-2">
                              <Gift className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                              <div className="text-[11.5px] leading-relaxed">
                                <strong>
                                  کش‌بک تخصیص‌یافته: {formatMoneyFa(trackedOrder.cashbackRewardRial || 0, currencyMode)}
                                </strong>
                                {trackedOrder.cashbackCampaignName
                                  ? ` (${trackedOrder.cashbackCampaignName})`
                                  : ''}
                                {trackedOrder.cashbackExpiresAt && (
                                  <div className="text-[10.5px] text-emerald-800 mt-0.5">
                                    تاریخ انقضا: {formatIranJalaliDateTime(trackedOrder.cashbackExpiresAt)}
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Delivery & Courier */}
                      <div
                        className="p-4 rounded-2xl text-xs space-y-1.5"
                        style={{ backgroundColor: theme.canvas }}
                      >
                        <div className="font-bold flex items-center gap-2">
                          {trackedOrder.fulfillmentType === 'delivery' ? (
                            <Truck className="w-4 h-4" style={{ color: theme.accent }} />
                          ) : (
                            <Store className="w-4 h-4" style={{ color: theme.accent }} />
                          )}
                          <span>
                            {trackedOrder.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری در شعبه'} ·{' '}
                            {DELIVERY_STATUS_LABELS[trackedOrder.deliveryStatus]}
                          </span>
                        </div>
                        {trackedOrder.deliveryAddress && (
                          <div style={{ color: theme.inkMuted }}>آدرس: {trackedOrder.deliveryAddress}</div>
                        )}
                        {trackedOrder.delivery?.courierName && (
                          <div className="text-emerald-800 font-semibold">
                            پیک اختصاص‌یافته: {trackedOrder.delivery.courierName}{' '}
                            {trackedOrder.delivery.courierPhone ? `(${toFaDigits(trackedOrder.delivery.courierPhone)})` : ''}
                          </div>
                        )}
                      </div>

                      {/* Timeline */}
                      {trackedOrder.events && trackedOrder.events.length > 0 && (
                        <div className="space-y-3">
                          <div className="text-xs font-bold" style={{ color: theme.inkMuted }}>
                            تاریخچه وضعیت سفارش
                          </div>
                          <div className="space-y-3 pr-3.5" style={{ borderRight: `1px solid ${theme.hairline}` }}>
                            {trackedOrder.events.map((ev, evIdx) => (
                              <motion.div
                                key={ev.id}
                                initial={{ opacity: 0, x: 8 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ duration: 0.28, delay: Math.min(evIdx, 6) * 0.05, ease: EASE_EDITORIAL }}
                                className="text-xs"
                              >
                                <div className="font-medium">
                                  {ev.note || ORDER_STATUS_LABELS[(ev.toStatus as any) || 'new'] || ev.eventType}
                                </div>
                                <div className="text-[11px] tabular-nums" style={{ color: theme.inkSubtle }}>
                                  {new Date(ev.createdAt).toLocaleString('fa-IR')}
                                </div>
                              </motion.div>
                            ))}
                          </div>
                        </div>
                      )}
                    </motion.div>
                  )}
                </motion.section>
              ) : view === 'confirmation' && confirmedResult ? (
                /* ================= ANIMATED ORDER CONFIRMATION ================= */
                <motion.section
                  key="view-confirmation"
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={{ duration: 0.35, ease: EASE_EDITORIAL }}
                  className="max-w-xl mx-auto px-4 py-12"
                >
                  <div
                    className="rounded-[26px] p-7 sm:p-9 space-y-6 text-center"
                    style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                  >
                    <div className="relative w-20 h-20 mx-auto flex items-center justify-center">
                      <motion.span
                        aria-hidden="true"
                        initial={{ scale: 0.65, opacity: 0.7 }}
                        animate={{ scale: 1.4, opacity: 0 }}
                        transition={{ duration: 1.1, ease: 'easeOut' }}
                        className="absolute inset-0 rounded-full border-2 border-emerald-500/40"
                      />
                      <motion.div
                        initial={{ scale: 0.65, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ type: 'spring', stiffness: 380, damping: 24 }}
                        className="w-16 h-16 rounded-full bg-emerald-100/90 text-emerald-700 flex items-center justify-center"
                      >
                        <svg viewBox="0 0 32 32" className="w-9 h-9" fill="none">
                          <motion.path
                            d="M7 16.5L13.2 22.5L25 10.5"
                            stroke="currentColor"
                            strokeWidth="2.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            initial={{ pathLength: 0 }}
                            animate={{ pathLength: 1 }}
                            transition={{ duration: 0.55, delay: 0.15, ease: EASE_EDITORIAL }}
                          />
                        </svg>
                      </motion.div>
                    </div>

                    <div className="space-y-1.5">
                      <h1 className="text-xl sm:text-2xl font-bold [text-wrap:balance]">
                        سفارش شما با موفقیت ثبت شد
                      </h1>
                      <p className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
                        سفارش شما به {catalog?.branchName} ارسال شد و همکاران ما در حال بررسی و آماده‌سازی آن هستند.
                      </p>
                    </div>

                    {confirmedResult.paymentError && (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs text-right">
                        <strong>توجه درگاه پرداخت:</strong> {confirmedResult.paymentError}
                      </div>
                    )}

                    <div
                      className="p-4 rounded-2xl flex items-center justify-between gap-3"
                      style={{ backgroundColor: theme.canvas, border: `1px solid ${theme.hairline}` }}
                    >
                      <div className="text-right">
                        <div className="text-[11px]" style={{ color: theme.inkSubtle }}>
                          کد پیگیری سفارش
                        </div>
                        <div className="text-lg font-bold font-mono tracking-wider" dir="ltr">
                          {confirmedResult.order.publicOrderCode}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(confirmedResult.order.publicOrderCode).catch(() => {});
                          setCopiedCode(true);
                          setTimeout(() => setCopiedCode(false), 2000);
                        }}
                        className="px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                        style={{ borderColor: theme.hairline, backgroundColor: theme.surface }}
                      >
                        {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedCode ? 'کپی شد' : 'کپی کد'}</span>
                      </button>
                    </div>

                    <div
                      className="text-right text-xs space-y-2.5 pt-4"
                      style={{ borderTop: `1px solid ${theme.hairline}` }}
                    >
                      <div className="flex justify-between">
                        <span style={{ color: theme.inkMuted }}>جمع پایه اقلام:</span>
                        <span className="tabular-nums">
                          {formatMoneyFa(confirmedResult.order.subtotalRial, currencyMode)}
                        </span>
                      </div>
                      {confirmedResult.order.packagingFeeRial > 0 && (
                        <div className="flex justify-between">
                          <span style={{ color: theme.inkMuted }}>هزینه بسته‌بندی:</span>
                          <span className="tabular-nums">
                            {formatMoneyFa(confirmedResult.order.packagingFeeRial, currencyMode)}
                          </span>
                        </div>
                      )}
                      {confirmedResult.order.deliveryFeeRial > 0 && (
                        <div className="flex justify-between">
                          <span style={{ color: theme.inkMuted }}>هزینه ارسال پیک:</span>
                          <span className="tabular-nums">
                            {formatMoneyFa(confirmedResult.order.deliveryFeeRial, currencyMode)}
                          </span>
                        </div>
                      )}
                      {(confirmedResult.order.discountRial || 0) > 0 && (
                        <div className="flex justify-between text-emerald-700 font-semibold">
                          <span>کد تخفیف:</span>
                          <span className="tabular-nums">
                            − {formatMoneyFa(confirmedResult.order.discountRial, currencyMode)}
                          </span>
                        </div>
                      )}
                      {(confirmedResult.order.walletCreditUsedRial || 0) > 0 && (
                        <div className="flex justify-between text-emerald-700 font-semibold">
                          <span>پرداخت از اعتبار کیف پول:</span>
                          <span className="tabular-nums">
                            − {formatMoneyFa(confirmedResult.order.walletCreditUsedRial || 0, currencyMode)}
                          </span>
                        </div>
                      )}
                      <div
                        className="flex justify-between pt-2"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <span style={{ color: theme.inkMuted }}>مبلغ قابل پرداخت نهایی:</span>
                        <strong className="tabular-nums">
                          {formatMoneyFa(confirmedResult.order.totalRial, currencyMode)}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: theme.inkMuted }}>روش پرداخت:</span>
                        <span>
                          {confirmedResult.order.totalRial === 0 &&
                          (confirmedResult.order.walletCreditUsedRial || 0) > 0
                            ? 'تسویه کامل با اعتبار کیف پول'
                            : PAYMENT_METHOD_LABELS[confirmedResult.order.paymentMethod]}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: theme.inkMuted }}>نحوه تحویل:</span>
                        <span>
                          {confirmedResult.order.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری'}
                        </span>
                      </div>
                      {(confirmedResult.order.cashbackRewardRial || 0) > 0 && (
                        <div className="mt-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2.5 text-emerald-950 flex items-start gap-2">
                          <Gift className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                          <div className="text-[11.5px] leading-relaxed">
                            <strong>
                              پاداش کش‌بک {formatMoneyFa(confirmedResult.order.cashbackRewardRial || 0, currencyMode)}
                            </strong>{' '}
                            به کیف پول شما افزوده شد.
                            {confirmedResult.order.cashbackExpiresAt && (
                              <div className="text-[10.5px] text-emerald-800 mt-0.5">
                                مهلت استفاده تا: {formatIranJalaliDateTime(confirmedResult.order.cashbackExpiresAt)}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col sm:flex-row gap-3 pt-2">
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        onClick={() => {
                          setTrackedOrder({
                            ...confirmedResult.order,
                            customerMobileMasked: confirmedResult.order.customerMobile,
                          });
                          navigateTo('track');
                        }}
                        className="flex-1 py-3.5 rounded-xl text-sm font-bold cursor-pointer"
                        style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                      >
                        پیگیری لحظه‌ای سفارش
                      </motion.button>
                      <button
                        type="button"
                        onClick={() => navigateTo('shop')}
                        className="flex-1 py-3.5 rounded-xl text-sm font-medium border cursor-pointer"
                        style={{ borderColor: theme.hairline }}
                      >
                        بازگشت به فروشگاه
                      </button>
                    </div>
                  </div>
                </motion.section>
              ) : view === 'checkout' && catalog ? (
                /* ================= STREAMLINED EDITORIAL CHECKOUT ================= */
                <motion.section
                  key="view-checkout"
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.28, ease: EASE_EDITORIAL }}
                  className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setView('shop')}
                      className="inline-flex items-center gap-1.5 text-xs font-medium hover:opacity-100 opacity-75 cursor-pointer"
                    >
                      <ArrowRight className="w-4 h-4" />
                      <span>بازگشت به سبد و کاتالوگ</span>
                    </button>
                    <div className="flex items-center gap-2 text-xs" style={{ color: theme.inkMuted }}>
                      <span className="font-bold" style={{ color: theme.ink }}>۱. تحویل</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-bold" style={{ color: theme.ink }}>۲. مشخصات</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-bold" style={{ color: theme.ink }}>۳. پرداخت</span>
                    </div>
                  </div>

                  <form onSubmit={handleCheckoutSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                    <div className="lg:col-span-7 space-y-5">
                      {/* 1. Fulfillment */}
                      <div
                        className="rounded-[22px] p-5 sm:p-6 space-y-4"
                        style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                      >
                        <h2 className="font-bold text-sm">۱. روش دریافت سفارش</h2>
                        <div className="grid grid-cols-2 gap-3">
                          {catalog.settings.allowDelivery && (
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.98 }}
                              onClick={() => {
                                setFulfillmentType('delivery');
                                if (paymentMethod === 'cash_pickup') {
                                  const nextDeliveryMethod = catalog.availablePaymentMethods.find(
                                    (m) => m.enabled && m.method !== 'cash_pickup'
                                  );
                                  if (nextDeliveryMethod) setPaymentMethod(nextDeliveryMethod.method);
                                }
                              }}
                              className="p-4 rounded-xl border text-right transition-colors cursor-pointer"
                              style={{
                                borderColor: fulfillmentType === 'delivery' ? theme.accent : theme.hairline,
                                backgroundColor: fulfillmentType === 'delivery' ? theme.accentSoft : theme.canvas,
                              }}
                            >
                              <Truck className="w-4 h-4 mb-2" style={{ color: theme.accent }} />
                              <div className="text-xs font-bold">ارسال با پیک</div>
                              <div className="text-[11px] mt-0.5" style={{ color: theme.inkMuted }}>
                                تحویل درب منزل یا محل کار
                              </div>
                            </motion.button>
                          )}
                          {catalog.settings.allowPickup && (
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.98 }}
                              onClick={() => setFulfillmentType('pickup')}
                              className="p-4 rounded-xl border text-right transition-colors cursor-pointer"
                              style={{
                                borderColor: fulfillmentType === 'pickup' ? theme.accent : theme.hairline,
                                backgroundColor: fulfillmentType === 'pickup' ? theme.accentSoft : theme.canvas,
                              }}
                            >
                              <Store className="w-4 h-4 mb-2" style={{ color: theme.accent }} />
                              <div className="text-xs font-bold">تحویل حضوری در شعبه</div>
                              <div className="text-[11px] mt-0.5" style={{ color: theme.inkMuted }}>
                                بدون هزینه ارسال
                              </div>
                            </motion.button>
                          )}
                        </div>
                      </div>

                      {/* 2. Customer Info & Map Address */}
                      <div
                        className="rounded-[22px] p-5 sm:p-6 space-y-4"
                        style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h2 className="font-bold text-sm">۲. مشخصات مشتری و موقعیت تحویل</h2>
                          {customer && (
                            <button
                              type="button"
                              onClick={() => {
                                setAuthReasonBanner(null);
                                setAuthModalOpen(true);
                              }}
                              className="text-[11.5px] font-semibold underline underline-offset-4 cursor-pointer"
                              style={{ color: theme.accent }}
                            >
                              ویرایش پروفایل و تاریخ تولد
                            </button>
                          )}
                        </div>

                        {/* Mandatory SMS Auth Gate or Verified Customer Card */}
                        {catalog.settings.requireCustomerLogin !== false &&
                        (!customer || customer.fullName.trim().length < 2) ? (
                          <div
                            className="p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            style={{
                              borderColor: theme.accent,
                              backgroundColor: theme.accentSoft,
                            }}
                          >
                            <div className="space-y-1 text-xs">
                              <div className="font-bold flex items-center gap-1.5">
                                <ShieldCheck className="w-4 h-4" style={{ color: theme.accent }} />
                                <span>ورود و تأیید پیامکی موبایل برای ثبت سفارش الزامی است</span>
                              </div>
                              <p className="text-[11.5px]" style={{ color: theme.inkMuted }}>
                                با تأیید سریع شماره موبایل، اطلاعات پروفایل، تاریخ تولد و آدرس‌های نقشه شما ذخیره می‌شود.
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setPendingCheckoutAfterAuth(true);
                                setAuthReasonBanner('برای تکمیل سفارش، شماره موبایل خود را با کد پیامکی تأیید کنید.');
                                setAuthModalOpen(true);
                              }}
                              className="px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                              style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                            >
                              ورود / ثبت‌نام پیامکی
                            </button>
                          </div>
                        ) : customer ? (
                          <div
                            className="p-3.5 rounded-2xl border flex flex-wrap items-center justify-between gap-3 text-xs"
                            style={{ borderColor: theme.hairline, backgroundColor: theme.canvas }}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-9 h-9 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                                <ShieldCheck className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-bold truncate">{customer.fullName}</div>
                                <div className="text-[11px] flex flex-wrap items-center gap-2" style={{ color: theme.inkMuted }}>
                                  <span dir="ltr" className="font-mono">
                                    {toFaDigits(customer.mobile)}
                                  </span>
                                  <span className="text-emerald-700 font-semibold">تأیید پیامکی</span>
                                  {customer.birthdayJalali ? (
                                    <span className="inline-flex items-center gap-1">
                                      <Calendar className="w-3 h-3" style={{ color: theme.accent }} />
                                      تولد: {toFaDigits(customer.birthdayJalali)}
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setAuthModalOpen(true)}
                                      className="underline cursor-pointer"
                                      style={{ color: theme.accent }}
                                    >
                                      ثبت تاریخ تولد
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        ) : null}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-medium mb-1.5">نام گیرنده *</label>
                            <input
                              type="text"
                              required
                              value={customerName}
                              onChange={(e) => setCustomerName(e.target.value)}
                              placeholder="مثلاً علی رضایی"
                              className="w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none"
                              style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium mb-1.5">شماره موبایل *</label>
                            <input
                              type="tel"
                              dir="ltr"
                              required
                              readOnly={Boolean(customer)}
                              value={customer ? customer.mobile : customerMobile}
                              onChange={(e) => {
                                if (!customer) setCustomerMobile(e.target.value);
                              }}
                              placeholder="09123456789"
                              className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-left focus:outline-none ${
                                customer ? 'opacity-80 cursor-not-allowed' : ''
                              }`}
                              style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                            />
                          </div>
                        </div>

                        <AnimatePresence mode="wait">
                          {fulfillmentType === 'delivery' ? (
                            <motion.div
                              key="delivery-fields"
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -6 }}
                              transition={{ duration: 0.2 }}
                              className="space-y-4"
                            >
                              {/* Saved Customer Addresses Quick Selector */}
                              {customer && customer.savedAddresses.length > 0 && (
                                <div className="space-y-2">
                                  <div className="text-xs font-semibold" style={{ color: theme.inkMuted }}>
                                    آدرس‌های ذخیره‌شده شما
                                  </div>
                                  <div className="flex flex-wrap gap-2">
                                    {customer.savedAddresses.map((addr) => {
                                      const active = selectedSavedAddrId === addr.id;
                                      return (
                                        <button
                                          key={addr.id}
                                          type="button"
                                          onClick={() => handleApplySavedAddress(addr)}
                                          className="px-3 py-2 rounded-xl border text-right text-xs cursor-pointer transition-colors max-w-full"
                                          style={{
                                            borderColor: active ? theme.accent : theme.hairline,
                                            backgroundColor: active ? theme.accentSoft : theme.canvas,
                                          }}
                                        >
                                          <div className="font-bold flex items-center gap-1">
                                            <MapPin className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                                            <span>{addr.label}</span>
                                          </div>
                                          <div className="text-[11px] truncate max-w-[210px] mt-0.5" style={{ color: theme.inkMuted }}>
                                            {addr.address}
                                          </div>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}

                              {/* Interactive OpenStreetMap Pin Picker */}
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <label className="text-xs font-bold flex items-center gap-1.5">
                                    <Crosshair className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                                    <span>انتخاب موقعیت تحویل روی نقشه *</span>
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => setNearestBranchModalOpen(true)}
                                    className="text-[11px] font-semibold underline underline-offset-4 cursor-pointer"
                                    style={{ color: theme.accent }}
                                  >
                                    تغییر به نزدیک‌ترین شعبه
                                  </button>
                                </div>

                                <Suspense
                                  fallback={
                                    <div className="h-64 sm:h-72 rounded-2xl border border-[#DFD2BE] bg-[#F5EFE6] flex items-center justify-center text-xs text-[#6E5643]">
                                      در حال بارگذاری نقشه انتخاب موقعیت...
                                    </div>
                                  }
                                >
                                  <LocationMapPicker
                                    theme="editorial"
                                    lat={customerLat}
                                    lng={customerLng}
                                    activeBranchCoords={activeBranchCoords}
                                    maxRadiusKm={catalog.settings.deliveryMaxRadiusKm}
                                    heightClass="h-64 sm:h-72"
                                    helperText="روی نقشه بزنید یا پین را بکشید؛ هزینه ارسال پیک بر اساس فاصله واقعی از شعبه به‌صورت خودکار محاسبه می‌شود."
                                    onSelect={({ lat, lng, address }) => {
                                      setSelectedSavedAddrId('');
                                      setCustomerLat(lat);
                                      setCustomerLng(lng);
                                      if (address && address.trim().length > 4) {
                                        setDeliveryAddress(address.trim());
                                      }
                                    }}
                                  />
                                </Suspense>
                              </div>

                              {/* Automatic Delivery Fee Calculation Card */}
                              {!isValidGeoCoord(customerLat, customerLng) ? (
                                <div
                                  className="p-3.5 rounded-xl border text-xs flex items-center gap-2"
                                  style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.inkMuted }}
                                >
                                  <Navigation className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
                                  <span>
                                    پس از انتخاب موقعیت روی نقشه، مسافت و هزینه ارسال پیک به‌صورت خودکار محاسبه می‌شود.
                                  </span>
                                </div>
                              ) : quoteLoading && !autoQuote ? (
                                <div
                                  className="p-3.5 rounded-xl border text-xs flex items-center gap-2"
                                  style={{ borderColor: theme.hairline, backgroundColor: theme.canvas }}
                                >
                                  <Loader2 className="w-4 h-4 animate-spin" style={{ color: theme.accent }} />
                                  <span>در حال محاسبه هوشمند فاصله و هزینه پیک...</span>
                                </div>
                              ) : autoQuote && !autoQuote.deliverable ? (
                                <div className="p-3.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-900 text-xs space-y-2">
                                  <div className="font-bold flex items-center gap-1.5">
                                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                                    <span>{autoQuote.reason || 'خارج از محدوده پوشش ارسال این شعبه'}</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setNearestBranchModalOpen(true)}
                                    className="px-3 py-1.5 rounded-lg bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    یافتن نزدیک‌ترین شعبه گاتان
                                  </button>
                                </div>
                              ) : autoQuote ? (
                                <div
                                  className="p-3.5 rounded-2xl border text-xs space-y-1.5"
                                  style={{
                                    borderColor: autoQuote.isFreeDelivery ? '#86efac' : theme.hairline,
                                    backgroundColor: autoQuote.isFreeDelivery ? '#f0fdf4' : theme.canvas,
                                  }}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="font-bold flex items-center gap-1.5">
                                      <Truck className="w-4 h-4" style={{ color: theme.accent }} />
                                      <span>محاسبه خودکار ارسال پیک</span>
                                      {quoteLoading && <Loader2 className="w-3 h-3 animate-spin opacity-60" />}
                                    </div>
                                    <span className="font-bold tabular-nums text-sm" style={{ color: autoQuote.isFreeDelivery ? '#15803d' : theme.ink }}>
                                      {autoQuote.isFreeDelivery
                                        ? 'ارسال رایگان'
                                        : formatMoneyFa(autoQuote.feeRial, currencyMode)}
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: theme.inkMuted }}>
                                    <span>فاصله مسیریابی: حدود {toFaDigits(autoQuote.roadDistanceKm)} کیلومتر</span>
                                    <span>·</span>
                                    <span>زمان تقریبی تحویل: حدود {toFaDigits(autoQuote.estimatedMinutes)} دقیقه</span>
                                  </div>
                                  {autoQuote.tierLabel && (
                                    <div className="text-[11px]" style={{ color: theme.inkSubtle }}>
                                      {autoQuote.tierLabel}
                                    </div>
                                  )}
                                </div>
                              ) : null}

                              <div>
                                <label className="block text-xs font-medium mb-1.5">
                                  آدرس دقیق تحویل (پلاک، واحد و توضیحات نشانی) *
                                </label>
                                <textarea
                                  rows={2}
                                  required
                                  value={deliveryAddress}
                                  onChange={(e) => setDeliveryAddress(e.target.value)}
                                  placeholder="خیابان، کوچه، پلاک، طبقه و واحد..."
                                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none"
                                  style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                                />
                              </div>

                              {customer && !selectedSavedAddrId && isValidGeoCoord(customerLat, customerLng) && (
                                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
                                    <input
                                      type="checkbox"
                                      checked={saveAddressToProfile}
                                      onChange={(e) => setSaveAddressToProfile(e.target.checked)}
                                      className="rounded"
                                    />
                                    <BookmarkPlus className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                                    <span>ذخیره این موقعیت در آدرس‌های من</span>
                                  </label>
                                  {saveAddressToProfile && (
                                    <input
                                      type="text"
                                      value={newAddressLabel}
                                      onChange={(e) => setNewAddressLabel(e.target.value)}
                                      placeholder="عنوان (مثلاً منزل، محل کار)"
                                      className="px-2.5 py-1.5 rounded-lg border text-xs w-40 focus:outline-none"
                                      style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                                    />
                                  )}
                                </div>
                              )}
                            </motion.div>
                          ) : catalog.appearance.addressFa ? (
                            <motion.div
                              key="pickup-address"
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -6 }}
                              transition={{ duration: 0.2 }}
                              className="p-3.5 rounded-xl text-xs flex items-start gap-2"
                              style={{ backgroundColor: theme.canvas, border: `1px solid ${theme.hairline}` }}
                            >
                              <MapPin className="w-4 h-4 shrink-0 mt-0.5" style={{ color: theme.accent }} />
                              <div>
                                <strong>آدرس شعبه جهت تحویل حضوری:</strong> {catalog.appearance.addressFa}
                              </div>
                            </motion.div>
                          ) : null}
                        </AnimatePresence>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-medium mb-1.5">بازه زمانی تحویل</label>
                            <select
                              value={requestedSlot}
                              onChange={(e) => setRequestedSlot(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none"
                              style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                            >
                              {catalog.settings.timeSlots.map((slot) => (
                                <option key={slot} value={slot}>
                                  {slot}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium mb-1.5">توضیحات سفارش (اختیاری)</label>
                            <input
                              type="text"
                              value={deliveryNotes}
                              onChange={(e) => setDeliveryNotes(e.target.value)}
                              placeholder="مثلاً بدون کنجد، زنگ طبقه ۲..."
                              className="w-full px-3.5 py-2.5 rounded-xl border text-sm focus:outline-none"
                              style={{ borderColor: theme.hairline, backgroundColor: theme.canvas, color: theme.ink }}
                            />
                          </div>
                        </div>

                        <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={marketingSmsOptIn}
                            onChange={(e) => setMarketingSmsOptIn(e.target.checked)}
                            className="mt-1 rounded"
                          />
                          <span className="text-xs leading-relaxed" style={{ color: theme.inkMuted }}>
                            مایل به دریافت پیامک‌های تخفیف، جشنواره‌ها و محصولات تازه گاتان هستم (پیامک وضعیت همین سفارش مستقل از این گزینه ارسال می‌شود).
                          </span>
                        </label>
                      </div>

                      {/* 3. Payment Method */}
                      <div
                        className="rounded-[22px] p-5 sm:p-6 space-y-3.5"
                        style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                      >
                        <h2 className="font-bold text-sm flex items-center gap-2">
                          <CreditCard className="w-4 h-4" style={{ color: theme.accent }} />
                          <span>۳. روش پرداخت</span>
                        </h2>
                        <div className="space-y-2.5">
                          {catalog.availablePaymentMethods
                            .filter((m) => !(m.method === 'cash_pickup' && fulfillmentType !== 'pickup'))
                            .map((m) => (
                              <label
                                key={m.method}
                                className="flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors"
                                style={{
                                  borderColor: paymentMethod === m.method ? theme.accent : theme.hairline,
                                  backgroundColor: paymentMethod === m.method ? theme.accentSoft : theme.canvas,
                                }}
                              >
                                <input
                                  type="radio"
                                  name="paymentMethod"
                                  checked={paymentMethod === m.method}
                                  onChange={() => setPaymentMethod(m.method)}
                                  className="mt-1"
                                />
                                <div>
                                  <div className="text-xs font-bold">{m.label}</div>
                                  <div className="text-[11px] mt-0.5" style={{ color: theme.inkMuted }}>
                                    {m.description}
                                  </div>
                                </div>
                              </label>
                            ))}
                        </div>
                      </div>
                    </div>

                    {/* Sticky Order Summary Sidebar */}
                    <div
                      className="lg:col-span-5 rounded-[22px] p-5 sm:p-6 space-y-4 lg:sticky lg:top-20"
                      style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                    >
                      <h3
                        className="font-bold text-sm pb-3"
                        style={{ borderBottom: `1px solid ${theme.hairline}` }}
                      >
                        خلاصه سبد خرید
                      </h3>
                      <div className="space-y-2.5 max-h-72 overflow-y-auto pl-1">
                        {cart.map((c) => {
                          const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
                          const lineBase = (c.saleTypeBasePriceRial + optDelta) * c.quantity;
                          const linePkg = (c.packagingFeeRial || 0) * c.quantity;
                          const lineTotal = lineBase + linePkg;
                          return (
                            <div key={c.key} className="flex justify-between gap-2 text-xs">
                              <div className="min-w-0">
                                <div className="font-medium flex flex-wrap items-center gap-1">
                                  <span>
                                    {toFaDigits(c.quantity)} × {c.product.nameFa}
                                  </span>
                                  {c.saleTypeTitle && (
                                    <span
                                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold"
                                      style={{ backgroundColor: theme.accentSoft, color: theme.accent }}
                                    >
                                      {c.saleTypeTitle}
                                    </span>
                                  )}
                                </div>
                                {c.packagingTitle && (
                                  <div className="text-[10.5px]" style={{ color: theme.inkMuted }}>
                                    بسته‌بندی: {c.packagingTitle}
                                    {linePkg > 0 ? ` (+${formatMoneyFa(linePkg, currencyMode)})` : ' (رایگان)'}
                                  </div>
                                )}
                                {c.selectedOptionLabels.length > 0 && (
                                  <div className="text-[11px]" style={{ color: theme.inkSubtle }}>
                                    {c.selectedOptionLabels.map((o) => o.choiceLabel).join(' · ')}
                                  </div>
                                )}
                              </div>
                              <div className="text-left shrink-0">
                                <div className="font-semibold tabular-nums">
                                  {formatMoneyFa(lineTotal, currencyMode)}
                                </div>
                                {linePkg > 0 && (
                                  <div className="text-[10px] tabular-nums" style={{ color: theme.inkSubtle }}>
                                    پایه {formatMoneyFa(lineBase, currencyMode)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div
                        className="pt-3.5 space-y-2 text-xs"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                          <span>جمع پایه اقلام</span>
                          <span className="tabular-nums">{formatMoneyFa(cartSummary.subtotalRial, currencyMode)}</span>
                        </div>
                        {fulfillmentType === 'delivery' && (
                          <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                            <span>
                              هزینه ارسال پیک
                              {autoQuote?.deliverable ? ` (${toFaDigits(autoQuote.roadDistanceKm)} ک‌م)` : ''}
                            </span>
                            <span className="tabular-nums">
                              {!isValidGeoCoord(customerLat, customerLng)
                                ? 'انتخاب روی نقشه'
                                : autoQuote && !autoQuote.deliverable
                                ? 'خارج از محدوده'
                                : cartSummary.deliveryFeeRial === 0
                                ? 'رایگان'
                                : formatMoneyFa(cartSummary.deliveryFeeRial, currencyMode)}
                            </span>
                          </div>
                        )}
                        {cartSummary.packagingFeeRial > 0 && (
                          <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                            <span>هزینه بسته‌بندی</span>
                            <span className="tabular-nums">
                              {formatMoneyFa(cartSummary.packagingFeeRial, currencyMode)}
                            </span>
                          </div>
                        )}
                        {catalog.settings.allowPromoCodes !== false && (
                          <div className="pt-2 space-y-1.5">
                            {appliedPromo?.valid ? (
                              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#E4E4C6]/65 border border-[#85866C]/40 text-[#30321D]">
                                <span className="text-[11.5px] font-bold flex items-center gap-1.5">
                                  <Tag className="w-3.5 h-3.5" />
                                  <span>
                                    {appliedPromo.code} (−{formatMoneyFa(cartSummary.discountRial, currencyMode)})
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleClearPromo();
                                    setCheckoutPromoInput('');
                                  }}
                                  className="w-6 h-6 rounded-md hover:bg-[#D7C5B0]/40 flex items-center justify-center cursor-pointer"
                                  aria-label="حذف کد تخفیف"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  dir="ltr"
                                  value={checkoutPromoInput}
                                  onChange={(e) => setCheckoutPromoInput(e.target.value.toUpperCase())}
                                  placeholder={tShop.promoPlaceholder}
                                  className="flex-1 h-9 px-3 rounded-lg bg-[#F7F1E7] border border-[#D7C5B0] text-xs font-mono text-[#2B170D] focus:outline-none focus:border-[#493126]"
                                />
                                <button
                                  type="button"
                                  disabled={promoLoading || !checkoutPromoInput.trim()}
                                  onClick={() => handleValidatePromo(checkoutPromoInput)}
                                  className="h-9 px-3.5 rounded-lg bg-[#493126] text-[#F7F1E7] text-xs font-bold hover:bg-[#3A261D] disabled:opacity-50 cursor-pointer"
                                >
                                  {promoLoading ? '...' : tShop.promoApply}
                                </button>
                              </div>
                            )}
                            {promoError && (
                              <p className="text-[11px] text-[#9E2A2B] font-medium">{promoError}</p>
                            )}
                          </div>
                        )}
                        {cartSummary.discountRial > 0 && appliedPromo?.valid && (
                          <div className="flex justify-between font-semibold text-[#5E6148]">
                            <span>کد تخفیف ({appliedPromo.code})</span>
                            <span className="tabular-nums">
                              − {formatMoneyFa(cartSummary.discountRial, currencyMode)}
                            </span>
                          </div>
                        )}

                        {/* Customer Wallet Credit Redemption Card */}
                        {customer && cashbackWalletPreview && cashbackWalletPreview.availableWalletRial > 0 && (
                          <div className="pt-2">
                            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[#C9B39B] bg-[#FBF6EE] cursor-pointer hover:border-[#9E6434] transition-colors">
                              <input
                                type="checkbox"
                                checked={useWalletCredit}
                                onChange={(e) => setUseWalletCredit(e.target.checked)}
                                className="mt-0.5 accent-[#493126]"
                              />
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-[#2B170D] flex items-center gap-1.5">
                                    <Wallet className="w-3.5 h-3.5 text-[#9E6434]" />
                                    استفاده از اعتبار کیف پول
                                  </span>
                                  <span className="text-[11px] font-bold text-emerald-700 tabular-nums">
                                    موجودی: {formatMoneyFa(cashbackWalletPreview.availableWalletRial, currencyMode)}
                                  </span>
                                </div>
                                <div className="text-[10.5px] text-[#7D6553] leading-relaxed">
                                  {useWalletCredit ? (
                                    <>
                                      مبلغ{' '}
                                      <strong className="text-[#2B170D]">
                                        {formatMoneyFa(checkoutWalletAppliedRial, currencyMode)}
                                      </strong>{' '}
                                      از مبلغ قابل پرداخت کسر می‌شود (ابتدا اعتبارهای نزدیک‌تر به انقضا).
                                      {cashbackWalletPreview.availableWalletRial > checkoutWalletAppliedRial && (
                                        <span className="block text-emerald-800 mt-0.5">
                                          باقیمانده اعتبار پس از سفارش:{' '}
                                          {formatMoneyFa(
                                            cashbackWalletPreview.availableWalletRial - checkoutWalletAppliedRial,
                                            currencyMode
                                          )}
                                        </span>
                                      )}
                                    </>
                                  ) : (
                                    'می‌توانید تا سقف مبلغ این سفارش از اعتبار کش‌بک خود کسر کنید.'
                                  )}
                                </div>
                              </div>
                            </label>
                          </div>
                        )}

                        {checkoutWalletAppliedRial > 0 && (
                          <div className="flex justify-between font-semibold text-emerald-700">
                            <span>کسر از اعتبار کیف پول</span>
                            <span className="tabular-nums">
                              − {formatMoneyFa(checkoutWalletAppliedRial, currencyMode)}
                            </span>
                          </div>
                        )}

                        <div
                          className="flex justify-between text-sm font-bold pt-2.5"
                          style={{ borderTop: `1px solid ${theme.hairline}` }}
                        >
                          <span>
                            {checkoutWalletAppliedRial > 0 ? 'مبلغ قابل پرداخت نهایی' : 'مبلغ نهایی'}
                          </span>
                          <AnimatedRollingValue valueKey={checkoutFinalPayableRial}>
                            {formatMoneyFa(checkoutFinalPayableRial, currencyMode)}
                          </AnimatedRollingValue>
                        </div>

                        {/* Estimated Cashback Preview Badge */}
                        {cashbackWalletPreview?.cashback?.matched &&
                          cashbackWalletPreview.cashback.finalRewardRial > 0 && (
                            <div className="mt-2 rounded-xl bg-emerald-50/90 border border-emerald-200 px-3 py-2.5 text-emerald-950 flex items-start gap-2">
                              <Gift className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                              <div className="text-[11px] leading-relaxed">
                                پس از پرداخت موفق این سفارش،{' '}
                                <strong className="tabular-nums">
                                  {formatMoneyFa(cashbackWalletPreview.cashback.finalRewardRial, currencyMode)}
                                </strong>{' '}
                                پاداش کش‌بک از کمپین «{cashbackWalletPreview.cashback.campaign?.name}» با اعتبار{' '}
                                {toFaDigits(cashbackWalletPreview.cashback.validityDays)} روز به کیف پول شما افزوده می‌شود.
                              </div>
                            </div>
                          )}
                        {walletPreviewLoading && !cashbackWalletPreview && customer && (
                          <div className="text-[10.5px] text-[#7D6553] flex items-center gap-1.5 pt-1">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>در حال بررسی موجودی کیف پول و کمپین کش‌بک...</span>
                          </div>
                        )}
                      </div>

                      {checkoutError && (
                        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
                          {checkoutError}
                        </div>
                      )}

                      <motion.button
                        type="submit"
                        whileTap={{ scale: 0.985 }}
                        disabled={submitting || !catalog.acceptingOrders}
                        className="w-full py-3.5 rounded-xl text-sm font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                      >
                        {submitting
                          ? 'در حال ثبت سفارش...'
                          : checkoutWalletAppliedRial > 0 && checkoutFinalPayableRial === 0
                          ? 'تکمیل فوری سفارش با اعتبار کیف پول'
                          : paymentMethod === 'zarinpal' || paymentMethod === 'idpay'
                          ? 'ثبت سفارش و انتقال به درگاه بانکی'
                          : 'ثبت نهایی سفارش'}
                      </motion.button>
                    </div>
                  </form>
                </motion.section>
              ) : catalog ? (
                /* ================= GATTAN STITCH UNIFIED SINGLE-PAGE STOREFRONT ================= */
                <motion.div
                  key="view-shop-single-page"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                >
                  <StorefrontSinglePageView
                    catalog={catalog}
                    lang={lang}
                    currencyMode={currencyMode}
                    attributesMap={attributeMap}
                    wishlistIds={wishlistIds}
                    featuredReviews={featuredReviews}
                    activeCategoryId={activeCategoryId}
                    activeSubcategoryId={activeSubcategoryId}
                    activeCollectionId={activeCollectionId}
                    selectedAttributeIds={selectedAttributeIds}
                    searchQuery={searchQuery}
                    onlyAvailable={onlyAvailable}
                    onlyWishlisted={onlyWishlisted}
                    filteredProducts={filteredProducts}
                    getProductCartCount={getProductCartCount}
                    onSelectCategory={handleSelectMainCategory}
                    onSelectSubcategory={(subId) => setActiveSubcategoryId(subId)}
                    onSelectCollection={(colId) => setActiveCollectionId(colId)}
                    onToggleAttribute={handleToggleAttribute}
                    onSearchChange={(q) => setSearchQuery(q)}
                    onToggleOnlyAvailable={() => setOnlyAvailable((prev) => !prev)}
                    onToggleOnlyWishlisted={() => setOnlyWishlisted((prev) => !prev)}
                    onResetFilters={resetCatalogFilters}
                    onToggleWishlist={handleToggleWishlist}
                    onOpenProduct={handleOpenProductModal}
                    onQuickAdd={handleQuickAddProduct}
                    onDecrementSimple={handleDecrementSimpleProduct}
                    onOpenDigitalMenu={openDigitalMenuPage}
                    onOpenNearestBranch={() => setNearestBranchModalOpen(true)}
                    onScrollToCatalog={() => handleScrollToSection('catalog')}
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>
          )}
        </main>

        {/* ================= QUIET FLOATING ADD-TO-CART CONFIRMATION (DESKTOP) ================= */}
        <AnimatePresence>
          {cartToast && view === 'shop' && !cartOpen && (
            <motion.div
              key={cartToast.text}
              initial={{ opacity: 0, y: 18, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              className={`hidden lg:flex fixed bottom-6 ${
                lang === 'fa' ? 'left-6' : 'right-6'
              } z-40 items-center gap-3 p-2.5 px-4 rounded-xl border border-[#B98250]/45 shadow-lg text-xs font-medium bg-[#493126] text-[#F7F1E7]`}
            >
              <img
                src={cartToast.thumbSrc}
                alt=""
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-lg object-cover shrink-0"
              />
              <div className="space-y-0.5">
                <div className="font-semibold">{cartToast.text}</div>
                <div className="text-[11px] text-[#E8D8C3] tabular-nums">
                  {formatShopDigits(cartSummary.itemsCount, lang)} {tShop.items} ·{' '}
                  {formatShopMoney(cartSummary.subtotalRial, currencyMode, lang)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(true)}
                className="underline underline-offset-4 font-bold cursor-pointer px-2 whitespace-nowrap text-[#E8D8C3] hover:text-white"
              >
                {tShop.viewBag}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ================= PRODUCT DETAIL & ADD-TO-CART MODAL BOX (REQ #14) ================= */}
        {catalog && (
          <StorefrontProductDetailModal
            catalog={catalog}
            product={detailProduct}
            lang={lang}
            currencyMode={currencyMode}
            attributesMap={attributeMap}
            existingCartBaseQty={
              detailProduct ? getCartBaseQtyForProduct(cart, detailProduct.id) : 0
            }
            isWishlisted={detailProduct ? wishlistIds.has(detailProduct.id) : false}
            customer={customer}
            onClose={() => setDetailProduct(null)}
            onToggleWishlist={handleToggleWishlist}
            onAddToCart={handleDetailAddToCart}
            onRequireLoginForReview={() => {
              setAuthReasonBanner(
                lang === 'en'
                  ? 'Please verify your mobile number to submit a product review.'
                  : 'برای ثبت دیدگاه درباره این محصول، لطفاً با شماره موبایل خود وارد شوید.'
              );
              setPendingCheckoutAfterAuth(false);
              setAuthModalOpen(true);
            }}
          />
        )}

        {/* ================= SLIDE-OVER SHOPPING CART DRAWER ================= */}
        <StorefrontCartDrawer
          open={cartOpen}
          onClose={() => setCartOpen(false)}
          catalog={catalog}
          lang={lang}
          currencyMode={currencyMode}
          items={cart}
          subtotalRial={cartSummary.subtotalRial}
          packagingFeeRial={cartSummary.packagingFeeRial}
          discountRial={cartSummary.discountRial}
          remainingForFreeDelivery={cartSummary.remainingForFreeDelivery}
          appliedPromo={appliedPromo}
          promoLoading={promoLoading}
          promoError={promoError}
          onValidatePromo={handleValidatePromo}
          onClearPromo={handleClearPromo}
          onUpdateQty={updateCartQty}
          onRemoveItem={handleRemoveCartItem}
          onClearCart={handleClearCart}
          onOpenProduct={(prod) => {
            setCartOpen(false);
            setDetailProduct(prod);
          }}
          onProceedCheckout={handleProceedToCheckout}
        />

        {/* ================= GATTAN DARK CHOCOLATE EDITORIAL FOOTER ================= */}
        <StorefrontFooter
          catalog={catalog}
          lang={lang}
          onScrollToCatalog={() => handleScrollToSection('catalog')}
          onNavigateTrack={() => navigateTo('track')}
          onOpenDigitalMenu={openDigitalMenuPage}
          onOpenErpPortal={openErpPortalPage}
        />

        {/* ================= MOBILE 4-ITEM FIXED BOTTOM NAVIGATION ================= */}
        <StorefrontMobileBottomNav
          lang={lang}
          view={activeStorefrontView}
          onlyWishlisted={onlyWishlisted}
          cartCount={cartSummary.itemsCount}
          wishlistCount={wishlistIds.size}
          onScrollHome={() => {
            setOnlyWishlisted(false);
            handleScrollToSection('top');
          }}
          onScrollCatalog={() => {
            setOnlyWishlisted(false);
            handleScrollToSection('catalog');
          }}
          onToggleWishlist={handleToggleWishlistFilter}
          onOpenCart={() => setCartOpen(true)}
        />

        {/* ================= CUSTOMER SMS OTP LOGIN & ACCOUNT MODAL ================= */}
        {authModalOpen && (
          <Suspense fallback={null}>
            <ShopCustomerAccountModal
              open={authModalOpen}
              onClose={() => {
                setAuthModalOpen(false);
                setPendingCheckoutAfterAuth(false);
              }}
              customer={customer}
              branchId={catalog?.branchId}
              currencyMode={currencyMode}
              reasonBanner={authReasonBanner}
              activeBranchCoords={activeBranchCoords}
              onAuthChange={handleCustomerAuthChange}
              onSelectAddressForCheckout={(addr) => {
                handleApplySavedAddress(addr);
                setAuthModalOpen(false);
              }}
              onTrackOrder={(ord) => {
                setTrackedOrder({
                  ...ord,
                  customerMobileMasked: ord.customerMobile,
                });
                setTrackCode(ord.publicOrderCode);
                setAuthModalOpen(false);
                navigateTo('track');
              }}
            />
          </Suspense>
        )}

        {/* ================= NEAREST BRANCH LOCATOR MODAL ================= */}
        {nearestBranchModalOpen && (
          <Suspense fallback={null}>
            <ShopNearestBranchModal
              open={nearestBranchModalOpen}
              onClose={() => setNearestBranchModalOpen(false)}
              branchesGeo={branchesGeo}
              activeBranchId={catalog?.branchId}
              initialLat={customerLat}
              initialLng={customerLng}
              onSelectBranch={({ branch, customerLat: lat, customerLng: lng, customerAddress }) => {
                const nextSlug = branch.slug || branch.id;
                if (branch.id !== catalog?.branchId) {
                  setSelectedBranch(nextSlug);
                  setCart([]);
                  if (typeof window !== 'undefined' && view === 'shop') {
                    window.history.pushState({}, '', `/?branch=${encodeURIComponent(nextSlug)}`);
                  }
                }
                if (isValidGeoCoord(lat, lng)) {
                  setCustomerLat(lat);
                  setCustomerLng(lng);
                  setSelectedSavedAddrId('');
                }
                if (customerAddress && customerAddress.trim().length > 4) {
                  setDeliveryAddress((prev) => prev || customerAddress.trim());
                }
                setNearestBranchModalOpen(false);
              }}
            />
          </Suspense>
        )}
        {cart.length === 0 && (
          <PWAMobileInstallBanner
            variant="editorial"
            appName="فروشگاه آنلاین گاتان"
            subtitle="سفارش سریع نان تازه، شیرینی و کافه با دسترسی یک‌لمسی"
            storageKey="gatan_shop_pwa_banner_v1"
          />
        )}
      </div>
    </MotionConfig>
  );
}
