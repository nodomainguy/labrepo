import { api, downloadBlob, formatRelativeTime, formatSize, showToast } from '../api';
import { fuzzyScore } from './fuzzy';
import {
  escapeHtml,
  getExt,
  getFileIconClass,
  type CirclesMessageRecord,
  type FileItem,
  type RecycleBinItem,
} from './types';

export type SearchScope = 'all' | 'coursework' | 'circles' | 'recycle';
export type SearchSort = 'relevance' | 'newest' | 'largest' | 'a-z';

export interface UnifiedSearchEntry {
  uid: string;
  kind: 'file' | 'work' | 'circles-msg' | 'circles-share' | 'recycle';
  title: string;
  subtitle: string;
  copyPath: string;
  ext?: string;
  sizeBytes?: number;
  timestamp?: string;
  score: number;
  sessionId?: number;
  subjectId?: number;
  workId?: number;
  fileId?: number;
  friendId?: string;
  sharedFileId?: number;
  rawFile?: FileItem;
}

export interface SearchOverlayCallbacks {
  getCourseworkIndex: () => { files: FileItem[]; works: any[] };
  getCirclesIndex: () => {
    messages: CirclesMessageRecord[];
    shares: Array<{ id: number; filename: string; senderLabel: string; createdAt: string }>;
  };
  getRecycleBinItems: () => RecycleBinItem[];
  onJumpToFile: (file: FileItem) => Promise<void>;
  onJumpToWork: (work: { id: number; session_id: number; subject_id: number }) => Promise<void>;
  onJumpToCircles: (friendId?: string, sharedFile?: { id: number; filename: string; senderLabel: string }) => void;
  onJumpToRecycleBin: () => void;
}

export class SearchOverlayController {
  private overlay = document.getElementById('search-overlay')!;
  private input = document.getElementById('global-search-input') as HTMLInputElement;
  private resultsEl = document.getElementById('global-search-results')!;
  private countEl = document.getElementById('global-search-count')!;

  private scopeChips = document.querySelectorAll('.search-scope-chip');
  private filterSession = document.getElementById('gs-filter-session') as HTMLSelectElement;
  private filterSubject = document.getElementById('gs-filter-subject') as HTMLSelectElement;
  private filterExt = document.getElementById('gs-filter-ext') as HTMLSelectElement;
  private filterSort = document.getElementById('gs-filter-sort') as HTMLSelectElement;

  private currentScope: SearchScope = 'all';
  private allSubjectsFilter: Array<{ id: number; name: string; session_id: number }> = [];
  private activeIndex = 0;
  private renderedEntries: UnifiedSearchEntry[] = [];
  private isOpen = false;
  private remoteDebounce: number | undefined;
  private remoteFiles: FileItem[] = [];
  private remoteWorks: any[] = [];

  private callbacks: SearchOverlayCallbacks;

  constructor(callbacks: SearchOverlayCallbacks) {
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private bindEvents() {
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) this.close();
    });
    document.getElementById('global-search-close')?.addEventListener('click', () => this.close());

    this.scopeChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        this.currentScope = ((chip as HTMLElement).dataset.scope as SearchScope) || 'all';
        this.scopeChips.forEach((c) => c.classList.toggle('is-active', c === chip));
        this.runSearch();
      });
    });

    this.filterSession.addEventListener('change', () => {
      this.syncSubjectOptions();
      this.runSearch();
    });
    this.filterSubject.addEventListener('change', () => this.runSearch());
    this.filterExt.addEventListener('change', () => this.runSearch());
    this.filterSort.addEventListener('change', () => this.runSearch());

    this.input.addEventListener('input', () => {
      this.activeIndex = 0;
      this.runSearch(); // Instant local fuzzy pass
      this.scheduleRemoteSearch(); // Server-side backup search
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.renderedEntries.length > 0) {
          this.activeIndex = (this.activeIndex + 1) % this.renderedEntries.length;
          this.highlightActiveRow();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.renderedEntries.length > 0) {
          this.activeIndex =
            (this.activeIndex - 1 + this.renderedEntries.length) % this.renderedEntries.length;
          this.highlightActiveRow();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const entry = this.renderedEntries[this.activeIndex];
        if (entry) this.activateEntry(entry);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });

    // Global shortcut Cmd/Ctrl+K
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (this.isOpen) this.close();
        else this.open();
      } else if (e.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });
  }

  public async populateFilters() {
    try {
      const filters = await api.getSearchFilters();
      const prevSession = this.filterSession.value;
      const prevSubject = this.filterSubject.value;
      const prevExt = this.filterExt.value;

      this.filterSession.innerHTML = `<option value="">All sessions</option>`;
      (filters.sessions || []).forEach((s: any) => {
        const opt = document.createElement('option');
        opt.value = String(s.id);
        opt.textContent = s.name;
        this.filterSession.appendChild(opt);
      });

      this.allSubjectsFilter = filters.subjects || [];
      this.syncSubjectOptions();

      this.filterExt.innerHTML = `<option value="">All types</option>`;
      (filters.extensions || []).forEach((ext: string) => {
        const opt = document.createElement('option');
        opt.value = ext;
        opt.textContent = `.${ext}`;
        this.filterExt.appendChild(opt);
      });

      if (prevSession) this.filterSession.value = prevSession;
      if (prevSubject) this.filterSubject.value = prevSubject;
      if (prevExt) this.filterExt.value = prevExt;
    } catch {}
  }

  private syncSubjectOptions() {
    const selectedSession = this.filterSession.value;
    const prev = this.filterSubject.value;
    this.filterSubject.innerHTML = `<option value="">All subjects</option>`;
    const list = selectedSession
      ? this.allSubjectsFilter.filter((s) => String(s.session_id) === selectedSession)
      : this.allSubjectsFilter;

    list.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = String(s.id);
      opt.textContent = s.name;
      this.filterSubject.appendChild(opt);
    });
    if (prev && list.some((s) => String(s.id) === prev)) {
      this.filterSubject.value = prev;
    }
  }

  public open(initialScope?: SearchScope) {
    this.isOpen = true;
    if (initialScope) {
      this.currentScope = initialScope;
      this.scopeChips.forEach((c) =>
        c.classList.toggle('is-active', (c as HTMLElement).dataset.scope === initialScope)
      );
    }
    this.overlay.style.display = 'flex';
    this.populateFilters();
    this.runSearch();
    setTimeout(() => {
      this.input.focus();
      this.input.select();
    }, 20);
  }

  public close() {
    this.isOpen = false;
    this.overlay.style.display = 'none';
  }

  private scheduleRemoteSearch() {
    window.clearTimeout(this.remoteDebounce);
    const q = this.input.value.trim();
    if (!q && !this.filterSession.value && !this.filterSubject.value && !this.filterExt.value) {
      this.remoteFiles = [];
      this.remoteWorks = [];
      return;
    }
    this.remoteDebounce = window.setTimeout(async () => {
      try {
        const res = await api.search({
          q: q || undefined,
          session_id: this.filterSession.value ? Number(this.filterSession.value) : undefined,
          subject_id: this.filterSubject.value ? Number(this.filterSubject.value) : undefined,
          extension: this.filterExt.value || undefined,
        });
        this.remoteFiles = res.files || [];
        this.remoteWorks = res.works || [];
        if (this.isOpen) this.runSearch();
      } catch {}
    }, 180);
  }

  private runSearch() {
    const q = this.input.value.trim();
    const sessionFilter = this.filterSession.value ? Number(this.filterSession.value) : null;
    const subjectFilter = this.filterSubject.value ? Number(this.filterSubject.value) : null;
    const extFilter = this.filterExt.value.toLowerCase();
    const sortMode = (this.filterSort.value as SearchSort) || 'relevance';

    const entries: UnifiedSearchEntry[] = [];
    const seenFileIds = new Set<number>();

    // 1. Coursework files & works
    if (this.currentScope === 'all' || this.currentScope === 'coursework') {
      const localIdx = this.callbacks.getCourseworkIndex();
      const combinedFiles = [...localIdx.files, ...this.remoteFiles];

      for (const f of combinedFiles) {
        if (seenFileIds.has(f.id)) continue;
        seenFileIds.add(f.id);

        if (sessionFilter && f.session_id !== sessionFilter) continue;
        if (subjectFilter && f.subject_id !== subjectFilter) continue;
        const ext = getExt(f.filename, f.extension);
        if (extFilter && ext !== extFilter) continue;

        const pathParts = [f.session_name, f.subject_name, f.work_title].filter(Boolean);
        const subtitle = pathParts.join(' / ');
        const score = q
          ? fuzzyScore(q, f.filename, f.subject_name, f.session_name, f.work_title, `.${ext}`)
          : 10;
        if (score === 0) continue;

        entries.push({
          uid: `file-${f.id}`,
          kind: 'file',
          title: f.filename,
          subtitle,
          copyPath: `${subtitle} / ${f.filename}`,
          ext,
          sizeBytes: f.sizeBytes ?? f.size_bytes ?? 0,
          timestamp: f.createdAt ?? f.created_at ?? '',
          score,
          sessionId: f.session_id,
          subjectId: f.subject_id,
          workId: f.workId ?? f.work_id,
          fileId: f.id,
          rawFile: f,
        });
      }

      if (!extFilter) {
        const seenWorkIds = new Set<number>();
        for (const w of [...localIdx.works, ...this.remoteWorks]) {
          if (seenWorkIds.has(w.id)) continue;
          seenWorkIds.add(w.id);
          if (sessionFilter && w.session_id !== sessionFilter) continue;
          if (subjectFilter && w.subject_id !== subjectFilter) continue;

          const subtitle = [w.session_name, w.subject_name].filter(Boolean).join(' / ');
          const score = q ? fuzzyScore(q, w.title, w.subject_name, w.session_name) : 5;
          if (score === 0) continue;

          entries.push({
            uid: `work-${w.id}`,
            kind: 'work',
            title: w.title,
            subtitle: `${subtitle} · ${w.file_count ?? 0} files`,
            copyPath: `${subtitle} / ${w.title}`,
            timestamp: w.updated_at || w.updatedAt || w.created_at || w.createdAt || '',
            score: score - 5,
            sessionId: w.session_id,
            subjectId: w.subject_id,
            workId: w.id,
          });
        }
      }
    }

    // 2. Peers messages & shared files
    if ((this.currentScope === 'all' || this.currentScope === 'circles') && !sessionFilter && !subjectFilter) {
      const circles = this.callbacks.getCirclesIndex();

      for (const s of circles.shares) {
        const ext = getExt(s.filename);
        if (extFilter && ext !== extFilter) continue;
        const score = q ? fuzzyScore(q, s.filename, s.senderLabel, 'peers', 'circles') : 6;
        if (score === 0) continue;
        entries.push({
          uid: `share-${s.id}`,
          kind: 'circles-share',
          title: s.filename,
          subtitle: `Peers Shared · ${s.senderLabel}`,
          copyPath: `Peers / ${s.senderLabel} / ${s.filename}`,
          ext,
          timestamp: s.createdAt,
          score,
          sharedFileId: s.id,
        });
      }

      if (!extFilter) {
        for (const m of circles.messages) {
          const score = q ? fuzzyScore(q, m.text, m.filename, m.friendName, 'peers', 'circles') : 4;
          if (score === 0) continue;
          entries.push({
            uid: `cmsg-${m.id || m.createdAt}-${m.friendId}`,
            kind: 'circles-msg',
            title: m.filename ? `${m.text} (${m.filename})` : m.text,
            subtitle: `Peers / ${m.friendName}`,
            copyPath: `Peers / ${m.friendName} / ${m.text}`,
            ext: m.filename ? getExt(m.filename) : undefined,
            timestamp: m.createdAt,
            score,
            friendId: m.friendId,
            sharedFileId: m.sharedFileId,
          });
        }
      }
    }

    // 3. Recycle Bin items
    if ((this.currentScope === 'all' || this.currentScope === 'recycle') && !sessionFilter && !subjectFilter) {
      const binItems = this.callbacks.getRecycleBinItems();
      for (const item of binItems) {
        const ext = item.item_type === 'file' ? getExt(item.name) : '';
        if (extFilter && ext !== extFilter) continue;
        const score = q ? fuzzyScore(q, item.name, item.item_type, 'recycle bin') : 3;
        if (score === 0) continue;
        entries.push({
          uid: `bin-${item.id}`,
          kind: 'recycle',
          title: item.name,
          subtitle: `Recycle Bin · ${item.item_type} · ${item.remaining_days}d left`,
          copyPath: `Recycle Bin / ${item.name}`,
          ext: ext || undefined,
          timestamp: item.deleted_at,
          score: score - 3,
        });
      }
    }

    // Sort
    entries.sort((a, b) => {
      if (sortMode === 'newest') {
        return new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime();
      }
      if (sortMode === 'largest') {
        return (b.sizeBytes || 0) - (a.sizeBytes || 0);
      }
      if (sortMode === 'a-z') {
        return a.title.localeCompare(b.title);
      }
      // relevance
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime();
    });

    this.renderedEntries = entries.slice(0, 60);
    if (this.activeIndex >= this.renderedEntries.length) {
      this.activeIndex = 0;
    }

    this.renderResults();
  }

  private renderResults() {
    this.countEl.textContent = `${this.renderedEntries.length} match${this.renderedEntries.length === 1 ? '' : 'es'}`;

    if (this.renderedEntries.length === 0) {
      this.resultsEl.innerHTML = `
        <div class="gs-empty">
          <i class="bi bi-search"></i>
          <p class="text-body-strong">No matching items</p>
          <p class="font-mono text-caption text-muted">Try adjusting your fuzzy query, scope, or filters.</p>
        </div>
      `;
      return;
    }

    this.resultsEl.innerHTML = this.renderedEntries
      .map((e, idx) => {
        const iconClass =
          e.kind === 'work'
            ? 'bi-calendar3'
            : e.kind === 'circles-msg'
            ? 'bi-chat-square-text'
            : e.kind === 'circles-share'
            ? 'bi-people'
            : e.kind === 'recycle'
            ? 'bi-trash3'
            : getFileIconClass(e.ext || '');

        const scopeBadge =
          e.kind === 'circles-msg' || e.kind === 'circles-share'
            ? 'PEERS'
            : e.kind === 'recycle'
            ? 'BIN'
            : e.kind === 'work'
            ? 'DATE'
            : e.ext
            ? `.${e.ext.toUpperCase()}`
            : 'FILE';

        const metaParts = [
          e.sizeBytes ? formatSize(e.sizeBytes) : '',
          e.timestamp ? formatRelativeTime(e.timestamp) : '',
        ]
          .filter(Boolean)
          .join(' · ');

        const canDownload = e.kind === 'file' || e.kind === 'circles-share';

        return `
          <div class="gs-row ${idx === this.activeIndex ? 'is-active' : ''}" data-idx="${idx}" role="option" aria-selected="${idx === this.activeIndex}">
            <div class="gs-row-main">
              <span class="gs-row-icon"><i class="bi ${iconClass}"></i></span>
              <div class="gs-row-text">
                <div class="gs-row-title truncate">${escapeHtml(e.title)}</div>
                <div class="gs-row-sub font-mono truncate">${escapeHtml(e.subtitle)}</div>
              </div>
            </div>
            <div class="gs-row-right">
              ${metaParts ? `<span class="gs-row-meta font-mono hide-mobile">${escapeHtml(metaParts)}</span>` : ''}
              <span class="gs-row-badge font-mono">${escapeHtml(scopeBadge)}</span>
              <div class="gs-row-actions">
                ${
                  canDownload
                    ? `<button type="button" class="swiss-mini-btn gs-btn-dl" data-idx="${idx}" title="Download"><i class="bi bi-download"></i></button>`
                    : ''
                }
                <button type="button" class="swiss-mini-btn gs-btn-copy" data-idx="${idx}" title="Copy Path"><i class="bi bi-link-45deg"></i></button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    this.resultsEl.querySelectorAll('.gs-row').forEach((row) => {
      row.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement;
        if (target.closest('.gs-row-actions')) return;
        const idx = Number((row as HTMLElement).dataset.idx);
        const entry = this.renderedEntries[idx];
        if (entry) this.activateEntry(entry);
      });
      row.addEventListener('mouseenter', () => {
        const idx = Number((row as HTMLElement).dataset.idx);
        this.activeIndex = idx;
        this.highlightActiveRow(false);
      });
    });

    this.resultsEl.querySelectorAll('.gs-btn-copy').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const idx = Number((btn as HTMLElement).dataset.idx);
        const entry = this.renderedEntries[idx];
        if (!entry) return;
        try {
          await navigator.clipboard.writeText(entry.copyPath);
          showToast(`Copied: ${entry.copyPath}`, 'success');
        } catch {
          showToast('Copy failed', 'error');
        }
      });
    });

    this.resultsEl.querySelectorAll('.gs-btn-dl').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const idx = Number((btn as HTMLElement).dataset.idx);
        const entry = this.renderedEntries[idx];
        if (!entry) return;
        try {
          if (entry.kind === 'file' && entry.fileId) {
            const blob = await api.downloadFile(entry.fileId);
            downloadBlob(blob, entry.title);
          } else if (entry.kind === 'circles-share' && entry.sharedFileId) {
            const blob = await api.downloadShare(entry.sharedFileId);
            downloadBlob(blob, entry.title);
          }
        } catch (err: any) {
          showToast(err.message || 'Download failed', 'error');
        }
      });
    });
  }

  private highlightActiveRow(scroll = true) {
    const rows = this.resultsEl.querySelectorAll('.gs-row');
    rows.forEach((r, i) => {
      const active = i === this.activeIndex;
      r.classList.toggle('is-active', active);
      r.setAttribute('aria-selected', String(active));
      if (active && scroll) {
        (r as HTMLElement).scrollIntoView({ block: 'nearest' });
      }
    });
  }

  private async activateEntry(entry: UnifiedSearchEntry) {
    this.close();
    if (entry.kind === 'file' && entry.rawFile) {
      await this.callbacks.onJumpToFile(entry.rawFile);
    } else if (entry.kind === 'work' && entry.workId && entry.sessionId && entry.subjectId) {
      await this.callbacks.onJumpToWork({
        id: entry.workId,
        session_id: entry.sessionId,
        subject_id: entry.subjectId,
      });
    } else if (entry.kind === 'circles-msg') {
      this.callbacks.onJumpToCircles(
        entry.friendId,
        entry.sharedFileId
          ? {
              id: entry.sharedFileId,
              filename: entry.title,
              senderLabel: entry.subtitle.replace('Peers / ', ''),
            }
          : undefined
      );
    } else if (entry.kind === 'circles-share' && entry.sharedFileId) {
      this.callbacks.onJumpToCircles(undefined, {
        id: entry.sharedFileId,
        filename: entry.title,
        senderLabel: entry.subtitle.replace('Peers Shared · ', ''),
      });
    } else if (entry.kind === 'recycle') {
      this.callbacks.onJumpToRecycleBin();
    }
  }
}
