/**
 * 
 */

export interface AuthUser {
    id: string;
    username: string;
    displayName: string;
    email?: string;
    avatarUrl: string;
    role: 'admin' | 'user';
}

export interface AuthSession {
    userId: string;
    sessionId: string;
    user?: AuthUser
}

export interface AuthVerifyInput {
    headers: Record<string, string | string[] | undefined>;
    query?: Record<string, unknown>;
    handshakeAuth?: Record<string, unknown>;
}

export interface AuthProvider {

}