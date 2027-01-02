import { Router } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../db/runtime.js';
import { files, pendingUploads, sharedFiles } from '../db/schema.js';
import { isDirectUploadAdapter } from '../storage/adapter.js';
import type { StorageResolverFn } from './files.js';
import {
  cleanupOrphanedPendingUpload,
  ensureSharedFileRecord,
  MAX_BATCH_FILES,
  recordUploadSideEffects,
  upsertFileRecord,
  verifyDriveFileMatchesPending,
} from '../services/upload.service.js';

export function createUploadRoutes(resolveStorage: StorageResolverFn) {
  const router = Router();

  // Finalize one or more direct-to-Google-Drive uploads after the browser finishes PUTting bytes.
  router.post('/api/uploads/complete', async (req, res) => {
    const db = getDb();
    const rawIds: unknown = req.body?.uploadIds;
    const uploadIds = Array.isArray(rawIds)
      ? Array.from(new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)))
      : typeof req.body?.uploadId === 'string' && req.body.uploadId.trim().length > 0
        ? [req.body.uploadId.trim()]
        : [];

    if (uploadIds.length === 0) {
      res.status(400).json({ error: 'uploadIds is required' });
      return;
    }
    if (uploadIds.length > MAX_BATCH_FILES) {
      res.status(400).json({ error: `Cannot complete more than ${MAX_BATCH_FILES} files at once` });
      return;
    }

    const rows = await db
      .select()
      .from(pendingUploads)
      .where(and(inArray(pendingUploads.id, uploadIds), eq(pendingUploads.uploaderId, req.userId)));

    if (rows.length !== uploadIds.length) {
      res.status(404).json({ error: 'One or more upload sessions were not found' });
      return;
    }

    const nowMs = Date.now();
    const completedFiles: (typeof files.$inferSelect)[] = [];
    const completedShares: (typeof sharedFiles.$inferSelect)[] = [];
    const storageCache = new Map<string, Awaited<ReturnType<StorageResolverFn>>>();

    const getStorage = async (ownerId: string) => {
      let adapter = storageCache.get(ownerId);
      if (!adapter) {
        adapter = await resolveStorage(ownerId);
        storageCache.set(ownerId, adapter);
      }
      return adapter;
    };

    // Track cumulative batch sizes for accurate enforcement across multi-file batches.
    const batchSizeTotals = new Map<string, number>();

    for (const row of rows) {
      if (row.status === 'completed') {
        const [existingFile] = await db
          .select()
          .from(files)
          .where(and(eq(files.workId, row.workId), eq(files.storageKey, row.storageKey)))
          .limit(1);
        if (existingFile) {
          completedFiles.push(existingFile);
          if (row.kind === 'share_file' && row.friendId) {
            const [existingShare] = await db
              .select()
              .from(sharedFiles)
              .where(
                and(
                  eq(sharedFiles.fileId, existingFile.id),
                  eq(sharedFiles.senderId, row.uploaderId),
                  eq(sharedFiles.receiverId, row.friendId),
                ),
              )
              .limit(1);
            if (existingShare) completedShares.push(existingShare);
          }
        }
        continue;
      }

      if (row.status !== 'pending') {
        res.status(400).json({ error: `Upload session ${row.id} is ${row.status}` });
        return;
      }

      if (new Date(row.expiresAt).getTime() <= nowMs) {
        await db
          .update(pendingUploads)
          .set({ status: 'expired' })
          .where(and(eq(pendingUploads.id, row.id), eq(pendingUploads.status, 'pending')));
        res.status(410).json({ error: `Upload session for "${row.filename}" has expired` });
        return;
      }

      const storage = await getStorage(row.targetOwnerId);
      if (!isDirectUploadAdapter(storage)) {
        res.status(400).json({ error: 'Active storage driver does not support direct uploads' });
        return;
      }

      const statusResult = await storage.getResumableUploadStatus({
        sessionUri: row.sessionUri,
        totalSizeBytes: row.expectedSizeBytes,
      });

      if (statusResult.status === 'expired') {
        await db
          .update(pendingUploads)
          .set({ status: 'expired' })
          .where(and(eq(pendingUploads.id, row.id), eq(pendingUploads.status, 'pending')));
        res.status(410).json({ error: `Google Drive upload session expired for "${row.filename}"` });
        return;
      }

      if (statusResult.status === 'incomplete') {
        res.status(409).json({
          error: `Upload for "${row.filename}" is incomplete`,
          uploadId: row.id,
          bytesReceived: statusResult.bytesReceived,
        });
        return;
      }

      const driveFile = statusResult.file;
      const check = verifyDriveFileMatchesPending(driveFile, row);
      if (!check.valid) {
        if (!row.existingDriveFileId && driveFile.appProperties?.labrepoUploadId === row.id) {
          await storage.deleteById(driveFile.id).catch(() => {});
        }
        await db
          .update(pendingUploads)
          .set({ status: 'failed', driveFileId: driveFile.id || null })
          .where(and(eq(pendingUploads.id, row.id), eq(pendingUploads.status, 'pending')));
        res.status(400).json({ error: check.reason });
        return;
      }

      // Verify cumulative actual bytes across all files in this batch.
      if (!batchSizeTotals.has(row.batchId)) {
        const siblings = await db
          .select({
            id: pendingUploads.id,
            status: pendingUploads.status,
            workId: pendingUploads.workId,
            storageKey: pendingUploads.storageKey,
            expectedSizeBytes: pendingUploads.expectedSizeBytes,
          })
          .from(pendingUploads)
          .where(eq(pendingUploads.batchId, row.batchId));

        let priorCompletedBytes = 0;
        for (const sib of siblings) {
          if (sib.id === row.id || sib.status !== 'completed') continue;
          const [sibFile] = await db
            .select({ sizeBytes: files.sizeBytes })
            .from(files)
            .where(and(eq(files.workId, sib.workId), eq(files.storageKey, sib.storageKey)))
            .limit(1);
          priorCompletedBytes += sibFile?.sizeBytes ?? sib.expectedSizeBytes;
        }
        batchSizeTotals.set(row.batchId, priorCompletedBytes);
      }

      const nextBatchTotal = (batchSizeTotals.get(row.batchId) ?? 0) + driveFile.size;
      if (nextBatchTotal > row.maxAllowedBytes) {
        if (!row.existingDriveFileId) {
          await storage.deleteById(driveFile.id).catch(() => {});
        }
        await db
          .update(pendingUploads)
          .set({ status: 'failed', driveFileId: driveFile.id })
          .where(and(eq(pendingUploads.id, row.id), eq(pendingUploads.status, 'pending')));
        res.status(400).json({
          error: `Total upload size exceeds ${Math.round(row.maxAllowedBytes / (1024 * 1024))} MB limit`,
        });
        return;
      }
      batchSizeTotals.set(row.batchId, nextBatchTotal);

      // Atomically claim completion so duplicate requests remain idempotent.
      const txResult = await db.transaction(async (tx: any) => {
        const [claimed] = await tx
          .update(pendingUploads)
          .set({ status: 'completed', driveFileId: driveFile.id })
          .where(and(eq(pendingUploads.id, row.id), eq(pendingUploads.status, 'pending')))
          .returning();

        if (!claimed) {
          const [existingFile] = await tx
            .select()
            .from(files)
            .where(and(eq(files.workId, row.workId), eq(files.storageKey, row.storageKey)))
            .limit(1);
          const existingShare =
            row.kind === 'share_file' && row.friendId && existingFile
              ? await tx
                  .select()
                  .from(sharedFiles)
                  .where(
                    and(
                      eq(sharedFiles.fileId, existingFile.id),
                      eq(sharedFiles.senderId, row.uploaderId),
                      eq(sharedFiles.receiverId, row.friendId),
                    ),
                  )
                  .limit(1)
                  .then((r: any[]) => r[0] ?? null)
              : null;
          return { claimed: false as const, file: existingFile ?? null, share: existingShare };
        }

        const upserted = await upsertFileRecord(tx, {
          workId: row.workId,
          ownerUserId: row.targetOwnerId,
          filename: row.filename,
          sanitizedFilename: row.sanitizedFilename,
          extension: row.extension,
          sizeBytes: driveFile.size,
          storageKey: row.storageKey,
          gdriveFileId: driveFile.id,
          contentType: row.contentType,
        });

        let shareRecord: typeof sharedFiles.$inferSelect | null = null;
        if (row.kind === 'share_file' && row.friendId) {
          shareRecord = await ensureSharedFileRecord(
            tx,
            upserted.file.id,
            row.uploaderId,
            row.friendId,
          );
        }

        return {
          claimed: true as const,
          file: upserted.file,
          share: shareRecord,
          storageDelta: upserted.storageDelta,
          fileDelta: upserted.fileDelta,
          isUpdate: upserted.isUpdate,
        };
      });

      if (txResult.file) {
        completedFiles.push(txResult.file);
      }
      if (txResult.share) {
        completedShares.push(txResult.share);
      }

      if (txResult.claimed) {
        await recordUploadSideEffects({
          uploaderId: row.uploaderId,
          ownerUserId: row.targetOwnerId,
          workId: row.workId,
          filename: row.sanitizedFilename,
          fileSize: driveFile.size,
          storageDelta: txResult.storageDelta,
          fileDelta: txResult.fileDelta,
          mimeType: row.contentType,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          db,
          extraMetadata: {
            uploadMode: 'direct',
            kind: row.kind,
            gdriveFileId: driveFile.id,
            overwritten: txResult.isUpdate,
          },
        });
      }
    }

    const singleShare =
      rows.length === 1 && rows[0].kind === 'share_file' && completedFiles[0] && completedShares[0]
        ? { file: completedFiles[0], sharedFile: completedShares[0] }
        : null;

    res.status(201).json({
      success: true,
      files: completedFiles,
      count: completedFiles.length,
      ...(singleShare ? { file: singleShare.file, sharedFile: singleShare.sharedFile } : {}),
    });
  });

  // Abort a pending direct upload session (and remove any unfinalized Drive file).
  router.post('/api/uploads/:uploadId/abort', async (req, res) => {
    const db = getDb();
    const uploadId = req.params.uploadId;

    const [row] = await db
      .select()
      .from(pendingUploads)
      .where(and(eq(pendingUploads.id, uploadId), eq(pendingUploads.uploaderId, req.userId)))
      .limit(1);

    if (!row) {
      res.status(404).json({ error: 'Upload session not found' });
      return;
    }

    if (row.status !== 'pending') {
      res.json({ success: true, status: row.status });
      return;
    }

    await db
      .update(pendingUploads)
      .set({ status: 'aborted' })
      .where(and(eq(pendingUploads.id, row.id), eq(pendingUploads.status, 'pending')));

    try {
      const storage = await resolveStorage(row.targetOwnerId);
      await cleanupOrphanedPendingUpload(storage, row);
    } catch {
      // Best-effort Drive cleanup
    }

    res.json({ success: true, status: 'aborted' });
  });

  return router;
}
