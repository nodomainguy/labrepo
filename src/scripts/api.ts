/**
 * LabRepo — Client-side API helper
 * Handles authenticated requests to the Express backend via the active AuthAdapter
 * (Bearer tokens for Clerk, HTTP-only cookies for Better Auth / Dev).
 */

import { authClient } from '../auth/client';
import { triggerUploadFeedback } from '../components/upload-feedback/uploadFeedbackStore';

const API_BASE = '/api';

/**
 * Make an authenticated API request.
 */
async function request<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (!authClient.isSignedIn()) {
    throw new Error('Not authenticated');
  }

  const authHeaders = await authClient.getAuthHeaders();
  const url = `${API_BASE}${path}`;
  const headers: Record<string, string> = {
    ...authHeaders,
    ...(options.headers as Record<string, string> || {}),
  };

  // Don't set Content-Type for FormData (browser sets boundary automatically)
  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: authClient.getCredentialsMode(),
    signal: options.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const error = new Error(errorData.error || `Request failed: ${response.status}`);
    (error as any).status = response.status;
    (error as any).data = errorData;
    throw error;
  }

  // Handle blob responses (downloads)
  const contentType = response.headers.get('content-type') || '';
  const contentDisposition = response.headers.get('content-disposition') || '';
  
  if (
    contentType.includes('application/zip') || 
    contentType.includes('application/octet-stream') ||
    contentDisposition.includes('attachment')
  ) {
    return response.blob() as any;
  }

  return response.json();
}

interface DirectUploadInitItem {
  uploadId: string;
  uploadUrl: string;
  contentType: string;
  filename: string;
  sizeBytes: number;
}

interface DirectUploadInitResponse {
  mode: 'direct' | 'server';
  batchId?: string;
  uploads?: DirectUploadInitItem[];
}

const DIRECT_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB (multiple of 256 KiB for Google Drive)
const DIRECT_UPLOAD_MAX_RETRIES = 3;
const DIRECT_UPLOAD_CONCURRENCY = 2;

function parseDriveRangeEnd(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader.trim());
  if (!match) return null;
  const end = Number.parseInt(match[1], 10);
  return Number.isFinite(end) && end >= 0 ? end + 1 : null;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendDrivePut(
  url: string,
  body: Blob | null,
  headers: Record<string, string>,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ status: number; rangeHeader: string | null; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.withCredentials = false;
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    const onAbort = () => xhr.abort();
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded, e.total);
      };
    }

    xhr.onload = () => {
      cleanup();
      resolve({
        status: xhr.status,
        rangeHeader: xhr.getResponseHeader('Range'),
        responseText: xhr.responseText || '',
      });
    };
    xhr.onerror = () => {
      cleanup();
      const err: any = new Error('Network error during direct upload');
      err.retryable = true;
      reject(err);
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    xhr.send(body);
  });
}

async function probeDriveUploadedOffset(
  uploadUrl: string,
  totalSize: number,
  signal?: AbortSignal,
): Promise<{ done: boolean; offset: number }> {
  const res = await sendDrivePut(
    uploadUrl,
    null,
    { 'Content-Range': `bytes */${totalSize}` },
    undefined,
    signal,
  );
  if (res.status === 200 || res.status === 201) {
    return { done: true, offset: totalSize };
  }
  if (res.status === 308) {
    return { done: false, offset: parseDriveRangeEnd(res.rangeHeader) ?? 0 };
  }
  if (res.status === 404 || res.status === 410) {
    throw new Error('Upload session expired. Please retry.');
  }
  const err: any = new Error(`Failed to check upload status (${res.status})`);
  err.retryable = res.status === 429 || res.status >= 500;
  throw err;
}

async function directUploadToDrive(
  uploadUrl: string,
  file: File,
  contentType: string,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const total = file.size;

  // Single PUT for empty files and files <= 8 MiB
  if (total <= DIRECT_UPLOAD_CHUNK_SIZE) {
    for (let attempt = 0; attempt <= DIRECT_UPLOAD_MAX_RETRIES; attempt++) {
      try {
        const res = await sendDrivePut(
          uploadUrl,
          total === 0 ? new Blob([]) : file,
          { 'Content-Type': contentType },
          (loaded) => onProgress?.(loaded, total),
          signal,
        );
        if (res.status === 200 || res.status === 201) {
          onProgress?.(total, total);
          return;
        }
        if (res.status === 404 || res.status === 410) {
          throw new Error('Upload session expired. Please retry.');
        }
        if ((res.status === 429 || res.status >= 500) && attempt < DIRECT_UPLOAD_MAX_RETRIES) {
          await sleepMs(Math.min(1000 * 2 ** attempt, 8000));
          const probe = await probeDriveUploadedOffset(uploadUrl, total, signal);
          if (probe.done) {
            onProgress?.(total, total);
            return;
          }
          continue;
        }
        throw new Error(`Google Drive upload failed (${res.status})`);
      } catch (err: any) {
        if (err?.name === 'AbortError' || !err?.retryable || attempt >= DIRECT_UPLOAD_MAX_RETRIES) {
          throw err;
        }
        await sleepMs(Math.min(1000 * 2 ** attempt, 8000));
        try {
          const probe = await probeDriveUploadedOffset(uploadUrl, total, signal);
          if (probe.done) {
            onProgress?.(total, total);
            return;
          }
        } catch (probeErr: any) {
          if (probeErr?.name === 'AbortError' || !probeErr?.retryable) throw probeErr;
        }
      }
    }
    return;
  }

  // Chunked resumable upload for files > 8 MiB
  let offset = 0;
  let retries = 0;

  while (offset < total) {
    const end = Math.min(offset + DIRECT_UPLOAD_CHUNK_SIZE, total) - 1;
    const chunk = file.slice(offset, end + 1);
    const chunkStart = offset;

    try {
      const res = await sendDrivePut(
        uploadUrl,
        chunk,
        {
          'Content-Type': contentType,
          'Content-Range': `bytes ${chunkStart}-${end}/${total}`,
        },
        (loaded) => onProgress?.(Math.min(chunkStart + loaded, total), total),
        signal,
      );

      if (res.status === 200 || res.status === 201) {
        onProgress?.(total, total);
        return;
      }

      if (res.status === 308) {
        const nextOffset = parseDriveRangeEnd(res.rangeHeader);
        offset = nextOffset !== null ? nextOffset : end + 1;
        retries = 0;
        onProgress?.(Math.min(offset, total), total);
        continue;
      }

      if (res.status === 404 || res.status === 410) {
        throw new Error('Upload session expired. Please retry.');
      }

      if ((res.status === 429 || res.status >= 500) && retries < DIRECT_UPLOAD_MAX_RETRIES) {
        retries += 1;
        await sleepMs(Math.min(1000 * 2 ** (retries - 1), 8000));
        const probe = await probeDriveUploadedOffset(uploadUrl, total, signal);
        if (probe.done) {
          onProgress?.(total, total);
          return;
        }
        offset = probe.offset;
        onProgress?.(Math.min(offset, total), total);
        continue;
      }

      throw new Error(`Google Drive upload failed (${res.status})`);
    } catch (err: any) {
      if (err?.name === 'AbortError' || !err?.retryable || retries >= DIRECT_UPLOAD_MAX_RETRIES) {
        throw err;
      }
      retries += 1;
      await sleepMs(Math.min(1000 * 2 ** (retries - 1), 8000));
      try {
        const probe = await probeDriveUploadedOffset(uploadUrl, total, signal);
        if (probe.done) {
          onProgress?.(total, total);
          return;
        }
        offset = probe.offset;
        onProgress?.(Math.min(offset, total), total);
      } catch (probeErr: any) {
        if (probeErr?.name === 'AbortError' || !probeErr?.retryable) throw probeErr;
      }
    }
  }
}

function abortPendingUploads(uploadIds: string[]): Promise<void> {
  return Promise.all(
    uploadIds.map((id) =>
      request(`/uploads/${encodeURIComponent(id)}/abort`, { method: 'POST' }).catch(() => {}),
    ),
  ).then(() => {});
}

function legacyUploadFiles(
  workId: number,
  files: File[],
  onProgress?: (loaded: number, total: number) => void,
): Promise<any> {
  return new Promise<any>(async (resolve, reject) => {
    if (!authClient.isSignedIn()) return reject(new Error('Not authenticated'));
    const authHeaders = await authClient.getAuthHeaders();

    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/works/${workId}/files`);
    xhr.withCredentials = authClient.getCredentialsMode() === 'include';
    for (const [k, v] of Object.entries(authHeaders)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(e.loaded, e.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch { resolve({}); }
      } else {
        try {
          const err = JSON.parse(xhr.responseText);
          reject(new Error(err.error || `Upload failed: ${xhr.status}`));
        } catch { reject(new Error(`Upload failed: ${xhr.status}`)); }
      }
    };

    xhr.onerror = () => reject(new Error('Upload failed: network error'));
    xhr.ontimeout = () => reject(new Error('Upload timed out'));
    xhr.timeout = 7200000;
    xhr.send(formData);
  });
}

// --- API Functions ---

export const api = {
  // User
  getUserStatus: () => request('/user/status'),
  getStorageStats: () => request('/user/storage-stats'),
  uploadAvatar: async (file: File) => {
    const formData = new FormData();
    formData.append('avatar', file);
    return request('/user/avatar', { method: 'POST', body: formData });
  },
  deleteAvatar: () => request('/user/avatar', { method: 'DELETE' }),
  completeOnboarding: () => request('/user/complete-onboarding', { method: 'POST', body: JSON.stringify({}) }),
  getGDriveStatus: () => request('/auth/gdrive/status'),
  connectGDrive: async (opts?: { from?: 'onboarding' | 'dashboard' }) => {
    if (!authClient.isSignedIn()) throw new Error('Not authenticated');
    const path = opts?.from === 'onboarding' ? '/api/auth/gdrive?from=onboarding' : '/api/auth/gdrive';
    window.location.href = await authClient.decorateProtectedUrl(path);
    return new Promise(() => {}); // Prevent immediate UI reset while redirecting
  },
  disconnectGDrive: () => request('/auth/gdrive/disconnect', { method: 'POST' }),

  // Google Drive SQLite Mapping Backup & Restore
  getGDriveBackupStatus: () => request('/backup/gdrive/status'),
  updateGDriveBackupSettings: (frequency: 'manual' | 'daily' | 'weekly' | 'monthly') =>
    request('/backup/gdrive/settings', {
      method: 'PATCH',
      body: JSON.stringify({ frequency }),
    }),
  runGDriveBackup: () =>
    request('/backup/gdrive/run', {
      method: 'POST',
      signal:
        typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(120000)
          : undefined,
    }),
  inspectGDriveBackup: () =>
    request('/backup/gdrive/inspect', {
      signal:
        typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(60000)
          : undefined,
    }),
  restoreGDriveBackup: (options: { importUnmapped?: boolean } = {}) =>
    request('/backup/gdrive/restore', {
      method: 'POST',
      body: JSON.stringify(options),
      signal:
        typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(180000)
          : undefined,
    }),
  dismissGDriveRestorePrompt: () =>
    request('/backup/gdrive/dismiss-prompt', { method: 'POST' }),
  downloadGDriveBackup: async () => {
    const authHeaders = await authClient.getAuthHeaders();
    const res = await fetch(`${API_BASE}/backup/gdrive/download`, {
      headers: authHeaders,
      credentials: authClient.getCredentialsMode(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Download failed: ${res.status}`);
    }
    return res.blob();
  },

  // Sessions
  getSessions: () => request('/sessions'),
  getSession: (id: number) => request(`/sessions/${id}`),
  createSession: (name: string, autoDelete = false, autoDeleteDate?: string) =>
    request('/sessions', {
      method: 'POST',
      body: JSON.stringify({ name, auto_delete: autoDelete, auto_delete_date: autoDeleteDate }),
    }),
  updateSession: (id: number, data: { name?: string; auto_delete?: boolean; auto_delete_date?: string }) =>
    request(`/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteSession: (id: number) => request(`/sessions/${id}`, { method: 'DELETE' }),

  // Subjects
  getSubjects: (sessionId: number) => request(`/sessions/${sessionId}/subjects`),
  getSubject: (id: number) => request(`/subjects/${id}`),
  createSubject: (sessionId: number, name: string) =>
    request(`/sessions/${sessionId}/subjects`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  createSubjectsBatch: (sessionId: number, names: string[]) =>
    request(`/sessions/${sessionId}/subjects/batch`, {
      method: 'POST',
      body: JSON.stringify({ names }),
    }),
  updateSubject: (id: number, name: string) =>
    request(`/subjects/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteSubject: (id: number) => request(`/subjects/${id}`, { method: 'DELETE' }),

  // Works
  getWorks: (subjectId: number) => request(`/subjects/${subjectId}/works`),
  getWork: (id: number) => request(`/works/${id}`),
  createWork: (subjectId: number, title?: string) =>
    request(`/subjects/${subjectId}/works`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  updateWork: (id: number, title: string) =>
    request(`/works/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteWork: (id: number) => request(`/works/${id}`, { method: 'DELETE' }),

  // Files
  getFiles: (workId: number) => request(`/works/${workId}/files`),
  uploadFiles: async (
    workId: number,
    files: FileList | File[],
    onProgress?: (loaded: number, total: number) => void,
    options?: { silentFeedback?: boolean },
  ) => {
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return { files: [], count: 0 };

    const initRes = await request<DirectUploadInitResponse>(`/works/${workId}/files/init`, {
      method: 'POST',
      body: JSON.stringify({
        files: fileArr.map((f) => ({
          filename: f.name,
          sizeBytes: f.size,
          contentType: f.type,
        })),
      }),
    });

    if (initRes.mode !== 'direct' || !initRes.uploads || initRes.uploads.length === 0) {
      const legacyResult = await legacyUploadFiles(workId, fileArr, onProgress);
      if (!options?.silentFeedback) triggerUploadFeedback();
      return legacyResult;
    }

    const uploads = initRes.uploads;
    const totalBytes = fileArr.reduce((sum, f) => sum + f.size, 0);
    const loadedPerFile = new Array<number>(fileArr.length).fill(0);
    const emitProgress = () => {
      if (!onProgress) return;
      const loaded = loadedPerFile.reduce((sum, n) => sum + n, 0);
      onProgress(loaded, totalBytes);
    };

    const controller = new AbortController();
    let nextIndex = 0;
    let firstError: unknown = null;

    const worker = async () => {
      while (true) {
        const idx = nextIndex++;
        if (idx >= uploads.length || firstError) return;
        const target = uploads[idx];
        const file = fileArr[idx];
        try {
          await directUploadToDrive(
            target.uploadUrl,
            file,
            target.contentType || file.type || 'application/octet-stream',
            (loaded) => {
              loadedPerFile[idx] = loaded;
              emitProgress();
            },
            controller.signal,
          );
          loadedPerFile[idx] = file.size;
          emitProgress();
        } catch (err) {
          if (!firstError) {
            firstError = err;
            controller.abort();
          }
          return;
        }
      }
    };

    const isMobileClient =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth < 768);
    const workerCount = Math.min(isMobileClient ? 1 : DIRECT_UPLOAD_CONCURRENCY, uploads.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const allUploadIds = uploads.map((u) => u.uploadId);
    if (firstError) {
      await abortPendingUploads(allUploadIds);
      throw firstError;
    }

    const completeSignal =
      typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(120000)
        : undefined;

    const completeResult = await request('/uploads/complete', {
      method: 'POST',
      body: JSON.stringify({ uploadIds: allUploadIds }),
      signal: completeSignal,
    });
    if (!options?.silentFeedback) triggerUploadFeedback();
    return completeResult;
  },
  downloadFile: async (id: number, onProgress?: (loaded: number, total: number) => void) => {
    const authHeaders = await authClient.getAuthHeaders();
    const url = `${API_BASE}/files/${id}`;
    const response = await fetch(url, {
      headers: authHeaders,
      credentials: authClient.getCredentialsMode(),
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `Download failed: ${response.status}`);
    }
    const total = parseInt(response.headers.get('content-length') || '0', 10);
    
    if (onProgress && response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.length;
          onProgress(loaded, total);
        }
      }
      return new Blob(chunks as BlobPart[], { type: response.headers.get('content-type') || '' });
    }
    return response.blob();
  },
  previewFile: (id: number) => request(`/files/${id}/preview`),
  deleteFile: (id: number) => request(`/files/${id}`, { method: 'DELETE' }),

  // Isolated Code Runner (Piston proxy for compiled languages)
  getCodeRunnerStatus: () => request('/code-runner/status'),
  executeRemoteCode: (payload: {
    language: string;
    code: string;
    stdin?: string;
    filename?: string;
  }) =>
    request('/code-runner/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal:
        typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(25000)
          : undefined,
    }),

  // Downloads (bulk) - uses background job with progress
  downloadWork: (id: number, onProgress?: (p: number, total: number) => void) => downloadWithProgress(`/download/prepare/work/${id}`, onProgress),
  downloadSubject: (id: number, onProgress?: (p: number, total: number) => void) => downloadWithProgress(`/download/prepare/subject/${id}`, onProgress),
  downloadSession: (id: number, onProgress?: (p: number, total: number) => void) => downloadWithProgress(`/download/prepare/session/${id}`, onProgress),
  downloadAll: (onProgress?: (p: number, total: number) => void) => downloadWithProgress('/download/prepare/all', onProgress),

  // Recycle Bin
  getRecycleBin: () => request('/recycle-bin'),
  restoreItem: (id: number) => request(`/recycle-bin/${id}/restore`, { method: 'POST' }),
  permanentDelete: (id: number) => request(`/recycle-bin/${id}`, { method: 'DELETE' }),

  // Admin
  getAdminSummary: () => request('/admin/summary'),
  getAdminUsers: () => request('/admin/users'),
  getAuditLogs: () => request('/admin/audit-logs'),
  getAbuseFlags: (page?: number, limit?: number) => request(`/admin/abuse-flags?page=${page || 1}&limit=${limit || 50}`),
  resolveAbuseFlag: (id: string, resolutionNotes: string) => request(`/admin/flags/${id}/resolve`, { method: 'POST', body: JSON.stringify({ resolutionNotes }) }),
  suspendUserUploads: (userId: string, notes?: string) => request(`/admin/users/${userId}/suspend-uploads`, {
    method: 'POST',
    body: JSON.stringify({ notes }),
  }),
  restoreUserAccount: (userId: string, notes?: string) => request(`/admin/users/${userId}/restore`, {
    method: 'POST',
    body: JSON.stringify({ notes }),
  }),
  hardDeleteUser: (userId: string) => request(`/admin/users/${userId}/hard-delete`, {
    method: 'DELETE',
  }),
  getAdminSEO: () => request('/admin/seo'),
  updateAdminSEO: (data: any) => request('/admin/seo', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  uploadOgImage: (formData: FormData) => request('/admin/seo/og-image', {
    method: 'POST',
    body: formData,
  }),
  getAdminConfig: () => request('/admin/config'),
  updateAdminConfig: (data: any) => request('/admin/config', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateUserExtensions: (userId: string, extensions: string) => request(`/admin/users/${userId}/extensions`, {
    method: 'POST',
    body: JSON.stringify({ extensions }),
  }),

  // Announcements API
  getAdminAnnouncements: () => request('/admin/announcements'),
  createAdminAnnouncement: (data: any) => request('/admin/announcements', { method: 'POST', body: JSON.stringify(data) }),
  updateAdminAnnouncement: (id: string, data: any) => request(`/admin/announcements/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteAdminAnnouncement: (id: string) => request(`/admin/announcements/${id}`, { method: 'DELETE' }),

  // Search
  search: (params: {
    q?: string;
    sort?: string;
    session_id?: number;
    subject_id?: number;
    extension?: string;
    date_from?: string;
    date_to?: string;
  }) => {
    const searchParams = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        searchParams.set(key, String(value));
      }
    });
    return request(`/search?${searchParams.toString()}`);
  },
  getSearchFilters: () => request('/search/filters'),

  // Circles & Shares
  getFriends: () => request('/friends'),
  discoverUsers: (q?: string) => request(`/friends/discover?q=${encodeURIComponent(q || '')}`),
  sendFriendRequest: (targetUserId: string) =>
    request('/friends/request', {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    }),
  updateBio: (bio: string) =>
    request('/friends/bio', {
      method: 'POST',
      body: JSON.stringify({ bio }),
    }),
  acceptFriend: (id: number | string) => request(`/friends/${id}/accept`, { method: 'POST' }),
  deleteFriend: (id: number | string) => request(`/friends/${id}`, { method: 'DELETE' }),
  getUserProfile: (userId: string) => request(`/users/${userId}`),
  getUserPublicKey: (userId: string) => request(`/keys/${userId}`),
  savePublicKey: (publicKey: string) =>
    request('/keys', {
      method: 'POST',
      body: JSON.stringify({ publicKey }),
    }),
  getMessages: (friendId: string) => request(`/messages/${friendId}`),
  sendMessage: (friendId: string, payload: { encryptedContent: string; iv: string; sharedFileId?: number; maxViews?: number }) =>
    request(`/messages/${friendId}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  markMessagesRead: (friendId: string) => request(`/messages/${friendId}/read`, { method: 'PUT' }),
  getShares: () => request('/shares'),
  uploadShare: async (
    friendId: string,
    file: File,
    onProgress?: (loaded: number, total: number) => void,
  ) => {
    const initRes = await request<DirectUploadInitResponse>('/shares/upload/init', {
      method: 'POST',
      body: JSON.stringify({
        friendId,
        filename: file.name,
        sizeBytes: file.size,
        contentType: file.type,
      }),
    });

    if (initRes.mode !== 'direct' || !initRes.uploads || initRes.uploads.length === 0) {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('friendId', friendId);
      const legacyShareResult = await request('/shares/upload', { method: 'POST', body: formData });
      triggerUploadFeedback();
      return legacyShareResult;
    }

    const target = initRes.uploads[0];
    try {
      await directUploadToDrive(
        target.uploadUrl,
        file,
        target.contentType || file.type || 'application/octet-stream',
        onProgress,
      );
    } catch (err) {
      await abortPendingUploads([target.uploadId]);
      throw err;
    }

    const completeSignal =
      typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(120000)
        : undefined;
    const shareResult = await request('/uploads/complete', {
      method: 'POST',
      body: JSON.stringify({ uploadIds: [target.uploadId] }),
      signal: completeSignal,
    });
    triggerUploadFeedback();
    return shareResult;
  },
  shareExistingFile: (fileId: number, friendId: string) =>
    request('/shares/existing', {
      method: 'POST',
      body: JSON.stringify({ fileId, friendId }),
    }),
  downloadShare: async (sharedFileId: number) => {
    if (!authClient.isSignedIn()) throw new Error('Not authenticated');
    const authHeaders = await authClient.getAuthHeaders();
    const res = await fetch(`${API_BASE}/shares/download/${sharedFileId}`, {
      headers: authHeaders,
      credentials: authClient.getCredentialsMode(),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Download failed: ${res.status}`);
    }
    return res.blob();
  },
};

// --- Toast notifications ---
export function showToast(message: string, type: 'success' | 'error' | 'warning' | 'info' = 'info') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const icons: Record<string, string> = {
    success: '<i class="bi bi-check-circle"></i>',
    error: '<i class="bi bi-x-circle"></i>',
    warning: '<i class="bi bi-exclamation-triangle"></i>',
    info: '<i class="bi bi-info-circle"></i>',
  };

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.innerHTML = `<span>${icons[type]}</span><span>${message}</span>`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(20px)';
    toast.style.transition = 'all 300ms ease';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// --- Utility: Download with Progress ---
async function downloadWithProgress(
  preparePath: string,
  onProgress?: (progress: number, total: number) => void
): Promise<Blob> {
  const job = await request<{ jobId: string }>(preparePath, { method: 'POST' });
  const jobId = job.jobId;

  while (true) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const status = await request<{ status: string, progress: number, total: number, error?: string }>(`/download/status/${jobId}`);
    
    if (status.status === 'error') {
      throw new Error(status.error || 'Failed to prepare zip');
    }
    
    if (onProgress) {
      onProgress(status.progress, status.total);
    }

    if (status.status === 'ready') {
      break;
    }
  }

  return request(`/download/file/${jobId}`, {
    // Disable timeout for the actual file transfer since it might take a while
    signal: null as any
  });
}

// --- Utility: Trigger file download from blob ---
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// --- Utility: Format file size ---
export function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0 || isNaN(bytes)) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// --- Utility: Format relative time ---
export function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days}d ago`;
  if (hours > 0) return `${hours}h ago`;
  if (minutes > 0) return `${minutes}m ago`;
  return 'Just now';
}

// Make api globally available in browser contexts (guard against Astro SSR evaluation)
if (typeof window !== 'undefined') {
  (window as any).__labrepo_api = api;
  (window as any).__labrepo_showToast = showToast;
  (window as any).__labrepo_downloadBlob = downloadBlob;
  (window as any).__labrepo_formatSize = formatSize;
  (window as any).__labrepo_formatRelativeTime = formatRelativeTime;
}
