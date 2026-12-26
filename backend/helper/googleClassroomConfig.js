/**
 * The Google Classroom integration is entirely optional: with GOOGLE_CLIENT_ID unset,
 * every route and job in this feature refuses cleanly and the rest of Gradix is unaffected.
 */
export const hasGoogleClassroomConfig = (env = process.env) => Boolean(env.GOOGLE_CLIENT_ID && String(env.GOOGLE_CLIENT_ID).trim());

/** Settings the integration needs once GOOGLE_CLIENT_ID is set (checked at startup). */
export const missingGoogleClassroomSettings = (env = process.env) => {
  if (!hasGoogleClassroomConfig(env)) return [];
  const missing = ["GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "TOKEN_ENCRYPTION_KEY"].filter(
    (key) => !env[key] || !String(env[key]).trim()
  );
  if (env.TOKEN_ENCRYPTION_KEY && !/^[0-9a-fA-F]{64}$/.test(String(env.TOKEN_ENCRYPTION_KEY).trim())) {
    missing.push("TOKEN_ENCRYPTION_KEY (must be 64 hex characters / 32 bytes)");
  }
  return missing;
};
