/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Production Mobile-First Camera Barcode Scanner
 * - User-initiated camera activation (never auto-requests permission on load)
 * - Smart rear camera selection + continuous autofocus + hardware zoom (1x/1.5x/2x) + torch
 * - Dual-engine frame-by-frame ROI decoder:
 *     1) Native BarcodeDetector (when available)
 *     2) Automatic parallel @zxing/library MultiFormatReader on cropped & contrast-normalized
 *        center ROI + GlobalHistogramBinarizer + 90° rotation + full-frame passes
 * - Never relies on @zxing/browser decodeFromStream (avoids iOS Safari & Android stream stalls)
 * - Includes 1-tap native camera photo capture fallback for macro/low-light/older devices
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
  ImagePlus,
  ZoomIn,
} from 'lucide-react';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  MultiFormatOneDReader,
  QRCodeReader,
  RGBLuminanceSource,
} from '@zxing/library';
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
  detect: (
    source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap
  ) => Promise<Array<{ rawValue?: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  zoom?: { min: number; max: number; step?: number };
  focusMode?: string[];
  exposureMode?: string[];
  whiteBalanceMode?: string[];
}

const PREFERRED_NATIVE_FORMATS = [
  'ean_13',
  'ean_8',
  'code_128',
  'code_39',
  'code_93',
  'upc_a',
  'upc_e',
  'itf',
  'codabar',
  'qr_code',
];

const ZXING_1D_FORMATS = [
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
];

interface ZxingDecoderBundle {
  fast1DHints: Map<DecodeHintType, unknown>;
  deep1DHints: Map<DecodeHintType, unknown>;
  fast1DReader: MultiFormatOneDReader;
  deep1DReader: MultiFormatOneDReader;
  qrReader: QRCodeReader;
}

function createZxingDecoderBundle(): ZxingDecoderBundle {
  const fast1DHints = new Map<DecodeHintType, unknown>();
  fast1DHints.set(DecodeHintType.POSSIBLE_FORMATS, ZXING_1D_FORMATS);

  const deep1DHints = new Map<DecodeHintType, unknown>();
  deep1DHints.set(DecodeHintType.POSSIBLE_FORMATS, ZXING_1D_FORMATS);
  deep1DHints.set(DecodeHintType.TRY_HARDER, true);

  return {
    fast1DHints,
    deep1DHints,
    fast1DReader: new MultiFormatOneDReader(fast1DHints),
    deep1DReader: new MultiFormatOneDReader(deep1DHints),
    qrReader: new QRCodeReader(),
  };
}

/**
 * Convert RGBA ImageData to contrast-stretched grayscale luminance bytes.
 * Mild percentile contrast stretch makes faded thermal scale labels (EAN-13 / Code-128)
 * dramatically easier for 1D decoders to lock onto.
 */
function buildGrayscaleLuminance(
  rgba: Uint8ClampedArray,
  pixelCount: number,
  stretchContrast: boolean
): Uint8ClampedArray {
  const gray = new Uint8ClampedArray(pixelCount);
  let minLum = 255;
  let maxLum = 0;

  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    // Fast Rec.601 luminance approximation
    const lum = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    gray[i] = lum;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  if (stretchContrast) {
    const range = maxLum - minLum;
    if (range > 18 && range < 235) {
      const scale = 255 / range;
      for (let i = 0; i < pixelCount; i++) {
        const v = (gray[i] - minLum) * scale;
        gray[i] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }

  return gray;
}

/** Rotate grayscale luminance buffer 90 degrees clockwise (for vertical barcodes) */
function rotateGrayscale90CW(
  src: Uint8ClampedArray,
  width: number,
  height: number
): { data: Uint8ClampedArray; width: number; height: number } {
  const dst = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    const dstX = height - 1 - y;
    for (let x = 0; x < width; x++) {
      dst[x * height + dstX] = src[rowOffset + x];
    }
  }
  return { data: dst, width: height, height: width };
}

function tryDecodeLuminance(
  bundle: ZxingDecoderBundle,
  luminances: Uint8ClampedArray,
  width: number,
  height: number,
  options: { useGlobalFallback?: boolean; deep?: boolean; includeQr?: boolean } = {}
): string | null {
  const source = new RGBLuminanceSource(luminances, width, height);
  const reader = options.deep ? bundle.deep1DReader : bundle.fast1DReader;
  const hints = options.deep ? bundle.deep1DHints : bundle.fast1DHints;

  // 1) Fast 1D scan with GlobalHistogramBinarizer (excels on 1D barcodes & scale thermal labels)
  try {
    const result = reader.decode(new BinaryBitmap(new GlobalHistogramBinarizer(source)), hints);
    const text = result?.getText()?.trim();
    if (text) return text;
  } catch {
    // Not found
  } finally {
    reader.reset();
  }

  // 2) HybridBinarizer fallback (excels under uneven lighting / shadows)
  if (options.useGlobalFallback) {
    try {
      const result = reader.decode(new BinaryBitmap(new HybridBinarizer(source)), hints);
      const text = result?.getText()?.trim();
      if (text) return text;
    } catch {
      // Not found
    } finally {
      reader.reset();
    }
  }

  // 3) Optional QR code pass
  if (options.includeQr) {
    try {
      const result = bundle.qrReader.decode(new BinaryBitmap(new HybridBinarizer(source)));
      const text = result?.getText()?.trim();
      if (text) return text;
    } catch {
      // Not found
    } finally {
      bundle.qrReader.reset();
    }
  }

  return null;
}

function decodeCanvasWithZxing(
  bundle: ZxingDecoderBundle,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  options: { tryRotated?: boolean; tryGlobal?: boolean; deep?: boolean; includeQr?: boolean } = {}
): string | null {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 32 || h < 32) return null;

  const imgData = ctx.getImageData(0, 0, w, h);
  const pixelCount = w * h;

  // Pass 1: Contrast-stretched horizontal (best for thermal scale 1D labels)
  const stretched = buildGrayscaleLuminance(imgData.data, pixelCount, true);
  const res1 = tryDecodeLuminance(bundle, stretched, w, h, {
    useGlobalFallback: Boolean(options.tryGlobal),
    deep: Boolean(options.deep),
    includeQr: Boolean(options.includeQr),
  });
  if (res1) return res1;

  // Pass 2: 90-degree rotated (handles vertical barcodes or sideways phone grip)
  if (options.tryRotated) {
    const rot = rotateGrayscale90CW(stretched, w, h);
    const resRot = tryDecodeLuminance(bundle, rot.data, rot.width, rot.height, {
      useGlobalFallback: true,
      deep: Boolean(options.deep),
      includeQr: false,
    });
    if (resRot) return resRot;
  }

  return null;
}

function pickPreferredRearCameraId(devices: MediaDeviceInfo[]): string | undefined {
  const rearCandidates = devices.filter((d) => {
    const label = (d.label || '').toLowerCase();
    return /back|rear|environment|پشت|خلف/.test(label);
  });
  if (rearCandidates.length === 0) return undefined;
  if (rearCandidates.length === 1) return rearCandidates[0].deviceId;

  // Avoid ultra-wide / macro / depth / telephoto lenses that struggle with close 1D barcode focus
  const mainRear = rearCandidates.find((d) => {
    const label = (d.label || '').toLowerCase();
    return !/ultra|wide\s*angle|0\.5|macro|depth|tele|tof|infrared/.test(label);
  });
  return (mainRear || rearCandidates[0]).deviceId;
}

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
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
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
  const [photoFeedback, setPhotoFeedback] = useState<string>('');
  const [isDecodingPhoto, setIsDecodingPhoto] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(defaultSoundEnabled);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [currentZoom, setCurrentZoom] = useState<number>(1);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string>('');
  const [lastDetectedCode, setLastDetectedCode] = useState<string>('');
  const [scanFlash, setScanFlash] = useState<boolean>(false);
  const [focusPulse, setFocusPulse] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDetectTickRef = useRef<number>(0);
  const frameCounterRef = useRef<number>(0);
  const isDetectingFrameRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  const roiCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fullCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const zxingBundleRef = useRef<ZxingDecoderBundle | null>(null);
  const nativeDetectorRef = useRef<NativeBarcodeDetectorLike | null>(null);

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
  const focusTimerRef = useRef<number | null>(null);

  // Reset same-code cooldown when parent clears activeScan so consecutive scans are immediate
  useEffect(() => {
    if (!suspendDetection) {
      lastEmitRef.current = { code: '', at: 0 };
    }
  }, [suspendDetection]);

  const isCameraApiAvailable =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

  const stopHardwareAndDecoders = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    isDetectingFrameRef.current = false;
    nativeDetectorRef.current = null;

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
    setZoomRange(null);
    setCurrentZoom(1);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
      stopHardwareAndDecoders();
    };
  }, [stopHardwareAndDecoders]);

  const handleDecodedValue = useCallback((rawValue: string, bypassStatusCheck = false) => {
    const clean = (rawValue || '').trim();
    if (!clean) return;
    if (!bypassStatusCheck && (statusRef.current !== 'scanning' || suspendRef.current)) return;

    const now = Date.now();
    const prev = lastEmitRef.current;
    if (!bypassStatusCheck) {
      if (prev.code === clean && now - prev.at < 1800) return;
      if (prev.code !== clean && now - prev.at < 650) return;
    }

    lastEmitRef.current = { code: clean, at: now };
    setLastDetectedCode(clean);
    setPhotoFeedback('');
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

  const ensureCanvasesAndReader = useCallback(() => {
    if (!roiCanvasRef.current) {
      roiCanvasRef.current = document.createElement('canvas');
    }
    if (!fullCanvasRef.current) {
      fullCanvasRef.current = document.createElement('canvas');
    }
    if (!zxingBundleRef.current) {
      zxingBundleRef.current = createZxingDecoderBundle();
    }
  }, []);

  const startDualEngineDetectionLoop = useCallback(
    (videoEl: HTMLVideoElement) => {
      ensureCanvasesAndReader();
      frameCounterRef.current = 0;
      lastDetectTickRef.current = 0;

      const loop = () => {
        if (!isMountedRef.current || !streamRef.current) return;

        const now = performance.now();
        if (
          !isDetectingFrameRef.current &&
          now - lastDetectTickRef.current >= 100 &&
          statusRef.current === 'scanning' &&
          !suspendRef.current &&
          videoEl.readyState >= 2 &&
          videoEl.videoWidth > 0 &&
          videoEl.videoHeight > 0
        ) {
          lastDetectTickRef.current = now;
          isDetectingFrameRef.current = true;
          const tick = ++frameCounterRef.current;

          (async () => {
            try {
              const vw = videoEl.videoWidth;
              const vh = videoEl.videoHeight;

              // Crop center scanning ROI (matches visual reticle + removes background noise)
              const roiCanvas = roiCanvasRef.current!;
              const roiCtx = roiCanvas.getContext('2d', { willReadFrequently: true });
              let roiReady = false;

              if (roiCtx) {
                const cropW = Math.max(160, Math.round(vw * 0.88));
                const cropH = Math.max(120, Math.round(vh * 0.56));
                const cropX = Math.round((vw - cropW) / 2);
                const cropY = Math.round((vh - cropH) / 2);

                const scale = Math.min(1, 840 / cropW);
                const dstW = Math.max(160, Math.round(cropW * scale));
                const dstH = Math.max(100, Math.round(cropH * scale));

                if (roiCanvas.width !== dstW || roiCanvas.height !== dstH) {
                  roiCanvas.width = dstW;
                  roiCanvas.height = dstH;
                }
                roiCtx.drawImage(videoEl, cropX, cropY, cropW, cropH, 0, 0, dstW, dstH);
                roiReady = true;
              }

              // 1) Engine A: Native BarcodeDetector (if available) on live video or ROI canvas
              const nativeDetector = nativeDetectorRef.current;
              if (nativeDetector) {
                try {
                  const found = await nativeDetector.detect(
                    tick % 2 === 0 && roiReady ? roiCanvas : videoEl
                  );
                  const raw = found?.find((b) => b?.rawValue?.trim())?.rawValue;
                  if (raw) {
                    handleDecodedValue(raw);
                    return;
                  }
                } catch {
                  // Native detector failed on this frame — seamlessly fall through to ZXing
                }
              }

              // 2) Engine B: Custom fast ZXing 1D + QR decoder on ROI (always runs as guaranteed fallback!)
              const bundle = zxingBundleRef.current!;
              if (roiReady && roiCtx) {
                const decodedRoi = decodeCanvasWithZxing(bundle, roiCanvas, roiCtx, {
                  tryGlobal: true,
                  tryRotated: tick % 2 === 0,
                  deep: tick % 5 === 0,
                  includeQr: tick % 3 === 0,
                });
                if (decodedRoi) {
                  handleDecodedValue(decodedRoi);
                  return;
                }
              }

              // 3) Periodic full-frame pass (every 4th tick) for off-center barcodes or larger QR codes
              if (tick % 4 === 0) {
                const fullCanvas = fullCanvasRef.current!;
                const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
                if (fullCtx) {
                  const fullScale = Math.min(1, 860 / Math.max(vw, vh));
                  const fw = Math.max(160, Math.round(vw * fullScale));
                  const fh = Math.max(120, Math.round(vh * fullScale));
                  if (fullCanvas.width !== fw || fullCanvas.height !== fh) {
                    fullCanvas.width = fw;
                    fullCanvas.height = fh;
                  }
                  fullCtx.drawImage(videoEl, 0, 0, vw, vh, 0, 0, fw, fh);
                  const decodedFull = decodeCanvasWithZxing(bundle, fullCanvas, fullCtx, {
                    tryGlobal: true,
                    tryRotated: tick % 8 === 0,
                    deep: false,
                    includeQr: true,
                  });
                  if (decodedFull) {
                    handleDecodedValue(decodedFull);
                    return;
                  }
                }
              }
            } catch {
              // Single frame decode error — continue smoothly
            } finally {
              isDetectingFrameRef.current = false;
            }
          })();
        }

        rafRef.current = requestAnimationFrame(loop);
      };

      rafRef.current = requestAnimationFrame(loop);
    },
    [ensureCanvasesAndReader, handleDecodedValue]
  );

  const applyCameraFocusAndZoom = useCallback(async (track: MediaStreamTrack, desiredZoom?: number) => {
    try {
      const caps = (track.getCapabilities?.() || {}) as ExtendedTrackCapabilities;
      setTorchSupported(Boolean(caps.torch));
      setTorchOn(false);

      const advanced: Record<string, unknown> = {};

      if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        advanced.focusMode = 'continuous';
      }
      if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
        advanced.exposureMode = 'continuous';
      }
      if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) {
        advanced.whiteBalanceMode = 'continuous';
      }

      if (caps.zoom && typeof caps.zoom.min === 'number' && typeof caps.zoom.max === 'number' && caps.zoom.max > caps.zoom.min) {
        setZoomRange({ min: caps.zoom.min, max: caps.zoom.max });
        // Slight 1.4x default zoom helps main lenses focus sharply on small scale labels from comfortable distance
        const targetZoom =
          desiredZoom !== undefined
            ? Math.min(caps.zoom.max, Math.max(caps.zoom.min, desiredZoom))
            : caps.zoom.max >= 2
              ? Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1.4))
              : caps.zoom.min;
        advanced.zoom = targetZoom;
        setCurrentZoom(Number(targetZoom.toFixed(1)));
      } else {
        setZoomRange(null);
        setCurrentZoom(1);
      }

      if (Object.keys(advanced).length > 0) {
        await track.applyConstraints({
          advanced: [advanced as MediaTrackConstraintSet],
        });
      }
    } catch {
      // Unsupported advanced constraints on some browsers (e.g. iOS Safari) — safe to ignore
    }
  }, []);

  const acquireCameraStream = useCallback(async (preferredDeviceId?: string): Promise<MediaStream> => {
    const attempts: MediaStreamConstraints[] = preferredDeviceId
      ? [
          {
            video: {
              deviceId: { exact: preferredDeviceId },
              width: { ideal: 1920, min: 640 },
              height: { ideal: 1080, min: 480 },
            },
            audio: false,
          },
          {
            video: { deviceId: { exact: preferredDeviceId } },
            audio: false,
          },
        ]
      : [
          {
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920, min: 640 },
              height: { ideal: 1080, min: 480 },
            },
            audio: false,
          },
          {
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          },
          {
            video: { facingMode: 'environment' },
            audio: false,
          },
          {
            video: true,
            audio: false,
          },
        ];

    let lastErr: unknown = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err: unknown) {
        lastErr = err;
        const name = (err as { name?: string })?.name || '';
        // Stop immediately on permission denial or missing hardware
        if (
          name === 'NotAllowedError' ||
          name === 'PermissionDeniedError' ||
          name === 'SecurityError' ||
          name === 'NotFoundError' ||
          name === 'DevicesNotFoundError'
        ) {
          throw err;
        }
      }
    }
    throw lastErr || new Error('امکان دسترسی به دوربین وجود نداشت.');
  }, []);

  const startCamera = useCallback(
    async (preferredDeviceId?: string, allowAutoMainRearSwitch = true) => {
      setErrorMessage('');
      setPhotoFeedback('');

      if (!isCameraApiAvailable) {
        setStatus('not_supported');
        setErrorMessage(
          'مرورگر یا دستگاه شما از دسترسی زنده به دوربین پشتیبانی نمی‌کند (یا صفحه روی بستر امن HTTPS باز نشده است). می‌توانید از دکمه «اسکن با عکس دوربین» یا ورود دستی بارکد استفاده کنید.'
        );
        return;
      }

      stopHardwareAndDecoders();
      setStatus('requesting');

      try {
        let stream = await acquireCameraStream(preferredDeviceId);

        if (!isMountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        // Enumerate cameras now that labels are unlocked
        let cams: MediaDeviceInfo[] = [];
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          cams = devices.filter((d) => d.kind === 'videoinput');
          if (isMountedRef.current) setVideoDevices(cams);
        } catch {
          // ignore enumeration errors
        }

        // On multi-lens Android phones, switch away from ultra-wide/macro lens to the main rear camera
        let videoTrack = stream.getVideoTracks()[0];
        if (!preferredDeviceId && allowAutoMainRearSwitch && cams.length > 1 && videoTrack) {
          const curLabel = (videoTrack.label || '').toLowerCase();
          const curId = videoTrack.getSettings?.()?.deviceId;
          const isSuboptimalLens = /ultra|wide\s*angle|0\.5|macro|depth|tele/.test(curLabel);
          if (isSuboptimalLens) {
            const betterRearId = pickPreferredRearCameraId(cams);
            if (betterRearId && betterRearId !== curId) {
              try {
                const betterStream = await acquireCameraStream(betterRearId);
                stream.getTracks().forEach((t) => t.stop());
                stream = betterStream;
                videoTrack = stream.getVideoTracks()[0];
              } catch {
                // Keep original stream if switch fails
              }
            }
          }
        }

        if (!isMountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        if (videoTrack) {
          const settings = videoTrack.getSettings?.();
          if (settings?.deviceId) {
            setActiveDeviceId(settings.deviceId);
          }
          await applyCameraFocusAndZoom(videoTrack);
        }

        const videoEl = videoRef.current;
        if (!videoEl) {
          throw new Error('المان نمایش دوربین آماده نیست.');
        }

        videoEl.srcObject = stream;
        videoEl.setAttribute('playsinline', 'true');
        videoEl.setAttribute('webkit-playsinline', 'true');
        videoEl.muted = true;
        await videoEl.play();

        if (!isMountedRef.current) return;

        // Prepare optional Native BarcodeDetector (runs alongside ZXing fallback, never blocks it!)
        nativeDetectorRef.current = null;
        const NativeCtor = (
          window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }
        ).BarcodeDetector;
        if (NativeCtor) {
          try {
            const supported = NativeCtor.getSupportedFormats
              ? await NativeCtor.getSupportedFormats()
              : PREFERRED_NATIVE_FORMATS;
            const usableFormats = PREFERRED_NATIVE_FORMATS.filter((f) => supported.includes(f));
            if (usableFormats.length > 0) {
              nativeDetectorRef.current = new NativeCtor({ formats: usableFormats });
            }
          } catch {
            nativeDetectorRef.current = null;
          }
        }

        setStatus('scanning');
        startDualEngineDetectionLoop(videoEl);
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
            'دسترسی به دوربین توسط کاربر یا مرورگر رد شد. لطفاً از تنظیمات مرورگر اجازه دوربین را فعال کنید یا از دکمه «اسکن با عکس دوربین» استفاده نمایید.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setStatus('error');
          setErrorMessage(
            'دوربینی روی این دستگاه شناسایی نشد. می‌توانید از بارکدخوان سخت‌افزاری یا ورود دستی بارکد استفاده کنید.'
          );
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setStatus('error');
          setErrorMessage(
            'دوربین در حال استفاده توسط برنامه دیگری است. برنامه‌های دیگر را ببندید و دوباره تلاش کنید.'
          );
        } else {
          setStatus('error');
          setErrorMessage(
            msg || 'امکان راه‌اندازی دوربین وجود نداشت. از اسکن با عکس یا ورود دستی بارکد استفاده کنید.'
          );
        }
      }
    },
    [
      isCameraApiAvailable,
      stopHardwareAndDecoders,
      acquireCameraStream,
      applyCameraFocusAndZoom,
      startDualEngineDetectionLoop,
    ]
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
      startCamera(nextDevice.deviceId, false);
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

  const handleCycleZoom = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track || !zoomRange) return;
    const steps = [1, 1.5, 2, 2.5].filter((z) => z >= zoomRange.min && z <= zoomRange.max);
    if (steps.length < 2) return;
    const nextStep = steps.find((z) => z > currentZoom + 0.1) ?? steps[0];
    try {
      await track.applyConstraints({
        advanced: [{ zoom: nextStep } as MediaTrackConstraintSet],
      });
      setCurrentZoom(nextStep);
    } catch {
      // ignore zoom error
    }
  };

  const handleTapRefocus = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track || status !== 'scanning') return;
    setFocusPulse(true);
    if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setFocusPulse(false);
    }, 550);

    try {
      const caps = (track.getCapabilities?.() || {}) as ExtendedTrackCapabilities;
      if (Array.isArray(caps.focusMode)) {
        if (caps.focusMode.includes('single-shot')) {
          await track.applyConstraints({
            advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet],
          });
        }
        if (caps.focusMode.includes('continuous')) {
          window.setTimeout(() => {
            track
              .applyConstraints({
                advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
              })
              .catch(() => {});
          }, 300);
        }
      }
    } catch {
      // ignore
    }
  };

  /** Decode a still photo captured via the device's native camera app (high-res OS autofocus) */
  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsDecodingPhoto(true);
    setPhotoFeedback('');
    ensureCanvasesAndReader();

    try {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('خطا در خواندن تصویر انتخاب‌شده'));
          el.src = objectUrl;
        });

        const canvas = fullCanvasRef.current!;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('مرورگر امکان پردازش تصویر را ندارد.');

        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(160, Math.round(img.naturalWidth * scale));
        const h = Math.max(120, Math.round(img.naturalHeight * scale));
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(img, 0, 0, w, h);

        let detected: string | null = null;

        // 1) Try native BarcodeDetector on photo
        const NativeCtor = (
          window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }
        ).BarcodeDetector;
        if (NativeCtor) {
          try {
            const det = new NativeCtor({ formats: PREFERRED_NATIVE_FORMATS });
            const found = await det.detect(canvas);
            detected = found?.find((b) => b?.rawValue?.trim())?.rawValue || null;
          } catch {
            // ignore
          }
        }

        const bundle = zxingBundleRef.current!;

        // 2) Try ZXing full image (horizontal + 90° rotated + deep + QR)
        if (!detected) {
          detected = decodeCanvasWithZxing(bundle, canvas, ctx, {
            tryGlobal: true,
            tryRotated: true,
            deep: true,
            includeQr: true,
          });
        }

        // 3) Try ZXing center-cropped strip of the photo (great when barcode is small in frame)
        if (!detected) {
          const roiCanvas = roiCanvasRef.current!;
          const roiCtx = roiCanvas.getContext('2d', { willReadFrequently: true });
          if (roiCtx) {
            const cw = Math.round(w * 0.78);
            const ch = Math.round(h * 0.55);
            const cx = Math.round((w - cw) / 2);
            const cy = Math.round((h - ch) / 2);
            roiCanvas.width = cw;
            roiCanvas.height = ch;
            roiCtx.drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch);
            detected = decodeCanvasWithZxing(bundle, roiCanvas, roiCtx, {
              tryGlobal: true,
              tryRotated: true,
              deep: true,
              includeQr: true,
            });
          }
        }

        if (detected) {
          handleDecodedValue(detected, true);
        } else {
          setPhotoFeedback(
            'بارکدی در عکس تشخیص داده نشد. لطفاً با نور کافی، کمی نزدیک‌تر و واضح‌تر از بارکد عکس بگیرید.'
          );
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      setPhotoFeedback('خطا در پردازش تصویر بارکد. لطفاً مجدداً تلاش کنید.');
    } finally {
      if (isMountedRef.current) setIsDecodingPhoto(false);
    }
  };

  const isCameraActive = status === 'scanning' || status === 'paused' || status === 'requesting';

  return (
    <div
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-sm ${className}`}
    >
      {/* Hidden native camera photo input for fallback high-res autofocus scanning */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handlePhotoFileChange}
        className="hidden"
      />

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

          {isCameraActive && zoomRange && zoomRange.max > zoomRange.min && (
            <button
              type="button"
              onClick={handleCycleZoom}
              title="بزرگنمایی دوربین برای بارکدهای ریز"
              className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer inline-flex items-center gap-1 text-[11px] font-bold tabular-nums"
            >
              <ZoomIn className="w-3.5 h-3.5 text-sky-400" />
              <span dir="ltr">{currentZoom}x</span>
            </button>
          )}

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
              title="تعویض لنز / دوربین"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Camera Viewport */}
      <div
        onClick={isCameraActive && status === 'scanning' ? handleTapRefocus : undefined}
        className="relative w-full min-h-[250px] sm:min-h-[280px] max-h-[380px] aspect-[4/3] sm:aspect-[16/9] bg-slate-950 flex items-center justify-center overflow-hidden"
      >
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
              className={`relative w-[86%] max-w-[360px] h-[140px] sm:h-[160px] rounded-2xl border-2 transition-all duration-200 ${
                scanFlash
                  ? 'border-emerald-400 bg-emerald-400/15 shadow-[0_0_24px_rgba(52,211,153,0.45)]'
                  : focusPulse
                  ? 'border-sky-400 scale-[0.98] shadow-[0_0_0_9999px_rgba(2,6,23,0.42)]'
                  : status === 'paused' || suspendDetection
                  ? 'border-amber-400/80 bg-slate-950/35'
                  : 'border-white/75 shadow-[0_0_0_9999px_rgba(2,6,23,0.42)]'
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
                : 'بارکد را با فاصله ۱۵ تا ۲۵ سانتی‌متر داخل کادر نگه دارید (برای فوکوس روی تصویر بزنید)'}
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
                پشتیبانی از بارکد ثابت کالا و بارکدهای وزنی/تعدادی ترازو (EAN-13 / Code-128).
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => startCamera()}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-black text-sm shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
              >
                <Camera className="w-5 h-5" />
                <span>فعال‌سازی دوربین و شروع اسکن</span>
              </button>
              <button
                type="button"
                disabled={isDecodingPhoto}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 font-bold text-xs border border-slate-700 transition-colors cursor-pointer disabled:opacity-60"
              >
                {isDecodingPhoto ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ImagePlus className="w-4 h-4 text-sky-400" />
                )}
                <span>اسکن با عکس دوربین</span>
              </button>
            </div>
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
                ? 'دوربین زنده در این مرورگر در دسترس نیست'
                : 'خطا در اتصال به دوربین'}
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">{errorMessage}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {status !== 'not_supported' && (
                <button
                  type="button"
                  onClick={() => startCamera()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-700 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>تلاش مجدد</span>
                </button>
              )}
              <button
                type="button"
                disabled={isDecodingPhoto}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {isDecodingPhoto ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ImagePlus className="w-3.5 h-3.5" />
                )}
                <span>اسکن با عکس دوربین</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Photo decode feedback */}
      {photoFeedback && (
        <div className="px-3.5 py-2 bg-amber-950/60 border-t border-amber-500/30 text-amber-200 text-[11px] font-bold flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
          <span>{photoFeedback}</span>
        </div>
      )}

      {/* Bottom Camera Controls (when active) */}
      {isCameraActive && (
        <div className="px-3.5 py-2.5 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTogglePause}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-black transition-colors cursor-pointer ${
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
                  <span>توقف موقت</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={isDecodingPhoto}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 transition-colors cursor-pointer disabled:opacity-60"
              title="اگر دوربین زنده فوکوس نکرد، با دوربین اصلی گوشی عکس بگیرید"
            >
              {isDecodingPhoto ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImagePlus className="w-4 h-4" />
              )}
              <span>اسکن با عکس</span>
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
