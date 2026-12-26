import axios from "axios";
import { requestStarted, requestFinished, isWakeError, markWaking, WAKE_RETRY } from "./serverWake.js";
import { handleSessionExpired } from "./sessionManager.js";

const API_BASE_URL =
  import.meta.env.VITE_API_URL;

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  // Carries the httpOnly refresh-token cookie on every request; only /auth/refresh and
  // /auth/logout actually read it server-side, but axios needs this set instance-wide.
  withCredentials: true,
});

// Waking-up detection and retry while the free-tier server starts (see serverWake.js).
apiClient.interceptors.request.use((config) => {
  requestStarted();
  return config;
});
apiClient.interceptors.response.use(
  (response) => {
    requestFinished();
    return response;
  },
  async (error) => {
    requestFinished();
    const config = error.config;
    // Retry when the server is not up yet. Only GETs, or any request that never reached it.
    const safe = config && (config.method === "get" || !error.response);
    if (safe && isWakeError(error) && (config.__wakeRetries || 0) < WAKE_RETRY.attempts) {
      config.__wakeRetries = (config.__wakeRetries || 0) + 1;
      markWaking();
      await new Promise((r) => setTimeout(r, WAKE_RETRY.delayMs));
      return apiClient(config);
    }
    return Promise.reject(error);
  }
);


/**
 * Attach token automatically (if present)
 */
apiClient.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("token");

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  },
  (error) => Promise.reject(error)
);

const AUTH_FREE_ENDPOINTS = [
  "/auth/login",
  "/auth/signup",
  "/auth/google-auth",
  "/auth/verify",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/resend-verification",
  "/auth/refresh",
  "/auth/logout",
  // Live-session participants (often guests) are not logged in; a 401 there means "join again".
  "/live/me",
  "/live/join",
];

/**
 * A burst of requests (notifications, a dashboard's widgets, ...) can all 401 for the same
 * expired access token within the same tick; they share one /auth/refresh call instead of
 * each firing their own. Exported so SessionWatcher can also call it proactively, well before
 * the access token actually expires (see its PROACTIVE_REFRESH_MS) — a live-session host's
 * socket, for instance, makes no REST calls of its own to ever trigger the reactive 401 path.
 */
let refreshPromise = null;
export const refreshAccessToken = () => {
  if (!refreshPromise) {
    refreshPromise = apiClient
      .post("/auth/refresh", {}, { __isAuthRefresh: true })
      .then((res) => {
        const token = res.data.token;
        localStorage.setItem("token", token);
        return token;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
};

/**
 * Handle 401 globally: try one silent token refresh before giving up, so an access token
 * expiring never means much more than one extra round trip to the browser's open tab. Only
 * if the refresh itself fails (the refresh cookie is also gone or revoked) is the session
 * actually over.
 */
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config || {};
    const isAuthFree = config.__isAuthRefresh || AUTH_FREE_ENDPOINTS.some((endpoint) => config.url?.includes(endpoint));

    if (error.response?.status !== 401 || isAuthFree) {
      return Promise.reject(error);
    }

    if (!config.__retriedAfterRefresh) {
      config.__retriedAfterRefresh = true;
      try {
        const token = await refreshAccessToken();
        config.headers.Authorization = `Bearer ${token}`;
        return apiClient(config);
      } catch {
        // Falls through: the refresh token is gone too, so this really is a session expiry.
      }
    }

    handleSessionExpired();
    return Promise.reject(error);
  }
);

export default apiClient;
