import React, { useEffect, useState } from 'react';

interface Announcement {
  id: number;
  title: string;
  message: string;
  url: string | null;
  urlLabel: string | null;
  type: 'info' | 'success' | 'warning' | 'critical';
}

export default function AnnouncementBanner() {
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<Set<number>>(new Set());

  useEffect(() => {
    let timeoutId: NodeJS.Timeout;

    async function fetchAnnouncements() {
      try {
        const res = await fetch('/api/announcements/active');
        if (res.ok) {
          const data = await res.json();
          if (data.announcements) {
            setAnnouncements(data.announcements);
          }
        }
      } catch (err) {
        console.error('Failed to fetch announcements:', err);
      } finally {
        timeoutId = setTimeout(fetchAnnouncements, 60000);
      }
    }

    fetchAnnouncements();
    return () => clearTimeout(timeoutId);
  }, []);

  const visible = announcements.filter((a) => !dismissed.has(a.id));
  if (visible.length === 0) return null;

  return (
    <div style={{ position: 'relative', zIndex: 'var(--z-announcement)' }}>
      {visible.map((a) => {
        const colors: Record<string, { bg: string; accent: string; icon: string }> = {
          info: { bg: 'var(--color-surface)', accent: '#3b82f6', icon: 'bi-info-circle-fill' },
          success: { bg: 'rgba(16, 185, 129, 0.1)', accent: 'var(--color-success)', icon: 'bi-check-circle-fill' },
          warning: { bg: 'rgba(245, 158, 11, 0.1)', accent: 'var(--color-warning)', icon: 'bi-exclamation-triangle-fill' },
          critical: { bg: 'rgba(220, 38, 38, 0.1)', accent: 'var(--color-danger)', icon: 'bi-exclamation-octagon-fill' },
        };
        const c = colors[a.type] || colors.info;
        return (
          <div
            key={a.id}
            style={{
              width: '100%',
              background: `linear-gradient(${c.bg}, ${c.bg}), var(--color-surface)`,
              borderBottom: '1px solid var(--color-divider)',
              borderLeft: `4px solid ${c.accent}`,
              padding: '10px 16px',
              fontSize: '0.85rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                maxWidth: '1240px',
                margin: '0 auto',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', flex: '1 1 200px', minWidth: 0 }}>
                <i className={`bi ${c.icon}`} style={{ fontSize: '1rem', marginTop: '2px', flexShrink: 0, color: c.accent }}></i>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                  <span style={{ fontWeight: 700, color: 'var(--color-ink)', letterSpacing: '-0.01em' }}>
                    {a.title}
                  </span>
                  <span style={{ color: 'var(--color-ink-muted)', lineHeight: 1.45 }}>
                    {a.message}
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, marginLeft: 'auto' }}>
                {a.url && (
                  <a
                    href={a.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '5px 12px',
                      background: 'var(--color-ink)',
                      border: '1px solid var(--color-ink)',
                      color: 'var(--color-surface)',
                      fontWeight: 600,
                      fontSize: '0.78rem',
                      textDecoration: 'none',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <i className="bi bi-arrow-up-right" style={{ fontSize: '0.78rem' }}></i>
                    {a.urlLabel || 'Learn more'}
                  </a>
                )}
                <button
                  onClick={() => setDismissed((prev) => new Set(prev).add(a.id))}
                  style={{
                    background: 'none',
                    border: '1px solid transparent',
                    cursor: 'pointer',
                    padding: '4px 6px',
                    color: 'var(--color-ink-muted)',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                  aria-label="Dismiss"
                >
                  <i className="bi bi-x-lg" style={{ fontSize: '0.85rem' }}></i>
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
