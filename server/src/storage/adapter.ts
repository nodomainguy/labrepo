import type { Readable } from 'stream';

/**
 * StorageAdapter — abstraction over file storage backends.
 * Implementations: MockS3Adapter (dev), S3Adapter (production), GoogleDriveStorageAdapter (production).
 */
export interface StorageMetrics {
  /** Total storage capacity in bytes */
  totalBytes: number;
  /** Total storage used across the storage backend in bytes */
  usedBytes: number;
  /** Available vacant space remaining in bytes */
  vacantBytes: number;
  /** Space utilized specifically by this LabRepo instance in bytes */
  instanceUsedBytes: number;
  /** Computed storage quota allocated per user in bytes */
  allocatedPerUserBytes: number;
}

export interface ByteRange {
  start: number;
  end: number;
}

export interface UploadStreamOptions {
  /** Existing provider file ID when overwriting (e.g. Google Drive fileId) */
  fileId?: string;
  /** Expected byte length if known ahead of time */
  sizeBytes?: number;
}

export interface UploadStreamResult {
  fileId?: string;
}

export interface DownloadStreamOptions {
  /** Explicit HTTP Range header value (e.g. "bytes=0-1023") */
  rangeHeader?: string;
  /** Pre-resolved byte range (when caller already computed it) */
  range?: ByteRange;
  /** Optional provider file ID to skip key lookup (e.g. Google Drive fileId) */
  fileId?: string;
}

export interface DownloadStreamResult {
  stream: Readable;
  contentType: string;
  contentLength?: number;
  totalSize?: number;
  contentRange?: string;
  acceptRanges: boolean;
  statusCode: 200 | 206;
}

export interface VerifiedDriveFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  appProperties?: Record<string, string>;
}

export interface DriveEntryMetadata {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  modifiedTime?: string;
  appProperties?: Record<string, string>;
}

export interface BackupCapableAdapter extends StorageAdapter {
  ensureRootFolder(): Promise<string>;
  listAllEntriesWithMetadata(): Promise<DriveEntryMetadata[]>;
  findBackupFile(knownFileId?: string | null): Promise<DriveEntryMetadata | null>;
  uploadBackupFile(
    localPath: string,
    existingFileId?: string | null,
  ): Promise<{ fileId: string; sizeBytes: number }>;
}

export function isBackupCapableAdapter(
  adapter: StorageAdapter,
): adapter is BackupCapableAdapter {
  const candidate = adapter as Partial<BackupCapableAdapter>;
  return (
    typeof candidate.ensureRootFolder === 'function' &&
    typeof candidate.listAllEntriesWithMetadata === 'function' &&
    typeof candidate.findBackupFile === 'function' &&
    typeof candidate.uploadBackupFile === 'function'
  );
}

export interface InitResumableUploadParams {
  key: string;
  contentType: string;
  sizeBytes: number;
  origin: string;
  uploadId: string;
  folderId?: string;
  existingFileId?: string | null;
}

export interface InitResumableUploadResult {
  sessionUri: string;
  folderId: string;
  existingFileId: string | null;
}

export type ResumableUploadStatusResult =
  | { status: 'completed'; file: VerifiedDriveFile }
  | { status: 'incomplete'; bytesReceived: number }
  | { status: 'expired' };

export interface StorageAdapter {
  /** Upload a file to storage */
  upload(key: string, data: Buffer, contentType: string): Promise<void>;

  /** Upload a file from a stream without buffering the full payload in RAM */
  uploadStream?(
    key: string,
    stream: Readable,
    contentType: string,
    options?: UploadStreamOptions,
  ): Promise<UploadStreamResult>;

  /** Download a file from storage */
  download(key: string): Promise<{ data: Buffer; contentType: string }>;

  /** Download a file as a stream (with optional HTTP byte-range support) */
  downloadStream?(
    key: string,
    options?: DownloadStreamOptions,
  ): Promise<DownloadStreamResult>;

  /** Delete a file from storage */
  delete(key: string): Promise<void>;

  /** Delete a file directly by provider file ID when known */
  deleteById?(fileId: string): Promise<void>;

  /** Check if a file exists in storage */
  exists(key: string): Promise<boolean>;

  /** List all keys under a prefix */
  list(prefix: string): Promise<string[]>;

  /** Optional: get storage metrics and per-user dynamic allocation */
  getStorageMetrics?(userCount?: number): Promise<StorageMetrics>;
}

export interface DirectUploadCapableAdapter extends StorageAdapter {
  ensureRootFolder(): Promise<string>;
  getFileId(key: string): Promise<string | null>;
  initResumableUpload(params: InitResumableUploadParams): Promise<InitResumableUploadResult>;
  getResumableUploadStatus(params: {
    sessionUri: string;
    totalSizeBytes?: number;
  }): Promise<ResumableUploadStatusResult>;
  getFileMetadataById(fileId: string): Promise<VerifiedDriveFile | null>;
  deleteById(fileId: string): Promise<void>;
}

export function isDirectUploadAdapter(
  adapter: StorageAdapter,
): adapter is DirectUploadCapableAdapter {
  const candidate = adapter as Partial<DirectUploadCapableAdapter>;
  return (
    typeof candidate.ensureRootFolder === 'function' &&
    typeof candidate.getFileId === 'function' &&
    typeof candidate.initResumableUpload === 'function' &&
    typeof candidate.getResumableUploadStatus === 'function' &&
    typeof candidate.getFileMetadataById === 'function' &&
    typeof candidate.deleteById === 'function'
  );
}

/**
 * Parse a single HTTP byte Range header against totalSize.
 * Returns null if no Range header was supplied, 'invalid' if unsatisfiable/malformed.
 */
export function parseRangeHeader(
  rangeHeader: string | undefined,
  totalSize: number,
): ByteRange | 'invalid' | null {
  if (!rangeHeader) return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(trimmed);
  if (!match) return 'invalid';

  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return 'invalid';
  if (totalSize <= 0) return 'invalid';

  if (!startStr) {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'invalid';
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) return 'invalid';

  const end = endStr ? Number.parseInt(endStr, 10) : totalSize - 1;
  if (!Number.isFinite(end) || end < start) return 'invalid';

  return { start, end: Math.min(end, totalSize - 1) };
}

/**
 * Build a Content-Disposition header value safe against header injection and non-ASCII filenames.
 */
export function buildContentDisposition(filename: string, disposition: 'attachment' | 'inline' = 'attachment'): string {
  const asciiSafe = filename
    .replace(/[\r\n"]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiSafe}"; filename*=UTF-8''${encoded}`;
}

/**
 * Build a storage key for a file.
 * Format: {userId}/{sessionName}/{subjectName}/{workTitle}/{filename}
 */
export function buildStorageKey(
  userId: string,
  sessionName: string,
  subjectName: string,
  workTitle: string,
  filename: string,
): string {
  return [userId, sessionName, subjectName, workTitle, filename]
    .filter((segment) => segment.trim() !== '')
    .map(sanitizePathSegment)
    .join('/');
}

/**
 * Sanitize a path segment for use in storage keys.
 * Removes dangerous characters while keeping it human-readable.
 */
function sanitizePathSegment(segment: string): string {
  return segment
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\.{2,}/g, '_')
    .trim()
    .replace(/^\.+/, '_');
}
