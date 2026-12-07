/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GATTAN Slide-Over Shopping Cart Drawer (Single-Page Storefront)
 * Stitch Design System: Warm Ivory (#F7F1E7), Pure White (#FFFFFF), Soft Beige (#E8D8C3),
 * Chocolate Brown (#493126), 1px #D7C5B0 hairlines, zero glassmorphism.
 * Respects branch-level `allowPromoCodes` master switch (hides promo box when disabled).
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Minus,
  Plus,
  ShoppingBag,
  Tag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import type { CurrencyDisplayMode } from '../../shared/currency';
import type {
  PromoValidationResult,
  PublicShopCatalogPayload,
  PublicShopProduct,
} from '../../shared/onlineStore';
import {
  resolveCategoryStudioArtwork,
  sanitizeEditorialImageUrl,
} from '../PublicEditorialVisuals';
import {
  SHOP_COPY,
  formatShopDigits,
  formatShopMoney,
  type ShopLang,
} from './shopI18n';

export interface DrawerCartEntry {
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

interface StorefrontCartDrawerProps {
  open: boolean;
  onClose: () => void;
  catalog: PublicShopCatalogPayload | null;
  lang: ShopLang;
  currencyMode: CurrencyDisplayMode;
  items: DrawerCartEntry[];
  subtotalRial: number;
  packagingFeeRial: number;
  discountRial: number;
  remainingForFreeDelivery: number;
  appliedPromo: PromoValidationResult | null;
  promoLoading: boolean;
  promoError: string | null;
  onValidatePromo: (code: string) => void;
  onClearPromo: () => void;
  onUpdateQty: (key: string, delta: number) => void;
  onRemoveItem: (key: string) => void;
  onClearCart: () => void;
  onOpenProduct: (product: PublicShopProduct) => void;
  onProceedCheckout: () => void;
}

export const StorefrontCartDrawer: React.FC<StorefrontCartDrawerProps> = ({
  open,
  onClose,
  catalog,
  lang,
  currencyMode,
  items,
  subtotalRial,
  packagingFeeRial,
  discountRial,
  remainingForFreeDelivery,
  appliedPromo,
  promoLoading,
  promoError,
  onValidatePromo,
  onClearPromo,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  onOpenProduct,
  onProceedCheckout,
}) => {
  const t = SHOP_COPY[lang];
  const [promoInput, setPromoInput] = useState('');
  const allowPromoCodes = catalog?.settings?.allowPromoCodes !== false;
  const freeThresholdRial = catalog?.settings?.deliveryFreeAboveRial || 0;
  const estimatedTotal = Math.max(0, subtotalRial + packagingFeeRial - discountRial);
  const itemsCount = items.reduce((s, c) => s + c.quantity, 0);

  const drawerNode = (
    <AnimatePresence>
      {open && (
        <div
          dir={lang === 'fa' ? 'rtl' : 'ltr'}
          className="fixed inset-0 z-[220] flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label={t.cartTitle}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-[#2B170D]/50"
          />

          <motion.aside
            initial={{ x: lang === 'fa' ? '-100%' : '100%' }}
            animate={{ x: 0 }}
            exit={{ x: lang === 'fa' ? '-100%' : '100%' }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className={`relative z-10 w-full max-w-[430px] h-full bg-[#F7F1E7] ${
              lang === 'fa' ? 'border-r' : 'border-l'
            } border-[#D7C5B0] flex flex-col text-[#2B170D]`}
          >
            {/* Header */}
            <div className="px-5 py-4 bg-[#FFFFFF] border-b border-[#D7C5B0] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5">
                <ShoppingBag className="w-5 h-5 text-[#493126]" />
                <h2 className="text-[16px] font-bold text-[#493126]">
                  {t.cartTitle}
                  {itemsCount > 0 && (
                    <span className="mx-1.5 text-[12.5px] font-semibold text-[#835426] tabular-nums">
                      ({formatShopDigits(itemsCount, lang)})
                    </span>
                  )}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearCart}
                    className="text-[11.5px] font-semibold text-[#5B4135] hover:text-[#BA1A1A] cursor-pointer px-2 py-1"
                  >
                    {t.clearCart}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="w-9 h-9 rounded-lg bg-[#F2E9DC] text-[#493126] hover:bg-[#E8D8C3] flex items-center justify-center cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Free Delivery Progress Strip */}
            {items.length > 0 && freeThresholdRial > 0 && (
              <div className="px-5 py-2.5 bg-[#FBF7F0] border-b border-[#D7C5B0] text-[12px] flex items-center gap-2 text-[#493126]">
                <Truck className="w-4 h-4 text-[#835426] shrink-0" />
                {remainingForFreeDelivery === 0 ? (
                  <span className="font-semibold text-[#30321D]">{t.freeDeliveryUnlocked}</span>
                ) : (
                  <span>
                    {t.remainingFreeDeliveryPrefix}{' '}
                    <strong className="tabular-nums">
                      {formatShopMoney(remainingForFreeDelivery, currencyMode, lang)}
                    </strong>
                  </span>
                )}
              </div>
            )}

            {/* Cart Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {items.length === 0 ? (
                <div className="py-16 text-center space-y-4">
                  <div className="w-16 h-16 mx-auto rounded-2xl bg-[#F2E9DC] border border-[#D7C5B0] flex items-center justify-center text-[#835426]">
                    <ShoppingBag className="w-7 h-7" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-[16px] font-bold text-[#493126]">{t.cartEmptyTitle}</h3>
                    <p className="text-[13px] text-[#5B4135] leading-6 max-w-xs mx-auto">
                      {t.cartEmptyDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-5 py-2.5 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] text-[13px] font-semibold cursor-pointer"
                  >
                    {t.continueShopping}
                  </button>
                </div>
              ) : (
                <>
                  {items.map((c) => {
                    const optDelta = c.selectedOptionLabels.reduce((s, o) => s + o.priceDeltaRial, 0);
                    const lineBase = (c.saleTypeBasePriceRial + optDelta) * c.quantity;
                    const linePkg = (c.packagingFeeRial || 0) * c.quantity;
                    const lineTotal = lineBase + linePkg;
                    const fallbackArt = resolveCategoryStudioArtwork(c.product.nameFa, '');
                    const thumb = sanitizeEditorialImageUrl(c.product.imageUrl, fallbackArt.src);
                    const prodName =
                      lang === 'en' ? c.product.nameEn || c.product.nameFa : c.product.nameFa;

                    return (
                      <div
                        key={c.key}
                        className="p-3.5 rounded-xl bg-[#FFFFFF] border border-[#D7C5B0] flex gap-3"
                      >
                        <img
                          src={thumb}
                          alt={prodName}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            const img = e.currentTarget;
                            if (img.dataset.fallbackApplied === '1') return;
                            img.dataset.fallbackApplied = '1';
                            img.src = fallbackArt.fallbackSrc;
                          }}
                          onClick={() => {
                            onClose();
                            onOpenProduct(c.product);
                          }}
                          className="w-16 h-16 rounded-lg object-cover bg-[#F2E9DC] shrink-0 cursor-pointer border border-[#D7C5B0]/60"
                        />
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenProduct(c.product);
                              }}
                              className="text-[13.5px] font-bold text-[#2B170D] hover:text-[#493126] text-start line-clamp-1 cursor-pointer"
                            >
                              {prodName}
                            </button>
                            <button
                              type="button"
                              onClick={() => onRemoveItem(c.key)}
                              className="text-[#5B4135] hover:text-[#BA1A1A] p-0.5 cursor-pointer shrink-0"
                              aria-label="Remove"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {(c.saleTypeTitle || c.packagingTitle) && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#5B4135]">
                              {c.saleTypeTitle && (
                                <span className="px-1.5 py-0.5 rounded bg-[#F2E9DC] text-[#493126] font-semibold">
                                  {c.saleTypeTitle}
                                </span>
                              )}
                              {c.packagingTitle && (
                                <span>
                                  {c.packagingTitle}
                                  {linePkg > 0
                                    ? ` (+${formatShopMoney(linePkg, currencyMode, lang)})`
                                    : ''}
                                </span>
                              )}
                            </div>
                          )}

                          {c.selectedOptionLabels.length > 0 && (
                            <div className="text-[11px] text-[#5B4135]">
                              {c.selectedOptionLabels.map((o) => o.choiceLabel).join(' · ')}
                            </div>
                          )}

                          {c.itemNote && (
                            <div className="text-[11px] text-[#835426] italic">
                              “{c.itemNote}”
                            </div>
                          )}

                          <div className="pt-1 flex items-center justify-between gap-2">
                            <div className="inline-flex items-center gap-1 bg-[#FBF7F0] border border-[#D7C5B0] rounded-lg p-0.5">
                              <button
                                type="button"
                                onClick={() => onUpdateQty(c.key, 1)}
                                className="w-7 h-7 rounded-md bg-[#493126] text-[#F7F1E7] flex items-center justify-center cursor-pointer"
                                aria-label="+"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                              <span className="min-w-[24px] text-center text-[12.5px] font-bold tabular-nums">
                                {formatShopDigits(c.quantity, lang)}
                              </span>
                              <button
                                type="button"
                                onClick={() => onUpdateQty(c.key, -1)}
                                className="w-7 h-7 rounded-md bg-[#FFFFFF] border border-[#D7C5B0] text-[#493126] flex items-center justify-center cursor-pointer"
                                aria-label="-"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <span className="text-[13.5px] font-bold text-[#493126] tabular-nums">
                              {formatShopMoney(lineTotal, currencyMode, lang)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {/* Real Promo Code Box (Hidden automatically when branch allowPromoCodes === false) */}
                  {allowPromoCodes && (
                    <div className="p-3.5 rounded-xl bg-[#FBF7F0] border border-[#D7C5B0] space-y-2">
                      <div className="flex items-center gap-1.5 text-[12px] font-bold text-[#493126]">
                        <Tag className="w-3.5 h-3.5 text-[#835426]" />
                        <span>{t.promoCodeLabel}</span>
                      </div>

                      {appliedPromo?.valid ? (
                        <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#E4E4C6] text-[#30321D] text-[12px]">
                          <div className="flex items-center gap-1.5 font-semibold min-w-0">
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span className="truncate">
                              <strong className="gattan-mono">{appliedPromo.code}</strong> · −
                              {formatShopMoney(discountRial, currencyMode, lang)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onClearPromo();
                              setPromoInput('');
                            }}
                            className="text-[11px] font-bold underline cursor-pointer shrink-0"
                          >
                            {t.removePromo}
                          </button>
                        </div>
                      ) : (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            onValidatePromo(promoInput);
                          }}
                          className="flex items-center gap-2"
                        >
                          <input
                            type="text"
                            dir="ltr"
                            value={promoInput}
                            onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                            placeholder={t.promoPlaceholder}
                            className="flex-1 h-10 px-3 rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[12.5px] gattan-mono uppercase focus:outline-none focus:border-[#493126]"
                          />
                          <button
                            type="submit"
                            disabled={promoLoading || !promoInput.trim()}
                            className="h-10 px-4 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] text-[12px] font-bold cursor-pointer disabled:opacity-50 shrink-0"
                          >
                            {promoLoading ? '...' : t.applyPromo}
                          </button>
                        </form>
                      )}

                      {promoError && (
                        <p className="text-[11.5px] font-medium text-[#BA1A1A]">{promoError}</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer Totals & Checkout CTA */}
            {items.length > 0 && (
              <div className="p-5 bg-[#FFFFFF] border-t border-[#D7C5B0] space-y-3 shrink-0">
                <div className="space-y-1.5 text-[12.5px]">
                  <div className="flex justify-between text-[#5B4135]">
                    <span>{t.subtotalLabel}</span>
                    <span className="tabular-nums font-medium">
                      {formatShopMoney(subtotalRial, currencyMode, lang)}
                    </span>
                  </div>
                  {packagingFeeRial > 0 && (
                    <div className="flex justify-between text-[#5B4135]">
                      <span>{t.packagingLabel}</span>
                      <span className="tabular-nums font-medium">
                        {formatShopMoney(packagingFeeRial, currencyMode, lang)}
                      </span>
                    </div>
                  )}
                  {discountRial > 0 && appliedPromo?.valid && (
                    <div className="flex justify-between font-semibold text-[#474832]">
                      <span>
                        {t.discountLabel} ({appliedPromo.code})
                      </span>
                      <span className="tabular-nums">
                        − {formatShopMoney(discountRial, currencyMode, lang)}
                      </span>
                    </div>
                  )}
                  <div className="pt-2 border-t border-[#D7C5B0] flex justify-between text-[15px] font-bold text-[#493126]">
                    <span>{t.estimatedTotal}</span>
                    <span className="tabular-nums">
                      {formatShopMoney(estimatedTotal, currencyMode, lang)}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5B4135]">{t.deliveryAtCheckout}</p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onProceedCheckout();
                  }}
                  className="w-full min-h-[48px] px-5 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] text-[14px] font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>{t.proceedCheckout}</span>
                  {lang === 'fa' ? (
                    <ArrowLeft className="w-4 h-4" />
                  ) : (
                    <ArrowRight className="w-4 h-4" />
                  )}
                </button>
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(drawerNode, document.body) : drawerNode;
};
