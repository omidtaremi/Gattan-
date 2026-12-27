/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Constant-memory streaming JSON splitter for Gatan PostgreSQL backup files (.json & .json.gz).
 * - Never loads the whole decompressed JSON text or full JS object tree into RAM.
 * - Skips excluded relational tables (e.g. legacy app_collection_records / app_collection_chunks)
 *   directly at the byte/token level with O(1) memory.
 * - Writes each ERP collection to its own temp JSON file and each relational table to a temp NDJSON file
 *   (one JSON object per line), while computing exact stream SHA-256 on the fly.
 * - Supports v3.1, v3.0, v2.x, v1 client envelopes, legacy double-wrapped `database.database`, and raw DB JSON.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';

export interface StreamedBackupHeader {
  format?: string;
  version?: string;
  kind?: string;
  branchId?: string;
  branchName?: string;
  createdAt?: string;
  exportedAt?: string;
  payloadSha256?: string;
}

export interface StreamedCollectionFile {
  key: string;
  filePath: string;
  sizeBytes: number;
}

export interface StreamedTableFile {
  tableName: string;
  filePath: string;
  rowCount: number;
}

export interface StreamSplitBackupResult {
  header: StreamedBackupHeader;
  sha256: string;
  fileSizeBytes: number;
  uncompressedBytes: number;
  collections: StreamedCollectionFile[];
  tables: StreamedTableFile[];
  skippedTables: string[];
}

const ENVELOPE_HEADER_KEYS = new Set([
  'format',
  'version',
  'kind',
  'branchId',
  'branchName',
  'createdAt',
  'exportedAt',
  'payloadSha256',
]);

const ENVELOPE_IGNORE_KEYS = new Set([
  'format',
  'version',
  'kind',
  'branchId',
  'branchName',
  'createdAt',
  'tehranTime',
  'createdBy',
  'exportedAt',
  'sourceMode',
  'dateKey',
  'jalaliDate',
  'includesRawSyncTables',
  'note',
  'changeFingerprint',
  'payloadSha256',
  'stats',
  'database',
  'relationalTables',
]);

function isWsCode(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function writeWithBackpressure(stream: fs.WriteStream, data: string): Promise<void> {
  if (!data) return Promise.resolve();
  if (stream.write(data)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onErr = (err: Error) => {
      stream.removeListener('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      stream.removeListener('error', onErr);
      resolve();
    };
    stream.once('error', onErr);
    stream.once('drain', onDrain);
  });
}

function closeWriteStream(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.once('finish', resolve);
    stream.end();
  });
}

function decodeJsonStringLiteral(literal: string): string {
  try {
    return JSON.parse(literal);
  } catch {
    return literal.slice(1, -1);
  }
}

function safeFileSlug(name: string, index: number): string {
  const slug = String(name || 'item')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 60);
  return `${String(index).padStart(4, '0')}__${slug || 'key'}`;
}

type FrameType =
  | 'root_obj'
  | 'db_obj'
  | 'db_inner_obj'
  | 'rel_obj'
  | 'rel_table_arr'
  | 'capture_value'
  | 'skip_value';

interface ParserFrame {
  type: FrameType;
  container: 'obj' | 'arr' | 'prim';
  /** Inside an object frame, what token we expect next */
  expect?: 'key_or_end' | 'colon' | 'value' | 'comma_or_end';
  /** Current property key inside an object frame */
  currentKey?: string;
  /** Depth of nested structures inside capture_value or skip_value */
  nestedDepth?: number;
  /** Target capture mode */
  captureTarget?: 'header_scalar' | 'collection_file' | 'root_collection_file' | 'table_row';
  captureKey?: string;
  captureBuf?: string;
  outStream?: fs.WriteStream;
  outPath?: string;
  outBytes?: number;
  tableName?: string;
  rowCount?: number;
}

/**
 * Splits a Gatan backup (.json or .json.gz) into per-collection JSON files and per-table NDJSON files
 * inside `tmpDir` using constant RAM (~10-25 MB even for multi-hundred-MB backups).
 */
export async function streamSplitBackupFile(options: {
  filePath: string;
  tmpDir: string;
  excludedTables: Set<string>;
  onProgress?: (info: { bytesRead: number; totalBytes: number; label?: string }) => void;
}): Promise<StreamSplitBackupResult> {
  const { filePath, tmpDir, excludedTables, onProgress } = options;
  const stat = await fs.promises.stat(filePath);
  const totalBytes = stat.size;

  const collectionsDir = path.join(tmpDir, 'collections');
  const rootCollectionsDir = path.join(tmpDir, 'root_collections');
  const tablesDir = path.join(tmpDir, 'tables');
  await fs.promises.mkdir(collectionsDir, { recursive: true });
  await fs.promises.mkdir(rootCollectionsDir, { recursive: true });
  await fs.promises.mkdir(tablesDir, { recursive: true });

  const header: StreamedBackupHeader = {};
  const collections: StreamedCollectionFile[] = [];
  const rootCollections: StreamedCollectionFile[] = [];
  const tables: StreamedTableFile[] = [];
  const skippedTables: string[] = [];
  let sawDatabaseKey = false;
  let sawInnerDatabaseKey = false;
  const innerDatabaseCollections: StreamedCollectionFile[] = [];

  let fileCounter = 0;
  let bytesRead = 0;
  let uncompressedBytes = 0;
  let lastProgressAt = 0;

  const hash = crypto.createHash('sha256');
  const decoder = new StringDecoder('utf8');

  const stack: ParserFrame[] = [];
  let inString = false;
  let stringEscaped = false;
  let readingKeyString = false;
  let keyLiteralBuf = '';

  // Active write target for fast slice-level streaming
  let activeOutStream: fs.WriteStream | null = null;
  let activeOutFrame: ParserFrame | null = null;
  let activeStripNewlines = false;
  const openStreams = new Set<fs.WriteStream>();

  const openFileStream = (targetPath: string): fs.WriteStream => {
    const ws = fs.createWriteStream(targetPath, { encoding: 'utf8', highWaterMark: 64 * 1024 });
    openStreams.add(ws);
    return ws;
  };

  const finishFileStream = async (ws: fs.WriteStream): Promise<void> => {
    openStreams.delete(ws);
    await closeWriteStream(ws);
  };

  const flushCaptureSlice = async (frame: ParserFrame, text: string): Promise<void> => {
    if (!text) return;
    if (frame.captureTarget === 'header_scalar') {
      if ((frame.captureBuf?.length || 0) < 4096) {
        frame.captureBuf = (frame.captureBuf || '') + text;
      }
      return;
    }
    if (frame.outStream) {
      const payload = activeStripNewlines ? text.replace(/[\r\n]+/g, ' ') : text;
      frame.outBytes = (frame.outBytes || 0) + Buffer.byteLength(payload, 'utf8');
      await writeWithBackpressure(frame.outStream, payload);
    }
  };

  const finalizeFrame = async (frame: ParserFrame): Promise<void> => {
    if (frame.type === 'capture_value') {
      if (frame.captureTarget === 'header_scalar' && frame.captureKey) {
        const raw = (frame.captureBuf || '').trim();
        try {
          const val = JSON.parse(raw);
          if (typeof val === 'string') {
            (header as any)[frame.captureKey] = val;
          }
        } catch {
          // ignore non-string or malformed scalar header
        }
      } else if (frame.captureTarget === 'collection_file' && frame.outStream && frame.outPath && frame.captureKey) {
        await finishFileStream(frame.outStream);
        const entry: StreamedCollectionFile = {
          key: frame.captureKey,
          filePath: frame.outPath,
          sizeBytes: frame.outBytes || 0,
        };
        const parent = stack[stack.length - 1];
        if (parent?.type === 'db_inner_obj') {
          innerDatabaseCollections.push(entry);
        } else {
          collections.push(entry);
        }
      } else if (frame.captureTarget === 'root_collection_file' && frame.outStream && frame.outPath && frame.captureKey) {
        await finishFileStream(frame.outStream);
        rootCollections.push({
          key: frame.captureKey,
          filePath: frame.outPath,
          sizeBytes: frame.outBytes || 0,
        });
      } else if (frame.captureTarget === 'table_row' && frame.outStream) {
        await writeWithBackpressure(frame.outStream, '\n');
        const parent = stack[stack.length - 1];
        if (parent?.type === 'rel_table_arr') {
          parent.rowCount = (parent.rowCount || 0) + 1;
        }
      }
      activeOutStream = null;
      activeOutFrame = null;
      activeStripNewlines = false;
    } else if (frame.type === 'rel_table_arr') {
      if (frame.outStream && frame.outPath && frame.tableName) {
        await finishFileStream(frame.outStream);
        tables.push({
          tableName: frame.tableName,
          filePath: frame.outPath,
          rowCount: frame.rowCount || 0,
        });
      }
    }

    // Advance parent object/array expectation
    const parent = stack[stack.length - 1];
    if (parent && parent.container === 'obj' && parent.expect === 'value') {
      parent.expect = 'comma_or_end';
      parent.currentKey = undefined;
    }
  };

  const startValueAtCurrentChar = (
    parent: ParserFrame,
    ch: string,
    chCode: number
  ): { startedCapture: boolean; startedSkip: boolean } => {
    const key = parent.currentKey || '';

    // 1) Root object children
    if (parent.type === 'root_obj') {
      if (key === 'database' && ch === '{') {
        sawDatabaseKey = true;
        stack.push({ type: 'db_obj', container: 'obj', expect: 'key_or_end' });
        return { startedCapture: false, startedSkip: false };
      }
      if (key === 'relationalTables' && ch === '{') {
        stack.push({ type: 'rel_obj', container: 'obj', expect: 'key_or_end' });
        return { startedCapture: false, startedSkip: false };
      }
      if (ENVELOPE_HEADER_KEYS.has(key) && ch !== '{' && ch !== '[') {
        const frame: ParserFrame = {
          type: 'capture_value',
          container: 'prim',
          nestedDepth: 0,
          captureTarget: 'header_scalar',
          captureKey: key,
          captureBuf: '',
        };
        stack.push(frame);
        activeOutFrame = frame;
        activeOutStream = null;
        activeStripNewlines = false;
        return { startedCapture: true, startedSkip: false };
      }
      if (!ENVELOPE_IGNORE_KEYS.has(key)) {
        // Possible raw (non-enveloped) legacy backup collection
        const outPath = path.join(rootCollectionsDir, `${safeFileSlug(key, ++fileCounter)}.json`);
        const ws = openFileStream(outPath);
        const isContainer = ch === '{' || ch === '[';
        const frame: ParserFrame = {
          type: 'capture_value',
          container: ch === '{' ? 'obj' : ch === '[' ? 'arr' : 'prim',
          nestedDepth: isContainer ? 1 : 0,
          captureTarget: 'root_collection_file',
          captureKey: key,
          outStream: ws,
          outPath,
          outBytes: 0,
        };
        stack.push(frame);
        activeOutFrame = frame;
        activeOutStream = ws;
        activeStripNewlines = false;
        return { startedCapture: true, startedSkip: false };
      }
      // Skip stats, notes, etc.
      const isContainer = ch === '{' || ch === '[';
      stack.push({
        type: 'skip_value',
        container: ch === '{' ? 'obj' : ch === '[' ? 'arr' : 'prim',
        nestedDepth: isContainer ? 1 : 0,
      });
      return { startedCapture: false, startedSkip: true };
    }

    // 2) Inside `database` (or legacy double-wrapped `database.database`)
    if (parent.type === 'db_obj' || parent.type === 'db_inner_obj') {
      if (parent.type === 'db_obj' && key === 'database' && ch === '{') {
        sawInnerDatabaseKey = true;
        stack.push({ type: 'db_inner_obj', container: 'obj', expect: 'key_or_end' });
        return { startedCapture: false, startedSkip: false };
      }
      if (parent.type === 'db_obj' && (key === 'branchId' || key === 'branchName' || key === 'exportedAt') && ch !== '{' && ch !== '[') {
        const frame: ParserFrame = {
          type: 'capture_value',
          container: 'prim',
          nestedDepth: 0,
          captureTarget: 'header_scalar',
          captureKey: key,
          captureBuf: '',
        };
        stack.push(frame);
        activeOutFrame = frame;
        activeOutStream = null;
        activeStripNewlines = false;
        return { startedCapture: true, startedSkip: false };
      }
      const outPath = path.join(collectionsDir, `${safeFileSlug(key, ++fileCounter)}.json`);
      const ws = openFileStream(outPath);
      const isContainer = ch === '{' || ch === '[';
      const frame: ParserFrame = {
        type: 'capture_value',
        container: ch === '{' ? 'obj' : ch === '[' ? 'arr' : 'prim',
        nestedDepth: isContainer ? 1 : 0,
        captureTarget: 'collection_file',
        captureKey: key,
        outStream: ws,
        outPath,
        outBytes: 0,
      };
      stack.push(frame);
      activeOutFrame = frame;
      activeOutStream = ws;
      activeStripNewlines = false;
      return { startedCapture: true, startedSkip: false };
    }

    // 3) Inside `relationalTables` object: each key is a tableName -> array of row objects
    if (parent.type === 'rel_obj') {
      if (excludedTables.has(key) || ch !== '[') {
        if (excludedTables.has(key)) skippedTables.push(key);
        const isContainer = ch === '{' || ch === '[';
        stack.push({
          type: 'skip_value',
          container: ch === '{' ? 'obj' : ch === '[' ? 'arr' : 'prim',
          nestedDepth: isContainer ? 1 : 0,
        });
        return { startedCapture: false, startedSkip: true };
      }
      const outPath = path.join(tablesDir, `${safeFileSlug(key, ++fileCounter)}.ndjson`);
      const ws = openFileStream(outPath);
      stack.push({
        type: 'rel_table_arr',
        container: 'arr',
        tableName: key,
        outStream: ws,
        outPath,
        rowCount: 0,
      });
      return { startedCapture: false, startedSkip: false };
    }

    // 4) Inside a relational table's array: each element is one row written as one NDJSON line
    if (parent.type === 'rel_table_arr') {
      const isContainer = ch === '{' || ch === '[';
      const frame: ParserFrame = {
        type: 'capture_value',
        container: ch === '{' ? 'obj' : ch === '[' ? 'arr' : 'prim',
        nestedDepth: isContainer ? 1 : 0,
        captureTarget: 'table_row',
        outStream: parent.outStream,
        outPath: parent.outPath,
        outBytes: 0,
      };
      stack.push(frame);
      activeOutFrame = frame;
      activeOutStream = parent.outStream || null;
      activeStripNewlines = true;
      return { startedCapture: true, startedSkip: false };
    }

    // Fallback skip
    const isContainer = ch === '{' || ch === '[';
    void chCode;
    stack.push({
      type: 'skip_value',
      container: ch === '{' ? 'obj' : ch === '[' ? 'arr' : 'prim',
      nestedDepth: isContainer ? 1 : 0,
    });
    return { startedCapture: false, startedSkip: true };
  };

  const processTextChunk = async (str: string): Promise<void> => {
    const len = str.length;
    let i = 0;

    while (i < len) {
      const top = stack[stack.length - 1];

      // FAST PATH A: Inside skip_value — scan rapidly in O(1) memory without allocating slices
      if (top && top.type === 'skip_value') {
        while (i < len) {
          const c = str.charCodeAt(i);
          if (inString) {
            if (stringEscaped) {
              stringEscaped = false;
            } else if (c === 92) {
              stringEscaped = true;
            } else if (c === 34) {
              inString = false;
              if (top.container === 'prim' && (top.nestedDepth || 0) === 0) {
                i++;
                stack.pop();
                await finalizeFrame(top);
                break;
              }
            }
            i++;
            continue;
          }

          if (c === 34) {
            inString = true;
            i++;
            continue;
          }

          if (top.container === 'prim') {
            if (c === 44 || c === 125 || c === 93 || isWsCode(c)) {
              // Primitive ended right before delimiter — do NOT consume delimiter
              stack.pop();
              await finalizeFrame(top);
              break;
            }
            i++;
            continue;
          }

          if (c === 123 || c === 91) {
            top.nestedDepth = (top.nestedDepth || 0) + 1;
            i++;
            continue;
          }
          if (c === 125 || c === 93) {
            top.nestedDepth = (top.nestedDepth || 0) - 1;
            i++;
            if (top.nestedDepth === 0) {
              stack.pop();
              await finalizeFrame(top);
              break;
            }
            continue;
          }
          i++;
        }
        continue;
      }

      // FAST PATH B: Inside capture_value — batch contiguous slices straight to WriteStream / headerBuf
      if (top && top.type === 'capture_value') {
        const sliceStart = i;
        let finished = false;
        let includeCurrentChar = false;

        while (i < len) {
          const c = str.charCodeAt(i);
          if (inString) {
            if (stringEscaped) {
              stringEscaped = false;
            } else if (c === 92) {
              stringEscaped = true;
            } else if (c === 34) {
              inString = false;
              if (top.container === 'prim' && (top.nestedDepth || 0) === 0) {
                finished = true;
                includeCurrentChar = true;
                break;
              }
            }
            i++;
            continue;
          }

          if (c === 34) {
            inString = true;
            i++;
            continue;
          }

          if (top.container === 'prim') {
            if (c === 44 || c === 125 || c === 93 || isWsCode(c)) {
              finished = true;
              includeCurrentChar = false;
              break;
            }
            i++;
            continue;
          }

          if (c === 123 || c === 91) {
            top.nestedDepth = (top.nestedDepth || 0) + 1;
            i++;
            continue;
          }
          if (c === 125 || c === 93) {
            top.nestedDepth = (top.nestedDepth || 0) - 1;
            if (top.nestedDepth === 0) {
              finished = true;
              includeCurrentChar = true;
              break;
            }
            i++;
            continue;
          }
          i++;
        }

        const sliceEnd = finished && includeCurrentChar ? i + 1 : i;
        if (sliceEnd > sliceStart) {
          await flushCaptureSlice(top, str.slice(sliceStart, sliceEnd));
        }
        if (finished) {
          if (includeCurrentChar) i++;
          stack.pop();
          await finalizeFrame(top);
        }
        continue;
      }

      // Structural JSON parsing (root_obj, db_obj, db_inner_obj, rel_obj, rel_table_arr)
      const c = str.charCodeAt(i);
      const ch = str[i];

      if (readingKeyString) {
        keyLiteralBuf += ch;
        if (stringEscaped) {
          stringEscaped = false;
        } else if (c === 92) {
          stringEscaped = true;
        } else if (c === 34) {
          readingKeyString = false;
          if (top) {
            top.currentKey = decodeJsonStringLiteral(keyLiteralBuf);
            top.expect = 'colon';
          }
          keyLiteralBuf = '';
        }
        i++;
        continue;
      }

      if (isWsCode(c)) {
        i++;
        continue;
      }

      if (!top) {
        if (ch === '{') {
          stack.push({ type: 'root_obj', container: 'obj', expect: 'key_or_end' });
          i++;
          continue;
        }
        throw new Error('ساختار فایل پشتیبان JSON نامعتبر است (شروع فایل باید با آبجکت باشد).');
      }

      if (top.container === 'obj') {
        if (top.expect === 'key_or_end') {
          if (ch === '}') {
            stack.pop();
            await finalizeFrame(top);
            i++;
            continue;
          }
          if (ch === '"') {
            readingKeyString = true;
            stringEscaped = false;
            keyLiteralBuf = '"';
            i++;
            continue;
          }
        } else if (top.expect === 'colon') {
          if (ch === ':') {
            top.expect = 'value';
            i++;
            continue;
          }
        } else if (top.expect === 'value') {
          const { startedCapture, startedSkip } = startValueAtCurrentChar(top, ch, c);
          if (startedCapture) {
            const newTop = stack[stack.length - 1];
            await flushCaptureSlice(newTop, ch);
            if (ch === '"') {
              inString = true;
              stringEscaped = false;
            }
          } else if (startedSkip) {
            if (ch === '"') {
              inString = true;
              stringEscaped = false;
            }
          }
          i++;
          continue;
        } else if (top.expect === 'comma_or_end') {
          if (ch === ',') {
            top.expect = 'key_or_end';
            i++;
            continue;
          }
          if (ch === '}') {
            stack.pop();
            await finalizeFrame(top);
            i++;
            continue;
          }
        }
        i++;
        continue;
      }

      if (top.type === 'rel_table_arr') {
        if (ch === ',') {
          i++;
          continue;
        }
        if (ch === ']') {
          stack.pop();
          await finalizeFrame(top);
          i++;
          continue;
        }
        const { startedCapture } = startValueAtCurrentChar(top, ch, c);
        if (startedCapture) {
          const newTop = stack[stack.length - 1];
          await flushCaptureSlice(newTop, ch);
          if (ch === '"') {
            inString = true;
            stringEscaped = false;
          }
        }
        i++;
        continue;
      }

      i++;
    }
  };

  const fileStream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  fileStream.on('data', (chunk: Buffer | string) => {
    bytesRead += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
  });

  const MAX_UNCOMPRESSED_BACKUP_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety limit
  const isGz = filePath.toLowerCase().endsWith('.gz');
  const gunzip = isGz ? zlib.createGunzip({ chunkSize: 64 * 1024 }) : null;
  const sourceStream: NodeJS.ReadableStream = gunzip ? fileStream.pipe(gunzip) : fileStream;

  try {
    for await (const rawChunk of sourceStream) {
      const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      uncompressedBytes += buf.length;
      if (uncompressedBytes > MAX_UNCOMPRESSED_BACKUP_BYTES) {
        if (gunzip) gunzip.destroy();
        fileStream.destroy();
        throw new Error('حجم داده پس از خارج‌سازی از حالت فشرده از حد مجاز (۲ گیگابایت) بیشتر است.');
      }
      hash.update(buf);

      const text = decoder.write(buf);
      if (text) {
        await processTextChunk(text);
      }

      const now = Date.now();
      if (onProgress && now - lastProgressAt >= 400) {
        lastProgressAt = now;
        const activeLabel = activeOutFrame?.captureKey
          ? `کالکشن ${activeOutFrame.captureKey}`
          : stack.find((f) => f.type === 'rel_table_arr')?.tableName
            ? `جدول ${stack.find((f) => f.type === 'rel_table_arr')!.tableName}`
            : undefined;
        onProgress({ bytesRead: Math.min(bytesRead, totalBytes), totalBytes, label: activeLabel });
      }
    }

    const tail = decoder.end();
    if (tail) {
      await processTextChunk(tail);
    }

    // Flush any remaining open primitive at EOF
    while (stack.length > 0) {
      const rem = stack.pop()!;
      await finalizeFrame(rem);
    }

    // Pick the right collection set:
    // 1) Legacy double-wrapped `database.database`
    // 2) Standard `database`
    // 3) Legacy raw root collections (no `database` wrapper)
    const finalCollections = sawInnerDatabaseKey
      ? innerDatabaseCollections
      : sawDatabaseKey
        ? collections
        : rootCollections;

    return {
      header,
      sha256: hash.digest('hex'),
      fileSizeBytes: totalBytes,
      uncompressedBytes,
      collections: finalCollections,
      tables,
      skippedTables,
    };
  } catch (err) {
    for (const ws of openStreams) {
      try {
        ws.destroy();
      } catch {
        // ignore
      }
    }
    openStreams.clear();
    throw err;
  }
}
