/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { lazy } from 'react';

export function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    msg.includes('ChunkLoadError')
  );
}

/**
 * Resilient React.lazy wrapper that retries transient dynamic-import failures
 * (e.g., dev-server restart or brief network blip) and performs a single
 * session-guarded reload if the module graph changed.
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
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
          await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 400 : 1000));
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
