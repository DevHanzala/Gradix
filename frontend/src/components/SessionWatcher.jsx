import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { registerNavigate } from "../lib/sessionManager.js";
import { refreshAccessToken } from "../lib/apiClient.js";
import useAuthStore from "../store/authStore.js";

// Comfortably inside the 15-minute access token lifetime: a page that never makes a REST call
// of its own (a live-session host watching only its socket) would otherwise never trigger the
// reactive refresh-on-401 path, and could find its token already stale by the time a dropped
// connection needs to reconnect.
const PROACTIVE_REFRESH_MS = 10 * 60 * 1000;

/** Gives apiClient's 401 handler (a plain module, outside React) a way to navigate, and keeps
 * the access token refreshed in the background while the user is signed in. Renders nothing. */
function SessionWatcher() {
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token);

  useEffect(() => {
    registerNavigate(navigate);
    return () => registerNavigate(null);
  }, [navigate]);

  useEffect(() => {
    if (!token) return undefined;
    const timer = setInterval(() => {
      refreshAccessToken().catch(() => {});
    }, PROACTIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [token]);

  return null;
}

export default SessionWatcher;
