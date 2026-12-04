/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Nearest Branch Locator Modal for Gatan Online Storefront.
 * Uses browser GPS or interactive OpenStreetMap pin selection to rank all Gatan branches
 * by road distance and switch smoothly to the closest branch.
 */

import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, Crosshair, Loader2, MapPin, Navigation, Store, X } from 'lucide-react';
import { toFaDigits } from '../shared/currency';
import { findNearestBranch, isValidGeoCoord, type ShopBranchGeoInfo } from '../shared/onlineStore';
import { LocationMapPicker } from './LocationMapPicker';

interface ShopNearestBranchModalProps {
  open: boolean;
  onClose: () => void;
  branchesGeo: ShopBranchGeoInfo[];
  activeBranchId?: string;
  initialLat: number | null;
  initialLng: number | null;
  onSelectBranch: (payload: {
    branch: ShopBranchGeoInfo;
    customerLat: number | null;
    customerLng: number | null;
    customerAddress?: string;
  }) => void;
}

export const ShopNearestBranchModal: React.FC<ShopNearestBranchModalProps> = ({
  open,
  onClose,
  branchesGeo,
  activeBranchId,
  initialLat,
  initialLng,
  onSelectBranch,
}) => {
  const [lat, setLat] = useState<number | null>(initialLat);
  const [lng, setLng] = useState<number | null>(initialLng);
  const [address, setAddress] = useState<string>('');
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const ranked = useMemo(() => {
    if (isValidGeoCoord(lat, lng)) {
      return findNearestBranch(branchesGeo, Number(lat), Number(lng)).map((item) => ({
        branch: item,
        distanceKm: item.roadDistanceKm as number | null,
        withinRadius: item.inCoverage,
      }));
    }
    return branchesGeo.map((branch) => ({
      branch,
      distanceKm: null as number | null,
      withinRadius: true,
    }));
  }, [lat, lng, branchesGeo]);

  const branchPins = branchesGeo
    .filter((b) => isValidGeoCoord(b.lat, b.lng))
    .map((b) => ({
      id: b.id,
      name: b.name,
      lat: Number(b.lat),
      lng: Number(b.lng),
      isActive: b.id === activeBranchId,
    }));

  const handleAutoGps = () => {
    if (!navigator.geolocation) {
      setGpsError('مرورگر شما از موقعیت‌یابی خودکار پشتیبانی نمی‌کند. محل سکونت را روی نقشه انتخاب کنید.');
      return;
    }
    setLocating(true);
    setGpsError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setLat(Number(pos.coords.latitude.toFixed(6)));
        setLng(Number(pos.coords.longitude.toFixed(6)));
      },
      () => {
        setLocating(false);
        setGpsError('دسترسی GPS مجاز نشد؛ کافی است محله خود را در نقشه جست‌وجو یا لمس کنید.');
      },
      { enableHighAccuracy: true, timeout: 9000 }
    );
  };

  const modalNode = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="shop-branch-backdrop"
          dir="rtl"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[230] flex items-end sm:items-center justify-center bg-[#1A110C]/60 backdrop-blur-sm p-0 sm:p-4"
          onClick={onClose}
        >
          <motion.div
            key="shop-branch-sheet"
            initial={{ opacity: 0, y: 36, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-t-[28px] sm:rounded-[26px] bg-[#FCF8F2] border border-[#E6D7C4] text-[#24160F] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile Drag Handle */}
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <span className="w-10 h-1 rounded-full bg-[#D8C7B2]" aria-hidden="true" />
            </div>
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-[#FCF8F2]/95 backdrop-blur border-b border-[#EADCC9]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-[#24160F] text-[#FAF4EC] flex items-center justify-center">
              <Navigation className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-black">انتخاب نزدیک‌ترین شعبه گاتان به شما</h3>
              <p className="text-[11px] text-[#7D6553]">
                موقعیت محل سکونت خود را مشخص کنید تا نزدیک‌ترین شعبه با کمترین هزینه ارسال انتخاب شود
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-[#EFE4D5] flex items-center justify-center text-[#5A4333] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleAutoGps}
              disabled={locating}
              className="inline-flex items-center gap-2 rounded-2xl bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE] px-4 py-2.5 text-xs font-bold cursor-pointer transition-colors"
            >
              {locating ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Crosshair className="w-4 h-4" />
              )}
              <span>تشخیص خودکار نزدیک‌ترین شعبه (GPS)</span>
            </button>
            {address && (
              <span className="text-[11px] text-[#6B5342] truncate max-w-xs">
                محل انتخابی: {address}
              </span>
            )}
          </div>

          {gpsError && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
              {gpsError}
            </div>
          )}

          <LocationMapPicker
            theme="editorial"
            lat={lat}
            lng={lng}
            branchPins={branchPins}
            heightClass="h-56"
            showGpsButton={false}
            helperText="پین را روی محل سکونت خود بگذارید تا فاصله تا تمام شعب گاتان محاسبه شود."
            onSelect={({ lat: nextLat, lng: nextLng, address: nextAddr }) => {
              setLat(nextLat);
              setLng(nextLng);
              if (nextAddr) setAddress(nextAddr);
            }}
          />

          <div className="space-y-2.5">
            <div className="text-xs font-bold text-[#4C311E]">
              {isValidGeoCoord(lat, lng) ? 'شعب گاتان به ترتیب نزدیکی به شما:' : 'فهرست شعب فعال گاتان:'}
            </div>
            {ranked.map((item, idx) => {
              const isCurrent = item.branch.id === activeBranchId;
              const isClosest = idx === 0 && item.distanceKm !== null;
              return (
                <div
                  key={item.branch.id}
                  className={`rounded-2xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all ${
                    isClosest
                      ? 'border-[#A9713D] bg-[#F8EFE2]'
                      : 'border-[#E6D7C4] bg-white'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Store className="w-4 h-4 text-[#9E6434]" />
                      <span className="text-sm font-black">{item.branch.name}</span>
                      {isClosest && (
                        <span className="rounded-full bg-[#24160F] text-[#FAF5EE] px-2.5 py-0.5 text-[10px] font-bold">
                          نزدیک‌ترین شعبه
                        </span>
                      )}
                      {isCurrent && (
                        <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[10px] font-bold inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          شعبه فعلی
                        </span>
                      )}
                    </div>
                    {item.branch.address && (
                      <p className="text-[11px] text-[#6B5342] flex items-center gap-1">
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span>{item.branch.address}</span>
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {item.distanceKm !== null && (
                        <span className="font-bold text-[#8C4E27]">
                          فاصله تقریبی: {toFaDigits(item.distanceKm)} کیلومتر
                        </span>
                      )}
                      {item.distanceKm !== null && (
                        <span
                          className={
                            item.withinRadius
                              ? 'text-emerald-700 font-medium'
                              : 'text-rose-700 font-medium'
                          }
                        >
                          {item.withinRadius
                            ? '• در محدوده ارسال پیک'
                            : `• خارج از شعاع پیک (${toFaDigits(item.branch.maxRadiusKm)} km)`}
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onSelectBranch({
                        branch: item.branch,
                        customerLat: lat,
                        customerLng: lng,
                        customerAddress: address || undefined,
                      });
                      onClose();
                    }}
                    className={`rounded-xl px-4 py-2.5 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                      isClosest || !isCurrent
                        ? 'bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE]'
                        : 'border border-[#D5BEA3] text-[#4C2E1B] hover:bg-[#F3E7D7]'
                    }`}
                  >
                    {isCurrent ? 'تأیید همین شعبه' : 'انتخاب این شعبه'}
                  </button>
                </div>
              );
            })}
          </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
