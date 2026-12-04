/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unified ERP Hub: Online Channels (فروش و منوی آنلاین)
 * Combines the shared Catalog (Categories + Products + Independent Cafe/Online switches +
 * Online-only Packaging Fees), Online Storefront Orders/Couriers/Inventory/Settings,
 * and Cafe Digital Menu (QR & Branding) inside one minimal, zero-duplication module.
 */

import React, { useEffect, useState } from 'react';
import {
  ShoppingBag,
  Layers,
  Bike,
  Package,
  QrCode,
  Settings2,
  ExternalLink,
  Copy,
  Check,
  Users,
} from 'lucide-react';
import type { AppDatabase } from '../types';
import { ModuleHeader, ModulePrimaryTabs, ErpButton } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';
import DigitalMenuAdmin from './DigitalMenuAdmin';
import OnlineStoreAdmin from './OnlineStoreAdmin';
import OnlineStoreCustomersTab from './OnlineStoreCustomersTab';

export type OnlineHubSection =
  | 'catalog'
  | 'orders'
  | 'customers'
  | 'couriers'
  | 'inventory'
  | 'cafe_settings'
  | 'store_settings';

interface OnlineChannelsHubProps {
  db: AppDatabase;
  onUpdateDb: (updatedDb: AppDatabase) => void;
  activePeriodId: string;
  serverMode: 'postgres' | 'local';
  activeBranch?: { id: string; slug: string; name: string; isDefault?: boolean };
  activeBranchId: string;
  activeBranchSlug?: string;
  onOpenPublicMenu?: (branchSlug?: string) => void;
  onOpenPublicShop?: (branchSlug?: string) => void;
  refreshTrigger?: number;
  initialSection?: OnlineHubSection;
}

export default function OnlineChannelsHub({
  db,
  onUpdateDb,
  activePeriodId,
  serverMode,
  activeBranch,
  activeBranchId,
  activeBranchSlug,
  onOpenPublicMenu,
  onOpenPublicShop,
  refreshTrigger = 0,
  initialSection = 'orders',
}: OnlineChannelsHubProps) {
  const toast = useErpFeedback();
  const [section, setSection] = useState<OnlineHubSection>(initialSection);
  const [copiedTarget, setCopiedTarget] = useState<'menu' | 'shop' | null>(null);

  useEffect(() => {
    if (initialSection) {
      setSection(initialSection);
    }
  }, [initialSection]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const slugSegment = activeBranchSlug ? `/${encodeURIComponent(activeBranchSlug)}` : '';
  const publicMenuUrl = `${origin}/menu${slugSegment}`;
  const publicShopUrl =
    activeBranchSlug && !activeBranch?.isDefault
      ? `${origin}/?branch=${encodeURIComponent(activeBranchSlug)}`
      : `${origin}/`;

  const handleCopyLink = (target: 'menu' | 'shop') => {
    const url = target === 'menu' ? publicMenuUrl : publicShopUrl;
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedTarget(target);
    setTimeout(() => setCopiedTarget(null), 1800);
    toast.success(target === 'menu' ? 'لینک منوی دیجیتال کافه کپی شد.' : 'لینک فروشگاه آنلاین کپی شد.');
  };

  return (
    <div className="space-y-4">
      <ModuleHeader
        title="فروش و منوی آنلاین"
        subtitle="کاتالوگ و دسته‌بندی مشترک، منوی دیجیتال کافه (QR)، مدیریت سفارش‌های آنلاین، پیک و درگاه‌های پرداخت"
        icon={ShoppingBag}
        actions={
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => handleCopyLink('menu')}
              title={publicMenuUrl}
            >
              {copiedTarget === 'menu' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>کپی منو</span>
            </ErpButton>
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => {
                if (onOpenPublicMenu) onOpenPublicMenu(activeBranchSlug);
                else if (typeof window !== 'undefined') window.location.href = publicMenuUrl;
              }}
            >
              <QrCode className="w-3.5 h-3.5 text-emerald-600" />
              <span>منوی کافه</span>
            </ErpButton>
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => handleCopyLink('shop')}
              title={publicShopUrl}
            >
              {copiedTarget === 'shop' ? (
                <Check className="w-3.5 h-3.5 text-amber-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>کپی فروشگاه</span>
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              onClick={() => {
                if (onOpenPublicShop) onOpenPublicShop(activeBranchSlug);
                else if (typeof window !== 'undefined') window.location.href = publicShopUrl;
              }}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>فروشگاه آنلاین</span>
            </ErpButton>
          </div>
        }
      />

      <ModulePrimaryTabs
        moduleId="online_store"
        activeTab={section}
        onChange={(id) => setSection(id as OnlineHubSection)}
        tabs={[
          { id: 'orders', label: 'سفارش‌های آنلاین', icon: ShoppingBag },
          { id: 'customers', label: 'مشتریان آنلاین', icon: Users },
          { id: 'catalog', label: 'کاتالوگ و دسته‌بندی مشترک', icon: Layers },
          { id: 'inventory', label: 'موجودی و سقف روزانه', icon: Package },
          { id: 'couriers', label: 'پیک و مالی پیک‌ها', icon: Bike },
          { id: 'cafe_settings', label: 'منوی کافه (ظاهر و QR)', icon: QrCode },
          { id: 'store_settings', label: 'تنظیمات فروشگاه و درگاه‌ها', icon: Settings2 },
        ]}
      />

      {section === 'customers' && (
        <OnlineStoreCustomersTab
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          refreshTrigger={refreshTrigger}
        />
      )}

      {section === 'catalog' && (
        <DigitalMenuAdmin
          db={db}
          onUpdateDb={onUpdateDb}
          activePeriodId={activePeriodId}
          serverMode={serverMode}
          activeBranch={activeBranch}
          onOpenPublicPreview={() => onOpenPublicMenu?.(activeBranchSlug)}
          embeddedMode="catalog"
        />
      )}

      {section === 'cafe_settings' && (
        <DigitalMenuAdmin
          db={db}
          onUpdateDb={onUpdateDb}
          activePeriodId={activePeriodId}
          serverMode={serverMode}
          activeBranch={activeBranch}
          onOpenPublicPreview={() => onOpenPublicMenu?.(activeBranchSlug)}
          embeddedMode="cafe_settings"
        />
      )}

      {(section === 'orders' ||
        section === 'couriers' ||
        section === 'inventory' ||
        section === 'store_settings') && (
        <OnlineStoreAdmin
          db={db}
          activePeriodId={activePeriodId}
          activeBranchId={activeBranchId}
          activeBranchSlug={activeBranchSlug}
          onOpenPublicShop={onOpenPublicShop}
          refreshTrigger={refreshTrigger}
          embeddedSection={section}
        />
      )}
    </div>
  );
}
