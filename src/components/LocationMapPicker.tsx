/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Interactive OpenStreetMap (Leaflet) Location Picker for Gatan Storefront & ERP.
 * Supports tap/click pin placement, draggable marker, browser GPS lookup,
 * Persian Nominatim search & reverse-geocoding, branch markers, and coverage radius visualization.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, Loader2, MapPin, Navigation, Search, X } from 'lucide-react';
import { reverseGeocodeApi, searchGeocodeAddressApi } from '../services/onlineStoreService';
import { isValidGeoCoord } from '../shared/onlineStore';

export interface MapBranchPin {
  id: string;
  name: string;
  lat: number;
  lng: number;
  isActive?: boolean;
}

interface LocationMapPickerProps {
  lat: number | null;
  lng: number | null;
  onSelect: (coords: { lat: number; lng: number; address?: string }) => void;
  defaultCenter?: [number, number];
  heightClass?: string;
  theme?: 'editorial' | 'erp';
  branchPins?: MapBranchPin[];
  activeBranchCoords?: { lat: number; lng: number; name?: string } | null;
  maxRadiusKm?: number;
  showSearch?: boolean;
  showGpsButton?: boolean;
  autoReverseGeocode?: boolean;
  helperText?: string;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createCustomerPinIcon(isEditorial: boolean): L.DivIcon {
  const fill = isEditorial ? '#8C4E27' : '#059669';
  const stroke = '#FFFFFF';
  return L.divIcon({
    className: 'gatan-custom-pin',
    iconSize: [38, 46],
    iconAnchor: [19, 44],
    popupAnchor: [0, -40],
    html: `<div style="position:relative;width:38px;height:46px;filter:drop-shadow(0 4px 8px rgba(0,0,0,0.28));">
      <svg viewBox="0 0 38 46" width="38" height="46" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M19 2C9.611 2 2 9.611 2 19c0 12.2 15.1 24.1 16.2 24.96a1.3 1.3 0 0 0 1.6 0C20.9 43.1 36 31.2 36 19 36 9.611 28.389 2 19 2Z" fill="${fill}" stroke="${stroke}" stroke-width="2.5"/>
        <circle cx="19" cy="18.5" r="6.5" fill="${stroke}"/>
      </svg>
    </div>`,
  });
}

function createBranchPinIcon(isActive: boolean): L.DivIcon {
  const bg = isActive ? '#24160F' : '#475569';
  const ring = isActive ? '#D99B58' : '#CBD5E1';
  return L.divIcon({
    className: 'gatan-branch-pin',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16],
    html: `<div style="width:32px;height:32px;border-radius:999px;background:${bg};border:2.5px solid ${ring};display:flex;align-items:center;justify-content:center;color:#FAF5EE;font-weight:800;font-size:12px;box-shadow:0 3px 10px rgba(0,0,0,0.32);">گ</div>`,
  });
}

export const LocationMapPicker: React.FC<LocationMapPickerProps> = ({
  lat,
  lng,
  onSelect,
  defaultCenter = [35.7219, 51.3347],
  heightClass = 'h-64',
  theme = 'editorial',
  branchPins = [],
  activeBranchCoords = null,
  maxRadiusKm,
  showSearch = true,
  showGpsButton = true,
  autoReverseGeocode = true,
  helperText,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const overlaysRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<Array<{ label: string; lat: number; lng: number }>>([]);
  const [locatingGps, setLocatingGps] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const isEditorial = theme === 'editorial';

  const triggerPick = useCallback(
    async (pickedLat: number, pickedLng: number, explicitAddress?: string) => {
      if (!isValidGeoCoord(pickedLat, pickedLng)) return;
      const roundedLat = Number(pickedLat.toFixed(6));
      const roundedLng = Number(pickedLng.toFixed(6));
      setStatusMessage(null);

      if (explicitAddress) {
        onSelectRef.current({ lat: roundedLat, lng: roundedLng, address: explicitAddress });
        return;
      }

      onSelectRef.current({ lat: roundedLat, lng: roundedLng });

      if (autoReverseGeocode) {
        setGeocoding(true);
        try {
          const rev = await reverseGeocodeApi(roundedLat, roundedLng);
          if (rev.displayAddress) {
            onSelectRef.current({
              lat: roundedLat,
              lng: roundedLng,
              address: rev.displayAddress,
            });
          }
        } catch {
          // Keep selected coordinates even if reverse geocode fails
        } finally {
          setGeocoding(false);
        }
      }
    },
    [autoReverseGeocode]
  );

  // Initialize Leaflet map instance
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const initialCenter: [number, number] = isValidGeoCoord(lat, lng)
      ? ([Number(lat), Number(lng)] as [number, number])
      : activeBranchCoords && isValidGeoCoord(activeBranchCoords.lat, activeBranchCoords.lng)
      ? ([activeBranchCoords.lat, activeBranchCoords.lng] as [number, number])
      : ([defaultCenter[0], defaultCenter[1]] as [number, number]);

    const map = L.map(el, {
      center: initialCenter,
      zoom: isValidGeoCoord(lat, lng) ? 15 : 13,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(map);

    const overlays = L.layerGroup().addTo(map);
    overlaysRef.current = overlays;
    mapRef.current = map;

    map.on('click', (evt: L.LeafletMouseEvent) => {
      void triggerPick(evt.latlng.lat, evt.latlng.lng);
    });

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize();
    });
    resizeObserver.observe(el);

    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 180);

    return () => {
      window.clearTimeout(timer);
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      overlaysRef.current = null;
    };
  }, [triggerPick]);

  // Sync customer marker position when lat/lng prop changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (isValidGeoCoord(lat, lng)) {
      const pos: [number, number] = [Number(lat), Number(lng)];
      if (!markerRef.current) {
        const marker = L.marker(pos, {
          draggable: true,
          icon: createCustomerPinIcon(isEditorial),
        }).addTo(map);
        marker.on('dragend', () => {
          const ll = marker.getLatLng();
          void triggerPick(ll.lat, ll.lng);
        });
        markerRef.current = marker;
      } else {
        markerRef.current.setLatLng(pos);
      }

      const currentDist = map.getCenter().distanceTo(L.latLng(pos[0], pos[1]));
      if (currentDist > 120) {
        map.flyTo(pos, Math.max(map.getZoom(), 15), { duration: 0.45 });
      }
    } else if (markerRef.current) {
      markerRef.current.remove();
      markerRef.current = null;
    }
  }, [lat, lng, isEditorial, triggerPick]);

  // Render branch markers, delivery route line, and coverage radius
  useEffect(() => {
    const overlays = overlaysRef.current;
    if (!overlays) return;
    overlays.clearLayers();

    for (const bp of branchPins) {
      if (!isValidGeoCoord(bp.lat, bp.lng)) continue;
      const m = L.marker([bp.lat, bp.lng], {
        icon: createBranchPinIcon(Boolean(bp.isActive)),
        interactive: true,
      });
      m.bindPopup(`<strong>${escapeHtml(bp.name)}</strong><br/><span style="font-size:11px;color:#64748b;">موقعیت شعبه گاتان</span>`);
      m.addTo(overlays);
    }

    if (activeBranchCoords && isValidGeoCoord(activeBranchCoords.lat, activeBranchCoords.lng)) {
      const hasInPins = branchPins.some(
        (b) =>
          Math.abs(b.lat - activeBranchCoords.lat) < 0.0001 &&
          Math.abs(b.lng - activeBranchCoords.lng) < 0.0001
      );
      if (!hasInPins) {
        const bm = L.marker([activeBranchCoords.lat, activeBranchCoords.lng], {
          icon: createBranchPinIcon(true),
        });
        bm.bindPopup(`<strong>${escapeHtml(activeBranchCoords.name || 'شعبه گاتان')}</strong>`);
        bm.addTo(overlays);
      }

      if (maxRadiusKm && maxRadiusKm > 0 && maxRadiusKm <= 60) {
        L.circle([activeBranchCoords.lat, activeBranchCoords.lng], {
          radius: maxRadiusKm * 1000,
          color: isEditorial ? '#A9713D' : '#10b981',
          weight: 1.5,
          dashArray: '6 6',
          fillColor: isEditorial ? '#D99B58' : '#10b981',
          fillOpacity: 0.06,
          interactive: false,
        }).addTo(overlays);
      }

      if (isValidGeoCoord(lat, lng)) {
        L.polyline(
          [
            [activeBranchCoords.lat, activeBranchCoords.lng],
            [Number(lat), Number(lng)],
          ],
          {
            color: isEditorial ? '#8C4E27' : '#059669',
            weight: 2.5,
            dashArray: '6 6',
            opacity: 0.85,
            interactive: false,
          }
        ).addTo(overlays);
      }
    }
  }, [branchPins, activeBranchCoords, maxRadiusKm, lat, lng, isEditorial]);

  const handleSearchSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 2) return;
    setSearching(true);
    setStatusMessage(null);
    try {
      const res = await searchGeocodeAddressApi(q);
      setSearchResults(res.results || []);
      if (!res.results?.length) {
        setStatusMessage('نتیجه‌ای یافت نشد. نام خیابان یا محله را دقیق‌تر وارد کنید یا مستقیماً روی نقشه بزنید.');
      }
    } catch {
      setStatusMessage('جست‌وجو انجام نشد؛ لطفاً موقعیت را مستقیماً روی نقشه انتخاب کنید.');
    } finally {
      setSearching(false);
    }
  };

  const handleLocateGps = () => {
    if (!navigator.geolocation) {
      setStatusMessage('مرورگر شما از موقعیت‌یابی خودکار پشتیبانی نمی‌کند. روی نقشه لمس کنید.');
      return;
    }
    setLocatingGps(true);
    setStatusMessage(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocatingGps(false);
        const { latitude, longitude } = position.coords;
        if (mapRef.current) {
          mapRef.current.flyTo([latitude, longitude], 16, { duration: 0.5 });
        }
        void triggerPick(latitude, longitude);
      },
      (err) => {
        setLocatingGps(false);
        if (err.code === err.PERMISSION_DENIED) {
          setStatusMessage('دسترسی به موقعیت مکانی (GPS) مجاز نشده است. پین را روی نقشه قرار دهید.');
        } else {
          setStatusMessage('دریافت موقعیت فعلی ناموفق بود. می‌توانید مستقیماً روی نقشه لمس کنید.');
        }
      },
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 15_000 }
    );
  };

  return (
    <div className="space-y-2.5" dir="rtl">
      {(showSearch || showGpsButton) && (
        <div className="flex flex-col sm:flex-row gap-2">
          {showSearch && (
            <div className="relative flex-1">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSearchSubmit();
                  }
                }}
                placeholder="جست‌وجوی محله، خیابان یا میدان (مثلاً: سعادت‌آباد، ولیعصر...)"
                className={
                  isEditorial
                    ? 'w-full rounded-xl border border-[#DFCBB3] bg-[#FFFDF9] pr-9 pl-16 py-2.5 text-xs text-[#24160F] placeholder:text-[#967E6B] focus:outline-none focus:border-[#9E6434]'
                    : 'w-full rounded-xl border border-slate-700 bg-slate-900 pr-9 pl-16 py-2 text-xs text-slate-100 placeholder:text-slate-500'
                }
              />
              <Search
                className={`w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 ${
                  isEditorial ? 'text-[#9B7E68]' : 'text-slate-400'
                }`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                  }}
                  className="absolute left-12 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleSearchSubmit()}
                disabled={searching}
                className={`absolute left-1.5 top-1/2 -translate-y-1/2 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                  isEditorial
                    ? 'bg-[#24160F] text-[#FBF7F1] hover:bg-[#3A2418]'
                    : 'bg-emerald-600 text-white hover:bg-emerald-500'
                }`}
              >
                {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'جست‌وجو'}
              </button>

              {searchResults.length > 0 && (
                <div
                  className={`absolute right-0 left-0 top-full mt-1 z-[40] rounded-xl border shadow-xl overflow-hidden max-h-48 overflow-y-auto ${
                    isEditorial
                      ? 'bg-[#FFFDF9] border-[#E3D3BE] divide-y divide-[#F0E6D8]'
                      : 'bg-slate-900 border-slate-700 divide-y divide-slate-800'
                  }`}
                >
                  {searchResults.map((r, idx) => (
                    <button
                      key={`${r.lat}-${r.lng}-${idx}`}
                      type="button"
                      onClick={() => {
                        setSearchResults([]);
                        setSearchQuery(r.label.split('،')[0] || r.label);
                        if (mapRef.current) {
                          mapRef.current.flyTo([r.lat, r.lng], 16, { duration: 0.45 });
                        }
                        void triggerPick(r.lat, r.lng, r.label);
                      }}
                      className={`w-full text-right px-3 py-2 text-xs flex items-start gap-2 transition-colors cursor-pointer ${
                        isEditorial
                          ? 'hover:bg-[#F6ECE0] text-[#2D1D14]'
                          : 'hover:bg-slate-800 text-slate-200'
                      }`}
                    >
                      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                      <span className="line-clamp-2 leading-relaxed">{r.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {showGpsButton && (
            <button
              type="button"
              onClick={handleLocateGps}
              disabled={locatingGps}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                isEditorial
                  ? 'bg-[#F3E7D7] hover:bg-[#EBD8C0] text-[#4C2E1B] border border-[#DFCBB3]'
                  : 'bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 border border-sky-500/30'
              }`}
            >
              {locatingGps ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Crosshair className="w-3.5 h-3.5" />
              )}
              <span>موقعیت فعلی من</span>
            </button>
          )}
        </div>
      )}

      <div
        className={`relative rounded-2xl overflow-hidden border ${
          isEditorial ? 'border-[#DFCBB3]' : 'border-slate-700'
        }`}
      >
        <div ref={containerRef} className={`gatan-leaflet-map w-full ${heightClass}`} />

        {geocoding && (
          <div className="pointer-events-none absolute top-2.5 right-2.5 z-[20] rounded-full bg-black/75 text-white px-3 py-1 text-[11px] font-medium flex items-center gap-1.5 shadow">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>در حال تشخیص نشانی...</span>
          </div>
        )}

        <div
          className={`px-3 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2 border-t ${
            isEditorial
              ? 'bg-[#FAF3E9] border-[#E6D6C2] text-[#6B5342]'
              : 'bg-slate-900/90 border-slate-800 text-slate-400'
          }`}
        >
          <span className="flex items-center gap-1.5">
            <Navigation className="w-3 h-3 shrink-0" />
            {helperText || 'برای انتخاب دقیق نشانی روی نقشه لمس کنید یا پین را بکشید.'}
          </span>
          {isValidGeoCoord(lat, lng) && (
            <span className="font-mono text-[10px] opacity-80" dir="ltr">
              {Number(lat).toFixed(5)}, {Number(lng).toFixed(5)}
            </span>
          )}
        </div>
      </div>

      {statusMessage && (
        <p
          className={`text-[11px] rounded-xl px-3 py-2 ${
            isEditorial
              ? 'bg-amber-50 text-amber-900 border border-amber-200'
              : 'bg-amber-950/40 text-amber-300 border border-amber-700/40'
          }`}
        >
          {statusMessage}
        </p>
      )}
    </div>
  );
};
