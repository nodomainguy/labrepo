import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';
import {
  parseRangeHeader,
  type DownloadStreamOptions,
  type DownloadStreamResult,
  type StorageAdapter,
  type UploadStreamOptions,
  type UploadStreamResult,
} from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * MockS3Adapter — emulates S3 using the local filesystem.
 * Files are stored under server/data/storage/{key}.
 * Used during development with fake AWS credentials.
 */
export class MockS3Adapter implements StorageAdapter {
  private basePath: string;

  constructor(basePath?: string) {
    this.basePath = path.resolve(basePath || path.join(__dirname, '..', '..', 'data', 'storage'));
    if (!fs.existsSync(this.basePath)) {
      fs.mkdirSync(this.basePath, { recursive: true });
    }
  }

  private resolvePath(key: string): string {
    const resolved = path.resolve(this.basePath, key);
    if (resolved !== this.basePath && !resolved.startsWith(this.basePath + path.sep)) {
      throw new Error('Invalid storage key: path traversal detected');
    }
    return resolved;
  }

  private readMetaContentType(filePath: string): string {
    const metaPath = `${filePath}.meta`;
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        return meta.contentType || 'application/octet-stream';
      } catch {
        // Ignore meta read errors
      }
    }
    return 'application/octet-stream';
  }

  async uploadStream(
    key: string,
    stream: Readable,
    contentType: string,
    _options?: UploadStreamOptions,
  ): Promise<UploadStreamResult> {
    const filePath = this.resolvePath(key);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const writeStream = fs.createWriteStream(filePath);
    await pipeline(stream, writeStream);

    const stat = fs.statSync(filePath);
    fs.writeFileSync(`${filePath}.meta`, JSON.stringify({ contentType, size: stat.size }));
    return {};
  }

  async upload(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.uploadStream(key, Readable.from(data), contentType, { sizeBytes: data.length });
  }

  async downloadStream(
    key: string,
    options?: DownloadStreamOptions,
  ): Promise<DownloadStreamResult> {
    const filePath = this.resolvePath(key);
    if (!fs.existsSync(filePath)) {
      throw Object.assign(new Error(`File not found: ${key}`), { statusCode: 404 });
    }

    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    const contentType = this.readMetaContentType(filePath);

    let resolvedRange = options?.range ?? null;
    if (!resolvedRange && options?.rangeHeader) {
      const parsed = parseRangeHeader(options.rangeHeader, totalSize);
      if (parsed === 'invalid') {
        throw Object.assign(new Error('Range Not Satisfiable'), {
          statusCode: 416,
          totalSize,
        });
      }
      resolvedRange = parsed;
    }

    if (resolvedRange) {
      const stream = fs.createReadStream(filePath, {
        start: resolvedRange.start,
        end: resolvedRange.end,
      });
      return {
        stream,
        contentType,
        contentLength: resolvedRange.end - resolvedRange.start + 1,
        totalSize,
        contentRange: `bytes ${resolvedRange.start}-${resolvedRange.end}/${totalSize}`,
        acceptRanges: true,
        statusCode: 206,
      };
    }

    return {
      stream: fs.createReadStream(filePath),
      contentType,
      contentLength: totalSize,
      totalSize,
      acceptRanges: true,
      statusCode: 200,
    };
  }

  async download(key: string): Promise<{ data: Buffer; contentType: string }> {
    const { stream, contentType } = await this.downloadStream(key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return { data: Buffer.concat(chunks), contentType };
  }

  async delete(key: string): Promise<void> {
    const filePath = this.resolvePath(key);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    const metaPath = `${filePath}.meta`;
    if (fs.existsSync(metaPath)) {
      fs.unlinkSync(metaPath);
    }
  }

  async exists(key: string): Promise<boolean> {
    const filePath = this.resolvePath(key);
    return fs.existsSync(filePath);
  }

  async list(prefix: string): Promise<string[]> {
    const dirPath = this.resolvePath(prefix);
    if (!fs.existsSync(dirPath)) {
      return [];
    }

    const results: string[] = [];

    function walkDir(dir: string, baseKey: string) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.endsWith('.meta')) continue;
        const entryPath = path.join(dir, entry.name);
        const entryKey = baseKey ? `${baseKey}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walkDir(entryPath, entryKey);
        } else {
          results.push(prefix ? `${prefix}/${entryKey}` : entryKey);
        }
      }
    }

    walkDir(dirPath, '');
    return results;
  }
}
