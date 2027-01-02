import { baClient } from '../client';

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 24;

const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._]*[a-z0-9])?$/;

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'support',
  'help',
  'labrepo',
  'api',
  'auth',
  'settings',
  'account',
  'login',
  'signin',
  'signup',
  'register',
  'dashboard',
  'circles',
  'peers',
  'status',
  'privacy',
  'terms',
  'about',
  'contact',
  'security',
  'null',
  'undefined',
  'me',
  'user',
  'users',
  'mod',
  'moderator',
]);

export type UsernameCheckState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'taken'
  | 'invalid'
  | 'current'
  | 'error';

export interface UsernameCheckResult {
  state: UsernameCheckState;
  message: string;
  normalized: string;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsernameClient(raw: string): string | null {
  const value = normalizeUsername(raw);
  if (!value) return 'Username is required.';
  if (value.length < USERNAME_MIN_LENGTH) {
    return `Must be at least ${USERNAME_MIN_LENGTH} characters.`;
  }
  if (value.length > USERNAME_MAX_LENGTH) {
    return `Must be at most ${USERNAME_MAX_LENGTH} characters.`;
  }
  if (value.includes('..')) {
    return 'Cannot contain consecutive dots.';
  }
  if (!USERNAME_PATTERN.test(value)) {
    return 'Use letters, numbers, dots, or underscores; start and end with a letter or number.';
  }
  if (RESERVED_USERNAMES.has(value)) {
    return 'That username is reserved.';
  }
  return null;
}

export function mapUsernameErrorCode(err: { code?: string; message?: string; status?: number } | null | undefined): string {
  if (!err) return 'Unable to check username.';
  if (err.status === 429 || err.code === 'RATE_LIMITED') {
    return 'Too many checks — please wait a moment.';
  }
  switch (err.code) {
    case 'USERNAME_IS_ALREADY_TAKEN':
      return 'Already taken. Try another handle.';
    case 'USERNAME_TOO_SHORT':
      return `Must be at least ${USERNAME_MIN_LENGTH} characters.`;
    case 'USERNAME_TOO_LONG':
      return `Must be at most ${USERNAME_MAX_LENGTH} characters.`;
    case 'INVALID_USERNAME':
    case 'INVALID_DISPLAY_USERNAME':
      return 'Use letters, numbers, dots, or underscores; start and end with a letter or number.';
    default:
      return err.message || 'Invalid username.';
  }
}

export function createUsernameAvailabilityChecker(options: {
  debounceMs?: number;
  getCurrentUsername?: () => string | null | undefined;
  onStateChange: (result: UsernameCheckResult) => void;
}) {
  const debounceMs = options.debounceMs ?? 380;
  let timer: number | undefined;
  let seq = 0;

  function cancel() {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    seq++;
  }

  function reset() {
    cancel();
    options.onStateChange({ state: 'idle', message: '', normalized: '' });
  }

  async function runCheck(raw: string, mySeq: number): Promise<UsernameCheckResult> {
    const normalized = normalizeUsername(raw);
    const currentNorm = options.getCurrentUsername?.()
      ? normalizeUsername(options.getCurrentUsername()!)
      : '';

    if (!normalized) {
      const res: UsernameCheckResult = { state: 'idle', message: '', normalized: '' };
      if (mySeq === seq) options.onStateChange(res);
      return res;
    }

    if (currentNorm && normalized === currentNorm) {
      const res: UsernameCheckResult = {
        state: 'current',
        message: 'This is your current username.',
        normalized,
      };
      if (mySeq === seq) options.onStateChange(res);
      return res;
    }

    const validationError = validateUsernameClient(raw);
    if (validationError) {
      const res: UsernameCheckResult = {
        state: 'invalid',
        message: validationError,
        normalized,
      };
      if (mySeq === seq) options.onStateChange(res);
      return res;
    }

    options.onStateChange({
      state: 'checking',
      message: 'Checking availability...',
      normalized,
    });

    try {
      const response = await baClient.isUsernameAvailable({ username: normalized });
      if (mySeq !== seq) {
        return { state: 'idle', message: '', normalized };
      }

      if ((response as any)?.error) {
        const err = (response as any).error;
        const msg = mapUsernameErrorCode(err);
        const state: UsernameCheckState =
          err.status === 429 || err.code === 'RATE_LIMITED' ? 'error' : 'invalid';
        const res: UsernameCheckResult = { state, message: msg, normalized };
        options.onStateChange(res);
        return res;
      }

      const available = Boolean((response as any)?.data?.available);
      const res: UsernameCheckResult = available
        ? { state: 'available', message: `@${normalized} is available.`, normalized }
        : { state: 'taken', message: `@${normalized} is already taken.`, normalized };
      options.onStateChange(res);
      return res;
    } catch (err: any) {
      if (mySeq !== seq) {
        return { state: 'idle', message: '', normalized };
      }
      const res: UsernameCheckResult = {
        state: 'error',
        message: err?.message || 'Unable to verify availability right now.',
        normalized,
      };
      options.onStateChange(res);
      return res;
    }
  }

  function schedule(raw: string) {
    cancel();
    const normalized = normalizeUsername(raw);
    if (!normalized) {
      options.onStateChange({ state: 'idle', message: '', normalized: '' });
      return;
    }

    const currentNorm = options.getCurrentUsername?.()
      ? normalizeUsername(options.getCurrentUsername()!)
      : '';
    if (currentNorm && normalized === currentNorm) {
      options.onStateChange({
        state: 'current',
        message: 'This is your current username.',
        normalized,
      });
      return;
    }

    const validationError = validateUsernameClient(raw);
    if (validationError) {
      options.onStateChange({ state: 'invalid', message: validationError, normalized });
      return;
    }

    const mySeq = ++seq;
    options.onStateChange({ state: 'checking', message: 'Checking availability...', normalized });
    timer = window.setTimeout(() => {
      void runCheck(raw, mySeq);
    }, debounceMs);
  }

  function checkNow(raw: string): Promise<UsernameCheckResult> {
    cancel();
    const mySeq = ++seq;
    return runCheck(raw, mySeq);
  }

  return { schedule, checkNow, reset, cancel };
}
