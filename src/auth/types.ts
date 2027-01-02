export type AuthProviderName = 'clerk' | 'better-auth' | 'dev';

export interface ClientAuthUser {
  id: string;
  username?: string;
  displayUsername?: string;
  displayName?: string;
  email?: string;
  emailVerified?: boolean;
  avatarUrl?: string;
  role: 'admin' | 'user';
}

export interface ServerAuthSession {
  userId: string | null;
  sessionId: string | null;
  user: ClientAuthUser | null;
  isAdmin: boolean;
}

export type AuthStateListener = (user: ClientAuthUser | null) => void;

export interface SocketAuthOptions {
  auth?: Record<string, unknown>;
  withCredentials?: boolean;
}

export interface ClientAuthAdapter {
  readonly provider: AuthProviderName;
  /** Resolves once the provider SDK or session check finishes hydrating. */
  waitForReady(): Promise<ClientAuthUser | null>;
  /** Current hydrated user, or null when signed out. */
  getUser(): ClientAuthUser | null;
  /** Convenience helper returning the canonical user ID or null. */
  getUserId(): string | null;
  /** Whether an active session currently exists. */
  isSignedIn(): boolean;
  /** Headers to attach to fetch/XHR requests (Bearer JWT for Clerk, {} for cookie providers). */
  getAuthHeaders(): Promise<Record<string, string>>;
  /** Fetch credentials mode ('include' for cookie providers, 'same-origin' otherwise). */
  getCredentialsMode(): RequestCredentials;
  /** Auth options passed to Socket.IO client io(...). */
  getSocketAuthOptions(): Promise<SocketAuthOptions>;
  /** Decorates redirect/media URLs that cannot send Authorization headers. No-op for cookies. */
  decorateProtectedUrl(url: string): Promise<string>;
  /** Opens sign-in modal or navigates to the sign-in flow. */
  openSignIn(opts?: { redirectTo?: string }): void;
  /** Opens sign-up modal or navigates to the sign-up flow. */
  openSignUp(opts?: { redirectTo?: string }): void;
  /** Signs out the current user. */
  signOut(opts?: { redirectTo?: string }): Promise<void>;
  /** Subscribes to client-side auth state changes. Returns an unsubscribe function. */
  onAuthChange(listener: AuthStateListener): () => void;
}

export function readAuthBootstrap(): ServerAuthSession | null {
  if (typeof document === 'undefined') return null;
  const el = document.getElementById('__labrepo-auth');
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as ServerAuthSession;
  } catch {
    return null;
  }
}

export function appendQueryToken(url: string, token: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}
