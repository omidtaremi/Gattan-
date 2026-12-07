/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { Suspense, lazy, useState, useEffect } from 'react';

const ErpApp = lazy(() => import('./ErpApp'));
const PublicDigitalMenu = lazy(() => import('./components/PublicDigitalMenu'));
const PublicOnlineStore = lazy(() => import('./components/PublicOnlineStore'));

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
    );
  }

  if (isPublicMenuPath(pathname)) {
    return (
      <Suspense fallback={<PublicRouteFallback />}>
        <PublicDigitalMenu branchParam={extractPublicMenuBranchParam(pathname, searchStr)} />
      </Suspense>
    );
  }

  // Primary root path `/` (and legacy `/shop`, `/shop/*`, `/track`) renders PublicOnlineStore
  return (
    <Suspense fallback={<PublicRouteFallback />}>
      <PublicOnlineStore
        branchParam={extractPublicShopBranchParam(pathname, searchStr)}
        initialView={isPublicShopTrackPath(pathname, searchStr) ? 'track' : 'shop'}
        searchStr={searchStr}
      />
    </Suspense>
  );
}
