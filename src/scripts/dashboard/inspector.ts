import videojs from 'video.js';
import 'video.js/dist/video-js.css';
import { api, downloadBlob, formatRelativeTime, formatSize, showToast } from '../api';
import {
  DOC_EXTS,
  EXT_COLORS,
  IMAGE_EXTS,
  LANG_MAP,
  TEXT_EXTS,
  VIDEO_EXTS,
  escapeHtml,
  getExt,
  getFileIconClass,
  isRunnableExt,
  type FileItem,
  type SessionItem,
  type StorageStats,
} from './types';

export interface InspectorCallbacks {
  onSelectRecentFile: (file: FileItem) => void;
  onDeleteCourseworkFile: (file: FileItem) => Promise<void>;
  onSaveSharedFile: (sharedFile: { id: number; filename: string; blob?: Blob }, oneTapDirect?: boolean) => void;
  onSendFileToPeers: (file: FileItem) => void;
  onCollapseChange?: (collapsed: boolean) => void;
  onPreviewVisibilityChange?: (active: boolean) => void;
}

export class InspectorController {
  private col3 = document.getElementById('miller-col-3')!;
  private col3Backdrop = document.getElementById('col3-backdrop')!;
  private col3Handle = document.getElementById('col3-sheet-handle');
  private overviewView = document.getElementById('inspector-overview')!;
  private previewView = document.getElementById('inspector-preview')!;
  private pathEl = document.getElementById('inspector-path')!;
  private filenameEl = document.getElementById('inspector-filename')!;
  private metaEl = document.getElementById('inspector-meta')!;
  private iconEl = document.getElementById('inspector-file-icon')!;

  private btnFullscreen = document.getElementById('inspector-fullscreen') as HTMLButtonElement;
  private btnDownload = document.getElementById('inspector-download') as HTMLButtonElement;
  private btnDelete = document.getElementById('inspector-delete') as HTMLButtonElement;
  private btnSendPeersTop = document.getElementById('inspector-send-peers-top') as HTMLButtonElement;
  private btnSaveShared = document.getElementById('inspector-save-shared') as HTMLButtonElement;
  private btnCloseFile = document.getElementById('inspector-close-file') as HTMLButtonElement;
  private btnCollapse = document.getElementById('inspector-collapse') as HTMLButtonElement;
  private btnMobileClose = document.getElementById('inspector-mobile-close') as HTMLButtonElement;

  private barDownload = document.getElementById('inspector-bar-download') as HTMLButtonElement;
  private barSendPeers = document.getElementById('inspector-bar-send-peers') as HTMLButtonElement;
  private barSaveShared = document.getElementById('inspector-bar-save-shared') as HTMLButtonElement;
  private barDelete = document.getElementById('inspector-bar-delete') as HTMLButtonElement;

  private defaultContent = document.getElementById('inspector-default-content')!;
  private zoomContainer = document.getElementById('inspector-zoom-container') as any;
  private zoomSlot = document.getElementById('inspector-zoom-slot-content')!;
  private notebookContainer = document.getElementById('inspector-notebook-container')!;
  private codeRunnerContainer = document.getElementById('inspector-code-runner-container');
  private documentContainer = document.getElementById('inspector-document-container')!;
  private videoContainer = document.getElementById('inspector-video-container')!;

  private currentObjectUrl: string | null = null;
  private currentVideoPlayer: any = null;
  private isFullscreen = false;
  private isCollapsed = false;

  private activeMode: 'overview' | 'coursework' | 'shared' = 'overview';
  private activeFile: FileItem | null = null;
  private activeShared: { id: number; filename: string; blob?: Blob } | null = null;
  private activePreviewSeq = 0;

  private callbacks: InspectorCallbacks;

  constructor(callbacks: InspectorCallbacks) {
    this.callbacks = callbacks;
    this.isCollapsed = localStorage.getItem('labrepo_inspector_collapsed') === '1';
    this.applyCollapseState();
    this.bindEvents();
  }

  private bindEvents() {
    this.btnFullscreen?.addEventListener('click', () => {
      this.setFullscreen(!this.isFullscreen);
    });

    this.btnCloseFile?.addEventListener('click', () => {
      this.showOverviewOnly();
    });

    this.btnMobileClose?.addEventListener('click', () => {
      this.closeMobileSheet();
    });

    this.col3Backdrop?.addEventListener('click', () => {
      this.closeMobileSheet();
    });

    // Swipe-down to dismiss mobile Inspector bottom sheet
    if (this.col3Handle) {
      let startY = 0;
      let deltaY = 0;
      this.col3Handle.addEventListener('touchstart', (e) => {
        startY = e.touches[0].clientY;
        deltaY = 0;
      }, { passive: true });
      this.col3Handle.addEventListener('touchmove', (e) => {
        deltaY = Math.max(0, e.touches[0].clientY - startY);
        if (deltaY > 0) {
          this.col3.style.transform = `translateY(${deltaY}px)`;
        }
      }, { passive: true });
      this.col3Handle.addEventListener('touchend', () => {
        this.col3.style.transform = '';
        if (deltaY > 70) this.closeMobileSheet();
      });
    }

    this.btnCollapse?.addEventListener('click', () => {
      this.setCollapsed(!this.isCollapsed);
    });

    const handleDownload = async () => {
      const orig = this.btnDownload.innerHTML;
      this.btnDownload.disabled = true;
      if (this.barDownload) this.barDownload.disabled = true;
      this.btnDownload.innerHTML = `<span class="spinner-inline"></span>`;
      try {
        if (this.activeMode === 'coursework' && this.activeFile) {
          const blob = await api.downloadFile(this.activeFile.id);
          downloadBlob(blob, this.activeFile.filename);
        } else if (this.activeMode === 'shared' && this.activeShared) {
          const blob = this.activeShared.blob || (await api.downloadShare(this.activeShared.id));
          downloadBlob(blob, this.activeShared.filename);
        }
      } catch (err: any) {
        showToast(err.message || 'Download failed', 'error');
      } finally {
        this.btnDownload.innerHTML = orig;
        this.btnDownload.disabled = false;
        if (this.barDownload) this.barDownload.disabled = false;
      }
    };

    this.btnDownload?.addEventListener('click', handleDownload);
    this.barDownload?.addEventListener('click', handleDownload);

    const handleDelete = async () => {
      if (this.activeMode === 'coursework' && this.activeFile) {
        await this.callbacks.onDeleteCourseworkFile(this.activeFile);
      }
    };

    this.btnDelete?.addEventListener('click', handleDelete);
    this.barDelete?.addEventListener('click', handleDelete);

    const handleSendPeers = () => {
      if (this.activeMode === 'coursework' && this.activeFile) {
        this.callbacks.onSendFileToPeers(this.activeFile);
      }
    };

    this.btnSendPeersTop?.addEventListener('click', handleSendPeers);
    this.barSendPeers?.addEventListener('click', handleSendPeers);

    const handleSaveShared = () => {
      if (this.activeMode === 'shared' && this.activeShared) {
        this.callbacks.onSaveSharedFile(this.activeShared, false);
      }
    };

    this.btnSaveShared?.addEventListener('click', handleSaveShared);
    this.barSaveShared?.addEventListener('click', handleSaveShared);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isFullscreen) {
        this.setFullscreen(false);
      }
    });

    window.addEventListener('close-code-runner', () => {
      this.codeRunnerContainer?.classList.add('hidden');
      this.defaultContent.classList.remove('hidden');
    });
  }

  public closeMobileSheet() {
    this.col3.classList.remove('mobile-open');
    this.col3Backdrop?.classList.remove('is-open');
    this.setFullscreen(false);
  }

  public setCollapsed(collapsed: boolean) {
    this.isCollapsed = collapsed;
    localStorage.setItem('labrepo_inspector_collapsed', collapsed ? '1' : '0');
    this.applyCollapseState();
    this.callbacks.onCollapseChange?.(collapsed);
  }

  public getCollapsed(): boolean {
    return this.isCollapsed;
  }

  private applyCollapseState() {
    this.col3.classList.toggle('is-collapsed', this.isCollapsed);
    const grid = document.getElementById('miller-grid');
    grid?.classList.toggle('inspector-collapsed', this.isCollapsed);
  }

  public setFullscreen(next: boolean) {
    this.isFullscreen = next;
    this.col3.classList.toggle('is-fullscreen', next);
    document.body.classList.toggle('inspector-fullscreen-open', next);
    const icon = this.btnFullscreen?.querySelector('i');
    if (icon) {
      icon.classList.toggle('bi-arrows-angle-expand', !next);
      icon.classList.toggle('bi-arrows-angle-contract', next);
    }
  }

  public getActiveFileId(): number | null {
    return this.activeMode === 'coursework' && this.activeFile ? this.activeFile.id : null;
  }

  private cleanupMedia() {
    if (this.currentVideoPlayer) {
      try {
        this.currentVideoPlayer.dispose();
      } catch {}
      this.currentVideoPlayer = null;
    }
    if (this.currentObjectUrl) {
      URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = null;
    }
    this.defaultContent.innerHTML = '';
    this.defaultContent.classList.remove('hidden');
    this.zoomContainer?.classList.add('hidden');
    this.zoomSlot.innerHTML = '';
    this.notebookContainer?.classList.add('hidden');
    this.codeRunnerContainer?.classList.add('hidden');
    this.documentContainer?.classList.add('hidden');
    this.videoContainer?.classList.add('hidden');
    this.videoContainer.innerHTML = '';
    window.dispatchEvent(new Event('clear-notebook'));
    window.dispatchEvent(new Event('clear-code'));
    window.dispatchEvent(new Event('clear-document'));
    if (this.zoomContainer?.resetState) this.zoomContainer.resetState();
  }

  public showOverviewOnly() {
    this.activeMode = 'overview';
    this.activeFile = null;
    this.activeShared = null;
    this.cleanupMedia();
    this.closeMobileSheet();
    this.overviewView.style.display = 'flex';
    this.previewView.style.display = 'none';
    this.callbacks.onPreviewVisibilityChange?.(false);
    document.querySelectorAll('.file-row.is-selected').forEach((el) => el.classList.remove('is-selected'));
  }

  public renderOverviewData(
    sessions: SessionItem[],
    stats: StorageStats | null,
    recentFiles: FileItem[]
  ) {
    const totalSessions = sessions.length;
    const totalSubjects = sessions.reduce((acc, s) => acc + (s.subject_count || 0), 0);
    const totalFiles = sessions.reduce((acc, s) => acc + (s.file_count || 0), 0);
    const used = stats?.used || 0;

    const elSessions = document.getElementById('ov-stat-sessions');
    const elSubjects = document.getElementById('ov-stat-subjects');
    const elFiles = document.getElementById('ov-stat-files');
    const elStorage = document.getElementById('ov-stat-storage');
    if (elSessions) elSessions.textContent = String(totalSessions).padStart(2, '0');
    if (elSubjects) elSubjects.textContent = String(totalSubjects).padStart(2, '0');
    if (elFiles) elFiles.textContent = String(totalFiles).padStart(2, '0');
    if (elStorage) elStorage.textContent = formatSize(used);

    // Distribution bar
    const distWrap = document.getElementById('ov-dist-wrap');
    const distBar = document.getElementById('ov-dist-bar');
    const distLegend = document.getElementById('ov-dist-legend');
    const breakdown = [...(stats?.breakdown || [])].sort((a, b) => (b.size || 0) - (a.size || 0));
    const totalBytes = breakdown.reduce((s, i) => s + (i.size || 0), 0);

    if (distWrap && distBar && distLegend) {
      if (breakdown.length === 0 || totalBytes === 0) {
        distWrap.style.display = 'none';
      } else {
        distWrap.style.display = 'block';
        distBar.innerHTML = breakdown
          .filter((i) => i.size > 0)
          .map((item) => {
            const color = EXT_COLORS[item.ext.toLowerCase()] || '#71717a';
            const pct = (item.size / totalBytes) * 100;
            const pctStr = pct < 0.1 ? '<0.1' : pct.toFixed(1);
            return `<span class="dist-seg" style="width:${Math.max(pct, 0.5)}%;background:${color}" title=".${escapeHtml(item.ext)} ${pctStr}%"></span>`;
          })
          .join('');

        distLegend.innerHTML = breakdown
          .filter((i) => i.size > 0)
          .slice(0, 8)
          .map((item) => {
            const color = EXT_COLORS[item.ext.toLowerCase()] || '#71717a';
            const pct = (item.size / totalBytes) * 100;
            const pctStr = pct < 0.1 ? '<0.1' : pct.toFixed(1);
            return `<span class="dist-legend-item"><span class="dist-dot" style="background:${color}"></span>.${escapeHtml(item.ext)} <span class="dist-pct">${pctStr}%</span></span>`;
          })
          .join('');
      }
    }

    // Recent uploads
    const recentEl = document.getElementById('ov-recent-list');
    if (recentEl) {
      if (recentFiles.length === 0) {
        recentEl.innerHTML = `<div class="ov-empty font-mono">No uploads yet. Drop files into a subject to get started.</div>`;
      } else {
        recentEl.innerHTML = recentFiles
          .slice(0, 7)
          .map((f) => {
            const ext = getExt(f.filename, f.extension);
            const icon = getFileIconClass(ext);
            const size = f.sizeBytes ?? f.size_bytes ?? 0;
            const created = f.createdAt ?? f.created_at ?? '';
            const path = [f.session_name, f.subject_name].filter(Boolean).join(' / ');
            return `
              <button type="button" class="ov-recent-row" data-file-id="${f.id}">
                <i class="bi ${icon} ov-recent-icon"></i>
                <div class="ov-recent-info">
                  <div class="ov-recent-name">${escapeHtml(f.filename)}</div>
                  <div class="ov-recent-path font-mono">${escapeHtml(path || 'Coursework')} · ${formatSize(size)}</div>
                </div>
                <span class="ov-recent-time font-mono">${created ? formatRelativeTime(created) : ''}</span>
              </button>
            `;
          })
          .join('');

        recentEl.querySelectorAll('.ov-recent-row').forEach((btn) => {
          btn.addEventListener('click', () => {
            const fid = Number((btn as HTMLElement).dataset.fileId);
            const found = recentFiles.find((r) => r.id === fid);
            if (found) this.callbacks.onSelectRecentFile(found);
          });
        });
      }
    }
  }

  public async inspectCourseworkFile(file: FileItem, pathLabel: string) {
    if (this.isCollapsed) this.setCollapsed(false);
    if (window.innerWidth < 1024) {
      this.col3.classList.add('mobile-open');
      this.col3Backdrop?.classList.add('is-open');
    }

    this.activeMode = 'coursework';
    this.activeFile = file;
    this.activeShared = null;
    this.callbacks.onPreviewVisibilityChange?.(true);
    const seq = ++this.activePreviewSeq;

    const ext = getExt(file.filename, file.extension);
    const size = file.sizeBytes ?? file.size_bytes ?? 0;

    this.overviewView.style.display = 'none';
    this.previewView.style.display = 'flex';
    this.btnDelete.style.display = 'inline-flex';
    this.btnSendPeersTop.style.display = 'inline-flex';
    this.btnSaveShared.style.display = 'none';
    if (this.barDelete) this.barDelete.style.display = 'inline-flex';
    if (this.barSendPeers) this.barSendPeers.style.display = 'inline-flex';
    if (this.barSaveShared) this.barSaveShared.style.display = 'none';

    this.pathEl.textContent = pathLabel;
    this.filenameEl.textContent = file.filename;
    this.metaEl.textContent = `.${ext || 'file'} · ${formatSize(size)}`;
    this.iconEl.className = `bi ${getFileIconClass(ext)}`;

    this.cleanupMedia();
    this.defaultContent.innerHTML = `<div class="inspector-loading"><div class="spinner"></div><span class="font-mono text-caption text-muted">Loading preview...</span></div>`;

    await this.loadPreviewContent(
      ext,
      () => api.downloadFile(file.id),
      () => api.previewFile(file.id),
      seq,
      file.filename,
      size,
      false
    );
  }

  public async openCourseworkCodeRunner(file: FileItem, pathLabel: string) {
    if (this.isCollapsed) this.setCollapsed(false);
    if (window.innerWidth < 1024) {
      this.col3.classList.add('mobile-open');
      this.col3Backdrop?.classList.add('is-open');
    }
    this.setFullscreen(true);

    this.activeMode = 'coursework';
    this.activeFile = file;
    this.activeShared = null;
    this.callbacks.onPreviewVisibilityChange?.(true);
    const seq = ++this.activePreviewSeq;

    const ext = getExt(file.filename, file.extension);
    const size = file.sizeBytes ?? file.size_bytes ?? 0;

    this.overviewView.style.display = 'none';
    this.previewView.style.display = 'flex';
    this.btnDelete.style.display = 'inline-flex';
    this.btnSendPeersTop.style.display = 'inline-flex';
    this.btnSaveShared.style.display = 'none';
    if (this.barDelete) this.barDelete.style.display = 'inline-flex';
    if (this.barSendPeers) this.barSendPeers.style.display = 'inline-flex';
    if (this.barSaveShared) this.barSaveShared.style.display = 'none';

    this.pathEl.textContent = pathLabel;
    this.filenameEl.textContent = file.filename;
    this.metaEl.textContent = `.${ext || 'file'} · ${formatSize(size)}`;
    this.iconEl.className = `bi ${getFileIconClass(ext)}`;

    this.cleanupMedia();
    this.defaultContent.innerHTML = `<div class="inspector-loading"><div class="spinner"></div><span class="font-mono text-caption text-muted">Opening code runner...</span></div>`;

    await this.loadPreviewContent(
      ext,
      () => api.downloadFile(file.id),
      () => api.previewFile(file.id),
      seq,
      file.filename,
      size,
      isRunnableExt(ext)
    );
  }

  public async inspectSharedFile(
    sharedFile: { id: number; filename: string },
    senderLabel: string
  ) {
    if (this.isCollapsed) this.setCollapsed(false);
    if (window.innerWidth < 1024) {
      this.col3.classList.add('mobile-open');
      this.col3Backdrop?.classList.add('is-open');
    }

    this.activeMode = 'shared';
    this.activeFile = null;
    this.activeShared = { id: sharedFile.id, filename: sharedFile.filename };
    this.callbacks.onPreviewVisibilityChange?.(true);
    const seq = ++this.activePreviewSeq;

    const ext = getExt(sharedFile.filename);
    this.overviewView.style.display = 'none';
    this.previewView.style.display = 'flex';
    this.btnDelete.style.display = 'none';
    this.btnSendPeersTop.style.display = 'none';
    this.btnSaveShared.style.display = 'inline-flex';
    if (this.barDelete) this.barDelete.style.display = 'none';
    if (this.barSendPeers) this.barSendPeers.style.display = 'none';
    if (this.barSaveShared) this.barSaveShared.style.display = 'inline-flex';

    this.pathEl.textContent = `PEERS / ${senderLabel}`;
    this.filenameEl.textContent = sharedFile.filename;
    this.metaEl.textContent = `.${ext || 'file'} · Shared`;
    this.iconEl.className = `bi ${getFileIconClass(ext)}`;

    this.cleanupMedia();
    this.defaultContent.innerHTML = `<div class="inspector-loading"><div class="spinner"></div><span class="font-mono text-caption text-muted">Decrypting & loading shared file...</span></div>`;

    let cachedBlob: Blob | null = null;
    const fetchBlob = async () => {
      if (!cachedBlob) {
        cachedBlob = await api.downloadShare(sharedFile.id);
        if (this.activeShared && this.activeShared.id === sharedFile.id) {
          this.activeShared.blob = cachedBlob;
        }
      }
      return cachedBlob;
    };

    const fetchText = async () => {
      const blob = await fetchBlob();
      const content = await blob.text();
      return { content, file: { size_bytes: blob.size } };
    };

    await this.loadPreviewContent(ext, fetchBlob, fetchText, seq, sharedFile.filename, 0);
  }

  private async loadPreviewContent(
    ext: string,
    getBlob: () => Promise<Blob>,
    getTextPreview: () => Promise<{
      content: string;
      file?: { id?: number; work_id?: number; content_type?: string; size_bytes?: number };
    }>,
    seq: number,
    filename: string,
    knownSize: number,
    autoOpenRunner = false
  ) {
    try {
      if (IMAGE_EXTS.has(ext)) {
        const blob = await getBlob();
        if (seq !== this.activePreviewSeq) return;
        this.metaEl.textContent = `.${ext} · ${formatSize(blob.size || knownSize)}`;
        this.currentObjectUrl = URL.createObjectURL(blob);
        this.defaultContent.classList.add('hidden');
        this.zoomContainer.classList.remove('hidden');
        this.zoomContainer.dataset.enablePan = 'true';
        this.zoomContainer.dataset.enablePinch = 'true';
        this.zoomSlot.innerHTML = `<img src="${this.currentObjectUrl}" alt="${escapeHtml(filename)}" style="max-width:100%;max-height:100%;" />`;
        return;
      }

      if (VIDEO_EXTS.has(ext)) {
        const blob = await getBlob();
        if (seq !== this.activePreviewSeq) return;
        this.metaEl.textContent = `.${ext} · ${formatSize(blob.size || knownSize)}`;
        this.currentObjectUrl = URL.createObjectURL(blob);
        this.defaultContent.classList.add('hidden');
        this.videoContainer.classList.remove('hidden');

        this.videoContainer.innerHTML = `
          <video id="inspector-video-player"
            class="video-js vjs-labrepo-theme vjs-big-play-centered"
            controls preload="auto" style="width:100%;height:100%;">
          </video>
        `;
        const videoEl = document.getElementById('inspector-video-player');
        if (videoEl) {
          const mimeMap: Record<string, string> = {
            mp4: 'video/mp4',
            webm: 'video/webm',
            ogg: 'video/ogg',
            mov: 'video/quicktime',
            mp3: 'audio/mpeg',
            m4a: 'audio/mp4',
            aac: 'audio/aac',
            wav: 'audio/wav',
            flac: 'audio/flac',
            opus: 'audio/opus',
          };
          this.currentVideoPlayer = videojs(videoEl, {
            controls: true,
            fluid: false,
            responsive: true,
            playbackRates: [0.5, 1, 1.25, 1.5, 2],
            sources: [{ src: this.currentObjectUrl, type: mimeMap[ext] || 'video/mp4' }],
          });
        }
        return;
      }

      if (DOC_EXTS.has(ext)) {
        const blob = await getBlob();
        if (seq !== this.activePreviewSeq) return;
        this.metaEl.textContent = `.${ext} · ${formatSize(blob.size || knownSize)}`;
        this.currentObjectUrl = URL.createObjectURL(blob);

        if (ext === 'pdf') {
          const isMobileOrTouchPdf =
            window.matchMedia('(max-width: 768px)').matches ||
            (navigator.maxTouchPoints > 0 && window.matchMedia('(max-width: 1024px)').matches);
          if (isMobileOrTouchPdf) {
            this.defaultContent.classList.add('hidden');
            this.documentContainer.classList.remove('hidden');
            window.dispatchEvent(
              new CustomEvent('preview-document', {
                detail: { objectUrl: this.currentObjectUrl, extension: ext },
              })
            );
          } else {
            this.defaultContent.classList.remove('hidden');
            this.defaultContent.innerHTML = `<iframe src="${this.currentObjectUrl}#view=FitH" title="PDF preview" style="display:block;width:100%;height:100%;border:none;background:#fff;"></iframe>`;
          }
        } else {
          this.defaultContent.classList.add('hidden');
          this.documentContainer.classList.remove('hidden');
          window.dispatchEvent(
            new CustomEvent('preview-document', {
              detail: { objectUrl: this.currentObjectUrl, extension: ext },
            })
          );
        }
        return;
      }

      if (TEXT_EXTS.has(ext)) {
        const result = await getTextPreview();
        if (seq !== this.activePreviewSeq) return;
        const sizeBytes = result.file?.size_bytes || knownSize;
        if (sizeBytes) {
          this.metaEl.textContent = `.${ext} · ${formatSize(sizeBytes)}`;
        }

        if (ext === 'ipynb') {
          this.defaultContent.classList.add('hidden');
          this.notebookContainer.classList.remove('hidden');
          window.dispatchEvent(
            new CustomEvent('preview-notebook', { detail: { content: result.content } })
          );
          return;
        }

        const lang = LANG_MAP[ext] || 'plaintext';
        const escaped = escapeHtml(result.content);
        const runnable = isRunnableExt(ext);
        this.defaultContent.classList.remove('hidden');
        this.defaultContent.innerHTML = `
          <div class="code-preview-shell">
            <div class="code-preview-toolbar">
              <span class="font-mono text-caption text-muted">${escapeHtml(lang.toUpperCase())}</span>
              <div class="flex items-center gap-1">
                <button type="button" class="swiss-mini-btn ${runnable ? 'swiss-mini-btn--run' : ''}" id="inspector-open-runner">
                  <i class="bi bi-play-fill"></i> Edit &amp; Run
                </button>
                <button type="button" class="swiss-mini-btn" id="inspector-copy-code">
                  <i class="bi bi-clipboard"></i> Copy
                </button>
              </div>
            </div>
            <div class="code-preview-scroll">
              <pre class="preview-code"><code class="language-${escapeHtml(lang)}">${escaped}</code></pre>
            </div>
          </div>
        `;

        const launchRunner = () => {
          this.setFullscreen(true);
          this.defaultContent.classList.add('hidden');
          this.codeRunnerContainer?.classList.remove('hidden');
          window.dispatchEvent(
            new CustomEvent('preview-code', {
              detail: {
                fileId: result.file?.id ?? this.activeFile?.id,
                workId:
                  result.file?.work_id ??
                  this.activeFile?.workId ??
                  this.activeFile?.work_id,
                filename,
                extension: ext,
                contentType: result.file?.content_type,
                content: result.content,
                isShared: this.activeMode === 'shared',
              },
            }),
          );
        };

        document.getElementById('inspector-open-runner')?.addEventListener('click', launchRunner);

        document.getElementById('inspector-copy-code')?.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(result.content);
            showToast('Code copied to clipboard', 'success');
          } catch {
            showToast('Failed to copy', 'error');
          }
        });

        const codeEl = this.defaultContent.querySelector('code');
        if (codeEl && (window as any).hljs) {
          (window as any).hljs.highlightElement(codeEl);
          if ((window as any).hljs.lineNumbersBlock) {
            (window as any).hljs.lineNumbersBlock(codeEl);
          }
        }

        if (autoOpenRunner) {
          launchRunner();
        }
        return;
      }

      // Binary / non-previewable file fallback
      this.defaultContent.classList.remove('hidden');
      this.defaultContent.innerHTML = `
        <div class="inspector-empty-preview">
          <i class="bi ${getFileIconClass(ext)} inspector-empty-preview__icon"></i>
          <h4 class="text-body-strong">${escapeHtml(filename)}</h4>
          <p class="font-mono text-caption text-muted">.${escapeHtml(ext || 'bin')} · ${formatSize(knownSize)}</p>
          <p class="text-caption text-muted" style="max-width: 260px;">Inline preview is not available for this binary format. Download the file to inspect it locally.</p>
          <button type="button" class="btn btn--primary btn--sm" id="inspector-fallback-dl">
            <i class="bi bi-download"></i> Download File
          </button>
        </div>
      `;
      document.getElementById('inspector-fallback-dl')?.addEventListener('click', () => {
        this.btnDownload.click();
      });
    } catch (err: any) {
      if (seq !== this.activePreviewSeq) return;
      this.defaultContent.classList.remove('hidden');
      this.defaultContent.innerHTML = `
        <div class="inspector-empty-preview">
          <i class="bi bi-exclamation-triangle text-danger" style="font-size: 1.8rem;"></i>
          <p class="text-caption text-danger">${escapeHtml(err.message || 'Failed to load preview')}</p>
        </div>
      `;
    }
  }
}
