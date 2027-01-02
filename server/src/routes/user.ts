import crypto from 'crypto';
import { Router } from 'express';
import { getDb } from '../db/runtime.js';
import { users, files, userUsageStats } from '../db/schema.js';
import { eq, sql } from 'drizzle-orm';
import { updateUserUsage } from '../services/usage.service.js';
import { evaluateAbuseSignals } from '../services/moderation.service.js';
import { getSecurityConfig } from '../services/config.service.js';
import { rateLimiter } from '../services/rate-limit.service.js';
import { getActiveAuthProviderName, getAuthProvider } from '../auth/resolver.js';
import { baUser } from '../auth/providers/better-auth/schema.js';
import { avatarUpload } from '../middlewares/upload.js';
import { writeAuditLog } from '../services/audit.service.js';
import {
  AVATAR_STORAGE_PREFIX,
  extractManagedAvatarKey,
  processAvatarImage,
} from '../services/avatar.service.js';
import type { StorageAdapter } from '../storage/adapter.js';

const securityConfig = getSecurityConfig();

export function createUserRoutes(fallbackStorage: StorageAdapter) {
  const userRoutes = Router();

userRoutes.post('/api/user/set-password', async (req, res) => {
  if (getActiveAuthProviderName() !== 'better-auth') {
    res.status(400).json({ error: 'Setting a local password is only supported with Better Auth.' });
    return;
  }

  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (newPassword.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }
  if (newPassword.length > 128) {
    res.status(400).json({ error: 'Password must be at most 128 characters long.' });
    return;
  }

  try {
    const provider = await getAuthProvider();
    if (typeof (provider as any).setPassword !== 'function') {
      res.status(400).json({ error: 'Provider does not support setting a local password.' });
      return;
    }
    await (provider as any).setPassword(req.headers, newPassword);
    res.json({ success: true });
  } catch (err: any) {
    const status = err?.statusCode || (err?.body?.code === 'PASSWORD_ALREADY_SET' ? 400 : 500);
    const msg = err?.body?.message || err?.message || 'Failed to set password.';
    res.status(status).json({ error: msg, code: err?.body?.code });
  }
});

userRoutes.get('/api/user/status', async (req, res) => {
  const rateResult = rateLimiter.check(`login:${req.userId}`, { limit: securityConfig.loginRateLimit, windowMs: 60 * 1000 });
  if (!rateResult.allowed) {
    res.status(429).json({ error: 'Too many login requests. Please wait a minute before trying again.' });
    return;
  }

  const db = getDb();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.authId, req.userId))
    .limit(1);

  if (!user) {
    await db.insert(users).values({ authId: req.userId });
    await updateUserUsage({ userId: req.userId, loginDelta: 1, timestamp: new Date().toISOString() });
    await evaluateAbuseSignals({ userId: req.userId, action: 'login', ipAddress: req.ip, userAgent: req.headers['user-agent'] });
    res.json({ onboarding_completed: false, is_new: true });
    return;
  }

  // Self-heal users who connected Google Drive on the final onboarding step
  // before the OAuth callback marked onboarding_completed = 1.
  let onboardingCompleted = Boolean(user.onboardingCompleted);
  if (!onboardingCompleted && user.gdriveConnectedAt) {
    onboardingCompleted = true;
    await db
      .update(users)
      .set({ onboardingCompleted: 1, updatedAt: new Date().toISOString() })
      .where(eq(users.authId, req.userId));
  }

  await updateUserUsage({ userId: req.userId, loginDelta: 1, timestamp: new Date().toISOString() });
  await evaluateAbuseSignals({ userId: req.userId, action: 'login', ipAddress: req.ip, userAgent: req.headers['user-agent'] });

  res.json({
    onboarding_completed: onboardingCompleted,
    is_new: false,
    uploads_suspended: Boolean(user.uploadsSuspended),
    suspension_reason: user.suspensionReason || null,
  });
});

userRoutes.post('/api/user/complete-onboarding', async (req, res) => {
  const db = getDb();

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.authId, req.userId))
    .limit(1);

  if (!user) {
    await db.insert(users).values({ authId: req.userId, onboardingCompleted: 1 });
  } else {
    await db
      .update(users)
      .set({ onboardingCompleted: 1, updatedAt: new Date().toISOString() })
      .where(eq(users.authId, req.userId));
  }

  await updateUserUsage({ userId: req.userId, loginDelta: 1, timestamp: new Date().toISOString() });
  res.json({ success: true });
});

userRoutes.get('/api/user/storage-stats', async (req, res) => {
  const db = getDb();

  const [stats] = await db
    .select({ storageUsed: userUsageStats.storageUsed })
    .from(userUsageStats)
    .where(eq(userUsageStats.userId, req.userId))
    .limit(1);

  const used = stats?.storageUsed || 0;
  const breakdown = await db
    .select({
      ext: files.extension,
      size: sql<number>`SUM(${files.sizeBytes})::int`,
    })
    .from(files)
    .where(eq(files.userId, req.userId))
    .groupBy(files.extension)
    .orderBy(sql`SUM(${files.sizeBytes}) DESC`);

  res.json({
    used,
    allocated: null,
    breakdown,
  });
});

  userRoutes.post('/api/user/avatar', avatarUpload.single('avatar'), async (req, res) => {
    if (getActiveAuthProviderName() !== 'better-auth') {
      res.status(400).json({ error: 'Profile picture upload is available with Better Auth accounts.' });
      return;
    }

    if (!req.file?.buffer) {
      res.status(400).json({ error: 'Please select an image file to upload.' });
      return;
    }

    let processed: { buffer: Buffer; contentType: string; extension: string };
    try {
      processed = await processAvatarImage(req.file.buffer);
    } catch {
      res.status(400).json({
        error: 'Invalid or corrupted image file. Please upload a valid JPEG, PNG, WebP, GIF, or AVIF image.',
      });
      return;
    }

    const db = getDb();
    const [current] = await db
      .select({ image: baUser.image })
      .from(baUser)
      .where(eq(baUser.id, req.userId))
      .limit(1);

    if (!current) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const safeUserHash = crypto.createHash('sha256').update(req.userId).digest('hex').slice(0, 16);
    const key = `${AVATAR_STORAGE_PREFIX}${safeUserHash}-${Date.now()}.${processed.extension}`;
    await fallbackStorage.upload(key, processed.buffer, processed.contentType);
    const avatarUrl = `/api/public/storage/${key}`;

    await db
      .update(baUser)
      .set({ image: avatarUrl, updatedAt: new Date() })
      .where(eq(baUser.id, req.userId));

    const oldKey = extractManagedAvatarKey(current.image);
    if (oldKey && oldKey !== key) {
      await fallbackStorage.delete(oldKey).catch(() => {
        // Non-fatal cleanup failure
      });
    }

    await writeAuditLog({
      userId: req.userId,
      action: 'avatar_updated',
      resourceType: 'user',
      resourceId: req.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: {
        originalBytes: req.file.buffer.length,
        compressedBytes: processed.buffer.length,
      },
    });

    res.json({
      success: true,
      avatarUrl,
      originalBytes: req.file.buffer.length,
      compressedBytes: processed.buffer.length,
    });
  });

  userRoutes.delete('/api/user/avatar', async (req, res) => {
    if (getActiveAuthProviderName() !== 'better-auth') {
      res.status(400).json({ error: 'Profile picture removal is available with Better Auth accounts.' });
      return;
    }

    const db = getDb();
    const [current] = await db
      .select({ image: baUser.image })
      .from(baUser)
      .where(eq(baUser.id, req.userId))
      .limit(1);

    if (!current) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const oldKey = extractManagedAvatarKey(current.image);
    if (oldKey) {
      await fallbackStorage.delete(oldKey).catch(() => {
        // Non-fatal cleanup failure
      });
    }

    await db
      .update(baUser)
      .set({ image: null, updatedAt: new Date() })
      .where(eq(baUser.id, req.userId));

    await writeAuditLog({
      userId: req.userId,
      action: 'avatar_removed',
      resourceType: 'user',
      resourceId: req.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    res.json({ success: true, avatarUrl: null });
  });

  return userRoutes;
}
