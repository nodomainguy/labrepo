import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { files, sharedFiles, works } from '../db/schema.js';
import {
  buildContentDisposition,
  isDirectUploadAdapter,
  type StorageAdapter,
  type VerifiedDriveFile,
} from '../storage/adapter.js';
import { writeAuditLog } from './audit.service.js';
import { updateUserUsage } from './usage.service.js';
import { evaluateAbuseSignals } from './moderation.service.js';

export const PENDING_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_BATCH_FILES = 20;
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;

export function isDirectUploadEnabled(): boolean {
  const raw = (process.env.DIRECT_UPLOAD_ENABLED ?? '').trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  return true;
}

export async function deleteFileFromStorage(
  storage: StorageAdapter,
  file: { storageKey?: string | null; storage_key?: string | null; gdriveFileId?: string | null; gdrive_file_id?: string | null },
): Promise<void> {
  const fileId = file.gdriveFileId ?? file.gdrive_file_id ?? null;
  const key = file.storageKey ?? file.storage_key ?? null;
  if (fileId && typeof storage.deleteById === 'function') {
    await storage.deleteById(fileId);
    return;
  }
  if (key) {
    await storage.delete(key);
  }
}

export interface UpsertFileParams {
  workId: number;
  ownerUserId: string;
  filename: string;
  sanitizedFilename: string;
  extension: string;
  sizeBytes: number;
  storageKey: string;
  gdriveFileId?: string | null;
  contentType: string;
}

export async function upsertFileRecord(
  tx: any,
  params: UpsertFileParams,
): Promise<{
  file: typeof files.$inferSelect;
  storageDelta: number;
  fileDelta: number;
  isUpdate: boolean;
}> {
  const [existing] = await tx
    .select()
    .from(files)
    .where(and(eq(files.workId, params.workId), eq(files.storageKey, params.storageKey)))
    .limit(1);

  if (existing) {
    const [updated] = await tx
      .update(files)
      .set({
        filename: params.filename,
        sanitizedFilename: params.sanitizedFilename,
        extension: params.extension,
        sizeBytes: params.sizeBytes,
        contentType: params.contentType,
        ...(params.gdriveFileId !== undefined ? { gdriveFileId: params.gdriveFileId } : {}),
      })
      .where(eq(files.id, existing.id))
      .returning();

    return {
      file: updated,
      storageDelta: params.sizeBytes - existing.sizeBytes,
      fileDelta: 0,
      isUpdate: true,
    };
  }

  const [inserted] = await tx
    .insert(files)
    .values({
      workId: params.workId,
      userId: params.ownerUserId,
      filename: params.filename,
      sanitizedFilename: params.sanitizedFilename,
      extension: params.extension,
      sizeBytes: params.sizeBytes,
      storageKey: params.storageKey,
      gdriveFileId: params.gdriveFileId ?? null,
      contentType: params.contentType,
    })
    .returning();

  return {
    file: inserted,
    storageDelta: params.sizeBytes,
    fileDelta: 1,
    isUpdate: false,
  };
}

export async function ensureSharedFileRecord(
  tx: any,
  fileId: number,
  senderId: string,
  receiverId: string,
): Promise<typeof sharedFiles.$inferSelect> {
  const [existing] = await tx
    .select()
    .from(sharedFiles)
    .where(
      and(
        eq(sharedFiles.fileId, fileId),
        eq(sharedFiles.senderId, senderId),
        eq(sharedFiles.receiverId, receiverId),
      ),
    )
    .limit(1);

  if (existing) return existing;

  const [inserted] = await tx
    .insert(sharedFiles)
    .values({ fileId, senderId, receiverId })
    .returning();
  return inserted;
}

export async function recordUploadSideEffects(params: {
  uploaderId: string;
  ownerUserId: string;
  workId: number;
  filename: string;
  fileSize: number;
  storageDelta: number;
  fileDelta: number;
  mimeType: string;
  ipAddress?: string;
  userAgent?: string;
  db: any;
  extraMetadata?: Record<string, unknown>;
}): Promise<void> {
  const timestamp = new Date().toISOString();

  await params.db
    .update(works)
    .set({ updatedAt: timestamp })
    .where(eq(works.id, params.workId));

  await writeAuditLog({
    userId: params.uploaderId,
    action: 'file_uploaded',
    resourceType: 'file',
    resourceId: undefined,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
    metadata: {
      workId: String(params.workId),
      ownerUserId: params.ownerUserId,
      filename: params.filename,
      fileSize: params.fileSize,
      mimeType: params.mimeType,
      ...(params.extraMetadata ?? {}),
    },
  });

  await updateUserUsage({
    userId: params.ownerUserId,
    storageDelta: params.storageDelta,
    fileDelta: params.fileDelta,
    uploadDelta: 1,
    timestamp,
  });

  await evaluateAbuseSignals({
    userId: params.uploaderId,
    action: 'upload',
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });
}

export function verifyDriveFileMatchesPending(
  driveFile: VerifiedDriveFile,
  pending: {
    id: string;
    storageKey: string;
    gdriveFolderId: string;
    existingDriveFileId: string | null;
    maxAllowedBytes: number;
  },
): { valid: true } | { valid: false; reason: string } {
  if (!driveFile.id) {
    return { valid: false, reason: 'Uploaded file is missing a Drive file ID.' };
  }
  if (driveFile.trashed) {
    return { valid: false, reason: 'Uploaded file is trashed in Google Drive.' };
  }
  if (driveFile.name !== pending.storageKey) {
    return { valid: false, reason: 'Uploaded file name does not match expected storage key.' };
  }
  if (pending.existingDriveFileId) {
    if (driveFile.id !== pending.existingDriveFileId) {
      return { valid: false, reason: 'Uploaded file ID does not match expected target file.' };
    }
  } else if (
    driveFile.parents.length > 0 &&
    !driveFile.parents.includes(pending.gdriveFolderId)
  ) {
    return { valid: false, reason: 'Uploaded file parent folder does not match LabRepo root folder.' };
  }
  if (driveFile.appProperties?.labrepoUploadId !== pending.id) {
    return { valid: false, reason: 'Uploaded file metadata does not match this upload session.' };
  }
  if (!Number.isFinite(driveFile.size) || driveFile.size < 0) {
    return { valid: false, reason: 'Uploaded file reported an invalid size.' };
  }
  if (driveFile.size > pending.maxAllowedBytes) {
    return {
      valid: false,
      reason: `Uploaded file exceeds the allowed size of ${pending.maxAllowedBytes} bytes.`,
    };
  }
  return { valid: true };
}

export async function cleanupOrphanedPendingUpload(
  storage: StorageAdapter,
  pending: { sessionUri: string; expectedSizeBytes: number; existingDriveFileId: string | null; id: string },
): Promise<void> {
  if (!isDirectUploadAdapter(storage)) return;
  // Never delete a pre-existing file that was targeted by a PATCH session.
  if (pending.existingDriveFileId) return;

  try {
    const status = await storage.getResumableUploadStatus({
      sessionUri: pending.sessionUri,
      totalSizeBytes: pending.expectedSizeBytes,
    });
    if (
      status.status === 'completed' &&
      status.file.appProperties?.labrepoUploadId === pending.id
    ) {
      await storage.deleteById(status.file.id);
    }
  } catch (err) {
    console.warn(`[uploads] Failed to clean up pending upload ${pending.id}:`, err);
  }
}

export async function pipeStorageDownloadToResponse(params: {
  req: Request;
  res: Response;
  storage: StorageAdapter;
  storageKey: string;
  fileId?: string | null;
  filename?: string;
  disposition?: 'attachment' | 'inline';
  enableRange?: boolean;
}): Promise<void> {
  const { req, res, storage, storageKey, fileId, filename, disposition, enableRange } = params;
  const rangeHeader = enableRange ? req.headers.range : undefined;

  if (typeof storage.downloadStream !== 'function') {
    const { data, contentType } = await storage.download(storageKey);
    const headers: Record<string, string | number> = {
      'Content-Type': contentType,
      'Content-Length': data.length,
    };
    if (filename && disposition) {
      headers['Content-Disposition'] = buildContentDisposition(filename, disposition);
    }
    res.set(headers);
    res.send(data);
    return;
  }

  let result;
  try {
    result = await storage.downloadStream(storageKey, {
      fileId: fileId ?? undefined,
      rangeHeader,
    });
  } catch (err: any) {
    if (err?.statusCode === 416) {
      if (err.totalSize !== undefined) {
        res.set('Content-Range', `bytes */${err.totalSize}`);
      }
      res.status(416).end();
      return;
    }
    if (err?.statusCode === 404) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    throw err;
  }

  const headers: Record<string, string | number> = {
    'Content-Type': result.contentType,
  };
  if (result.acceptRanges) {
    headers['Accept-Ranges'] = 'bytes';
  }
  if (result.contentLength !== undefined && Number.isFinite(result.contentLength)) {
    headers['Content-Length'] = result.contentLength;
  }
  if (result.contentRange) {
    headers['Content-Range'] = result.contentRange;
  }
  if (filename && disposition) {
    headers['Content-Disposition'] = buildContentDisposition(filename, disposition);
  }

  res.status(result.statusCode).set(headers);

  const onClose = () => {
    if (!result.stream.destroyed && !res.writableEnded) {
      result.stream.destroy();
    }
  };
  req.on('close', onClose);
  res.on('close', onClose);

  result.stream.on('error', (err) => {
    console.error(`[storage] Stream error for key "${storageKey}":`, err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to stream file' });
    } else {
      res.destroy(err);
    }
  });

  result.stream.pipe(res);
}

export async function readStoragePreviewText(params: {
  storage: StorageAdapter;
  storageKey: string;
  fileId?: string | null;
  maxBytes?: number;
}): Promise<{ content: string } | { tooLarge: true }> {
  const maxBytes = params.maxBytes ?? MAX_PREVIEW_BYTES;

  if (typeof params.storage.downloadStream !== 'function') {
    const { data } = await params.storage.download(params.storageKey);
    if (data.length > maxBytes) return { tooLarge: true };
    return { content: data.toString('utf-8') };
  }

  const result = await params.storage.downloadStream(params.storageKey, {
    fileId: params.fileId ?? undefined,
  });

  if (result.totalSize !== undefined && result.totalSize > maxBytes) {
    result.stream.destroy();
    return { tooLarge: true };
  }

  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of result.stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        result.stream.destroy();
        return { tooLarge: true };
      }
      chunks.push(buf);
    }
  } finally {
    if (!result.stream.destroyed) {
      result.stream.destroy();
    }
  }

  return { content: Buffer.concat(chunks).toString('utf-8') };
}
