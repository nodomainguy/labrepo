import { useEffect, useState } from 'react';

interface Announcement {
  id: number;
  title: string;
  message: string;
  url: string | null;
  urlLabel: string | null;
  type: 'info' | 'update' | 'success' | 'warning' | 'maintenance' | 'critical';
  createdAt?: string | null;
  updatedAt?: string | null;
}

const DISMISSED_STORAGE_KEY = 'labrepo_dismissed_announcements_v1';

function getAnnouncementKey(a: Announcement): string {
  const version = a.updatedAt || a.createdAt || '0';
  return `${a.id}:${version}`;
}

function readDismissedKeys(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {
    return new Set();
  }
}

function writeDismissedKeys(keys: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const bounded = Array.from(keys).slice(-100);
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

const TYPE_STYLES: Record<
  string,
  {
    label: string;
    accent: string;
    badgeBg: string;
    badgeBorder: string;
    tint: string;
    icon: string;
  }
> = {
  info: {
    label: 'Info',
    accent: '#2563eb',
    badgeBg: 'rgba(37, 99, 235, 0.1)',
    badgeBorder: 'rgba(37, 99, 235, 0.28)',
    tint: 'rgba(37, 99, 235, 0.04)',
    icon: 'bi-info-circle',
  },
  update: {
    label: 'Update',
    accent: '#059669',
    badgeBg: 'rgba(16, 185, 129, 0.12)',
    badgeBorder: 'rgba(16, 185, 129, 0.3)',
    tint: 'rgba(16, 185, 129, 0.05)',
    icon: 'bi-stars',
  },
  success: {
    label: 'Update',
    accent: '#059669',
    badgeBg: 'rgba(16, 185, 129, 0.12)',
    badgeBorder: 'rgba(16, 185, 129, 0.3)',
    tint: 'rgba(16, 185, 129, 0.05)',
    icon: 'bi-check-circle',
  },
  warning: {
    label: 'Warning',
    accent: '#d97706',
    badgeBg: 'rgba(245, 158, 11, 0.12)',
    badgeBorder: 'rgba(245, 158, 11, 0.32)',
    tint: 'rgba(245, 158, 11, 0.05)',
    icon: 'bi-exclamation-triangle',
  },
  maintenance: {
    label: 'Maintenance',
    accent: '#dc2626',
    badgeBg: 'rgba(220, 38, 38, 0.1)',
    badgeBorder: 'rgba(220, 38, 38, 0.3)',
    tint: 'rgba(220, 38, 38, 0.05)',
    icon: 'bi-wrench-adjustable',
  },
  critical: {
    label: 'Maintenance',
    accent: '#dc2626',
    badgeBg: 'rgba(220, 38, 38, 0.1)',
    badgeBorder: 'rgba(220, 38, 38, 0.3)',
    tint: 'rgba(220, 38, 38, 0.05)',
    icon: 'bi-exclamation-octagon',
  },
};

export default function AnnouncementBanner() {
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setDismissed(readDismissedKeys());
    setHydrated(true);

    let timeoutId: ReturnType<typeof setTimeout>;
    let cancelled = false;

    async function fetchAnnouncements() {
      try {
        const res = await fetch('/api/announcements/active');
        if (res.ok && !cancelled) {
          const data = await res.json();
          if (Array.isArray(data.announcements)) {
            setAnnouncements(data.announcements);
          }
        }
      } catch (err) {
        console.error('Failed to fetch announcements:', err);
      } finally {
        if (!cancelled) {
          timeoutId = setTimeout(fetchAnnouncements, 60000);
        }
      }
    }

    void fetchAnnouncements();
    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, []);

  if (!hydrated) return null;

  const visible = announcements.filter((a) => !dismissed.has(getAnnouncementKey(a)));
  if (visible.length === 0) return null;

  const handleDismiss = (a: Announcement) => {
    const key = getAnnouncementKey(a);
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(key);
      writeDismissedKeys(next);
      return next;
    });
  };

  return (
    <div
      role="region"
      aria-label="Announcements"
      style={{
        position: 'relative',
        zIndex: 'var(--z-announcement)' as any,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {visible.map((a) => {
        const style = TYPE_STYLES[a.type] || TYPE_STYLES.info;
        const safeHref =
          a.url && (a.url.startsWith('https://') || a.url.startsWith('http://') || a.url.startsWith('/'))
            ? a.url
            : null;
        const isExternal = Boolean(safeHref && !safeHref.startsWith('/'));

        return (
          <div
            key={getAnnouncementKey(a)}
            style={{
              width: '100%',
              background: `linear-gradient(${style.tint}, ${style.tint}), var(--color-surface)`,
              borderBottom: '1px solid var(--color-divider)',
              borderLeft: `3px solid ${style.accent}`,
              padding: '9px 16px',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px 14px',
                maxWidth: '1280px',
                margin: '0 auto',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px 10px',
                  flex: '1 1 220px',
                  minWidth: 0,
                  fontSize: '0.84rem',
                  lineHeight: 1.45,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '2px 7px',
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.66rem',
                    fontWeight: 700,
                    letterSpacing: '0.07em',
                    textTransform: 'uppercase',
                    color: style.accent,
                    background: style.badgeBg,
                    border: `1px solid ${style.badgeBorder}`,
                    borderRadius: '2px',
                    flexShrink: 0,
                  }}
                >
                  <i className={`bi ${style.icon}`} aria-hidden="true"></i>
                  {style.label}
                </span>

                <span style={{ fontWeight: 700, color: 'var(--color-ink)', letterSpacing: '-0.01em' }}>
                  {a.title}
                </span>

                <span style={{ color: 'var(--color-ink-muted)', wordBreak: 'break-word' }}>
                  {a.message}
                </span>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  flexShrink: 0,
                  marginLeft: 'auto',
                }}
              >
                {safeHref && (
                  <a
                    href={safeHref}
                    target={isExternal ? '_blank' : undefined}
                    rel={isExternal ? 'noopener noreferrer' : undefined}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      height: '28px',
                      padding: '0 10px',
                      background: 'var(--color-surface)',
                      border: `1px solid ${style.badgeBorder}`,
                      borderRadius: '2px',
                      color: 'var(--color-ink)',
                      fontWeight: 600,
                      fontSize: '0.76rem',
                      textDecoration: 'none',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span>{a.urlLabel || 'Learn more'}</span>
                    <i className={`bi ${isExternal ? 'bi-arrow-up-right' : 'bi-arrow-right'}`} aria-hidden="true"></i>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => handleDismiss(a)}
                  style={{
                    width: '28px',
                    height: '28px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'transparent',
                    border: '1px solid transparent',
                    borderRadius: '2px',
                    cursor: 'pointer',
                    color: 'var(--color-ink-muted)',
                    padding: 0,
                  }}
                  aria-label={`Dismiss announcement: ${a.title}`}
                  title="Dismiss"
                >
                  <i className="bi bi-x-lg" style={{ fontSize: '0.78rem' }} aria-hidden="true"></i>
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
