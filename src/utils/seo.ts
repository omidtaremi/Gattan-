/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Centralized SEO, Open Graph, Twitter Card & Schema.org JSON-LD manager
 * for Gatan (gattan.ir):
 *  - Public Online Store (/)
 *  - Public Digital Menu (/menu)
 *  - Private ERP (/erp -> noindex) & Order Tracking (/track -> noindex)
 */

export const SITE_CANONICAL_ORIGIN = 'https://gattan.ir';
export const SITE_BRAND_NAME_FA = 'کافه نان و شیرینی گاتان شیراز';
export const SITE_DEFAULT_OG_IMAGE = `${SITE_CANONICAL_ORIGIN}/shop-icon-512.png`;

export const ROUTE_SEO_DEFAULTS = {
  store: {
    title: 'کافه نان و شیرینی گاتان شیراز | سفارش آنلاین',
    description:
      'کافه نان و شیرینی گاتان در شیراز؛ مشاهده محصولات تازه، انواع نان، شیرینی و خوراکی‌های خوشمزه و ثبت سفارش آنلاین از فروشگاه گاتان.',
    canonical: `${SITE_CANONICAL_ORIGIN}/`,
    robots: 'index, follow',
    ogType: 'website',
  },
  menu: {
    title: 'منوی دیجیتال کافه گاتان شیراز | مشاهده منو و قیمت‌ها',
    description:
      'منوی دیجیتال کافه گاتان شیراز؛ مشاهده انواع نوشیدنی، نان، شیرینی و خوراکی‌ها همراه با قیمت و جزئیات محصولات.',
    canonical: `${SITE_CANONICAL_ORIGIN}/menu`,
    robots: 'index, follow',
    ogType: 'website',
  },
  erp: {
    title: 'پنل مدیریت و ERP گاتان',
    description: 'پنل مدیریت یکپارچه و سامانه ERP داخلی گاتان.',
    canonical: null as string | null,
    robots: 'noindex, nofollow, noarchive',
    ogType: 'website',
  },
  track: {
    title: 'پیگیری سفارش آنلاین | کافه نان و شیرینی گاتان شیراز',
    description: 'پیگیری وضعیت لحظه‌ای سفارش آنلاین در کافه نان و شیرینی گاتان شیراز.',
    canonical: null as string | null,
    robots: 'noindex, nofollow',
    ogType: 'website',
  },
} as const;

export interface SeoBusinessData {
  name?: string;
  description?: string;
  addressFa?: string;
  phoneDisplay?: string;
  instagramHandle?: string;
  imageUrl?: string;
  logoUrl?: string;
  lat?: number | null;
  lng?: number | null;
}

export interface SeoProductItem {
  id: string;
  name: string;
  description?: string;
  imageUrl?: string;
  categoryName?: string;
  priceRial?: number;
  isAvailable?: boolean;
}

export interface SeoMenuSectionItem {
  name: string;
  description?: string;
  items: Array<{
    name: string;
    description?: string;
    priceRial?: number;
    isAvailable?: boolean;
  }>;
}

export interface PageSeoOptions {
  title: string;
  description: string;
  canonical: string | null;
  robots: string;
  ogType?: string;
  ogUrl?: string;
  ogImage?: string;
  lang?: 'fa' | 'en';
  dir?: 'rtl' | 'ltr';
  jsonLd?: Record<string, unknown> | null;
}

export function toAbsolutePublicUrl(rawUrl?: string | null): string | undefined {
  const val = String(rawUrl || '').trim();
  if (!val) return undefined;
  if (/^https?:\/\//i.test(val)) return val;
  if (val.startsWith('data:')) return undefined;
  if (val.startsWith('/')) return `${SITE_CANONICAL_ORIGIN}${val}`;
  return `${SITE_CANONICAL_ORIGIN}/${val}`;
}

function normalizeInstagramUrl(handle?: string): string | undefined {
  const clean = String(handle || '').trim();
  if (!clean) return undefined;
  if (/^https?:\/\//i.test(clean)) return clean;
  const stripped = clean.replace(/^@+/, '').replace(/^instagram\.com\//i, '').replace(/\/+$/, '');
  return stripped ? `https://www.instagram.com/${stripped}` : undefined;
}

/**
 * Builds a truthful CafeOrCoffeeShop + Bakery (LocalBusiness) Schema.org node
 * using ONLY verified project/database fields (never guesses phone, address, or hours).
 */
export function buildBusinessSchemaNode(data: SeoBusinessData = {}): Record<string, unknown> {
  const name = (data.name || '').trim() || SITE_BRAND_NAME_FA;
  const description = (data.description || '').trim() || ROUTE_SEO_DEFAULTS.store.description;
  const image = toAbsolutePublicUrl(data.imageUrl) || SITE_DEFAULT_OG_IMAGE;
  const logo = toAbsolutePublicUrl(data.logoUrl) || SITE_DEFAULT_OG_IMAGE;

  const address: Record<string, unknown> = {
    '@type': 'PostalAddress',
    addressLocality: 'شیراز',
    addressRegion: 'فارس',
    addressCountry: 'IR',
  };
  if (data.addressFa && data.addressFa.trim()) {
    address.streetAddress = data.addressFa.trim();
  }

  const node: Record<string, unknown> = {
    '@type': ['CafeOrCoffeeShop', 'Bakery'],
    '@id': `${SITE_CANONICAL_ORIGIN}/#business`,
    name,
    url: `${SITE_CANONICAL_ORIGIN}/`,
    description,
    image,
    logo,
    servesCuisine: ['نان تازه', 'شیرینی', 'فینگرفود', 'قهوه و نوشیدنی‌های کافه'],
    hasMenu: `${SITE_CANONICAL_ORIGIN}/menu`,
    address,
  };

  const cleanPhone = String(data.phoneDisplay || '').trim();
  if (cleanPhone) {
    node.telephone = cleanPhone;
  }

  const igUrl = normalizeInstagramUrl(data.instagramHandle);
  if (igUrl) {
    node.sameAs = [igUrl];
  }

  if (
    typeof data.lat === 'number' &&
    typeof data.lng === 'number' &&
    Number.isFinite(data.lat) &&
    Number.isFinite(data.lng) &&
    Math.abs(data.lat) <= 90 &&
    Math.abs(data.lng) <= 180
  ) {
    node.geo = {
      '@type': 'GeoCoordinates',
      latitude: data.lat,
      longitude: data.lng,
    };
  }

  return node;
}

export function buildStoreJsonLd(
  business: SeoBusinessData,
  products: SeoProductItem[] = []
): Record<string, unknown> {
  const graph: Record<string, unknown>[] = [
    {
      '@type': 'WebSite',
      '@id': `${SITE_CANONICAL_ORIGIN}/#website`,
      url: `${SITE_CANONICAL_ORIGIN}/`,
      name: SITE_BRAND_NAME_FA,
      inLanguage: 'fa-IR',
      publisher: { '@id': `${SITE_CANONICAL_ORIGIN}/#business` },
    },
    buildBusinessSchemaNode(business),
    {
      '@type': 'BreadcrumbList',
      '@id': `${SITE_CANONICAL_ORIGIN}/#breadcrumb`,
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'فروشگاه آنلاین کافه نان و شیرینی گاتان شیراز',
          item: `${SITE_CANONICAL_ORIGIN}/`,
        },
      ],
    },
  ];

  const validProducts = products.filter((p) => p && p.name && p.name.trim()).slice(0, 40);
  if (validProducts.length > 0) {
    graph.push({
      '@type': 'ItemList',
      '@id': `${SITE_CANONICAL_ORIGIN}/#products`,
      name: 'محصولات فروشگاه آنلاین گاتان شیراز',
      numberOfItems: validProducts.length,
      itemListElement: validProducts.map((prod, index) => {
        const productNode: Record<string, unknown> = {
          '@type': 'Product',
          name: prod.name.trim(),
          brand: {
            '@type': 'Brand',
            name: 'گاتان',
          },
          url: `${SITE_CANONICAL_ORIGIN}/`,
        };
        if (prod.description && prod.description.trim()) {
          productNode.description = prod.description.trim();
        }
        if (prod.categoryName && prod.categoryName.trim()) {
          productNode.category = prod.categoryName.trim();
        }
        const imgAbs = toAbsolutePublicUrl(prod.imageUrl);
        if (imgAbs) {
          productNode.image = imgAbs;
        }
        if (typeof prod.priceRial === 'number' && Number.isFinite(prod.priceRial) && prod.priceRial > 0) {
          productNode.offers = {
            '@type': 'Offer',
            priceCurrency: 'IRR',
            price: Math.round(prod.priceRial),
            availability:
              prod.isAvailable !== false
                ? 'https://schema.org/InStock'
                : 'https://schema.org/OutOfStock',
            url: `${SITE_CANONICAL_ORIGIN}/`,
            seller: { '@id': `${SITE_CANONICAL_ORIGIN}/#business` },
          };
        }
        return {
          '@type': 'ListItem',
          position: index + 1,
          item: productNode,
        };
      }),
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

export function buildMenuJsonLd(
  business: SeoBusinessData,
  sections: SeoMenuSectionItem[] = []
): Record<string, unknown> {
  const menuSections = sections
    .filter((s) => s && s.name && s.items.length > 0)
    .slice(0, 20)
    .map((section) => {
      const secNode: Record<string, unknown> = {
        '@type': 'MenuSection',
        name: section.name.trim(),
        hasMenuItem: section.items.slice(0, 30).map((item) => {
          const menuItem: Record<string, unknown> = {
            '@type': 'MenuItem',
            name: item.name.trim(),
          };
          if (item.description && item.description.trim()) {
            menuItem.description = item.description.trim();
          }
          if (typeof item.priceRial === 'number' && Number.isFinite(item.priceRial) && item.priceRial > 0) {
            menuItem.offers = {
              '@type': 'Offer',
              priceCurrency: 'IRR',
              price: Math.round(item.priceRial),
              availability:
                item.isAvailable !== false
                  ? 'https://schema.org/InStock'
                  : 'https://schema.org/OutOfStock',
            };
          }
          return menuItem;
        }),
      };
      if (section.description && section.description.trim()) {
        secNode.description = section.description.trim();
      }
      return secNode;
    });

  const graph: Record<string, unknown>[] = [
    buildBusinessSchemaNode(business),
    {
      '@type': 'BreadcrumbList',
      '@id': `${SITE_CANONICAL_ORIGIN}/menu#breadcrumb`,
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'فروشگاه آنلاین گاتان',
          item: `${SITE_CANONICAL_ORIGIN}/`,
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'منوی دیجیتال کافه گاتان شیراز',
          item: `${SITE_CANONICAL_ORIGIN}/menu`,
        },
      ],
    },
    {
      '@type': 'Menu',
      '@id': `${SITE_CANONICAL_ORIGIN}/menu#menu`,
      name: 'منوی دیجیتال کافه گاتان شیراز',
      url: `${SITE_CANONICAL_ORIGIN}/menu`,
      inLanguage: 'fa-IR',
      mainEntityOfPage: `${SITE_CANONICAL_ORIGIN}/menu`,
      ...(menuSections.length > 0 ? { hasMenuSection: menuSections } : {}),
    },
  ];

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

function upsertMetaTag(attr: 'name' | 'property', key: string, content: string | null) {
  if (typeof document === 'undefined') return;
  const selector = `meta[${attr}="${key}"]`;
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!content) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string | null) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!href) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function upsertJsonLdScript(payload: Record<string, unknown> | null) {
  if (typeof document === 'undefined') return;
  const id = 'gatan-seo-jsonld';
  let script = document.getElementById(id) as HTMLScriptElement | null;
  if (!payload) {
    if (script) script.remove();
    return;
  }
  if (!script) {
    script = document.createElement('script');
    script.id = id;
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(payload);
}

export function applyPageSeo(options: PageSeoOptions) {
  if (typeof document === 'undefined') return;

  document.title = options.title;

  if (options.lang) {
    document.documentElement.setAttribute('lang', options.lang);
  }
  if (options.dir) {
    document.documentElement.setAttribute('dir', options.dir);
  }

  const ogUrl = options.ogUrl || options.canonical || `${SITE_CANONICAL_ORIGIN}/`;
  const ogImage = toAbsolutePublicUrl(options.ogImage) || SITE_DEFAULT_OG_IMAGE;

  upsertMetaTag('name', 'description', options.description);
  upsertMetaTag('name', 'robots', options.robots);
  upsertCanonicalLink(options.canonical);

  // Open Graph
  upsertMetaTag('property', 'og:type', options.ogType || 'website');
  upsertMetaTag('property', 'og:locale', options.lang === 'en' ? 'en_US' : 'fa_IR');
  upsertMetaTag('property', 'og:site_name', SITE_BRAND_NAME_FA);
  upsertMetaTag('property', 'og:title', options.title);
  upsertMetaTag('property', 'og:description', options.description);
  upsertMetaTag('property', 'og:url', ogUrl);
  upsertMetaTag('property', 'og:image', ogImage);

  // Twitter Card
  upsertMetaTag('name', 'twitter:card', 'summary_large_image');
  upsertMetaTag('name', 'twitter:title', options.title);
  upsertMetaTag('name', 'twitter:description', options.description);
  upsertMetaTag('name', 'twitter:image', ogImage);

  // Structured Data (JSON-LD)
  upsertJsonLdScript(options.jsonLd ?? null);
}
