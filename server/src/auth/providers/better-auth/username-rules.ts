export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 24;

// Letters, digits, dots, underscores; must start & end with alphanumeric; no consecutive dots.
const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._]*[a-z0-9])?$/;

export const RESERVED_USERNAMES = new Set([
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

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeDisplayUsername(raw: string): string {
  return raw.trim();
}

export function getUsernameValidationError(raw: string): string | null {
  const value = normalizeUsername(raw);
  if (!value) {
    return 'Username is required.';
  }
  if (value.length < USERNAME_MIN_LENGTH) {
    return `Username must be at least ${USERNAME_MIN_LENGTH} characters.`;
  }
  if (value.length > USERNAME_MAX_LENGTH) {
    return `Username must be at most ${USERNAME_MAX_LENGTH} characters.`;
  }
  if (value.includes('..')) {
    return 'Username cannot contain consecutive dots.';
  }
  if (!USERNAME_PATTERN.test(value)) {
    return 'Use letters, numbers, dots, or underscores; start and end with a letter or number.';
  }
  if (RESERVED_USERNAMES.has(value)) {
    return 'That username is reserved.';
  }
  return null;
}

export function isValidUsername(raw: string): boolean {
  return getUsernameValidationError(raw) === null;
}
