import i18n from "../i18n/index.js";
import toast from "react-hot-toast";

/**
 * Bridges the axios interceptor (a plain module, outside React) to React Router. A
 * <SessionWatcher/> mounted once near the root calls registerNavigate with its `navigate`.
 */
let navigateFn = null;
export const registerNavigate = (fn) => {
  navigateFn = fn;
};

/**
 * A student mid-exam or an instructor hosting a live session must never be bounced to the
 * login page just because their access token happened to expire; apiClient already retries
 * once after a silent refresh, and if that still fails these pages have their own
 * offline/retry handling (answers stay queued; the live socket reconnects by itself).
 */
export const isProtectedSessionPath = (pathname) =>
  /\/assessments\/[^/]+\/take/.test(pathname) || /\/instructor\/live\//.test(pathname);

let expiring = false;

/** Called once, the moment a request's session cannot be renewed. Idempotent. */
export const handleSessionExpired = () => {
  if (expiring) return;
  const path = window.location.pathname;
  if (isProtectedSessionPath(path)) return;
  expiring = true;

  localStorage.removeItem("token");
  localStorage.removeItem("auth-storage");
  toast.error(i18n.t("auth.sessionExpired"));

  const from = path + window.location.search;
  if (navigateFn) {
    navigateFn("/login", { replace: true, state: { from } });
  } else {
    window.location.href = "/login";
  }
  // A fresh login attempt (or a future expiry on another tab) should be able to trigger this again.
  setTimeout(() => {
    expiring = false;
  }, 1000);
};
