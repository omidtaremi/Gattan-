/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface PwaGlobalStore {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
  initialized: boolean;
  listeners: Set<() => void>;
}

const pwaStore: PwaGlobalStore = {
  deferredPrompt: null,
  isInstalled: false,
  initialized: false,
  listeners: new Set(),
};

function notifyPwaListeners() {
  pwaStore.listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  });
}

function detectIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const mediaStandalone =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches ||
      window.matchMedia?.('(display-mode: minimal-ui)')?.matches;
    const iosStandalone =
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    const twaReferrer =
      typeof document !== 'undefined' &&
      document.referrer.startsWith('android-app://');
    return Boolean(mediaStandalone || iosStandalone || twaReferrer);
  } catch {
    return false;
  }
}

/**
 * Must be called once as early as possible (e.g., in src/main.tsx before React mounts)
 * so that Chromium's `beforeinstallprompt` event is never missed during login or async loading.
 */
export function initPwaInstallCapture(): void {
  if (typeof window === 'undefined' || pwaStore.initialized) return;
  pwaStore.initialized = true;
  pwaStore.isInstalled = detectIsStandalone();

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    pwaStore.deferredPrompt = e as BeforeInstallPromptEvent;
    notifyPwaListeners();
  });

  window.addEventListener('appinstalled', () => {
    pwaStore.isInstalled = true;
    pwaStore.deferredPrompt = null;
    notifyPwaListeners();
  });

  try {
    const mq = window.matchMedia('(display-mode: standalone)');
    const onDisplayModeChange = (ev: MediaQueryListEvent) => {
      if (ev.matches) {
        pwaStore.isInstalled = true;
        pwaStore.deferredPrompt = null;
        notifyPwaListeners();
      }
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onDisplayModeChange);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(onDisplayModeChange);
    }
  } catch {
    // ignore unsupported matchMedia listeners
  }
}

export interface PwaEnvironmentInfo {
  isIOS: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  isIOSSafari: boolean;
  isInAppBrowser: boolean;
  isSecureContext: boolean;
}

function detectPwaEnvironment(): PwaEnvironmentInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isIOS: false,
      isAndroid: false,
      isMobile: false,
      isIOSSafari: false,
      isInAppBrowser: false,
      isSecureContext: true,
    };
  }

  const ua = navigator.userAgent || '';
  const uaLower = ua.toLowerCase();

  // iPhone / iPad / iPod + iPadOS 13+ desktop-class Safari (reports MacIntel with touch points)
  const isIPadOSDesktop =
    navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
  const isIOS = /iphone|ipad|ipod/.test(uaLower) || isIPadOSDesktop;
  const isAndroid = /android/.test(uaLower);
  const isMobile =
    isIOS ||
    isAndroid ||
    /mobile|blackberry|iemobile|opera mini|webos/.test(uaLower);

  const isInAppBrowser =
    /instagram|fban|fbav|telegram|whatsapp|line\/|snapchat|twitter|linkedin|wv\)/i.test(
      ua
    );

  // On iOS, Safari has "safari" without CriOS / FxiOS / EdgiOS / OPiOS / in-app WebViews
  const isIOSSafari =
    isIOS &&
    /safari/i.test(ua) &&
    !/crios|fxios|edgios|opios|duckduckgo/i.test(ua) &&
    !isInAppBrowser;

  const isSecureContext =
    Boolean(window.isSecureContext) ||
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';

  return {
    isIOS,
    isAndroid,
    isMobile,
    isIOSSafari,
    isInAppBrowser,
    isSecureContext,
  };
}

export function usePWAInstall() {
  initPwaInstallCapture();

  const [, setVersion] = useState(0);
  const [env] = useState<PwaEnvironmentInfo>(() => detectPwaEnvironment());

  useEffect(() => {
    const sync = () => setVersion((v) => v + 1);
    pwaStore.listeners.add(sync);
    // Re-check standalone state after mount
    const nowStandalone = detectIsStandalone();
    if (nowStandalone !== pwaStore.isInstalled) {
      pwaStore.isInstalled = nowStandalone;
      sync();
    }
    return () => {
      pwaStore.listeners.delete(sync);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent = pwaStore.deferredPrompt;
    if (!promptEvent) return false;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      // Chromium only allows prompt() once per captured event
      pwaStore.deferredPrompt = null;
      if (outcome === 'accepted') {
        pwaStore.isInstalled = true;
      }
      notifyPwaListeners();
      return outcome === 'accepted';
    } catch {
      pwaStore.deferredPrompt = null;
      notifyPwaListeners();
      return false;
    }
  };

  return {
    isInstallable: Boolean(pwaStore.deferredPrompt),
    isInstalled: pwaStore.isInstalled,
    isIOS: env.isIOS,
    isAndroid: env.isAndroid,
    isMobile: env.isMobile,
    isIOSSafari: env.isIOSSafari,
    isInAppBrowser: env.isInAppBrowser,
    isSecureContext: env.isSecureContext,
    canShowInstallEntry:
      !pwaStore.isInstalled &&
      (Boolean(pwaStore.deferredPrompt) || env.isIOS || env.isAndroid),
    install,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}
