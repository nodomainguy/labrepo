import { useEffect, useState, useCallback } from 'react';

export interface UploadFeedbackSettings {
  animationEnabled: boolean;
  chimeEnabled: boolean;
}

const STORAGE_KEY = 'labrepo_upload_feedback';
const FEEDBACK_EVENT = 'labrepo:upload-feedback';
const SETTINGS_EVENT = 'labrepo:upload-feedback-settings';

const DEFAULT_SETTINGS: UploadFeedbackSettings = {
  animationEnabled: true,
  chimeEnabled: true,
};

let lastTriggerTime = 0;
const BATCH_COOLDOWN_MS = 350;
let sharedAudioCtx: AudioContext | null = null;

export function getUploadFeedbackSettings(): UploadFeedbackSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UploadFeedbackSettings>;
    return {
      animationEnabled:
        typeof parsed.animationEnabled === 'boolean'
          ? parsed.animationEnabled
          : DEFAULT_SETTINGS.animationEnabled,
      chimeEnabled:
        typeof parsed.chimeEnabled === 'boolean'
          ? parsed.chimeEnabled
          : DEFAULT_SETTINGS.chimeEnabled,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function setUploadFeedbackSettings(
  patch: Partial<UploadFeedbackSettings>
): UploadFeedbackSettings {
  const next = { ...getUploadFeedbackSettings(), ...patch };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / private mode errors
    }
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: next }));
  }
  return next;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function playUploadChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    const ctx = sharedAudioCtx;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.55, now);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(4200, now);

    filter.connect(master);
    master.connect(ctx.destination);

    // Staggered glass/liquid chord shimmer (D5, A5, D6, A6)
    const notes = [
      { freq: 587.33, delay: 0.0, peak: 0.13, decay: 0.55, type: 'sine' as OscillatorType },
      { freq: 880.0, delay: 0.045, peak: 0.1, decay: 0.5, type: 'sine' as OscillatorType },
      { freq: 1174.66, delay: 0.095, peak: 0.075, decay: 0.48, type: 'sine' as OscillatorType },
      { freq: 1760.0, delay: 0.14, peak: 0.035, decay: 0.42, type: 'triangle' as OscillatorType },
    ];

    for (const note of notes) {
      const start = now + note.delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = note.type;
      osc.frequency.setValueAtTime(note.freq, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(note.peak, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.decay);

      osc.connect(gain);
      gain.connect(filter);

      osc.start(start);
      osc.stop(start + note.decay + 0.02);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
    }
  } catch {
    // Never break upload UX if browser blocks autoplay
  }
}

/**
 * Call this when a file upload succeeds (100% / confirmed).
 * Automatically respects user settings, reduced motion, and batch cooldown.
 */
export function triggerUploadFeedback(options?: { bypassCooldown?: boolean }): void {
  if (typeof window === 'undefined') return;

  const now = performance.now();
  if (!options?.bypassCooldown && now - lastTriggerTime < BATCH_COOLDOWN_MS) {
    return;
  }
  lastTriggerTime = now;

  const settings = getUploadFeedbackSettings();

  if (settings.chimeEnabled) {
    playUploadChime();
  }

  if (settings.animationEnabled && !prefersReducedMotion()) {
    window.dispatchEvent(new CustomEvent(FEEDBACK_EVENT));
  }
}

export function subscribeUploadFeedback(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener(FEEDBACK_EVENT, handler);
  return () => window.removeEventListener(FEEDBACK_EVENT, handler);
}

export function useUploadFeedbackSettings() {
  const [settings, setSettings] = useState<UploadFeedbackSettings>(DEFAULT_SETTINGS);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    setSettings(getUploadFeedbackSettings());
    setReducedMotion(prefersReducedMotion());

    const onSettingsChange = (e: Event) => {
      const custom = e as CustomEvent<UploadFeedbackSettings>;
      if (custom.detail) setSettings(custom.detail);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setSettings(getUploadFeedbackSettings());
    };

    const mql = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    const onMotionChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);

    window.addEventListener(SETTINGS_EVENT, onSettingsChange);
    window.addEventListener('storage', onStorage);
    if (mql?.addEventListener) {
      mql.addEventListener('change', onMotionChange);
    }

    return () => {
      window.removeEventListener(SETTINGS_EVENT, onSettingsChange);
      window.removeEventListener('storage', onStorage);
      if (mql?.removeEventListener) {
        mql.removeEventListener('change', onMotionChange);
      }
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<UploadFeedbackSettings>) => {
    const next = setUploadFeedbackSettings(patch);
    setSettings(next);
  }, []);

  return {
    settings,
    updateSettings,
    reducedMotion,
  };
}
