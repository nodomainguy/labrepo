import authClientImpl from '@auth/client-impl';
import type { ClientAuthAdapter } from './types';

export const authClient: ClientAuthAdapter = authClientImpl;
export * from './types';
