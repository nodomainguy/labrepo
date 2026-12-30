import { createClerkClient, verifyToken, type ClerkClient, type User } from '@clerk/backend';
import {
  extractBearerOrQueryToken,
  isConfiguredAdminId,
  type AuthProvider,
  type AuthSession,
  type AuthUser,
  type AuthVerifyInput,
} from '../adapter.js';

function mapClerkUser(user: User): AuthUser {
  const displayName =
    user.firstName && user.lastName
      ? `${user.firstName} ${user.lastName}`
      : user.firstName || user.username || 'Unknown User';
  const username = user.username || displayName;
  const email = user.emailAddresses?.[0]?.emailAddress;
  const isAdmin =
    isConfiguredAdminId(user.id) || user.publicMetadata?.role === 'admin';

  return {
    id: user.id,
    username,
    displayName,
    email,
    avatarUrl: user.imageUrl || '',
    role: isAdmin ? 'admin' : 'user',
  };
}

export class ClerkAuthProvider implements AuthProvider {
  readonly name = 'clerk' as const;
  readonly usesBearerToken = true;
  private client: ClerkClient | null = null;

  private getClient(): ClerkClient {
    if (!this.client) {
      this.client = createClerkClient({
        secretKey: process.env.CLERK_SECRET_KEY || 'dummy_key',
      });
    }
    return this.client;
  }

  async authenticate(input: AuthVerifyInput): Promise<AuthSession | null> {
    const token = extractBearerOrQueryToken(input);
    if (!token) return null;

    const secretKey = process.env.CLERK_SECRET_KEY;
    if (!secretKey) {
      throw new Error('CLERK_SECRET_KEY is required when AUTH_PROVIDER=clerk');
    }

    const payload = await verifyToken(token, { secretKey });
    if (!payload.sub) return null;

    return {
      userId: payload.sub,
      sessionId: typeof payload.sid === 'string' ? payload.sid : undefined,
    };
  }

  async getUserById(userId: string): Promise<AuthUser | null> {
    try {
      const user = await this.getClient().users.getUser(userId);
      return mapClerkUser(user);
    } catch {
      return null;
    }
  }

  async getUsersByIds(userIds: string[]): Promise<AuthUser[]> {
    if (userIds.length === 0) return [];
    const list = await this.getClient().users.getUserList({ userId: userIds });
    return list.data.map(mapClerkUser);
  }

  async listUsers(opts?: { query?: string; limit?: number }): Promise<AuthUser[]> {
    const query = opts?.query?.trim();
    const limit = opts?.limit ?? (query && query.length >= 2 ? 20 : 50);
    const list =
      !query || query.length < 2
        ? await this.getClient().users.getUserList({ limit })
        : await this.getClient().users.getUserList({ query, limit });
    return list.data.map(mapClerkUser);
  }

  async isAdmin(userId: string, preloadedUser?: AuthUser | null): Promise<boolean> {
    if (isConfiguredAdminId(userId)) return true;
    if (preloadedUser) return preloadedUser.role === 'admin';
    const user = await this.getUserById(userId);
    return user?.role === 'admin';
  }
}
