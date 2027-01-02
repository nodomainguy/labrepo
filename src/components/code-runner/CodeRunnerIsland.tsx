import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { transform } from 'sucrase';
import { api, showToast } from '../../scripts/api';
import { EXT_COLORS } from '../../scripts/dashboard/types';
import { CodeEditor } from './CodeEditor';
import { getCodeRuntimeSpec, MAX_EDITABLE_BYTES } from './runtimeRegistry';
import {
  buildCssSandboxSrcdoc,
  buildHtmlSandboxSrcdoc,
  buildJsSandboxSrcdoc,
  buildPythonSandboxSrcdoc,
  buildSqlSandboxSrcdoc,
} from './sandboxTemplates';
import styles from './CodeRunnerIsland.module.css';

export interface CodeRunnerOpenPayload {
  fileId?: number;
  workId?: number;
  filename: string;
  extension: string;
  contentType?: string;
  content: string;
  isShared?: boolean;
  autoRun?: boolean;
}

type OutputEntry =
  | { kind: 'log'; level: 'log' | 'info' | 'warn' | 'error'; text: string }
  | { kind: 'table'; columns: string[]; values: string[][] }
  | { kind: 'image'; dataUrl: string };

interface RemoteStatus {
  enabled: boolean;
  available: boolean;
  languages: Array<{ language: string; version: string; aliases: string[] }>;
}

const MAX_CLIENT_OUTPUT_ITEMS = 500;
const SPLIT_STORAGE_KEY = 'labrepo_coderunner_split_pct';
const TERMINAL_THEME_STORAGE_KEY = 'labrepo_coderunner_terminal_theme';

function readIsAppDark(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('lp-dark');
}

function readSavedTerminalTheme(): 'auto' | 'light' | 'dark' {
  if (typeof window === 'undefined') return 'auto';
  const raw = window.localStorage.getItem(TERMINAL_THEME_STORAGE_KEY);
  return raw === 'light' || raw === 'dark' ? raw : 'auto';
}

function createRunId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function readSavedSplit(): number {
  if (typeof window === 'undefined') return 54;
  const raw = Number(window.localStorage.getItem(SPLIT_STORAGE_KEY));
  if (Number.isFinite(raw) && raw >= 25 && raw <= 75) return raw;
  return 54;
}

export function CodeRunnerIsland() {
  const [session, setSession] = useState<CodeRunnerOpenPayload | null>(null);
  const [savedContent, setSavedContent] = useState('');
  const [draft, setDraft] = useState('');
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [stdin, setStdin] = useState('');
  const [showStdin, setShowStdin] = useState(false);
  const [allowExternalAssets, setAllowExternalAssets] = useState(false);
  const [mobileTab, setMobileTab] = useState<'code' | 'output'>('code');
  const [hasUnreadOutput, setHasUnreadOutput] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string>('Idle');
  const [statusTone, setStatusTone] = useState<'idle' | 'running' | 'ok' | 'error'>('idle');
  const [isRunning, setIsRunning] = useState(false);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [output, setOutput] = useState<OutputEntry[]>([]);
  const [truncatedNotice, setTruncatedNotice] = useState(false);
  const [sandboxSrcdoc, setSandboxSrcdoc] = useState<string | null>(null);
  const [runSeq, setRunSeq] = useState(0);
  const [saving, setSaving] = useState(false);
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [saveAsName, setSaveAsName] = useState('');
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus | null>(null);
  const [splitPct, setSplitPct] = useState<number>(54);
  const [isResizing, setIsResizing] = useState(false);
  const [isAppDark, setIsAppDark] = useState(false);
  const [terminalThemePref, setTerminalThemePref] = useState<'auto' | 'light' | 'dark'>('auto');

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const watchdogRef = useRef<number | null>(null);

  const spec = useMemo(
    () => getCodeRuntimeSpec(session?.extension || ''),
    [session?.extension],
  );
  const isDirty = Boolean(session && draft !== savedContent);
  const canSave = Boolean(
    session && !session.isShared && session.workId && isDirty && !saving,
  );
  const canSaveAs = Boolean(session && !session.isShared && session.workId && !saving);
  const extColor = EXT_COLORS[(session?.extension || '').toLowerCase()] || '#10b981';

  useEffect(() => {
    setSplitPct(readSavedSplit());
    setTerminalThemePref(readSavedTerminalTheme());
    setIsAppDark(readIsAppDark());
    const observer = new MutationObserver(() => {
      setIsAppDark(readIsAppDark());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  const effectiveTerminalTheme: 'light' | 'dark' =
    terminalThemePref === 'auto' ? (isAppDark ? 'dark' : 'light') : terminalThemePref;

  const toggleTerminalTheme = () => {
    const next: 'light' | 'dark' = effectiveTerminalTheme === 'dark' ? 'light' : 'dark';
    setTerminalThemePref(next);
    try {
      window.localStorage.setItem(TERMINAL_THEME_STORAGE_KEY, next);
    } catch {}
  };

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  const stopRun = useCallback(
    (label = 'Stopped', tone: 'idle' | 'ok' | 'error' = 'idle') => {
      clearWatchdog();
      activeRunIdRef.current = null;
      setSandboxSrcdoc(null);
      setIsRunning(false);
      setStatusLabel(label);
      setStatusTone(tone);
    },
    [clearWatchdog],
  );

  // Lazy-fetch Piston status only when a compiled/remote file opens
  useEffect(() => {
    if (spec.sandboxKind !== 'piston' || remoteStatus !== null) return;
    let cancelled = false;
    api
      .getCodeRunnerStatus()
      .then((res) => {
        if (!cancelled) setRemoteStatus(res);
      })
      .catch(() => {
        if (!cancelled) setRemoteStatus({ enabled: false, available: false, languages: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [spec.sandboxKind, remoteStatus]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<CodeRunnerOpenPayload>).detail;
      if (!detail) return;
      if (detail.content.length > MAX_EDITABLE_BYTES) {
        showToast('File is too large for in-browser editing (max 1 MB).', 'warning');
        return;
      }
      stopRun('Idle', 'idle');
      setSession(detail);
      setSavedContent(detail.content);
      setDraft(detail.content);
      setCursor({ line: 1, col: 1 });
      setSaveAsName(detail.filename);
      setOutput([]);
      setTruncatedNotice(false);
      setDurationMs(null);
      setExitCode(null);
      setShowSaveAs(false);
      setShowStdin(false);
      setHasUnreadOutput(false);
      setMobileTab('code');
    };

    const onClear = () => {
      stopRun('Idle', 'idle');
      setSession(null);
      setOutput([]);
      setTruncatedNotice(false);
      setHasUnreadOutput(false);
    };

    window.addEventListener('preview-code', onOpen);
    window.addEventListener('clear-code', onClear);
    return () => {
      window.removeEventListener('preview-code', onOpen);
      window.removeEventListener('clear-code', onClear);
    };
  }, [stopRun]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // Drag-to-resize splitter between Editor (left) and Output (right)
  useEffect(() => {
    if (!isResizing) return;
    const onMove = (e: MouseEvent) => {
      const el = workspaceRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.min(75, Math.max(25, ((e.clientX - rect.left) / rect.width) * 100));
      setSplitPct(pct);
    };
    const onUp = () => {
      setIsResizing(false);
      setSplitPct((current) => {
        try {
          window.localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(current * 10) / 10));
        } catch {}
        return current;
      });
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isResizing]);

  // Verified postMessage listener for opaque-origin sandbox iframes
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || data.source !== 'labrepo-sandbox') return;
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      if (!activeRunIdRef.current || data.runId !== activeRunIdRef.current) return;

      if (data.type === 'log') {
        const level =
          data.level === 'warn' || data.level === 'error' || data.level === 'info'
            ? data.level
            : 'log';
        setOutput((prev) =>
          prev.length >= MAX_CLIENT_OUTPUT_ITEMS
            ? prev
            : [...prev, { kind: 'log', level, text: String(data.text ?? '') }],
        );
        if (mobileTab === 'code') setHasUnreadOutput(true);
      } else if (data.type === 'table' && Array.isArray(data.columns) && Array.isArray(data.values)) {
        setOutput((prev) =>
          prev.length >= MAX_CLIENT_OUTPUT_ITEMS
            ? prev
            : [...prev, { kind: 'table', columns: data.columns, values: data.values }],
        );
      } else if (
        data.type === 'image' &&
        typeof data.dataUrl === 'string' &&
        data.dataUrl.startsWith('data:image/png;base64,')
      ) {
        setOutput((prev) =>
          prev.length >= MAX_CLIENT_OUTPUT_ITEMS
            ? prev
            : [...prev, { kind: 'image', dataUrl: data.dataUrl }],
        );
      } else if (data.type === 'status') {
        setStatusLabel(String(data.text ?? 'Running...'));
        setStatusTone('running');
      } else if (data.type === 'truncated') {
        setTruncatedNotice(true);
      } else if (data.type === 'done') {
        clearWatchdog();
        setIsRunning(false);
        setDurationMs(typeof data.durationMs === 'number' ? data.durationMs : null);
        setStatusLabel(data.ok === false ? 'Error' : 'Done');
        setStatusTone(data.ok === false ? 'error' : 'ok');
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [clearWatchdog, mobileTab]);

  useEffect(() => () => clearWatchdog(), [clearWatchdog]);

  const handleRun = useCallback(async () => {
    if (!session) return;
    setOutput([]);
    setTruncatedNotice(false);
    setDurationMs(null);
    setExitCode(null);
    setHasUnreadOutput(false);
    setMobileTab('output');

    if (spec.runtime === 'none') {
      setStatusLabel('Edit only');
      setStatusTone('idle');
      setOutput([
        {
          kind: 'log',
          level: 'info',
          text: `Live execution is not available for .${session.extension}. You can edit and save changes directly.`,
        },
      ]);
      return;
    }

    if (spec.runtime === 'json') {
      try {
        const parsed = JSON.parse(draft);
        setDraft(JSON.stringify(parsed, null, 2));
        setStatusLabel('Valid JSON');
        setStatusTone('ok');
        setOutput([{ kind: 'log', level: 'info', text: 'Valid JSON (formatted).' }]);
      } catch (err: any) {
        setStatusLabel('Invalid JSON');
        setStatusTone('error');
        setOutput([{ kind: 'log', level: 'error', text: err?.message || 'Invalid JSON' }]);
      }
      return;
    }

    if (spec.runtime === 'markdown') {
      setStatusLabel('Rendered');
      setStatusTone('ok');
      return;
    }

    if (spec.runtime === 'remote' && spec.remoteLanguage) {
      setIsRunning(true);
      setStatusLabel('Running in Piston...');
      setStatusTone('running');
      try {
        const res = await api.executeRemoteCode({
          language: spec.remoteLanguage,
          code: draft,
          stdin,
          filename: session.filename,
        });
        const entries: OutputEntry[] = [];
        if (res.compile?.stderr) {
          entries.push({ kind: 'log', level: 'error', text: `[compile] ${res.compile.stderr}` });
        } else if (res.compile?.stdout) {
          entries.push({ kind: 'log', level: 'info', text: `[compile] ${res.compile.stdout}` });
        }
        if (res.run?.stdout) {
          entries.push({ kind: 'log', level: 'log', text: res.run.stdout });
        }
        if (res.run?.stderr) {
          entries.push({ kind: 'log', level: 'error', text: res.run.stderr });
        }
        if (entries.length === 0) {
          entries.push({ kind: 'log', level: 'info', text: '(Program finished with no output)' });
        }
        setOutput(entries);
        setDurationMs(typeof res.durationMs === 'number' ? res.durationMs : null);
        setExitCode(typeof res.run?.code === 'number' ? res.run.code : null);
        const failed = (res.compile?.code ?? 0) !== 0 || (res.run?.code ?? 0) !== 0;
        setStatusLabel(
          res.run?.signal
            ? `Terminated (${res.run.signal})`
            : failed
              ? `Exited ${res.run?.code ?? res.compile?.code}`
              : 'Done',
        );
        setStatusTone(failed || res.run?.signal ? 'error' : 'ok');
      } catch (err: any) {
        setOutput([{ kind: 'log', level: 'error', text: err?.message || 'Execution failed' }]);
        setStatusLabel('Error');
        setStatusTone('error');
      } finally {
        setIsRunning(false);
      }
      return;
    }

    // Browser-sandboxed iframe runtimes (JS, TS, HTML, CSS, Python, SQL)
    clearWatchdog();
    const runId = createRunId();
    activeRunIdRef.current = runId;

    let srcdoc = '';
    if (spec.runtime === 'js') {
      srcdoc = buildJsSandboxSrcdoc({ runId, code: draft });
    } else if (spec.runtime === 'ts') {
      try {
        const compiled = transform(draft, { transforms: ['typescript'] }).code;
        srcdoc = buildJsSandboxSrcdoc({ runId, code: compiled });
      } catch (err: any) {
        activeRunIdRef.current = null;
        setStatusLabel('Syntax error');
        setStatusTone('error');
        setOutput([{ kind: 'log', level: 'error', text: err?.message || 'TypeScript transpile error' }]);
        return;
      }
    } else if (spec.runtime === 'html') {
      srcdoc = buildHtmlSandboxSrcdoc({ runId, html: draft, allowExternalAssets });
    } else if (spec.runtime === 'css') {
      srcdoc = buildCssSandboxSrcdoc({ runId, css: draft });
    } else if (spec.runtime === 'python') {
      srcdoc = buildPythonSandboxSrcdoc({ runId, code: draft, stdin });
    } else if (spec.runtime === 'sql') {
      srcdoc = buildSqlSandboxSrcdoc({ runId, sql: draft });
    }

    const visual = spec.sandboxKind === 'preview';
    setIsRunning(!visual);
    setStatusLabel(visual ? 'Rendered' : 'Running...');
    setStatusTone(visual ? 'ok' : 'running');
    setRunSeq((n) => n + 1);
    setSandboxSrcdoc(srcdoc);

    if (!visual) {
      const timeoutMs = spec.timeoutMs ?? 5000;
      watchdogRef.current = window.setTimeout(() => {
        stopRun(`Timed out (${Math.round(timeoutMs / 1000)}s)`, 'error');
        setOutput((prev) => [
          ...prev,
          {
            kind: 'log',
            level: 'error',
            text: `Execution stopped after ${Math.round(timeoutMs / 1000)}s timeout (sandbox killed).`,
          },
        ]);
      }, timeoutMs);
    }
  }, [session, spec, draft, stdin, allowExternalAssets, clearWatchdog, stopRun]);

  const performSave = useCallback(
    async (targetFilename: string) => {
      if (!session || session.isShared || !session.workId) return;
      const cleanName = targetFilename.trim();
      if (!cleanName) {
        showToast('Filename cannot be empty', 'warning');
        return;
      }

      setSaving(true);
      try {
        const file = new File([draft], cleanName, {
          type: session.contentType || 'text/plain',
        });
        await api.uploadFiles(session.workId, [file], undefined, { silentFeedback: true });
        setSavedContent(draft);
        setSession((prev) => (prev ? { ...prev, filename: cleanName } : prev));
        setShowSaveAs(false);
        showToast(`Saved "${cleanName}"`, 'success');
        window.dispatchEvent(new CustomEvent('labrepo:file-updated', { detail: { workId: session.workId } }));
      } catch (err: any) {
        showToast(err?.message || 'Failed to save changes', 'error');
      } finally {
        setSaving(false);
      }
    },
    [session, draft],
  );

  const handleSave = useCallback(() => {
    if (!canSave || !session) return;
    void performSave(session.filename);
  }, [canSave, session, performSave]);

  const handleCopyOutput = async () => {
    const text = output
      .map((entry) => {
        if (entry.kind === 'log') return entry.text;
        if (entry.kind === 'table') {
          return [entry.columns.join('\t'), ...entry.values.map((r) => r.join('\t'))].join('\n');
        }
        return '[image plot]';
      })
      .join('\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Output copied', 'success');
    } catch {
      showToast('Failed to copy output', 'error');
    }
  };

  const handleCloseToPreview = () => {
    if (isDirty && !window.confirm('Discard unsaved edits?')) return;
    stopRun('Idle', 'idle');
    setSession(null);
    window.dispatchEvent(new CustomEvent('close-code-runner'));
  };

  if (!session) return null;

  const isVisualPreview = spec.runtime === 'html' || spec.runtime === 'css';
  const pistonReady =
    spec.sandboxKind !== 'piston' || Boolean(remoteStatus?.enabled && remoteStatus?.available);
  const lineCount = draft.split('\n').length;

  const statusDotClass =
    statusTone === 'running'
      ? `${styles.statusDot} ${styles.statusDotRunning}`
      : statusTone === 'ok'
        ? `${styles.statusDot} ${styles.statusDotOk}`
        : statusTone === 'error'
          ? `${styles.statusDot} ${styles.statusDotError}`
          : styles.statusDot;

  const sandboxBadgeClass =
    spec.sandboxKind === 'piston'
      ? `${styles.sandboxBadge} ${styles.sandboxBadgePiston}`
      : spec.sandboxKind === 'none'
        ? `${styles.sandboxBadge} ${styles.sandboxBadgeNone}`
        : `${styles.sandboxBadge} ${styles.sandboxBadgeBrowser}`;

  return (
    <div className={styles.root}>
      {/* Modern Top Toolbar */}
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <button
            type="button"
            className={styles.backBtn}
            onClick={handleCloseToPreview}
            title="Back to read-only preview"
          >
            <i className="bi bi-arrow-left" aria-hidden="true"></i>
            <span>Preview</span>
          </button>

          <div className={styles.fileIdentity}>
            <span className={styles.langDot} style={{ background: extColor }} />
            <span className={styles.fileName} title={session.filename}>
              {session.filename}
            </span>
            <span className={styles.langLabel}>{spec.label}</span>
          </div>

          <span className={sandboxBadgeClass}>
            <span className={styles.badgeDot} />
            {spec.sandboxKind === 'piston'
              ? 'Piston Sandbox'
              : spec.sandboxKind === 'none'
                ? 'Edit Only'
                : 'Browser Sandbox'}
          </span>

          {isDirty && (
            <span className={styles.unsavedPill}>
              <span className={styles.badgeDot} />
              Unsaved
            </span>
          )}
        </div>

        <div className={styles.toolbarRight}>
          {spec.supportsStdin && (
            <button
              type="button"
              className={`${styles.toolBtn} ${showStdin ? styles.toolBtnActive : ''}`}
              onClick={() => setShowStdin((v) => !v)}
              title="Toggle program stdin"
            >
              <i className="bi bi-terminal" aria-hidden="true"></i>
              <span>Stdin</span>
            </button>
          )}

          {isVisualPreview && (
            <label
              className={styles.cdnToggle}
              title="Allow external HTTPS images, fonts, or stylesheets in HTML preview"
            >
              <input
                type="checkbox"
                checked={allowExternalAssets}
                onChange={(e) => setAllowExternalAssets(e.target.checked)}
              />
              <span>Ext CDN</span>
            </label>
          )}

          {(canSaveAs || isDirty) && (
            <div className={styles.toolGroup}>
              {canSaveAs && (
                <>
                  <button
                    type="button"
                    className={styles.toolBtn}
                    disabled={!canSave}
                    onClick={handleSave}
                    title="Save changes (Ctrl/Cmd + S)"
                  >
                    <i className="bi bi-floppy" aria-hidden="true"></i>
                    <span>{saving ? 'Saving...' : 'Save'}</span>
                  </button>
                  <button
                    type="button"
                    className={styles.toolBtn}
                    onClick={() => {
                      setSaveAsName(session.filename);
                      setShowSaveAs((v) => !v);
                    }}
                    title="Save as a new copy"
                  >
                    <span>Save As</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className={styles.toolBtn}
                disabled={!isDirty}
                onClick={() => setDraft(savedContent)}
                title="Reset to saved content"
              >
                <i className="bi bi-arrow-counterclockwise" aria-hidden="true"></i>
              </button>
            </div>
          )}

          {isRunning ? (
            <button
              type="button"
              className={styles.stopBtn}
              onClick={() => stopRun('Stopped', 'idle')}
            >
              <span className={styles.spinnerDot} />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              className={styles.runBtn}
              disabled={spec.sandboxKind === 'piston' && !pistonReady}
              onClick={() => void handleRun()}
              title="Run code (Ctrl/Cmd + Enter)"
            >
              <i className="bi bi-play-fill" aria-hidden="true"></i>
              <span>Run</span>
              <span className={styles.runKbd}>Ctrl↵</span>
            </button>
          )}
        </div>
      </div>

      {/* Notices */}
      {session.isShared && (
        <div className={`${styles.noticeStrip} ${styles.noticeWarn}`}>
          <i className="bi bi-shield-exclamation" aria-hidden="true"></i>
          <span>Shared file — runs isolated with no access to your account or files. Save is disabled (use Save to Coursework first).</span>
        </div>
      )}

      {spec.sandboxKind === 'piston' && (
        <div
          className={`${styles.noticeStrip} ${
            remoteStatus !== null && !pistonReady ? styles.noticeDanger : ''
          }`}
        >
          <i
            className={`bi ${pistonReady ? 'bi-shield-check' : 'bi-exclamation-circle'}`}
            aria-hidden="true"
          ></i>
          <span>
            {remoteStatus === null
              ? 'Checking isolated Piston sandbox...'
              : pistonReady
                ? 'Isolated server sandbox (Piston, no network). Code is not saved or logged.'
                : 'Compiled sandbox is offline (start Docker Compose with --profile code-runner and set CODE_RUNNER_API_URL). Editing and saving still work.'}
          </span>
        </div>
      )}

      {showSaveAs && (
        <div className={styles.saveAsBar}>
          <span className={styles.langLabel}>Save copy as</span>
          <input
            type="text"
            className={styles.saveAsInput}
            value={saveAsName}
            onChange={(e) => setSaveAsName(e.target.value)}
            placeholder="new-filename.ext"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') void performSave(saveAsName);
              if (e.key === 'Escape') setShowSaveAs(false);
            }}
          />
          <button
            type="button"
            className={styles.runBtn}
            disabled={saving}
            onClick={() => void performSave(saveAsName)}
          >
            Save Copy
          </button>
          <button
            type="button"
            className={styles.toolBtn}
            onClick={() => setShowSaveAs(false)}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Narrow / Mobile Switcher */}
      <div className={styles.mobileTabs}>
        <button
          type="button"
          className={`${styles.mobileTabBtn} ${mobileTab === 'code' ? styles.mobileTabActive : ''}`}
          onClick={() => setMobileTab('code')}
        >
          <i className="bi bi-code-slash" aria-hidden="true"></i>
          <span>Code</span>
        </button>
        <button
          type="button"
          className={`${styles.mobileTabBtn} ${mobileTab === 'output' ? styles.mobileTabActive : ''}`}
          onClick={() => {
            setMobileTab('output');
            setHasUnreadOutput(false);
          }}
        >
          <i className="bi bi-terminal" aria-hidden="true"></i>
          <span>Output</span>
          {hasUnreadOutput && <span className={styles.statusDotOk} style={{ width: 6, height: 6, borderRadius: 999 }} />}
        </button>
      </div>

      {/* Main Split Workspace — Editor ALWAYS Left, Output ALWAYS Right on >= 680px */}
      <div
        ref={workspaceRef}
        className={styles.workspace}
        style={{ '--cr-split': `${splitPct}%` } as React.CSSProperties}
      >
        {/* LEFT PANE: Editor */}
        <div
          className={`${styles.editorPane} ${
            mobileTab === 'output' ? styles.paneHiddenNarrow : ''
          }`}
        >
          <div className={styles.paneHeader}>
            <span className={styles.paneHeaderTitle}>
              <i className="bi bi-code-square" aria-hidden="true"></i>
              <span>Editor</span>
            </span>
            <span className={styles.paneHeaderMeta}>
              <span className={styles.metricPill}>{lineCount} lines</span>
              <span className={styles.metricPill}>{draft.length} chars</span>
            </span>
          </div>

          <div className={styles.editorBody}>
            <CodeEditor
              value={draft}
              extension={session.extension}
              onChange={setDraft}
              onRun={() => void handleRun()}
              onSave={handleSave}
              onCursorChange={setCursor}
            />
          </div>

          {showStdin && spec.supportsStdin && (
            <div className={styles.stdinDrawer}>
              <div className={styles.stdinLabel}>
                <span>Program Stdin (one input per line)</span>
                <button
                  type="button"
                  className={styles.miniIconBtn}
                  onClick={() => setStdin('')}
                >
                  Clear
                </button>
              </div>
              <textarea
                className={styles.stdinTextarea}
                value={stdin}
                onChange={(e) => setStdin(e.target.value)}
                rows={3}
                placeholder="Enter input lines..."
              />
            </div>
          )}

          <div className={styles.editorFooter}>
            <span>
              Ln {cursor.line}, Col {cursor.col}
            </span>
            <span>UTF-8 · Ctrl/Cmd+S Save · Ctrl/Cmd+Enter Run</span>
          </div>
        </div>

        {/* Draggable Split Resizer */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize editor and output panes"
          className={`${styles.resizer} ${isResizing ? styles.resizerActive : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            setIsResizing(true);
          }}
        >
          <span className={styles.resizerGrip} />
        </div>

        {/* RIGHT PANE: Output / Live Preview */}
        <div
          className={`${styles.outputPane} ${
            effectiveTerminalTheme === 'dark' ? styles.termDark : styles.termLight
          } ${mobileTab === 'code' ? styles.paneHiddenNarrow : ''}`}
        >
          <div className={styles.paneHeader}>
            <span className={styles.paneHeaderTitle}>
              <span className={statusDotClass} />
              <span>{isVisualPreview || spec.runtime === 'markdown' ? 'Preview' : 'Output'}</span>
            </span>
            <span className={styles.paneHeaderMeta}>
              <span className={styles.metricPill}>{statusLabel}</span>
              {durationMs !== null && (
                <span className={styles.metricPill}>{durationMs} ms</span>
              )}
              {exitCode !== null && (
                <span className={styles.metricPill}>exit {exitCode}</span>
              )}
              {spec.runtime !== 'markdown' && (
                <button
                  type="button"
                  className={styles.miniIconBtn}
                  onClick={toggleTerminalTheme}
                  title={
                    effectiveTerminalTheme === 'dark'
                      ? 'Switch terminal to light mode'
                      : 'Switch terminal to dark mode'
                  }
                  aria-label={
                    effectiveTerminalTheme === 'dark'
                      ? 'Switch terminal to light mode'
                      : 'Switch terminal to dark mode'
                  }
                >
                  <i
                    className={`bi ${effectiveTerminalTheme === 'dark' ? 'bi-sun' : 'bi-moon-stars'}`}
                    aria-hidden="true"
                  ></i>
                </button>
              )}
              {output.length > 0 && (
                <button
                  type="button"
                  className={styles.miniIconBtn}
                  onClick={() => void handleCopyOutput()}
                  title="Copy output"
                >
                  <i className="bi bi-clipboard" aria-hidden="true"></i>
                </button>
              )}
              <button
                type="button"
                className={styles.miniIconBtn}
                onClick={() => {
                  setOutput([]);
                  setTruncatedNotice(false);
                }}
                title="Clear output"
              >
                <i className="bi bi-trash3" aria-hidden="true"></i>
              </button>
            </span>
          </div>

          <div
            className={`${styles.outputBody} ${
              spec.runtime === 'markdown' || isVisualPreview ? styles.outputBodyLightSurface : ''
            }`}
          >
            {spec.runtime === 'markdown' ? (
              <div className={styles.markdownPreview}>
                <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                  {draft}
                </ReactMarkdown>
              </div>
            ) : isVisualPreview && sandboxSrcdoc ? (
              <div className={styles.visualPreviewWrap}>
                <iframe
                  key={runSeq}
                  ref={iframeRef}
                  title="Sandboxed HTML/CSS Preview"
                  sandbox="allow-scripts"
                  srcDoc={sandboxSrcdoc}
                  className={styles.visualIframe}
                />
                {output.length > 0 && (
                  <div className={styles.visualConsole}>
                    {output.map((entry, idx) =>
                      entry.kind === 'log' ? (
                        <div
                          key={idx}
                          className={`${styles.logLine} ${
                            entry.level === 'error'
                              ? styles.logError
                              : entry.level === 'warn'
                                ? styles.logWarn
                                : styles.logDefault
                          }`}
                        >
                          {entry.text}
                        </div>
                      ) : null,
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className={styles.consoleStream}>
                {output.length === 0 ? (
                  <div className={styles.emptyOutput}>
                    <div className={styles.emptyIcon}>
                      <i className="bi bi-terminal" aria-hidden="true"></i>
                    </div>
                    <div className={styles.emptyTitle}>Ready to execute</div>
                    <div className={styles.emptyHint}>
                      Click <strong>Run</strong> or press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to run in an isolated sandbox.
                    </div>
                  </div>
                ) : (
                  output.map((entry, idx) => {
                    if (entry.kind === 'log') {
                      const cls =
                        entry.level === 'error'
                          ? `${styles.logLine} ${styles.logError}`
                          : entry.level === 'warn'
                            ? `${styles.logLine} ${styles.logWarn}`
                            : entry.level === 'info'
                              ? `${styles.logLine} ${styles.logInfo}`
                              : `${styles.logLine} ${styles.logDefault}`;
                      return (
                        <pre key={idx} className={cls}>
                          {entry.text}
                        </pre>
                      );
                    }
                    if (entry.kind === 'table') {
                      return (
                        <div key={idx} className={styles.tableWrap}>
                          <table className={styles.sqlTable}>
                            <thead>
                              <tr>
                                {entry.columns.map((c, ci) => (
                                  <th key={ci}>{c}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {entry.values.map((row, ri) => (
                                <tr key={ri}>
                                  {row.map((val, ci) => (
                                    <td key={ci}>{val}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    }
                    return (
                      <img
                        key={idx}
                        src={entry.dataUrl}
                        alt="Generated plot"
                        className={styles.plotImg}
                      />
                    );
                  })
                )}
                {truncatedNotice && (
                  <div className={styles.truncatedBanner}>
                    Output truncated at 500 items / 256 KB to keep the browser responsive.
                  </div>
                )}
              </div>
            )}

            {/* Hidden execution iframe for non-visual sandboxed runtimes */}
            {!isVisualPreview && sandboxSrcdoc && (
              <iframe
                key={runSeq}
                ref={iframeRef}
                title="Isolated Code Execution Sandbox"
                sandbox="allow-scripts"
                srcDoc={sandboxSrcdoc}
                style={{ display: 'none' }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default CodeRunnerIsland;
