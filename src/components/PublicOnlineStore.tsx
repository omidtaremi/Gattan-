/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Public Online Storefront (/shop, /shop/:branchSlug) & Live Order Tracker (/shop/track)
 * Warm artisan editorial retail experience matching Gatan's visual identity (#F8F3EB / #362419 / #B8814D),
 * mobile-first checkout, zero pill clutter, and real server-validated pricing & inventory.
 */

import React, { useEffect, useMemo, useState, useCallback } from 'react';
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
  Package,
  Phone,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import defaultCafeCover from '../assets/images/gatan_cafe_menu_cover_1795330536825.jpg';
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
  isValidIranianMobile,
  normalizeIranianMobile,
  type FulfillmentType,
  type OnlineOrderRecord,
  type OnlinePaymentMethod,
  type PublicShopCatalogPayload,
  type PublicShopProduct,
} from '../shared/onlineStore';
import {
  fetchPublicShopCatalog,
  submitPublicOnlineOrder,
  trackPublicOrderApi,
} from '../services/onlineStoreService';
import { fetchPublicBranches } from '../services/postgresSyncService';
import { getLocalBranches, loadDatabaseAsync } from '../db';
import { DEFAULT_BRANCH_ID } from '../shared/branches';

interface CartEntry {
  key: string;
  product: PublicShopProduct;
  quantity: number;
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

function buildCartKey(
  productId: string,
  options: Array<{ groupId: string; choiceId: string }>,
  note: string
): string {
  const optSig = [...options]
    .sort((a, b) => a.groupId.localeCompare(b.groupId))
    .map((o) => `${o.groupId}=${o.choiceId}`)
    .join('&');
  return `${productId}::${optSig}::${note.trim()}`;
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

  // Modals & Drawers
  const [detailProduct, setDetailProduct] = useState<PublicShopProduct | null>(null);
  const [detailOptions, setDetailOptions] = useState<Record<string, string>>({});
  const [detailNote, setDetailNote] = useState('');
  const [detailQty, setDetailQty] = useState(1);
  const [cartOpen, setCartOpen] = useState(false);

  // Cart & Checkout State
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [fulfillmentType, setFulfillmentType] = useState<FulfillmentType>('delivery');
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [deliveryZoneId, setDeliveryZoneId] = useState('');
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

  // Order Confirmation State
  const [confirmedResult, setConfirmedResult] = useState<{
    order: OnlineOrderRecord;
    trackingToken: string;
    trackingUrl: string;
    paymentError?: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Tracking State
  const [trackCode, setTrackCode] = useState('');
  const [trackToken, setTrackToken] = useState('');
  const [trackMobileLast4, setTrackMobileLast4] = useState('');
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

  // Load branches list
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
    return () => {
      active = false;
    };
  }, []);

  // Parse URL params for /shop/track
  useEffect(() => {
    const params = new URLSearchParams(searchStr || (typeof window !== 'undefined' ? window.location.search : ''));
    const code = (params.get('code') || '').trim();
    const token = (params.get('token') || '').trim();
    const payStatus = params.get('payment');
    const payMsg = params.get('msg') || '';
    const payRef = params.get('ref') || '';

    if (payStatus === 'success' || payStatus === 'failed') {
      setTrackPaymentBanner({
        status: payStatus,
        message: payMsg || (payStatus === 'success' ? 'پرداخت با موفقیت تأیید شد.' : 'پرداخت تکمیل نشد.'),
        ref: payRef || undefined,
      });
    }

    if (code) {
      setTrackCode(code);
      if (token) setTrackToken(token);
      if (initialView === 'track' && (token || code)) {
        setView('track');
        if (token) {
          setTrackLoading(true);
          trackPublicOrderApi({ code, token, branch: selectedBranch || undefined })
            .then((res) => {
              setTrackedOrder(res.order);
              setTrackError(null);
            })
            .catch((e: any) => setTrackError(e?.message || 'سفارش یافت نشد.'))
            .finally(() => setTrackLoading(false));
        }
      }
    }
  }, [initialView, searchStr, selectedBranch]);

  // Load Shop Catalog (with local browser DB fallback ONLY in non-PG dev preview)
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
          const menuPayload = buildPublicDigitalMenuPayload(erpData);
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
            categories: menuPayload.categories.map((c) => ({
              id: c.id,
              nameFa: c.nameFa,
              nameEn: c.nameEn,
              descriptionFa: c.descriptionFa,
              productCount: localProducts.filter((p) => p.categoryId === c.id).length,
            })).filter((c) => c.productCount > 0),
            products: localProducts,
          };
        } catch {
          // ignore local DB errors
        }
      }

      setCatalog(finalCatalog);

      // Set sensible checkout defaults from server settings
      const s = finalCatalog.settings;
      if (!s.allowDelivery && s.allowPickup) setFulfillmentType('pickup');
      const activeZone = s.deliveryZones.find((z) => z.isActive);
      if (activeZone) setDeliveryZoneId((prev) => prev || activeZone.id);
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
        hydrated.push({
          key: buildCartKey(prod.id, s.selectedOptionIds || [], s.itemNote || ''),
          product: prod,
          quantity: Math.max(1, Math.min(prod.maxPerOrder, Number(s.quantity || 1))),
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
        selectedOptionIds: c.selectedOptionIds,
        itemNote: c.itemNote,
      }));
      localStorage.setItem(`${CART_STORAGE_KEY}_${catalog.branchId}`, JSON.stringify(compact));
    } catch {
      // ignore storage quota
    }
  }, [cart, catalog?.branchId]);

  const currencyMode = catalog?.settings.currencyMode || 'toman';

  const openProductDetail = (product: PublicShopProduct) => {
    const initialOpts: Record<string, string> = {};
    for (const grp of product.options) {
      if (grp.required && grp.choices[0]) {
        initialOpts[grp.id] = grp.choices[0].id;
      }
    }
    setDetailOptions(initialOpts);
    setDetailNote('');
    setDetailQty(1);
    setDetailProduct(product);
  };

  const addToCart = (
    product: PublicShopProduct,
    qty = 1,
    selectedOptionIds: Array<{ groupId: string; choiceId: string }> = [],
    itemNote = ''
  ) => {
    if (!product.isAvailable) return;
    const labels: CartEntry['selectedOptionLabels'] = [];
    for (const sel of selectedOptionIds) {
      const grp = product.options.find((g) => g.id === sel.groupId);
      const ch = grp?.choices.find((c) => c.id === sel.choiceId);
      if (grp && ch) {
        labels.push({
          groupTitle: grp.title,
          choiceLabel: ch.label,
          priceDeltaRial: ch.priceDeltaRial,
        });
      }
    }
    const key = buildCartKey(product.id, selectedOptionIds, itemNote);
    setCart((prev) => {
      const existing = prev.find((e) => e.key === key);
      const maxAllowed =
        product.trackInventory && product.remainingQty !== null
          ? Math.min(product.maxPerOrder, product.remainingQty)
          : product.maxPerOrder;
      if (existing) {
        return prev.map((e) =>
          e.key === key ? { ...e, quantity: Math.min(maxAllowed, e.quantity + qty) } : e
        );
      }
      return [
        ...prev,
        {
          key,
          product,
          quantity: Math.min(maxAllowed, Math.max(1, qty)),
          selectedOptionIds,
          selectedOptionLabels: labels,
          itemNote,
        },
      ];
    });
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((e) => {
          if (e.key !== key) return e;
          const maxAllowed =
            e.product.trackInventory && e.product.remainingQty !== null
              ? Math.min(e.product.maxPerOrder, e.product.remainingQty)
              : e.product.maxPerOrder;
          const next = Math.min(maxAllowed, e.quantity + delta);
          return next <= 0 ? null : { ...e, quantity: next };
        })
        .filter(Boolean) as CartEntry[]
    );
  };

  const getProductCartCount = (productId: string) =>
    cart.filter((c) => c.product.id === productId).reduce((s, c) => s + c.quantity, 0);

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

  const cartSummary = useMemo(() => {
    let itemsCount = 0;
    let subtotalRial = 0;
    for (const c of cart) {
      itemsCount += c.quantity;
      const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
      subtotalRial += (c.product.priceRial + optDelta) * c.quantity;
    }

    const zones = catalog?.settings.deliveryZones.filter((z) => z.isActive) || [];
    const selectedZone = zones.find((z) => z.id === deliveryZoneId) || zones[0];
    let deliveryFeeRial = 0;
    if (fulfillmentType === 'delivery' && selectedZone) {
      deliveryFeeRial =
        selectedZone.freeAboveRial > 0 && subtotalRial >= selectedZone.freeAboveRial
          ? 0
          : selectedZone.feeRial;
    }
    const packagingFeeRial = catalog?.settings.packagingFeeRial || 0;
    const totalRial = subtotalRial + deliveryFeeRial + packagingFeeRial;

    return {
      itemsCount,
      subtotalRial,
      deliveryFeeRial,
      packagingFeeRial,
      totalRial,
      selectedZone,
    };
  }, [cart, catalog, deliveryZoneId, fulfillmentType]);

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catalog) return;
    setCheckoutError(null);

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
    if (customerName.trim().length < 2) {
      setCheckoutError('لطفاً نام و نام خانوادگی خود را وارد کنید.');
      return;
    }
    const normMobile = normalizeIranianMobile(customerMobile);
    if (!isValidIranianMobile(normMobile)) {
      setCheckoutError('شماره موبایل معتبر نیست (مثال: 09123456789).');
      return;
    }
    if (fulfillmentType === 'delivery' && deliveryAddress.trim().length < 8) {
      setCheckoutError('لطفاً آدرس دقیق تحویل را وارد کنید.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await submitPublicOnlineOrder({
        branchId: catalog.branchId,
        idempotencyKey: checkoutIdempotencyKey,
        customerName: customerName.trim(),
        customerMobile: normMobile,
        fulfillmentType,
        paymentMethod,
        deliveryZoneId: fulfillmentType === 'delivery' ? deliveryZoneId : undefined,
        deliveryAddress: fulfillmentType === 'delivery' ? deliveryAddress.trim() : undefined,
        deliveryNotes: deliveryNotes.trim(),
        requestedSlot,
        marketingSmsOptIn,
        items: cart.map((c) => ({
          productId: c.product.id,
          quantity: c.quantity,
          selectedOptionIds: c.selectedOptionIds,
          itemNote: c.itemNote,
        })),
        fallbackErpData: serverMode === 'local' ? localFallbackErp : undefined,
      });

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
        branch: selectedBranch || undefined,
      });
      setTrackedOrder(res.order);
    } catch (err: any) {
      setTrackedOrder(null);
      setTrackError(err?.message || 'سفارشی با این مشخصات یافت نشد.');
    } finally {
      setTrackLoading(false);
    }
  };

  const bgCanvas = catalog?.appearance.backgroundColor || '#F8F3EB';
  const primaryInk = catalog?.appearance.primaryColor || '#362419';
  const accentWarm = catalog?.appearance.secondaryColor || '#B8814D';

  const navigateTo = (nextView: 'shop' | 'track') => {
    setView(nextView);
    if (typeof window !== 'undefined') {
      const target =
        nextView === 'track'
          ? '/shop/track'
          : selectedBranch
          ? `/shop/${encodeURIComponent(selectedBranch)}`
          : '/shop';
      window.history.pushState({}, '', target);
    }
  };

  return (
    <div
      dir="rtl"
      className="min-h-screen flex flex-col font-sans selection:bg-amber-200/60"
      style={{ backgroundColor: bgCanvas, color: primaryInk }}
    >
      {/* ================= TOP EDITORIAL NAVIGATION ================= */}
      <header
        className="sticky top-0 z-30 backdrop-blur-md border-b"
        style={{
          backgroundColor: 'rgba(248, 243, 235, 0.92)',
          borderColor: 'rgba(54, 36, 25, 0.09)',
        }}
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigateTo('shop')}
              className="flex items-center gap-2.5 text-right cursor-pointer min-w-0"
            >
              {catalog?.appearance.logoUrl ? (
                <img
                  src={catalog.appearance.logoUrl}
                  alt={catalog.appearance.cafeNameFa}
                  className="w-9 h-9 rounded-full object-cover shrink-0 border border-stone-900/10"
                />
              ) : (
                <span
                  className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold shrink-0"
                  style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                >
                  گ
                </span>
              )}
              <div className="min-w-0">
                <div className="font-bold text-sm sm:text-base truncate">
                  {catalog?.appearance.cafeNameFa || 'فروشگاه آنلاین گاتان'}
                </div>
                <div className="text-[11px] opacity-65 truncate hidden sm:block">
                  سفارش آنلاین نان، شیرینی، فینگرفود و کافه
                </div>
              </div>
            </button>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {branches.length > 1 && (
              <select
                value={selectedBranch || catalog?.branchId || ''}
                onChange={(e) => {
                  setSelectedBranch(e.target.value);
                  setCart([]);
                }}
                aria-label="انتخاب شعبه"
                className="text-xs px-2.5 py-1.5 rounded-lg border bg-white/80 cursor-pointer focus:outline-none"
                style={{ borderColor: 'rgba(54, 36, 25, 0.16)', color: primaryInk }}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.slug || b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => navigateTo(view === 'track' ? 'shop' : 'track')}
              className="text-xs font-medium px-3 py-2 rounded-lg border transition-colors cursor-pointer flex items-center gap-1.5 hover:bg-white/70"
              style={{ borderColor: 'rgba(54, 36, 25, 0.15)' }}
            >
              <Package className="w-3.5 h-3.5" />
              <span>{view === 'track' ? 'بازگشت به فروشگاه' : 'پیگیری سفارش'}</span>
            </button>

            <a
              href={selectedBranch ? `/menu/${encodeURIComponent(selectedBranch)}` : '/menu'}
              className="hidden md:inline-flex items-center text-xs opacity-70 hover:opacity-100 px-2 py-1.5"
            >
              منوی دیجیتال
            </a>

            {view === 'shop' && (
              <button
                type="button"
                onClick={() => setCartOpen(true)}
                className="relative flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-transform active:scale-[0.98] cursor-pointer"
                style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
              >
                <ShoppingBag className="w-4 h-4" />
                <span className="hidden sm:inline">سبد خرید</span>
                {cartSummary.itemsCount > 0 && (
                  <span
                    className="px-1.5 py-0.5 rounded text-[11px] font-bold tabular-nums"
                    style={{ backgroundColor: accentWarm, color: '#FFFDF9' }}
                  >
                    {toFaDigits(cartSummary.itemsCount)}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* ================= MAIN VIEW ROUTER ================= */}
      <main className="flex-1">
        {loading && !catalog ? (
          <div className="max-w-6xl mx-auto px-4 py-20 text-center space-y-3">
            <RefreshCw className="w-7 h-7 mx-auto animate-spin opacity-60" />
            <p className="text-sm opacity-70">در حال بارگذاری فروشگاه آنلاین گاتان...</p>
          </div>
        ) : error && !catalog ? (
          <div className="max-w-lg mx-auto px-4 py-20 text-center space-y-4">
            <AlertCircle className="w-10 h-10 mx-auto text-red-700" />
            <p className="text-sm font-medium">{error}</p>
            <button
              type="button"
              onClick={loadCatalog}
              className="px-4 py-2 rounded-lg text-xs font-bold cursor-pointer"
              style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
            >
              تلاش مجدد
            </button>
          </div>
        ) : view === 'track' ? (
          /* ================= PUBLIC ORDER TRACKER ================= */
          <section className="max-w-2xl mx-auto px-4 py-10 space-y-6">
            {trackPaymentBanner && (
              <div
                className={`p-4 rounded-xl border flex items-start gap-3 ${
                  trackPaymentBanner.status === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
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
              </div>
            )}

            <div className="bg-white/85 rounded-2xl p-6 border border-stone-900/10 shadow-sm space-y-5">
              <div>
                <h1 className="text-xl font-bold">پیگیری زنده سفارش آنلاین</h1>
                <p className="text-xs opacity-70 mt-1">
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
                  className="px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm font-mono focus:outline-none focus:border-amber-700"
                />
                <input
                  type="text"
                  dir="ltr"
                  maxLength={4}
                  value={trackMobileLast4}
                  onChange={(e) => setTrackMobileLast4(e.target.value)}
                  placeholder="۴ رقم آخر موبایل"
                  className="px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm focus:outline-none focus:border-amber-700"
                />
                <button
                  type="submit"
                  disabled={trackLoading}
                  className="px-4 py-2.5 rounded-lg text-sm font-bold cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                >
                  {trackLoading ? 'در حال جستجو...' : 'مشاهده وضعیت'}
                </button>
              </form>

              {trackError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">
                  {trackError}
                </div>
              )}
            </div>

            {trackedOrder && (
              <div className="bg-white/90 rounded-2xl p-6 border border-stone-900/10 shadow-sm space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-stone-900/10">
                  <div>
                    <div className="text-xs opacity-65">کد سفارش</div>
                    <div className="text-lg font-bold font-mono" dir="ltr">
                      {trackedOrder.publicOrderCode}
                    </div>
                  </div>
                  <div className="text-left space-y-1">
                    <div
                      className="inline-block px-3 py-1 rounded-md text-xs font-bold"
                      style={{ backgroundColor: 'rgba(184, 129, 77, 0.16)', color: primaryInk }}
                    >
                      {ORDER_STATUS_LABELS[trackedOrder.orderStatus]}
                    </div>
                    <div className="text-[11px] opacity-70">
                      وضعیت پرداخت: {PAYMENT_STATUS_LABELS[trackedOrder.paymentStatus]}
                    </div>
                  </div>
                </div>

                {/* Order Items */}
                <div className="space-y-2.5">
                  <div className="text-xs font-bold opacity-75">اقلام سفارش</div>
                  {trackedOrder.items.map((it) => (
                    <div
                      key={it.id}
                      className="flex items-start justify-between gap-3 py-2 border-b border-stone-900/5 text-sm"
                    >
                      <div>
                        <div className="font-medium">
                          {toFaDigits(it.quantity)} × {it.productName}
                        </div>
                        {it.selectedOptions.length > 0 && (
                          <div className="text-[11px] opacity-65 mt-0.5">
                            {it.selectedOptions.map((o) => `${o.groupTitle}: ${o.choiceLabel}`).join(' • ')}
                          </div>
                        )}
                      </div>
                      <div className="font-semibold tabular-nums shrink-0">
                        {formatMoneyFa(it.lineTotalRial, currencyMode)}
                      </div>
                    </div>
                  ))}
                  <div className="pt-2 space-y-1 text-xs">
                    {trackedOrder.deliveryFeeRial > 0 && (
                      <div className="flex justify-between opacity-75">
                        <span>هزینه ارسال پیک</span>
                        <span>{formatMoneyFa(trackedOrder.deliveryFeeRial, currencyMode)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm font-bold pt-1">
                      <span>جمع کل</span>
                      <span>{formatMoneyFa(trackedOrder.totalRial, currencyMode)}</span>
                    </div>
                  </div>
                </div>

                {/* Delivery & Courier */}
                <div className="p-3.5 rounded-xl bg-stone-50 border border-stone-900/8 text-xs space-y-1.5">
                  <div className="font-bold flex items-center gap-1.5">
                    {trackedOrder.fulfillmentType === 'delivery' ? (
                      <Truck className="w-4 h-4" />
                    ) : (
                      <Store className="w-4 h-4" />
                    )}
                    <span>
                      {trackedOrder.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری در شعبه'} —{' '}
                      {DELIVERY_STATUS_LABELS[trackedOrder.deliveryStatus]}
                    </span>
                  </div>
                  {trackedOrder.deliveryAddress && (
                    <div className="opacity-75">آدرس: {trackedOrder.deliveryAddress}</div>
                  )}
                  {trackedOrder.delivery?.courierName && (
                    <div className="text-emerald-800 font-medium">
                      پیک اختصاص‌یافته: {trackedOrder.delivery.courierName}{' '}
                      {trackedOrder.delivery.courierPhone ? `(${toFaDigits(trackedOrder.delivery.courierPhone)})` : ''}
                    </div>
                  )}
                </div>

                {/* Timeline */}
                {trackedOrder.events && trackedOrder.events.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold opacity-75">تاریخچه وضعیت سفارش</div>
                    <div className="space-y-2 border-r-2 border-amber-700/30 pr-3">
                      {trackedOrder.events.map((ev) => (
                        <div key={ev.id} className="text-xs">
                          <div className="font-medium">{ev.note || ORDER_STATUS_LABELS[(ev.toStatus as any) || 'new'] || ev.eventType}</div>
                          <div className="text-[11px] opacity-60">
                            {new Date(ev.createdAt).toLocaleString('fa-IR')}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        ) : view === 'confirmation' && confirmedResult ? (
          /* ================= ORDER CONFIRMATION ================= */
          <section className="max-w-xl mx-auto px-4 py-12">
            <div className="bg-white/90 rounded-2xl p-6 sm:p-8 border border-stone-900/10 shadow-sm space-y-6 text-center">
              <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-xl font-bold">سفارش شما با موفقیت ثبت شد</h1>
                <p className="text-xs opacity-70">
                  سفارش شما به شعبه {catalog?.branchName} ارسال شد و همکاران ما در حال بررسی آن هستند.
                </p>
              </div>

              {confirmedResult.paymentError && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs text-right">
                  <strong>توجه درگاه پرداخت:</strong> {confirmedResult.paymentError}
                </div>
              )}

              <div className="p-4 rounded-xl bg-stone-50 border border-stone-900/10 flex items-center justify-between gap-3">
                <div className="text-right">
                  <div className="text-[11px] opacity-65">کد پیگیری سفارش</div>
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
                  className="px-3 py-2 rounded-lg border border-stone-900/15 bg-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? 'کپی شد' : 'کپی کد'}</span>
                </button>
              </div>

              <div className="text-right text-xs space-y-2 border-t border-stone-900/10 pt-4">
                <div className="flex justify-between">
                  <span className="opacity-70">مبلغ قابل پرداخت / کل:</span>
                  <strong>{formatMoneyFa(confirmedResult.order.totalRial, currencyMode)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="opacity-70">روش پرداخت:</span>
                  <span>{PAYMENT_METHOD_LABELS[confirmedResult.order.paymentMethod]}</span>
                </div>
                <div className="flex justify-between">
                  <span className="opacity-70">نحوه تحویل:</span>
                  <span>
                    {confirmedResult.order.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری'}
                  </span>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setTrackedOrder({
                      ...confirmedResult.order,
                      customerMobileMasked: confirmedResult.order.customerMobile,
                    });
                    navigateTo('track');
                  }}
                  className="flex-1 py-3 rounded-xl text-sm font-bold cursor-pointer"
                  style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                >
                  پیگیری لحظه‌ای سفارش
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('shop')}
                  className="flex-1 py-3 rounded-xl text-sm font-medium border border-stone-900/15 cursor-pointer"
                >
                  بازگشت به فروشگاه
                </button>
              </div>
            </div>
          </section>
        ) : view === 'checkout' && catalog ? (
          /* ================= SINGLE-PAGE STREAMLINED CHECKOUT ================= */
          <section className="max-w-5xl mx-auto px-4 py-8">
            <button
              type="button"
              onClick={() => setView('shop')}
              className="inline-flex items-center gap-1.5 text-xs font-medium opacity-75 hover:opacity-100 mb-5 cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>بازگشت به سبد و کاتالوگ</span>
            </button>

            <form onSubmit={handleCheckoutSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 space-y-5">
                {/* 1. Fulfillment */}
                <div className="bg-white/90 rounded-2xl p-5 border border-stone-900/10 space-y-4">
                  <h2 className="font-bold text-sm">۱. روش دریافت سفارش</h2>
                  <div className="grid grid-cols-2 gap-3">
                    {catalog.settings.allowDelivery && (
                      <button
                        type="button"
                        onClick={() => {
                          setFulfillmentType('delivery');
                          if (paymentMethod === 'cash_pickup') {
                            const nextDeliveryMethod = catalog.availablePaymentMethods.find(
                              (m) => m.enabled && m.method !== 'cash_pickup'
                            );
                            if (nextDeliveryMethod) setPaymentMethod(nextDeliveryMethod.method);
                          }
                        }}
                        className={`p-3.5 rounded-xl border text-right transition-all cursor-pointer ${
                          fulfillmentType === 'delivery'
                            ? 'border-amber-800 bg-amber-50/70'
                            : 'border-stone-900/12 bg-white'
                        }`}
                      >
                        <Truck className="w-4 h-4 mb-1.5" />
                        <div className="text-xs font-bold">ارسال با پیک</div>
                        <div className="text-[11px] opacity-65 mt-0.5">تحویل درب منزل یا محل کار</div>
                      </button>
                    )}
                    {catalog.settings.allowPickup && (
                      <button
                        type="button"
                        onClick={() => setFulfillmentType('pickup')}
                        className={`p-3.5 rounded-xl border text-right transition-all cursor-pointer ${
                          fulfillmentType === 'pickup'
                            ? 'border-amber-800 bg-amber-50/70'
                            : 'border-stone-900/12 bg-white'
                        }`}
                      >
                        <Store className="w-4 h-4 mb-1.5" />
                        <div className="text-xs font-bold">تحویل حضوری در شعبه</div>
                        <div className="text-[11px] opacity-65 mt-0.5">بدون هزینه ارسال</div>
                      </button>
                    )}
                  </div>
                </div>

                {/* 2. Customer Info & Address */}
                <div className="bg-white/90 rounded-2xl p-5 border border-stone-900/10 space-y-4">
                  <h2 className="font-bold text-sm">۲. مشخصات گیرنده و زمان تحویل</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium mb-1">نام و نام خانوادگی *</label>
                      <input
                        type="text"
                        required
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="مثلاً علی رضایی"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm focus:outline-none focus:border-amber-700"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">شماره موبایل *</label>
                      <input
                        type="tel"
                        dir="ltr"
                        required
                        value={customerMobile}
                        onChange={(e) => setCustomerMobile(e.target.value)}
                        placeholder="09123456789"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm text-left focus:outline-none focus:border-amber-700"
                      />
                    </div>
                  </div>

                  {fulfillmentType === 'delivery' ? (
                    <>
                      {catalog.settings.deliveryZones.filter((z) => z.isActive).length > 0 && (
                        <div>
                          <label className="block text-xs font-medium mb-1">محدوده ارسال پیک *</label>
                          <select
                            value={deliveryZoneId}
                            onChange={(e) => setDeliveryZoneId(e.target.value)}
                            className="w-full px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm focus:outline-none focus:border-amber-700"
                          >
                            {catalog.settings.deliveryZones
                              .filter((z) => z.isActive)
                              .map((z) => (
                                <option key={z.id} value={z.id}>
                                  {z.name} — {formatMoneyFa(z.feeRial, currencyMode)} (حدود{' '}
                                  {toFaDigits(z.estimatedMinutes)} دقیقه)
                                </option>
                              ))}
                          </select>
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-medium mb-1">آدرس کامل تحویل *</label>
                        <textarea
                          rows={2}
                          required
                          value={deliveryAddress}
                          onChange={(e) => setDeliveryAddress(e.target.value)}
                          placeholder="خیابان، کوچه، پلاک، واحد..."
                          className="w-full px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm focus:outline-none focus:border-amber-700"
                        />
                      </div>
                    </>
                  ) : (
                    catalog.appearance.addressFa && (
                      <div className="p-3 rounded-lg bg-stone-50 border border-stone-900/8 text-xs flex items-start gap-2">
                        <MapPin className="w-4 h-4 shrink-0 mt-0.5" />
                        <div>
                          <strong>آدرس شعبه جهت تحویل حضوری:</strong> {catalog.appearance.addressFa}
                        </div>
                      </div>
                    )
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium mb-1">بازه زمانی تحویل</label>
                      <select
                        value={requestedSlot}
                        onChange={(e) => setRequestedSlot(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm focus:outline-none focus:border-amber-700"
                      >
                        {catalog.settings.timeSlots.map((slot) => (
                          <option key={slot} value={slot}>
                            {slot}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">توضیحات سفارش (اختیاری)</label>
                      <input
                        type="text"
                        value={deliveryNotes}
                        onChange={(e) => setDeliveryNotes(e.target.value)}
                        placeholder="مثلاً بدون کنجد، زنگ طبقه ۲..."
                        className="w-full px-3.5 py-2.5 rounded-lg border border-stone-900/15 bg-white text-sm focus:outline-none focus:border-amber-700"
                      />
                    </div>
                  </div>

                  {/* Explicit Consent Checkbox (unchecked by default) */}
                  <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={marketingSmsOptIn}
                      onChange={(e) => setMarketingSmsOptIn(e.target.checked)}
                      className="mt-1 rounded border-stone-400"
                    />
                    <span className="text-xs opacity-80 leading-relaxed">
                      مایل به دریافت پیامک‌های تخفیف، جشنواره‌ها و محصولات تازه گاتان هستم (پیامک وضعیت همین سفارش مستقل از این گزینه ارسال می‌شود).
                    </span>
                  </label>
                </div>

                {/* 3. Payment Method */}
                <div className="bg-white/90 rounded-2xl p-5 border border-stone-900/10 space-y-3">
                  <h2 className="font-bold text-sm flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4" />
                    <span>۳. روش پرداخت</span>
                  </h2>
                  <div className="space-y-2.5">
                    {catalog.availablePaymentMethods
                      .filter((m) => !(m.method === 'cash_pickup' && fulfillmentType !== 'pickup'))
                      .map((m) => (
                        <label
                          key={m.method}
                          className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${
                            paymentMethod === m.method
                              ? 'border-amber-800 bg-amber-50/70'
                              : 'border-stone-900/12 bg-white'
                          }`}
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
                            <div className="text-[11px] opacity-65 mt-0.5">{m.description}</div>
                          </div>
                        </label>
                      ))}
                  </div>
                </div>
              </div>

              {/* Order Summary Sidebar */}
              <div className="lg:col-span-5 bg-white/90 rounded-2xl p-5 border border-stone-900/10 space-y-4 lg:sticky lg:top-20">
                <h3 className="font-bold text-sm border-b border-stone-900/10 pb-3">خلاصه سبد خرید</h3>
                <div className="space-y-2.5 max-h-72 overflow-y-auto pl-1">
                  {cart.map((c) => {
                    const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
                    return (
                      <div key={c.key} className="flex justify-between gap-2 text-xs">
                        <div>
                          <div className="font-medium">
                            {toFaDigits(c.quantity)} × {c.product.nameFa}
                          </div>
                          {c.selectedOptionLabels.length > 0 && (
                            <div className="text-[11px] opacity-60">
                              {c.selectedOptionLabels.map((o) => o.choiceLabel).join('، ')}
                            </div>
                          )}
                        </div>
                        <span className="font-semibold tabular-nums shrink-0">
                          {formatMoneyFa((c.product.priceRial + optDelta) * c.quantity, currencyMode)}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="border-t border-stone-900/10 pt-3 space-y-2 text-xs">
                  <div className="flex justify-between opacity-75">
                    <span>جمع اقلام</span>
                    <span>{formatMoneyFa(cartSummary.subtotalRial, currencyMode)}</span>
                  </div>
                  {fulfillmentType === 'delivery' && (
                    <div className="flex justify-between opacity-75">
                      <span>هزینه ارسال پیک</span>
                      <span>
                        {cartSummary.deliveryFeeRial === 0
                          ? 'رایگان'
                          : formatMoneyFa(cartSummary.deliveryFeeRial, currencyMode)}
                      </span>
                    </div>
                  )}
                  {cartSummary.packagingFeeRial > 0 && (
                    <div className="flex justify-between opacity-75">
                      <span>بسته‌بندی</span>
                      <span>{formatMoneyFa(cartSummary.packagingFeeRial, currencyMode)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm font-bold pt-2 border-t border-stone-900/10">
                    <span>مبلغ نهایی</span>
                    <span>{formatMoneyFa(cartSummary.totalRial, currencyMode)}</span>
                  </div>
                </div>

                {checkoutError && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">
                    {checkoutError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !catalog.acceptingOrders}
                  className="w-full py-3.5 rounded-xl text-sm font-bold transition-transform active:scale-[0.99] cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                >
                  {submitting
                    ? 'در حال ثبت سفارش...'
                    : paymentMethod === 'zarinpal' || paymentMethod === 'idpay'
                    ? 'ثبت سفارش و انتقال به درگاه بانکی'
                    : 'ثبت نهایی سفارش'}
                </button>
              </div>
            </form>
          </section>
        ) : catalog ? (
          /* ================= STOREFRONT CATALOG VIEW ================= */
          <>
            {/* Editorial Warm Hero */}
            <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-4">
              <div className="relative rounded-2xl overflow-hidden border border-stone-900/10 min-h-[190px] sm:min-h-[220px] flex items-end">
                <img
                  src={catalog.appearance.coverImageUrl || defaultCafeCover}
                  alt={catalog.appearance.cafeNameFa}
                  className="absolute inset-0 w-full h-full object-cover"
                />
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(90deg, rgba(38,24,16,0.35) 0%, rgba(38,24,16,0.84) 70%, rgba(38,24,16,0.92) 100%)',
                  }}
                />
                <div className="relative z-10 p-5 sm:p-7 text-[#FAF6EF] max-w-2xl space-y-2.5">
                  <div className="flex flex-wrap items-center gap-3 text-[11px] opacity-90">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-amber-300" />
                      {catalog.acceptingOrders ? (
                        <span>
                          {catalog.settings.openHour === catalog.settings.closeHour
                            ? 'سفارش‌گیری آنلاین فعال'
                            : `سفارش‌گیری فعال (${toFaDigits(catalog.settings.openHour)} تا ${toFaDigits(catalog.settings.closeHour)})`}
                        </span>
                      ) : (
                        <span className="text-amber-300 font-bold">سفارش‌گیری موقتاً بسته است</span>
                      )}
                    </span>
                    <span className="opacity-40">|</span>
                    <span className="inline-flex items-center gap-1">
                      <Truck className="w-3.5 h-3.5 text-amber-300" />
                      آماده‌سازی حدود {toFaDigits(catalog.settings.defaultPrepMinutes)} دقیقه
                    </span>
                  </div>
                  <h1 className="text-xl sm:text-3xl font-bold leading-snug">
                    {catalog.appearance.cafeNameFa}
                  </h1>
                  <p className="text-xs sm:text-sm text-amber-50/85 leading-relaxed">
                    {catalog.settings.storeNoticeFa || catalog.appearance.taglineFa}
                  </p>
                </div>
              </div>

              {!catalog.acceptingOrders && (
                <div className="mt-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
                  <span>{catalog.settings.closedMessageFa}</span>
                </div>
              )}
            </section>

            {/* Sticky Category & Search Utility Bar */}
            <section
              className="sticky top-16 z-20 border-y backdrop-blur-md"
              style={{
                backgroundColor: 'rgba(248, 243, 235, 0.94)',
                borderColor: 'rgba(54, 36, 25, 0.08)',
              }}
            >
              <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-col md:flex-row md:items-center gap-3">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 flex-1">
                  <button
                    type="button"
                    onClick={() => setActiveCategoryId('all')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      activeCategoryId === 'all' ? 'font-bold' : 'opacity-70 hover:opacity-100'
                    }`}
                    style={
                      activeCategoryId === 'all'
                        ? { backgroundColor: primaryInk, color: '#FAF6EF' }
                        : undefined
                    }
                  >
                    همه محصولات ({toFaDigits(catalog.products.length)})
                  </button>
                  {catalog.categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setActiveCategoryId(cat.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                        activeCategoryId === cat.id ? 'font-bold' : 'opacity-70 hover:opacity-100'
                      }`}
                      style={
                        activeCategoryId === cat.id
                          ? { backgroundColor: primaryInk, color: '#FAF6EF' }
                          : undefined
                      }
                    >
                      {cat.nameFa}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="relative flex-1 md:w-56">
                    <Search className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 opacity-45" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="جستجو در محصولات..."
                      className="w-full pr-9 pl-7 py-1.5 rounded-lg border border-stone-900/15 bg-white/85 text-xs focus:outline-none focus:border-amber-700"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute left-2 top-1/2 -translate-y-1/2 opacity-50 hover:opacity-100 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <label className="flex items-center gap-1.5 text-xs cursor-pointer select-none whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={onlyAvailable}
                      onChange={(e) => setOnlyAvailable(e.target.checked)}
                    />
                    <span>فقط موجود</span>
                  </label>
                </div>
              </div>
            </section>

            {/* Product Grid */}
            <section className="max-w-6xl mx-auto px-4 sm:px-6 py-7 pb-24">
              {filteredProducts.length === 0 ? (
                <div className="bg-white/70 rounded-2xl border border-stone-900/10 p-12 text-center space-y-2">
                  <p className="text-sm font-bold">محصولی برای نمایش یافت نشد</p>
                  <p className="text-xs opacity-65">
                    {catalog.products.length === 0
                      ? 'هنوز محصولی با قیمت معتبر از طریق منوی دیجیتال / فروشگاه آنلاین فعال نشده است.'
                      : 'عبارت جستجو یا دسته‌بندی را تغییر دهید.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {filteredProducts.map((product) => {
                    const qtyInCart = getProductCartCount(product.id);
                    const hasRequiredOptions = product.options.some((g) => g.required);
                    return (
                      <article
                        key={product.id}
                        className={`group bg-white/90 rounded-2xl overflow-hidden border border-stone-900/8 flex flex-col transition-all hover:shadow-md ${
                          !product.isAvailable ? 'opacity-65' : ''
                        }`}
                      >
                        <div
                          onClick={() => openProductDetail(product)}
                          className="relative aspect-[4/3] bg-stone-100 overflow-hidden cursor-pointer"
                        >
                          {product.imageUrl ? (
                            <img
                              src={product.imageUrl}
                              alt={product.nameFa}
                              loading="lazy"
                              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#F3EAE0] to-[#E6D7C5] text-stone-500">
                              <span className="text-2xl font-serif opacity-35">GATAN</span>
                            </div>
                          )}

                          {!product.isAvailable && (
                            <div className="absolute inset-0 bg-stone-950/45 flex items-center justify-center">
                              <span className="px-3 py-1 rounded bg-white/95 text-stone-900 text-xs font-bold">
                                اتمام موجودی امروز
                              </span>
                            </div>
                          )}

                          {product.isAvailable && product.featured && (
                            <span
                              className="absolute top-3 right-3 px-2 py-0.5 rounded text-[10px] font-bold flex items-center gap-1"
                              style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                            >
                              <Sparkles className="w-3 h-3 text-amber-300" />
                              ویژه گاتان
                            </span>
                          )}
                        </div>

                        <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                          <div onClick={() => openProductDetail(product)} className="cursor-pointer space-y-1">
                            <div className="flex items-start justify-between gap-2">
                              <h3 className="font-bold text-sm leading-snug">{product.nameFa}</h3>
                              {product.trackInventory && product.remainingQty !== null && product.isAvailable && (
                                <span className="text-[11px] text-amber-800 shrink-0 tabular-nums">
                                  مانده: {toFaDigits(product.remainingQty)}
                                </span>
                              )}
                            </div>
                            {product.descriptionFa && (
                              <p className="text-xs opacity-65 line-clamp-2 leading-relaxed">
                                {product.descriptionFa}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-stone-900/6">
                            <div>
                              <div className="text-sm font-bold tabular-nums">
                                {formatMoneyFa(product.priceRial, currencyMode)}
                              </div>
                              <div className="text-[10px] opacity-55">هر {product.unit}</div>
                            </div>

                            {!product.isAvailable ? (
                              <span className="text-[11px] opacity-60">ناموجود</span>
                            ) : qtyInCart > 0 && !hasRequiredOptions ? (
                              <div
                                className="flex items-center gap-2 rounded-lg px-1.5 py-1 border"
                                style={{ borderColor: 'rgba(54,36,25,0.2)' }}
                              >
                                <button
                                  type="button"
                                  onClick={() => addToCart(product, 1)}
                                  className="w-6 h-6 rounded flex items-center justify-center hover:bg-stone-100 cursor-pointer"
                                  aria-label="افزایش"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                                <span className="text-xs font-bold tabular-nums min-w-[18px] text-center">
                                  {toFaDigits(qtyInCart)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const entry = cart.find((c) => c.product.id === product.id);
                                    if (entry) updateCartQty(entry.key, -1);
                                  }}
                                  className="w-6 h-6 rounded flex items-center justify-center hover:bg-stone-100 cursor-pointer"
                                  aria-label="کاهش"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  hasRequiredOptions || product.options.length > 0
                                    ? openProductDetail(product)
                                    : addToCart(product, 1)
                                }
                                className="px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1"
                                style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>{product.options.length > 0 ? 'انتخاب' : 'افزودن'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : null}
      </main>

      {/* ================= STICKY MOBILE CART BAR ================= */}
      {view === 'shop' && cartSummary.itemsCount > 0 && !cartOpen && (
        <div className="fixed bottom-4 inset-x-4 z-30 md:hidden">
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="w-full py-3.5 px-5 rounded-xl shadow-lg flex items-center justify-between text-sm font-bold cursor-pointer"
            style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
          >
            <span className="flex items-center gap-2">
              <ShoppingBag className="w-4 h-4" />
              <span>مشاهده سبد خرید ({toFaDigits(cartSummary.itemsCount)})</span>
            </span>
            <span className="tabular-nums">{formatMoneyFa(cartSummary.subtotalRial, currencyMode)}</span>
          </button>
        </div>
      )}

      {/* ================= PRODUCT DETAIL MODAL ================= */}
      {detailProduct && (
        <div
          className="fixed inset-0 z-50 bg-stone-950/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setDetailProduct(null)}
        >
          <div
            className="bg-[#FDFBF7] w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto border border-stone-900/10"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative aspect-[16/10] bg-stone-100">
              {detailProduct.imageUrl ? (
                <img
                  src={detailProduct.imageUrl}
                  alt={detailProduct.nameFa}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-stone-200 text-stone-500 text-lg font-serif">
                  GATAN
                </div>
              )}
              <button
                type="button"
                onClick={() => setDetailProduct(null)}
                className="absolute top-3 left-3 w-8 h-8 rounded-full bg-white/90 text-stone-900 flex items-center justify-center cursor-pointer shadow"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <h2 className="text-lg font-bold">{detailProduct.nameFa}</h2>
                <div className="text-sm font-bold mt-1" style={{ color: accentWarm }}>
                  {formatMoneyFa(detailProduct.priceRial, currencyMode)} / {detailProduct.unit}
                </div>
                {detailProduct.descriptionFa && (
                  <p className="text-xs opacity-75 mt-2 leading-relaxed">{detailProduct.descriptionFa}</p>
                )}
              </div>

              {(detailProduct.allergens.length > 0 || detailProduct.dietaryLabels.length > 0) && (
                <div className="text-[11px] space-y-1.5 pt-2 border-t border-stone-900/8">
                  {detailProduct.dietaryLabels.length > 0 && (
                    <div>
                      <span className="opacity-60">ویژگی‌ها: </span>
                      {detailProduct.dietaryLabels
                        .map((id) => DIETARY_OPTIONS.find((d) => d.id === id)?.labelFa || id)
                        .join(' • ')}
                    </div>
                  )}
                  {detailProduct.allergens.length > 0 && (
                    <div className="text-amber-900">
                      <span className="opacity-70">مواد حساسیت‌زا: </span>
                      {detailProduct.allergens
                        .map((id) => ALLERGEN_OPTIONS.find((a) => a.id === id)?.labelFa || id)
                        .join('، ')}
                    </div>
                  )}
                </div>
              )}

              {/* Product Options */}
              {detailProduct.options.map((grp) => (
                <div key={grp.id} className="space-y-2 pt-2 border-t border-stone-900/8">
                  <div className="text-xs font-bold">
                    {grp.title} {grp.required && <span className="text-rose-600">*</span>}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {grp.choices.map((ch) => {
                      const active = detailOptions[grp.id] === ch.id;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setDetailOptions((prev) => ({ ...prev, [grp.id]: ch.id }))}
                          className={`p-2.5 rounded-lg border text-right text-xs cursor-pointer ${
                            active ? 'border-amber-800 bg-amber-50 font-bold' : 'border-stone-900/15 bg-white'
                          }`}
                        >
                          <div>{ch.label}</div>
                          {ch.priceDeltaRial > 0 && (
                            <div className="text-[10px] opacity-65 mt-0.5">
                              + {formatMoneyFa(ch.priceDeltaRial, currencyMode)}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              <div>
                <label className="block text-xs font-medium mb-1">یادداشت این محصول (اختیاری)</label>
                <input
                  type="text"
                  value={detailNote}
                  onChange={(e) => setDetailNote(e.target.value)}
                  placeholder="مثلاً نوشته روی کیک یا درخواست بسته‌بندی..."
                  className="w-full px-3 py-2 rounded-lg border border-stone-900/15 bg-white text-xs"
                />
              </div>

              <div className="flex items-center gap-3 pt-2">
                <div className="flex items-center gap-2 border border-stone-900/15 rounded-lg px-2 py-1.5 bg-white">
                  <button
                    type="button"
                    onClick={() => setDetailQty((q) => Math.min(detailProduct.maxPerOrder, q + 1))}
                    className="w-7 h-7 flex items-center justify-center cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                  <span className="text-sm font-bold min-w-[20px] text-center tabular-nums">
                    {toFaDigits(detailQty)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                    className="w-7 h-7 flex items-center justify-center cursor-pointer"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!detailProduct.isAvailable}
                  onClick={() => {
                    const selectedOptionIds = (Object.entries(detailOptions) as Array<[string, string]>)
                      .filter(([, choiceId]) => Boolean(choiceId))
                      .map(([groupId, choiceId]) => ({ groupId, choiceId }));
                    addToCart(detailProduct, detailQty, selectedOptionIds, detailNote);
                    setDetailProduct(null);
                  }}
                  className="flex-1 py-3 rounded-xl text-xs sm:text-sm font-bold cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                >
                  افزودن به سبد خرید
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= SLIDE-OVER CART DRAWER ================= */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 bg-stone-950/50 backdrop-blur-xs flex justify-end"
          onClick={() => setCartOpen(false)}
        >
          <div
            className="bg-[#FDFBF7] w-full max-w-md h-full flex flex-col border-r border-stone-900/10 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-stone-900/10 flex items-center justify-between">
              <div className="font-bold text-sm flex items-center gap-2">
                <ShoppingBag className="w-4 h-4" />
                <span>سبد خرید ({toFaDigits(cartSummary.itemsCount)} قلم)</span>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="p-1.5 rounded-lg hover:bg-stone-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {cart.length === 0 ? (
                <div className="py-16 text-center text-xs opacity-60 space-y-2">
                  <ShoppingBag className="w-8 h-8 mx-auto opacity-40" />
                  <p>سبد خرید شما هنوز خالی است.</p>
                </div>
              ) : (
                cart.map((c) => {
                  const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
                  return (
                    <div
                      key={c.key}
                      className="p-3.5 rounded-xl bg-white border border-stone-900/8 flex items-start justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="text-xs font-bold truncate">{c.product.nameFa}</div>
                        {c.selectedOptionLabels.length > 0 && (
                          <div className="text-[11px] opacity-65">
                            {c.selectedOptionLabels.map((o) => o.choiceLabel).join(' • ')}
                          </div>
                        )}
                        {c.itemNote && <div className="text-[11px] text-amber-800">یادداشت: {c.itemNote}</div>}
                        <div className="text-xs font-semibold tabular-nums pt-0.5">
                          {formatMoneyFa((c.product.priceRial + optDelta) * c.quantity, currencyMode)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 border border-stone-900/15 rounded-lg px-1 py-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateCartQty(c.key, 1)}
                          className="w-6 h-6 flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-xs font-bold tabular-nums min-w-[16px] text-center">
                          {toFaDigits(c.quantity)}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(c.key, -1)}
                          className="w-6 h-6 flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {cart.length > 0 && (
              <div className="p-5 border-t border-stone-900/10 bg-white space-y-3">
                <div className="flex justify-between text-sm font-bold">
                  <span>جمع اقلام</span>
                  <span className="tabular-nums">{formatMoneyFa(cartSummary.subtotalRial, currencyMode)}</span>
                </div>
                {catalog && !catalog.acceptingOrders && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-relaxed">
                    {catalog.settings.closedMessageFa || 'سفارش‌گیری آنلاین این شعبه در حال حاضر غیرفعال است.'}
                  </div>
                )}
                {catalog && catalog.settings.minOrderRial > 0 && cartSummary.subtotalRial < catalog.settings.minOrderRial && (
                  <p className="text-[11px] text-amber-800">
                    حداقل مبلغ سفارش {formatMoneyFa(catalog.settings.minOrderRial, currencyMode)} است.
                  </p>
                )}
                <button
                  type="button"
                  disabled={!catalog?.acceptingOrders}
                  onClick={() => {
                    setCheckoutError(null);
                    setCartOpen(false);
                    setView('checkout');
                    if (typeof window !== 'undefined') {
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  }}
                  className="w-full py-3.5 rounded-xl text-sm font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{ backgroundColor: primaryInk, color: '#FAF6EF' }}
                >
                  {catalog && !catalog.acceptingOrders
                    ? 'سفارش‌گیری در حال حاضر بسته است'
                    : 'ادامه و تکمیل سفارش'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= QUIET EDITORIAL FOOTER ================= */}
      <footer className="border-t border-stone-900/10 py-6 text-center text-xs opacity-70">
        <div className="max-w-6xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div>{catalog?.appearance.cafeNameFa || 'نان، شیرینی و کافه گاتان'}</div>
          <div className="flex items-center gap-4">
            {catalog?.appearance.phoneDisplay && (
              <a
                href={`tel:${catalog.appearance.phoneDisplay.replace(/[^+\d]/g, '')}`}
                className="inline-flex items-center gap-1 hover:underline"
                dir="ltr"
              >
                <Phone className="w-3.5 h-3.5" />
                {catalog.appearance.phoneDisplay}
              </a>
            )}
            <a href="/menu" className="hover:underline">
              منوی دیجیتال
            </a>
            <button type="button" onClick={() => navigateTo('track')} className="hover:underline cursor-pointer">
              پیگیری سفارش
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
