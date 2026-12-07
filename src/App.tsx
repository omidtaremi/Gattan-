/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { Component, Suspense, lazy, useState, useEffect, type ReactNode } from 'react';

function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    msg.includes('ChunkLoadError')
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  chunkKey: string
) {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const mod = await importer();
        if (typeof window !== 'undefined') {
          try {
            window.sessionStorage.removeItem(`gatan_chunk_reload_${chunkKey}`);
          } catch {
            // ignore storage errors
          }
        }
        return mod;
      } catch (err) {
        lastError = err;
        if (!isChunkLoadError(err)) {
          throw err;
        }
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 350 : 900));
        }
      }
    }

    // One-time safe reload if a new build or dev-server restart invalidated the module graph
    if (typeof window !== 'undefined' && isChunkLoadError(lastError)) {
      const guardKey = `gatan_chunk_reload_${chunkKey}`;
      let alreadyReloaded = false;
      try {
        alreadyReloaded = window.sessionStorage.getItem(guardKey) === '1';
        if (!alreadyReloaded) {
          window.sessionStorage.setItem(guardKey, '1');
        }
      } catch {
        // ignore
      }
      if (!alreadyReloaded) {
        window.location.reload();
        // Keep Suspense pending while browser reloads so no error flashes
        return new Promise<{ default: T }>(() => {});
      }
    }

    throw lastError;
  });
}

class RouteChunkErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  declare props: { children: ReactNode };
  state: { hasError: boolean; message: string } = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: String((error as any)?.message || 'خطا در بارگذاری صفحه'),
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-screen flex items-center justify-center bg-[#F7F1E7] text-[#493126] p-6"
          dir="rtl"
        >
          <div className="max-w-sm w-full rounded-2xl bg-white border border-[#E6D7C4] p-6 text-center space-y-4 shadow-sm">
            <h2 className="text-sm font-black">بروزرسانی صفحه مورد نیاز است</h2>
            <p className="text-xs text-[#7D6553] leading-relaxed">
              اتصال به سرور هنگام بارگذاری ماژول قطع شد یا نسخه جدیدی منتشر شده است. لطفاً صفحه را مجدداً بارگذاری کنید.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full rounded-xl bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE] py-2.5 text-xs font-bold cursor-pointer"
            >
              بارگذاری مجدد صفحه
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const ErpApp = lazyWithRetry(() => import('./ErpApp'), 'erp');
const PublicDigitalMenu = lazyWithRetry(() => import('./components/PublicDigitalMenu'), 'menu');
const PublicOnlineStore = lazyWithRetry(() => import('./components/PublicOnlineStore'), 'shop');

function isErpPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === '/erp' || normalized.startsWith('/erp/');
}

function isPublicMenuPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === '/menu' || normalized.startsWith('/menu/');
}

function extractPublicMenuBranchParam(pathname: string, search = ''): string | undefined {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized.startsWith('/menu/')) {
    const seg = normalized.slice('/menu/'.length).split('/')[0];
    if (seg) {
      try {
        return decodeURIComponent(seg).trim() || undefined;
      } catch {
        return seg.trim() || undefined;
      }
    }
  }
  try {
    const params = new URLSearchParams(search);
    const qBranch = (params.get('branch') || '').trim();
    if (qBranch) return qBranch;
  } catch {
    // ignore
  }
  return undefined;
}

function isPublicShopTrackPath(pathname: string, search = ''): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/track' || normalized === '/shop/track') return true;
  try {
    const params = new URLSearchParams(search);
    if (params.get('view') === 'track') return true;
  } catch {
    // ignore
  }
  return false;
}

function extractPublicShopBranchParam(pathname: string, search = ''): string | undefined {
  try {
    const params = new URLSearchParams(search);
    const qBranch = (params.get('branch') || '').trim();
    if (qBranch) return qBranch;
  } catch {
    // ignore
  }
  const normalized = pathname.replace(/\/+$/, '') || '/';
  // Backward compatibility for legacy /shop/:branchSlug links
  if (normalized.startsWith('/shop/') && normalized !== '/shop/track') {
    const seg = normalized.slice('/shop/'.length).split('/')[0];
    if (seg && seg !== 'track') {
      try {
        return decodeURIComponent(seg).trim() || undefined;
      } catch {
        return seg.trim() || undefined;
      }
    }
  }
  return undefined;
}

function PublicRouteFallback() {
  return (
    <div
      className="min-h-screen flex items-center justify-center bg-[#F7F1E7] text-[#493126]"
      dir="rtl"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="h-9 w-9 rounded-full border-2 border-[#B98250]/30 border-t-[#493126] animate-spin" />
        <p className="text-xs font-bold tracking-tight">در حال بارگذاری فروشگاه گاتان...</p>
      </div>
    </div>
  );
}

function ErpRouteFallback() {
  return (
    <div
      className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300"
      dir="rtl"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="h-9 w-9 rounded-full border-2 border-rose-500/30 border-t-rose-500 animate-spin" />
        <p className="text-xs font-bold">در حال بارگذاری سامانه یکپارچه گاتان (ERP)...</p>
      </div>
    </div>
  );
}

export default function App() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );
  const [searchStr, setSearchStr] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.search : ''
  );

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
      setSearchStr(window.location.search);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (isErpPath(pathname)) {
    return (
      <RouteChunkErrorBoundary>
        <Suspense fallback={<ErpRouteFallback />}>
          <ErpApp
            onOpenPublicMenu={(branchSlug?: string) => {
              if (typeof window !== 'undefined') {
                const targetPath = branchSlug ? `/menu/${encodeURIComponent(branchSlug)}` : '/menu';
                window.history.pushState({}, '', targetPath);
                setPathname(targetPath);
                setSearchStr('');
              }
            }}
            onOpenPublicShop={(branchSlug?: string) => {
              if (typeof window !== 'undefined') {
                const targetSearch = branchSlug ? `?branch=${encodeURIComponent(branchSlug)}` : '';
                const targetUrl = `/${targetSearch}`;
                window.history.pushState({}, '', targetUrl);
                setPathname('/');
                setSearchStr(targetSearch);
              }
            }}
          />
        </Suspense>
      </RouteChunkErrorBoundary>
    );
  }

  if (isPublicMenuPath(pathname)) {
    return (
      <RouteChunkErrorBoundary>
        <Suspense fallback={<PublicRouteFallback />}>
          <PublicDigitalMenu branchParam={extractPublicMenuBranchParam(pathname, searchStr)} />
        </Suspense>
      </RouteChunkErrorBoundary>
    );
  }

  // Primary root path `/` (and legacy `/shop`, `/shop/*`, `/track`) renders PublicOnlineStore
  return (
    <RouteChunkErrorBoundary>
      <Suspense fallback={<PublicRouteFallback />}>
        <PublicOnlineStore
          branchParam={extractPublicShopBranchParam(pathname, searchStr)}
          initialView={isPublicShopTrackPath(pathname, searchStr) ? 'track' : 'shop'}
          searchStr={searchStr}
        />
      </Suspense>
    </RouteChunkErrorBoundary>
  );
}
