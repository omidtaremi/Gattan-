/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GATTAN Storefront Shell (Single-Page Bilingual FA/EN):
 *  - Announcement Bar (connected to real branch settings / free delivery / hours)
 *  - Desktop Sticky h-20 Header & Mobile Sticky h-16 Header (crisp 1px #D7C5B0, zero backdrop-blur)
 *  - Bilingual FA/EN Switch (RTL/LTR)
 *  - Mobile 4-Item Fixed Bottom Navigation Bar (Home, Catalog, Wishlist, Cart)
 *  - Dark Chocolate (#493126) Editorial Footer with real branch metadata
 */

import React, { useState } from 'react';
import {
  ChevronDown,
  Globe,
  Heart,
  Home,
  LayoutGrid,
  MapPin,
  Menu,
  PackageSearch,
  Search,
  ShoppingBag,
  User,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { GattanBrandLockup, GattanBrandMark } from '../GattanBrandMark';
import { PWAInstallButton } from '../ui/PWAInstallButton';
import type {
  PublicShopCatalogPayload,
  ShopCustomerProfile,
} from '../../shared/onlineStore';
import {
  SHOP_COPY,
  formatShopDigits,
  formatShopMoney,
  type ShopLang,
} from './shopI18n';

export type StorefrontViewMode =
  | 'home'
  | 'catalog'
  | 'product'
  | 'wishlist'
  | 'cart'
  | 'checkout'
  | 'confirmation'
  | 'track';

interface StorefrontHeaderProps {
  catalog: PublicShopCatalogPayload | null;
  lang: ShopLang;
  onToggleLang: () => void;
  view: StorefrontViewMode;
  activeCategoryId: string;
  onlyWishlisted: boolean;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSubmitSearch: () => void;
  cartCount: number;
  wishlistCount: number;
  customer: ShopCustomerProfile | null;
  branches: Array<{ id: string; name: string; slug: string }>;
  selectedBranch: string;
  onSelectBranch: (slugOrId: string) => void;
  onOpenNearestBranch: () => void;
  onNavigateView: (view: StorefrontViewMode) => void;
  onOpenCartDrawer: () => void;
  onToggleWishlistFilter: () => void;
  onSelectCategoryNav: (categoryId: string) => void;
  onScrollToSection: (sectionId: 'top' | 'catalog' | 'story' | 'gallery') => void;
  onOpenCustomerModal: () => void;
  onOpenDigitalMenu: () => void;
  onOpenErpPortal?: () => void;
}

export const StorefrontHeader: React.FC<StorefrontHeaderProps> = ({
  catalog,
  lang,
  onToggleLang,
  view,
  activeCategoryId,
  onlyWishlisted,
  searchQuery,
  onSearchChange,
  onSubmitSearch,
  cartCount,
  wishlistCount,
  customer,
  branches,
  selectedBranch,
  onSelectBranch,
  onOpenNearestBranch,
  onNavigateView,
  onOpenCartDrawer,
  onToggleWishlistFilter,
  onSelectCategoryNav,
  onScrollToSection,
  onOpenCustomerModal,
  onOpenDigitalMenu,
}) => {
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const t = SHOP_COPY[lang];

  const settings = catalog?.settings;
  const currencyMode = settings?.currencyMode || 'toman';
  const topCategories = (catalog?.categories || []).slice(0, 5);

  const announcementText = (() => {
    if (lang === 'fa' && settings?.storeNoticeFa?.trim()) return settings.storeNoticeFa.trim();
    if (settings?.deliveryFreeAboveRial && settings.deliveryFreeAboveRial > 0) {
      return `${t.freeDeliveryAbove} ${formatShopMoney(settings.deliveryFreeAboveRial, currencyMode, lang)}`;
    }
    if (settings?.openHour && settings?.closeHour && settings.openHour !== settings.closeHour) {
      return `${t.freshDaily} · ${t.orderHours} ${formatShopDigits(settings.openHour, lang)} - ${formatShopDigits(settings.closeHour, lang)}`;
    }
    return lang === 'fa'
      ? 'گاتان — نانوایی دست‌ساز، شیرینی، فینگرفود و کافه تخصصی شیراز'
      : 'GATTAN — Artisan Bakery, Pâtisserie, Fingerfood & Specialty Café in Shiraz';
  })();

  const storeClosedNotice =
    catalog && (!catalog.storeEnabled || !catalog.acceptingOrders)
      ? (lang === 'fa' && settings?.closedMessageFa) || t.storeClosedFallback
      : null;

  return (
    <>
      {/* Slim Editorial Announcement Bar */}
      <div className="bg-[#493126] text-[#F7F1E7] border-b border-[#5B4135]/40">
        <div className="max-w-[1280px] mx-auto px-4 lg:px-8 py-1.5 lg:py-2 flex items-center justify-between gap-3 text-[11px] lg:text-[12px] font-medium">
          <div className="flex items-center gap-2 min-w-0 truncate">
            <span className="truncate">{storeClosedNotice || announcementText}</span>
          </div>

          <div className="hidden md:flex items-center gap-4 shrink-0 text-[#E8D8C3]">
            <button
              type="button"
              onClick={onOpenNearestBranch}
              className="inline-flex items-center gap-1 hover:text-[#F7F1E7] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MapPin className="w-3.5 h-3.5 text-[#B98250]" />
              <span>{catalog?.branchName || t.selectBranch}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateView('track')}
              className="hover:text-[#F7F1E7] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {t.trackOrder}
            </button>
            <button
              type="button"
              onClick={onOpenDigitalMenu}
              className="hover:text-[#F7F1E7] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {t.digitalMenu}
            </button>
          </div>
        </div>
      </div>

      {/* Main Sticky Header (Solid Warm Ivory — Zero backdrop-blur per DESIGN.md) */}
      <header className="sticky top-0 z-40 bg-[#F7F1E7] border-b border-[#D7C5B0]">
        {/* DESKTOP HEADER (>= lg, h-20) */}
        <div className="hidden lg:flex max-w-[1280px] mx-auto px-8 h-20 items-center justify-between gap-5">
          <button
            type="button"
            onClick={() => onScrollToSection('top')}
            className="shrink-0 cursor-pointer focus:outline-none"
            aria-label={t.brandFa}
          >
            <GattanBrandLockup
              size="md"
              variant="light"
              titleFa={lang === 'en' ? 'GATTAN' : 'گاتان'}
              titleEn={lang === 'en' ? 'SHIRAZ' : 'GATTAN'}
            />
          </button>

          {/* Primary Single-Page Navigation */}
          <nav aria-label={t.categories} className="flex items-center gap-5 min-w-0">
            <button
              type="button"
              onClick={() => {
                onSelectCategoryNav('all');
              }}
              className={`text-[13.5px] font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                view === 'home' && activeCategoryId === 'all' && !onlyWishlisted
                  ? 'text-[#493126] underline decoration-[#B98250] decoration-2 underline-offset-8'
                  : 'text-[#5B4135] hover:text-[#493126]'
              }`}
            >
              {t.allProducts}
            </button>
            {topCategories.slice(0, 4).map((cat) => {
              const isActive = view === 'home' && activeCategoryId === cat.id && !onlyWishlisted;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => onSelectCategoryNav(cat.id)}
                  className={`text-[13.5px] font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-[#493126] underline decoration-[#B98250] decoration-2 underline-offset-8'
                      : 'text-[#5B4135] hover:text-[#493126]'
                  }`}
                >
                  {lang === 'en' ? cat.nameEn || cat.nameFa : cat.nameFa}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => onScrollToSection('story')}
              className="text-[13.5px] font-semibold text-[#5B4135] hover:text-[#493126] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {t.ourStory}
            </button>
          </nav>

          {/* Action Cluster: Search, Language Toggle, Wishlist, Account, Cart */}
          <div className="flex items-center gap-2 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSubmitSearch();
              }}
              className="relative w-44 xl:w-52"
            >
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t.searchPlaceholder}
                className={`w-full h-10 ${lang === 'fa' ? 'pr-9 pl-3' : 'pl-9 pr-3'} rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[12.5px] text-[#2B170D] placeholder-[#5B4135]/70 focus:outline-none focus:border-[#493126] transition-colors`}
              />
              <Search
                className={`w-4 h-4 text-[#5B4135] absolute ${lang === 'fa' ? 'right-3' : 'left-3'} top-1/2 -translate-y-1/2 pointer-events-none`}
              />
            </form>

            {/* FA/EN Language Toggle */}
            <button
              type="button"
              onClick={onToggleLang}
              className="h-10 px-3 rounded-lg bg-[#FBF7F0] border border-[#D7C5B0] text-[#493126] hover:bg-[#E8D8C3] transition-colors inline-flex items-center gap-1.5 text-[12px] font-bold cursor-pointer whitespace-nowrap shrink-0"
              aria-label={lang === 'fa' ? 'Switch to English' : 'تغییر زبان به فارسی'}
              title={lang === 'fa' ? 'English' : 'فارسی'}
            >
              <Globe className="w-3.5 h-3.5 text-[#835426]" />
              <span>{lang === 'fa' ? 'EN' : 'فا'}</span>
            </button>

            {/* Wishlist Filter Button */}
            <button
              type="button"
              onClick={onToggleWishlistFilter}
              className={`relative w-10 h-10 rounded-lg border flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0 ${
                onlyWishlisted
                  ? 'bg-[#493126] text-[#F7F1E7] border-[#493126]'
                  : 'bg-[#FFFFFF] text-[#493126] border-[#D7C5B0] hover:bg-[#E8D8C3]'
              }`}
              title={t.wishlist}
              aria-label={t.wishlist}
            >
              <Heart className={`w-[17px] h-[17px] ${wishlistCount > 0 ? 'fill-current' : ''}`} />
              {wishlistCount > 0 && (
                <span className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#B98250] text-[#FFFFFF] text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {formatShopDigits(wishlistCount, lang)}
                </span>
              )}
            </button>

            {/* Customer Account Button */}
            <button
              type="button"
              onClick={onOpenCustomerModal}
              className="h-10 px-3 rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[#493126] hover:bg-[#E8D8C3] transition-colors duration-150 inline-flex items-center gap-1.5 text-[12.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              title={t.account}
            >
              <User className="w-4 h-4 text-[#835426]" />
              <span className="max-w-[90px] truncate">
                {customer ? customer.fullName || t.account : t.loginAccount}
              </span>
            </button>

            {/* Cart Drawer Trigger */}
            <button
              type="button"
              onClick={onOpenCartDrawer}
              className="h-10 px-3.5 rounded-lg bg-[#493126] hover:bg-[#835426] text-[#F7F1E7] transition-colors duration-150 inline-flex items-center gap-2 text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>{t.cart}</span>
              <span className="min-w-[21px] h-[21px] px-1.5 rounded-full bg-[#F7F1E7] text-[#493126] text-[11px] font-bold inline-flex items-center justify-center tabular-nums">
                {formatShopDigits(cartCount, lang)}
              </span>
            </button>
          </div>
        </div>

        {/* MOBILE HEADER (< lg, h-16) */}
        <div className="flex lg:hidden px-4 h-16 items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="w-10 h-10 rounded-lg flex items-center justify-center text-[#493126] hover:bg-[#E8D8C3] transition-colors cursor-pointer shrink-0"
              aria-label="Menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => onScrollToSection('top')}
              className="cursor-pointer focus:outline-none truncate"
              aria-label={t.brandFa}
            >
              <GattanBrandLockup
                size="sm"
                variant="light"
                titleFa={lang === 'en' ? 'GATTAN' : 'گاتان'}
                titleEn={lang === 'en' ? 'SHIRAZ' : 'GATTAN'}
              />
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleLang}
              className="h-10 px-2.5 rounded-lg border border-[#D7C5B0] bg-[#FBF7F0] text-[#493126] text-[12px] font-bold flex items-center justify-center cursor-pointer"
              aria-label={lang === 'fa' ? 'English' : 'فارسی'}
            >
              {lang === 'fa' ? 'EN' : 'فا'}
            </button>

            <button
              type="button"
              onClick={() => setMobileSearchOpen((v) => !v)}
              className="w-10 h-10 rounded-lg border border-[#D7C5B0] bg-[#FFFFFF] text-[#493126] flex items-center justify-center cursor-pointer"
              aria-label={t.searchBtn}
            >
              {mobileSearchOpen ? <X className="w-[18px] h-[18px]" /> : <Search className="w-[18px] h-[18px]" />}
            </button>

            <button
              type="button"
              onClick={onOpenCartDrawer}
              className="relative w-10 h-10 rounded-lg bg-[#493126] text-[#F7F1E7] flex items-center justify-center cursor-pointer"
              aria-label={t.cart}
            >
              <ShoppingBag className="w-[18px] h-[18px]" />
              {cartCount > 0 && (
                <span className="absolute -top-1 -left-1 min-w-[19px] h-[19px] px-1 rounded-full bg-[#B98250] text-[#FFFFFF] text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {formatShopDigits(cartCount, lang)}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Mobile Expandable Search Row */}
        {mobileSearchOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setMobileSearchOpen(false);
              onSubmitSearch();
            }}
            className="lg:hidden px-4 pb-3 bg-[#F7F1E7] border-t border-[#D7C5B0]/60 pt-2.5 flex items-center gap-2"
          >
            <div className="relative flex-1">
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t.searchPlaceholder}
                className={`w-full h-11 ${lang === 'fa' ? 'pr-10 pl-3' : 'pl-10 pr-3'} rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[14px] text-[#2B170D] focus:outline-none focus:border-[#493126]`}
              />
              <Search
                className={`w-4 h-4 text-[#5B4135] absolute ${lang === 'fa' ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 pointer-events-none`}
              />
            </div>
            <button
              type="submit"
              className="h-11 px-4 rounded-lg bg-[#493126] text-[#F7F1E7] text-[13px] font-semibold cursor-pointer shrink-0"
            >
              {t.searchBtn}
            </button>
          </form>
        )}
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#2B170D]/45"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[84%] max-w-[320px] bg-[#F7F1E7] border-l border-[#D7C5B0] h-full flex flex-col justify-between overflow-y-auto">
            <div className="p-5 space-y-6">
              <div className="flex items-center justify-between border-b border-[#D7C5B0] pb-4">
                <GattanBrandLockup
                  size="sm"
                  variant="light"
                  titleFa={lang === 'en' ? 'GATTAN' : 'گاتان'}
                  titleEn={lang === 'en' ? 'SHIRAZ' : 'GATTAN'}
                />
                <button
                  type="button"
                  onClick={() => setMobileDrawerOpen(false)}
                  className="w-10 h-10 rounded-lg bg-[#F2E9DC] text-[#493126] flex items-center justify-center cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Branch Selector */}
              <div className="p-3.5 rounded-xl bg-[#FBF7F0] border border-[#D7C5B0] space-y-2.5">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[#5B4135]">
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-[#835426]" />
                    {t.activeBranch}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileDrawerOpen(false);
                      onOpenNearestBranch();
                    }}
                    className="text-[#835426] underline cursor-pointer"
                  >
                    {t.nearestBranch}
                  </button>
                </div>
                {branches.length > 1 ? (
                  <div className="relative">
                    <select
                      value={selectedBranch || catalog?.branchSlug || ''}
                      onChange={(e) => {
                        onSelectBranch(e.target.value);
                        setMobileDrawerOpen(false);
                      }}
                      className="w-full h-10 px-3 rounded-lg bg-[#FFFFFF] border border-[#D7C5B0] text-[13px] font-semibold text-[#2B170D] appearance-none"
                    >
                      {branches.map((b) => (
                        <option key={b.id} value={b.slug || b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-[#5B4135] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                ) : (
                  <div className="text-[14px] font-semibold text-[#493126]">
                    {catalog?.branchName || (lang === 'fa' ? 'شعبه مرکزی شیراز' : 'Shiraz Main Branch')}
                  </div>
                )}
              </div>

              {/* Quick Links */}
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    onScrollToSection('top');
                    setMobileDrawerOpen(false);
                  }}
                  className="w-full min-h-[44px] px-3 rounded-lg flex items-center gap-3 text-[14px] font-semibold text-[#2B170D] hover:bg-[#E8D8C3] cursor-pointer"
                >
                  <Home className="w-4 h-4 text-[#835426]" />
                  <span>{t.home}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectCategoryNav('all');
                    setMobileDrawerOpen(false);
                  }}
                  className="w-full min-h-[44px] px-3 rounded-lg flex items-center gap-3 text-[14px] font-semibold text-[#2B170D] hover:bg-[#E8D8C3] cursor-pointer"
                >
                  <LayoutGrid className="w-4 h-4 text-[#835426]" />
                  <span>{t.allProducts}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateView('track');
                    setMobileDrawerOpen(false);
                  }}
                  className="w-full min-h-[44px] px-3 rounded-lg flex items-center gap-3 text-[14px] font-semibold text-[#2B170D] hover:bg-[#E8D8C3] cursor-pointer"
                >
                  <PackageSearch className="w-4 h-4 text-[#835426]" />
                  <span>{t.trackOrder}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    onOpenCustomerModal();
                  }}
                  className="w-full min-h-[44px] px-3 rounded-lg flex items-center gap-3 text-[14px] font-semibold text-[#2B170D] hover:bg-[#E8D8C3] cursor-pointer"
                >
                  <User className="w-4 h-4 text-[#835426]" />
                  <span>
                    {customer
                      ? `${t.account} (${customer.fullName || customer.mobile})`
                      : t.loginAccount}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    onOpenDigitalMenu();
                  }}
                  className="w-full min-h-[44px] px-3 rounded-lg flex items-center gap-3 text-[14px] font-semibold text-[#2B170D] hover:bg-[#E8D8C3] cursor-pointer"
                >
                  <UtensilsCrossed className="w-4 h-4 text-[#835426]" />
                  <span>{t.digitalMenu}</span>
                </button>
              </div>

              {/* Categories */}
              {(catalog?.categories || []).length > 0 && (
                <div className="space-y-1 pt-2 border-t border-[#D7C5B0]">
                  <p className="text-[11px] font-semibold text-[#835426] px-2 mb-2">{t.categories}</p>
                  {(catalog?.categories || []).map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        onSelectCategoryNav(cat.id);
                        setMobileDrawerOpen(false);
                      }}
                      className="w-full min-h-[42px] px-3 rounded-lg flex items-center justify-between text-[14px] font-medium text-[#2B170D] hover:bg-[#E8D8C3] cursor-pointer"
                    >
                      <span>{lang === 'en' ? cat.nameEn || cat.nameFa : cat.nameFa}</span>
                      <span className="text-[12px] text-[#5B4135] tabular-nums">
                        {formatShopDigits(cat.productCount, lang)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="p-5 border-t border-[#D7C5B0] bg-[#F2E9DC] flex items-center justify-between gap-2">
              <PWAInstallButton compact />
              <span className="text-[11px] text-[#5B4135]">{t.onlineShop}</span>
            </div>
          </aside>
        </div>
      )}
    </>
  );
};

interface MobileBottomNavProps {
  lang: ShopLang;
  view: StorefrontViewMode;
  onlyWishlisted: boolean;
  cartCount: number;
  wishlistCount: number;
  onScrollHome: () => void;
  onScrollCatalog: () => void;
  onToggleWishlist: () => void;
  onOpenCart: () => void;
}

export const StorefrontMobileBottomNav: React.FC<MobileBottomNavProps> = ({
  lang,
  view,
  onlyWishlisted,
  cartCount,
  wishlistCount,
  onScrollHome,
  onScrollCatalog,
  onToggleWishlist,
  onOpenCart,
}) => {
  if (view === 'checkout') {
    return null;
  }

  const t = SHOP_COPY[lang];

  const items = [
    { id: 'home', label: t.home, icon: Home, active: view === 'home' && !onlyWishlisted, onClick: onScrollHome },
    { id: 'catalog', label: t.products, icon: LayoutGrid, active: false, onClick: onScrollCatalog },
    { id: 'wishlist', label: t.saved, icon: Heart, badge: wishlistCount, active: onlyWishlisted, onClick: onToggleWishlist },
    { id: 'cart', label: t.cart, icon: ShoppingBag, badge: cartCount, active: false, onClick: onOpenCart },
  ];

  return (
    <nav
      aria-label="Mobile Navigation"
      className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-16 bg-[#FFFFFF] border-t border-[#D7C5B0] grid grid-cols-4 items-center px-2"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={item.onClick}
            className={`relative h-full flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
              item.active ? 'text-[#493126]' : 'text-[#5B4135]'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <Icon className={`w-5 h-5 ${item.active ? 'stroke-[2.4]' : 'stroke-[1.8]'}`} />
              {item.badge !== undefined && item.badge > 0 && (
                <span className="absolute -top-1.5 -left-2.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#B98250] text-[#FFFFFF] text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {formatShopDigits(item.badge, lang)}
                </span>
              )}
            </span>
            <span className={`text-[11px] leading-none ${item.active ? 'font-bold' : 'font-medium'}`}>
              {item.label}
            </span>
            {item.active && (
              <span className="w-5 h-0.5 rounded-full bg-[#B98250] absolute top-0" />
            )}
          </button>
        );
      })}
    </nav>
  );
};

interface StorefrontFooterProps {
  catalog: PublicShopCatalogPayload | null;
  lang: ShopLang;
  onScrollToCatalog: () => void;
  onNavigateTrack: () => void;
  onOpenDigitalMenu: () => void;
  onOpenErpPortal?: () => void;
}

export const StorefrontFooter: React.FC<StorefrontFooterProps> = ({
  catalog,
  lang,
  onScrollToCatalog,
  onNavigateTrack,
  onOpenDigitalMenu,
  onOpenErpPortal,
}) => {
  const t = SHOP_COPY[lang];
  const appearance = catalog?.appearance;
  const settings = catalog?.settings;
  const address =
    (lang === 'en'
      ? appearance?.addressEn?.trim() || appearance?.addressFa?.trim() || settings?.pickupAddressFa?.trim()
      : appearance?.addressFa?.trim() || settings?.pickupAddressFa?.trim()) ||
    (lang === 'fa'
      ? 'شیراز، فروشگاه نان و شیرینی گاتان'
      : 'Shiraz, GATTAN Artisan Bakery & Café');
  const hours =
    (lang === 'en'
      ? appearance?.hoursEn?.trim() || appearance?.hoursFa?.trim()
      : appearance?.hoursFa?.trim()) ||
    (settings?.openHour && settings?.closeHour && settings.openHour !== settings.closeHour
      ? `${formatShopDigits(settings.openHour, lang)} - ${formatShopDigits(settings.closeHour, lang)}`
      : lang === 'fa'
      ? 'همه‌روزه از ۸:۰۰ تا ۲۲:۳۰'
      : 'Daily 08:00 – 22:30');
  const phone = appearance?.phoneDisplay || settings?.supportPhone || '';
  const instagram = (appearance?.instagramHandle || '').replace(/^@/, '').trim();

  return (
    <footer className="bg-[#493126] text-[#F7F1E7] border-t border-[#5B4135] pb-24 lg:pb-12">
      <div className="max-w-[1280px] mx-auto px-5 lg:px-8 pt-12 lg:pt-16 pb-10">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-8 lg:gap-10 pb-10 border-b border-[#E8D8C3]/20">
          {/* Brand Column */}
          <div className="lg:col-span-5 space-y-4">
            <div className="inline-flex items-center gap-3">
              <GattanBrandMark size={38} variant="dark" />
              <span className="gattan-brand-serif text-[20px] font-semibold tracking-[0.14em] text-[#F7F1E7]">
                GATTAN · گاتان
              </span>
            </div>
            <p className="text-[14px] leading-7 text-[#E8D8C3] max-w-md">
              {(lang === 'en' ? appearance?.taglineEn?.trim() : appearance?.taglineFa?.trim()) ||
                t.heroSubtitleDefault}
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <PWAInstallButton compact />
            </div>
          </div>

          {/* Address & Hours */}
          <div className="lg:col-span-3 space-y-2.5">
            <h3 className="text-[14px] font-semibold text-[#E8D8C3]">{t.addressAndHours}</h3>
            <p className="text-[14px] leading-6 text-[#F7F1E7]">{address}</p>
            <p className="text-[13px] leading-6 text-[#E8D8C3]">{hours}</p>
          </div>

          {/* Contact */}
          <div className="lg:col-span-2 space-y-2.5">
            <h3 className="text-[14px] font-semibold text-[#E8D8C3]">{t.contactUs}</h3>
            {phone && (
              <a
                href={`tel:${phone.replace(/[^\d+]/g, '')}`}
                dir="ltr"
                className={`block gattan-mono text-[13px] text-[#F7F1E7] hover:text-[#E8D8C3] ${
                  lang === 'fa' ? 'text-right' : 'text-left'
                }`}
              >
                {phone}
              </a>
            )}
            {instagram && (
              <a
                href={`https://instagram.com/${encodeURIComponent(instagram)}`}
                target="_blank"
                rel="noopener noreferrer"
                dir="ltr"
                className={`block gattan-mono text-[13px] text-[#E8D8C3] hover:text-[#F7F1E7] ${
                  lang === 'fa' ? 'text-right' : 'text-left'
                }`}
              >
                @{instagram}
              </a>
            )}
          </div>

          {/* Quick Navigation */}
          <div className="lg:col-span-2 space-y-2.5">
            <h3 className="text-[14px] font-semibold text-[#E8D8C3]">{t.quickLinks}</h3>
            <div className="flex flex-col items-start gap-2 text-[13px] text-[#F7F1E7]">
              <button
                type="button"
                onClick={onScrollToCatalog}
                className="hover:text-[#E8D8C3] cursor-pointer"
              >
                {t.onlineShop}
              </button>
              <button
                type="button"
                onClick={onOpenDigitalMenu}
                className="hover:text-[#E8D8C3] cursor-pointer"
              >
                {t.digitalMenu}
              </button>
              <button
                type="button"
                onClick={onNavigateTrack}
                className="hover:text-[#E8D8C3] cursor-pointer"
              >
                {t.trackOrder}
              </button>
              {onOpenErpPortal && (
                <button
                  type="button"
                  onClick={onOpenErpPortal}
                  className="text-[#E8D8C3]/80 hover:text-[#F7F1E7] cursor-pointer"
                >
                  {t.staffErp}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-[12px] text-[#E8D8C3]/85">
          <span>
            © {formatShopDigits(new Date().getFullYear(), lang)} {t.copyright}
          </span>
          <span className="gattan-brand-serif tracking-[0.16em] uppercase text-[11px]" dir="ltr">
            GATTAN · SHIRAZ ARTISAN BAKERY &amp; CAFÉ
          </span>
        </div>
      </div>
    </footer>
  );
};
