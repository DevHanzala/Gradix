# Session expiry & slow objective extraction — progress

Branch: `fix/session-and-objectives`. Resume here after a context reset: read this file first.

## Status: Part 1 done and committed. Part 2 not started.

## Part 1 — session expiry: what's built

- **Refresh tokens.** Access token shortened to 15 minutes (`ACCESS_TOKEN_TTL` in
  `backend/services/auth.service.js`); a new opaque, rotating refresh token (30 days) is stored
  only as a sha256 hash in a new `refresh_tokens` table and handed to the browser as an httpOnly,
  path-scoped (`/api/auth`) cookie — never readable by JS. `POST /api/auth/refresh` rotates it and
  issues a new access token; `POST /api/auth/logout` revokes it. Reuse of an already-rotated
  (stolen) refresh token revokes every session for that user, not just the one token.
- **Frontend apiClient** (`frontend/src/lib/apiClient.js`): on any 401 (except the auth-free
  endpoints it already skipped), tries one silent `POST /auth/refresh` and retries the original
  request before giving up; concurrent 401s share one refresh call. `SessionWatcher`
  (`frontend/src/components/SessionWatcher.jsx`, mounted once in `App.jsx`) also proactively
  refreshes every 10 minutes regardless of REST activity, because a live-session host's page makes
  no REST calls of its own to ever trigger the reactive path.
- **Never mid-exam/mid-live-session**: `sessionManager.js`'s `handleSessionExpired()` is a no-op on
  an exam-taking (`/assessments/:id/take`) or live-hosting (`/instructor/live/...`) path — those
  pages already have their own retry/offline handling instead of being yanked to `/login`. Fixed a
  real bug in `studentAssessmentStore.js`'s `persistAnswer`: it used to delete a pending answer on
  *any* save failure that wasn't a network error, including a plain 401 — now only `ATTEMPT_CLOSED`
  drops it; everything else (expired token, refresh-also-failed, etc.) stays pending and retries.
  Live-session participants were already immune (they use a separate `liveToken`, not the main JWT);
  the instructor host's socket auth is now a callback re-evaluated on every reconnect
  (`openLiveSocket((cb) => cb({ token: localStorage.getItem("token") }))`) instead of a value
  captured once at mount, so a reconnect after the access token rotates still authenticates.
- **Global 401 → login, with return-to-page**: `handleSessionExpired()` clears local storage,
  shows a translated toast (`auth.sessionExpired`, all 5 languages), and does a React Router
  `navigate("/login", { state: { from } })` instead of the old `window.location.href` hard reload —
  this reuses `Login.jsx`'s existing `goToApp`/`location.state.from` return-to-page logic for free.
- **Notification polling** (`NotificationBell.jsx`): only runs while `token` is truthy, pauses via
  `visibilitychange` while the tab is hidden, and a 401 there is treated as "session just ended",
  not a load error. It already polled every 60s.
- **Backend logging**: `authMiddleware.js`'s `protect` now logs an expired or missing token at
  `console.debug`, not `console.error`; a malformed/forged token still logs as an error. Every 401
  response also carries a `code` (`NO_TOKEN` / `TOKEN_EXPIRED` / `INVALID_TOKEN` / `USER_NOT_FOUND`).
- **Tests**: `backend/tests/sessionExpiry.test.js` (12 tests) — cookie issuance on login/google-auth,
  refresh rotation + the new token actually working, missing/garbage/expired refresh tokens,
  reused-rotated-token theft detection (kills every session), logout revoking + idempotent logout,
  the debug-vs-error logging split, and the literal scenario from the brief: start an attempt, fail
  to save an answer with an expired access token, refresh, retry the exact same save, and confirm in
  the database that the answer is there.
- No new required env var; `ACCESS_TOKEN_TTL`/refresh-token TTLs are constants, not configuration,
  to keep this from becoming another thing a deployment can misconfigure.
- Checks after Part 1: `npm run lint`, `npm run i18n:check`, `npm run build`, `npm test` (full suite)
  all pass — 386 passed, 1 pre-existing skip, 0 failed.

## Part 2 — slow objective extraction: not started yet

Next: read the extraction pipeline (`services/rag/`, `services/learning/`, the objective-extraction
job) end to end, add per-stage timing logs, run it against a 5-page and a 50-page PDF, then fix the
biggest costs (batch embeddings, sample-based extraction for large documents, skip embedding for
prompt-only assessments, worker picks up jobs immediately). Report before/after timings. Frontend:
replace the single spinner on the objectives page with real stage-by-stage progress text, translated.

## Open issues / decisions to revisit if this is picked up again

- None yet for Part 2 (not started). For Part 1: access-token TTL of 15 minutes and refresh TTL of
  30 days are reasonable defaults, not requirements from the brief; revisit if product wants a
  "remember me" style longer/shorter session.
