/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Real-time SSE event hub (per-branch push notifications) &
 * Safe static image upload / Base64 extraction to disk for Ubuntu 24 VPS + Nginx.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { Response } from 'express';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';

export interface DbRealtimeEvent {
  type: 'db_update' | 'db_full_reload' | 'roles_update' | 'online_order_created' | 'online_order_updated';
  branchId: string;
  keys: string[];
  versions?: Record<string, number>;
  actorUsername?: string;
  orderCode?: string;
  timestamp: string;
}

interface SseClient {
  id: string;
  res: Response;
  branchId: string;
  username: string;
  heartbeatTimer: ReturnType<typeof setInterval>;
}

const branchClients = new Map<string, Set<SseClient>>();

export function registerSseClient(
  res: Response,
  branchId: string,
  username: string
): () => void {
  const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;

  // Headers tailored for zero buffering behind Nginx on Ubuntu 24
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Send initial connected event immediately
  const connectedPayload = JSON.stringify({
    type: 'connected',
    branchId: safeBranch,
    timestamp: new Date().toISOString(),
  });
  res.write(`event: connected\ndata: ${connectedPayload}\n\n`);

  const client: SseClient = {
    id: crypto.randomUUID(),
    res,
    branchId: safeBranch,
    username,
    heartbeatTimer: setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        cleanup();
      }
    }, 25_000),
  };

  let set = branchClients.get(safeBranch);
  if (!set) {
    set = new Set<SseClient>();
    branchClients.set(safeBranch, set);
  }
  set.add(client);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(client.heartbeatTimer);
    const currentSet = branchClients.get(safeBranch);
    if (currentSet) {
      currentSet.delete(client);
      if (currentSet.size === 0) {
        branchClients.delete(safeBranch);
      }
    }
  };

  return cleanup;
}

export function broadcastBranchUpdate(
  branchId: string | undefined,
  payload: Omit<DbRealtimeEvent, 'branchId' | 'timestamp'>
): void {
  const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  const clients = branchClients.get(safeBranch);
  if (!clients || clients.size === 0) return;

  const eventObj: DbRealtimeEvent = {
    ...payload,
    branchId: safeBranch,
    timestamp: new Date().toISOString(),
  };
  const serialized = `event: ${eventObj.type}\ndata: ${JSON.stringify(eventObj)}\n\n`;

  for (const client of Array.from(clients)) {
    try {
      client.res.write(serialized);
    } catch {
      clearInterval(client.heartbeatTimer);
      clients.delete(client);
    }
  }
}

export function broadcastAllBranchesUpdate(
  payload: Omit<DbRealtimeEvent, 'branchId' | 'timestamp'>
): void {
  for (const branchId of Array.from(branchClients.keys())) {
    broadcastBranchUpdate(branchId, payload);
  }
}

export function getRealtimeStats(): { totalClients: number; byBranch: Record<string, number> } {
  const byBranch: Record<string, number> = {};
  let totalClients = 0;
  for (const [bId, set] of branchClients.entries()) {
    byBranch[bId] = set.size;
    totalClients += set.size;
  }
  return { totalClients, byBranch };
}

// ============================================================================
// Static Image Storage & Automatic Base64 Offloading (/uploads)
// ============================================================================

const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const MAX_UPLOAD_IMAGE_BYTES = 12 * 1024 * 1024; // 12 MB raw upload ceiling before WebP optimization
const SERVER_WEBP_REENCODE_THRESHOLD_BYTES = 260 * 1024; // Re-optimize oversized WebP > 260KB
const MIN_OFFLOAD_BASE64_LENGTH = 2048; // Only offload non-trivial images (>~1.5KB)

export const IMAGE_BEARING_COLLECTIONS = new Set<string>([
  'products',
  'digitalMenu',
  'items',
  'personnel',
  'customers',
  'suppliers',
]);

export function getUploadsRootDir(): string {
  const configured = (process.env.UPLOADS_DIR || '').trim();
  const dir = configured ? path.resolve(configured) : path.resolve(process.cwd(), 'uploads');
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  } catch {
    const tmpDir = '/tmp/gatan-uploads';
    try {
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }
    } catch {
      // ignore
    }
    return tmpDir;
  }
}

function sanitizeBranchFolder(branchId?: string): string {
  const raw = String(branchId || DEFAULT_BRANCH_ID).trim().toLowerCase();
  const clean = raw.replace(/[^a-z0-9_-]/g, '');
  return clean || 'branch-1';
}

const DATA_URL_REGEX = /^data:(image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|heic|heif));base64,([A-Za-z0-9+/=\s]+)$/i;

let serverMagickChecked = false;
let serverMagickAvailable = false;

function canUseServerMagickConvert(): boolean {
  if (serverMagickChecked) return serverMagickAvailable;
  serverMagickChecked = true;
  try {
    execFileSync('convert', ['-version'], { stdio: 'ignore', timeout: 2000 });
    serverMagickAvailable = true;
  } catch {
    serverMagickAvailable = false;
  }
  return serverMagickAvailable;
}

function tryConvertBufferToOptimizedWebp(inputBuffer: Buffer, sourceExt: string): Buffer | null {
  if (!canUseServerMagickConvert()) return null;
  try {
    // Use fixed argv without shell interpolation; read from stdin with explicit format prefix and output WebP to stdout
    const formatPrefix = sourceExt === 'jpg' ? 'jpeg:-' : `${sourceExt}:-`;
    const converted = execFileSync(
      'convert',
      [
        formatPrefix,
        '-auto-orient',
        '-strip',
        '-resize',
        '1440x1440>',
        '-quality',
        '82',
        '-define',
        'webp:method=6',
        'webp:-',
      ],
      {
        input: inputBuffer,
        maxBuffer: 15 * 1024 * 1024,
        timeout: 8000,
        stdio: ['pipe', 'pipe', 'ignore'],
      }
    );
    if (converted && converted.length > 0) {
      return converted;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates and saves a Base64 image Data URL to `<uploadsDir>/<branch>/<sha256>.webp`.
 * Automatically converts non-WebP or oversized images to crisp, lightweight WebP on the server.
 */
export function saveBase64ImageToDisk(
  dataUrl: string,
  branchId?: string
): { ok: true; url: string; sizeBytes: number; format?: string } | { ok: false; error: string } {
  if (typeof dataUrl !== 'string') {
    return { ok: false, error: 'فرمت تصویر نامعتبر است.' };
  }
  const match = dataUrl.trim().match(DATA_URL_REGEX);
  if (!match) {
    return {
      ok: false,
      error: 'فقط فایل‌های تصویری استاندارد (JPG، PNG، WEBP، AVIF، BMP، GIF، HEIC) مجاز هستند.',
    };
  }

  const mime = match[1].toLowerCase();
  let ext = ALLOWED_IMAGE_MIME_TO_EXT[mime];
  if (!ext) {
    return { ok: false, error: 'نوع فایل تصویری پشتیبانی نمی‌شود.' };
  }

  const base64Body = match[2].replace(/\s+/g, '');
  let buffer: Buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'تصویر ارسالی خالی است.' };
  }
  if (buffer.length > MAX_UPLOAD_IMAGE_BYTES) {
    return { ok: false, error: 'حجم تصویر بیش از حد مجاز (۱۲ مگابایت) است.' };
  }

  // Magic-byte signature check to prevent disguised non-image uploads from reaching ImageMagick or disk
  const isValidMagic = (() => {
    if (buffer.length < 12) return false;
    if (ext === 'jpg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (ext === 'png') {
      return (
        buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
        buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
      );
    }
    if (ext === 'gif') return buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a';
    if (ext === 'webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    if (ext === 'bmp') return buffer[0] === 0x42 && buffer[1] === 0x4d;
    if (ext === 'avif' || ext === 'heic') return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    return false;
  })();
  if (!isValidMagic) {
    return { ok: false, error: 'امضای باینری فایل تصویری با پسوند اعلام‌شده مطابقت ندارد.' };
  }

  // Server-side safety net: auto-convert non-WebP or oversized WebP into optimal WebP
  if (ext !== 'webp' || buffer.length > SERVER_WEBP_REENCODE_THRESHOLD_BYTES) {
    const optimized = tryConvertBufferToOptimizedWebp(buffer, ext);
    if (optimized && (ext !== 'webp' || optimized.length < buffer.length)) {
      buffer = optimized;
      ext = 'webp';
    }
  }

  const rootDir = getUploadsRootDir();
  const branchFolder = sanitizeBranchFolder(branchId);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  const filename = `${hash}.${ext}`;

  const branchDir = path.resolve(rootDir, branchFolder);
  if (!branchDir.startsWith(rootDir + path.sep)) {
    return { ok: false, error: 'مسیر ذخیره‌سازی نامعتبر است.' };
  }
  if (!fs.existsSync(branchDir)) {
    fs.mkdirSync(branchDir, { recursive: true });
  }

  const targetPath = path.resolve(branchDir, filename);
  if (!targetPath.startsWith(branchDir + path.sep)) {
    return { ok: false, error: 'مسیر فایل نامعتبر است.' };
  }

  if (!fs.existsSync(targetPath)) {
    fs.writeFileSync(targetPath, buffer);
  }

  return {
    ok: true,
    url: `/uploads/${branchFolder}/${filename}`,
    sizeBytes: buffer.length,
    format: ext,
  };
}

/**
 * Recursively scans an object/array for embedded Base64 image data URLs and
 * offloads them to `/uploads/...` on disk so PostgreSQL JSONB stays lightweight.
 */
export function offloadEmbeddedImagesInValue<T>(value: T, branchId?: string): T {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    if (
      value.length >= MIN_OFFLOAD_BASE64_LENGTH &&
      value.startsWith('data:image/')
    ) {
      const saved = saveBase64ImageToDisk(value, branchId);
      if (saved.ok) {
        return saved.url as unknown as T;
      }
    }
    return value;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const res = offloadEmbeddedImagesInValue(item, branchId);
      if (res !== item) changed = true;
      return res;
    });
    return (changed ? next : value) as unknown as T;
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    let changed = false;
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const orig = obj[key];
      const next = offloadEmbeddedImagesInValue(orig, branchId);
      copy[key] = next;
      if (next !== orig) changed = true;
    }
    return (changed ? copy : value) as T;
  }

  return value;
}
