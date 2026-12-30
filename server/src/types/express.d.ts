import type { AuthSession } from '../auth/adapter.js';

declare global {
  namespace Express {
    interface Request {
      userId: string;
      auth?: AuthSession;
    }
  }
}

export {};
