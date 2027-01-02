import {
  useUploadFeedbackSettings,
  triggerUploadFeedback,
} from './uploadFeedbackStore';

export function UploadFeedbackSettings() {
  const { settings, updateSettings, reducedMotion } = useUploadFeedbackSettings();

  const toggleButtonStyle = (checked: boolean) => ({
    position: 'relative' as const,
    display: 'inline-flex',
    alignItems: 'center',
    width: '40px',
    height: '22px',
    padding: '2px',
    border: `1px solid ${checked ? 'var(--color-ink)' : 'var(--color-divider)'}`,
    background: checked ? 'var(--color-ink)' : 'var(--color-surface-tile)',
    cursor: 'pointer',
    flexShrink: 0,
    transition: 'background 150ms ease, border-color 150ms ease',
  });

  const knobStyle = (checked: boolean) => ({
    display: 'block',
    width: '16px',
    height: '16px',
    background: checked ? 'var(--color-surface)' : 'var(--color-ink-muted)',
    transform: checked ? 'translateX(18px)' : 'translateX(0)',
    transition: 'transform 150ms ease, background 150ms ease',
  });

  return (
    <section
      data-jerk
      style={{
        background: 'var(--color-surface)',
        border: '1px solid var(--color-divider)',
        padding: '24px',
      }}
    >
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
            Upload Feedback
          </h2>
          <p
            style={{
              fontSize: '0.85rem',
              color: 'var(--color-ink-muted)',
              maxWidth: '560px',
              margin: 0,
            }}
          >
            Control visual and audio feedback when a file upload completes.
          </p>
        </div>

        <button
          type="button"
          className="btn btn--secondary-pill btn--sm"
          onClick={() => triggerUploadFeedback({ bypassCooldown: true })}
          disabled={!settings.animationEnabled && !settings.chimeEnabled}
        >
          <i className="bi bi-play-fill" aria-hidden="true"></i>
          Preview
        </button>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          border: '1px solid var(--color-divider)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            padding: '14px 16px',
            borderBottom: '1px solid var(--color-divider)',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <span style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-ink)' }}>
              Upload Completion Animation
            </span>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-ink-muted)' }}>
              Show 4-corner liquid wave and card physics when an upload finishes.
            </span>
            {reducedMotion && (
              <span
                style={{
                  fontSize: '0.75rem',
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--color-ink-muted)',
                  marginTop: '2px',
                }}
              >
                System Reduced Motion is enabled; visual animation is suppressed.
              </span>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.animationEnabled}
            aria-label="Upload Completion Animation"
            onClick={() =>
              updateSettings({ animationEnabled: !settings.animationEnabled })
            }
            style={toggleButtonStyle(settings.animationEnabled)}
          >
            <span style={knobStyle(settings.animationEnabled)} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            padding: '14px 16px',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <span style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-ink)' }}>
              Upload Completion Chime
            </span>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-ink-muted)' }}>
              Play a subtle glass chime sound when an upload finishes.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.chimeEnabled}
            aria-label="Upload Completion Chime"
            onClick={() => updateSettings({ chimeEnabled: !settings.chimeEnabled })}
            style={toggleButtonStyle(settings.chimeEnabled)}
          >
            <span style={knobStyle(settings.chimeEnabled)} />
          </button>
        </div>
      </div>
    </section>
  );
}

export default UploadFeedbackSettings;
