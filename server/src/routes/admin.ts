import { Router } from 'express';
import type { StorageAdapter } from '../storage/adapter.js';
import type { StorageResolverFn } from './files.js';
import { getDb } from '../db/runtime.js';
import { users, abuseFlags, auditLogs, userUsageStats, academicSessions, siteSettings, files, works, subjects, recycleBin, dailyUsageHistory, announcements } from '../db/schema.js';
import { writeAuditLog } from '../services/audit.service.js';
import { eq, sql, count, sum, desc } from 'drizzle-orm';
import { getAuthProvider } from '../auth/resolver.js';
import sharp from 'sharp';
import { ogImageUpload } from '../middlewares/upload.js';
import { deleteFileFromStorage } from '../services/upload.service.js';

async function isAdminUser(userId: string): Promise<boolean> {
  const provider = await getAuthProvider();
  return provider.isAdmin(userId);
}

export function createAdminRoutes(resolveStorage: StorageResolverFn, fallbackStorage: StorageAdapter) {
  const router = Router();

  // Middleware to enforce admin access
  router.use('/api/admin', async (req, res, next) => {
    const isAdmin = await isAdminUser(req.userId);
    if (!isAdmin) {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    next();
  });

  // Summary stats
  router.get('/api/admin/summary', async (req, res) => {
    const db = getDb();

    const [userCount] = await db.select({ count: count() }).from(users);
    const [flagCount] = await db.select({ count: count() }).from(abuseFlags).where(eq(abuseFlags.resolved, 0));
    const [logCount] = await db.select({ count: count() }).from(auditLogs);

    // Auto-heal usage stats to fix any existing desyncs
    const allUsers = await db.select({ id: users.authId }).from(users);
    for (const u of allUsers) {
      const [fileStats] = await db
        .select({
          totalSize: sql<number>`COALESCE(SUM(${files.sizeBytes}), 0)`,
          count: sql<number>`COUNT(${files.id})`
        })
        .from(files)
        .where(eq(files.userId, u.id));
        
      await db
        .update(userUsageStats)
        .set({
          storageUsed: Number(fileStats.totalSize),
          fileCount: Number(fileStats.count)
        })
        .where(eq(userUsageStats.userId, u.id));
    }
    const [usage] = await db
      .select({
        storage_used: sum(userUsageStats.storageUsed),
        total_uploads: sum(userUsageStats.totalUploads),
        total_downloads: sum(userUsageStats.totalDownloads),
      })
      .from(userUsageStats);

    const [lifetime] = await db
      .select({
        total_users_ever: sql<number>`COUNT(DISTINCT ${dailyUsageHistory.userId})`,
        lifetime_uploads: sum(dailyUsageHistory.uploads),
        lifetime_downloads: sum(dailyUsageHistory.downloads),
      })
      .from(dailyUsageHistory);

    res.json({
      users: userCount?.count ?? 0,
      openFlags: flagCount?.count ?? 0,
      auditLogCount: logCount?.count ?? 0,
      storageUsed: Number(usage?.storage_used ?? 0),
      totalUploads: Number(usage?.total_uploads ?? 0),
      totalDownloads: Number(usage?.total_downloads ?? 0),
      lifetimeUsers: Number(lifetime?.total_users_ever ?? 0),
      lifetimeUploads: Number(lifetime?.lifetime_uploads ?? 0),
      lifetimeDownloads: Number(lifetime?.lifetime_downloads ?? 0),
    });
  });

  // List all users with usage stats
  router.get('/api/admin/users', async (req, res) => {
    const db = getDb();
    const result = await db
      .select({
        id: users.id,
        user_id: users.authId,
        // Retained for backwards compatibility with legacy consumers
        clerk_id: users.authId,
        onboarding_completed: users.onboardingCompleted,
        uploads_suspended: users.uploadsSuspended,
        created_at: users.createdAt,
        updated_at: users.updatedAt,
        storage_used: sql<number>`COALESCE(${userUsageStats.storageUsed}, 0)`,
        file_count: sql<number>`COALESCE(${userUsageStats.fileCount}, 0)`,
        total_uploads: sql<number>`COALESCE(${userUsageStats.totalUploads}, 0)`,
        total_downloads: sql<number>`COALESCE(${userUsageStats.totalDownloads}, 0)`,
        last_upload_at: userUsageStats.lastUploadAt,
        last_login_at: userUsageStats.lastLoginAt,
        session_count: sql<number>`(SELECT COUNT(*) FROM academic_sessions WHERE user_id = ${users.authId})`,
        open_flags: sql<number>`(SELECT COUNT(*) FROM abuse_flags WHERE user_id = ${users.authId} AND resolved = 0)`,
        allowed_extensions: users.allowedExtensions,
      })
      .from(users)
      .leftJoin(userUsageStats, eq(userUsageStats.userId, users.authId))
      .orderBy(sql`${users.createdAt} DESC`);

    const authIds = result.map((r) => r.user_id).filter(Boolean);
    let profileById = new Map<string, { displayName?: string; username?: string; avatarUrl?: string }>();
    try {
      const provider = await getAuthProvider();
      const profiles = await provider.getUsersByIds(authIds);
      for (const p of profiles) {
        profileById.set(p.id, {
          displayName: p.displayName || p.displayUsername || p.username,
          username: p.displayUsername || p.username,
          avatarUrl: p.avatarUrl,
        });
      }
    } catch {
      // Non-fatal: still return core usage rows if auth lookup fails
    }

    const enriched = result.map((row) => {
      const profile = profileById.get(row.user_id);
      return {
        ...row,
        display_name: profile?.displayName || null,
        username: profile?.username || null,
        avatar_url: profile?.avatarUrl || null,
      };
    });

    res.json({ users: enriched });
  });

  // Audit logs
  router.get('/api/admin/audit-logs', async (req, res) => {
    const db = getDb();
    const logs = await db
      .select()
      .from(auditLogs)
      .orderBy(sql`${auditLogs.createdAt} DESC`)
      .limit(50);

    res.json({ logs });
  });

  // Abuse flags
  router.get('/api/admin/abuse-flags', async (req, res) => {
    const db = getDb();
    const flags = await db
      .select()
      .from(abuseFlags)
      .orderBy(sql`${abuseFlags.createdAt} DESC`)
      .limit(50);

    res.json({ flags });
  });

  // Resolve a flag
  router.post('/api/admin/flags/:id/resolve', async (req, res) => {
    const db = getDb();
    const [flag] = await db
      .select()
      .from(abuseFlags)
      .where(eq(abuseFlags.id, Number(req.params.id)))
      .limit(1);

    if (!flag) {
      res.status(404).json({ error: 'Flag not found' });
      return;
    }

    await db
      .update(abuseFlags)
      .set({
        resolved: 1,
        resolvedBy: req.userId,
        notes: req.body?.notes ?? flag.notes,
      })
      .where(eq(abuseFlags.id, Number(req.params.id)));

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_resolved_flag',
      resourceType: 'abuse_flag',
      resourceId: req.params.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { flagId: req.params.id },
    });

    res.json({ success: true });
  });

  // Suspend uploads for a user
  router.post('/api/admin/users/:userId/suspend-uploads', async (req, res) => {
    const db = getDb();
    const userId = req.params.userId;
    const notes = req.body?.notes ?? 'Uploads suspended by admin';

    await db
      .update(users)
      .set({
        uploadsSuspended: 1,
        suspensionReason: notes,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.authId, userId));

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_suspended_uploads',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { notes },
    });

    res.json({ success: true, userId, action: 'uploads_suspended' });
  });

  // Restore a user (unsuspend uploads)
  router.post('/api/admin/users/:userId/restore', async (req, res) => {
    const db = getDb();
    const userId = req.params.userId;
    const notes = req.body?.notes ?? 'Account restored by admin';

    await db
      .update(users)
      .set({
        uploadsSuspended: 0,
        suspensionReason: null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.authId, userId));

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_restored_user',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { notes },
    });

    res.json({ success: true, userId, action: 'account_restored' });
  });

  // Manage user-specific file extensions
  router.post('/api/admin/users/:userId/extensions', async (req, res) => {
    const db = getDb();
    const userId = req.params.userId;
    const extensions = req.body.extensions || null;

    await db
      .update(users)
      .set({
        allowedExtensions: extensions,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.authId, userId));

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_updated_user_extensions',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { extensions },
    });

    res.json({ success: true, userId, action: 'extensions_updated' });
  });

  // Hard delete a user
  router.delete('/api/admin/users/:userId/hard-delete', async (req, res) => {
    const db = getDb();
    const userId = req.params.userId;

    // 1. Fetch all files for physical deletion
    const userFiles = await db
      .select({ storageKey: files.storageKey, gdriveFileId: files.gdriveFileId })
      .from(files)
      .where(eq(files.userId, userId));
    for (const f of userFiles) {
      if (f.storageKey || f.gdriveFileId) {
        try {
          const storage = await resolveStorage(userId);
          await deleteFileFromStorage(storage, f);
        } catch (e) {
          console.error(`Failed to physically delete file ${f.storageKey}:`, e);
        }
      }
    }

    // 2. Wipe everything from DB in a transaction
    await db.transaction(async (tx: any) => {
      await tx.delete(recycleBin).where(eq(recycleBin.userId, userId));
      await tx.delete(files).where(eq(files.userId, userId));
      await tx.delete(works).where(eq(works.userId, userId));
      await tx.delete(subjects).where(eq(subjects.userId, userId));
      await tx.delete(academicSessions).where(eq(academicSessions.userId, userId));
      await tx.delete(userUsageStats).where(eq(userUsageStats.userId, userId));
      await tx.delete(abuseFlags).where(eq(abuseFlags.userId, userId));
      await tx.delete(auditLogs).where(eq(auditLogs.userId, userId));
      await tx.delete(users).where(eq(users.authId, userId));
    });

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_hard_deleted_user',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: {},
    });

    res.json({ success: true, userId, action: 'hard_deleted' });
  });

  // Storage health and stats
  router.get('/api/admin/storage', async (req, res) => {
    const db = getDb();
    
    // DB-level stats
    const [usage] = await db
      .select({
        total_files: sum(userUsageStats.fileCount),
        storage_used: sum(userUsageStats.storageUsed),
      })
      .from(userUsageStats);

    const stats = {
      totalFiles: Number(usage?.total_files ?? 0),
      storageUsed: Number(usage?.storage_used ?? 0),
      driver: process.env.STORAGE_DRIVER || 'mock',
    };

    res.json({ stats });
  });

  // Global Config Management (File Types)
  router.get('/api/admin/config', async (req, res) => {
    const db = getDb();
    const settings = await db.select().from(siteSettings).where(sql`${siteSettings.key} LIKE 'config.%'`);
    const config: Record<string, string> = {};
    for (const s of settings) {
      config[s.key.replace('config.', '')] = s.value;
    }
    res.json({ config });
  });

  router.post('/api/admin/config', async (req, res) => {
    const db = getDb();
    const data = req.body as Record<string, string>;
    
    await db.transaction(async (tx: any) => {
      for (const [key, value] of Object.entries(data)) {
        if (!key || typeof value !== 'string') continue;
        const fullKey = `config.${key}`;
        
        const [existing] = await tx.select().from(siteSettings).where(eq(siteSettings.key, fullKey)).limit(1);
        if (existing) {
          await tx.update(siteSettings).set({ value, updatedAt: new Date().toISOString() }).where(eq(siteSettings.key, fullKey));
        } else {
          await tx.insert(siteSettings).values({ key: fullKey, value, updatedAt: new Date().toISOString() });
        }
      }
    });

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_updated_config',
      resourceType: 'site_settings',
      resourceId: 'config',
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    res.json({ success: true });
  });

  // SEO Settings Management
  router.get('/api/admin/seo', async (req, res) => {
    const db = getDb();
    const settings = await db.select().from(siteSettings).where(sql`${siteSettings.key} LIKE 'seo.%'`);
    const seo: Record<string, string> = {};
    for (const s of settings) {
      seo[s.key.replace('seo.', '')] = s.value;
    }
    res.json({ seo });
  });

  router.post('/api/admin/seo', async (req, res) => {
    const db = getDb();
    const data = req.body as Record<string, string>;
    
    await db.transaction(async (tx: any) => {
      for (const [key, value] of Object.entries(data)) {
        if (!key || typeof value !== 'string') continue;
        const fullKey = `seo.${key}`;
        
        // Upsert setting
        const [existing] = await tx.select().from(siteSettings).where(eq(siteSettings.key, fullKey)).limit(1);
        if (existing) {
          await tx.update(siteSettings).set({ value, updatedAt: new Date().toISOString() }).where(eq(siteSettings.key, fullKey));
        } else {
          await tx.insert(siteSettings).values({ key: fullKey, value, updatedAt: new Date().toISOString() });
        }
      }
    });

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_updated_seo',
      resourceType: 'site_settings',
      resourceId: 'seo',
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    res.json({ success: true });
  });

  // OG Image Upload
  router.post('/api/admin/seo/og-image', ogImageUpload.single('image'), async (req, res) => {
    let ogImageUrl = '';
    
    if (req.file) {
      const data = req.file.buffer;
      
      // Process with sharp — convert ANY image format to optimized WebP
      let processedData: Buffer;
      let mimetype: string;
      let extension: string;

      try {
        processedData = await sharp(data)
          .resize(1200, 630, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        
        mimetype = 'image/jpeg';
        extension = 'jpg';
        console.log(`Sharp: compressed OG image from ${data.length} to ${processedData.length} bytes (${Math.round((1 - processedData.length / data.length) * 100)}% reduction)`);
      } catch (err: any) {
        console.error('Sharp processing failed:', err?.message || err);
        res.status(400).json({ success: false, error: 'Image processing failed: ' + (err?.message || 'Unknown error') });
        return;
      }
      
      if (fallbackStorage) {
        const db = getDb();
        const fullKey = 'seo.image';

        // Delete the OLD OG image from storage before uploading the new one
        try {
          const [existing] = await db.select().from(siteSettings).where(eq(siteSettings.key, fullKey)).limit(1);
          if (existing?.value) {
            // Extract the storage key from the URL: "/api/public/storage/public/seo/og-image-xxx.webp" -> "public/seo/og-image-xxx.webp"
            const oldKey = existing.value.replace('/api/public/storage/', '');
            if (oldKey && oldKey.startsWith('public/seo/')) {
              await fallbackStorage.delete(oldKey);
              console.log(`Deleted old OG image: ${oldKey}`);
            }
          }
        } catch (delErr: any) {
          console.warn('Failed to delete old OG image (non-fatal):', delErr?.message || delErr);
        }

        // Upload the new image
        const key = `public/seo/og-image-${Date.now()}.${extension}`;
        await fallbackStorage.upload(key, processedData, mimetype);
        ogImageUrl = `/api/public/storage/${key}`;
        
        // Upsert the setting
        const [existingRow] = await db.select().from(siteSettings).where(eq(siteSettings.key, fullKey)).limit(1);
        if (existingRow) {
          await db.update(siteSettings).set({ value: ogImageUrl, updatedAt: new Date().toISOString() }).where(eq(siteSettings.key, fullKey));
        } else {
          await db.insert(siteSettings).values({ key: fullKey, value: ogImageUrl, updatedAt: new Date().toISOString() });
        }
      }
    }
    
    res.json({ success: true, url: ogImageUrl });
  });

  // Announcements CRUD
  const ALLOWED_ANNOUNCEMENT_TYPES = new Set([
    'info',
    'update',
    'success',
    'warning',
    'maintenance',
    'critical',
  ]);

  function sanitizeAnnouncementUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('/')) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
      return null;
    } catch {
      return null;
    }
  }

  router.get('/api/admin/announcements', async (req, res) => {
    const db = getDb();
    const list = await db.select().from(announcements).orderBy(desc(announcements.createdAt));
    res.json({ announcements: list });
  });

  router.post('/api/admin/announcements', async (req, res) => {
    const db = getDb();
    const body = req.body as any;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const type = typeof body.type === 'string' && ALLOWED_ANNOUNCEMENT_TYPES.has(body.type)
      ? body.type
      : 'info';

    if (!title || !message) {
      res.status(400).json({ error: 'Title and message are required.' });
      return;
    }
    if (body.url && !sanitizeAnnouncementUrl(body.url)) {
      res.status(400).json({ error: 'Action URL must start with https://, http://, or /.' });
      return;
    }

    const [record] = await db.insert(announcements).values({
      title,
      message,
      url: sanitizeAnnouncementUrl(body.url),
      urlLabel: typeof body.urlLabel === 'string' && body.urlLabel.trim() ? body.urlLabel.trim() : null,
      type,
      isActive: body.isActive !== undefined ? (body.isActive ? 1 : 0) : 1,
      startsAt: body.startsAt || null,
      expiresAt: body.expiresAt || null,
      createdBy: req.userId,
    }).returning();
    
    await writeAuditLog({
      userId: req.userId,
      action: 'admin_created_announcement',
      resourceType: 'announcement',
      resourceId: record.id.toString(),
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    res.json({ success: true, announcement: record });
  });

  router.put('/api/admin/announcements/:id', async (req, res) => {
    const { id } = req.params;
    const body = req.body as any;
    const db = getDb();
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const type = typeof body.type === 'string' && ALLOWED_ANNOUNCEMENT_TYPES.has(body.type)
      ? body.type
      : 'info';

    if (!title || !message) {
      res.status(400).json({ error: 'Title and message are required.' });
      return;
    }
    if (body.url && !sanitizeAnnouncementUrl(body.url)) {
      res.status(400).json({ error: 'Action URL must start with https://, http://, or /.' });
      return;
    }

    const [record] = await db.update(announcements).set({
      title,
      message,
      url: sanitizeAnnouncementUrl(body.url),
      urlLabel: typeof body.urlLabel === 'string' && body.urlLabel.trim() ? body.urlLabel.trim() : null,
      type,
      isActive: body.isActive ? 1 : 0,
      startsAt: body.startsAt || null,
      expiresAt: body.expiresAt || null,
      updatedAt: new Date().toISOString()
    }).where(eq(announcements.id, parseInt(id))).returning();

    if (!record) {
      res.status(404).json({ error: 'Announcement not found.' });
      return;
    }

    await writeAuditLog({
      userId: req.userId,
      action: 'admin_updated_announcement',
      resourceType: 'announcement',
      resourceId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    res.json({ success: true, announcement: record });
  });

  router.delete('/api/admin/announcements/:id', async (req, res) => {
    const { id } = req.params;
    const db = getDb();
    await db.delete(announcements).where(eq(announcements.id, parseInt(id)));
    
    await writeAuditLog({
      userId: req.userId,
      action: 'admin_deleted_announcement',
      resourceType: 'announcement',
      resourceId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    res.json({ success: true });
  });

  return router;
}
