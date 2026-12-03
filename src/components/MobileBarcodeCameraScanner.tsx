/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Mobile-First Camera Barcode Scanner
 * - User-initiated camera activation (never auto-requests permission on load)
 * - Prefers rear camera (facingMode: 'environment') with camera switch & torch controls
 * - Hybrid decoder: native BarcodeDetector (when supported) with automatic @zxing/browser fallback
 * - Keeps camera stream alive between scans with pause/resume and cooldown debounce
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Pause,
  Play,
  RefreshCw,
  Flashlight,
  Volume2,
  VolumeX,
  AlertTriangle,
  ScanLine,
  ShieldAlert,
  Loader2,
} from 'lucide-react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { toPersianDigits } from '../utils/persianUtils';

export type CameraScannerStatus =
  | 'idle'
  | 'requesting'
  | 'scanning'
  | 'paused'
  | 'permission_denied'
  | 'not_supported'
  | 'error';

interface MobileBarcodeCameraScannerProps {
  onScan: (rawCode: string) => void;
  /** Optional external pause (e.g. while a duplicate confirmation dialog is open) */
  suspendDetection?: boolean;
  /** Default sound beep preference */
  defaultSoundEnabled?: boolean;
  className?: string;
}

interface NativeBarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

const PREFERRED_NATIVE_FORMATS = [
  'ean_13',
  'ean_8',
  'code_128',
  'code_39',
  'upc_a',
  'upc_e',
  'itf',
  'qr_code',
];

function playBeepSound() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime); // C6 crisp scanner beep
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 250);
  } catch {
    // Ignore audio context restrictions
  }
}

export default function MobileBarcodeCameraScanner({
  onScan,
  suspendDetection = false,
  defaultSoundEnabled = true,
  className = '',
}: MobileBarcodeCameraScannerProps) {
  const [status, setStatus] = useState<CameraScannerStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [decoderEngine, setDecoderEngine] = useState<'native' | 'zxing' | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(defaultSoundEnabled);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string>('');
  const [lastDetectedCode, setLastDetectedCode] = useState<string>('');
  const [scanFlash, setScanFlash] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const zxingControlsRef = useRef<IScannerControls | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDetectTickRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  // Refs to keep callbacks fresh without restarting camera stream
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const statusRef = useRef<CameraScannerStatus>(status);
  statusRef.current = status;
  const suspendRef = useRef<boolean>(suspendDetection);
  suspendRef.current = suspendDetection;
  const soundRef = useRef<boolean>(soundEnabled);
  soundRef.current = soundEnabled;
  const lastEmitRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const flashTimerRef = useRef<number | null>(null);

  const isCameraApiAvailable =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

  const stopHardwareAndDecoders = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (zxingControlsRef.current) {
      try {
        zxingControlsRef.current.stop();
      } catch {
        // ignore
      }
      zxingControlsRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      } catch {
        // ignore
      }
    }
    setTorchSupported(false);
    setTorchOn(false);
    setDecoderEngine(null);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      stopHardwareAndDecoders();
    };
  }, [stopHardwareAndDecoders]);

  const handleDecodedValue = useCallback((rawValue: string) => {
    const clean = (rawValue || '').trim();
    if (!clean) return;
    if (statusRef.current !== 'scanning' || suspendRef.current) return;

    const now = Date.now();
    const prev = lastEmitRef.current;
    // Same barcode cooldown: 2000ms; different barcode cooldown: 750ms
    if (prev.code === clean && now - prev.at < 2000) return;
    if (prev.code !== clean && now - prev.at < 750) return;

    lastEmitRef.current = { code: clean, at: now };
    setLastDetectedCode(clean);
    setScanFlash(true);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setScanFlash(false);
    }, 420);

    if (soundRef.current) {
      playBeepSound();
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(60);
      } catch {
        // ignore
      }
    }

    onScanRef.current(clean);
  }, []);

  const startNativeDetectionLoop = useCallback(
    (detector: NativeBarcodeDetectorLike, videoEl: HTMLVideoElement) => {
      const loop = async () => {
        if (!isMountedRef.current || !streamRef.current) return;
        const now = performance.now();
        if (
          now - lastDetectTickRef.current >= 140 &&
          statusRef.current === 'scanning' &&
          !suspendRef.current &&
          videoEl.readyState >= 2 &&
          videoEl.videoWidth > 0
        ) {
          lastDetectTickRef.current = now;
          try {
            const barcodes = await detector.detect(videoEl);
            if (barcodes && barcodes.length > 0 && barcodes[0]?.rawValue) {
              handleDecodedValue(barcodes[0].rawValue);
            }
          } catch {
            // Single frame detection error can be safely ignored
          }
        }
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    },
    [handleDecodedValue]
  );

  const startCamera = useCallback(
    async (preferredDeviceId?: string) => {
      setErrorMessage('');

      if (!isCameraApiAvailable) {
        setStatus('not_supported');
        setErrorMessage(
          'مرورگر یا دستگاه شما از دسترسی به دوربین پشتیبانی نمی‌کند (یا صفحه روی بستر امن HTTPS باز نشده است). می‌توانید از ورود دستی بارکد، جستجوی کالا یا بارکدخوان سخت‌افزاری استفاده کنید.'
        );
        return;
      }

      stopHardwareAndDecoders();
      setStatus('requesting');

      try {
        const videoConstraints: MediaTrackConstraints = preferredDeviceId
          ? {
              deviceId: { exact: preferredDeviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (!isMountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        // Inspect track capabilities (torch + active device id)
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          const settings = videoTrack.getSettings?.();
          if (settings?.deviceId) {
            setActiveDeviceId(settings.deviceId);
          }
          try {
            const caps = (videoTrack.getCapabilities?.() || {}) as MediaTrackCapabilities & {
              torch?: boolean;
            };
            setTorchSupported(Boolean(caps.torch));
            setTorchOn(false);
          } catch {
            setTorchSupported(false);
          }
        }

        // Enumerate cameras after permission is granted
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const cams = devices.filter((d) => d.kind === 'videoinput');
          if (isMountedRef.current) setVideoDevices(cams);
        } catch {
          // ignore enumeration errors
        }

        const videoEl = videoRef.current;
        if (!videoEl) {
          throw new Error('المان نمایش دوربین آماده نیست.');
        }

        videoEl.srcObject = stream;
        videoEl.setAttribute('playsinline', 'true');
        videoEl.muted = true;
        await videoEl.play();

        if (!isMountedRef.current) return;

        // Decide decoder engine: Native BarcodeDetector vs @zxing/browser fallback
        const NativeCtor = (
          window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }
        ).BarcodeDetector;

        let usedNative = false;
        if (NativeCtor) {
          try {
            const supported = NativeCtor.getSupportedFormats
              ? await NativeCtor.getSupportedFormats()
              : PREFERRED_NATIVE_FORMATS;
            const usableFormats = PREFERRED_NATIVE_FORMATS.filter((f) => supported.includes(f));
            if (usableFormats.includes('ean_13') || usableFormats.includes('code_128')) {
              const detector = new NativeCtor({ formats: usableFormats });
              setDecoderEngine('native');
              setStatus('scanning');
              startNativeDetectionLoop(detector, videoEl);
              usedNative = true;
            }
          } catch {
            usedNative = false;
          }
        }

        if (!usedNative) {
          const hints = new Map();
          hints.set(DecodeHintType.POSSIBLE_FORMATS, [
            BarcodeFormat.EAN_13,
            BarcodeFormat.EAN_8,
            BarcodeFormat.CODE_128,
            BarcodeFormat.CODE_39,
            BarcodeFormat.UPC_A,
            BarcodeFormat.UPC_E,
            BarcodeFormat.ITF,
            BarcodeFormat.QR_CODE,
          ]);
          hints.set(DecodeHintType.TRY_HARDER, true);

          const reader = new BrowserMultiFormatReader(hints, {
            delayBetweenScanAttempts: 160,
            delayBetweenScanSuccess: 600,
          });

          setDecoderEngine('zxing');
          setStatus('scanning');

          const controls = await reader.decodeFromStream(stream, videoEl, (result) => {
            if (result) {
              handleDecodedValue(result.getText());
            }
          });

          if (!isMountedRef.current) {
            controls.stop();
            return;
          }
          zxingControlsRef.current = controls;
        }
      } catch (err: unknown) {
        stopHardwareAndDecoders();
        if (!isMountedRef.current) return;

        const name = (err as { name?: string })?.name || '';
        const msg = (err as { message?: string })?.message || '';

        if (
          name === 'NotAllowedError' ||
          name === 'PermissionDeniedError' ||
          name === 'SecurityError'
        ) {
          setStatus('permission_denied');
          setErrorMessage(
            'دسترسی به دوربین توسط کاربر یا مرورگر رد شد. لطفاً از تنظیمات مرورگر اجازه دسترسی دوربین را فعال کنید و دوباره تلاش کنید، یا از ورود دستی بارکد استفاده نمایید.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setStatus('error');
          setErrorMessage(
            'دوربینی روی این دستگاه شناسایی نشد. می‌توانید از بارکدخوان سخت‌افزاری یا ورود دستی بارکد استفاده کنید.'
          );
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setStatus('error');
          setErrorMessage(
            'دوربین در حال استفاده توسط برنامه دیگری است یا در دسترس نیست. برنامه‌های دیگر را ببندید و دوباره تلاش کنید.'
          );
        } else {
          setStatus('error');
          setErrorMessage(
            msg || 'امکان راه‌اندازی دوربین وجود نداشت. از ورود دستی بارکد یا بارکدخوان استفاده کنید.'
          );
        }
      }
    },
    [isCameraApiAvailable, stopHardwareAndDecoders, startNativeDetectionLoop, handleDecodedValue]
  );

  const handleStopCamera = () => {
    stopHardwareAndDecoders();
    setStatus('idle');
    setErrorMessage('');
  };

  const handleTogglePause = () => {
    if (status === 'scanning') {
      setStatus('paused');
    } else if (status === 'paused') {
      lastEmitRef.current = { code: '', at: 0 };
      setStatus('scanning');
    }
  };

  const handleSwitchCamera = () => {
    if (videoDevices.length < 2) return;
    const currentIdx = videoDevices.findIndex((d) => d.deviceId === activeDeviceId);
    const nextIdx = (currentIdx + 1) % videoDevices.length;
    const nextDevice = videoDevices[nextIdx];
    if (nextDevice?.deviceId) {
      startCamera(nextDevice.deviceId);
    }
  };

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track || !torchSupported) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const isCameraActive = status === 'scanning' || status === 'paused' || status === 'requesting';

  return (
    <div
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-sm ${className}`}
    >
      {/* Top Status & Quick Action Bar */}
      <div className="px-3.5 py-2.5 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200">
        <div className="flex items-center gap-2">
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              status === 'scanning' && !suspendDetection
                ? 'bg-emerald-400 animate-pulse'
                : status === 'paused' || suspendDetection
                ? 'bg-amber-400'
                : status === 'requesting'
                ? 'bg-sky-400 animate-pulse'
                : 'bg-slate-500'
            }`}
          />
          <span className="font-black">اسکنر بارکد دوربین موبایل</span>
          {status === 'scanning' && !suspendDetection && (
            <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              آماده اسکن
            </span>
          )}
          {(status === 'paused' || (status === 'scanning' && suspendDetection)) && (
            <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30">
              {suspendDetection ? 'منتظر تأیید اسکن قبلی' : 'متوقف موقت'}
            </span>
          )}
          {decoderEngine && (
            <span className="hidden sm:inline text-[10px] text-slate-400 font-semibold">
              ({decoderEngine === 'native' ? 'موتور بومی' : 'موتور ZXing'})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSoundEnabled((prev) => !prev)}
            title={soundEnabled ? 'قطع صدای بوق اسکن' : 'فعال‌سازی صدای بوق اسکن'}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
          >
            {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
          </button>

          {isCameraActive && torchSupported && (
            <button
              type="button"
              onClick={handleToggleTorch}
              title="چراغ قوه دوربین"
              className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                torchOn
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
              }`}
            >
              <Flashlight className="w-4 h-4" />
            </button>
          )}

          {isCameraActive && videoDevices.length > 1 && (
            <button
              type="button"
              onClick={handleSwitchCamera}
              title="تعویض دوربین (پشت / جلو)"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Camera Viewport */}
      <div className="relative w-full min-h-[240px] sm:min-h-[280px] max-h-[380px] aspect-[4/3] sm:aspect-[16/9] bg-slate-950 flex items-center justify-center overflow-hidden">
        {/* Always mount video element so ref is ready immediately on startCamera */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`w-full h-full object-cover transition-opacity duration-200 ${
            isCameraActive ? 'opacity-100' : 'opacity-0 pointer-events-none absolute inset-0'
          }`}
        />

        {/* Active Scanning Reticle Overlay */}
        {isCameraActive && status !== 'requesting' && (
          <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center p-4">
            <div
              className={`relative w-[84%] max-w-[340px] h-[130px] sm:h-[150px] rounded-2xl border-2 transition-colors duration-200 ${
                scanFlash
                  ? 'border-emerald-400 bg-emerald-400/15 shadow-[0_0_24px_rgba(52,211,153,0.45)]'
                  : status === 'paused' || suspendDetection
                  ? 'border-amber-400/80 bg-slate-950/35'
                  : 'border-white/75 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]'
              }`}
            >
              {/* Corner brackets */}
              <span className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-emerald-400 rounded-tr-xl" />
              <span className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-emerald-400 rounded-tl-xl" />
              <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-emerald-400 rounded-br-xl" />
              <span className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-emerald-400 rounded-bl-xl" />

              {/* Horizontal laser guide */}
              {status === 'scanning' && !suspendDetection && (
                <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 h-0.5 bg-rose-500/90 shadow-[0_0_10px_rgba(244,63,94,0.85)] animate-pulse" />
              )}
            </div>

            <div className="mt-3 px-3 py-1 rounded-lg bg-slate-950/75 text-white text-[11px] font-bold backdrop-blur-xs text-center">
              {status === 'paused'
                ? 'اسکن موقتاً متوقف است — برای ادامه دکمه «ادامه اسکن» را بزنید'
                : suspendDetection
                ? 'اسکن قبلی را تأیید یا لغو کنید تا اسکن بعدی فعال شود'
                : 'بارکد محصول یا لیبل ترازو را داخل کادر نگه دارید'}
            </div>
          </div>
        )}

        {/* Requesting Camera Permission Overlay */}
        {status === 'requesting' && (
          <div className="relative z-10 flex flex-col items-center justify-center gap-3 p-6 text-center text-white">
            <Loader2 className="w-9 h-9 text-emerald-400 animate-spin" />
            <div className="text-sm font-black">در حال درخواست دسترسی و روشن کردن دوربین...</div>
            <p className="text-xs text-slate-300 max-w-xs">
              در صورت نمایش پیام مرورگر، گزینه «اجازه دادن / Allow» را انتخاب کنید.
            </p>
          </div>
        )}

        {/* Idle State (Explicit User Action Required) */}
        {status === 'idle' && (
          <div className="relative z-10 flex flex-col items-center justify-center gap-3.5 p-6 text-center">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <ScanLine className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <div className="text-sm sm:text-base font-black text-white">
                آماده اسکن بارکد مازاد پایان روز
              </div>
              <p className="text-xs text-slate-400 max-w-sm leading-relaxed">
                پشتیبانی از بارکد ثابت کالا و بارکدهای وزنی/تعدادی ترازو (EAN-13 / Code-128). دوربین پس از هر ثبت باز می‌ماند تا اسکن سریع انجام شود.
              </p>
            </div>
            <button
              type="button"
              onClick={() => startCamera()}
              className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-black text-sm shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
            >
              <Camera className="w-5 h-5" />
              <span>فعال‌سازی دوربین پشت و شروع اسکن</span>
            </button>
          </div>
        )}

        {/* Permission Denied / Not Supported / Error States */}
        {(status === 'permission_denied' || status === 'not_supported' || status === 'error') && (
          <div className="relative z-10 flex flex-col items-center justify-center gap-3 p-5 text-center max-w-md">
            <div
              className={`w-12 h-12 rounded-2xl flex items-center justify-center border ${
                status === 'permission_denied'
                  ? 'bg-rose-500/15 border-rose-500/30 text-rose-400'
                  : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
              }`}
            >
              {status === 'permission_denied' ? (
                <ShieldAlert className="w-6 h-6" />
              ) : (
                <AlertTriangle className="w-6 h-6" />
              )}
            </div>
            <div className="text-sm font-black text-white">
              {status === 'permission_denied'
                ? 'دسترسی دوربین مسدود شده است'
                : status === 'not_supported'
                ? 'دوربین در این مرورگر در دسترس نیست'
                : 'خطا در اتصال به دوربین'}
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">{errorMessage}</p>
            {status !== 'not_supported' && (
              <button
                type="button"
                onClick={() => startCamera()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-700 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>تلاش مجدد برای فعال‌سازی دوربین</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom Camera Controls (when active) */}
      {isCameraActive && (
        <div className="px-3.5 py-2.5 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTogglePause}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black transition-colors cursor-pointer ${
                status === 'paused'
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30'
              }`}
            >
              {status === 'paused' ? (
                <>
                  <Play className="w-4 h-4" />
                  <span>ادامه اسکن</span>
                </>
              ) : (
                <>
                  <Pause className="w-4 h-4" />
                  <span>توقف موقت اسکن</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleStopCamera}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-rose-600/80 text-slate-200 hover:text-white border border-slate-700 transition-colors cursor-pointer"
            >
              <CameraOff className="w-4 h-4" />
              <span>بستن دوربین</span>
            </button>
          </div>

          {lastDetectedCode && (
            <div className="text-[11px] text-slate-400 font-semibold truncate max-w-[200px]">
              آخرین اسکن:{' '}
              <span className="font-mono text-emerald-300 font-bold" dir="ltr">
                {toPersianDigits(lastDetectedCode)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
