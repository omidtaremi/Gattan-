/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Public Online Storefront (/shop, /shop/:branchSlug) & Live Order Tracker (/shop/track)
 * Boutique artisan boulangerie & patisserie retail storefront with editorial photography,
 * spring micro-interactions, morphing cart steppers, animated slide-over bag, and live
 * order progress visualization. Fully isolated from ERP dark/light overrides.
 */

import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'motion/react';
import {
  ShoppingBag,
  Search,
  X,
  Plus,
  Minus,
  Truck,
  Store,
  Clock,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  MapPin,
  CreditCard,
  ArrowRight,
  Phone,
  RefreshCw,
  User,
  Navigation,
  Crosshair,
  ShieldCheck,
  Calendar,
  Loader2,
  BookmarkPlus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Package,
} from 'lucide-react';
import {
  ALLERGEN_OPTIONS,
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
  findNearestBranch,
  formatBaseQtyFa,
  getActiveSaleTypes,
  getProductStartingPriceRial,
  isValidGeoCoord,
  isValidIranianMobile,
  normalizeIranianMobile,
  resolveDefaultSaleSelection,
  roundBaseQty,
  type AutoDeliveryQuote,
  type FulfillmentType,
  type OnlineOrderRecord,
  type OnlinePaymentMethod,
  type ProductPackagingOption,
  type ProductSaleTypeConfig,
  type PublicShopCatalogPayload,
  type PublicShopProduct,
  type ShopBranchGeoInfo,
  type ShopCustomerAddress,
  type ShopCustomerProfile,
} from '../shared/onlineStore';
import {
  fetchAutoDeliveryQuoteApi,
  fetchPublicBranchesGeoApi,
  fetchPublicShopCatalog,
  fetchShopCustomerMeApi,
  submitPublicOnlineOrder,
  trackPublicOrderApi,
  updateShopCustomerProfileApi,
} from '../services/onlineStoreService';
import { fetchPublicBranches } from '../services/postgresSyncService';
import { getLocalBranches, loadDatabaseAsync } from '../db';
import { DEFAULT_BRANCH_ID } from '../shared/branches';
import {
  AnimatedRollingValue,
  GATAN_STUDIO_ASSETS,
  GATAN_CRAFT_PILLARS,
  GatanMinimalDivider,
  GatanOrderStatusStepper,
  GatanWheatEmblem,
  ParallaxHeroFrame,
  deriveEditorialTheme,
  resolveCategoryStudioArtwork,
} from './PublicEditorialVisuals';
import { LocationMapPicker } from './LocationMapPicker';
import { ShopCustomerAccountModal } from './ShopCustomerAccountModal';
import { ShopNearestBranchModal } from './ShopNearestBranchModal';
import { OfflineStatusBanner, PWAInstallButton, PWAMobileInstallBanner } from './ui/PWAInstallButton';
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
const EASE_EDITORIAL = [0.16, 1, 0.3, 1] as const;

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

  // Catalog Filters
  const [activeCategoryId, setActiveCategoryId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);

  // Cart & Modals
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [cartToast, setCartToast] = useState<{ text: string; thumbSrc: string } | null>(null);
  const [bagPulseCount, setBagPulseCount] = useState(0);
  const [detailProduct, setDetailProduct] = useState<PublicShopProduct | null>(null);
  const [detailQty, setDetailQty] = useState(1);
  const [detailSaleTypeId, setDetailSaleTypeId] = useState<string>('');
  const [detailPackagingId, setDetailPackagingId] = useState<string>('');
  const [detailOptions, setDetailOptions] = useState<Record<string, string>>({});
  const [detailNote, setDetailNote] = useState('');

  // Image error state
  const [coverFailed, setCoverFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [failedProductImages, setFailedProductImages] = useState<Record<string, boolean>>({});
  const [failedFallbackImages, setFailedFallbackImages] = useState<Record<string, boolean>>({});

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
  } | null>(null);
  const [trackedOrder, setTrackedOrder] = useState<
    (Omit<OnlineOrderRecord, 'staffNotes' | 'customerMobile'> & { customerMobileMasked: string }) | null
  >(null);
  const [trackLoading, setTrackLoading] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);

  const catalogSectionRef = useRef<HTMLElement | null>(null);
  const featuredCarouselRef = useRef<HTMLDivElement | null>(null);
  const cartToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const theme = useMemo(
    () =>
      deriveEditorialTheme(
        catalog?.appearance.backgroundColor || '#F7F3EC',
        catalog?.appearance.primaryColor || '#2D1F17',
        catalog?.appearance.secondaryColor || '#A9713D'
      ),
    [
      catalog?.appearance.backgroundColor,
      catalog?.appearance.primaryColor,
      catalog?.appearance.secondaryColor,
    ]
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
    html.setAttribute('dir', 'rtl');
    html.setAttribute('lang', 'fa');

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
        lang: 'fa',
        dir: 'rtl',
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
      lang: 'fa',
      dir: 'rtl',
      jsonLd,
    });
  }, [view, catalog, branchesGeo]);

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
    fetchPublicBranches()
      .then((res) => {
        if (active && Array.isArray(res) && res.length > 0) {
          setBranches(res.map((b) => ({ id: b.id, name: b.name, slug: b.slug })));
        } else if (active) {
          const local = getLocalBranches();
          setBranches(local.map((b) => ({ id: b.id, name: b.name, slug: b.slug })));
        }
      })
      .catch(() => {
        if (active) {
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

      if (qPay === 'success') {
        setTrackPaymentBanner({
          status: 'success',
          message: 'پرداخت آنلاین شما با موفقیت تأیید شد و سفارش در صف آماده‌سازی قرار گرفت.',
          ref: qRef || undefined,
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

          finalCatalog = {
            ...finalCatalog,
            appearance: {
              ...finalCatalog.appearance,
              cafeNameFa: menuPayload.appearance.cafeNameFa,
              cafeNameEn: menuPayload.appearance.cafeNameEn,
              taglineFa: menuPayload.appearance.taglineFa,
              logoUrl: menuPayload.appearance.logoUrl,
              coverImageUrl: menuPayload.appearance.coverImageUrl,
              addressFa: finalCatalog.settings.pickupAddressFa || menuPayload.appearance.addressFa,
              hoursFa: menuPayload.appearance.hoursFa,
              phoneDisplay: finalCatalog.settings.supportPhone || menuPayload.appearance.phoneDisplay,
            },
            categories: menuPayload.categories
              .map((c) => ({
                id: c.id,
                nameFa: c.nameFa,
                nameEn: c.nameEn,
                descriptionFa: c.descriptionFa,
                productCount: localProducts.filter((p) => p.categoryId === c.id).length,
              }))
              .filter((c) => c.productCount > 0),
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

  const resolveProductThumbSrc = useCallback(
    (product: PublicShopProduct) => {
      if (product.imageUrl && !failedProductImages[product.id]) return product.imageUrl;
      const catName = categoryNameMap.get(product.categoryId) || '';
      return resolveCategoryStudioArtwork(`${product.nameFa} ${product.nameEn}`, catName).src;
    },
    [failedProductImages, categoryNameMap]
  );

  const showCartFeedback = (product: PublicShopProduct, suffix?: string) => {
    setCartToast({
      text: suffix
        ? `«${product.nameFa} — ${suffix}» به سبد اضافه شد`
        : `«${product.nameFa}» به سبد اضافه شد`,
      thumbSrc: resolveProductThumbSrc(product),
    });
    setBagPulseCount((n) => n + 1);
    if (cartToastTimerRef.current) clearTimeout(cartToastTimerRef.current);
    cartToastTimerRef.current = setTimeout(() => setCartToast(null), 2400);
  };

  const detailSelection = useMemo(() => {
    if (!detailProduct) return null;
    const activeSaleTypes = getActiveSaleTypes(detailProduct.saleTypes);
    const hasSaleTypes = activeSaleTypes.length > 0;
    const saleType = hasSaleTypes
      ? activeSaleTypes.find((s) => s.id === detailSaleTypeId) ||
        resolveDefaultSaleSelection(activeSaleTypes).saleType
      : null;
    const activePkgs = saleType ? saleType.packagingOptions : [];
    const packagingOption =
      activePkgs.length === 1
        ? activePkgs[0]
        : activePkgs.length > 1
        ? activePkgs.find((p) => p.id === detailPackagingId) ||
          activePkgs.find((p) => p.isDefault) ||
          activePkgs[0] ||
          null
        : null;

    let optSum = 0;
    for (const grp of detailProduct.options) {
      const chId = detailOptions[grp.id];
      const ch = grp.choices.find((c) => c.id === chId);
      if (ch) optSum += ch.priceDeltaRial;
    }

    const pricing = calculateSaleTypeLinePricing({
      baseUnitPriceRial: detailProduct.priceRial,
      saleType,
      packagingOption,
      optionsDeltaRial: optSum,
      quantity: detailQty,
      legacyPackagingFeeRial: detailProduct.packagingFeeRial || 0,
    });

    const otherBaseQtyInCart = getCartBaseQtyForProduct(cart, detailProduct.id);
    const maxQtyAllowed = getMaxQtyAllowedForProduct(
      detailProduct,
      pricing.baseEquivalentPerUnit,
      otherBaseQtyInCart
    );
    const remainingBaseAfterCart =
      detailProduct.trackInventory && detailProduct.remainingQty !== null
        ? Math.max(0, roundBaseQty(detailProduct.remainingQty - otherBaseQtyInCart, 3))
        : null;

    return {
      activeSaleTypes,
      hasSaleTypes,
      saleType,
      activePkgs,
      packagingOption,
      pricing,
      maxQtyAllowed,
      remainingBaseAfterCart,
    };
  }, [detailProduct, detailSaleTypeId, detailPackagingId, detailOptions, detailQty, cart]);

  const openProductDetail = (prod: PublicShopProduct) => {
    setDetailProduct(prod);
    setDetailQty(1);
    setDetailNote('');

    const { activeSaleTypes, saleType: defSt, packagingOption: defPkg } =
      resolveDefaultSaleSelection(prod.saleTypes);
    let chosenSt = defSt;
    if (
      chosenSt &&
      prod.trackInventory &&
      prod.remainingQty !== null
    ) {
      const usedBase = getCartBaseQtyForProduct(cart, prod.id);
      const availBase = Math.max(0, roundBaseQty(prod.remainingQty - usedBase, 3));
      if (chosenSt.baseEquivalentQty > availBase + 1e-6) {
        const affordable = activeSaleTypes.find((s) => s.baseEquivalentQty <= availBase + 1e-6);
        if (affordable) chosenSt = affordable;
      }
    }
    const chosenPkg = chosenSt
      ? chosenSt.packagingOptions.find((p) => p.isDefault) || chosenSt.packagingOptions[0] || null
      : defPkg;

    setDetailSaleTypeId(chosenSt?.id || '');
    setDetailPackagingId(chosenPkg?.id || '');

    const initOpts: Record<string, string> = {};
    for (const grp of prod.options) {
      if (grp.required && grp.choices.length > 0) {
        initOpts[grp.id] = grp.choices[0].id;
      }
    }
    setDetailOptions(initOpts);
  };

  const handleSelectDetailSaleType = (st: ProductSaleTypeConfig) => {
    setDetailSaleTypeId(st.id);
    const nextPkg = st.packagingOptions.find((p) => p.isDefault) || st.packagingOptions[0] || null;
    setDetailPackagingId(nextPkg?.id || '');
    setDetailQty(1);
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

  const featuredProducts = useMemo(() => {
    if (!catalog) return [];
    if (activeCategoryId !== 'all' || searchQuery.trim() || onlyAvailable) return [];
    return catalog.products.filter((p) => p.featured && p.isAvailable).slice(0, 6);
  }, [catalog, activeCategoryId, searchQuery, onlyAvailable]);

  const filteredProducts = useMemo(() => {
    if (!catalog) return [];
    const q = searchQuery.trim().toLowerCase();
    return catalog.products.filter((p) => {
      if (activeCategoryId !== 'all' && p.categoryId !== activeCategoryId) return false;
      if (onlyAvailable && !p.isAvailable) return false;
      if (q) {
        const hay = `${p.nameFa} ${p.nameEn} ${p.descriptionFa} ${p.code}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, activeCategoryId, onlyAvailable, searchQuery]);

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

  const activeBranchDistanceKm = useMemo(() => {
    if (!isValidGeoCoord(customerLat, customerLng) || branchesGeo.length === 0) return null;
    const ranked = findNearestBranch(branchesGeo, Number(customerLat), Number(customerLng));
    const current = ranked.find((r) => r.id === catalog?.branchId);
    return current?.roadDistanceKm ?? null;
  }, [customerLat, customerLng, branchesGeo, catalog?.branchId]);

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

  const cartSummary = useMemo(() => {
    const { itemsCount, subtotalRial, itemsPackagingFeeRial } = cartItemsStats;
    const deliveryFeeRial =
      fulfillmentType === 'delivery' && autoQuote?.deliverable ? autoQuote.feeRial : 0;
    const packagingFeeRial = (catalog?.settings.packagingFeeRial || 0) + itemsPackagingFeeRial;
    const totalRial = subtotalRial + deliveryFeeRial + packagingFeeRial;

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
      deliveryFeeRial,
      packagingFeeRial,
      totalRial,
      freeThresholdRial,
      remainingForFreeDelivery,
    };
  }, [cartItemsStats, catalog, fulfillmentType, autoQuote]);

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

  const resolvedHeroSrc =
    catalog?.appearance.coverImageUrl && !coverFailed
      ? catalog.appearance.coverImageUrl
      : GATAN_STUDIO_ASSETS.shopHero;

  const renderProductVisual = (
    product: PublicShopProduct,
    aspectClass = 'aspect-[4/3]'
  ) => {
    const catName = categoryNameMap.get(product.categoryId) || '';
    const hasUploaded = Boolean(product.imageUrl) && !failedProductImages[product.id];
    const studioFallback = resolveCategoryStudioArtwork(
      `${product.nameFa} ${product.nameEn}`,
      catName
    );
    const fallbackFailed = Boolean(failedFallbackImages[product.id]);

    const descriptiveAlt = `${product.nameFa}${catName ? ` - ${catName}` : ''} | کافه نان و شیرینی گاتان شیراز`;

    return (
      <div
        className={`relative ${aspectClass} w-full overflow-hidden`}
        style={{ backgroundColor: theme.surfaceSoft }}
      >
        {hasUploaded ? (
          <img
            src={product.imageUrl}
            alt={descriptiveAlt}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedProductImages((prev) => ({ ...prev, [product.id]: true }))}
            className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.055] ${
              !product.isAvailable ? 'grayscale-[45%]' : ''
            }`}
          />
        ) : !fallbackFailed ? (
          <>
            <img
              src={studioFallback.src}
              alt={descriptiveAlt}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setFailedFallbackImages((prev) => ({ ...prev, [product.id]: true }))}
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
            className="w-full h-full flex flex-col items-center justify-center px-5 text-center select-none"
            style={{
              background: `linear-gradient(145deg, ${theme.placeholderStart} 0%, ${theme.placeholderEnd} 100%)`,
            }}
          >
            <GatanWheatEmblem className="w-9 h-9 opacity-40" color={theme.accent} />
            <span className="mt-2 text-xs opacity-50 line-clamp-1 font-medium">
              {product.nameFa}
            </span>
          </div>
        )}

        {!product.isAvailable && (
          <div className="absolute inset-0 bg-stone-950/45 backdrop-blur-[1.5px] flex items-center justify-center">
            <span className="px-3.5 py-1.5 rounded-lg bg-[#FAF6EF]/95 text-[#2D1F17] text-xs font-bold">
              اتمام موجودی امروز
            </span>
          </div>
        )}
      </div>
    );
  };

  const renderShopCard = (product: PublicShopProduct, idx: number, compact = false) => {
    const qtyInCart = getProductCartCount(product.id);
    const hasRequiredOptions = product.options.some((g) => g.required);
    const activeSaleTypes = getActiveSaleTypes(product.saleTypes);
    const hasSaleTypes = activeSaleTypes.length > 0;
    const startPrice = hasSaleTypes
      ? getProductStartingPriceRial(product.priceRial, activeSaleTypes, product.packagingFeeRial)
      : null;
    const catName = categoryNameMap.get(product.categoryId);

    return (
      <motion.article
        key={`${compact ? 'feat-' : ''}${product.id}`}
        initial={{ opacity: 0, y: 14 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.08 }}
        transition={{
          duration: 0.36,
          delay: Math.min(idx, 5) * 0.035,
          ease: EASE_EDITORIAL,
        }}
        whileHover={{ y: -3 }}
        className={`group rounded-[20px] overflow-hidden flex flex-col transition-shadow duration-200 ${
          !product.isAvailable ? 'opacity-70' : ''
        } ${compact ? 'w-[min(260px,78vw)] sm:w-[310px] shrink-0 snap-start' : 'w-full min-w-0'}`}
        style={{
          backgroundColor: theme.surface,
          boxShadow:
            qtyInCart > 0
              ? `0 0 0 1.5px ${theme.accent}, ${theme.cardShadow}`
              : theme.cardShadow,
        }}
      >
        <div
          onClick={() => openProductDetail(product)}
          className="cursor-pointer relative"
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openProductDetail(product);
            }
          }}
        >
          {renderProductVisual(product, 'aspect-[4/3]')}
        </div>

        <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between gap-4">
          <div onClick={() => openProductDetail(product)} className="cursor-pointer space-y-1.5">
            {(catName ||
              (product.featured && !compact) ||
              (product.trackInventory && product.remainingQty !== null && product.isAvailable)) && (
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium truncate" style={{ color: theme.accent }}>
                  {[
                    product.featured && !compact ? 'پیشنهاد گاتان' : null,
                    catName || null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {product.trackInventory && product.remainingQty !== null && product.isAvailable && (
                  <span className="shrink-0 tabular-nums" style={{ color: theme.inkSubtle }}>
                    مانده {formatBaseQtyFa(product.remainingQty, product.unit)}
                  </span>
                )}
              </div>
            )}

            <h3 className="font-bold text-[15px] sm:text-[16px] leading-snug line-clamp-2 group-hover:opacity-90 transition-opacity">
              {product.nameFa}
            </h3>

            {product.descriptionFa && (
              <p className="text-[12.5px] leading-[1.68] line-clamp-2" style={{ color: theme.inkMuted }}>
                {product.descriptionFa}
              </p>
            )}

            {hasSaleTypes && (
              <div className="flex flex-wrap items-center gap-1 pt-1">
                {activeSaleTypes.slice(0, 3).map((st) => (
                  <span
                    key={st.id}
                    className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-medium border"
                    style={{
                      borderColor: theme.hairline,
                      backgroundColor: theme.canvas,
                      color: theme.inkMuted,
                    }}
                  >
                    {st.title}
                  </span>
                ))}
                {activeSaleTypes.length > 3 && (
                  <span
                    className="text-[10.5px] font-medium px-1"
                    style={{ color: theme.accent }}
                  >
                    +{toFaDigits(activeSaleTypes.length - 3)}
                  </span>
                )}
              </div>
            )}
          </div>

          <div
            className="flex items-center justify-between gap-2 pt-3"
            style={{ borderTop: `1px solid ${theme.hairline}` }}
          >
            <div className="min-w-0">
              {hasSaleTypes && startPrice ? (
                <>
                  <div className="text-[15px] font-bold tabular-nums tracking-tight whitespace-nowrap">
                    {startPrice.hasMultipleVariants ? 'از ' : ''}
                    {formatMoneyFa(startPrice.minBaseRial, currencyMode)}
                  </div>
                  <div className="text-[10.5px] truncate" style={{ color: theme.inkSubtle }}>
                    پایه {formatMoneyFa(product.priceRial, currencyMode)} / {product.unit}
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[15.5px] font-bold tabular-nums tracking-tight whitespace-nowrap">
                    {formatMoneyFa(product.priceRial, currencyMode)}
                  </div>
                  <div className="text-[10.5px]" style={{ color: theme.inkSubtle }}>
                    هر {product.unit}
                    {(product.packagingFeeRial || 0) > 0 && (
                      <span className="mr-1.5 font-medium" style={{ color: theme.accent }}>
                        · +{formatMoneyFa(product.packagingFeeRial || 0, currencyMode)} بسته‌بندی
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>

            {!product.isAvailable ? (
              <span className="text-xs font-medium shrink-0" style={{ color: theme.inkSubtle }}>
                ناموجود
              </span>
            ) : (
              <AnimatePresence mode="popLayout" initial={false}>
                {qtyInCart > 0 && !hasRequiredOptions && !hasSaleTypes ? (
                  <motion.div
                    key="stepper"
                    initial={{ opacity: 0, scale: 0.88 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.88 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 32 }}
                    className="flex items-center gap-1 rounded-xl p-1 border shrink-0"
                    style={{
                      borderColor: theme.hairline,
                      backgroundColor: theme.canvas,
                    }}
                  >
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.86 }}
                      onClick={() => addToCart(product, 1)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer"
                      style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                      aria-label="افزایش تعداد"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </motion.button>
                    <AnimatedRollingValue
                      valueKey={qtyInCart}
                      className="text-xs font-bold min-w-[24px] justify-center"
                    >
                      {toFaDigits(qtyInCart)}
                    </AnimatedRollingValue>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.86 }}
                      onClick={() => {
                        const entry = cart.find((c) => c.product.id === product.id);
                        if (entry) updateCartQty(entry.key, -1);
                      }}
                      className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer transition-opacity hover:opacity-75"
                      aria-label={qtyInCart === 1 ? 'حذف از سبد' : 'کاهش تعداد'}
                    >
                      {qtyInCart === 1 ? (
                        <Trash2 className="w-3.5 h-3.5 opacity-75" />
                      ) : (
                        <Minus className="w-3.5 h-3.5" />
                      )}
                    </motion.button>
                  </motion.div>
                ) : (
                  <motion.button
                    key="add-btn"
                    type="button"
                    initial={{ opacity: 0, scale: 0.92 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.92 }}
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.93 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                    onClick={() =>
                      hasSaleTypes || hasRequiredOptions || product.options.length > 0
                        ? openProductDetail(product)
                        : addToCart(product, 1)
                    }
                    className="px-3 sm:px-3.5 py-2 rounded-xl text-[11.5px] sm:text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>
                      {hasSaleTypes
                        ? qtyInCart > 0
                          ? `انتخاب (${toFaDigits(qtyInCart)})`
                          : 'انتخاب وزن / بسته'
                        : product.options.length > 0
                        ? 'انتخاب'
                        : 'افزودن'}
                    </span>
                  </motion.button>
                )}
              </AnimatePresence>
            )}
          </div>
        </div>
      </motion.article>
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        dir="rtl"
        className="min-h-screen w-full max-w-full overflow-x-clip flex flex-col font-sans relative selection:bg-amber-200/60"
        style={{ backgroundColor: theme.canvas, color: theme.ink }}
      >
        {/* Subtle Warm Paper Grain */}
        <div
          className="pointer-events-none fixed inset-0 gatan-editorial-grain opacity-45 z-0"
          aria-hidden="true"
        />

        {/* Offline PWA Banner */}
        <OfflineStatusBanner variant="editorial" />

        {/* ================= CALM 3-ZONE EDITORIAL TOP BAR ================= */}
        <header
          className="sticky top-0 z-30 w-full backdrop-blur-xl"
          style={{
            backgroundColor: theme.canvasFrosted,
            borderBottom: `1px solid ${theme.hairline}`,
          }}
        >
          <div className="max-w-6xl w-full mx-auto px-3 sm:px-8 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-8 min-w-0">
            {/* Zone 1: Single-line Brand Wordmark */}
            <button
              type="button"
              onClick={() => navigateTo('shop')}
              className="flex items-center gap-2 sm:gap-2.5 text-right cursor-pointer min-w-0 shrink"
            >
              {catalog?.appearance.logoUrl && !logoFailed ? (
                <img
                  src={catalog.appearance.logoUrl}
                  alt={catalog.appearance.cafeNameFa}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover shrink-0"
                />
              ) : null}
              <span className="font-bold text-[13.5px] sm:text-[17px] tracking-tight whitespace-nowrap truncate max-w-[115px] sm:max-w-none">
                {catalog?.appearance.cafeNameFa || 'فروشگاه آنلاین گاتان'}
              </span>
            </button>

            {/* Zone 2: Clean Typographic Nav Links with Spring Underline */}
            <nav className="flex items-center gap-2.5 sm:gap-7 text-[11.5px] sm:text-[13px] font-medium shrink-0">
              <button
                type="button"
                onClick={() => navigateTo('shop')}
                className="relative py-1 cursor-pointer transition-opacity whitespace-nowrap shrink-0 hover:opacity-100"
                style={{
                  color: view === 'shop' ? theme.ink : theme.inkSubtle,
                  fontWeight: view === 'shop' ? 700 : 500,
                }}
              >
                <span>فروشگاه</span>
                {view === 'shop' && (
                  <motion.span
                    layoutId="shop-header-nav-line"
                    transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                    className="absolute -bottom-0.5 inset-x-0 h-[2px] rounded-full"
                    style={{ backgroundColor: theme.accent }}
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => navigateTo('track')}
                className="relative py-1 cursor-pointer transition-opacity whitespace-nowrap shrink-0 hover:opacity-100"
                style={{
                  color: view === 'track' ? theme.ink : theme.inkSubtle,
                  fontWeight: view === 'track' ? 700 : 500,
                }}
              >
                <span className="sm:hidden">پیگیری</span>
                <span className="hidden sm:inline">پیگیری سفارش</span>
                {view === 'track' && (
                  <motion.span
                    layoutId="shop-header-nav-line"
                    transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                    className="absolute -bottom-0.5 inset-x-0 h-[2px] rounded-full"
                    style={{ backgroundColor: theme.accent }}
                  />
                )}
              </button>
              <a
                href={selectedBranch ? `/menu/${encodeURIComponent(selectedBranch)}` : '/menu'}
                className="hidden md:inline-block py-1 transition-opacity whitespace-nowrap shrink-0 hover:opacity-100"
                style={{ color: theme.inkSubtle }}
              >
                منوی دیجیتال
              </a>
              <button
                type="button"
                onClick={() => {
                  setAuthReasonBanner(null);
                  setPendingCheckoutAfterAuth(false);
                  setAuthModalOpen(true);
                }}
                className="inline-flex items-center gap-1 sm:gap-1.5 py-1 cursor-pointer transition-opacity whitespace-nowrap shrink-0 hover:opacity-100"
                style={{
                  color: customer ? theme.ink : theme.inkSubtle,
                  fontWeight: customer ? 600 : 500,
                }}
                title={customer ? 'حساب کاربری و سفارش‌ها' : 'ورود یا ثبت‌نام با پیامک'}
              >
                <User className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" style={{ color: theme.accent }} />
                <span className="hidden sm:inline max-w-[96px] truncate">
                  {customer ? customer.fullName.split(' ')[0] || 'حساب من' : 'ورود'}
                </span>
              </button>
            </nav>

            {/* Zone 3: Single Primary Action (Shopping Bag with Spring Pulse) */}
            <div className="shrink-0">
              <motion.button
                key={`bag-btn-${bagPulseCount}`}
                type="button"
                initial={bagPulseCount > 0 ? { scale: 1 } : false}
                animate={bagPulseCount > 0 ? { scale: [1, 1.07, 1] } : undefined}
                transition={{ duration: 0.28, ease: EASE_EDITORIAL }}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
                onClick={() => {
                  if (view !== 'shop') navigateTo('shop');
                  setCartOpen(true);
                }}
                className="relative flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
              >
                <ShoppingBag className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">سبد خرید</span>
                <AnimatePresence mode="popLayout">
                  {cartSummary.itemsCount > 0 && (
                    <motion.span
                      key="bag-count-badge"
                      initial={{ scale: 0.5, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.5, opacity: 0 }}
                      transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                      className="px-1.5 py-0.5 rounded-md text-[11px] font-bold"
                      style={{ backgroundColor: theme.accent, color: '#FFFDF9' }}
                    >
                      <AnimatedRollingValue valueKey={cartSummary.itemsCount}>
                        {toFaDigits(cartSummary.itemsCount)}
                      </AnimatedRollingValue>
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>
            </div>
          </div>
        </header>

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
                          <div className="flex justify-between text-sm font-bold pt-1">
                            <span>جمع کل</span>
                            <span className="tabular-nums">
                              {formatMoneyFa(trackedOrder.totalRial, currencyMode)}
                            </span>
                          </div>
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
                      <div
                        className="flex justify-between pt-2"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <span style={{ color: theme.inkMuted }}>مبلغ قابل پرداخت / کل:</span>
                        <strong className="tabular-nums">
                          {formatMoneyFa(confirmedResult.order.totalRial, currencyMode)}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: theme.inkMuted }}>روش پرداخت:</span>
                        <span>{PAYMENT_METHOD_LABELS[confirmedResult.order.paymentMethod]}</span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: theme.inkMuted }}>نحوه تحویل:</span>
                        <span>
                          {confirmedResult.order.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری'}
                        </span>
                      </div>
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
                        <div
                          className="flex justify-between text-sm font-bold pt-2.5"
                          style={{ borderTop: `1px solid ${theme.hairline}` }}
                        >
                          <span>مبلغ نهایی</span>
                          <AnimatedRollingValue valueKey={cartSummary.totalRial}>
                            {formatMoneyFa(cartSummary.totalRial, currencyMode)}
                          </AnimatedRollingValue>
                        </div>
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
                          : paymentMethod === 'zarinpal' || paymentMethod === 'idpay'
                          ? 'ثبت سفارش و انتقال به درگاه بانکی'
                          : 'ثبت نهایی سفارش'}
                      </motion.button>
                    </div>
                  </form>
                </motion.section>
              ) : catalog ? (
                /* ================= EDITORIAL STOREFRONT CATALOG VIEW ================= */
                <motion.div
                  key="view-shop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.24 }}
                >
                  {/* 1. Cinematic Parallax Storefront Hero + Food-App Ordering Utility Strip */}
                  <section className="max-w-6xl w-full mx-auto px-3 sm:px-8 pt-3.5 sm:pt-5 pb-5 space-y-3.5">
                    <ParallaxHeroFrame
                      src={resolvedHeroSrc}
                      alt={`${catalog.appearance.cafeNameFa || 'کافه نان و شیرینی گاتان شیراز'} — سفارش آنلاین نان تازه و شیرینی`}
                      onError={() => setCoverFailed(true)}
                      overlayGradient="linear-gradient(105deg, rgba(20,13,9,0.22) 0%, rgba(20,13,9,0.68) 54%, rgba(16,10,7,0.92) 100%)"
                      className="relative rounded-[22px] sm:rounded-[28px] overflow-hidden min-h-[235px] sm:min-h-[340px] lg:min-h-[385px] flex items-end"
                    >

                      <div className="relative z-10 w-full min-w-0 p-4 sm:p-10 lg:p-12 text-[#FAF6EF] flex flex-col md:flex-row md:items-end justify-between gap-4 sm:gap-6">
                        <div className="max-w-2xl min-w-0 space-y-2.5">
                          <motion.div
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.42, ease: EASE_EDITORIAL }}
                            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] sm:text-xs text-[#E8D5BC]"
                          >
                            <span>
                              {catalog.acceptingOrders
                                ? catalog.settings.openHour === catalog.settings.closeHour
                                  ? 'سفارش‌گیری آنلاین فعال'
                                  : `سفارش‌گیری فعال (${toFaDigits(catalog.settings.openHour)} تا ${toFaDigits(catalog.settings.closeHour)})`
                                : 'سفارش‌گیری موقتاً بسته است'}
                            </span>
                            <span aria-hidden="true" className="opacity-45">·</span>
                            <span>آماده‌سازی حدود {toFaDigits(catalog.settings.defaultPrepMinutes)} دقیقه</span>
                            {catalog.branchName && (
                              <>
                                <span aria-hidden="true" className="opacity-45">·</span>
                                <span>{catalog.branchName}</span>
                              </>
                            )}
                          </motion.div>

                          <motion.h1
                            initial={{ opacity: 0, y: 14 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.5, delay: 0.05, ease: EASE_EDITORIAL }}
                            className="text-2xl sm:text-4xl lg:text-[42px] font-bold leading-[1.2] [text-wrap:balance]"
                          >
                            {catalog.appearance.cafeNameFa}
                          </motion.h1>

                          <motion.p
                            initial={{ opacity: 0, y: 12 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.5, delay: 0.12, ease: EASE_EDITORIAL }}
                            className="text-xs sm:text-[15px] text-amber-50/85 leading-relaxed max-w-xl"
                          >
                            {catalog.settings.storeNoticeFa || catalog.appearance.taglineFa}
                          </motion.p>
                        </div>

                        <motion.div
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.45, delay: 0.18, ease: EASE_EDITORIAL }}
                          className="shrink-0"
                        >
                          <motion.button
                            type="button"
                            whileHover={{ y: -1 }}
                            whileTap={{ scale: 0.97 }}
                            onClick={() =>
                              catalogSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                            }
                            className="px-6 py-3 rounded-xl text-xs sm:text-[13px] font-bold cursor-pointer whitespace-nowrap"
                            style={{ backgroundColor: '#FAF6EF', color: '#2D1F17' }}
                          >
                            مشاهده منو و سفارش
                          </motion.button>
                        </motion.div>
                      </div>
                    </ParallaxHeroFrame>

                    {/* Minimalist App-Style Delivery/Pickup & Nearest Branch Utility Bar */}
                    <motion.div
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.35, delay: 0.15, ease: EASE_EDITORIAL }}
                      className="rounded-2xl px-3 py-2.5 sm:px-5 sm:py-3 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 min-w-0 max-w-full"
                      style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                    >
                      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0 max-w-full">
                        {/* Spring Segmented Switch: Delivery vs Pickup */}
                        {catalog.settings.allowDelivery && catalog.settings.allowPickup && (
                          <div
                            className="inline-flex items-center p-1 rounded-xl max-w-full"
                            style={{ backgroundColor: theme.surfaceSoft }}
                            role="tablist"
                            aria-label="روش دریافت سفارش"
                          >
                            {(
                              [
                                { id: 'delivery', label: 'ارسال با پیک', Icon: Truck },
                                { id: 'pickup', label: 'تحویل حضوری', Icon: Store },
                              ] as const
                            ).map((mode) => {
                              const active = fulfillmentType === mode.id;
                              return (
                                <button
                                  key={mode.id}
                                  type="button"
                                  role="tab"
                                  aria-selected={active}
                                  onClick={() => setFulfillmentType(mode.id)}
                                  className="relative px-2.5 sm:px-3 py-1.5 rounded-lg text-[11.5px] sm:text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                                  style={{ color: active ? theme.ink : theme.inkSubtle }}
                                >
                                  {active && (
                                    <motion.span
                                      layoutId="shop-fulfillment-slider"
                                      transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                                      className="absolute inset-0 rounded-lg shadow-xs"
                                      style={{ backgroundColor: theme.surface }}
                                    />
                                  )}
                                  <mode.Icon className="relative z-10 w-3.5 h-3.5" style={{ color: active ? theme.accent : 'currentColor' }} />
                                  <span className="relative z-10">{mode.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Nearest Branch Locator Trigger */}
                        <button
                          type="button"
                          onClick={() => setNearestBranchModalOpen(true)}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer transition-opacity hover:opacity-80 min-w-0 max-w-full"
                          style={{ color: theme.ink }}
                        >
                          <Navigation className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                          <span className="max-w-[140px] sm:max-w-[220px] truncate">
                            {catalog.branchName || 'انتخاب نزدیک‌ترین شعبه'}
                          </span>
                          {activeBranchDistanceKm !== null && (
                            <span className="text-[11px] font-normal tabular-nums shrink-0" style={{ color: theme.inkMuted }}>
                              · {toFaDigits(activeBranchDistanceKm)} کیلومتر
                            </span>
                          )}
                          <ChevronDown className="w-3.5 h-3.5 opacity-60 shrink-0" />
                        </button>
                      </div>

                      <div className="flex items-center gap-4 text-[11.5px]" style={{ color: theme.inkMuted }}>
                        {catalog.settings.deliveryFreeAboveRial > 0 && fulfillmentType === 'delivery' && (
                          <span className="hidden lg:inline tabular-nums">
                            ارسال رایگان بالای {formatMoneyFa(catalog.settings.deliveryFreeAboveRial, currencyMode)}
                          </span>
                        )}
                        <PWAInstallButton variant="editorial" compact label="نصب اپلیکیشن" />
                      </div>
                    </motion.div>

                    {!catalog.acceptingOrders && (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
                        <span>{catalog.settings.closedMessageFa}</span>
                      </div>
                    )}
                  </section>

                  {/* 2. Sticky Category & Search Utility Bar with Spring Sliding Indicator */}
                  <section
                    ref={catalogSectionRef}
                    className="sticky top-14 sm:top-16 z-20 w-full backdrop-blur-xl"
                    style={{
                      backgroundColor: theme.canvasFrosted,
                      borderTop: `1px solid ${theme.hairline}`,
                      borderBottom: `1px solid ${theme.hairline}`,
                    }}
                  >
                    <div className="max-w-6xl w-full mx-auto px-3 sm:px-8 flex flex-col md:flex-row md:items-center justify-between gap-2 md:gap-4 min-w-0">
                      <div className="flex items-center gap-4 sm:gap-7 overflow-x-auto no-scrollbar w-full min-w-0 max-w-full">
                        {[
                          { id: 'all', label: `همه (${toFaDigits(catalog.products.length)})` },
                          ...catalog.categories.map((cat) => ({ id: cat.id, label: cat.nameFa })),
                        ].map((tab) => {
                          const active = activeCategoryId === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setActiveCategoryId(tab.id)}
                              className="relative shrink-0 h-[46px] sm:h-[48px] inline-flex items-center text-xs sm:text-[13.5px] whitespace-nowrap cursor-pointer transition-colors"
                              style={{
                                color: active ? theme.ink : theme.inkSubtle,
                                fontWeight: active ? 700 : 400,
                              }}
                            >
                              <span>{tab.label}</span>
                              {active && (
                                <motion.span
                                  layoutId="shop-cat-indicator"
                                  transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                                  className="absolute bottom-0 inset-x-0 h-[2.5px] rounded-full"
                                  style={{ backgroundColor: theme.accent }}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-2.5 sm:gap-3 pb-2.5 md:pb-0 w-full md:w-auto min-w-0 md:shrink-0">
                        <div className="relative flex-1 min-w-0 md:w-56">
                          <Search
                            className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
                            style={{ color: theme.inkSubtle }}
                          />
                          <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="جستجو در محصولات..."
                            className="w-full pr-9 pl-7 py-2 rounded-xl border text-xs focus:outline-none transition-colors"
                            style={{
                              borderColor: theme.hairline,
                              backgroundColor: theme.surface,
                              color: theme.ink,
                            }}
                          />
                          {searchQuery && (
                            <button
                              type="button"
                              onClick={() => setSearchQuery('')}
                              aria-label="پاک کردن جستجو"
                              className="absolute left-2 top-1/2 -translate-y-1/2 opacity-55 hover:opacity-100 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>

                        {/* Minimalist Spring Switch for Available Only */}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={onlyAvailable}
                          onClick={() => setOnlyAvailable((v) => !v)}
                          className="inline-flex items-center gap-2 text-xs cursor-pointer select-none whitespace-nowrap shrink-0"
                        >
                          <span
                            className="w-8 h-[18px] rounded-full p-0.5 flex items-center transition-colors"
                            style={{
                              backgroundColor: onlyAvailable ? theme.accent : theme.surfaceSoft,
                              justifyContent: onlyAvailable ? 'flex-start' : 'flex-end',
                            }}
                          >
                            <motion.span
                              layout
                              transition={{ type: 'spring', stiffness: 520, damping: 32 }}
                              className="w-3.5 h-3.5 rounded-full bg-white shadow-xs"
                            />
                          </span>
                          <span style={{ color: onlyAvailable ? theme.ink : theme.inkMuted }}>
                            فقط موجود
                          </span>
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* 3. Featured Signature Showcase + Full Catalog Grid */}
                  <section className="max-w-6xl w-full mx-auto px-3 sm:px-8 py-6 sm:py-10 space-y-10 sm:space-y-12 pb-24 min-w-0">
                    {featuredProducts.length > 0 && (
                      <div className="space-y-4 sm:space-y-5 min-w-0">
                        <div className="flex items-end justify-between gap-4">
                          <div className="space-y-1 min-w-0">
                            <div className="text-[11px] font-medium" style={{ color: theme.accent }}>
                              تازه از فر گاتان
                            </div>
                            <h2 className="text-xl sm:text-2xl font-bold">منتخب روز گاتان</h2>
                          </div>
                          <div className="hidden sm:flex items-center gap-1.5">
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.9 }}
                              onClick={() =>
                                featuredCarouselRef.current?.scrollBy({ left: 320, behavior: 'smooth' })
                              }
                              aria-label="اسکرول به راست"
                              className="w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer transition-opacity hover:opacity-80"
                              style={{ borderColor: theme.hairline, backgroundColor: theme.surface }}
                            >
                              <ChevronRight className="w-4 h-4" />
                            </motion.button>
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.9 }}
                              onClick={() =>
                                featuredCarouselRef.current?.scrollBy({ left: -320, behavior: 'smooth' })
                              }
                              aria-label="اسکرول به چپ"
                              className="w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer transition-opacity hover:opacity-80"
                              style={{ borderColor: theme.hairline, backgroundColor: theme.surface }}
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </motion.button>
                          </div>
                        </div>
                        <div
                          ref={featuredCarouselRef}
                          className="flex gap-3.5 sm:gap-6 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-3 w-full max-w-full"
                        >
                          {featuredProducts.map((prod, idx) => renderShopCard(prod, idx, true))}
                        </div>
                      </div>
                    )}

                    <div className="space-y-5">
                      {featuredProducts.length > 0 && (
                        <div className="flex items-center gap-4">
                          <h2 className="text-xl sm:text-2xl font-bold">تمام محصولات</h2>
                          <span className="flex-1 h-[1px]" style={{ backgroundColor: theme.hairline }} />
                          <span className="text-xs tabular-nums" style={{ color: theme.inkSubtle }}>
                            {toFaDigits(filteredProducts.length)} محصول
                          </span>
                        </div>
                      )}

                      {filteredProducts.length === 0 ? (
                        <motion.div
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="rounded-[22px] p-12 text-center space-y-3"
                          style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                        >
                          <GatanWheatEmblem className="w-8 h-8 mx-auto opacity-50" color={theme.accent} />
                          <p className="text-sm font-bold">محصولی برای نمایش یافت نشد</p>
                          <p className="text-xs" style={{ color: theme.inkMuted }}>
                            {catalog.products.length === 0
                              ? 'هنوز محصولی با قیمت معتبر از طریق منوی دیجیتال / فروشگاه آنلاین فعال نشده است.'
                              : 'عبارت جستجو یا دسته‌بندی را تغییر دهید.'}
                          </p>
                        </motion.div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-7">
                          {filteredProducts.map((product, idx) => renderShopCard(product, idx, false))}
                        </div>
                      )}
                    </div>

                    <GatanMinimalDivider hairlineColor={theme.hairline} accentColor={theme.accent} />

                    {/* 4. Craftsmanship & Freshness Editorial Section */}
                    <div className="pt-2 space-y-6">
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium" style={{ color: theme.accent }}>
                          استاندارد آشپزخانه و کافه گاتان
                        </div>
                        <h2 className="text-xl sm:text-2xl font-bold [text-wrap:balance]">
                          پخت تازه هر صبح، ارسال دقیق تا درب منزل
                        </h2>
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
                            <div
                              className="aspect-[4/3] rounded-[20px] overflow-hidden"
                              style={{ backgroundColor: theme.surfaceSoft }}
                            >
                              <img
                                src={pillar.image}
                                alt={pillar.titleFa}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.045]"
                              />
                            </div>
                            <div className="space-y-1 px-0.5">
                              <div className="text-[11px] font-medium" style={{ color: theme.accent }}>
                                {pillar.eyebrowFa}
                              </div>
                              <h3 className="text-sm sm:text-[15px] font-bold leading-snug">
                                {pillar.titleFa}
                              </h3>
                              <p className="text-xs leading-[1.75]" style={{ color: theme.inkMuted }}>
                                {pillar.descFa}
                              </p>
                            </div>
                          </motion.div>
                        ))}
                      </div>
                    </div>
                  </section>
                </motion.div>
              ) : null}
            </AnimatePresence>
          )}
        </main>

        {/* ================= QUIET FLOATING ADD-TO-CART CONFIRMATION (DESKTOP) ================= */}
        <AnimatePresence>
          {cartToast && !cartOpen && view === 'shop' && (
            <motion.div
              key={cartToast.text}
              initial={{ opacity: 0, y: 18, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              className="hidden md:flex fixed bottom-6 left-6 z-40 items-center gap-3 p-2.5 pl-4 rounded-2xl shadow-xl text-xs font-medium"
              style={{ backgroundColor: theme.ink, color: theme.buttonText }}
            >
              <img
                src={cartToast.thumbSrc}
                alt=""
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-xl object-cover shrink-0"
              />
              <div className="space-y-0.5">
                <div className="font-semibold">{cartToast.text}</div>
                <div className="text-[11px] opacity-75 tabular-nums">
                  {toFaDigits(cartSummary.itemsCount)} قلم · {formatMoneyFa(cartSummary.subtotalRial, currencyMode)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(true)}
                className="underline underline-offset-4 font-bold cursor-pointer pr-2 whitespace-nowrap"
                style={{ color: '#F0CFA0' }}
              >
                مشاهده سبد
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ================= STICKY MOBILE CART BAR (<= 52px, respects 15% cap) ================= */}
        <AnimatePresence>
          {view === 'shop' && cartSummary.itemsCount > 0 && !cartOpen && (
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="fixed bottom-3.5 inset-x-4 z-30 md:hidden"
            >
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => setCartOpen(true)}
                className="w-full h-[50px] px-4 rounded-2xl shadow-xl flex items-center justify-between text-xs font-bold cursor-pointer"
                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
              >
                <span className="flex items-center gap-2">
                  <span
                    className="w-6 h-6 rounded-lg flex items-center justify-center text-[11px] font-bold"
                    style={{ backgroundColor: theme.accent, color: '#FFFDF9' }}
                  >
                    <AnimatedRollingValue valueKey={cartSummary.itemsCount}>
                      {toFaDigits(cartSummary.itemsCount)}
                    </AnimatedRollingValue>
                  </span>
                  <span>مشاهده سبد خرید</span>
                </span>
                <AnimatedRollingValue valueKey={cartSummary.subtotalRial + cartSummary.packagingFeeRial}>
                  {formatMoneyFa(cartSummary.subtotalRial + cartSummary.packagingFeeRial, currencyMode)}
                </AnimatedRollingValue>
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ================= NATIVE-FEEL PRODUCT DETAIL BOTTOM SHEET / MODAL ================= */}
        <AnimatePresence>
          {detailProduct && (
            <motion.div
              key="shop-detail-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-5"
              style={{ backgroundColor: 'rgba(20, 14, 10, 0.58)', backdropFilter: 'blur(6px)' }}
              onClick={() => setDetailProduct(null)}
            >
              <motion.div
                key="shop-detail-sheet"
                initial={{ opacity: 0, y: 44, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 30, scale: 0.98 }}
                transition={{ type: 'spring', stiffness: 380, damping: 34 }}
                className="w-full sm:max-w-lg rounded-t-[28px] sm:rounded-[24px] max-h-[92vh] flex flex-col overflow-hidden"
                style={{
                  backgroundColor: theme.canvas,
                  color: theme.ink,
                  boxShadow: '0 28px 72px -20px rgba(15, 10, 6, 0.5)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex-1 overflow-y-auto">
                  <div className="relative">
                    {/* Mobile grab indicator overlay */}
                    <div className="sm:hidden absolute top-2.5 inset-x-0 z-10 flex justify-center pointer-events-none">
                      <span className="w-10 h-1 rounded-full bg-white/75" aria-hidden="true" />
                    </div>
                    {renderProductVisual(detailProduct, 'aspect-[16/10]')}
                    <button
                      type="button"
                      onClick={() => setDetailProduct(null)}
                      aria-label="بستن"
                      className="absolute top-4 left-4 w-9 h-9 rounded-full flex items-center justify-center cursor-pointer backdrop-blur-md transition-transform active:scale-95"
                      style={{ backgroundColor: 'rgba(24, 16, 11, 0.62)', color: '#FAF6F0' }}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="p-5 sm:p-6 space-y-4">
                    <div>
                      {categoryNameMap.get(detailProduct.categoryId) && (
                        <div className="text-[11px] font-medium mb-1" style={{ color: theme.accent }}>
                          {categoryNameMap.get(detailProduct.categoryId)}
                        </div>
                      )}
                      <h2 className="text-lg sm:text-xl font-bold [text-wrap:balance]">
                        {detailProduct.nameFa}
                      </h2>
                      <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5">
                        <div className="text-sm sm:text-base font-bold tabular-nums" style={{ color: theme.accent }}>
                          {detailSelection?.hasSaleTypes ? 'قیمت پایه: ' : ''}
                          {formatMoneyFa(detailProduct.priceRial, currencyMode)} / {detailProduct.unit}
                        </div>
                        {detailProduct.trackInventory && detailSelection?.remainingBaseAfterCart !== null && detailSelection && (
                          <span className="text-[11px] font-medium tabular-nums" style={{ color: theme.inkSubtle }}>
                            موجودی قابل سفارش: {formatBaseQtyFa(detailSelection.remainingBaseAfterCart, detailProduct.unit)}
                          </span>
                        )}
                      </div>
                      {!detailSelection?.hasSaleTypes && (detailProduct.packagingFeeRial || 0) > 0 && (
                        <div className="text-[11px] font-medium mt-0.5" style={{ color: theme.inkMuted }}>
                          + {formatMoneyFa(detailProduct.packagingFeeRial || 0, currencyMode)} هزینه بسته‌بندی ارسال (به ازای هر {detailProduct.unit})
                        </div>
                      )}
                      {detailProduct.descriptionFa && (
                        <p className="text-xs sm:text-[13px] mt-2 leading-relaxed" style={{ color: theme.inkMuted }}>
                          {detailProduct.descriptionFa}
                        </p>
                      )}
                    </div>

                    {(detailProduct.allergens.length > 0 || detailProduct.dietaryLabels.length > 0) && (
                      <div
                        className="text-[11.5px] space-y-1.5 pt-3"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        {detailProduct.dietaryLabels.length > 0 && (
                          <div>
                            <span style={{ color: theme.inkSubtle }}>ویژگی‌ها: </span>
                            <span className="font-medium" style={{ color: theme.accent }}>
                              {detailProduct.dietaryLabels
                                .map((id) => DIETARY_OPTIONS.find((d) => d.id === id)?.labelFa || id)
                                .join(' · ')}
                            </span>
                          </div>
                        )}
                        {detailProduct.allergens.length > 0 && (
                          <div style={{ color: theme.inkMuted }}>
                            <span style={{ color: theme.inkSubtle }}>مواد حساسیت‌زا: </span>
                            {detailProduct.allergens
                              .map((id) => ALLERGEN_OPTIONS.find((a) => a.id === id)?.labelFa || id)
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Step 1: Sale Types Selection */}
                    {detailSelection?.hasSaleTypes && (
                      <div
                        className="space-y-2.5 pt-3"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold">
                            انتخاب نوع فروش <span className="text-rose-600">*</span>
                          </span>
                          <span className="text-[10.5px]" style={{ color: theme.inkSubtle }}>
                            محاسبه خودکار از قیمت پایه
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {detailSelection.activeSaleTypes.map((st) => {
                            const active = detailSelection.saleType?.id === st.id;
                            const stBasePrice = Math.round(detailProduct.priceRial * st.baseEquivalentQty);
                            const outOfStock =
                              detailProduct.trackInventory &&
                              detailSelection.remainingBaseAfterCart !== null &&
                              st.baseEquivalentQty > detailSelection.remainingBaseAfterCart + 1e-6;
                            return (
                              <motion.button
                                key={st.id}
                                type="button"
                                disabled={outOfStock}
                                whileTap={outOfStock ? undefined : { scale: 0.97 }}
                                onClick={() => handleSelectDetailSaleType(st)}
                                className="p-3 rounded-xl border text-right text-xs cursor-pointer transition-colors flex items-start justify-between gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
                                style={{
                                  borderColor: active ? theme.accent : theme.hairline,
                                  backgroundColor: active ? theme.accentSoft : theme.surface,
                                }}
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="font-bold truncate">{st.title}</div>
                                  <div className="text-[11px] font-semibold tabular-nums" style={{ color: theme.accent }}>
                                    {formatMoneyFa(stBasePrice, currencyMode)}
                                  </div>
                                  <div className="text-[10px]" style={{ color: theme.inkSubtle }}>
                                    {outOfStock
                                      ? 'موجودی ناکافی'
                                      : `معادل ${formatBaseQtyFa(st.baseEquivalentQty, detailProduct.unit)}`}
                                  </div>
                                </div>
                                <AnimatePresence>
                                  {active && (
                                    <motion.span
                                      initial={{ scale: 0, opacity: 0 }}
                                      animate={{ scale: 1, opacity: 1 }}
                                      exit={{ scale: 0, opacity: 0 }}
                                      transition={{ type: 'spring', stiffness: 520, damping: 28 }}
                                      className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                                      style={{ backgroundColor: theme.accent, color: '#FFFDF9' }}
                                    >
                                      <Check className="w-2.5 h-2.5" />
                                    </motion.span>
                                  )}
                                </AnimatePresence>
                              </motion.button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Step 2: Allowed Packaging Options for Selected Sale Type */}
                    {detailSelection?.saleType && detailSelection.activePkgs.length > 0 && (
                      <div
                        className="space-y-2.5 pt-3"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold flex items-center gap-1.5">
                            <Package className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                            <span>بسته‌بندی</span>
                            {detailSelection.activePkgs.length > 1 && <span className="text-rose-600">*</span>}
                          </span>
                          {detailSelection.activePkgs.length === 1 && (
                            <span className="text-[10.5px]" style={{ color: theme.inkSubtle }}>
                              انتخاب خودکار
                            </span>
                          )}
                        </div>

                        {detailSelection.activePkgs.length === 1 ? (
                          <div
                            className="p-3 rounded-xl border flex items-center justify-between gap-2 text-xs"
                            style={{
                              borderColor: theme.accent,
                              backgroundColor: theme.accentSoft,
                            }}
                          >
                            <div className="min-w-0">
                              <div className="font-bold">{detailSelection.activePkgs[0].title}</div>
                              {detailSelection.activePkgs[0].capacityValue ? (
                                <div className="text-[10.5px]" style={{ color: theme.inkMuted }}>
                                  ظرفیت تا {toFaDigits(detailSelection.activePkgs[0].capacityValue)}{' '}
                                  {detailSelection.activePkgs[0].capacityUnit || detailProduct.unit}
                                </div>
                              ) : null}
                            </div>
                            <span className="font-bold tabular-nums shrink-0" style={{ color: theme.accent }}>
                              {detailSelection.activePkgs[0].feeRial > 0
                                ? `+ ${formatMoneyFa(detailSelection.activePkgs[0].feeRial, currencyMode)}`
                                : 'رایگان'}
                            </span>
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-2">
                            {detailSelection.activePkgs.map((pkg) => {
                              const active = detailSelection.packagingOption?.id === pkg.id;
                              return (
                                <motion.button
                                  key={pkg.id}
                                  type="button"
                                  whileTap={{ scale: 0.97 }}
                                  onClick={() => setDetailPackagingId(pkg.id)}
                                  className="p-3 rounded-xl border text-right text-xs cursor-pointer transition-colors flex items-start justify-between gap-2"
                                  style={{
                                    borderColor: active ? theme.accent : theme.hairline,
                                    backgroundColor: active ? theme.accentSoft : theme.surface,
                                  }}
                                >
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="font-bold truncate">{pkg.title}</div>
                                    <div
                                      className="text-[11px] font-medium tabular-nums"
                                      style={{ color: pkg.feeRial > 0 ? theme.accent : theme.inkMuted }}
                                    >
                                      {pkg.feeRial > 0
                                        ? `+ ${formatMoneyFa(pkg.feeRial, currencyMode)}`
                                        : 'رایگان'}
                                    </div>
                                    {pkg.capacityValue ? (
                                      <div className="text-[10px]" style={{ color: theme.inkSubtle }}>
                                        ظرفیت تا {toFaDigits(pkg.capacityValue)}{' '}
                                        {pkg.capacityUnit || detailProduct.unit}
                                      </div>
                                    ) : null}
                                  </div>
                                  <AnimatePresence>
                                    {active && (
                                      <motion.span
                                        initial={{ scale: 0, opacity: 0 }}
                                        animate={{ scale: 1, opacity: 1 }}
                                        exit={{ scale: 0, opacity: 0 }}
                                        transition={{ type: 'spring', stiffness: 520, damping: 28 }}
                                        className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                                        style={{ backgroundColor: theme.accent, color: '#FFFDF9' }}
                                      >
                                        <Check className="w-2.5 h-2.5" />
                                      </motion.span>
                                    )}
                                  </AnimatePresence>
                                </motion.button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {detailProduct.options.map((grp) => (
                      <div
                        key={grp.id}
                        className="space-y-2.5 pt-3"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <div className="text-xs font-bold">
                          {grp.title} {grp.required && <span className="text-rose-600">*</span>}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {grp.choices.map((ch) => {
                            const active = detailOptions[grp.id] === ch.id;
                            return (
                              <motion.button
                                key={ch.id}
                                type="button"
                                whileTap={{ scale: 0.97 }}
                                onClick={() => setDetailOptions((prev) => ({ ...prev, [grp.id]: ch.id }))}
                                className="p-3 rounded-xl border text-right text-xs cursor-pointer transition-colors flex items-start justify-between gap-2"
                                style={{
                                  borderColor: active ? theme.accent : theme.hairline,
                                  backgroundColor: active ? theme.accentSoft : theme.surface,
                                  fontWeight: active ? 700 : 500,
                                }}
                              >
                                <div className="min-w-0">
                                  <div className="truncate">{ch.label}</div>
                                  {ch.priceDeltaRial > 0 && (
                                    <div className="text-[10.5px] mt-0.5 tabular-nums" style={{ color: theme.inkMuted }}>
                                      + {formatMoneyFa(ch.priceDeltaRial, currencyMode)}
                                    </div>
                                  )}
                                </div>
                                <AnimatePresence>
                                  {active && (
                                    <motion.span
                                      initial={{ scale: 0, opacity: 0 }}
                                      animate={{ scale: 1, opacity: 1 }}
                                      exit={{ scale: 0, opacity: 0 }}
                                      transition={{ type: 'spring', stiffness: 520, damping: 28 }}
                                      className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                                      style={{ backgroundColor: theme.accent, color: '#FFFDF9' }}
                                    >
                                      <Check className="w-2.5 h-2.5" />
                                    </motion.span>
                                  )}
                                </AnimatePresence>
                              </motion.button>
                            );
                          })}
                        </div>
                      </div>
                    ))}

                    {/* Transparent Price Breakdown */}
                    {detailSelection && (detailSelection.hasSaleTypes || detailSelection.pricing.packagingFeeRial > 0 || detailSelection.pricing.optionsDeltaRial > 0) && (
                      <div
                        className="p-3.5 rounded-2xl space-y-1.5 text-xs"
                        style={{ backgroundColor: theme.surface, border: `1px solid ${theme.hairline}` }}
                      >
                        <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                          <span>
                            قیمت پایه ({detailSelection.saleType?.title || detailProduct.unit}) × {toFaDigits(detailQty)}
                          </span>
                          <span className="tabular-nums font-medium">
                            {formatMoneyFa(detailSelection.pricing.saleTypeBasePriceRial * detailQty, currencyMode)}
                          </span>
                        </div>
                        {detailSelection.pricing.optionsDeltaRial > 0 && (
                          <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                            <span>افزودنی‌ها × {toFaDigits(detailQty)}</span>
                            <span className="tabular-nums font-medium">
                              + {formatMoneyFa(detailSelection.pricing.optionsDeltaRial * detailQty, currencyMode)}
                            </span>
                          </div>
                        )}
                        {(detailSelection.packagingOption || detailSelection.pricing.packagingFeeRial > 0) && (
                          <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                            <span>
                              هزینه بسته‌بندی
                              {detailSelection.packagingOption ? ` (${detailSelection.packagingOption.title})` : ''}
                              {detailQty > 1 ? ` × ${toFaDigits(detailQty)}` : ''}
                            </span>
                            <span className="tabular-nums font-medium">
                              {detailSelection.pricing.packagingTotalRial > 0
                                ? `+ ${formatMoneyFa(detailSelection.pricing.packagingTotalRial, currencyMode)}`
                                : 'رایگان'}
                            </span>
                          </div>
                        )}
                        <div
                          className="flex items-center justify-between pt-1.5 font-bold"
                          style={{ borderTop: `1px solid ${theme.hairline}` }}
                        >
                          <span className="flex flex-col">
                            <span>جمع این ردیف</span>
                            {detailSelection.hasSaleTypes && (
                              <span className="text-[10px] font-normal" style={{ color: theme.inkSubtle }}>
                                معادل {formatBaseQtyFa(detailSelection.pricing.baseEquivalentTotal, detailProduct.unit)}
                              </span>
                            )}
                          </span>
                          <span className="tabular-nums text-sm" style={{ color: theme.accent }}>
                            {formatMoneyFa(detailSelection.pricing.lineTotalRial, currencyMode)}
                          </span>
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium mb-1.5">یادداشت این محصول (اختیاری)</label>
                      <input
                        type="text"
                        value={detailNote}
                        onChange={(e) => setDetailNote(e.target.value)}
                        placeholder="مثلاً نوشته روی کیک یا درخواست بسته‌بندی..."
                        className="w-full px-3.5 py-2.5 rounded-xl border text-xs focus:outline-none"
                        style={{ borderColor: theme.hairline, backgroundColor: theme.surface, color: theme.ink }}
                      />
                    </div>
                  </div>
                </div>

                {/* Contiguous Sticky Purchase Footer */}
                <div
                  className="p-4 sm:px-6 flex items-center gap-3 shrink-0"
                  style={{
                    backgroundColor: theme.surface,
                    borderTop: `1px solid ${theme.hairline}`,
                  }}
                >
                  <div
                    className="flex items-center gap-1.5 border rounded-xl p-1 shrink-0"
                    style={{ borderColor: theme.hairline, backgroundColor: theme.canvas }}
                  >
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.86 }}
                      disabled={!detailSelection || detailQty >= Math.max(1, detailSelection.maxQtyAllowed)}
                      onClick={() =>
                        setDetailQty((q) =>
                          Math.min(Math.max(1, detailSelection?.maxQtyAllowed || detailProduct.maxPerOrder), q + 1)
                        )
                      }
                      className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                      aria-label="افزایش تعداد"
                    >
                      <Plus className="w-4 h-4" />
                    </motion.button>
                    <AnimatedRollingValue
                      valueKey={detailQty}
                      className="text-sm font-bold min-w-[26px] justify-center"
                    >
                      {toFaDigits(detailQty)}
                    </AnimatedRollingValue>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.86 }}
                      onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                      className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer"
                      aria-label="کاهش تعداد"
                    >
                      <Minus className="w-4 h-4" />
                    </motion.button>
                  </div>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    disabled={!detailProduct.isAvailable || !detailSelection || detailSelection.maxQtyAllowed <= 0}
                    onClick={() => {
                      const selectedOptionIds = (Object.entries(detailOptions) as Array<[string, string]>)
                        .filter(([, choiceId]) => Boolean(choiceId))
                        .map(([groupId, choiceId]) => ({ groupId, choiceId }));
                      addToCart(
                        detailProduct,
                        detailQty,
                        selectedOptionIds,
                        detailNote,
                        detailSelection?.saleType?.id,
                        detailSelection?.packagingOption?.id
                      );
                      setDetailProduct(null);
                    }}
                    className="flex-1 py-3.5 px-4 rounded-xl text-xs sm:text-sm font-bold cursor-pointer disabled:opacity-50 flex items-center justify-between gap-2"
                    style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                  >
                    <span>
                      {detailSelection && detailSelection.maxQtyAllowed <= 0
                        ? 'موجودی ناکافی'
                        : 'افزودن به سبد'}
                    </span>
                    <AnimatedRollingValue
                      valueKey={detailSelection?.pricing.lineTotalRial || 0}
                      className="text-xs sm:text-[13px] opacity-95"
                    >
                      {formatMoneyFa(detailSelection?.pricing.lineTotalRial || 0, currencyMode)}
                    </AnimatedRollingValue>
                  </motion.button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ================= SPRING SLIDE-OVER CART DRAWER ================= */}
        <AnimatePresence>
          {cartOpen && (
            <motion.div
              key="cart-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22 }}
              className="fixed inset-0 z-50 flex justify-end"
              style={{ backgroundColor: 'rgba(20, 14, 10, 0.54)', backdropFilter: 'blur(5px)' }}
              onClick={() => setCartOpen(false)}
            >
              <motion.div
                key="cart-drawer"
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ type: 'spring', stiffness: 370, damping: 36 }}
                className="w-full max-w-md h-full flex flex-col shadow-2xl"
                style={{ backgroundColor: theme.canvas, color: theme.ink }}
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  className="px-5 py-4 flex items-center justify-between"
                  style={{ borderBottom: `1px solid ${theme.hairline}` }}
                >
                  <div className="flex items-center gap-2 font-bold text-sm">
                    <ShoppingBag className="w-4 h-4" style={{ color: theme.accent }} />
                    <span>سبد خرید شما</span>
                    <span className="text-xs font-medium" style={{ color: theme.inkSubtle }}>
                      ({toFaDigits(cartSummary.itemsCount)} قلم)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCartOpen(false)}
                    aria-label="بستن سبد خرید"
                    className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer transition-opacity hover:opacity-70"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Compositor-Only (scaleX) Free Delivery Progress Indicator */}
                {cart.length > 0 && cartSummary.freeThresholdRial > 0 && (
                  <div
                    className="px-5 py-3 text-[11.5px] space-y-2"
                    style={{ backgroundColor: theme.surface, borderBottom: `1px solid ${theme.hairline}` }}
                  >
                    <div className="flex items-center justify-between">
                      {cartSummary.remainingForFreeDelivery > 0 ? (
                        <span style={{ color: theme.inkMuted }}>
                          تا ارسال رایگان:{' '}
                          <strong className="tabular-nums" style={{ color: theme.ink }}>
                            {formatMoneyFa(cartSummary.remainingForFreeDelivery, currencyMode)}
                          </strong>
                        </span>
                      ) : (
                        <span className="font-bold text-emerald-700 inline-flex items-center gap-1.5">
                          <Check className="w-3.5 h-3.5" />
                          <span>ارسال سفارش شما رایگان شد</span>
                        </span>
                      )}
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: theme.surfaceSoft }}>
                      <motion.div
                        className="h-full w-full rounded-full origin-right"
                        style={{
                          backgroundColor:
                            cartSummary.remainingForFreeDelivery === 0 ? '#15803d' : theme.accent,
                        }}
                        initial={false}
                        animate={{
                          scaleX: Math.min(1, cartSummary.subtotalRial / cartSummary.freeThresholdRial),
                        }}
                        transition={{ duration: 0.35, ease: EASE_EDITORIAL }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-5 space-y-3">
                  {cart.length === 0 ? (
                    <div className="py-20 text-center space-y-3">
                      <GatanWheatEmblem className="w-10 h-10 mx-auto opacity-45" color={theme.accent} />
                      <p className="text-sm font-medium" style={{ color: theme.inkMuted }}>
                        سبد خرید شما خالی است
                      </p>
                      <button
                        type="button"
                        onClick={() => setCartOpen(false)}
                        className="px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
                        style={{ borderColor: theme.hairline, backgroundColor: theme.surface }}
                      >
                        بازگشت به منو
                      </button>
                    </div>
                  ) : (
                    <AnimatePresence initial={false}>
                      {cart.map((c) => {
                        const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
                        const lineBase = (c.saleTypeBasePriceRial + optDelta) * c.quantity;
                        const linePkg = (c.packagingFeeRial || 0) * c.quantity;
                        const lineTotal = lineBase + linePkg;
                        const otherBase = getCartBaseQtyForProduct(cart, c.product.id, c.key);
                        const maxQty = getMaxQtyAllowedForProduct(
                          c.product,
                          c.baseEquivalentPerUnit || 1,
                          otherBase
                        );
                        return (
                          <motion.div
                            key={c.key}
                            layout
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, x: 24, scale: 0.96 }}
                            transition={{ duration: 0.22, ease: EASE_EDITORIAL }}
                            className="p-3 rounded-2xl flex items-center gap-3"
                            style={{ backgroundColor: theme.surface, boxShadow: theme.cardShadow }}
                          >
                            <img
                              src={resolveProductThumbSrc(c.product)}
                              alt={c.product.nameFa}
                              referrerPolicy="no-referrer"
                              className="w-14 h-14 rounded-xl object-cover shrink-0"
                              style={{ backgroundColor: theme.surfaceSoft }}
                            />
                            <div className="flex-1 min-w-0 space-y-0.5">
                              <div className="text-xs font-bold truncate">{c.product.nameFa}</div>
                              {(c.saleTypeTitle || c.packagingTitle) && (
                                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                  {c.saleTypeTitle && (
                                    <span
                                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold"
                                      style={{ backgroundColor: theme.accentSoft, color: theme.accent }}
                                    >
                                      {c.saleTypeTitle}
                                    </span>
                                  )}
                                  {c.packagingTitle && (
                                    <span
                                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border"
                                      style={{
                                        borderColor: theme.hairline,
                                        backgroundColor: theme.canvas,
                                        color: theme.inkMuted,
                                      }}
                                    >
                                      {c.packagingTitle}
                                      {linePkg > 0 ? ` (+${formatMoneyFa(linePkg, currencyMode)})` : ''}
                                    </span>
                                  )}
                                </div>
                              )}
                              {c.selectedOptionLabels.length > 0 && (
                                <div className="text-[11px] truncate" style={{ color: theme.inkMuted }}>
                                  {c.selectedOptionLabels.map((o) => o.choiceLabel).join(' · ')}
                                </div>
                              )}
                              {c.itemNote && (
                                <div className="text-[11px] truncate" style={{ color: theme.accent }}>
                                  یادداشت: {c.itemNote}
                                </div>
                              )}
                              <div className="flex flex-wrap items-baseline gap-x-2 pt-1">
                                <span className="text-xs font-bold">
                                  <AnimatedRollingValue valueKey={lineTotal}>
                                    {formatMoneyFa(lineTotal, currencyMode)}
                                  </AnimatedRollingValue>
                                </span>
                                {linePkg > 0 && (
                                  <span className="text-[10px] tabular-nums" style={{ color: theme.inkSubtle }}>
                                    (پایه {formatMoneyFa(lineBase, currencyMode)})
                                  </span>
                                )}
                              </div>
                            </div>

                            <div
                              className="flex items-center gap-1 border rounded-xl p-1 shrink-0"
                              style={{ borderColor: theme.hairline, backgroundColor: theme.canvas }}
                            >
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.85 }}
                                disabled={c.quantity >= maxQty}
                                onClick={() => updateCartQty(c.key, 1)}
                                aria-label="افزایش"
                                className="w-6 h-6 rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-40"
                                style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                              >
                                <Plus className="w-3 h-3" />
                              </motion.button>
                              <AnimatedRollingValue
                                valueKey={c.quantity}
                                className="text-xs font-bold min-w-[20px] justify-center"
                              >
                                {toFaDigits(c.quantity)}
                              </AnimatedRollingValue>
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.85 }}
                                onClick={() => updateCartQty(c.key, -1)}
                                aria-label={c.quantity === 1 ? 'حذف' : 'کاهش'}
                                className="w-6 h-6 rounded-lg flex items-center justify-center cursor-pointer"
                              >
                                {c.quantity === 1 ? (
                                  <Trash2 className="w-3 h-3 opacity-75" />
                                ) : (
                                  <Minus className="w-3 h-3" />
                                )}
                              </motion.button>
                            </div>
                          </motion.div>
                        );
                      })}
                    </AnimatePresence>
                  )}
                </div>

                {cart.length > 0 && (
                  <div
                    className="p-5 space-y-3"
                    style={{ backgroundColor: theme.surface, borderTop: `1px solid ${theme.hairline}` }}
                  >
                    <div className="space-y-1.5 text-xs">
                      <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                        <span>جمع پایه اقلام</span>
                        <span className="tabular-nums">
                          {formatMoneyFa(cartSummary.subtotalRial, currencyMode)}
                        </span>
                      </div>
                      {cartSummary.packagingFeeRial > 0 && (
                        <div className="flex justify-between" style={{ color: theme.inkMuted }}>
                          <span>هزینه بسته‌بندی</span>
                          <span className="tabular-nums">
                            {formatMoneyFa(cartSummary.packagingFeeRial, currencyMode)}
                          </span>
                        </div>
                      )}
                      <div
                        className="flex justify-between text-sm font-bold pt-1.5"
                        style={{ borderTop: `1px solid ${theme.hairline}` }}
                      >
                        <span>جمع سبد (بدون ارسال)</span>
                        <AnimatedRollingValue valueKey={cartSummary.subtotalRial + cartSummary.packagingFeeRial}>
                          {formatMoneyFa(cartSummary.subtotalRial + cartSummary.packagingFeeRial, currencyMode)}
                        </AnimatedRollingValue>
                      </div>
                    </div>
                    {catalog && !catalog.acceptingOrders && (
                      <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-relaxed">
                        {catalog.settings.closedMessageFa || 'سفارش‌گیری آنلاین این شعبه در حال حاضر غیرفعال است.'}
                      </div>
                    )}
                    {catalog && catalog.settings.minOrderRial > 0 && cartSummary.subtotalRial < catalog.settings.minOrderRial && (
                      <p className="text-[11px] text-amber-800">
                        حداقل مبلغ سفارش {formatMoneyFa(catalog.settings.minOrderRial, currencyMode)} است.
                      </p>
                    )}
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.985 }}
                      disabled={!catalog?.acceptingOrders}
                      onClick={handleProceedToCheckout}
                      className="w-full py-3.5 rounded-xl text-sm font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      style={{ backgroundColor: theme.ink, color: theme.buttonText }}
                    >
                      {catalog && !catalog.acceptingOrders
                        ? 'سفارش‌گیری در حال حاضر بسته است'
                        : catalog?.settings.requireCustomerLogin !== false && !customer
                        ? 'تأیید پیامکی و تکمیل سفارش'
                        : 'ادامه و تکمیل سفارش'}
                    </motion.button>
                  </div>
                )}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ================= QUIET EDITORIAL FOOTER ================= */}
        <footer className="relative z-10 py-8 text-xs" style={{ borderTop: `1px solid ${theme.hairline}`, color: theme.inkMuted }}>
          <div className="max-w-6xl mx-auto px-4 sm:px-8 space-y-4">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="space-y-1 text-center sm:text-right">
                <div className="font-semibold" style={{ color: theme.ink }}>
                  {catalog?.appearance.cafeNameFa || 'کافه نان و شیرینی گاتان شیراز'}
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: theme.inkMuted }}>
                  نان و شیرینی گاتان شیراز؛ خرید نان تازه در شیراز و سفارش آنلاین شیرینی در شیراز با پخت روزانه.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-4">
                {catalog?.appearance.phoneDisplay && (
                  <a
                    href={`tel:${catalog.appearance.phoneDisplay.replace(/[^+\d]/g, '')}`}
                    className="inline-flex items-center gap-1 hover:underline underline-offset-4"
                    dir="ltr"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    {catalog.appearance.phoneDisplay}
                  </a>
                )}
                <a
                  href={selectedBranch ? `/menu/${encodeURIComponent(selectedBranch)}` : '/menu'}
                  className="hover:underline underline-offset-4"
                >
                  منوی دیجیتال کافه گاتان
                </a>
                <button
                  type="button"
                  onClick={() => navigateTo('track')}
                  className="hover:underline underline-offset-4 cursor-pointer"
                >
                  پیگیری سفارش
                </button>
                <a
                  href="/erp"
                  rel="nofollow"
                  className="hover:underline underline-offset-4 opacity-75 hover:opacity-100"
                >
                  ورود کارکنان
                </a>
                <PWAInstallButton variant="editorial" compact label="نصب اپلیکیشن" />
              </div>
            </div>
          </div>
        </footer>

        {/* ================= CUSTOMER SMS OTP LOGIN & ACCOUNT MODAL ================= */}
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

        {/* ================= NEAREST BRANCH LOCATOR MODAL ================= */}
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
