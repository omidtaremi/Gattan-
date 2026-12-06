/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Secure Read-Only Packager for Sepidar POS Windows Agent Self-Updates & ERP Download.
 * - Strictly confined to hardcoded static allowlists inside `sepidar-agent-windows/`.
 * - Computes per-file SHA-256 digests and an overall deterministic `buildHash`.
 * - Builds a standard Windows-compatible ZIP archive in memory (zero external deps).
 * - Never exposes config.json, secrets.dpapi.json, logs/, or arbitrary filesystem paths.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { SepidarAgentReleaseFileMeta, SepidarAgentReleaseInfo } from '../shared/sepidarPos.ts';

export const SEPIDAR_AGENT_UPDATABLE_FILES = [
  'agent.mjs',
  'allowlist.mjs',
  'dpapi.mjs',
  'setup.mjs',
] as const;

export const SEPIDAR_AGENT_DOWNLOAD_FILES = [
  'README-FA.md',
  'agent.mjs',
  'allowlist.mjs',
  'config.example.json',
  'dpapi.mjs',
  'install-service.bat',
  'package.json',
  'setup-wizard.bat',
  'setup.mjs',
  'start-service.bat',
  'stop-service.bat',
  'test-connection.bat',
  'uninstall-service.bat',
  'update-agent.bat',
] as const;

export type SepidarAgentUpdatableFileName = (typeof SEPIDAR_AGENT_UPDATABLE_FILES)[number];

export interface SepidarAgentReleaseBundle extends SepidarAgentReleaseInfo {
  files: Array<SepidarAgentReleaseFileMeta & { content: string }>;
}

function resolveAgentSourceDir(): string {
  return path.resolve(process.cwd(), 'sepidar-agent-windows');
}

function readConfinedAgentFile(baseDir: string, filename: string): string | null {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const fullPath = path.resolve(baseDir, filename);
  if (!fullPath.startsWith(baseDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return fs.readFileSync(fullPath, 'utf8');
}

function readConfinedAgentBuffer(baseDir: string, filename: string): Buffer | null {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const fullPath = path.resolve(baseDir, filename);
  if (!fullPath.startsWith(baseDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return fs.readFileSync(fullPath);
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function computeAgentBuildHash(
  entries: Array<{ name: string; sha256: string }>
): string {
  const canonical = [...entries]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => `${e.name}:${e.sha256}`)
    .join('\n');
  return sha256Hex(canonical).slice(0, 12);
}

/**
 * Reads the current `sepidar-agent-windows/` allowlisted source files and builds
 * a verifiable manifest + content bundle. Returns null if the folder is missing.
 */
export function getSepidarAgentReleaseBundle(): SepidarAgentReleaseBundle | null {
  const baseDir = resolveAgentSourceDir();
  if (!fs.existsSync(baseDir)) {
    return null;
  }

  let version = '1.0.0';
  const pkgRaw = readConfinedAgentFile(baseDir, 'package.json');
  if (pkgRaw) {
    try {
      const parsed = JSON.parse(pkgRaw);
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        version = parsed.version.trim().slice(0, 32);
      }
    } catch {
      // keep default version
    }
  }

  const files: Array<SepidarAgentReleaseFileMeta & { content: string }> = [];
  for (const name of SEPIDAR_AGENT_UPDATABLE_FILES) {
    const content = readConfinedAgentFile(baseDir, name);
    if (content === null) {
      return null;
    }
    const sha256 = sha256Hex(content);
    files.push({
      name,
      sha256,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      content,
    });
  }

  const buildHash = computeAgentBuildHash(files);
  return {
    version,
    buildHash,
    generatedAt: new Date().toISOString(),
    files,
  };
}

/**
 * Lightweight manifest (metadata + SHA-256 digests without file contents) for
 * heartbeat checks and ERP Admin UI display.
 */
export function getSepidarAgentReleaseManifest(): SepidarAgentReleaseInfo | null {
  const bundle = getSepidarAgentReleaseBundle();
  if (!bundle) return null;
  return {
    version: bundle.version,
    buildHash: bundle.buildHash,
    generatedAt: bundle.generatedAt,
    files: bundle.files.map(({ name, sha256, sizeBytes }) => ({
      name,
      sha256,
      sizeBytes,
    })),
  };
}

/* ============================================================================
 * PURE-NODE STANDARD ZIP ARCHIVE BUILDER (PKZIP DEFLATE + CRC32)
 * ============================================================================ */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Buffer(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const { dosTime, dosDate } = toDosTimeDate(new Date());

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = entry.data;
    const crc = crc32Buffer(rawData);
    const compressed = zlib.deflateRawSync(rawData, { level: 6 });

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // general purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(8, 8); // compression method: DEFLATE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, compressed);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // DEFLATE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE(0, 38); // external file attributes
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirBuf.length, 12); // size of central dir
  eocd.writeUInt32LE(offset, 16); // offset of central dir
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Builds a ready-to-install ZIP archive of `sepidar-agent-windows/` strictly from
 * the hardcoded static allowlist (excluding any runtime secrets, configs, or logs).
 */
export function buildSepidarAgentPackageZip(): {
  filename: string;
  buffer: Buffer;
  version: string;
  buildHash: string;
  fileCount: number;
} | null {
  const baseDir = resolveAgentSourceDir();
  if (!fs.existsSync(baseDir)) {
    return null;
  }

  const manifest = getSepidarAgentReleaseManifest();
  const entries: Array<{ name: string; data: Buffer }> = [];

  for (const name of SEPIDAR_AGENT_DOWNLOAD_FILES) {
    const data = readConfinedAgentBuffer(baseDir, name);
    if (!data) continue;
    // Normalize Windows .bat scripts to CRLF so cmd.exe always executes them cleanly
    const normalizedData = name.endsWith('.bat')
      ? Buffer.from(data.toString('utf8').replace(/\r?\n/g, '\r\n'), 'utf8')
      : data;
    entries.push({
      name: `sepidar-agent-windows/${name}`,
      data: normalizedData,
    });
  }

  if (entries.length === 0) {
    return null;
  }

  const safeVersion = String(manifest?.version || '1.1.0').replace(/[^a-zA-Z0-9._-]/g, '');
  const safeHash = String(manifest?.buildHash || 'latest').replace(/[^a-zA-Z0-9._-]/g, '');
  const filename = `sepidar-agent-windows-v${safeVersion}-${safeHash}.zip`;

  return {
    filename,
    buffer: buildZipBuffer(entries),
    version: safeVersion,
    buildHash: safeHash,
    fileCount: entries.length,
  };
}
