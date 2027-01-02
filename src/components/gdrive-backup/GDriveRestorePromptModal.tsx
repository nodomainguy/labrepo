import { useCallback, useEffect, useState } from 'react';
import { api, formatSize, showToast } from '../../scripts/api';
import { authClient } from '../../auth/client';

interface InspectResult {
  state: 'empty' | 'data_only' | 'backup_and_data';
  hasLocalData: boolean;
  localCounts: {
    sessions: number;
    subjects: number;
    works: number;
    files: number;
    totalSizeBytes: number;
  };
  driveFileCount: number;
  backup: {
    fileId: string;
    fileSizeBytes: number;
    createdAt: string;
    sourceGdriveEmail: string | null;
    schemaVersion: string;
    suggestedFrequency: string;
    counts: {
      sessions: number;
      subjects: number;
      works: number;
      files: number;
      totalSizeBytes: number;
    };
    missingInDriveCount: number;
    unmappedInDriveCount: number;
  } | null;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function GDriveRestorePromptModal() {
  const [open, setOpen] = useState(false);
  const [openedFromPrompt, setOpenedFromPrompt] = useState(false);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [importUnmapped, setImportUnmapped] = useState(false);
  const [inspect, setInspect] = useState<InspectResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const openAndInspect = useCallback(async (fromPrompt: boolean) => {
    setOpenedFromPrompt(fromPrompt);
    setError(null);
    setImportUnmapped(false);
    setLoading(true);
    if (!fromPrompt) {
      setOpen(true);
      setInspect(null);
    }

    try {
      const result: InspectResult = await api.inspectGDriveBackup();
      if (result.state === 'empty') {
        if (!fromPrompt) {
          setOpen(false);
          showToast('No LabRepo backup or files found in Google Drive.', 'info');
        }
        return;
      }
      setInspect(result);
      setImportUnmapped(result.state === 'data_only');
      setOpen(true);
    } catch (err: any) {
      if (!fromPrompt) {
        setError(err?.message || 'Failed to inspect Google Drive');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const checkOnMount = async () => {
      const path = window.location.pathname;
      const params = new URLSearchParams(window.location.search);
      const justConnected = params.get('gdrive') === 'connected';
      if (!justConnected && !path.startsWith('/dashboard')) return;

      try {
        await authClient.waitForReady();
        if (cancelled || !authClient.isSignedIn()) return;
        const status = await api.getGDriveBackupStatus();
        if (cancelled || !status?.supported || !status?.connected) return;
        if (justConnected || status.promptPending) {
          await openAndInspect(true);
        }
      } catch {
        // Silent — never block dashboard load if Drive inspection isn't applicable
      }
    };

    void checkOnMount();

    const onManualOpen = () => {
      void openAndInspect(false);
    };
    window.addEventListener('labrepo:open-gdrive-restore', onManualOpen);
    return () => {
      cancelled = true;
      window.removeEventListener('labrepo:open-gdrive-restore', onManualOpen);
    };
  }, [openAndInspect]);

  const handleImport = async () => {
    if (!inspect) return;
    setRestoring(true);
    setError(null);
    try {
      const res = await api.restoreGDriveBackup({
        importUnmapped: inspect.state === 'data_only' ? true : importUnmapped,
      });
      const s = res?.summary;
      showToast(
        s
          ? `Restored ${s.importedSessions} session(s), ${s.importedSubjects} subject(s), ${s.importedFiles} file(s)${s.skippedMissing ? ` (${s.skippedMissing} missing on Drive)` : ''}`
          : 'Backup restored successfully',
        'success',
      );
      setOpen(false);
      window.dispatchEvent(new CustomEvent('labrepo:gdrive-restored', { detail: s }));
      if (window.location.pathname.startsWith('/dashboard')) {
        window.setTimeout(() => window.location.reload(), 600);
      }
    } catch (err: any) {
      setError(err?.message || 'Restore failed');
    } finally {
      setRestoring(false);
    }
  };

  const handleDismiss = async () => {
    setOpen(false);
    if (openedFromPrompt) {
      try {
        await api.dismissGDriveRestorePrompt();
      } catch {
        // Non-fatal
      }
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gdrive-restore-modal-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        background: 'rgba(9, 9, 11, 0.62)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '520px',
          background: 'var(--color-surface)',
          border: '1px solid var(--color-divider)',
          padding: '24px',
          color: 'var(--color-ink)',
        }}
      >
        <div
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '10px',
            fontWeight: 700,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
            color: 'var(--color-primary)',
            marginBottom: '6px',
          }}
        >
          Google Drive Recovery
        </div>

        <h2
          id="gdrive-restore-modal-title"
          style={{ fontSize: '1.2rem', fontWeight: 700, margin: '0 0 8px' }}
        >
          {inspect?.state === 'backup_and_data'
            ? inspect.hasLocalData
              ? 'Backup Mappings Found on Google Drive'
              : 'Backup Mappings & Data Found'
            : inspect?.state === 'data_only'
              ? 'Existing LabRepo Files Found on Drive'
              : 'Checking Google Drive...'}
        </h2>

        {loading && !inspect ? (
          <p style={{ fontSize: '0.88rem', color: 'var(--color-ink-muted)', margin: '12px 0' }}>
            Scanning your Google Drive <code>labrepo</code> folder for backup mappings...
          </p>
        ) : inspect?.state === 'backup_and_data' && inspect.backup ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p style={{ fontSize: '0.88rem', color: 'var(--color-ink-muted)', margin: 0 }}>
              {inspect.hasLocalData
                ? 'A backup mapping file was found in your connected Drive. Merge any missing items into your account or keep things as they are.'
                : 'Your connected Google Drive already contains a LabRepo mapping backup and files. Would you like to import them or start fresh?'}
            </p>

            <div
              style={{
                border: '1px solid var(--color-divider)',
                background: 'var(--color-surface-tile)',
                padding: '12px 14px',
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '8px',
                fontSize: '0.82rem',
              }}
            >
              <div>
                <div style={{ color: 'var(--color-ink-muted)', fontSize: '11px' }}>Backed up</div>
                <strong>{formatDateTime(inspect.backup.createdAt)}</strong>
              </div>
              <div>
                <div style={{ color: 'var(--color-ink-muted)', fontSize: '11px' }}>Backup size</div>
                <strong>{formatSize(inspect.backup.fileSizeBytes)}</strong>
              </div>
              <div>
                <div style={{ color: 'var(--color-ink-muted)', fontSize: '11px' }}>Contents</div>
                <strong>
                  {inspect.backup.counts.sessions} sessions · {inspect.backup.counts.subjects} subjects
                </strong>
              </div>
              <div>
                <div style={{ color: 'var(--color-ink-muted)', fontSize: '11px' }}>Files</div>
                <strong>
                  {inspect.backup.counts.files} ({formatSize(inspect.backup.counts.totalSizeBytes)})
                </strong>
              </div>
            </div>

            {inspect.backup.missingInDriveCount > 0 && (
              <p style={{ fontSize: '0.8rem', color: 'var(--color-warning)', margin: 0 }}>
                {inspect.backup.missingInDriveCount} file(s) listed in the backup are no longer present in Drive and will be skipped.
              </p>
            )}

            {inspect.backup.unmappedInDriveCount > 0 && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={importUnmapped}
                  onChange={(e) => setImportUnmapped(e.target.checked)}
                />
                <span>
                  Also import {inspect.backup.unmappedInDriveCount} newer file(s) found in Drive that were not in the backup
                </span>
              </label>
            )}
          </div>
        ) : inspect?.state === 'data_only' ? (
          <p style={{ fontSize: '0.88rem', color: 'var(--color-ink-muted)', margin: '0 0 8px' }}>
            Found <strong>{inspect.driveFileCount}</strong> file(s) inside your Google Drive <code>labrepo</code> folder without a <code>labrepo-backup.sqlite</code> file. You can rebuild your sessions, subjects, and works from their folder paths or start fresh.
          </p>
        ) : null}

        {error && (
          <p style={{ fontSize: '0.82rem', color: 'var(--color-danger)', margin: '12px 0 0' }}>
            {error}
          </p>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            marginTop: '20px',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: '0.75rem', color: 'var(--color-ink-muted)' }}>
            {openedFromPrompt ? 'You can always restore later from Settings.' : ''}
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={restoring}
              onClick={() => void handleDismiss()}
            >
              {openedFromPrompt ? 'Start Fresh' : 'Cancel'}
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={loading || restoring || !inspect}
              onClick={() => void handleImport()}
            >
              {restoring
                ? 'Importing...'
                : inspect?.state === 'data_only'
                  ? 'Rebuild Library'
                  : inspect?.hasLocalData
                    ? 'Merge Backup'
                    : 'Import Backup'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default GDriveRestorePromptModal;
