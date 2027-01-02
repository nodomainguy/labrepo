import { google, type drive_v3 } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import fs from 'fs';
import { Readable } from 'stream';
import {
  parseRangeHeader,
  type BackupCapableAdapter,
  type DirectUploadCapableAdapter,
  type DownloadStreamOptions,
  type DownloadStreamResult,
  type DriveEntryMetadata,
  type InitResumableUploadParams,
  type InitResumableUploadResult,
  type ResumableUploadStatusResult,
  type UploadStreamOptions,
  type UploadStreamResult,
  type VerifiedDriveFile,
} from './adapter.js';

const GOOGLE_UPLOAD_ORIGIN = 'https://www.googleapis.com/';
const FILE_METADATA_FIELDS = 'id,name,size,mimeType,parents,trashed,appProperties';
export const BACKUP_DRIVE_FILENAME = 'labrepo-backup.sqlite';

/**
 * Escape single quotes in values interpolated into Google Drive query strings
 * to prevent query injection.
 */
function escapeQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function getHttpStatus(err: unknown): number | undefined {
  const anyErr = err as any;
  return anyErr?.code ?? anyErr?.status ?? anyErr?.response?.status;
}

function toVerifiedDriveFile(raw: any): VerifiedDriveFile {
  return {
    id: String(raw?.id ?? ''),
    name: String(raw?.name ?? ''),
    size: Number(raw?.size ?? 0),
    mimeType: String(raw?.mimeType ?? 'application/octet-stream'),
    parents: Array.isArray(raw?.parents) ? raw.parents.map(String) : [],
    trashed: Boolean(raw?.trashed),
    appProperties:
      raw?.appProperties && typeof raw.appProperties === 'object'
        ? (raw.appProperties as Record<string, string>)
        : undefined,
  };
}

function parseRangeEnd(rangeHeader: string | null): number {
  if (!rangeHeader) return 0;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader.trim());
  if (!match) return 0;
  const end = Number.parseInt(match[1], 10);
  return Number.isFinite(end) && end >= 0 ? end + 1 : 0;
}

/**
 * Per-user Google Drive storage adapter.
 *
 * Each instance is scoped to a single user's Google Drive via their
 * OAuth2 credentials. The server never owns the data — the user does.
 */
export class GoogleDriveStorageAdapter
  implements DirectUploadCapableAdapter, BackupCapableAdapter
{
  private drive: drive_v3.Drive;
  private oauth2Client: OAuth2Client;
  private rootFolderId: string | null = null;

  constructor(oauth2Client: OAuth2Client) {
    this.oauth2Client = oauth2Client;
    this.drive = google.drive({ version: 'v3', auth: oauth2Client });
  }

  async initBucket(): Promise<void> {
    const folderExists = await this.drive.files.list({
      q: "name='labrepo' and mimeType='application/vnd.google-apps.folder' and trashed=false",
      fields: 'files(id, name)',
    });

    if (!folderExists.data.files || folderExists.data.files.length === 0) {
      const response = await this.drive.files.create({
        requestBody: {
          name: 'labrepo',
          mimeType: 'application/vnd.google-apps.folder',
        },
        fields: 'id',
      });
      this.rootFolderId = response.data.id || null;
    } else {
      this.rootFolderId = folderExists.data.files[0].id || null;
    }
  }

  private async ensureRoot(): Promise<void> {
    if (!this.rootFolderId) await this.initBucket();
  }

  async ensureRootFolder(): Promise<string> {
    await this.ensureRoot();
    if (!this.rootFolderId) {
      throw new Error('Failed to resolve Google Drive root folder');
    }
    return this.rootFolderId;
  }

  async getFileId(key: string): Promise<string | null> {
    await this.ensureRoot();
    const escapedKey = escapeQuery(key);
    const escapedFolderId = escapeQuery(this.rootFolderId!);
    const response = await this.drive.files.list({
      q: `name='${escapedKey}' and trashed=false and '${escapedFolderId}' in parents`,
      fields: 'files(id)',
    });
    const files = response.data.files || [];
    return files.length > 0 ? files[0].id! : null;
  }

  private async getAccessToken(): Promise<string> {
    const tokenRes = await this.oauth2Client.getAccessToken();
    const accessToken = typeof tokenRes === 'string' ? tokenRes : tokenRes?.token;
    if (!accessToken) {
      throw Object.assign(
        new Error('Failed to obtain Google Drive access token. Please reconnect your Google Drive.'),
        { statusCode: 403 },
      );
    }
    return accessToken;
  }

  async initResumableUpload(
    params: InitResumableUploadParams,
  ): Promise<InitResumableUploadResult> {
    const folderId = params.folderId ?? (await this.ensureRootFolder());
    const accessToken = await this.getAccessToken();

    const startSession = async (existingFileId: string | null) => {
      const isPatch = Boolean(existingFileId);
      const url = isPatch
        ? `${GOOGLE_UPLOAD_ORIGIN}upload/drive/v3/files/${encodeURIComponent(existingFileId!)}?uploadType=resumable&fields=${encodeURIComponent(FILE_METADATA_FIELDS)}`
        : `${GOOGLE_UPLOAD_ORIGIN}upload/drive/v3/files?uploadType=resumable&fields=${encodeURIComponent(FILE_METADATA_FIELDS)}`;

      // Google Drive v3 rejects `parents` on files.update (PATCH).
      const metadata = isPatch
        ? {
            name: params.key,
            mimeType: params.contentType,
            appProperties: { labrepoUploadId: params.uploadId },
          }
        : {
            name: params.key,
            parents: [folderId],
            mimeType: params.contentType,
            appProperties: { labrepoUploadId: params.uploadId },
          };

      return fetch(url, {
        method: isPatch ? 'PATCH' : 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': params.contentType,
          'X-Upload-Content-Length': String(params.sizeBytes),
          Origin: params.origin,
        },
        body: JSON.stringify(metadata),
      });
    };

    let targetExistingId = params.existingFileId ?? null;
    let response = await startSession(targetExistingId);

    // If a previously recorded Drive file was deleted externally, fall back to creating a new file.
    if (targetExistingId && response.status === 404) {
      targetExistingId = null;
      response = await startSession(null);
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw Object.assign(
        new Error(`Google Drive failed to initialize upload (${response.status}): ${detail || response.statusText}`),
        { statusCode: response.status === 401 || response.status === 403 ? 403 : 502 },
      );
    }

    const sessionUri = response.headers.get('location');
    if (!sessionUri || !sessionUri.startsWith(GOOGLE_UPLOAD_ORIGIN)) {
      throw Object.assign(
        new Error('Google Drive returned an invalid resumable upload session URI'),
        { statusCode: 502 },
      );
    }

    return {
      sessionUri,
      folderId,
      existingFileId: targetExistingId,
    };
  }

  async getResumableUploadStatus(params: {
    sessionUri: string;
    totalSizeBytes?: number;
  }): Promise<ResumableUploadStatusResult> {
    if (!params.sessionUri.startsWith(GOOGLE_UPLOAD_ORIGIN)) {
      throw new Error('Invalid Google Drive resumable session URI');
    }

    const accessToken = await this.getAccessToken();
    const total =
      params.totalSizeBytes !== undefined && params.totalSizeBytes >= 0
        ? String(params.totalSizeBytes)
        : '*';

    const response = await fetch(params.sessionUri, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Length': '0',
        'Content-Range': `bytes */${total}`,
      },
    });

    if (response.status === 200 || response.status === 201) {
      const body = await response.json();
      return { status: 'completed', file: toVerifiedDriveFile(body) };
    }

    if (response.status === 308) {
      return {
        status: 'incomplete',
        bytesReceived: parseRangeEnd(response.headers.get('range')),
      };
    }

    if (response.status === 404 || response.status === 410) {
      return { status: 'expired' };
    }

    const detail = await response.text().catch(() => '');
    throw Object.assign(
      new Error(`Failed to verify Google Drive upload status (${response.status}): ${detail || response.statusText}`),
      { statusCode: 502 },
    );
  }

  async getFileMetadataById(fileId: string): Promise<VerifiedDriveFile | null> {
    try {
      const response = await this.drive.files.get({
        fileId,
        fields: FILE_METADATA_FIELDS,
      });
      return toVerifiedDriveFile(response.data);
    } catch (err) {
      if (getHttpStatus(err) === 404) return null;
      throw err;
    }
  }

  async uploadStream(
    key: string,
    stream: Readable,
    contentType: string,
    options?: UploadStreamOptions,
  ): Promise<UploadStreamResult> {
    const folderId = await this.ensureRootFolder();
    const existingId = options?.fileId ?? (await this.getFileId(key));

    if (existingId) {
      const res = await this.drive.files.update({
        fileId: existingId,
        media: { mimeType: contentType, body: stream },
        fields: 'id',
      });
      return { fileId: res.data.id || existingId };
    }

    const res = await this.drive.files.create({
      requestBody: {
        name: key,
        parents: [folderId],
      },
      media: { mimeType: contentType, body: stream },
      fields: 'id',
    });
    return { fileId: res.data.id || undefined };
  }

  async upload(key: string, data: Buffer, contentType: string): Promise<void> {
    const stream = Readable.from(data);
    await this.uploadStream(key, stream, contentType, { sizeBytes: data.length });
  }

  async downloadStream(
    key: string,
    options?: DownloadStreamOptions,
  ): Promise<DownloadStreamResult> {
    let fileId = options?.fileId || null;
    let meta: { mimeType?: string | null; size?: string | null } | null = null;

    if (fileId) {
      try {
        const metaRes = await this.drive.files.get({
          fileId,
          fields: 'mimeType,size',
        });
        meta = metaRes.data;
      } catch (err) {
        if (getHttpStatus(err) !== 404) throw err;
        fileId = null;
      }
    }

    if (!fileId) {
      fileId = await this.getFileId(key);
      if (!fileId) {
        throw Object.assign(new Error(`File not found: ${key}`), { statusCode: 404 });
      }
      const metaRes = await this.drive.files.get({
        fileId,
        fields: 'mimeType,size',
      });
      meta = metaRes.data;
    }

    const contentType = meta?.mimeType || 'application/octet-stream';
    const totalSize =
      meta?.size !== undefined && meta?.size !== null && meta.size !== ''
        ? Number(meta.size)
        : undefined;

    let resolvedRange = options?.range ?? null;
    if (!resolvedRange && options?.rangeHeader) {
      if (totalSize === undefined || !Number.isFinite(totalSize)) {
        // Without known totalSize, still let Drive handle range only if it's syntactically valid
        const match = /^bytes=(\d+)-(\d*)$/.exec(options.rangeHeader.trim());
        if (!match) {
          throw Object.assign(new Error('Range Not Satisfiable'), { statusCode: 416 });
        }
        resolvedRange = match[2]
          ? { start: Number(match[1]), end: Number(match[2]) }
          : null;
      } else {
        const parsed = parseRangeHeader(options.rangeHeader, totalSize);
        if (parsed === 'invalid') {
          throw Object.assign(new Error('Range Not Satisfiable'), {
            statusCode: 416,
            totalSize,
          });
        }
        resolvedRange = parsed;
      }
    }

    if (totalSize === 0) {
      if (options?.rangeHeader) {
        throw Object.assign(new Error('Range Not Satisfiable'), {
          statusCode: 416,
          totalSize: 0,
        });
      }
      return {
        stream: Readable.from([]),
        contentType,
        contentLength: 0,
        totalSize: 0,
        acceptRanges: true,
        statusCode: 200,
      };
    }

    const requestConfig: {
      responseType: 'stream';
      headers?: Record<string, string>;
    } = { responseType: 'stream' };

    if (resolvedRange) {
      requestConfig.headers = {
        Range: `bytes=${resolvedRange.start}-${resolvedRange.end}`,
      };
    } else if (options?.rangeHeader) {
      requestConfig.headers = {
        Range: options.rangeHeader,
      };
    }

    const contentResponse = await this.drive.files.get(
      { fileId, alt: 'media' },
      requestConfig as any,
    );

    const rawData = contentResponse.data as unknown;
    const stream =
      rawData instanceof Readable ? rawData : Readable.from(rawData as Iterable<any>);

    const headers = (contentResponse.headers || {}) as Record<string, string | undefined>;
    const headerLength = headers['content-length']
      ? Number(headers['content-length'])
      : undefined;
    const headerRange = headers['content-range'];

    if (resolvedRange && totalSize !== undefined) {
      return {
        stream,
        contentType,
        contentLength: resolvedRange.end - resolvedRange.start + 1,
        totalSize,
        contentRange:
          headerRange || `bytes ${resolvedRange.start}-${resolvedRange.end}/${totalSize}`,
        acceptRanges: true,
        statusCode: 206,
      };
    }

    if (contentResponse.status === 206 && headerRange) {
      return {
        stream,
        contentType,
        contentLength: headerLength,
        totalSize,
        contentRange: headerRange,
        acceptRanges: true,
        statusCode: 206,
      };
    }

    return {
      stream,
      contentType,
      contentLength: headerLength ?? totalSize,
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
    return {
      data: Buffer.concat(chunks),
      contentType,
    };
  }

  async delete(key: string): Promise<void> {
    const fileId = await this.getFileId(key);
    if (fileId) {
      await this.deleteById(fileId);
    }
  }

  async deleteById(fileId: string): Promise<void> {
    try {
      await this.drive.files.delete({ fileId });
    } catch (err) {
      if (getHttpStatus(err) === 404) return;
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const fileId = await this.getFileId(key);
    return fileId !== null;
  }

  async list(prefix: string): Promise<string[]> {
    await this.ensureRoot();
    const escapedFolderId = escapeQuery(this.rootFolderId!);
    const allNames: string[] = [];
    let pageToken: string | undefined = undefined;

    do {
      const params: drive_v3.Params$Resource$Files$List = {
        q: `trashed=false and '${escapedFolderId}' in parents`,
        fields: 'nextPageToken, files(name)',
        pageSize: 1000,
        pageToken,
      };
      const response = await this.drive.files.list(params);

      const files = response.data.files || [];
      for (const f of files) {
        const name = f.name || '';
        if (name.startsWith(prefix)) {
          allNames.push(name);
        }
      }
      pageToken = response.data.nextPageToken || undefined;
    } while (pageToken);

    return allNames;
  }

  async listAllEntriesWithMetadata(): Promise<DriveEntryMetadata[]> {
    const folderId = await this.ensureRootFolder();
    const escapedFolderId = escapeQuery(folderId);
    const entries: DriveEntryMetadata[] = [];
    let pageToken: string | undefined = undefined;

    do {
      const params: drive_v3.Params$Resource$Files$List = {
        q: `trashed=false and '${escapedFolderId}' in parents`,
        fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, appProperties)',
        pageSize: 1000,
        pageToken,
      };
      const response = await this.drive.files.list(params);

      for (const f of response.data.files || []) {
        if (!f.id || !f.name) continue;
        // Skip subfolders (if a user ever manually created one inside labrepo/)
        if (f.mimeType === 'application/vnd.google-apps.folder') continue;
        entries.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType || 'application/octet-stream',
          size: Number(f.size ?? 0),
          modifiedTime: f.modifiedTime || undefined,
          appProperties:
            f.appProperties && typeof f.appProperties === 'object'
              ? (f.appProperties as Record<string, string>)
              : undefined,
        });
      }
      pageToken = response.data.nextPageToken || undefined;
    } while (pageToken);

    return entries;
  }

  async findBackupFile(knownFileId?: string | null): Promise<DriveEntryMetadata | null> {
    if (knownFileId) {
      try {
        const res = await this.drive.files.get({
          fileId: knownFileId,
          fields: 'id, name, mimeType, size, modifiedTime, appProperties, trashed',
        });
        if (res.data.id && res.data.name && !res.data.trashed) {
          return {
            id: res.data.id,
            name: res.data.name,
            mimeType: res.data.mimeType || 'application/x-sqlite3',
            size: Number(res.data.size ?? 0),
            modifiedTime: res.data.modifiedTime || undefined,
            appProperties:
              res.data.appProperties && typeof res.data.appProperties === 'object'
                ? (res.data.appProperties as Record<string, string>)
                : undefined,
          };
        }
      } catch (err) {
        if (getHttpStatus(err) !== 404) throw err;
      }
    }

    const folderId = await this.ensureRootFolder();
    const escapedFolderId = escapeQuery(folderId);
    const response = await this.drive.files.list({
      q: `trashed=false and '${escapedFolderId}' in parents and (appProperties has { key='labrepoBackup' and value='true' } or name='${BACKUP_DRIVE_FILENAME}')`,
      fields: 'files(id, name, mimeType, size, modifiedTime, appProperties)',
      orderBy: 'modifiedTime desc',
      pageSize: 10,
    });

    const match = (response.data.files || []).find((f) => Boolean(f.id && f.name));
    if (!match || !match.id || !match.name) return null;

    return {
      id: match.id,
      name: match.name,
      mimeType: match.mimeType || 'application/x-sqlite3',
      size: Number(match.size ?? 0),
      modifiedTime: match.modifiedTime || undefined,
      appProperties:
        match.appProperties && typeof match.appProperties === 'object'
          ? (match.appProperties as Record<string, string>)
          : undefined,
    };
  }

  async uploadBackupFile(
    localPath: string,
    existingFileId?: string | null,
  ): Promise<{ fileId: string; sizeBytes: number }> {
    const folderId = await this.ensureRootFolder();
    const stat = await fs.promises.stat(localPath);
    const appProperties = {
      labrepoBackup: 'true',
      schemaVersion: '1',
    };

    const doCreate = async () => {
      const res = await this.drive.files.create({
        requestBody: {
          name: BACKUP_DRIVE_FILENAME,
          parents: [folderId],
          mimeType: 'application/x-sqlite3',
          appProperties,
        },
        media: {
          mimeType: 'application/x-sqlite3',
          body: fs.createReadStream(localPath),
        },
        fields: 'id',
      });
      if (!res.data.id) {
        throw new Error('Google Drive did not return a file ID for backup');
      }
      return { fileId: res.data.id, sizeBytes: stat.size };
    };

    let targetId = existingFileId ?? null;
    if (!targetId) {
      const existing = await this.findBackupFile();
      targetId = existing?.id ?? null;
    }

    if (targetId) {
      try {
        const res = await this.drive.files.update({
          fileId: targetId,
          requestBody: {
            name: BACKUP_DRIVE_FILENAME,
            mimeType: 'application/x-sqlite3',
            appProperties,
          },
          media: {
            mimeType: 'application/x-sqlite3',
            body: fs.createReadStream(localPath),
          },
          fields: 'id',
        });
        return { fileId: res.data.id || targetId, sizeBytes: stat.size };
      } catch (err) {
        if (getHttpStatus(err) !== 404) throw err;
        return doCreate();
      }
    }

    return doCreate();
  }
}
