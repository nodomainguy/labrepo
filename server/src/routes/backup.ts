import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/runtime.js';
import { users } from '../db/schema.js';
import { isBackupCapableAdapter } from '../storage/adapter.js';
import { BACKUP_DRIVE_FILENAME } from '../storage/gdrive.js';
import { getGDriveAdapterForUser } from '../storage/resolver.js';
import { rateLimiter } from '../services/rate-limit.service.js';
import { writeAuditLog } from '../services/audit.service.js';
import {
  computeNextBackupAt,
  createAndUploadBackup,
  getBackupStatusForUser,
  inspectDriveForRestore,
  isBackupFrequency,
  restoreFromBackup,
} from '../services/backup.service.js';
import { pipeStorageDownloadToResponse } from '../services/upload.service.js';

export function createBackupRoutes() {
  const router = Router();

  router.get('/api/backup/gdrive/status', async (req, res) => {
    const status = await getBackupStatusForUser(req.userId);
    res.json(status);
  });

  router.patch('/api/backup/gdrive/settings', async (req, res) => {
    const frequency = req.body?.frequency;
    if (!isBackupFrequency(frequency)) {
      res.status(400).json({
        error: 'Invalid backup frequency. Expected one of: manual, daily, weekly, monthly.',
      });
      return;
    }

    const db = getDb();
    const now = new Date().toISOString();
    const nextBackupAt = computeNextBackupAt(frequency, now);

    await db
      .update(users)
      .set({
        gdriveBackupFrequency: frequency,
        gdriveNextBackupAt: nextBackupAt,
        updatedAt: now,
      })
      .where(eq(users.authId, req.userId));

    await writeAuditLog({
      userId: req.userId,
      action: 'gdrive_backup_settings_updated',
      resourceType: 'storage',
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { frequency, nextBackupAt },
    });

    const status = await getBackupStatusForUser(req.userId);
    res.json(status);
  });

  router.post('/api/backup/gdrive/run', async (req, res) => {
    const rate = rateLimiter.check(`backup_run:${req.userId}`, {
      limit: 2,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      res.status(429).json({ error: 'Please wait a moment before running another backup.' });
      return;
    }

    const result = await createAndUploadBackup(req.userId, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    const status = await getBackupStatusForUser(req.userId);
    res.json({ success: true, backup: result, status });
  });

  router.get('/api/backup/gdrive/inspect', async (req, res) => {
    const result = await inspectDriveForRestore(req.userId);
    res.json(result);
  });

  router.post('/api/backup/gdrive/restore', async (req, res) => {
    const rate = rateLimiter.check(`backup_restore:${req.userId}`, {
      limit: 2,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      res.status(429).json({ error: 'Please wait a moment before retrying restore.' });
      return;
    }

    const importUnmapped = Boolean(req.body?.importUnmapped);
    const summary = await restoreFromBackup(req.userId, {
      importUnmapped,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    res.json({ success: true, summary });
  });

  router.post('/api/backup/gdrive/dismiss-prompt', async (req, res) => {
    const db = getDb();
    await db
      .update(users)
      .set({
        gdriveRestorePromptPending: 0,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.authId, req.userId));
    res.json({ success: true });
  });

  router.get('/api/backup/gdrive/download', async (req, res) => {
    const db = getDb();
    const [user] = await db
      .select({ gdriveLastBackupFileId: users.gdriveLastBackupFileId })
      .from(users)
      .where(eq(users.authId, req.userId))
      .limit(1);

    const adapter = await getGDriveAdapterForUser(req.userId);
    if (!adapter || !isBackupCapableAdapter(adapter)) {
      res.status(403).json({
        error: 'Google Drive not connected. Please connect your Google Drive first.',
      });
      return;
    }

    const backupEntry = await adapter.findBackupFile(user?.gdriveLastBackupFileId);
    if (!backupEntry) {
      res.status(404).json({ error: 'No backup file found in Google Drive.' });
      return;
    }

    await pipeStorageDownloadToResponse({
      req,
      res,
      storage: adapter,
      storageKey: backupEntry.name,
      fileId: backupEntry.id,
      filename: BACKUP_DRIVE_FILENAME,
      disposition: 'attachment',
    });
  });

  return router;
}
