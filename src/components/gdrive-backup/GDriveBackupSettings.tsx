import { useCallback, useEffect, useState } from 'react';
import { api, downloadBlob, formatSize, showToast } from '../../scripts/api';
import { authClient } from '../../auth/client';

type BackupFrequency = 'manual' | 'daily' | 'weekly' | 'monthly';

interface BackupStatus {
  supported: boolean;
  connected: boolean;
  gdriveEmail: string | null;
  frequency: BackupFrequency;
  lastBackupAt: string | null;
  lastBackupStatus: 'ok' | 'error' | null;
  lastBackupError: string | null;
  lastBackupSizeBytes: number | null;
  nextBackupAt: string | null;
  promptPending: boolean;
  localCounts: {
    sessions: number;
    subjects: number;
    works: number;
    files: number;
    totalSizeBytes: number;
  };
}

const FREQUENCY_OPTIONS: Array<{ value: BackupFrequency; label: string; hint: string }> = [
  { value: 'manual', label: 'Only when I click Back Up', hint: 'Manual only (default)' },
  { value: 'daily', label: 'Daily', hint: 'Checks once per day if data changed' },
  { value: 'weekly', label: 'Weekly', hint: 'Checks every 7 days if data changed' },
  { value: 'monthly', label: 'Monthly', hint: 'Checks every 30 days if data changed' },
];

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function GDriveBackupSettings() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [backingUp, setBackingUp] = useState(false);
  const [savingFreq, setSavingFreq] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      await authClient.waitForReady();
      if (!authClient.isSignedIn()) {
        setLoading(false);
        return;
      }
      const data = await api.getGDriveBackupStatus();
      setStatus(data);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Could not load backup status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const onRefresh = () => {
      void loadStatus();
    };
    window.addEventListener('gdrive-status-changed', onRefresh);
    window.addEventListener('labrepo:gdrive-restored', onRefresh);
    return () => {
      window.removeEventListener('gdrive-status-changed', onRefresh);
      window.removeEventListener('labrepo:gdrive-restored', onRefresh);
    };
  }, [loadStatus]);

  const handleBackupNow = async () => {
    setBackingUp(true);
    try {
      const res = await api.runGDriveBackup();
      if (res?.status) setStatus(res.status);
      const counts = res?.backup?.counts;
      showToast(
        counts
          ? `Backup saved (${counts.files} files, ${formatSize(res.backup.sizeBytes)})`
          : 'Backup saved to Google Drive',
        'success',
      );
    } catch (err: any) {
      showToast(err?.message || 'Backup failed', 'error');
      await loadStatus();
    } finally {
      setBackingUp(false);
    }
  };

  const handleFrequencyChange = async (frequency: BackupFrequency) => {
    if (!status || status.frequency === frequency) return;
    setSavingFreq(true);
    try {
      const updated = await api.updateGDriveBackupSettings(frequency);
      setStatus(updated);
      showToast(
        frequency === 'manual'
          ? 'Automatic backups turned off'
          : `Backup schedule set to ${frequency}`,
        'success',
      );
    } catch (err: any) {
      showToast(err?.message || 'Failed to update backup frequency', 'error');
    } finally {
      setSavingFreq(false);
    }
  };

  const handleOpenRestore = () => {
    window.dispatchEvent(new CustomEvent('labrepo:open-gdrive-restore'));
  };

  const handleDownloadSqlite = async () => {
    setDownloading(true);
    try {
      const blob = await api.downloadGDriveBackup();
      downloadBlob(blob, 'labrepo-backup.sqlite');
    } catch (err: any) {
      showToast(err?.message || 'No backup file available to download', 'error');
    } finally {
      setDownloading(false);
    }
  };

  const cardStyle = {
    background: 'var(--color-surface)',
    border: '1px solid var(--color-divider)',
    padding: '24px',
  };

  const canAct = Boolean(status?.supported && status?.connected);

  return (
    <section data-jerk style={cardStyle}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '16px',
          marginBottom: '18px',
          paddingBottom: '14px',
          borderBottom: '1px solid var(--color-divider)',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2
            style={{
              fontSize: '1.15rem',
              fontWeight: 700,
              color: 'var(--color-ink)',
              marginBottom: '4px',
            }}
          >
            Google Drive Mapping Backup
          </h2>
          <p
            style={{
              fontSize: '0.85rem',
              color: 'var(--color-ink-muted)',
              maxWidth: '580px',
              margin: 0,
            }}
          >
            Save a lightweight <code>labrepo-backup.sqlite</code> index of your sessions, subjects, works, and file mappings in your Google Drive so you can restore your library if server data is lost.
          </p>
        </div>

        {status?.lastBackupStatus === 'ok' && (
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
              fontWeight: 700,
              textTransform: 'uppercase',
              padding: '4px 10px',
              border: '1px solid var(--color-success)',
              color: 'var(--color-success)',
            }}
          >
            Synced
          </span>
        )}
        {status?.lastBackupStatus === 'error' && (
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
              fontWeight: 700,
              textTransform: 'uppercase',
              padding: '4px 10px',
              border: '1px solid var(--color-danger)',
              color: 'var(--color-danger)',
            }}
          >
            Error
          </span>
        )}
      </div>

      {loading ? (
        <p style={{ fontSize: '0.85rem', color: 'var(--color-ink-muted)', margin: 0 }}>
          Loading backup status...
        </p>
      ) : error ? (
        <p style={{ fontSize: '0.85rem', color: 'var(--color-danger)', margin: 0 }}>{error}</p>
      ) : !status?.supported ? (
        <div
          style={{
            border: '1px solid var(--color-divider)',
            background: 'var(--color-surface-tile)',
            padding: '14px 16px',
            fontSize: '0.85rem',
            color: 'var(--color-ink-muted)',
          }}
        >
          Google Drive storage driver is not enabled on this server (<code>STORAGE_DRIVER=gdrive</code>).
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {!status.connected && (
            <div
              style={{
                border: '1px solid var(--color-divider)',
                background: 'var(--color-surface-tile)',
                padding: '14px 16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: '0.85rem', color: 'var(--color-ink)' }}>
                Connect your Google Drive to back up or restore your file mappings.
              </span>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => void api.connectGDrive()}
              >
                Connect Google Drive
              </button>
            </div>
          )}

          {/* Status Grid */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              border: '1px solid var(--color-divider)',
            }}
          >
            <div style={{ padding: '12px 14px', borderRight: '1px solid var(--color-divider)', borderBottom: '1px solid var(--color-divider)' }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', textTransform: 'uppercase', color: 'var(--color-ink-muted)' }}>
                Google Account
              </div>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-ink)', marginTop: '4px', wordBreak: 'break-all' }}>
                {status.connected ? status.gdriveEmail || 'Connected' : 'Not connected'}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRight: '1px solid var(--color-divider)', borderBottom: '1px solid var(--color-divider)' }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', textTransform: 'uppercase', color: 'var(--color-ink-muted)' }}>
                Last Backup
              </div>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-ink)', marginTop: '4px' }}>
                {formatDateTime(status.lastBackupAt)}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRight: '1px solid var(--color-divider)', borderBottom: '1px solid var(--color-divider)' }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', textTransform: 'uppercase', color: 'var(--color-ink-muted)' }}>
                Backup Size
              </div>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-ink)', marginTop: '4px' }}>
                {status.lastBackupSizeBytes !== null ? formatSize(status.lastBackupSizeBytes) : '—'}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--color-divider)' }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', textTransform: 'uppercase', color: 'var(--color-ink-muted)' }}>
                Current Library
              </div>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-ink)', marginTop: '4px' }}>
                {status.localCounts.sessions}S · {status.localCounts.subjects}Sub · {status.localCounts.files}F
              </div>
            </div>
          </div>

          {status.lastBackupStatus === 'error' && status.lastBackupError && (
            <div
              style={{
                border: '1px solid var(--color-danger)',
                padding: '10px 14px',
                fontSize: '0.8rem',
                color: 'var(--color-danger)',
              }}
            >
              Last backup failed: {status.lastBackupError}
            </div>
          )}

          {/* Frequency Selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label
              htmlFor="gdrive-backup-frequency"
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--color-ink-muted)',
              }}
            >
              Back up to Google Drive
            </label>
            <select
              id="gdrive-backup-frequency"
              className="input"
              value={status.frequency}
              disabled={savingFreq}
              onChange={(e) => void handleFrequencyChange(e.target.value as BackupFrequency)}
              style={{ maxWidth: '320px' }}
            >
              {FREQUENCY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p style={{ fontSize: '0.78rem', color: 'var(--color-ink-muted)', margin: 0 }}>
              {FREQUENCY_OPTIONS.find((o) => o.value === status.frequency)?.hint}
              {status.frequency !== 'manual' && status.nextBackupAt
                ? ` · Next scheduled: ${formatDateTime(status.nextBackupAt)}`
                : ''}
            </p>
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', paddingTop: '4px' }}>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={!canAct || backingUp}
              onClick={() => void handleBackupNow()}
            >
              <i className="bi bi-cloud-upload" aria-hidden="true"></i>
              {backingUp ? 'Backing up...' : 'Back Up Data Mappings Now'}
            </button>

            <button
              type="button"
              className="btn btn--secondary-pill btn--sm"
              disabled={!canAct}
              onClick={handleOpenRestore}
            >
              <i className="bi bi-cloud-download" aria-hidden="true"></i>
              Restore Backup
            </button>

            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={!canAct || downloading}
              onClick={() => void handleDownloadSqlite()}
            >
              <i className="bi bi-filetype-sql" aria-hidden="true"></i>
              {downloading ? 'Downloading...' : 'Download .sqlite'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export default GDriveBackupSettings;
