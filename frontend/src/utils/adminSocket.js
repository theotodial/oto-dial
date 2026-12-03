import { io } from 'socket.io-client';
import { viteApiOriginForSockets } from './viteApiBase';

/** Shared Socket.IO options — cap reconnect storms when the API is down. */
export const ADMIN_SOCKET_OPTIONS = {
  path: '/socket.io',
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: 8,
  reconnectionDelay: 2000,
  reconnectionDelayMax: 30000,
  timeout: 10000,
};

/**
 * Create an authenticated admin socket with reconnect caps.
 * Prefer one socket per feature mount; disconnect on unmount.
 */
export function createAdminSocket(token) {
  if (!token) return null;
  return io(viteApiOriginForSockets(import.meta.env.VITE_API_URL || ''), {
    ...ADMIN_SOCKET_OPTIONS,
    auth: { token },
  });
}

export default createAdminSocket;
