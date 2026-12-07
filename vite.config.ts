import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react({
        babel: {
          compact: true,
        },
      }),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'favicon.ico',
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'shop-icon.svg',
          'shop-apple-touch-icon.png',
          'shop-icon-192.png',
          'shop-icon-512.png',
          'shop-icon-maskable-512.png',
          'manifest-erp.webmanifest',
        ],
        manifest: {
          id: '/',
          name: 'فروشگاه آنلاین گاتان',
          short_name: 'فروشگاه گاتان',
          description: 'فروشگاه آنلاین نان تازه، شیرینی، فینگرفود و کافه گاتان',
          theme_color: '#24160F',
          background_color: '#FAF6F0',
          display: 'standalone',
          display_override: ['standalone', 'minimal-ui'],
          orientation: 'portrait-primary',
          prefer_related_applications: false,
          categories: ['food', 'shopping'],
          start_url: '/',
          scope: '/',
          lang: 'fa',
          dir: 'rtl',
          icons: [
            {
              src: '/shop-icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/shop-icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/shop-icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          maximumFileSizeToCacheInBytes: 20 * 1024 * 1024,
          // Precache only the lightweight app shell & icons; lazy route chunks (Shop / Menu / ERP) cache on demand
          globPatterns: ['**/*.{html,ico,png,svg,woff,woff2}', 'assets/index-*.{js,css}'],
          navigateFallbackDenylist: [
            /^\/api\//,
            /^\/uploads\//,
            /^\/erp(\/|$)/,
            /^\/menu(\/|$)/,
            /^\/robots\.txt$/,
            /^\/sitemap\.xml$/,
          ],
          runtimeCaching: [
            {
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/assets/') &&
                /\.(js|css|webp|png|jpg|jpeg|svg|woff2?)$/i.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'gatan-hashed-assets-cache',
                expiration: {
                  maxEntries: 120,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: ({ url }) => url.pathname === '/manifest-erp.webmanifest',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'gatan-erp-manifest-cache',
                networkTimeoutSeconds: 4,
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' && /^\/erp(\/|$)/.test(url.pathname),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'gatan-erp-html-cache',
                networkTimeoutSeconds: 5,
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' && /^\/menu(\/|$)/.test(url.pathname),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'gatan-menu-html-cache',
                networkTimeoutSeconds: 5,
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /\/api\/(shop|online-store|crm|sms)\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /\/uploads\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gatan-uploads-cache',
                expiration: {
                  maxEntries: 300,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
