import jwt from "jsonwebtoken";
import { AppError } from "../../../utils/AppError.js";
import { hasGoogleClassroomConfig } from "../../../helper/googleClassroomConfig.js";
import { encryptToken, decryptToken } from "../../../helper/tokenCrypto.js";
import { googleClassroomAdapter } from "./googleApiClient.js";
import {
  getConnectionByUserId,
  upsertConnection,
  updateConnectionAccessToken,
  markConnectionNeedsReconnect,
  deleteConnection,
} from "../../../repositories/googleClassroomRepository.js";
import { notify } from "../../notification.service.js";

const STATE_TTL = "5m";
const STATE_PURPOSE = "google-classroom-connect";
// classroom.coursework.students is the only scope that gates a whole feature (posting/grading).
const REQUIRED_SCOPE_SUFFIXES = ["classroom.coursework.students"];

export const requireConfigured = () => {
  if (!hasGoogleClassroomConfig()) {
    throw new AppError("CLASSROOM_DISABLED", 503, "Google Classroom is not configured on this server.");
  }
};

const requireInstructor = (user) => {
  if (user.role !== "instructor") {
    throw new AppError("CLASSROOM_FORBIDDEN", 403, "Only instructors can connect a Google account.");
  }
};

const signState = (userId) => jwt.sign({ uid: userId, purpose: STATE_PURPOSE }, process.env.JWT_SECRET, { expiresIn: STATE_TTL });

const verifyState = (state) => {
  try {
    const decoded = jwt.verify(state, process.env.JWT_SECRET);
    if (decoded.purpose !== STATE_PURPOSE || !Number.isInteger(decoded.uid)) throw new Error("bad state");
    return decoded.uid;
  } catch {
    throw new AppError("INVALID_OAUTH_STATE", 400, "This connection link has expired. Please try again.");
  }
};

const missingScopes = (grantedScopes = []) =>
  REQUIRED_SCOPE_SUFFIXES.filter((suffix) => !grantedScopes.some((scope) => scope.endsWith(suffix)));

/** Called before every Google API call that needs one by roster/coursework/grades services. */
export const ensureAccessToken = async (userId) => {
  requireConfigured();
  const connection = await getConnectionByUserId(userId);
  if (!connection) throw new AppError("CLASSROOM_NOT_CONNECTED", 400, "Connect a Google account first.");
  if (connection.status === "needs_reconnect") {
    throw new AppError("CLASSROOM_RECONNECT_REQUIRED", 409, "Your Google Classroom connection needs to be reconnected.");
  }

  const expiresAt = connection.access_token_expires_at ? new Date(connection.access_token_expires_at) : null;
  const stillFresh = connection.encrypted_access_token && expiresAt && expiresAt.getTime() - Date.now() > 60_000;
  if (stillFresh) return { accessToken: decryptToken(connection.encrypted_access_token), connection };

  try {
    const refreshToken = decryptToken(connection.encrypted_refresh_token);
    const credentials = await googleClassroomAdapter.refreshAccessToken({ refreshToken });
    const updated = await updateConnectionAccessToken(userId, {
      encryptedAccessToken: encryptToken(credentials.access_token),
      accessTokenExpiresAt: credentials.expiry_date ? new Date(credentials.expiry_date) : null,
    });
    return { accessToken: credentials.access_token, connection: updated };
  } catch (error) {
    // Expected every 7 days while the Google Cloud app is in Testing mode, and whenever access is revoked.
    if (String(error?.message || error).includes("invalid_grant") || error?.code === "invalid_grant") {
      await markConnectionNeedsReconnect(userId, "invalid_grant: the connection was revoked or expired.");
      await notify(userId, "classroom_reconnect_needed");
      throw new AppError("CLASSROOM_RECONNECT_REQUIRED", 409, "Your Google Classroom connection needs to be reconnected.");
    }
    throw error;
  }
};

export const getConnectAuthUrlService = async (user) => {
  requireConfigured();
  requireInstructor(user);
  return { url: googleClassroomAdapter.getAuthUrl({ state: signState(user.id) }) };
};

/** Handles the Google redirect. Public endpoint (no session cookie/header arrives with it). */
export const handleOAuthCallbackService = async ({ code, state, error }) => {
  requireConfigured();
  if (error) throw new AppError("OAUTH_DENIED", 400, `Google sign-in was not completed: ${error}`);
  if (!code || !state) throw new AppError("INVALID_OAUTH_CALLBACK", 400, "Missing authorization code.");

  const userId = verifyState(state);
  const tokens = await googleClassroomAdapter.exchangeCode({ code });
  if (!tokens.refresh_token) {
    // Happens if the user had already granted consent and Google skipped `prompt=consent`
    // (should not occur here since we always pass prompt=consent, but fail clearly if it does).
    throw new AppError("NO_REFRESH_TOKEN", 400, "Google did not return a refresh token. Please try connecting again.");
  }
  const { email } = await googleClassroomAdapter.getUserInfo({ accessToken: tokens.access_token });
  const grantedScopes = String(tokens.scope || "").split(/\s+/).filter(Boolean);

  await upsertConnection({
    userId,
    googleEmail: email,
    encryptedRefreshToken: encryptToken(tokens.refresh_token),
    encryptedAccessToken: encryptToken(tokens.access_token),
    accessTokenExpiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
    grantedScopes,
  });
  return { userId, missingScopes: missingScopes(grantedScopes) };
};

export const getConnectionStatusService = async (user) => ({
  enabled: hasGoogleClassroomConfig(),
  connection: await describeConnection(user.id),
});

const describeConnection = async (userId) => {
  const connection = await getConnectionByUserId(userId);
  if (!connection) return null;
  return {
    googleEmail: connection.google_email,
    status: connection.status,
    lastError: connection.status === "needs_reconnect" ? connection.last_error : null,
    connectedAt: connection.connected_at,
    missingScopes: missingScopes(connection.granted_scopes || []),
  };
};

export const disconnectService = async (user) => {
  requireConfigured();
  requireInstructor(user);
  const connection = await getConnectionByUserId(user.id);
  if (!connection) return { disconnected: false };
  try {
    const token = connection.encrypted_refresh_token ? decryptToken(connection.encrypted_refresh_token) : null;
    if (token) await googleClassroomAdapter.revokeToken({ token });
  } catch {
    // Already revoked or expired at Google's end: still remove our copy.
  }
  await deleteConnection(user.id);
  return { disconnected: true };
};
