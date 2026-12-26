import os from "os";
import path from "path";
import { startTestDatabase } from "./testDatabase.js";

/**
 * Runs once before all test files (in the same process with --runInBand).
 * Never touches the developer's real database: every PG* variable is
 * overwritten to point at the test database before any app module loads.
 */
export default async function globalSetup() {
  Object.assign(process.env, {
    NODE_ENV: "test",
    JWT_SECRET: "test-jwt-secret-not-for-production",
    FRONTEND_URL: "http://localhost:5173",
    EMAIL_USER: "noreply@example.com",
    EMAIL_PASS: "unused",
    RECAPTCHA_SECRET_KEY: "unused",
    FIREBASE_PROJECT_ID: "test",
    FIREBASE_CLIENT_EMAIL: "test@example.com",
    FIREBASE_PRIVATE_KEY: "unused",
    GEMINI_CREATION_API_KEY_1: "unused",
    // Present-but-empty so dotenv never loads real keys from a developer .env.
    GEMINI_CREATION_API_KEY_2: "",
    GROQ_API_KEY: "",
    GEMINI_API_KEYS: "",
    GEMINI_API_KEY: "",
    EMAIL_PROVIDER: "smtp",
    BREVO_API_KEY: "",
    RESEND_API_KEY: "",
    EMAIL_FROM: "",
    EMAIL_FROM_NAME: "",
    TRUST_PROXY: "",
    // Files go to a throwaway folder, never the developer's storage or R2.
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: path.join(os.tmpdir(), `gradix-test-storage-${process.pid}`),
    STORAGE_SIGNING_SECRET: "",
    // Google Classroom: "configured" by default so most tests exercise the real
    // code path; tests for the disabled state unset these for one `describe`.
    GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:5001/api/integrations/google-classroom/callback",
    TOKEN_ENCRYPTION_KEY: "0".repeat(64),
  });
  globalThis.__stopTestDatabase__ = await startTestDatabase();
}
