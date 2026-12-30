import {
  getConfiguredAdminIds,
  getHeaderValue,
  isConfiguredAdminId,
  parseCookieHeader,
  type AuthProvider,
  type AuthSession,
  type AuthUser,
  type AuthVerifyInput,
} from '../adapter.js';

export const DEV_TEST_USER_ID = 'mock_test_user';

export function getDevAdminId(): string {
  return getConfiguredAdminIds()[0] || 'mock_dev_admin';
}

function buildDevUsers(): AuthUser[] {
  const adminId = getDevAdminId();
  return [
    {
      id: adminId,
      username: 'devadmin',
      displayName: 'Dev Admin',
      email: 'devadmin@local.test',
      avatarUrl: '',
      role: 'admin',
    },
    {
      id: DEV_TEST_USER_ID,
      username: 'testuser',
      displayName: 'Test User',
      email: 'testuser@local.test',
      avatarUrl: '',
      role: 'user',
    },
  ];
}

export class DevAuthProvider implements AuthProvider {
  readonly name = 'dev' as const;
  readonly usesBearerToken = false;

  async authenticate(input: AuthVerifyInput): Promise<AuthSession | null> {
    const cookies = parseCookieHeader(getHeaderValue(input.headers, 'cookie'));
    const roleCookie = cookies.devmode_role;
    const users = buildDevUsers();

    const identity =
      roleCookie === 'testuser'
        ? users[1]
        : users[0];

    return {
      userId: identity.id,
      sessionId: 'mock_session',
      user: identity,
    };
  }

  async getUserById(userId: string): Promise<AuthUser | null> {
    return buildDevUsers().find((u) => u.id === userId) || null;
  }

  async getUsersByIds(userIds: string[]): Promise<AuthUser[]> {
    const idSet = new Set(userIds);
    return buildDevUsers().filter((u) => idSet.has(u.id));
  }

  async listUsers(opts?: { query?: string; limit?: number }): Promise<AuthUser[]> {
    const q = opts?.query?.trim().toLowerCase();
    const all = buildDevUsers().map(({ email: _email, ...pub }) => pub);
    const filtered = !q
      ? all
      : all.filter(
          (u) =>
            u.username.toLowerCase().includes(q) ||
            u.displayName.toLowerCase().includes(q) ||
            u.id.toLowerCase().includes(q)
        );
    return filtered.slice(0, opts?.limit ?? 50);
  }

  async isAdmin(userId: string, preloadedUser?: AuthUser | null): Promise<boolean> {
    if (isConfiguredAdminId(userId) || userId === getDevAdminId()) return true;
    if (preloadedUser) return preloadedUser.role === 'admin';
    return false;
  }
}
