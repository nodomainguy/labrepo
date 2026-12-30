import type { Request, Response, NextFunction } from 'express';
import { getAuthProvider } from './resolver.js';

const PUBLIC_EXACT_PATHS = new Set<string>(['/health', '/api/auth/gdrive/callback']);
const PUBLIC_PATH_PREFIXES = ['/api/announcements', '/api/public'];

export function isPublicPath(path: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(path)) return true;
  return PUBLIC_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export const authMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  if (isPublicPath(req.path)) {
    next();
    return;
  }

  try {
    const provider = await getAuthProvider();
    const session = await provider.authenticate({
      headers: req.headers,
      query: req.query as Record<string, unknown>,
    });

    if (!session || !session.userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    req.userId = session.userId;
    req.auth = session;
    next();
  } catch (err: any) {
    console.error('[authMiddleware] Authentication failed:', err);
    res.status(401).json({ error: 'Invalid or expired session', details: err?.message });
  }
};
