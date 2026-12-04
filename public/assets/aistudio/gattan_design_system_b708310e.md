---
name: "GATTAN (گاتان) — Artisan Bakery & Café"
description: "Editorial luxury Persian-European bakery design system with warm ivory, soft beige, chocolate brown, caramel, and muted olive tokens, RTL Persian typography, and tactile minimalism."
---

## Overview

GATTAN (گاتان) is a luxury artisan bakery, French pastry shop, and specialty café based in Shiraz, Iran. The design system bridges the quiet sophistication of a heritage European patisserie with authentic Persian warmth and hospitality. Every surface feels tactile, unhurried, and editorial—relying on generous Warm Ivory negative space, crisp Chocolate Brown typography, Caramel and Muted Olive accents, and full-bleed natural-light food photography.

This document is structured as a complete, reusable implementation specification for **Stitch** and **Google AI Studio**, supporting **Persian RTL (`dir="rtl"`)** layouts across desktop (`1440px` / `1280px` container) and mobile (`390px`).

---

## Brand Mark & Logo Rules

- **Selected Monogram:** *Direction 02 — "The Laminated Fold"* (3-stroke geometric `G` inspired by laminated pastry layers and oven warmth).
- **Stroke Palette (Light Surface):** Outer `G` frame in Chocolate Brown (`#493126`), upper fold in Caramel (`#B98250`), lower fold in Muted Olive (`#85866C`).
- **Stroke Palette (Dark / Footer Surface):** Outer `G` frame in Warm Ivory (`#F7F1E7`), upper fold in Caramel (`#B98250`), lower fold in Soft Beige (`#E8D8C3`).
- **Sizing Rules:**
  - Desktop header: `52×52px` paired with `گاتان` (`title-lg`) + `GATTAN` (`label-sm`, uppercase, wide tracking).
  - Mobile header: `38×38px` paired with `گاتان` (`title-md`) + `GATTAN` (`label-sm`).
  - Footer: `36×36px` paired with `GATTAN · گاتان` (`brand-sm`).

---

## Colors

The palette is anchored in five signature brand colors: Warm Ivory (`#F7F1E7`), Soft Beige (`#E8D8C3`), Chocolate Brown (`#493126`), Caramel (`#B98250`), and Muted Olive (`#85866C`). Deep Chocolate Brown serves as the primary action and ink color, Caramel warms highlights and badges, and Muted Olive grounds secondary metadata and subtle borders.

```yaml
colors:
  warm-ivory: "#F7F1E7"
  soft-beige: "#E8D8C3"
  chocolate-brown: "#493126"
  caramel: "#B98250"
  muted-olive: "#85866C"
  light:
    primary: "#493126"
    on-primary: "#F7F1E7"
    primary-container: "#E8D8C3"
    on-primary-container: "#493126"
    secondary: "#835426"
    on-secondary: "#FFFFFF"
    secondary-container: "#F3E4D2"
    on-secondary-container: "#493126"
    tertiary: "#474832"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#E4E4C6"
    on-tertiary-container: "#30321D"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#F7F1E7"
    on-background: "#2B170D"
    surface: "#F7F1E7"
    surface-dim: "#E8D8C3"
    surface-bright: "#FFFBF5"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#FBF7F0"
    surface-container: "#F2E9DC"
    surface-container-high: "#E8D8C3"
    surface-container-highest: "#DECBB3"
    on-surface: "#2B170D"
    surface-variant: "#E8D8C3"
    on-surface-variant: "#5B4135"
    outline: "#85866C"
    outline-variant: "#D7C5B0"
    inverse-surface: "#493126"
    inverse-on-surface: "#F7F1E7"
    inverse-primary: "#E8D8C3"
```

### Contrast & Pairing Matrix (WCAG AA 4.5:1+)

| Surface / Background Token | Allowed Foreground Text Tokens | Forbidden Text Tokens |
| :--- | :--- | :--- |
| `bg-light-surface` (`#F7F1E7`) | `text-light-primary`, `text-light-on-surface`, `text-light-on-surface-variant`, `text-light-secondary` | `text-caramel`, `text-light-outline` (fails 4.5:1 for small text) |
| `bg-light-surface-container-lowest` (`#FFFFFF`) | `text-light-primary`, `text-light-on-surface`, `text-light-on-surface-variant`, `text-light-secondary` | `text-caramel`, `text-light-outline` |
| `bg-light-primary` (`#493126`) | `text-light-on-primary` (`#F7F1E7`), `text-light-primary-container` (`#E8D8C3`) | `text-caramel` (insufficient contrast on dark brown) |
| `bg-light-tertiary-container` (`#E4E4C6`) | `text-light-on-tertiary-container` (`#30321D`) | `text-light-on-primary` |

---

## Typography

Persian copy uses **Vazirmatn** across display, headline, title, body, and label roles for crisp RTL legibility, balanced stroke contrast, and clean tabular numerals. English brand wordmarks and editorial numerals use **Playfair Display** (`brand-*` tokens), while SKU, phone numbers, and email addresses use **Spline Sans Mono**.

```yaml
typography:
  brand-lg:
    fontFamily: "Playfair Display"
    fontSize: 40px
    fontWeight: 600
    lineHeight: 48px
    letterSpacing: 1.5px
  brand-lg-mobile:
    fontFamily: "Playfair Display"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: 1px
  brand-sm:
    fontFamily: "Playfair Display"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: 2px
  display-lg:
    fontFamily: "Vazirmatn"
    fontSize: 52px
    fontWeight: 700
    lineHeight: 68px
    letterSpacing: 0px
  display-lg-mobile:
    fontFamily: "Vazirmatn"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 44px
    letterSpacing: 0px
  headline-lg:
    fontFamily: "Vazirmatn"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 48px
    letterSpacing: 0px
  headline-lg-mobile:
    fontFamily: "Vazirmatn"
    fontSize: 26px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: 0px
  headline-md:
    fontFamily: "Vazirmatn"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 38px
    letterSpacing: 0px
  title-lg:
    fontFamily: "Vazirmatn"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 30px
    letterSpacing: 0px
  title-md:
    fontFamily: "Vazirmatn"
    fontSize: 17px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Vazirmatn"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 28px
    letterSpacing: 0px
  body-md:
    fontFamily: "Vazirmatn"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Vazirmatn"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  label-sm:
    fontFamily: "Vazirmatn"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Spline Sans Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0.5px
```

---

## Layout, Spacing & Responsive Rules

Desktop layouts (`1440px` viewport / `1280px` max container) use a 12-column editorial grid with `24px` (`gutter-lg`) gutters and `64px` (`section`) vertical rhythm. Mobile layouts (`390px`) are designed natively—never shrunk from desktop—with `20px` (`page-margin`) outer padding, `44px`–`48px` minimum tap targets, horizontal scroll strips for categories/pairings, and 2-column compact product grids.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 64px
  page-margin: 20px
```

### Breakpoint & Viewport Rules

- **Desktop (`lg:` / `1280px` container):**
  - Announcement bar (`py-2`) + sticky `h-20` header with logo, 6-item nav (`نان`, `شیرینی`, `کیک`, `فینگر فود`, `ساندویچ`, `کافه`), search input, wishlist button, and cart pill.
  - Product grids: `grid-cols-1 md:grid-cols-3 gap-gutter-lg`.
  - Detail & Cart splits: 12-column asymmetric split (`lg:col-span-7` + `lg:col-span-5` for product detail; `lg:col-span-8` + `lg:col-span-4` for shopping cart).
- **Mobile (`390px` native):**
  - Compact announcement bar (`py-1.5`) + sticky `h-16` header (menu, `38×38` logo + wordmark, search, cart badge).
  - Use `-mobile` typography tokens (`display-lg-mobile`, `headline-lg-mobile`, `brand-lg-mobile`).
  - Product grids: `grid-cols-2 gap-3` with square `aspect-square` thumbnails and concise titles so prices sit cleanly on their own line.
  - Bottom navigation (`h-16 grid-cols-4 fixed bottom-0`) on Destination pages (`MobileHomepage`, `MobileProductListing`); contextual sticky purchase/checkout dock (`fixed bottom-0`) on Task/Detail pages (`MobileProductDetails`, `MobileShoppingCart`) with `pb-24` on `<body>`.

---

## RTL Guidelines (Persian `dir="rtl"`)

1. **Root Attributes:** Always set `<html lang="fa" dir="rtl">` on every page.
2. **Directional Icons:**
   - Forward / Primary CTA arrow in RTL: `arrow_back` (points left, matching RTL reading flow).
   - Back / Return navigation arrow in RTL: `arrow_forward` (points right, returning to previous screen).
3. **Mixed-Direction Data:** Wrap phone numbers (`+98 71 3628 4410`), emails (`hello@gattan.ir`), and SKUs in `dir="ltr"` with `font-mono text-mono-sm`.
4. **Numerals & Currency:** Use Persian digits (`۱۴۵,۰۰۰ تومان`) with `tabular-nums` so prices align cleanly across cards and order summaries.
5. **Icon Font Safety:** Always apply `direction: ltr` on `.material-symbols-outlined` so ligatures render properly inside RTL documents.

---

## Elevation & Depth

Hierarchy is established primarily through **tonal surface layering** (`surface` → `surface-container-low` → `surface-container` → `surface-container-high`) and ultra-subtle `1px` `outline-variant` hairlines rather than heavy drop shadows. Sticky headers and bottom docks rely on crisp `border-light-outline-variant` hairlines, never `backdrop-blur` glassmorphism.

---

## Shapes

Corners are softly architectural: sharp enough to feel editorial and refined, gently rounded to evoke warm pastry craft. Cards use `12px` (`md`), primary buttons and inputs use `8px` (`DEFAULT`), and category pills or icon buttons use `9999px` (`full`).

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  xl: 24px
  full: 9999px
```

---

## Motion & Micro-interaction

Interactions feel deliberate, warm, and unhurried. Hover states on product photography use a gentle `transform` scale (`1.05`) over `350ms`; buttons respond in `150ms`. Nothing bounces, loops, or distracts from the food photography.

```yaml
motion:
  state-change:
    duration: 150ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  image-zoom:
    duration: 350ms
    delay: 0ms
    timingFunction: cubic-bezier(0.25, 0.1, 0.25, 1)
```

---

## Component Styles & Variants

### 1. Button Variants

- **Primary (`button-primary`):** `bg-light-primary text-light-on-primary px-gutter-lg py-3 rounded min-h-[48px] hover:bg-light-secondary transition-colors duration-state-change`
- **Secondary (`button-secondary`):** `bg-light-surface-container-high text-light-on-primary-container border border-light-outline-variant px-gutter-lg py-3 rounded hover:bg-light-surface-container-highest`
- **Icon Button (`button-icon`):** `w-11 h-11 rounded-full bg-light-surface-container-lowest/90 text-light-primary border border-light-outline-variant flex items-center justify-center hover:bg-light-primary hover:text-light-on-primary`
- **With-Icon CTA (`button-with-icon`):** `inline-flex items-center justify-center gap-gutter-sm bg-light-primary text-light-on-primary px-gutter-lg py-3 rounded`

### 2. Product Cards

- **Desktop Product Card (`card-action`):**
  - Container: `bg-light-surface-container-lowest border border-light-outline-variant rounded-md overflow-hidden flex flex-col justify-between group`
  - Media: `aspect-[4/3] overflow-hidden` with floating badge (`top-3 right-3 rounded-full bg-light-surface/95 text-light-primary`) and wishlist icon (`top-3 left-3`).
  - Body: Category/weight eyebrow (`label-sm text-light-secondary`), title (`title-lg`) + price (`label-lg tabular-nums`), concise 1-line description (`body-md text-light-on-surface-variant`), and full-width `افزودن به سبد خرید` CTA.
- **Mobile Compact Product Card (2-Column Grid):**
  - Media: `aspect-square` with compact pill (`top-2 right-2`) and `w-9 h-9` wishlist button (`top-2 left-2`).
  - Body: `p-3 flex flex-col gap-1` — weight/portion (`label-sm text-light-secondary`), short title (`title-md`), price on its own line (`label-lg tabular-nums`), and `min-h-[44px]` `+ افزودن` button.

### 3. Component Kit Index

Component implementations live as individual HTML sticker sheet files in `components/` with `<!-- COMPONENT: name -->` markers:

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-secondary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`

---

## Voice, Content & Negative Constraints (Do's and Don'ts)

- **Tone of voice:** Warm, inviting, cultured, and understated—never loud, promotional, or cliché. Speaks in natural, refined Persian (`«گاتان آواز خوش طعم ها»`, `«تجربه‌ای تازه از نان، شیرینی و طعم‌های دوست‌داشتنی»`).
- **Action Labels:** Clear Persian verb phrases (`مشاهده محصولات`, `افزودن به سبد خرید`, `تکمیل سفارش`), never generic `تایید`.
- **Negative Constraints:**
  - Do NOT use flashy gradients, gold foil imitation, cartoon icons, or generic wheat/bread clipart.
  - Do NOT use `backdrop-blur` or glassmorphism.
  - Do NOT use arbitrary hex codes or generic Tailwind palette classes (`bg-amber-500`, `text-2xl`) when implementing screens—always use the `tailwind.config.js` tokens.

---

## Google AI Studio Implementation Guide

To reuse this design system in Google AI Studio (or any Tailwind v3+ React/Next.js/HTML app):

1. **Include Fonts & Tailwind Config:** Load `Vazirmatn`, `Playfair Display`, `Spline Sans Mono`, and `Material Symbols Outlined` in `<head>`, and mount `tailwind.config.js` (generated directly from the YAML tokens above).
2. **Set RTL Root:** Apply `lang="fa" dir="rtl"` on `<html>` and `bg-light-surface text-light-on-surface font-body antialiased` on `<body>`.
3. **Enforce Token Discipline:** Reference `bg-light-primary`, `text-light-on-primary`, `bg-light-surface-container-low`, `border-light-outline-variant`, and `rounded-md` / `rounded-lg` rather than raw hex values.
4. **Separate Mobile & Desktop Shells:** Render the 12-column desktop shell for `lg:` viewports and the 2-column + bottom-dock mobile shell for `< 768px` viewports.
