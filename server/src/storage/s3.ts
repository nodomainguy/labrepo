import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import {
  parseRangeHeader,
  type DownloadStreamOptions,
  type DownloadStreamResult,
  type StorageAdapter,
  type UploadStreamOptions,
  type UploadStreamResult,
} from './adapter.js';
import { Readable } from 'stream';

export class S3Adapter implements StorageAdapter {
  private client: S3Client;
  private bucket: string;

  constructor() {
    this.bucket = process.env.AWS_BUCKET || 'labrepo-storage';

    const endpoint = process.env.AWS_ENDPOINT;
    const region = process.env.AWS_REGION || 'us-east-1';

    // Check if it's likely MinIO or similar custom endpoint
    const forcePathStyle = endpoint && !endpoint.includes('amazonaws.com');

    this.client = new S3Client({
      region,
      endpoint,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY || 'minioadmin',
        secretAccessKey: process.env.AWS_SECRET_KEY || 'minioadmin',
      },
      forcePathStyle: !!forcePathStyle,
    });
  }

  async initBucket(): Promise<void> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: '' })).catch(() => {});
    } catch {
      // Ignored
    }

    try {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      console.log(`[storage] Bucket "${this.bucket}" created.`);
    } catch (err: any) {
      if (err.name === 'BucketAlreadyExists' || err.name === 'BucketAlreadyOwnedByYou') {
        // Bucket exists, fine.
      } else {
        console.error(`[storage] Error ensuring bucket "${this.bucket}":`, err);
        throw err;
      }
    }
  }

  async upload(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
      }),
    );
  }

  async uploadStream(
    key: string,
    stream: Readable,
    contentType: string,
    options?: UploadStreamOptions,
  ): Promise<UploadStreamResult> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: stream,
        ContentType: contentType,
        ...(options?.sizeBytes !== undefined ? { ContentLength: options.sizeBytes } : {}),
      }),
    );
    return {};
  }

  async downloadStream(
    key: string,
    options?: DownloadStreamOptions,
  ): Promise<DownloadStreamResult> {
    let rangeHeader = options?.rangeHeader;
    if (options?.range) {
      rangeHeader = `bytes=${options.range.start}-${options.range.end}`;
    } else if (rangeHeader) {
      const head = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      const totalSize = head.ContentLength ?? 0;
      const parsed = parseRangeHeader(rangeHeader, totalSize);
      if (parsed === 'invalid') {
        throw Object.assign(new Error('Range Not Satisfiable'), {
          statusCode: 416,
          totalSize,
        });
      }
      rangeHeader = parsed ? `bytes=${parsed.start}-${parsed.end}` : undefined;
    }

    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ...(rangeHeader ? { Range: rangeHeader } : {}),
      }),
    );

    if (!result.Body) {
      throw new Error('Empty response body');
    }

    const stream = result.Body as Readable;
    const contentRange = result.ContentRange;
    const isPartial = Boolean(contentRange);
    let totalSize: number | undefined;
    if (contentRange) {
      const m = /\/(\d+)$/.exec(contentRange);
      if (m) totalSize = Number(m[1]);
    } else if (result.ContentLength !== undefined) {
      totalSize = result.ContentLength;
    }

    return {
      stream,
      contentType: result.ContentType || 'application/octet-stream',
      contentLength: result.ContentLength,
      totalSize,
      contentRange,
      acceptRanges: true,
      statusCode: isPartial ? 206 : 200,
    };
  }

  async download(key: string): Promise<{ data: Buffer; contentType: string }> {
    const { stream, contentType } = await this.downloadStream(key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return {
      data: Buffer.concat(chunks),
      contentType,
    };
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      return true;
    } catch (err: any) {
      if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) {
        return false;
      }
      throw err;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let continuationToken: string | undefined;

    do {
      const response = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );

      if (response.Contents) {
        for (const item of response.Contents) {
          if (item.Key) keys.push(item.Key);
        }
      }

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return keys;
  }
}
