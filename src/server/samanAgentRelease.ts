/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent Read-Only Packager for the Saman Accounting (.sda) Windows Agent.
 * - Strictly confined to hardcoded allowlist inside `saman-agent-windows/`.
 * - Never includes local config.json, DPAPI secrets, logs, or `.sda` databases.
 * - Zero external dependencies (standard ZIP format with CRC-32 + Deflate).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export const SAMAN_AGENT_DOWNLOAD_FILES = [
  'README-FA.txt',
  'agent.mjs',
  'saman-reader.ps1',
  'secret-dpapi.ps1',
  'config.example.json',
  'set-api-key.bat',
  'test-connection.bat',
  'run-sync-once.bat',
  'install-service.bat',
  'uninstall-service.bat',
] as const;

function resolveSamanAgentDir(): string {
  const cwdCandidate = path.resolve(process.cwd(), 'saman-agent-windows');
  if (fs.existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const moduleCandidate = path.resolve(moduleDir, '../../saman-agent-windows');
    if (fs.existsSync(moduleCandidate)) {
      return moduleCandidate;
    }
  } catch {
    // ignore
  }
  return cwdCandidate;
}

function readConfinedBuffer(baseDir: string, filename: string): Buffer | null {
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

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((Math.floor(now.getSeconds() / 2) & 0x1f) << 0);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawData = entry.data;
    const compressed = zlib.deflateRawSync(rawData, { level: 6 });
    const checksum = crc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // general purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(8, 8); // compression method: DEFLATE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localChunks.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central directory signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // DEFLATE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE(0, 38); // external file attributes
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirBuf, eocd]);
}

export function buildSamanAgentZipPackage(options?: {
  installationId?: string;
  erpBaseUrl?: string;
  sdaFilePath?: string;
}): Buffer | null {
  const baseDir = resolveSamanAgentDir();
  if (!fs.existsSync(baseDir)) {
    return null;
  }

  const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (const file of SAMAN_AGENT_DOWNLOAD_FILES) {
    const buf = readConfinedBuffer(baseDir, file);
    if (!buf) continue;
    let normalizedData: Buffer = buf;
    if (file.endsWith('.ps1') || file.endsWith('.txt')) {
      // Windows PowerShell 5.1 REQUIRES UTF-8 BOM to parse non-ASCII (Persian) scripts correctly;
      // without BOM, PS 5.1 decodes UTF-8 bytes as Windows-1256/1252 and throws ParserError on quotes.
      const cleanText = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n');
      normalizedData = Buffer.concat([UTF8_BOM, Buffer.from(cleanText, 'utf8')]);
    } else if (file.endsWith('.bat')) {
      // cmd.exe requires CRLF and MUST NOT have a UTF-8 BOM before `@echo off`
      const cleanText = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n');
      normalizedData = Buffer.from(cleanText, 'utf8');
    }
    entries.push({
      name: `saman-agent-windows/${file}`,
      data: normalizedData,
    });
  }

  if (entries.length === 0) return null;

  // Include a clean pre-populated config template (NEVER includes API keys)
  if (options?.installationId) {
    const template = {
      installationId: options.installationId,
      erpBaseUrl: options.erpBaseUrl || 'https://YOUR-ERP-DOMAIN',
      sdaFilePath: options.sdaFilePath || 'C:\\Saman\\Data\\Gattan.sda',
      pollIntervalSeconds: 300,
      heartbeatIntervalSeconds: 60,
      dateFormatHint: 'auto',
      batchSize: 800,
      note: 'کلید API در این فایل ذخیره نمی‌شود؛ پس از استخراج بسته، فایل set-api-key.bat را اجرا کنید تا کلید با DPAPI ویندوز رمزنگاری شود.',
    };
    entries.push({
      name: 'saman-agent-windows/config.json',
      data: Buffer.from(JSON.stringify(template, null, 2).replace(/\r?\n/g, '\r\n'), 'utf8'),
    });
  }

  return buildZipArchive(entries);
}
