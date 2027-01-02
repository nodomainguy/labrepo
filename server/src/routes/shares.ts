import crypto from 'crypto';
import fs from 'fs';
import { Router } from 'express';
import { getDb } from '../db/runtime.js';
import {
  files,
  sharedFiles,
  friendships,
  works,
  subjects,
  academicSessions,
  users,
  pendingUploads,
} from '../db/schema.js';
import { eq, and, or, sql } from 'drizzle-orm';
import type { StorageResolverFn } from './files.js';
import { cleanupTempFiles, upload } from '../middlewares/upload.js';
import { buildStorageKey, isDirectUploadAdapter } from '../storage/adapter.js';
import { getDynamicSecurityConfig, getSecurityConfig } from '../services/config.service.js';
import { getContentType, validateUploadCandidate } from '../services/validation.service.js';
import { getAuthProvider } from '../auth/resolver.js';
import { requireNotSuspendedMiddleware } from '../auth/suspension.js';
import { rateLimiter } from '../services/rate-limit.service.js';
import { resolveAllowedUploadOrigin } from '../utils/cors.js';
import {
  ensureSharedFileRecord,
  isDirectUploadEnabled,
  PENDING_UPLOAD_TTL_MS,
  pipeStorageDownloadToResponse,
  recordUploadSideEffects,
  upsertFileRecord,
} from '../services/upload.service.js';

const securityConfig = getSecurityConfig();

export function createShareRoutes(resolveStorage: StorageResolverFn) {
  const router = Router();

  const verifyFriendship = async (userId: string, friendId: string) => {
    const db = getDb();
    const [friendship] = await db
      .select()
      .from(friendships)
      .where(
        or(
          and(
            eq(friendships.requesterId, userId),
            eq(friendships.receiverId, friendId),
            eq(friendships.status, 'accepted'),
          ),
          and(
            eq(friendships.requesterId, friendId),
            eq(friendships.receiverId, userId),
            eq(friendships.status, 'accepted'),
          ),
        ),
      )
      .limit(1);
    return !!friendship;
  };

  async function resolveShareDestination(
    db: any,
    uploaderId: string,
    friendId: string,
    destinationSubjectId?: number | string | null,
  ): Promise<
    | { targetWorkId: number; sessionName: string; subjectName: string; workTitle: string }
    | { errorStatus: number; error: string }
  > {
    if (destinationSubjectId) {
      const subjectIdNum = parseInt(String(destinationSubjectId), 10);
      const [subject] = await db
        .select({ id: subjects.id, name: subjects.name, sessionId: subjects.sessionId })
        .from(subjects)
        .where(and(eq(subjects.id, subjectIdNum), eq(subjects.userId, friendId)))
        .limit(1);

      if (!subject) {
        return { errorStatus: 404, error: 'Destination subject not found in recipient account' };
      }

      const [session] = await db
        .select()
        .from(academicSessions)
        .where(eq(academicSessions.id, subject.sessionId))
        .limit(1);

      let [work] = await db
        .select()
        .from(works)
        .where(and(eq(works.subjectId, subject.id), eq(works.title, 'Direct Uploads')))
        .limit(1);
      if (!work) {
        [work] = await db
          .insert(works)
          .values({ subjectId: subject.id, userId: friendId, title: 'Direct Uploads' })
          .returning();
      }

      return {
        targetWorkId: work.id,
        sessionName: session.name,
        subjectName: subject.name,
        workTitle: 'Direct Upload',
      };
    }

    const sessionName = '_Circles';
    let [session] = await db
      .select()
      .from(academicSessions)
      .where(and(eq(academicSessions.name, sessionName), eq(academicSessions.userId, friendId)))
      .limit(1);
    if (!session) {
      [session] = await db
        .insert(academicSessions)
        .values({ userId: friendId, name: sessionName })
        .returning();
    }

    let uploaderName = 'Unknown User';
    try {
      const provider = await getAuthProvider();
      const uploader = await provider.getUserById(uploaderId);
      uploaderName = uploader?.username || uploader?.displayName || 'Unknown User';
    } catch {
      console.warn('Failed to fetch uploader info from auth provider for folder naming');
    }

    const subjectName = uploaderName;
    let [subject] = await db
      .select()
      .from(subjects)
      .where(and(eq(subjects.sessionId, session.id), eq(subjects.name, subjectName)))
      .limit(1);
    if (!subject) {
      [subject] = await db
        .insert(subjects)
        .values({ sessionId: session.id, userId: friendId, name: subjectName })
        .returning();
    }

    let [work] = await db
      .select()
      .from(works)
      .where(and(eq(works.subjectId, subject.id), eq(works.title, 'Files')))
      .limit(1);
    if (!work) {
      [work] = await db
        .insert(works)
        .values({ subjectId: subject.id, userId: friendId, title: 'Files' })
        .returning();
    }

    return {
      targetWorkId: work.id,
      sessionName,
      subjectName,
      workTitle: '',
    };
  }

  // GET /api/shares — list incoming/outgoing shared files
  router.get('/api/shares', async (req, res) => {
    const db = getDb();
    const userId = req.userId!;

    try {
      const incoming = await db
        .select({
          sharedFileId: sharedFiles.id,
          senderId: sharedFiles.senderId,
          createdAt: sharedFiles.createdAt,
          fileId: files.id,
          filename: files.filename,
          extension: files.extension,
          sizeBytes: files.sizeBytes,
        })
        .from(sharedFiles)
        .innerJoin(files, eq(sharedFiles.fileId, files.id))
        .where(eq(sharedFiles.receiverId, userId))
        .orderBy(sql`${sharedFiles.createdAt} DESC`);

      const outgoing = await db
        .select({
          sharedFileId: sharedFiles.id,
          receiverId: sharedFiles.receiverId,
          createdAt: sharedFiles.createdAt,
          fileId: files.id,
          filename: files.filename,
          extension: files.extension,
          sizeBytes: files.sizeBytes,
        })
        .from(sharedFiles)
        .innerJoin(files, eq(sharedFiles.fileId, files.id))
        .where(eq(sharedFiles.senderId, userId))
        .orderBy(sql`${sharedFiles.createdAt} DESC`);

      res.json({ incoming, outgoing });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to fetch shared files', details: err.message });
    }
  });

  // POST /api/shares/existing — share an existing LabRepo file
  router.post('/api/shares/existing', async (req, res) => {
    const db = getDb();
    const userId = req.userId!;
    const { fileId, friendId } = req.body;

    if (!fileId || !friendId) {
      return res.status(400).json({ error: 'fileId and friendId are required' });
    }

    try {
      if (!(await verifyFriendship(userId, friendId))) {
        return res.status(403).json({ error: 'You are not friends with this user' });
      }

      const [file] = await db
        .select()
        .from(files)
        .where(and(eq(files.id, fileId), eq(files.userId, userId)))
        .limit(1);
      if (!file) {
        return res.status(404).json({ error: 'File not found or not owned by you' });
      }

      const [existing] = await db
        .select()
        .from(sharedFiles)
        .where(and(eq(sharedFiles.fileId, fileId), eq(sharedFiles.receiverId, friendId)))
        .limit(1);

      if (existing) {
        return res.status(400).json({ error: 'File is already shared with this user' });
      }

      const [newShare] = await db
        .insert(sharedFiles)
        .values({
          fileId,
          senderId: userId,
          receiverId: friendId,
        })
        .returning();

      res.status(201).json({ success: true, share: newShare });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to share file', details: err.message });
    }
  });

  // GET /api/shares/download/:id — stream a shared file directly from owner's storage
  router.get('/api/shares/download/:id', async (req, res) => {
    const db = getDb();
    const userId = req.userId!;
    const sharedFileId = parseInt(req.params.id, 10);

    if (isNaN(sharedFileId)) {
      return res.status(400).json({ error: 'Invalid sharedFileId' });
    }

    try {
      const [shareRecord] = await db
        .select({
          file: files,
          receiverId: sharedFiles.receiverId,
          senderId: sharedFiles.senderId,
        })
        .from(sharedFiles)
        .innerJoin(files, eq(sharedFiles.fileId, files.id))
        .where(eq(sharedFiles.id, sharedFileId))
        .limit(1);

      if (!shareRecord) {
        return res.status(404).json({ error: 'Shared file not found' });
      }

      if (shareRecord.receiverId !== userId && shareRecord.senderId !== userId) {
        return res.status(403).json({ error: 'Not authorized to download this file' });
      }

      const storage = await resolveStorage(shareRecord.file.userId);
      await pipeStorageDownloadToResponse({
        req,
        res,
        storage,
        storageKey: shareRecord.file.storageKey,
        fileId: shareRecord.file.gdriveFileId,
        filename: shareRecord.file.filename,
        disposition: 'attachment',
      });
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to download shared file', details: err.message });
      }
    }
  });

  // POST /api/shares/upload/init — initialize a direct-to-recipient-Drive resumable upload
  router.post('/api/shares/upload/init', requireNotSuspendedMiddleware, async (req, res) => {
    const db = getDb();
    const uploaderId = req.userId!;
    const { friendId, destinationSubjectId, filename, sizeBytes, contentType } = req.body;

    const declaredSize = Number(sizeBytes ?? -1);
    if (!friendId || typeof filename !== 'string' || !filename.trim()) {
      return res.status(400).json({ error: 'friendId and filename are required' });
    }

    const rateResult = rateLimiter.check(`upload:${uploaderId}`, {
      limit: securityConfig.uploadRateLimit,
      windowMs: 60 * 1000,
    });
    if (!rateResult.allowed) {
      return res.status(429).json({ error: 'Too many uploads per minute. Please slow down.' });
    }

    if (!(await verifyFriendship(uploaderId, friendId))) {
      return res.status(403).json({ error: 'You are not friends with this user' });
    }

    const [recipientUser] = await db
      .select({ requireUploadApproval: users.requireUploadApproval })
      .from(users)
      .where(eq(users.authId, friendId))
      .limit(1);
    if (recipientUser?.requireUploadApproval === 1) {
      return res
        .status(403)
        .json({ error: 'Recipient has disabled direct uploads or requires approval.' });
    }

    const dynamicConfig = await getDynamicSecurityConfig(db, friendId);
    const validation = validateUploadCandidate({
      filename,
      size: declaredSize,
      contentType: typeof contentType === 'string' ? contentType : undefined,
      allowedExtensions: new Set(dynamicConfig.allowedExtensions),
      maxBytes: dynamicConfig.maxUploadBytes,
    });

    if (!validation.valid) {
      return res.status(400).json({ error: `Recipient validation failed: ${validation.reason}` });
    }

    if (!isDirectUploadEnabled()) {
      return res.json({ mode: 'server' });
    }

    const recipientStorage = await resolveStorage(friendId);
    if (!isDirectUploadAdapter(recipientStorage)) {
      return res.json({ mode: 'server' });
    }

    const origin = resolveAllowedUploadOrigin(req.headers);
    if (!origin) {
      console.warn('[shares/upload/init] Origin not in CORS allowlist, falling back to server streaming mode:', req.headers.origin || req.headers.referer || '(none)');
      return res.json({ mode: 'server' });
    }

    const dest = await resolveShareDestination(db, uploaderId, friendId, destinationSubjectId);
    if ('error' in dest) {
      return res.status(dest.errorStatus).json({ error: dest.error });
    }

    const ext = validation.extension!;
    const sanitized = validation.sanitizedFilename!;
    const storageKey = buildStorageKey(
      friendId,
      dest.sessionName,
      dest.subjectName,
      dest.workTitle,
      sanitized,
    );
    const mime = validation.contentType ?? getContentType(ext);
    const uploadId = crypto.randomUUID();
    const batchId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + PENDING_UPLOAD_TTL_MS).toISOString();

    const folderId = await recipientStorage.ensureRootFolder();
    const [existingRow] = await db
      .select({ gdriveFileId: files.gdriveFileId })
      .from(files)
      .where(and(eq(files.workId, dest.targetWorkId), eq(files.storageKey, storageKey)))
      .limit(1);
    const existingDriveFileId =
      existingRow?.gdriveFileId ?? (await recipientStorage.getFileId(storageKey));

    const session = await recipientStorage.initResumableUpload({
      key: storageKey,
      contentType: mime,
      sizeBytes: declaredSize,
      origin,
      uploadId,
      folderId,
      existingFileId: existingDriveFileId,
    });

    await db.insert(pendingUploads).values({
      id: uploadId,
      batchId,
      kind: 'share_file',
      uploaderId,
      targetOwnerId: friendId,
      workId: dest.targetWorkId,
      friendId,
      filename,
      sanitizedFilename: sanitized,
      extension: ext,
      contentType: mime,
      expectedSizeBytes: declaredSize,
      maxAllowedBytes: dynamicConfig.maxUploadBytes,
      storageKey,
      gdriveFolderId: session.folderId,
      existingDriveFileId: session.existingFileId,
      sessionUri: session.sessionUri,
      status: 'pending',
      expiresAt,
    });

    res.json({
      mode: 'direct',
      batchId,
      uploads: [
        {
          uploadId,
          uploadUrl: session.sessionUri,
          contentType: mime,
          filename,
          sizeBytes: declaredSize,
        },
      ],
    });
  });

  // POST /api/shares/upload — fallback disk-backed streamed upload
  router.post(
    '/api/shares/upload',
    requireNotSuspendedMiddleware,
    upload.single('file'),
    async (req, res) => {
      const db = getDb();
      const uploaderId = req.userId!;
      const { friendId, destinationSubjectId } = req.body;

      try {
        if (!friendId || !req.file) {
          return res.status(400).json({ error: 'friendId and file are required' });
        }

        const rateResult = rateLimiter.check(`upload:${uploaderId}`, {
          limit: securityConfig.uploadRateLimit,
          windowMs: 60 * 1000,
        });
        if (!rateResult.allowed) {
          return res.status(429).json({ error: 'Too many uploads per minute. Please slow down.' });
        }

        if (!(await verifyFriendship(uploaderId, friendId))) {
          return res.status(403).json({ error: 'You are not friends with this user' });
        }

        const [recipientUser] = await db
          .select({ requireUploadApproval: users.requireUploadApproval })
          .from(users)
          .where(eq(users.authId, friendId))
          .limit(1);
        if (recipientUser?.requireUploadApproval === 1) {
          return res
            .status(403)
            .json({ error: 'Recipient has disabled direct uploads or requires approval.' });
        }

        const originalname = req.file.originalname;
        const dynamicConfig = await getDynamicSecurityConfig(db, friendId);
        const validation = validateUploadCandidate({
          filename: originalname,
          size: req.file.size,
          contentType: req.file.mimetype,
          allowedExtensions: new Set(dynamicConfig.allowedExtensions),
          maxBytes: dynamicConfig.maxUploadBytes,
        });

        if (!validation.valid) {
          return res
            .status(400)
            .json({ error: `Recipient validation failed: ${validation.reason}` });
        }

        const dest = await resolveShareDestination(db, uploaderId, friendId, destinationSubjectId);
        if ('error' in dest) {
          return res.status(dest.errorStatus).json({ error: dest.error });
        }

        const ext = validation.extension!;
        const sanitized = validation.sanitizedFilename!;
        const storageKey = buildStorageKey(
          friendId,
          dest.sessionName,
          dest.subjectName,
          dest.workTitle,
          sanitized,
        );
        const mime = validation.contentType ?? getContentType(ext);

        const recipientStorage = await resolveStorage(friendId);
        const [existingRow] = await db
          .select({ gdriveFileId: files.gdriveFileId })
          .from(files)
          .where(and(eq(files.workId, dest.targetWorkId), eq(files.storageKey, storageKey)))
          .limit(1);

        let gdriveFileId: string | null = existingRow?.gdriveFileId ?? null;
        if (typeof recipientStorage.uploadStream === 'function') {
          const uploadRes = await recipientStorage.uploadStream(
            storageKey,
            fs.createReadStream(req.file.path),
            mime,
            {
              fileId: gdriveFileId ?? undefined,
              sizeBytes: req.file.size,
            },
          );
          gdriveFileId = uploadRes.fileId ?? gdriveFileId;
        } else {
          const fileData = await fs.promises.readFile(req.file.path);
          await recipientStorage.upload(storageKey, fileData, mime);
        }

        const txResult = await db.transaction(async (tx: any) => {
          const upserted = await upsertFileRecord(tx, {
            workId: dest.targetWorkId,
            ownerUserId: friendId,
            filename: originalname,
            sanitizedFilename: sanitized,
            extension: ext,
            sizeBytes: req.file!.size,
            storageKey,
            gdriveFileId,
            contentType: mime,
          });
          const shareRecord = await ensureSharedFileRecord(
            tx,
            upserted.file.id,
            uploaderId,
            friendId,
          );
          return { ...upserted, shareRecord };
        });

        await recordUploadSideEffects({
          uploaderId,
          ownerUserId: friendId,
          workId: dest.targetWorkId,
          filename: sanitized,
          fileSize: req.file.size,
          storageDelta: txResult.storageDelta,
          fileDelta: txResult.fileDelta,
          mimeType: mime,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          db,
          extraMetadata: {
            uploadMode: 'server',
            kind: 'share_file',
            overwritten: txResult.isUpdate,
          },
        });

        res
          .status(201)
          .json({ success: true, file: txResult.file, sharedFile: txResult.shareRecord });
      } catch (err: any) {
        res.status(500).json({ error: 'Failed to upload directly', details: err.message });
      } finally {
        cleanupTempFiles([req.file]);
      }
    },
  );

  return router;
}
