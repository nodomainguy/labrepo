import type { ServerAuthSession } from './types';

export function getAuthSession(locals: App.Locals): ServerAuthSession {
  return (
    locals.authSession ?? {
      userId: null,
      sessionId: null,
      user: null,
      isAdmin: false,
    }
  );
}
