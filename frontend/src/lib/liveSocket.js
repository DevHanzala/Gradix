import { io } from "socket.io-client";

/** Socket.IO runs on the API's origin (VITE_API_URL without the /api path). */
const socketOrigin = () => {
  try {
    return new URL(import.meta.env.VITE_API_URL).origin;
  } catch {
    return window.location.origin;
  }
};

/**
 * Open a live-session socket. auth: { token } for a teacher or { liveToken } for a participant,
 * or a callback(cb) that calls back with one of those. Socket.IO calls a callback-style `auth`
 * fresh before every (re)connection attempt; pass one for a teacher's host/projector socket so
 * a reconnect after their access token has silently refreshed still authenticates (the access
 * token is short-lived; a static object captured once would go stale on a long class).
 * It reconnects by itself; screens refetch their state on every (re)connect.
 */
export const openLiveSocket = (auth) =>
  io(socketOrigin(), { auth, transports: ["websocket", "polling"], reconnectionDelayMax: 5000 });
