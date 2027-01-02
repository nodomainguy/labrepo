import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Router } from 'express';
import { getDb } from '../db/runtime.js';
import { files, works, subjects, academicSessions, recycleBin, pendingUploads } from '../db/schema.js';
import { buildStorageKey, isDirectUploadAdapter } from '../storage/adapter.js';
import {
  getContentType,
  validateUploadCandidate,
} from '../services/validation.service.js';
import { getSecurityConfig, getDynamicSecurityConfig } from '../services/config.service.js';
import { rateLimiter } from '../services/rate-limit.service.js';
import { eq, and, sql } from 'drizzle-orm';
import { requireNotSuspendedMiddleware } from '../auth/suspension.js';
import sharp from 'sharp';
import { cleanupTempFiles, upload } from '../middlewares/upload.js';
import { resolveAllowedUploadOrigin } from '../utils/cors.js';
import {
  cleanupOrphanedPendingUpload,
  isDirectUploadEnabled,
  MAX_BATCH_FILES,
  PENDING_UPLOAD_TTL_MS,
  pipeStorageDownloadToResponse,
  readStoragePreviewText,
  recordUploadSideEffects,
  upsertFileRecord,
} from '../services/upload.service.js';
import type { StorageAdapter } from '../storage/adapter.js';

export type StorageResolverFn = (userId: string) => Promise<StorageAdapter>;

const securityConfig = getSecurityConfig();

// Text-based extensions that support preview
const TEXT_EXTENSIONS = new Set([
  'py', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'c', 'cpp', 'h', 'hpp', 'java', 'kt', 'cs', 'go',
  'rs', 'swift', 'php', 'rb', 'r', 'scala', 'sql', 'html', 'css', 'scss',
  'json', 'yaml', 'yml', 'xml', 'md', 'txt', 'csv', 'ipynb',
  'env', 'sh', 'bat', 'ps1', 'toml', 'ini', 'cfg', 'conf', 'log', 'dockerfile', 'tex', 'rtf',
]);

async function compressImageToTempFile(
  inputPath: string,
  contentType: string,
): Promise<{ path: string; size: number; tempCreated: boolean }> {
  if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
    const stat = await fs.promises.stat(inputPath);
    return { path: inputPath, size: stat.size, tempCreated: false };
  }

  const outPath = path.join(os.tmpdir(), 'labrepo-uploads', `${crypto.randomUUID()}.compressed`);
  try {
    const pipeline = sharp(inputPath).resize(1920, 1920, { fit: 'inside', withoutEnlargement: true });
    if (contentType === 'image/jpeg' || contentType === 'image/jpg') {
      await pipeline.jpeg({ quality: 82 }).toFile(outPath);
    } else if (contentType === 'image/png') {
      await pipeline.png({ quality: 82, compressionLevel: 9 }).toFile(outPath);
    } else if (contentType === 'image/webp') {
      await pipeline.webp({ quality: 82 }).toFile(outPath);
    } else {
      const stat = await fs.promises.stat(inputPath);
      return { path: inputPath, size: stat.size, tempCreated: false };
    }
    const outStat = await fs.promises.stat(outPath);
    return { path: outPath, size: outStat.size, tempCreated: true };
  } catch (err) {
    console.warn('Image compression failed, streaming original file', err);
    await fs.promises.unlink(outPath).catch(() => {});
    const stat = await fs.promises.stat(inputPath);
    return { path: inputPath, size: stat.size, tempCreated: false };
  }
}

export function createFileRoutes(resolveStorage: StorageResolverFn) {
  const router = Router();

  // Initialize direct-to-Google-Drive resumable upload sessions for a work.
  router.post(
    '/api/works/:workId/files/init',
    requireNotSuspendedMiddleware,
    async (req, res) => {
      const db = getDb();
      const workId = Number(req.params.workId);

      const [work] = await db
        .select({
          id: works.id,
          title: works.title,
          subject_name: subjects.name,
          session_name: academicSessions.name,
        })
        .from(works)
        .innerJoin(subjects, eq(works.subjectId, subjects.id))
        .innerJoin(academicSessions, eq(subjects.sessionId, academicSessions.id))
        .where(and(eq(works.id, workId), eq(works.userId, req.userId)))
        .limit(1);

      if (!work) {
        res.status(404).json({ error: 'Work not found' });
        return;
      }

      const rateResult = rateLimiter.check(`upload:${req.userId}`, {
        limit: securityConfig.uploadRateLimit,
        windowMs: 60 * 1000,
      });
      if (!rateResult.allowed) {
        res.status(429).json({ error: 'Too many uploads per minute. Please slow down.' });
        return;
      }

      const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
      if (rawFiles.length === 0) {
        res.status(400).json({ error: 'At least one file metadata entry is required' });
        return;
      }
      if (rawFiles.length > MAX_BATCH_FILES) {
        res.status(400).json({ error: `Cannot upload more than ${MAX_BATCH_FILES} files at once` });
        return;
      }

      const dynamicConfig = await getDynamicSecurityConfig(db, req.userId);
      const allowedExtensions = new Set(dynamicConfig.allowedExtensions);
      const maxUploadBytes = dynamicConfig.maxUploadBytes;

      const validated: Array<{
        filename: string;
        sanitizedFilename: string;
        extension: string;
        contentType: string;
        sizeBytes: number;
        storageKey: string;
      }> = [];
      let totalSize = 0;

      for (const item of rawFiles) {
        const filename = typeof item?.filename === 'string' ? item.filename : '';
        const sizeBytes = Number(item?.sizeBytes ?? item?.size ?? -1);
        const rawContentType = typeof item?.contentType === 'string' ? item.contentType : undefined;

        const validation = validateUploadCandidate({
          filename,
          size: sizeBytes,
          contentType: rawContentType,
          allowedExtensions,
          maxBytes: maxUploadBytes,
        });

        if (!validation.valid) {
          res.status(400).json({
            error: validation.reason,
            allowed: Array.from(allowedExtensions),
          });
          return;
        }

        totalSize += sizeBytes;
        if (totalSize > maxUploadBytes) {
          res.status(400).json({
            error: `Total upload size exceeds ${Math.round(maxUploadBytes / (1024 * 1024))} MB limit (current: ${(totalSize / 1024 / 1024).toFixed(1)} MB)`,
          });
          return;
        }

        const ext = validation.extension!;
        const sanitized = validation.sanitizedFilename!;
        const storageKey = buildStorageKey(
          req.userId,
          work.session_name,
          work.subject_name,
          work.title,
          sanitized,
        );
        const contentType = validation.contentType ?? getContentType(ext);

        validated.push({
          filename,
          sanitizedFilename: sanitized,
          extension: ext,
          contentType,
          sizeBytes,
          storageKey,
        });
      }

      if (!isDirectUploadEnabled()) {
        res.json({ mode: 'server' });
        return;
      }

      const storage = await resolveStorage(req.userId);
      if (!isDirectUploadAdapter(storage)) {
        res.json({ mode: 'server' });
        return;
      }

      const origin = resolveAllowedUploadOrigin(req.headers);
      if (!origin) {
        // Never send an untrusted origin to Google Drive; fall back safely to
        // same-origin disk-backed server streaming (e.g., LAN/mobile dev hosts).
        console.warn('[uploads/init] Origin not in CORS allowlist, falling back to server streaming mode:', req.headers.origin || req.headers.referer || '(none)');
        res.json({ mode: 'server' });
        return;
      }

      const folderId = await storage.ensureRootFolder();
      const batchId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + PENDING_UPLOAD_TTL_MS).toISOString();
      const initialized: Array<{
        uploadId: string;
        uploadUrl: string;
        contentType: string;
        filename: string;
        sizeBytes: number;
      }> = [];
      const createdPendingRows: Array<{
        id: string;
        sessionUri: string;
        expectedSizeBytes: number;
        existingDriveFileId: string | null;
      }> = [];

      try {
        for (const item of validated) {
          const uploadId = crypto.randomUUID();

          const [existingRow] = await db
            .select({ gdriveFileId: files.gdriveFileId })
            .from(files)
            .where(and(eq(files.workId, work.id), eq(files.storageKey, item.storageKey)))
            .limit(1);

          const existingDriveFileId =
            existingRow?.gdriveFileId ?? (await storage.getFileId(item.storageKey));

          const session = await storage.initResumableUpload({
            key: item.storageKey,
            contentType: item.contentType,
            sizeBytes: item.sizeBytes,
            origin,
            uploadId,
            folderId,
            existingFileId: existingDriveFileId,
          });

          await db.insert(pendingUploads).values({
            id: uploadId,
            batchId,
            kind: 'work_file',
            uploaderId: req.userId,
            targetOwnerId: req.userId,
            workId: work.id,
            friendId: null,
            filename: item.filename,
            sanitizedFilename: item.sanitizedFilename,
            extension: item.extension,
            contentType: item.contentType,
            expectedSizeBytes: item.sizeBytes,
            maxAllowedBytes: maxUploadBytes,
            storageKey: item.storageKey,
            gdriveFolderId: session.folderId,
            existingDriveFileId: session.existingFileId,
            sessionUri: session.sessionUri,
            status: 'pending',
            expiresAt,
          });

          createdPendingRows.push({
            id: uploadId,
            sessionUri: session.sessionUri,
            expectedSizeBytes: item.sizeBytes,
            existingDriveFileId: session.existingFileId,
          });

          initialized.push({
            uploadId,
            uploadUrl: session.sessionUri,
            contentType: item.contentType,
            filename: item.filename,
            sizeBytes: item.sizeBytes,
          });
        }
      } catch (err) {
        console.error('[uploads/init] Failed to initialize direct upload batch:', err);
        // Best-effort abort for any rows already created in this batch
        for (const row of createdPendingRows) {
          await db
            .update(pendingUploads)
            .set({ status: 'aborted' })
            .where(eq(pendingUploads.id, row.id))
            .catch(() => {});
          await cleanupOrphanedPendingUpload(storage, row).catch(() => {});
        }
        throw err;
      }

      res.json({
        mode: 'direct',
        batchId,
        uploads: initialized,
      });
    },
  );

  // Fallback/legacy upload route — disk-backed and streamed to storage (no full-file RAM buffer).
  router.post(
    '/api/works/:workId/files',
    requireNotSuspendedMiddleware,
    upload.array('files', 20),
    async (req, res) => {
      const filesArray = Array.isArray(req.files) ? req.files : [];
      const extraTempPaths: Array<{ path?: string }> = [];

      try {
        const db = getDb();
        const workId = Number(req.params.workId);

        const [work] = await db
          .select({
            id: works.id,
            title: works.title,
            subject_name: subjects.name,
            session_name: academicSessions.name,
          })
          .from(works)
          .innerJoin(subjects, eq(works.subjectId, subjects.id))
          .innerJoin(academicSessions, eq(subjects.sessionId, academicSessions.id))
          .where(and(eq(works.id, workId), eq(works.userId, req.userId)))
          .limit(1);

        if (!work) {
          res.status(404).json({ error: 'Work not found' });
          return;
        }

        const rateResult = rateLimiter.check(`upload:${req.userId}`, {
          limit: securityConfig.uploadRateLimit,
          windowMs: 60 * 1000,
        });
        if (!rateResult.allowed) {
          res.status(429).json({ error: 'Too many uploads per minute. Please slow down.' });
          return;
        }

        if (filesArray.length === 0) {
          res.status(400).json({ error: 'No files were uploaded' });
          return;
        }

        const dynamicConfig = await getDynamicSecurityConfig(db, req.userId);
        const ALLOWED_EXTENSIONS = new Set(dynamicConfig.allowedExtensions);
        const MAX_UPLOAD_SIZE = dynamicConfig.maxUploadBytes;

        // Validate entire batch before writing anything to storage or DB.
        const candidates: Array<{
          part: Express.Multer.File;
          sanitized: string;
          ext: string;
          storageKey: string;
          contentType: string;
        }> = [];
        let declaredTotalSize = 0;

        for (const part of filesArray) {
          const filename = part.originalname;
          if (!filename) continue;

          const validation = validateUploadCandidate({
            filename,
            size: part.size,
            contentType: part.mimetype,
            allowedExtensions: ALLOWED_EXTENSIONS,
            maxBytes: MAX_UPLOAD_SIZE,
          });

          if (!validation.valid) {
            res.status(400).json({
              error: validation.reason,
              allowed: Array.from(ALLOWED_EXTENSIONS),
            });
            return;
          }

          declaredTotalSize += part.size;
          if (declaredTotalSize > MAX_UPLOAD_SIZE) {
            res.status(400).json({
              error: `Total upload size exceeds ${Math.round(MAX_UPLOAD_SIZE / (1024 * 1024))} MB limit (current: ${(declaredTotalSize / 1024 / 1024).toFixed(1)} MB)`,
            });
            return;
          }

          const ext = validation.extension!;
          const sanitized = validation.sanitizedFilename!;
          candidates.push({
            part,
            sanitized,
            ext,
            storageKey: buildStorageKey(
              req.userId,
              work.session_name,
              work.subject_name,
              work.title,
              sanitized,
            ),
            contentType: validation.contentType ?? getContentType(ext),
          });
        }

        if (candidates.length === 0) {
          res.status(400).json({ error: 'No files were uploaded' });
          return;
        }

        const storage = await resolveStorage(req.userId);
        const uploadedFiles: (typeof files.$inferSelect)[] = [];

        for (const candidate of candidates) {
          const prepared = await compressImageToTempFile(candidate.part.path, candidate.contentType);
          if (prepared.tempCreated) {
            extraTempPaths.push({ path: prepared.path });
          }

          const [existingFile] = await db
            .select({ gdriveFileId: files.gdriveFileId })
            .from(files)
            .where(and(eq(files.workId, work.id), eq(files.storageKey, candidate.storageKey)))
            .limit(1);

          let gdriveFileId: string | null = existingFile?.gdriveFileId ?? null;
          if (typeof storage.uploadStream === 'function') {
            const readStream = fs.createReadStream(prepared.path);
            const uploadRes = await storage.uploadStream(
              candidate.storageKey,
              readStream,
              candidate.contentType,
              {
                fileId: gdriveFileId ?? undefined,
                sizeBytes: prepared.size,
              },
            );
            gdriveFileId = uploadRes.fileId ?? gdriveFileId;
          } else {
            const data = await fs.promises.readFile(prepared.path);
            await storage.upload(candidate.storageKey, data, candidate.contentType);
          }

          const upserted = await db.transaction(async (tx: any) =>
            upsertFileRecord(tx, {
              workId: work.id,
              ownerUserId: req.userId,
              filename: candidate.part.originalname,
              sanitizedFilename: candidate.sanitized,
              extension: candidate.ext,
              sizeBytes: prepared.size,
              storageKey: candidate.storageKey,
              gdriveFileId,
              contentType: candidate.contentType,
            }),
          );

          await recordUploadSideEffects({
            uploaderId: req.userId,
            ownerUserId: req.userId,
            workId: work.id,
            filename: candidate.sanitized,
            fileSize: prepared.size,
            storageDelta: upserted.storageDelta,
            fileDelta: upserted.fileDelta,
            mimeType: candidate.contentType,
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
            db,
            extraMetadata: {
              uploadMode: 'server',
              overwritten: upserted.isUpdate,
            },
          });

          uploadedFiles.push(upserted.file);
        }

        res.status(201).json({ files: uploadedFiles, count: uploadedFiles.length });
      } finally {
        cleanupTempFiles([...filesArray, ...extraTempPaths]);
      }
    },
  );

  // List files for a work
  router.get('/api/works/:workId/files', async (req, res) => {
    const db = getDb();

    const [work] = await db
      .select({ id: works.id })
      .from(works)
      .where(and(eq(works.id, Number(req.params.workId)), eq(works.userId, req.userId)))
      .limit(1);

    if (!work) {
      res.status(404).json({ error: 'Work not found' });
      return;
    }

    const result = await db
      .select()
      .from(files)
      .where(eq(files.workId, Number(req.params.workId)))
      .orderBy(sql`${files.createdAt} DESC`);

    res.json({ files: result });
  });

  // Download a single file (streamed directly from storage)
  router.get('/api/files/:id', async (req, res) => {
    const db = getDb();
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, Number(req.params.id)), eq(files.userId, req.userId)))
      .limit(1);

    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const storage = await resolveStorage(req.userId);
    await pipeStorageDownloadToResponse({
      req,
      res,
      storage,
      storageKey: file.storageKey,
      fileId: file.gdriveFileId,
      filename: file.filename,
      disposition: 'attachment',
    });
  });

  // Stream a single video/media file with HTTP byte-range support
  router.get('/api/files/:id/stream', async (req, res) => {
    const db = getDb();
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, Number(req.params.id)), eq(files.userId, req.userId)))
      .limit(1);

    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const storage = await resolveStorage(req.userId);
    await pipeStorageDownloadToResponse({
      req,
      res,
      storage,
      storageKey: file.storageKey,
      fileId: file.gdriveFileId,
      enableRange: true,
    });
  });

  // Preview a file (text-based only, streamed with size guard)
  router.get('/api/files/:id/preview', async (req, res) => {
    const db = getDb();
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, Number(req.params.id)), eq(files.userId, req.userId)))
      .limit(1);

    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    if (!TEXT_EXTENSIONS.has(file.extension)) {
      res.status(400).json({
        error: 'Preview is only available for text-based files',
        downloadOnly: true,
      });
      return;
    }

    const storage = await resolveStorage(req.userId);
    const preview = await readStoragePreviewText({
      storage,
      storageKey: file.storageKey,
      fileId: file.gdriveFileId,
    });

    if ('tooLarge' in preview) {
      res.status(400).json({
        error: 'File is too large for inline preview',
        downloadOnly: true,
      });
      return;
    }

    res.json({
      file: {
        id: file.id,
        work_id: file.workId,
        filename: file.filename,
        extension: file.extension,
        size_bytes: file.sizeBytes,
        content_type: file.contentType,
      },
      content: preview.content,
      language: file.extension,
    });
  });

  // Delete a single file (soft delete)
  router.delete('/api/files/:id', requireNotSuspendedMiddleware, async (req, res) => {
    const db = getDb();
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, Number(req.params.id)), eq(files.userId, req.userId)))
      .limit(1);

    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await db.transaction(async (tx: any) => {
      await tx.insert(recycleBin).values({
        userId: req.userId,
        itemType: 'file',
        itemId: file.id,
        originalData: JSON.stringify({ file }),
        expiresAt,
      });

      await tx.delete(files).where(eq(files.id, file.id));
    });

    res.json({ success: true, message: 'File moved to recycle bin' });
  });

  return router;
}
