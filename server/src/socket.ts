import { Server as SocketIOServer } from 'socket.io';
import type { Server as HTTPServer } from 'http';
import { getAuthProvider } from './auth/resolver.js';

let io: SocketIOServer;

function getDefaultCorsOrigins(): string[] {
  const envOrigins = process.env.CORS_ORIGINS;
  if (envOrigins) {
    return envOrigins.split(',').map((o) => o.trim()).filter(Boolean);
  }
  return [
    'http://localhost:4321',
    'http://localhost:3000',
    'http://127.0.0.1:4321',
    'http://127.0.0.1:3000',
  ];
}

export function initSocket(server: HTTPServer, corsOrigins?: string[]) {
  io = new SocketIOServer(server, {
    cors: {
      origin: corsOrigins ?? getDefaultCorsOrigins(),
      methods: ["GET", "POST"],
      credentials: true,
    }
  });

  io.use(async (socket, next) => {
    try {
      const provider = await getAuthProvider();
      const session = await provider.authenticate({
        headers: socket.handshake.headers,
        query: socket.handshake.query as Record<string, unknown>,
        handshakeAuth: socket.handshake.auth as Record<string, unknown>,
      });

      if (!session || !session.userId) {
        return next(new Error('Authentication error: Token missing'));
      }

      (socket as any).userId = session.userId;
      (socket as any).auth = session;
      next();
    } catch (err) {
      console.error('[Socket Auth Error]', err);
      return next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    const userId = (socket as any).userId;
    console.log(`[Socket] User connected: ${userId} (${socket.id})`);
    
    // Join room for this specific user
    socket.join(userId);
    
    // Typing indicators
    socket.on('typing', (data: { friendId: string, isTyping: boolean }) => {
      if (data && data.friendId) {
        socket.to(data.friendId).emit('friend_typing', { friendId: userId, isTyping: data.isTyping });
      }
    });

    socket.on('disconnect', () => {
      console.log(`[Socket] User disconnected: ${userId} (${socket.id})`);
      // Could broadcast offline presence here
    });
  });

  return io;
}

export function getIo(): SocketIOServer {
  if (!io) {
    throw new Error('Socket.io is not initialized');
  }
  return io;
}
