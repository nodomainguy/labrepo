import { api, downloadBlob, formatRelativeTime, formatSize, showToast } from '../api';
import { authClient } from '../../auth/client';
import { getClientSocket } from '../socket';
import { CirclesDrawerController } from './circlesDrawer';
import { InspectorController } from './inspector';
import { SearchOverlayController } from './searchOverlay';
import {
  EXT_COLORS,
  escapeHtml,
  formatIsoDateHeader,
  getExt,
  getFileIconClass,
  isRunnableExt,
  type FileItem,
  type RecycleBinItem,
  type SessionItem,
  type StorageStats,
  type SubjectItem,
  type WorkItem,
} from './types';

const LS_ACTIVE_SESSION = 'labrepo_active_session_id';
const LS_ACTIVE_SUBJECT = 'labrepo_active_subject_id';
const LS_EXPANDED_SESSIONS = 'labrepo_expanded_sessions';

interface WorkWithFiles {
  work: WorkItem;
  files: FileItem[];
}

export async function initDashboardWorkspace() {
  // Wait for auth adapter readiness (replaces Clerk polling)
  await authClient.waitForReady();

  // Check onboarding & suspension
  let uploadsSuspended = false;
  try {
    const status = await api.getUserStatus();
    if (!status.onboarding_completed) {
      window.location.href = '/onboarding';
      return;
    }
    if (status.uploads_suspended) {
      uploadsSuspended = true;
      const banner = document.getElementById('suspension-banner');
      if (banner) {
        banner.style.display = 'flex';
        document.getElementById('suspension-reason-text')!.textContent =
          status.suspension_reason || 'Violation of terms of service.';
      }
    }
  } catch (e) {
    console.error('Status check failed:', e);
  }

  // Workspace State
  let sessions: SessionItem[] = [];
  const subjectsBySession = new Map<number, SubjectItem[]>();
  const worksBySubject = new Map<number, WorkWithFiles[]>();
  let expandedSessions = new Set<number>(
    JSON.parse(localStorage.getItem(LS_EXPANDED_SESSIONS) || '[]')
  );
  let activeSessionId: number | null = Number(localStorage.getItem(LS_ACTIVE_SESSION)) || null;
  let activeSubjectId: number | null = Number(localStorage.getItem(LS_ACTIVE_SUBJECT)) || null;
  let centerMode: 'subject' | 'all-files' | 'recycle-bin' = 'subject';

  let storageStats: StorageStats | null = null;
  let recentFiles: FileItem[] = [];
  let cachedSearchWorks: any[] = [];
  let recycleBinItems: RecycleBinItem[] = [];

  // DOM References
  const loadingEl = document.getElementById('workspace-loading')!;
  const shellEl = document.getElementById('workspace-shell')!;
  const treeEl = document.getElementById('rail-sessions-tree')!;
  const railRecycleBtn = document.getElementById('rail-recycle-btn')!;
  const railRecycleCount = document.getElementById('rail-recycle-count')!;
  const mobileRecycleCount = document.getElementById('mobile-recycle-count');
  const railCirclesBtn = document.getElementById('rail-circles-btn')!;
  const railCirclesBadge = document.getElementById('rail-circles-badge')!;
  const dockPeersBadge = document.getElementById('dock-peers-badge');

  const col1 = document.getElementById('miller-col-1')!;
  const col1Backdrop = document.getElementById('col1-backdrop')!;
  const col1Handle = document.getElementById('col1-sheet-handle');
  const mobileContextLabel = document.getElementById('mobile-context-label');
  const mobileSubjectBar = document.getElementById('mobile-subject-bar');
  const mobileSubjectPills = document.getElementById('mobile-subject-pills');
  const mobileZipBtn = document.getElementById('mobile-zip-btn') as HTMLButtonElement | null;
  const mobileStreamBanner = document.getElementById('mobile-stream-banner');
  const mobileStreamBannerTitle = document.getElementById('mobile-stream-banner-title');

  const dockTabWork = document.getElementById('dock-tab-work');
  const dockTabSearch = document.getElementById('dock-tab-search');
  const dockTabUpload = document.getElementById('dock-tab-upload');
  const dockTabPeers = document.getElementById('dock-tab-peers');

  const ctxPathEl = document.getElementById('col2-path')!;
  const ctxMetaEl = document.getElementById('col2-meta')!;
  const btnDownloadZip = document.getElementById('col2-download-zip') as HTMLButtonElement;
  const btnNewWork = document.getElementById('col2-new-work') as HTMLButtonElement;
  const btnShowInspector = document.getElementById('col2-show-inspector') as HTMLButtonElement;

  const dropzone = document.getElementById('inline-dropzone')!;
  const dropzonePathEl = document.getElementById('inline-dropzone-path')!;
  const inlineFileInput = document.getElementById('inline-file-input') as HTMLInputElement;
  const inlineProgressWrap = document.getElementById('inline-upload-progress')!;
  const inlineProgressBar = document.getElementById('inline-upload-bar')!;
  const inlineProgressText = document.getElementById('inline-upload-text')!;

  const fileStreamEl = document.getElementById('col2-file-stream')!;
  const recycleStreamEl = document.getElementById('col2-recycle-stream')!;

  // Helper to get active path label
  function getSubjectPathLabel(sessionId: number | null, subjectId: number | null): string {
    const sess = sessions.find((s) => s.id === sessionId);
    const subj = sessionId ? subjectsBySession.get(sessionId)?.find((x) => x.id === subjectId) : null;
    if (sess && subj) return `${sess.name} / ${subj.name}`;
    if (sess) return sess.name;
    return 'Workspace';
  }

  function syncDockActive(tab: 'work' | 'peers') {
    dockTabWork?.classList.toggle('is-active', tab === 'work');
    dockTabPeers?.classList.toggle('is-active', tab === 'peers');
  }

  function updateContextLabels() {
    const label =
      centerMode === 'recycle-bin'
        ? 'Recycle Bin'
        : centerMode === 'all-files'
        ? `${sessions.find((s) => s.id === activeSessionId)?.name || 'Session'} / All Files`
        : getSubjectPathLabel(activeSessionId, activeSubjectId);
    if (mobileContextLabel) mobileContextLabel.textContent = label;
  }

  async function deleteCourseworkFileWithUndo(file: FileItem) {
    try {
      await api.deleteFile(file.id);
      if (inspector.getActiveFileId() === file.id) {
        inspector.showOverviewOnly();
      }
      await refreshAfterMutation();
      const matchingBin = recycleBinItems.find(
        (b) => b.item_type === 'file' && b.item_id === file.id
      );
      showUndoToast(`"${file.filename}" moved to Recycle Bin`, async () => {
        if (!matchingBin) return;
        await api.restoreItem(matchingBin.id);
        showToast(`Restored "${file.filename}"`, 'success');
        await refreshAfterMutation();
      });
    } catch (err: any) {
      showToast(err.message || 'Delete failed', 'error');
    }
  }

  function showUndoToast(message: string, onUndo: () => Promise<void>) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = 'toast toast--info';
    toast.innerHTML = `
      <i class="bi bi-trash3"></i>
      <span style="flex:1;">${escapeHtml(message)}</span>
      <button type="button" class="toast-undo-btn">Undo</button>
    `;
    let undone = false;
    const undoBtn = toast.querySelector('.toast-undo-btn') as HTMLButtonElement;
    undoBtn.addEventListener('click', async () => {
      if (undone) return;
      undone = true;
      undoBtn.disabled = true;
      undoBtn.textContent = '...';
      try {
        await onUndo();
      } catch (err: any) {
        showToast(err.message || 'Undo failed', 'error');
      } finally {
        toast.remove();
      }
    });
    container.appendChild(toast);
    setTimeout(() => {
      if (!undone) {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 250ms ease';
        setTimeout(() => toast.remove(), 250);
      }
    }, 6000);
  }

  // Initialize Inspector (Col 3)
  const inspector = new InspectorController({
    onSelectRecentFile: async (file) => {
      await jumpToCourseworkFile(file);
    },
    onDeleteCourseworkFile: async (file) => {
      await deleteCourseworkFileWithUndo(file);
    },
    onSaveSharedFile: async (shared, oneTapDirect) => {
      if (oneTapDirect && activeSessionId && activeSubjectId) {
        await saveSharedDirectlyToActiveSubject(shared);
      } else {
        openSaveSharedModal(shared);
      }
    },
    onSendFileToPeers: (file) => {
      openSendPeersModal(file);
    },
    onCollapseChange: (collapsed) => {
      document.body.classList.toggle('peers-col3-collapsed', collapsed);
      if (btnShowInspector) {
        btnShowInspector.style.display = collapsed ? 'inline-flex' : 'none';
      }
    },
    onPreviewVisibilityChange: (active) => {
      document.body.classList.toggle('peers-inspecting', active);
    },
  });

  document.body.classList.toggle('peers-col3-collapsed', inspector.getCollapsed());
  if (btnShowInspector) {
    btnShowInspector.style.display = inspector.getCollapsed() ? 'inline-flex' : 'none';
    btnShowInspector.addEventListener('click', () => inspector.setCollapsed(false));
  }

  // Initialize Peers Drawer
  const circlesDrawer = new CirclesDrawerController({
    onInspectSharedFile: (sharedFile, senderLabel) => {
      inspector.inspectSharedFile(sharedFile, senderLabel);
    },
    onSaveSharedFile: async (sharedFile, oneTapDirect) => {
      if (oneTapDirect && activeSessionId && activeSubjectId) {
        await saveSharedDirectlyToActiveSubject(sharedFile);
      } else {
        openSaveSharedModal(sharedFile);
      }
    },
    onUnreadCountChange: (count) => {
      const display = count > 0 ? 'inline-flex' : 'none';
      const txt = count > 99 ? '99+' : String(count);
      railCirclesBadge.textContent = txt;
      railCirclesBadge.style.display = display;
      if (dockPeersBadge) {
        dockPeersBadge.textContent = txt;
        dockPeersBadge.style.display = display;
      }
    },
    onOpenStateChange: (isOpen) => {
      syncDockActive(isOpen ? 'peers' : 'work');
    },
  });

  // Initialize Global Fuzzy Search Overlay
  const searchOverlay = new SearchOverlayController({
    getCourseworkIndex: () => {
      const localFiles: FileItem[] = [];
      const seen = new Set<number>();
      worksBySubject.forEach((groups, subjId) => {
        let sess: SessionItem | undefined;
        let subj: SubjectItem | undefined;
        for (const s of sessions) {
          const found = subjectsBySession.get(s.id)?.find((x) => x.id === subjId);
          if (found) {
            sess = s;
            subj = found;
            break;
          }
        }
        groups.forEach((g) => {
          g.files.forEach((f) => {
            seen.add(f.id);
            localFiles.push({
              ...f,
              work_title: g.work.title,
              subject_id: subjId,
              subject_name: subj?.name,
              session_id: sess?.id,
              session_name: sess?.name,
            });
          });
        });
      });
      for (const rf of recentFiles) {
        if (!seen.has(rf.id)) localFiles.push(rf);
      }
      return { files: localFiles, works: cachedSearchWorks };
    },
    getCirclesIndex: () => ({
      messages: circlesDrawer.getSearchableMessages(),
      shares: circlesDrawer.getSearchableShares(),
    }),
    getRecycleBinItems: () => recycleBinItems,
    onJumpToFile: async (file) => {
      await jumpToCourseworkFile(file);
    },
    onJumpToWork: async (work) => {
      await selectSubject(work.session_id, work.subject_id);
      const header = fileStreamEl.querySelector(`[data-work-id="${work.id}"]`);
      header?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    onJumpToCircles: (friendId, sharedFile) => {
      circlesDrawer.open(friendId);
      if (sharedFile) {
        inspector.inspectSharedFile(sharedFile, sharedFile.senderLabel || 'Peers');
      }
    },
    onJumpToRecycleBin: () => {
      openRecycleBinView();
    },
  });

  // Sync / Socket status indicator
  function updateSyncIndicator() {
    const dot = document.getElementById('sync-status-dot');
    const txt = document.getElementById('sync-status-text');
    const sock = getClientSocket();
    const connected = Boolean(sock?.connected);
    if (dot) {
      dot.classList.toggle('is-online', connected);
      dot.classList.toggle('is-offline', !connected);
    }
    if (txt) {
      txt.textContent = connected ? 'Synced' : 'Live';
    }
  }
  window.addEventListener('socket:connected', updateSyncIndicator);
  window.addEventListener('labrepo:file-updated', () => {
    refreshAfterMutation().catch(() => {});
  });
  setTimeout(updateSyncIndicator, 1200);

  // Topbar, Rail & Mobile Bottom Dock Triggers
  document.getElementById('btn-topbar-search')?.addEventListener('click', () => searchOverlay.open());
  document.getElementById('btn-rail-search')?.addEventListener('click', () => searchOverlay.open());
  railCirclesBtn?.addEventListener('click', () => {
    closeMobileCol1();
    circlesDrawer.toggle();
  });
  railRecycleBtn?.addEventListener('click', () => {
    closeMobileCol1();
    openRecycleBinView();
  });

  // Mobile Context Switcher Pill & Sheet Discipline
  function closeAllMobileSheets() {
    closeMobileCol1();
    inspector.closeMobileSheet();
    quickUploadModal.style.display = 'none';
  }

  function openMobileCol1() {
    inspector.closeMobileSheet();
    quickUploadModal.style.display = 'none';
    col1.classList.add('mobile-open');
    col1Backdrop.classList.add('is-open');
  }

  function closeMobileCol1() {
    col1.classList.remove('mobile-open');
    col1Backdrop.classList.remove('is-open');
  }

  document.getElementById('mobile-context-pill')?.addEventListener('click', () => {
    if (col1.classList.contains('mobile-open')) closeMobileCol1();
    else openMobileCol1();
  });
  document.getElementById('col1-sheet-close')?.addEventListener('click', closeMobileCol1);
  col1Backdrop?.addEventListener('click', closeMobileCol1);

  if (col1Handle) {
    let startY = 0;
    let deltaY = 0;
    col1Handle.addEventListener('touchstart', (e) => {
      startY = e.touches[0].clientY;
      deltaY = 0;
    }, { passive: true });
    col1Handle.addEventListener('touchmove', (e) => {
      deltaY = Math.max(0, e.touches[0].clientY - startY);
      if (deltaY > 0) col1.style.transform = `translateY(${deltaY}px)`;
    }, { passive: true });
    col1Handle.addEventListener('touchend', () => {
      col1.style.transform = '';
      if (deltaY > 70) closeMobileCol1();
    });
  }

  document.getElementById('btn-mobile-new-session')?.addEventListener('click', () => {
    closeMobileCol1();
    openSessionModal();
  });
  document.getElementById('mobile-util-recycle')?.addEventListener('click', () => {
    closeMobileCol1();
    circlesDrawer.close();
    openRecycleBinView();
  });
  document.getElementById('mobile-util-backup')?.addEventListener('click', () => {
    closeMobileCol1();
    document.getElementById('btn-backup-all')?.click();
  });
  document.getElementById('mobile-stream-banner-back')?.addEventListener('click', async () => {
    if (activeSessionId && activeSubjectId) {
      await selectSubject(activeSessionId, activeSubjectId);
    } else {
      await restoreOrSelectInitialSubject();
    }
  });

  // Mobile 4-Tab Thumb-Zone Bottom Dock
  dockTabWork?.addEventListener('click', async () => {
    closeAllMobileSheets();
    circlesDrawer.close();
    syncDockActive('work');
    if (centerMode === 'recycle-bin') {
      if (activeSessionId && activeSubjectId) {
        await selectSubject(activeSessionId, activeSubjectId);
      } else {
        await restoreOrSelectInitialSubject();
      }
    }
  });

  dockTabSearch?.addEventListener('click', () => {
    closeAllMobileSheets();
    searchOverlay.open();
  });

  dockTabUpload?.addEventListener('click', () => {
    closeMobileCol1();
    inspector.closeMobileSheet();
    openQuickUploadModal();
  });

  dockTabPeers?.addEventListener('click', () => {
    closeAllMobileSheets();
    if (circlesDrawer) {
      circlesDrawer.open();
    }
  });

  // Storage Pill Hover/Click Popover
  const storageWrap = document.getElementById('storage-pill-wrap');
  const storageBtn = document.getElementById('storage-pill-btn');
  storageBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    storageWrap?.classList.toggle('is-open');
  });
  document.addEventListener('click', (e) => {
    if (storageWrap && !storageWrap.contains(e.target as Node)) {
      storageWrap.classList.remove('is-open');
    }
  });

  // Initial Parallel Load
  await Promise.all([loadSessionsTree(), loadStorageStats(), loadRecentAndSearchIndex(), loadRecycleBin()]);
  circlesDrawer.init();

  loadingEl.style.display = 'none';
  shellEl.style.display = 'flex';

  // Restore last active Session/Subject or auto-select first available
  await restoreOrSelectInitialSubject();
  inspector.renderOverviewData(sessions, storageStats, recentFiles);

  async function loadStorageStats() {
    try {
      storageStats = await api.getStorageStats();
      const used = storageStats?.used || 0;
      const usedText = document.getElementById('storage-used-text');
      if (usedText) usedText.textContent = formatSize(used);
      const mobileUsedText = document.getElementById('mobile-storage-used-text');
      if (mobileUsedText) mobileUsedText.textContent = `${formatSize(used)} used`;

      const barEl = document.getElementById('storage-popover-bar');
      const legendEl = document.getElementById('storage-popover-legend');
      const emptyEl = document.getElementById('storage-popover-empty');
      const mobileBarEl = document.getElementById('mobile-dist-bar');
      const mobileLegendEl = document.getElementById('mobile-dist-legend');
      const breakdown = [...(storageStats?.breakdown || [])].sort((a, b) => (b.size || 0) - (a.size || 0));
      const totalSize = breakdown.reduce((s, i) => s + (i.size || 0), 0);

      if (barEl && legendEl && emptyEl) {
        if (breakdown.length === 0 || totalSize === 0) {
          barEl.style.display = 'none';
          legendEl.style.display = 'none';
          emptyEl.style.display = 'block';
          if (mobileBarEl) mobileBarEl.innerHTML = '';
          if (mobileLegendEl) mobileLegendEl.innerHTML = '';
        } else {
          emptyEl.style.display = 'none';
          barEl.style.display = 'flex';
          legendEl.style.display = 'flex';
          const barHtml = breakdown
            .filter((i) => i.size > 0)
            .map((item) => {
              const color = EXT_COLORS[item.ext.toLowerCase()] || '#71717a';
              const pct = (item.size / totalSize) * 100;
              return `<span class="dist-seg" style="width:${Math.max(pct, 0.5)}%;background:${color}" title=".${escapeHtml(item.ext)} ${pct.toFixed(1)}%"></span>`;
            })
            .join('');

          const legendHtml = breakdown
            .filter((i) => i.size > 0)
            .slice(0, 10)
            .map((item) => {
              const color = EXT_COLORS[item.ext.toLowerCase()] || '#71717a';
              const pct = (item.size / totalSize) * 100;
              const pctStr = pct < 0.1 ? '<0.1' : pct.toFixed(1);
              return `<span class="dist-legend-item"><span class="dist-dot" style="background:${color}"></span>.${escapeHtml(item.ext)} <span class="dist-pct">${pctStr}%</span></span>`;
            })
            .join('');

          barEl.innerHTML = barHtml;
          legendEl.innerHTML = legendHtml;
          if (mobileBarEl) mobileBarEl.innerHTML = barHtml;
          if (mobileLegendEl) mobileLegendEl.innerHTML = legendHtml;
        }
      }
    } catch (e) {
      console.error('Failed to load storage stats:', e);
    }
  }

  async function loadRecentAndSearchIndex() {
    try {
      const res = await api.search({ sort: 'newest' });
      recentFiles = res.files || [];
      cachedSearchWorks = res.works || [];
      inspector.renderOverviewData(sessions, storageStats, recentFiles);
    } catch {}
  }

  async function loadRecycleBin() {
    try {
      const res = await api.getRecycleBin();
      recycleBinItems = res.items || [];
      railRecycleCount.textContent = String(recycleBinItems.length);
      if (mobileRecycleCount) mobileRecycleCount.textContent = String(recycleBinItems.length);
      if (centerMode === 'recycle-bin') {
        renderRecycleBinList();
      }
    } catch {}
  }

  async function loadSessionsTree() {
    try {
      const res = await api.getSessions();
      sessions = res.sessions || [];
      // Pre-load subjects for expanded sessions + active session
      const toFetch = new Set<number>(expandedSessions);
      if (activeSessionId && sessions.some((s) => s.id === activeSessionId)) {
        toFetch.add(activeSessionId);
      } else if (sessions.length > 0) {
        toFetch.add(sessions[0].id);
        expandedSessions.add(sessions[0].id);
      }
      await Promise.all(
        Array.from(toFetch).map(async (sid) => {
          if (sessions.some((s) => s.id === sid)) {
            await fetchSubjectsForSession(sid);
          }
        })
      );
      renderSessionsTree();
    } catch (err: any) {
      showToast(err.message || 'Failed to load sessions', 'error');
    }
  }

  async function fetchSubjectsForSession(sessionId: number): Promise<SubjectItem[]> {
    try {
      const res = await api.getSubjects(sessionId);
      const list = res.subjects || [];
      subjectsBySession.set(sessionId, list);
      return list;
    } catch {
      return [];
    }
  }

  function persistTreeState() {
    localStorage.setItem(LS_EXPANDED_SESSIONS, JSON.stringify(Array.from(expandedSessions)));
    if (activeSessionId) localStorage.setItem(LS_ACTIVE_SESSION, String(activeSessionId));
    if (activeSubjectId) localStorage.setItem(LS_ACTIVE_SUBJECT, String(activeSubjectId));
  }

  function renderSessionsTree() {
    if (sessions.length === 0) {
      treeEl.innerHTML = `
        <div class="rail-empty">
          <p class="font-mono text-caption text-muted">No sessions yet</p>
          <button type="button" class="btn btn--primary btn--sm" id="rail-empty-new-session">
            <i class="bi bi-plus-lg"></i> New Session
          </button>
        </div>
      `;
      document.getElementById('rail-empty-new-session')?.addEventListener('click', openSessionModal);
      return;
    }

    treeEl.innerHTML = sessions
      .map((s) => {
        const isExpanded = expandedSessions.has(s.id);
        const subjects = subjectsBySession.get(s.id) || [];
        return `
          <div class="tree-session ${isExpanded ? 'is-expanded' : ''}" data-session-id="${s.id}">
            <div class="tree-session-row">
              <button type="button" class="tree-session-toggle" data-session-id="${s.id}">
                <i class="bi ${isExpanded ? 'bi-chevron-down' : 'bi-chevron-right'} tree-chevron"></i>
                <i class="bi bi-calendar3 tree-sess-icon"></i>
                <span class="tree-session-name truncate">${escapeHtml(s.name)}</span>
              </button>
              <div class="tree-row-actions">
                <button type="button" class="swiss-mini-btn btn-add-subj" data-session-id="${s.id}" title="New Subject"><i class="bi bi-plus"></i></button>
                <button type="button" class="swiss-mini-btn btn-dl-sess" data-session-id="${s.id}" data-name="${escapeHtml(s.name)}" title="Download Session ZIP"><i class="bi bi-download"></i></button>
                <button type="button" class="swiss-mini-btn btn-ren-sess" data-session-id="${s.id}" data-name="${escapeHtml(s.name)}" title="Rename Session"><i class="bi bi-pencil"></i></button>
                <button type="button" class="swiss-mini-btn swiss-mini-btn--danger btn-del-sess" data-session-id="${s.id}" data-name="${escapeHtml(s.name)}" title="Delete Session"><i class="bi bi-trash3"></i></button>
              </div>
              <span class="tree-count font-mono">${s.file_count || 0}</span>
            </div>
            ${
              isExpanded
                ? `<div class="tree-subjects">
                    ${
                      subjects.length === 0
                        ? `<button type="button" class="tree-subject-add-empty btn-add-subj" data-session-id="${s.id}">+ Add subject</button>`
                        : subjects
                            .map((sub) => {
                              const isActive =
                                centerMode === 'subject' && activeSubjectId === sub.id;
                              return `
                                <div class="tree-subject-row ${isActive ? 'is-active' : ''}">
                                  <button type="button" class="tree-subject-btn" data-session-id="${s.id}" data-subject-id="${sub.id}">
                                    <i class="bi bi-folder2${isActive ? '-open' : ''} tree-subj-icon"></i>
                                    <span class="tree-subject-name truncate">${escapeHtml(sub.name)}</span>
                                  </button>
                                  <div class="tree-row-actions">
                                    <button type="button" class="swiss-mini-btn btn-ren-subj" data-subject-id="${sub.id}" data-session-id="${s.id}" data-name="${escapeHtml(sub.name)}" title="Rename Subject"><i class="bi bi-pencil"></i></button>
                                    <button type="button" class="swiss-mini-btn swiss-mini-btn--danger btn-del-subj" data-subject-id="${sub.id}" data-session-id="${s.id}" data-name="${escapeHtml(sub.name)}" title="Delete Subject"><i class="bi bi-trash3"></i></button>
                                  </div>
                                  <span class="tree-count font-mono">${sub.file_count || 0}</span>
                                </div>
                              `;
                            })
                            .join('')
                    }
                  </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    // Wire session expand/collapse
    treeEl.querySelectorAll('.tree-session-toggle').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        if (expandedSessions.has(sid)) {
          expandedSessions.delete(sid);
        } else {
          expandedSessions.add(sid);
          if (!subjectsBySession.has(sid)) {
            await fetchSubjectsForSession(sid);
          }
        }
        persistTreeState();
        renderSessionsTree();
      });
    });

    // Wire subject selection (1 click -> loads Col 2!)
    treeEl.querySelectorAll('.tree-subject-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        const subId = Number((btn as HTMLElement).dataset.subjectId);
        closeMobileCol1();
        await selectSubject(sid, subId);
      });
    });

    // Wire Add Subject
    treeEl.querySelectorAll('.btn-add-subj').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        openSubjectModal(sid);
      });
    });

    // Wire Download Session ZIP
    treeEl.querySelectorAll('.btn-dl-sess').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        const name = (btn as HTMLElement).dataset.name || 'session';
        try {
          showToast(`Preparing ${name}.zip...`, 'info');
          const blob = await api.downloadSession(sid);
          downloadBlob(blob, `${name}.zip`);
          showToast('Download started', 'success');
        } catch (err: any) {
          showToast(err.message || 'Download failed', 'error');
        }
      });
    });

    // Wire Rename / Delete Session
    treeEl.querySelectorAll('.btn-ren-sess').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        const name = (btn as HTMLElement).dataset.name || '';
        openRenameModal('session', sid, name);
      });
    });

    treeEl.querySelectorAll('.btn-del-sess').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        const name = (btn as HTMLElement).dataset.name || '';
        if (!confirm(`Delete session "${name}"? It will be moved to the Recycle Bin.`)) return;
        try {
          await api.deleteSession(sid);
          showToast('Session moved to recycle bin', 'success');
          if (activeSessionId === sid) {
            activeSessionId = null;
            activeSubjectId = null;
          }
          await refreshAfterMutation();
        } catch (err: any) {
          showToast(err.message || 'Delete failed', 'error');
        }
      });
    });

    // Wire Rename / Delete Subject
    treeEl.querySelectorAll('.btn-ren-subj').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = Number((btn as HTMLElement).dataset.subjectId);
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        const name = (btn as HTMLElement).dataset.name || '';
        openRenameModal('subject', subId, name, sid);
      });
    });

    treeEl.querySelectorAll('.btn-del-subj').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const subId = Number((btn as HTMLElement).dataset.subjectId);
        const sid = Number((btn as HTMLElement).dataset.sessionId);
        const name = (btn as HTMLElement).dataset.name || '';
        if (!confirm(`Delete subject "${name}"? It will be moved to the Recycle Bin.`)) return;
        try {
          await api.deleteSubject(subId);
          showToast('Subject moved to recycle bin', 'success');
          await fetchSubjectsForSession(sid);
          if (activeSubjectId === subId) activeSubjectId = null;
          await refreshAfterMutation();
        } catch (err: any) {
          showToast(err.message || 'Delete failed', 'error');
        }
      });
    });
  }

  async function restoreOrSelectInitialSubject() {
    if (sessions.length === 0) {
      showNoSubjectState();
      return;
    }

    // Try persisted session + subject
    if (activeSessionId && sessions.some((s) => s.id === activeSessionId)) {
      const subs = subjectsBySession.get(activeSessionId) || (await fetchSubjectsForSession(activeSessionId));
      if (activeSubjectId && subs.some((x) => x.id === activeSubjectId)) {
        await selectSubject(activeSessionId, activeSubjectId);
        return;
      }
      if (subs.length > 0) {
        await selectSubject(activeSessionId, subs[0].id);
        return;
      }
    }

    // Fallback: pick first session that has a subject
    for (const s of sessions) {
      const subs = subjectsBySession.get(s.id) || (await fetchSubjectsForSession(s.id));
      if (subs.length > 0) {
        expandedSessions.add(s.id);
        await selectSubject(s.id, subs[0].id);
        return;
      }
    }

    // Sessions exist, but no subjects yet
    activeSessionId = sessions[0].id;
    activeSubjectId = null;
    expandedSessions.add(sessions[0].id);
    renderSessionsTree();
    showNoSubjectState();
  }

  function showNoSubjectState() {
    centerMode = 'subject';
    railRecycleBtn.classList.remove('is-active');
    recycleStreamEl.style.display = 'none';
    fileStreamEl.style.display = 'block';
    dropzone.style.display = 'none';
    btnDownloadZip.style.display = 'none';
    btnNewWork.style.display = 'none';

    const sess = sessions.find((s) => s.id === activeSessionId);
    ctxPathEl.textContent = sess ? sess.name : 'Workspace';
    ctxMetaEl.textContent = 'Select or create a subject';
    updateContextLabels();
    renderMobileSubjectPills();

    fileStreamEl.innerHTML = sessions.length === 0
      ? `<div class="col2-empty">
          <i class="bi bi-calendar3"></i>
          <h3>Create your first academic session</h3>
          <p class="text-caption text-muted">Organize your lab reports, code, and notebooks by session and subject.</p>
          <button type="button" class="btn btn--primary btn--sm" id="col2-create-first-session"><i class="bi bi-plus-lg"></i> New Session</button>
        </div>`
      : `<div class="col2-empty">
          <i class="bi bi-folder-plus"></i>
          <h3>No subject selected</h3>
          <p class="text-caption text-muted">Pick a subject from the left rail or create one in ${escapeHtml(sess?.name || 'your session')}.</p>
          ${sess ? `<button type="button" class="btn btn--primary btn--sm" id="col2-create-first-subj"><i class="bi bi-plus-lg"></i> Add Subject to ${escapeHtml(sess.name)}</button>` : ''}
        </div>`;

    document.getElementById('col2-create-first-session')?.addEventListener('click', openSessionModal);
    document.getElementById('col2-create-first-subj')?.addEventListener('click', () => {
      if (sess) openSubjectModal(sess.id);
    });
  }

  function renderMobileSubjectPills() {
    if (!mobileSubjectPills || !mobileSubjectBar) return;
    if (centerMode === 'recycle-bin' || !activeSessionId) {
      mobileSubjectBar.style.display = centerMode === 'recycle-bin' ? 'none' : '';
      mobileSubjectPills.innerHTML = '';
      return;
    }

    mobileSubjectBar.style.display = '';
    const subs = subjectsBySession.get(activeSessionId) || [];
    const totalSessionFiles = subs.reduce((sum, s) => sum + (s.file_count || 0), 0);

    const pillsHtml = subs
      .map((s) => {
        const isActive = centerMode === 'subject' && activeSubjectId === s.id;
        return `
          <button type="button" class="subj-pill ${isActive ? 'is-active' : ''}" data-subj-id="${s.id}">
            <span>${escapeHtml(s.name)}</span>
            <span class="subj-pill__count">${s.file_count || 0}</span>
          </button>
        `;
      })
      .join('');

    const allPillHtml = `
      <button type="button" class="subj-pill ${centerMode === 'all-files' ? 'is-active' : ''}" data-subj-id="ALL">
        <span>All Files</span>
        <span class="subj-pill__count">${totalSessionFiles}</span>
      </button>
    `;

    mobileSubjectPills.innerHTML = pillsHtml + allPillHtml;
    mobileSubjectPills.querySelectorAll('.subj-pill').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = (btn as HTMLElement).dataset.subjId;
        if (!activeSessionId) return;
        if (val === 'ALL') {
          await selectAllFilesInSession(activeSessionId);
        } else {
          await selectSubject(activeSessionId, Number(val));
        }
      });
    });

    if (mobileZipBtn) {
      mobileZipBtn.style.display = subs.length > 0 ? 'inline-flex' : 'none';
    }
  }

  mobileZipBtn?.addEventListener('click', async () => {
    if (centerMode === 'all-files' && activeSessionId) {
      const sessName = sessions.find((s) => s.id === activeSessionId)?.name || 'session';
      try {
        showToast(`Preparing ${sessName}.zip...`, 'info');
        const blob = await api.downloadSession(activeSessionId);
        downloadBlob(blob, `${sessName}.zip`);
        showToast('Download started!', 'success');
      } catch (err: any) {
        showToast(err.message || 'Download failed', 'error');
      }
      return;
    }
    btnDownloadZip.click();
  });

  async function selectAllFilesInSession(sessionId: number) {
    centerMode = 'all-files';
    activeSessionId = sessionId;
    railRecycleBtn.classList.remove('is-active');
    recycleStreamEl.style.display = 'none';
    fileStreamEl.style.display = 'block';
    if (mobileStreamBanner) mobileStreamBanner.style.display = 'none';
    updateContextLabels();
    renderMobileSubjectPills();

    fileStreamEl.innerHTML = `<div class="inspector-loading"><div class="spinner"></div></div>`;
    const subs = subjectsBySession.get(sessionId) || (await fetchSubjectsForSession(sessionId));
    const sessName = sessions.find((s) => s.id === sessionId)?.name || 'Session';
    const allGroups: Array<{ work: WorkItem; files: FileItem[]; subjectName: string }> = [];

    await Promise.all(
      subs.map(async (sub) => {
        try {
          const { works } = await api.getWorks(sub.id);
          await Promise.all(
            (works || []).map(async (w: WorkItem) => {
              const res = await api.getFiles(w.id);
              allGroups.push({ work: w, files: res.files || [], subjectName: sub.name });
            })
          );
        } catch {}
      })
    );

    allGroups.sort(
      (a, b) =>
        new Date(b.work.updatedAt || b.work.createdAt || 0).getTime() -
        new Date(a.work.updatedAt || a.work.createdAt || 0).getTime()
    );

    if (allGroups.length === 0) {
      fileStreamEl.innerHTML = `<div class="col2-empty"><i class="bi bi-folder2-open"></i><h3>No files in ${escapeHtml(sessName)}</h3><p class="text-caption text-muted">Tap Upload below to add your coursework.</p></div>`;
      return;
    }

    const activeInspectedId = inspector.getActiveFileId();
    fileStreamEl.innerHTML = allGroups
      .map(({ work, files, subjectName }) => {
        const dateHeader = formatIsoDateHeader(work.title || work.createdAt);
        return `
          <section class="date-group" data-work-id="${work.id}" data-jerk>
            <div class="date-group-header">
              <div class="date-group-left">
                <span class="date-group-pill font-mono">${escapeHtml(dateHeader)}</span>
                <span class="file-ext-badge font-mono">${escapeHtml(subjectName)}</span>
                <span class="date-group-count font-mono">${files.length}</span>
              </div>
            </div>
            <div class="date-group-files">
              ${files
                .map((file) => {
                  const ext = getExt(file.filename, file.extension);
                  const size = file.sizeBytes ?? file.size_bytes ?? 0;
                  const created = file.createdAt ?? file.created_at ?? '';
                  return `
                    <div class="file-row ${activeInspectedId === file.id ? 'is-selected' : ''}" data-file-id="${file.id}" data-work-id="${work.id}" data-subj="${escapeHtml(subjectName)}" tabindex="0">
                      <div class="file-row-main">
                        <i class="bi ${getFileIconClass(ext)} file-row-icon"></i>
                        <span class="file-row-name truncate">${escapeHtml(file.filename)}</span>
                      </div>
                      <div class="file-row-meta">
                        <span class="file-ext-badge font-mono">.${escapeHtml(ext || 'file')}</span>
                        <span class="file-meta-val font-mono">${formatSize(size)}</span>
                        <span class="file-meta-time font-mono hide-mobile">${created ? formatRelativeTime(created) : ''}</span>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>
        `;
      })
      .join('');

    const flat = allGroups.flatMap((g) => g.files.map((f) => ({ file: f, work: g.work, subjectName: g.subjectName })));
    fileStreamEl.querySelectorAll('.file-row').forEach((row) => {
      row.addEventListener('click', () => {
        const fid = Number((row as HTMLElement).dataset.fileId);
        const match = flat.find((x) => x.file.id === fid);
        if (!match) return;
        fileStreamEl.querySelectorAll('.file-row.is-selected').forEach((r) => r.classList.remove('is-selected'));
        row.classList.add('is-selected');
        inspector.inspectCourseworkFile(match.file, `${sessName} / ${match.subjectName} / ${match.work.title}`);
      });
    });
  }

  async function selectSubject(sessionId: number, subjectId: number) {
    centerMode = 'subject';
    activeSessionId = sessionId;
    activeSubjectId = subjectId;
    expandedSessions.add(sessionId);
    persistTreeState();

    railRecycleBtn.classList.remove('is-active');
    recycleStreamEl.style.display = 'none';
    fileStreamEl.style.display = 'block';
    if (mobileStreamBanner) mobileStreamBanner.style.display = 'none';
    dropzone.style.display = uploadsSuspended ? 'none' : 'flex';
    btnDownloadZip.style.display = 'inline-flex';
    btnNewWork.style.display = 'inline-flex';

    if (!subjectsBySession.has(sessionId)) {
      await fetchSubjectsForSession(sessionId);
    }
    renderSessionsTree();
    updateContextLabels();
    renderMobileSubjectPills();

    const pathLabel = getSubjectPathLabel(sessionId, subjectId);
    ctxPathEl.textContent = pathLabel;
    dropzonePathEl.textContent = pathLabel;
    ctxMetaEl.textContent = 'Loading files...';
    fileStreamEl.innerHTML = `<div class="inspector-loading"><div class="spinner"></div></div>`;

    await loadSubjectWorkStream(subjectId);
  }

  async function loadSubjectWorkStream(subjectId: number) {
    try {
      const { works } = await api.getWorks(subjectId);
      const worksList: WorkItem[] = works || [];

      const groups: WorkWithFiles[] = await Promise.all(
        worksList.map(async (w) => {
          try {
            const res = await api.getFiles(w.id);
            return { work: w, files: res.files || [] };
          } catch {
            return { work: w, files: [] };
          }
        })
      );

      // Sort newest work/date first
      groups.sort((a, b) => {
        const ta = new Date(a.work.updatedAt || a.work.createdAt || 0).getTime();
        const tb = new Date(b.work.updatedAt || b.work.createdAt || 0).getTime();
        return tb - ta;
      });

      worksBySubject.set(subjectId, groups);

      const totalFiles = groups.reduce((sum, g) => sum + g.files.length, 0);
      const totalSize = groups.reduce(
        (sum, g) => sum + g.files.reduce((fs, f) => fs + (f.sizeBytes ?? f.size_bytes ?? 0), 0),
        0
      );
      ctxMetaEl.textContent = `${groups.length} work${groups.length === 1 ? '' : 's'} · ${totalFiles} file${totalFiles === 1 ? '' : 's'} · ${formatSize(totalSize)}`;

      renderWorkStream(groups);
    } catch (err: any) {
      ctxMetaEl.textContent = 'Error loading subject';
      fileStreamEl.innerHTML = `<div class="col2-empty"><p class="text-danger">${escapeHtml(err.message || 'Failed to load files')}</p></div>`;
    }
  }

  function renderWorkStream(groups: WorkWithFiles[]) {
    if (groups.length === 0) {
      fileStreamEl.innerHTML = `
        <div class="col2-empty">
          <i class="bi bi-cloud-arrow-up"></i>
          <h3>This subject is empty</h3>
          <p class="text-caption text-muted">Drag &amp; drop files into the strip above to create today's work and upload immediately.</p>
        </div>
      `;
      return;
    }

    const activeInspectedId = inspector.getActiveFileId();
    const pathLabel = getSubjectPathLabel(activeSessionId, activeSubjectId);

    fileStreamEl.innerHTML = groups
      .map(({ work, files }) => {
        const dateHeader = formatIsoDateHeader(work.title || work.createdAt);
        const showSubtitle = work.title && work.title !== dateHeader ? work.title : '';
        return `
          <section class="date-group" data-work-id="${work.id}" data-jerk>
            <div class="date-group-header">
              <div class="date-group-left">
                <span class="date-group-pill font-mono">${escapeHtml(dateHeader)}</span>
                ${showSubtitle ? `<span class="date-group-title truncate">${escapeHtml(showSubtitle)}</span>` : ''}
                <span class="date-group-count font-mono">${files.length} file${files.length === 1 ? '' : 's'}</span>
              </div>
              <div class="date-group-actions">
                <button type="button" class="swiss-mini-btn btn-dl-work" data-work-id="${work.id}" data-title="${escapeHtml(work.title)}" title="Download Work ZIP"><i class="bi bi-download"></i></button>
                <button type="button" class="swiss-mini-btn swiss-mini-btn--danger btn-del-work" data-work-id="${work.id}" data-title="${escapeHtml(work.title)}" title="Delete Work"><i class="bi bi-trash3"></i></button>
              </div>
            </div>
            <div class="date-group-files">
              ${
                files.length === 0
                  ? `<div class="date-group-empty font-mono">No files in this entry.</div>`
                  : files
                      .map((file) => {
                        const ext = getExt(file.filename, file.extension);
                        const size = file.sizeBytes ?? file.size_bytes ?? 0;
                        const created = file.createdAt ?? file.created_at ?? '';
                        const isSelected = activeInspectedId === file.id;
                        return `
                          <div class="file-row ${isSelected ? 'is-selected' : ''}" data-file-id="${file.id}" data-work-id="${work.id}" data-jerk tabindex="0">
                            <div class="file-row-main">
                              <i class="bi ${getFileIconClass(ext)} file-row-icon"></i>
                              <span class="file-row-name truncate">${escapeHtml(file.filename)}</span>
                            </div>
                            <div class="file-row-meta">
                              <span class="file-ext-badge font-mono">.${escapeHtml(ext || 'file')}</span>
                              <span class="file-meta-val font-mono">${formatSize(size)}</span>
                              <span class="file-meta-time font-mono hide-mobile">${created ? formatRelativeTime(created) : ''}</span>
                              <div class="file-row-actions">
                                ${isRunnableExt(ext) ? `<button type="button" class="swiss-mini-btn swiss-mini-btn--run btn-row-run" data-file-id="${file.id}" title="Edit &amp; Run Code"><i class="bi bi-play-fill"></i> Run</button>` : ''}
                                <button type="button" class="swiss-mini-btn btn-row-dl" data-file-id="${file.id}" data-filename="${escapeHtml(file.filename)}" title="Download"><i class="bi bi-download"></i></button>
                                <button type="button" class="swiss-mini-btn swiss-mini-btn--danger btn-row-del" data-file-id="${file.id}" data-filename="${escapeHtml(file.filename)}" title="Delete"><i class="bi bi-trash3"></i></button>
                              </div>
                            </div>
                          </div>
                        `;
                      })
                      .join('')
              }
            </div>
          </section>
        `;
      })
      .join('');

    // Wire file row click -> select + load in Column 3 Inspector
    const allFilesFlat = groups.flatMap((g) => g.files.map((f) => ({ file: f, work: g.work })));

    fileStreamEl.querySelectorAll('.file-row').forEach((row) => {
      const openRow = () => {
        const fid = Number((row as HTMLElement).dataset.fileId);
        const match = allFilesFlat.find((x) => x.file.id === fid);
        if (!match) return;
        fileStreamEl.querySelectorAll('.file-row.is-selected').forEach((r) => r.classList.remove('is-selected'));
        row.classList.add('is-selected');
        inspector.inspectCourseworkFile(match.file, `${pathLabel} / ${match.work.title}`);
      };

      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.file-row-actions')) return;
        openRow();
      });

      row.addEventListener('keydown', (e) => {
        const key = (e as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') {
          e.preventDefault();
          openRow();
        }
      });
    });

    // Wire row Run, Download & Delete
    fileStreamEl.querySelectorAll('.btn-row-run').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const el = btn as HTMLElement;
        const fid = Number(el.dataset.fileId);
        const match = allFilesFlat.find((x) => x.file.id === fid);
        if (!match) return;
        fileStreamEl.querySelectorAll('.file-row.is-selected').forEach((r) => r.classList.remove('is-selected'));
        el.closest('.file-row')?.classList.add('is-selected');
        inspector.openCourseworkCodeRunner(match.file, `${pathLabel} / ${match.work.title}`);
      });
    });

    fileStreamEl.querySelectorAll('.btn-row-dl').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const el = btn as HTMLButtonElement;
        const fid = Number(el.dataset.fileId);
        const filename = el.dataset.filename || 'file';
        const orig = el.innerHTML;
        el.disabled = true;
        el.innerHTML = `<span class="spinner-inline"></span>`;
        try {
          const blob = await api.downloadFile(fid);
          downloadBlob(blob, filename);
        } catch (err: any) {
          showToast(err.message || 'Download failed', 'error');
        } finally {
          el.innerHTML = orig;
          el.disabled = false;
        }
      });
    });

    fileStreamEl.querySelectorAll('.btn-row-del').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const el = btn as HTMLElement;
        const fid = Number(el.dataset.fileId);
        const match = allFilesFlat.find((x) => x.file.id === fid);
        if (match) {
          await deleteCourseworkFileWithUndo(match.file);
        }
      });
    });

    // Wire Work ZIP & Delete
    fileStreamEl.querySelectorAll('.btn-dl-work').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const el = btn as HTMLButtonElement;
        const wid = Number(el.dataset.workId);
        const title = el.dataset.title || 'work';
        try {
          showToast(`Preparing ${title}.zip...`, 'info');
          const blob = await api.downloadWork(wid);
          downloadBlob(blob, `${title}.zip`);
        } catch (err: any) {
          showToast(err.message || 'Download failed', 'error');
        }
      });
    });

    fileStreamEl.querySelectorAll('.btn-del-work').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const el = btn as HTMLElement;
        const wid = Number(el.dataset.workId);
        const title = el.dataset.title || 'work';
        if (!confirm(`Delete "${title}" and all its files?`)) return;
        try {
          await api.deleteWork(wid);
          showToast('Work moved to recycle bin', 'success');
          await refreshAfterMutation();
        } catch (err: any) {
          showToast(err.message || 'Delete failed', 'error');
        }
      });
    });
  }

  // --- Recycle Bin View inside Col 2 ---
  function openRecycleBinView() {
    centerMode = 'recycle-bin';
    railRecycleBtn.classList.add('is-active');
    renderSessionsTree();
    updateContextLabels();
    renderMobileSubjectPills();

    if (mobileStreamBanner && mobileStreamBannerTitle) {
      mobileStreamBanner.style.display = 'flex';
      mobileStreamBannerTitle.textContent = `RECYCLE BIN (${recycleBinItems.length})`;
    }

    ctxPathEl.textContent = 'Utilities / Recycle Bin';
    ctxMetaEl.textContent = `${recycleBinItems.length} item${recycleBinItems.length === 1 ? '' : 's'} · Auto-purged after 7 days`;
    dropzone.style.display = 'none';
    btnDownloadZip.style.display = 'none';
    btnNewWork.style.display = 'none';
    fileStreamEl.style.display = 'none';
    recycleStreamEl.style.display = 'block';
    renderRecycleBinList();
  }

  function renderRecycleBinList() {
    ctxMetaEl.textContent = `${recycleBinItems.length} item${recycleBinItems.length === 1 ? '' : 's'} · Auto-purged after 7 days`;
    if (recycleBinItems.length === 0) {
      recycleStreamEl.innerHTML = `
        <div class="col2-empty">
          <i class="bi bi-stars"></i>
          <h3>Recycle Bin is empty</h3>
          <p class="text-caption text-muted">Deleted sessions, subjects, works, and files are kept here for 7 days.</p>
        </div>
      `;
      return;
    }

    const typeIcons: Record<string, string> = {
      session: 'bi-calendar3',
      subject: 'bi-folder2',
      work: 'bi-flask',
      file: 'bi-file-earmark-text',
    };

    recycleStreamEl.innerHTML = recycleBinItems
      .map((item) => {
        const urgency = item.remaining_days <= 1 ? 'is-urgent' : item.remaining_days <= 3 ? 'is-warn' : '';
        return `
          <div class="bin-row">
            <div class="bin-row-main">
              <i class="bi ${typeIcons[item.item_type] || 'bi-file-earmark'} bin-row-icon"></i>
              <div class="min-w-0">
                <div class="bin-row-name truncate">${escapeHtml(item.name)}</div>
                <div class="bin-row-meta font-mono">
                  <span class="bin-days-badge ${urgency}">${item.remaining_days}d left</span>
                  <span>${escapeHtml(item.item_type.toUpperCase())}</span>
                  <span>Deleted ${new Date(item.deleted_at).toLocaleDateString()}</span>
                </div>
              </div>
            </div>
            <div class="flex gap-2 shrink-0">
              <button type="button" class="btn btn--secondary-pill btn--sm btn-bin-restore" data-id="${item.id}">Restore</button>
              <button type="button" class="btn btn--ghost btn--sm btn-bin-perma text-danger" data-id="${item.id}" data-name="${escapeHtml(item.name)}">Delete Forever</button>
            </div>
          </div>
        `;
      })
      .join('');

    recycleStreamEl.querySelectorAll('.btn-bin-restore').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number((btn as HTMLElement).dataset.id);
        try {
          await api.restoreItem(id);
          showToast('Item restored!', 'success');
          await refreshAfterMutation();
        } catch (err: any) {
          showToast(err.message || 'Restore failed', 'error');
        }
      });
    });

    recycleStreamEl.querySelectorAll('.btn-bin-perma').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const el = btn as HTMLElement;
        const id = Number(el.dataset.id);
        const name = el.dataset.name || 'item';
        if (!confirm(`Permanently delete "${name}"? This cannot be undone.`)) return;
        try {
          await api.permanentDelete(id);
          showToast('Permanently deleted', 'success');
          await loadRecycleBin();
        } catch (err: any) {
          showToast(err.message || 'Delete failed', 'error');
        }
      });
    });
  }

  // --- Persistent Inline Upload Strip ---
  async function uploadDirectlyToActiveSubject(files: File[]) {
    if (!activeSubjectId || files.length === 0) return;
    if (uploadsSuspended) {
      showToast('Uploads are suspended for your account', 'error');
      return;
    }

    const totalSize = files.reduce((s, f) => s + f.size, 0);
    const maxBytes = window.MAX_UPLOAD_SIZE || 1073741824;
    if (totalSize > maxBytes) {
      showToast(`Total file size exceeds ${window.MAX_UPLOAD_SIZE_MB || 1024} MB`, 'error');
      return;
    }

    inlineProgressWrap.style.display = 'block';
    inlineProgressBar.style.width = '0%';
    inlineProgressText.textContent = `Preparing ${files.length} file(s)...`;

    const todayStr = new Date().toISOString().split('T')[0];
    const existingGroups = worksBySubject.get(activeSubjectId) || [];
    const existingToday = existingGroups.find((g) => g.work.title === todayStr);

    let targetWorkId: number | null = existingToday ? existingToday.work.id : null;
    let createdNewWork = false;

    try {
      if (!targetWorkId) {
        const { work } = await api.createWork(activeSubjectId);
        targetWorkId = work.id;
        createdNewWork = true;
      }

      inlineProgressText.textContent = `Uploading ${files.length} file(s) (${formatSize(totalSize)})...`;
      await api.uploadFiles(targetWorkId!, files, (loaded: number, total: number) => {
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        inlineProgressBar.style.width = `${pct}%`;
        inlineProgressText.textContent =
          pct >= 100
            ? 'Syncing & indexing...'
            : `Uploading ${pct}% · ${formatSize(loaded)} / ${formatSize(total)}`;
      });

      showToast(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'}!`, 'success');
      await refreshAfterMutation();
    } catch (err: any) {
      if (createdNewWork && targetWorkId) {
        try {
          await api.deleteWork(targetWorkId);
        } catch {}
      }
      showToast(err.message || 'Upload failed', 'error');
    } finally {
      inlineProgressWrap.style.display = 'none';
      inlineFileInput.value = '';
    }
  }

  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      inlineFileInput.click();
    }
  });
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) {
      uploadDirectlyToActiveSubject(Array.from(e.dataTransfer.files));
    }
  });
  inlineFileInput.addEventListener('change', () => {
    if (inlineFileInput.files?.length) {
      uploadDirectlyToActiveSubject(Array.from(inlineFileInput.files));
    }
  });

  // Download Subject ZIP
  btnDownloadZip.addEventListener('click', async () => {
    if (!activeSubjectId) return;
    const orig = btnDownloadZip.innerHTML;
    btnDownloadZip.disabled = true;
    try {
      const subjName =
        subjectsBySession.get(activeSessionId || 0)?.find((x) => x.id === activeSubjectId)?.name ||
        'subject';
      showToast(`Preparing ${subjName}.zip...`, 'info');
      const blob = await api.downloadSubject(activeSubjectId, (progress: number, total: number) => {
        if (total > 0) {
          const pct = Math.round((progress / total) * 100);
          btnDownloadZip.innerHTML = `<span class="spinner-inline"></span> ${pct}%`;
        } else {
          btnDownloadZip.innerHTML = `<span class="spinner-inline"></span> Preparing`;
        }
      });
      downloadBlob(blob, `${subjName}.zip`);
      showToast('Download started!', 'success');
    } catch (err: any) {
      showToast(err.message || 'Download failed', 'error');
    } finally {
      btnDownloadZip.innerHTML = orig;
      btnDownloadZip.disabled = false;
    }
  });

  // Backup All
  document.getElementById('btn-backup-all')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-backup-all') as HTMLButtonElement;
    const orig = btn.innerHTML;
    btn.disabled = true;
    try {
      showToast('Preparing full backup...', 'info');
      const blob = await api.downloadAll((progress: number, total: number) => {
        if (total > 0) {
          const pct = Math.round((progress / total) * 100);
          btn.innerHTML = `<span class="spinner-inline"></span> ${pct}%`;
        } else {
          btn.innerHTML = `<span class="spinner-inline"></span> Preparing`;
        }
      });
      downloadBlob(blob, 'labrepo-backup.zip');
      showToast('Backup downloaded!', 'success');
    } catch (err: any) {
      showToast(err.message || 'Backup failed', 'error');
    } finally {
      btn.innerHTML = orig;
      btn.disabled = false;
    }
  });

  async function jumpToCourseworkFile(file: FileItem) {
    let sessId = file.session_id;
    let subjId = file.subject_id;

    if (!sessId || !subjId) {
      // Try finding from worksBySubject cache or getWork
      const wid = file.workId ?? file.work_id;
      if (wid) {
        try {
          const { work } = await api.getWork(wid);
          sessId = work.session_id;
          subjId = work.subject_id;
        } catch {}
      }
    }

    if (sessId && subjId) {
      await selectSubject(sessId, subjId);
      const row = fileStreamEl.querySelector(`.file-row[data-file-id="${file.id}"]`) as HTMLElement | null;
      if (row) {
        fileStreamEl.querySelectorAll('.file-row.is-selected').forEach((r) => r.classList.remove('is-selected'));
        row.classList.add('is-selected');
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      const pathLabel = getSubjectPathLabel(sessId, subjId);
      const workTitle = file.work_title || formatIsoDateHeader(file.createdAt || file.created_at || '');
      await inspector.inspectCourseworkFile(file, `${pathLabel} / ${workTitle}`);
    }
  }

  async function refreshAfterMutation() {
    await Promise.all([
      loadSessionsTree(),
      loadStorageStats(),
      loadRecentAndSearchIndex(),
      loadRecycleBin(),
    ]);
    if (centerMode === 'subject' && activeSessionId && activeSubjectId) {
      const subs = subjectsBySession.get(activeSessionId) || [];
      if (subs.some((x) => x.id === activeSubjectId)) {
        await loadSubjectWorkStream(activeSubjectId);
      } else {
        await restoreOrSelectInitialSubject();
      }
    } else if (centerMode === 'subject') {
      await restoreOrSelectInitialSubject();
    }
    inspector.renderOverviewData(sessions, storageStats, recentFiles);
  }

  // ==========================================================
  // MODALS (New Session, New Subject, New Work, Rename, Quick Upload, Save Shared File)
  // ==========================================================

  // 1. New Session Modal
  const sessionModal = document.getElementById('session-modal')!;
  const sessionNameInput = document.getElementById('session-name-input') as HTMLInputElement;
  const autoDeleteCheck = document.getElementById('auto-delete-check') as HTMLInputElement;
  const autoDeleteWrapper = document.getElementById('auto-delete-date-wrapper')!;
  const autoDeleteDate = document.getElementById('auto-delete-date') as HTMLInputElement;

  function openSessionModal() {
    sessionNameInput.value = '';
    autoDeleteCheck.checked = false;
    autoDeleteWrapper.style.display = 'none';
    const now = new Date();
    const endYear = now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear();
    autoDeleteDate.value = `${endYear}-07-31`;
    sessionModal.style.display = 'flex';
    sessionNameInput.focus();
  }

  document.getElementById('btn-new-session')?.addEventListener('click', openSessionModal);
  document.getElementById('btn-rail-new-session')?.addEventListener('click', openSessionModal);
  document.getElementById('session-modal-cancel')?.addEventListener('click', () => {
    sessionModal.style.display = 'none';
  });
  sessionModal.addEventListener('click', (e) => {
    if (e.target === sessionModal) sessionModal.style.display = 'none';
  });
  autoDeleteCheck.addEventListener('change', () => {
    autoDeleteWrapper.style.display = autoDeleteCheck.checked ? 'block' : 'none';
  });
  document.getElementById('session-modal-save')?.addEventListener('click', async () => {
    const name = sessionNameInput.value.trim();
    if (!name) return showToast('Enter a session name', 'warning');
    try {
      const { session } = await api.createSession(
        name,
        autoDeleteCheck.checked,
        autoDeleteCheck.checked ? autoDeleteDate.value : undefined
      );
      showToast('Session created!', 'success');
      sessionModal.style.display = 'none';
      if (session?.id) {
        expandedSessions.add(session.id);
        activeSessionId = session.id;
      }
      await refreshAfterMutation();
    } catch (err: any) {
      showToast(err.message || 'Failed to create session', 'error');
    }
  });
  sessionNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('session-modal-save')?.click();
    if (e.key === 'Escape') sessionModal.style.display = 'none';
  });

  // 2. New Subject Modal
  let targetSessionForNewSubject: number | null = null;
  const subjectModal = document.getElementById('subject-modal')!;
  const subjectNameInput = document.getElementById('subject-name-input') as HTMLInputElement;

  function openSubjectModal(sessionId: number) {
    targetSessionForNewSubject = sessionId;
    subjectNameInput.value = '';
    subjectModal.style.display = 'flex';
    subjectNameInput.focus();
  }

  document.getElementById('subject-modal-cancel')?.addEventListener('click', () => {
    subjectModal.style.display = 'none';
  });
  subjectModal.addEventListener('click', (e) => {
    if (e.target === subjectModal) subjectModal.style.display = 'none';
  });
  document.getElementById('subject-modal-save')?.addEventListener('click', async () => {
    if (!targetSessionForNewSubject) return;
    const name = subjectNameInput.value.trim();
    if (!name) return showToast('Enter a subject name', 'warning');
    try {
      const { subject } = await api.createSubject(targetSessionForNewSubject, name);
      showToast('Subject created!', 'success');
      subjectModal.style.display = 'none';
      expandedSessions.add(targetSessionForNewSubject);
      await fetchSubjectsForSession(targetSessionForNewSubject);
      if (subject?.id) {
        await selectSubject(targetSessionForNewSubject, subject.id);
      }
      await refreshAfterMutation();
    } catch (err: any) {
      showToast(err.message || 'Failed to create subject', 'error');
    }
  });
  subjectNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('subject-modal-save')?.click();
    if (e.key === 'Escape') subjectModal.style.display = 'none';
  });

  // 3. New Work Modal
  const workModal = document.getElementById('work-modal')!;
  const workModalTitleInput = document.getElementById('new-work-title-input') as HTMLInputElement;
  workModalTitleInput.placeholder = new Date().toISOString().split('T')[0];

  btnNewWork.addEventListener('click', () => {
    if (!activeSubjectId) return;
    workModalTitleInput.value = '';
    workModal.style.display = 'flex';
    workModalTitleInput.focus();
  });
  document.getElementById('work-modal-cancel')?.addEventListener('click', () => {
    workModal.style.display = 'none';
  });
  workModal.addEventListener('click', (e) => {
    if (e.target === workModal) workModal.style.display = 'none';
  });
  document.getElementById('work-modal-save')?.addEventListener('click', async () => {
    if (!activeSubjectId) return;
    const title = workModalTitleInput.value.trim() || undefined;
    try {
      await api.createWork(activeSubjectId, title);
      showToast('Work entry created!', 'success');
      workModal.style.display = 'none';
      await refreshAfterMutation();
    } catch (err: any) {
      showToast(err.message || 'Failed to create work', 'error');
    }
  });
  workModalTitleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('work-modal-save')?.click();
    if (e.key === 'Escape') workModal.style.display = 'none';
  });

  // 4. Rename Modal (Session or Subject)
  let renameTarget: { kind: 'session' | 'subject'; id: number; sessionId?: number } | null = null;
  const renameModal = document.getElementById('rename-modal')!;
  const renameModalTitle = document.getElementById('rename-modal-title')!;
  const renameInput = document.getElementById('rename-input') as HTMLInputElement;

  function openRenameModal(kind: 'session' | 'subject', id: number, currentName: string, sessionId?: number) {
    renameTarget = { kind, id, sessionId };
    renameModalTitle.textContent = kind === 'session' ? 'Rename Session' : 'Rename Subject';
    renameInput.value = currentName;
    renameModal.style.display = 'flex';
    renameInput.focus();
    renameInput.select();
  }

  document.getElementById('rename-cancel')?.addEventListener('click', () => {
    renameModal.style.display = 'none';
  });
  renameModal.addEventListener('click', (e) => {
    if (e.target === renameModal) renameModal.style.display = 'none';
  });
  document.getElementById('rename-save')?.addEventListener('click', async () => {
    if (!renameTarget) return;
    const name = renameInput.value.trim();
    if (!name) return showToast('Name cannot be empty', 'warning');
    try {
      if (renameTarget.kind === 'session') {
        await api.updateSession(renameTarget.id, { name });
        showToast('Session renamed', 'success');
      } else {
        await api.updateSubject(renameTarget.id, name);
        if (renameTarget.sessionId) await fetchSubjectsForSession(renameTarget.sessionId);
        showToast('Subject renamed', 'success');
      }
      renameModal.style.display = 'none';
      await refreshAfterMutation();
    } catch (err: any) {
      showToast(err.message || 'Rename failed', 'error');
    }
  });
  renameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('rename-save')?.click();
    if (e.key === 'Escape') renameModal.style.display = 'none';
  });

  // 5. Quick Upload / Save-from-Circles Modal
  const quickUploadModal = document.getElementById('quick-upload-modal')!;
  const quickUploadTitleEl = document.getElementById('quick-upload-modal-title')!;
  const quickUploadSubEl = document.getElementById('quick-upload-modal-sub')!;
  const qSessionSelect = document.getElementById('qu-session-select') as HTMLSelectElement;
  const qSubjectSelect = document.getElementById('qu-subject-select') as HTMLSelectElement;
  const qNewSubjWrap = document.getElementById('qu-new-subject-wrap')!;
  const qNewSubjInput = document.getElementById('qu-new-subject-input') as HTMLInputElement;
  const qWorkTitleInput = document.getElementById('qu-work-title') as HTMLInputElement;
  const qDropzone = document.getElementById('qu-dropzone')!;
  const qDropzoneWrap = document.getElementById('qu-files-section')!;
  const qFileInput = document.getElementById('qu-file-input') as HTMLInputElement;
  const qSelectedList = document.getElementById('qu-selected-files')!;
  const qProgressWrap = document.getElementById('qu-upload-progress')!;
  const qProgressBar = document.getElementById('qu-progress-bar')!;
  const qProgressText = document.getElementById('qu-progress-text')!;
  const qSaveBtn = document.getElementById('qu-save-btn') as HTMLButtonElement;

  let qSelectedFiles: File[] = [];
  let pendingSharedFileToSave: { id: number; filename: string; blob?: Blob } | null = null;

  qWorkTitleInput.placeholder = new Date().toISOString().split('T')[0];

  async function populateQuickUploadSelects() {
    qSessionSelect.innerHTML = `<option value="">Select session...</option>`;
    sessions.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = String(s.id);
      opt.textContent = s.name;
      qSessionSelect.appendChild(opt);
    });

    if (activeSessionId && sessions.some((s) => s.id === activeSessionId)) {
      qSessionSelect.value = String(activeSessionId);
      await loadQuickUploadSubjects(activeSessionId, activeSubjectId || undefined);
    } else if (sessions.length > 0) {
      qSessionSelect.value = String(sessions[0].id);
      await loadQuickUploadSubjects(sessions[0].id);
    } else {
      qSubjectSelect.innerHTML = `<option value="">Create a session first</option>`;
      qSubjectSelect.disabled = true;
    }
  }

  async function loadQuickUploadSubjects(sessionId: number, preselectSubjectId?: number) {
    qSubjectSelect.disabled = true;
    qSubjectSelect.innerHTML = `<option value="">Loading...</option>`;
    const subs = subjectsBySession.get(sessionId) || (await fetchSubjectsForSession(sessionId));
    qSubjectSelect.innerHTML = `<option value="">Select subject...</option>`;
    subs.forEach((sub) => {
      const opt = document.createElement('option');
      opt.value = String(sub.id);
      opt.textContent = sub.name;
      qSubjectSelect.appendChild(opt);
    });
    const newOpt = document.createElement('option');
    newOpt.value = 'CREATE_NEW';
    newOpt.textContent = '+ Create New Subject';
    qSubjectSelect.appendChild(newOpt);
    qSubjectSelect.disabled = false;

    if (preselectSubjectId && subs.some((x) => x.id === preselectSubjectId)) {
      qSubjectSelect.value = String(preselectSubjectId);
      qNewSubjWrap.style.display = 'none';
    } else if (subs.length > 0) {
      qSubjectSelect.value = String(subs[0].id);
      qNewSubjWrap.style.display = 'none';
    }
  }

  qSessionSelect.addEventListener('change', async () => {
    const sid = Number(qSessionSelect.value);
    qNewSubjWrap.style.display = 'none';
    if (!sid) {
      qSubjectSelect.innerHTML = `<option value="">Select session first...</option>`;
      qSubjectSelect.disabled = true;
      return;
    }
    await loadQuickUploadSubjects(sid);
  });

  qSubjectSelect.addEventListener('change', () => {
    if (qSubjectSelect.value === 'CREATE_NEW') {
      qNewSubjWrap.style.display = 'block';
      qNewSubjInput.focus();
    } else {
      qNewSubjWrap.style.display = 'none';
    }
  });

  function renderQuickSelectedFiles() {
    const total = qSelectedFiles.reduce((s, f) => s + f.size, 0);
    const maxBytes = window.MAX_UPLOAD_SIZE || 1073741824;
    const tooLarge = total > maxBytes;
    qSelectedList.innerHTML =
      qSelectedFiles
        .map(
          (f, i) => `
          <div class="qu-file-item">
            <span class="truncate"><i class="bi bi-file-earmark"></i> ${escapeHtml(f.name)}</span>
            <span class="flex items-center gap-2 shrink-0">
              <span class="font-mono text-caption text-muted">${formatSize(f.size)}</span>
              <button type="button" class="swiss-mini-btn qu-rm-file" data-idx="${i}">×</button>
            </span>
          </div>
        `
        )
        .join('') +
      (qSelectedFiles.length > 0
        ? `<div class="font-mono text-caption mt-2 ${tooLarge ? 'text-danger' : 'text-muted'}">Total: ${formatSize(total)} / ${window.MAX_UPLOAD_SIZE_MB || 1024} MB</div>`
        : '');

    qSelectedList.querySelectorAll('.qu-rm-file').forEach((btn) => {
      btn.addEventListener('click', () => {
        qSelectedFiles.splice(Number((btn as HTMLElement).dataset.idx), 1);
        renderQuickSelectedFiles();
      });
    });
  }

  async function openQuickUploadModal() {
    pendingSharedFileToSave = null;
    quickUploadTitleEl.textContent = 'Upload Coursework';
    quickUploadSubEl.textContent = 'Upload directly to any session and subject.';
    qDropzoneWrap.style.display = 'block';
    qSelectedFiles = [];
    qFileInput.value = '';
    qWorkTitleInput.value = '';
    qNewSubjInput.value = '';
    qProgressWrap.style.display = 'none';
    renderQuickSelectedFiles();
    quickUploadModal.style.display = 'flex';
    await populateQuickUploadSelects();
  }

  async function openSaveSharedModal(sharedFile: { id: number; filename: string; blob?: Blob }) {
    pendingSharedFileToSave = sharedFile;
    quickUploadTitleEl.textContent = 'Save Shared File to Coursework';
    quickUploadSubEl.textContent = `Save "${sharedFile.filename}" from Peers into a session & subject.`;
    qDropzoneWrap.style.display = 'none';
    qSelectedFiles = [];
    qWorkTitleInput.value = '';
    qNewSubjInput.value = '';
    qProgressWrap.style.display = 'none';
    quickUploadModal.style.display = 'flex';
    await populateQuickUploadSelects();
  }

  async function saveSharedDirectlyToActiveSubject(sharedFile: { id: number; filename: string; blob?: Blob }) {
    if (!activeSubjectId) {
      openSaveSharedModal(sharedFile);
      return;
    }
    const targetPath = getSubjectPathLabel(activeSessionId, activeSubjectId);
    showToast(`Saving to ${targetPath}...`, 'info');
    try {
      const blob = sharedFile.blob || (await api.downloadShare(sharedFile.id));
      const file = new File([blob], sharedFile.filename, { type: blob.type });
      const todayStr = new Date().toISOString().split('T')[0];
      const groups = worksBySubject.get(activeSubjectId) || [];
      const existingToday = groups.find((g) => g.work.title === todayStr);
      let workId = existingToday?.work.id;
      if (!workId) {
        const { work } = await api.createWork(activeSubjectId);
        workId = work.id;
      }
      await api.uploadFiles(workId!, [file]);
      showToast(`Saved "${sharedFile.filename}" to ${targetPath}`, 'success');
      await refreshAfterMutation();
    } catch (err: any) {
      showToast(err.message || 'Failed to save file', 'error');
    }
  }

  // Send to Peers Modal
  const sendPeersModal = document.getElementById('send-peers-modal')!;
  const sendPeersFilename = document.getElementById('send-peers-filename')!;
  const sendPeersList = document.getElementById('send-peers-list')!;
  let fileToSendToPeers: FileItem | null = null;

  function openSendPeersModal(file: FileItem) {
    fileToSendToPeers = file;
    sendPeersFilename.textContent = file.filename;
    const friends = circlesDrawer.getAcceptedFriends();
    if (friends.length === 0) {
      sendPeersList.innerHTML = `
        <div class="circles-empty">
          <p class="text-caption text-muted">No connected peers yet.</p>
          <a href="/circles#discover" class="btn btn--secondary-pill btn--sm">Find Peers</a>
        </div>
      `;
    } else {
      sendPeersList.innerHTML = friends
        .map(
          (f) => `
          <button type="button" class="send-peer-row" data-friend-id="${escapeHtml(f.friendId)}" data-username="${escapeHtml(f.username)}">
            <span class="flex items-center gap-3 min-w-0">
              <span class="circles-friend-avatar-txt">${escapeHtml((f.username || '?')[0].toUpperCase())}</span>
              <span class="truncate font-semibold">${escapeHtml(f.username)}</span>
            </span>
            <span class="font-mono text-caption" style="color:#2563eb;">Send →</span>
          </button>
        `
        )
        .join('');

      sendPeersList.querySelectorAll('.send-peer-row').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!fileToSendToPeers) return;
          const el = btn as HTMLButtonElement;
          const fid = el.dataset.friendId!;
          const uname = el.dataset.username || 'peer';
          el.disabled = true;
          try {
            const res = await api.shareExistingFile(fileToSendToPeers.id, fid);
            await circlesDrawer.notifyPeerShare(fid, fileToSendToPeers.filename, res?.share?.id);
            showToast(`Sent "${fileToSendToPeers.filename}" to ${uname}`, 'success');
            sendPeersModal.style.display = 'none';
          } catch (err: any) {
            showToast(err.message || 'Share failed', 'error');
          } finally {
            el.disabled = false;
          }
        });
      });
    }
    sendPeersModal.style.display = 'flex';
  }

  document.getElementById('send-peers-close')?.addEventListener('click', () => {
    sendPeersModal.style.display = 'none';
  });
  sendPeersModal?.addEventListener('click', (e) => {
    if (e.target === sendPeersModal) sendPeersModal.style.display = 'none';
  });

  document.getElementById('btn-topbar-upload')?.addEventListener('click', openQuickUploadModal);
  document.getElementById('qu-cancel-btn')?.addEventListener('click', () => {
    quickUploadModal.style.display = 'none';
  });
  document.getElementById('qu-close-x')?.addEventListener('click', () => {
    quickUploadModal.style.display = 'none';
  });
  let quPointerDownOnOverlay = false;
  quickUploadModal.addEventListener('pointerdown', (e) => {
    quPointerDownOnOverlay = e.target === quickUploadModal;
  });
  quickUploadModal.addEventListener('click', (e) => {
    if (quPointerDownOnOverlay && e.target === quickUploadModal) {
      quickUploadModal.style.display = 'none';
    }
    quPointerDownOnOverlay = false;
  });

  const quSheet = document.getElementById('quick-upload-sheet');
  const quHandle = document.getElementById('qu-sheet-handle');
  if (quSheet && quHandle) {
    let startY = 0;
    let deltaY = 0;
    quHandle.addEventListener('touchstart', (e) => {
      startY = e.touches[0].clientY;
      deltaY = 0;
    }, { passive: true });
    quHandle.addEventListener('touchmove', (e) => {
      deltaY = Math.max(0, e.touches[0].clientY - startY);
      if (deltaY > 0) quSheet.style.transform = `translateY(${deltaY}px)`;
    }, { passive: true });
    quHandle.addEventListener('touchcancel', () => {
      deltaY = 0;
      quSheet.style.transform = '';
    });
    quHandle.addEventListener('touchend', () => {
      quSheet.style.transform = '';
      if (deltaY > 90) quickUploadModal.style.display = 'none';
      deltaY = 0;
    });
  }

  qDropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      qFileInput.click();
    }
  });
  qDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    qDropzone.classList.add('active');
  });
  qDropzone.addEventListener('dragleave', () => qDropzone.classList.remove('active'));
  qDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    qDropzone.classList.remove('active');
    if (e.dataTransfer?.files?.length) {
      qSelectedFiles = [...qSelectedFiles, ...Array.from(e.dataTransfer.files)];
      renderQuickSelectedFiles();
    }
  });
  qFileInput.addEventListener('change', () => {
    if (qFileInput.files?.length) {
      // Do not clear qFileInput.value here: clearing resets lazy content:// File
      // handles on some Android Chrome / WebView builds before upload starts.
      qSelectedFiles = [...qSelectedFiles, ...Array.from(qFileInput.files)];
      renderQuickSelectedFiles();
    }
  });

  qSaveBtn.addEventListener('click', async () => {
    const sessionId = Number(qSessionSelect.value);
    let subjectId = Number(qSubjectSelect.value);
    const isNewSubj = qSubjectSelect.value === 'CREATE_NEW';
    const newSubjName = qNewSubjInput.value.trim();
    const title = qWorkTitleInput.value.trim() || undefined;

    if (!sessionId) return showToast('Please select a session', 'warning');
    if (!subjectId && !isNewSubj) return showToast('Please select a subject', 'warning');
    if (isNewSubj && !newSubjName) return showToast('Enter a subject name', 'warning');

    let filesToUpload = qSelectedFiles;
    if (pendingSharedFileToSave) {
      qSaveBtn.disabled = true;
      qSaveBtn.textContent = 'Preparing...';
      try {
        const blob =
          pendingSharedFileToSave.blob || (await api.downloadShare(pendingSharedFileToSave.id));
        filesToUpload = [new File([blob], pendingSharedFileToSave.filename, { type: blob.type })];
      } catch (err: any) {
        qSaveBtn.disabled = false;
        qSaveBtn.textContent = 'Upload';
        return showToast(err.message || 'Failed to fetch shared file', 'error');
      }
    }

    if (filesToUpload.length === 0) {
      return showToast('Please select at least one file', 'warning');
    }

    const totalSize = filesToUpload.reduce((s, f) => s + f.size, 0);
    const maxBytes = window.MAX_UPLOAD_SIZE || 1073741824;
    if (totalSize > maxBytes) {
      return showToast(`Total size exceeds ${window.MAX_UPLOAD_SIZE_MB || 1024} MB`, 'error');
    }

    qSaveBtn.disabled = true;
    qSaveBtn.textContent = 'Uploading...';
    qProgressWrap.style.display = 'block';
    qProgressBar.style.width = '0%';
    qProgressText.textContent = 'Starting upload...';

    let createdSubjectId: number | null = null;
    let createdWorkId: number | null = null;

    try {
      if (isNewSubj) {
        const { subject } = await api.createSubject(sessionId, newSubjName);
        subjectId = subject.id;
        createdSubjectId = subject.id;
      }

      const { work } = await api.createWork(subjectId, title);
      createdWorkId = work.id;

      await api.uploadFiles(work.id, filesToUpload, (loaded: number, total: number) => {
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        qProgressBar.style.width = `${pct}%`;
        qProgressText.textContent =
          pct >= 100 ? 'Syncing & processing...' : `${pct}% · ${formatSize(loaded)} / ${formatSize(total)}`;
      });

      showToast(
        pendingSharedFileToSave ? 'Saved to coursework!' : 'Files uploaded!',
        'success'
      );
      quickUploadModal.style.display = 'none';
      await selectSubject(sessionId, subjectId);
      await refreshAfterMutation();
    } catch (err: any) {
      if (createdWorkId) {
        try {
          await api.deleteWork(createdWorkId);
        } catch {}
      }
      if (createdSubjectId) {
        try {
          await api.deleteSubject(createdSubjectId);
        } catch {}
      }
      showToast(err.message || 'Upload failed', 'error');
    } finally {
      qSaveBtn.disabled = false;
      qSaveBtn.textContent = 'Upload';
      qProgressWrap.style.display = 'none';
      qFileInput.value = '';
    }
  });
}
