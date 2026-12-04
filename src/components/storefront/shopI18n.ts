/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Bilingual FA/EN dictionary & currency/digit helpers for GATTAN Online Shop.
 */

import { formatMoneyFa, rialToToman, toFaDigits, type CurrencyDisplayMode } from '../../shared/currency';

export type ShopLang = 'fa' | 'en';

export const SHOP_LANG_STORAGE_KEY = 'gattan_shop_lang';

export function readSavedShopLang(): ShopLang {
  if (typeof window === 'undefined') return 'fa';
  try {
    const val = localStorage.getItem(SHOP_LANG_STORAGE_KEY);
    if (val === 'en' || val === 'fa') return val;
  } catch {
    // ignore storage restriction
  }
  return 'fa';
}

export function saveShopLang(lang: ShopLang): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SHOP_LANG_STORAGE_KEY, lang);
  } catch {
    // ignore storage restriction
  }
}

export function formatShopDigits(value: string | number, lang: ShopLang): string {
  const str = String(value);
  return lang === 'fa' ? toFaDigits(str) : str;
}

export function formatShopMoney(
  rialAmount: number,
  mode: CurrencyDisplayMode,
  lang: ShopLang
): string {
  if (lang === 'fa') {
    return formatMoneyFa(rialAmount, mode);
  }
  const safe = Math.max(0, Math.round(Number(rialAmount) || 0));
  if (mode === 'rial') {
    return `${safe.toLocaleString('en-US')} IRR`;
  }
  const toman = rialToToman(safe);
  return `${toman.toLocaleString('en-US')} Toman`;
}

export const SHOP_COPY = {
  fa: {
    brandFa: 'گاتان',
    brandEn: 'GATTAN',
    allProducts: 'همه محصولات',
    categories: 'دسته‌بندی‌ها',
    ourStory: 'داستان ما',
    gallery: 'گالری گاتان',
    digitalMenu: 'منوی دیجیتال کافه',
    trackOrder: 'پیگیری سفارش',
    selectBranch: 'انتخاب شعبه',
    changeBranch: 'تغییر شعبه',
    nearestBranch: 'نزدیک‌ترین شعبه',
    activeBranch: 'شعبه فعال',
    searchPlaceholder: 'جست‌وجوی نان، شیرینی، فینگرفود، قهوه...',
    searchBtn: 'جست‌وجو',
    wishlist: 'علاقه‌مندی‌ها',
    account: 'حساب من',
    loginAccount: 'ورود / حساب',
    cart: 'سبد خرید',
    home: 'خانه',
    products: 'محصولات',
    saved: 'علاقه‌مندی',
    heroTitleLead: 'گاتان آواز خوش طعم‌ها؛',
    heroTitleAccent: 'نان و شیرینی دست‌ساز شیراز',
    heroSubtitleDefault:
      'تجربه‌ای تازه از نان‌های خمیرترش طبیعی، شیرینی‌های فرانسوی، فینگرفود مجلسی و قهوه تخصصی — پخت تازه هر روز و ارسال سریع در شیراز.',
    heroCtaShop: 'مشاهده و سفارش محصولات',
    heroCtaMenu: 'مشاهده منوی کافه',
    orderHours: 'ساعت سفارش',
    prepAvg: 'آماده‌سازی میانگین',
    minutes: 'دقیقه',
    freeDeliveryAbove: 'ارسال رایگان بالای',
    freshDaily: 'تازه‌پخت روزانه',
    readyProductsSuffix: 'محصول آماده سفارش',
    browseByCategory: 'انتخاب بر اساس دسته‌بندی',
    gattanCategories: 'دسته‌بندی‌های گاتان',
    viewAll: 'مشاهده همه',
    itemsCountSuffix: 'محصول',
    featuredEyebrow: 'منتخب سرآشپز و پرفروش‌ها',
    featuredTitle: 'پیشنهادهای امروز گاتان',
    catalogEyebrow: 'فروشگاه آنلاین گاتان',
    catalogTitle: 'کاتالوگ تازه امروز',
    onlyAvailable: 'فقط موجود',
    onlyWishlisted: 'علاقه‌مندی‌های من',
    resetFilters: 'پاک کردن فیلترها',
    allInCategory: 'همه زیرمجموعه‌ها',
    allCollections: 'همه موقعیت‌ها',
    consumptionOccasions: 'موقعیت مصرف',
    healthFiltersLabel: 'فیلتر سلامت‌محور و ویژگی‌های غذایی',
    attributesHeading: 'ویژگی‌های غذایی و معرفی محصول',
    prepTimeLabel: 'زمان آماده‌سازی',
    weightLabel: 'وزن / واحد',
    emptyCatalogTitle: 'محصولی با این فیلتر یافت نشد',
    emptyCatalogDesc: 'عبارت جست‌وجو یا فیلترهای انتخابی را تغییر دهید تا محصولات تازه امروز نمایش داده شوند.',
    unavailable: 'ناموجود',
    outOfHours: 'خارج از ساعت سفارش',
    gattanPick: 'پیشنهاد گاتان',
    fromPrice: 'از ',
    remainingSuffix: 'باقی‌مانده',
    selectAndBuy: 'انتخاب و افزودن',
    selectShort: 'انتخاب',
    addToCart: 'افزودن به سبد خرید',
    addShort: 'افزودن',
    storyEyebrow: 'داستان و فلسفه گاتان',
    storyTitle: 'هنر نانوایی دست‌ساز با خمیرترش طبیعی',
    storyBody:
      'در کارگاه گاتان، هر صبح پیش از طلوع آفتاب، خمیرهای ۲۴ ساعته با آرد گندم کامل و کره حیوانی تازه آماده می‌شوند تا عطر نان گرم، شیرینی فرانسوی و فینگرفودهای دست‌ساز، میزهای شما را در شیراز زیباتر کند.',
    pillar1Title: 'پخت تازه هر صبح',
    pillar1Desc: 'تخمیر طبیعی ۲۴ ساعته بدون افزودنی و نگهدارنده',
    pillar2Title: 'مواد اولیه منتخب',
    pillar2Desc: 'کره تازه، پسته اصیل و شکلات بلژیکی باکیفیت',
    pillar3Title: 'ارسال سریع و ایمن',
    pillar3Desc: 'بسته‌بندی اختصاصی و ارسال پیک در سراسر شیراز',
    reviewsEyebrow: 'دیدگاه همراهان گاتان',
    reviewsTitle: 'تجربه مشتریان از طعم‌های گاتان',
    verifiedBuyer: 'خریدار تأییدشده',
    galleryEyebrow: 'از تنور تا میز شما',
    galleryTitle: 'لحظه‌هایی از کارگاه و کافه گاتان',
    // Product Detail Modal
    productCode: 'کد محصول',
    selectSaleType: 'نوع فروش / وزن',
    selectPackaging: 'بسته‌بندی',
    free: 'رایگان',
    itemNoteLabel: 'توضیحات اختصاصی این قلم (اختیاری)',
    itemNotePlaceholder: 'مثلاً بدون کنجد، برش خورده، نوشته روی کیک...',
    basePrice: 'قیمت پایه',
    optionsDelta: 'افزودنی‌ها و گزینه‌ها',
    packagingCost: 'بسته‌بندی',
    lineTotal: 'جمع این قلم',
    maxStockHint: 'حداکثر قابل سفارش',
    addSelectedToCart: 'افزودن به سبد خرید',
    addedToCart: 'به سبد خرید اضافه شد',
    allergensTitle: 'مواد حساسیت‌زا (Allergens)',
    reviewsTabTitle: 'دیدگاه مشتریان',
    noReviewsYet: 'هنوز دیدگاهی ثبت نشده است. اولین نفر باشید!',
    writeReviewTitle: 'ثبت دیدگاه شما',
    yourName: 'نام شما',
    yourReviewPlaceholder: 'تجربه خود از طعم، تازگی و بسته‌بندی این محصول را بنویسید...',
    submitReview: 'ارسال دیدگاه',
    loginToReview: 'برای ثبت دیدگاه ابتدا وارد حساب کاربری شوید',
    // Cart Drawer & Promo
    cartTitle: 'سبد خرید شما',
    cartEmptyTitle: 'سبد خرید شما خالی است',
    cartEmptyDesc: 'نان، شیرینی، فینگرفود یا نوشیدنی‌های تازه گاتان را به سبد خرید خود اضافه کنید.',
    continueShopping: 'مشاهده محصولات',
    clearCart: 'خالی کردن سبد',
    promoCodeLabel: 'کد تخفیف دارید؟',
    promoPlaceholder: 'کد تخفیف را وارد کنید',
    applyPromo: 'اعمال',
    removePromo: 'حذف',
    subtotalLabel: 'جمع پایه اقلام',
    packagingLabel: 'هزینه بسته‌بندی',
    discountLabel: 'تخفیف',
    deliveryAtCheckout: 'هزینه پیک در مرحله بعد (روی نقشه) محاسبه می‌شود',
    estimatedTotal: 'مبلغ قابل پرداخت (بدون پیک)',
    proceedCheckout: 'ادامه و تکمیل سفارش',
    remainingFreeDeliveryPrefix: 'تا ارسال رایگان:',
    freeDeliveryUnlocked: 'تبریک! ارسال سفارش شما رایگان است.',
    // Footer
    addressAndHours: 'نشانی و ساعات کاری',
    contactUs: 'تماس و ارتباط',
    quickLinks: 'دسترسی سریع',
    onlineShop: 'فروشگاه آنلاین',
    staffErp: 'ورود پرسنل (ERP)',
    copyright: 'کافه نان و شیرینی گاتان — تمامی حقوق محفوظ است.',
    backToShop: 'بازگشت به فروشگاه',
    viewCart: 'مشاهده سبد',
    storeClosedFallback: 'سفارش‌گیری آنلاین در این لحظه غیرفعال است',
  },
  en: {
    brandFa: 'GATTAN',
    brandEn: 'ARTISAN BAKERY',
    allProducts: 'All Products',
    categories: 'Categories',
    ourStory: 'Our Story',
    gallery: 'Gallery',
    digitalMenu: 'Café Digital Menu',
    trackOrder: 'Track Order',
    selectBranch: 'Select Branch',
    changeBranch: 'Change Branch',
    nearestBranch: 'Nearest Branch',
    activeBranch: 'Active Branch',
    searchPlaceholder: 'Search breads, pastries, fingerfood, coffee...',
    searchBtn: 'Search',
    wishlist: 'Wishlist',
    account: 'My Account',
    loginAccount: 'Sign In',
    cart: 'Cart',
    home: 'Home',
    products: 'Shop',
    saved: 'Wishlist',
    heroTitleLead: 'GATTAN Symphony of Flavors;',
    heroTitleAccent: 'Artisan Bakery & Pâtisserie in Shiraz',
    heroSubtitleDefault:
      'Naturally leavened sourdough breads, French pastries, handcrafted fingerfood trays, and specialty coffee — baked fresh every morning with fast delivery across Shiraz.',
    heroCtaShop: 'Explore & Order Now',
    heroCtaMenu: 'View Café Menu',
    orderHours: 'Order Hours',
    prepAvg: 'Avg. Prep',
    minutes: 'min',
    freeDeliveryAbove: 'Free delivery over',
    freshDaily: 'Baked Fresh Daily',
    readyProductsSuffix: 'items ready to order',
    browseByCategory: 'Browse by Category',
    gattanCategories: 'GATTAN Collections',
    viewAll: 'View All',
    itemsCountSuffix: 'items',
    featuredEyebrow: "Chef's Picks & Best Sellers",
    featuredTitle: "Today's Signatures",
    catalogEyebrow: 'GATTAN Online Shop',
    catalogTitle: "Today's Fresh Bake",
    onlyAvailable: 'In Stock Only',
    onlyWishlisted: 'My Wishlist',
    resetFilters: 'Reset Filters',
    allInCategory: 'All Subcategories',
    allCollections: 'All Occasions',
    consumptionOccasions: 'Consumption Occasions',
    healthFiltersLabel: 'Health & Dietary Filters',
    attributesHeading: 'Dietary & Product Highlights',
    prepTimeLabel: 'Prep Time',
    weightLabel: 'Weight / Unit',
    emptyCatalogTitle: 'No matching products found',
    emptyCatalogDesc: 'Try adjusting your search or selected filters to see today’s freshly baked items.',
    unavailable: 'Sold Out',
    outOfHours: 'Outside Hours',
    gattanPick: 'Signature',
    fromPrice: 'From ',
    remainingSuffix: 'left',
    selectAndBuy: 'Select Options',
    selectShort: 'Options',
    addToCart: 'Add to Cart',
    addShort: 'Add',
    storyEyebrow: 'The GATTAN Philosophy',
    storyTitle: 'Crafted by Hand with 24-Hour Natural Sourdough',
    storyBody:
      'Every morning before dawn at GATTAN, our bakers shape slow-fermented loaves, laminate cultured butter pastries, and prepare savory trays to bring warm, honest flavor to tables across Shiraz.',
    pillar1Title: 'Fresh Every Morning',
    pillar1Desc: '24-hour slow natural fermentation with zero preservatives',
    pillar2Title: 'Curated Ingredients',
    pillar2Desc: 'Real butter, Persian pistachio, and fine chocolate',
    pillar3Title: 'Safe, Swift Delivery',
    pillar3Desc: 'Signature boxes delivered fresh across Shiraz',
    reviewsEyebrow: 'Guest Reflections',
    reviewsTitle: 'Loved by Our Community',
    verifiedBuyer: 'Verified Buyer',
    galleryEyebrow: 'From Hearth to Table',
    galleryTitle: 'Inside the GATTAN Bakery & Café',
    // Product Detail Modal
    productCode: 'SKU',
    selectSaleType: 'Weight / Pack Size',
    selectPackaging: 'Packaging',
    free: 'Complimentary',
    itemNoteLabel: 'Special note for this item (optional)',
    itemNotePlaceholder: 'e.g., sliced bread, no sesame, birthday message...',
    basePrice: 'Base Price',
    optionsDelta: 'Selected Options',
    packagingCost: 'Packaging',
    lineTotal: 'Item Total',
    maxStockHint: 'Max orderable',
    addSelectedToCart: 'Add to Cart',
    addedToCart: 'Added to Cart',
    allergensTitle: 'Allergens',
    reviewsTabTitle: 'Customer Reviews',
    noReviewsYet: 'No reviews yet. Be the first to share your thoughts!',
    writeReviewTitle: 'Write a Review',
    yourName: 'Your Name',
    yourReviewPlaceholder: 'Share your thoughts on flavor, freshness, and packaging...',
    submitReview: 'Submit Review',
    loginToReview: 'Please sign in with your mobile to submit a review',
    // Cart Drawer & Promo
    cartTitle: 'Your Shopping Bag',
    cartEmptyTitle: 'Your bag is empty',
    cartEmptyDesc: 'Add freshly baked breads, pastries, fingerfood, or specialty coffee to get started.',
    continueShopping: 'Browse Products',
    clearCart: 'Clear Bag',
    promoCodeLabel: 'Have a promo code?',
    promoPlaceholder: 'Enter discount code',
    applyPromo: 'Apply',
    removePromo: 'Remove',
    subtotalLabel: 'Items Subtotal',
    packagingLabel: 'Packaging',
    discountLabel: 'Discount',
    deliveryAtCheckout: 'Courier fee calculated on map at checkout',
    estimatedTotal: 'Estimated Total (excl. courier)',
    proceedCheckout: 'Proceed to Checkout',
    remainingFreeDeliveryPrefix: 'Away from free delivery:',
    freeDeliveryUnlocked: 'Congrats! Your order qualifies for free delivery.',
    // Footer
    addressAndHours: 'Address & Hours',
    contactUs: 'Contact',
    quickLinks: 'Quick Links',
    onlineShop: 'Online Shop',
    staffErp: 'Staff Portal (ERP)',
    copyright: 'GATTAN Artisan Bakery & Café — All rights reserved.',
    backToShop: 'Back to Shop',
    viewCart: 'View Cart',
    storeClosedFallback: 'Online ordering is currently paused',
  },
} as const;
