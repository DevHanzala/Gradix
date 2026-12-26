import crypto from "crypto";

/**
 * AES-256-GCM for Google OAuth tokens at rest. TOKEN_ENCRYPTION_KEY is 64 hex
 * characters (32 bytes); validated at startup by missingGoogleClassroomSettings.
 * Stored format: "<ivHex>:<authTagHex>:<ciphertextHex>".
 */
const key = () => Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, "hex");

export const encryptToken = (plaintext) => {
  if (!plaintext) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`;
};

export const decryptToken = (stored) => {
  if (!stored) return null;
  const [ivHex, authTagHex, ciphertextHex] = String(stored).split(":");
  if (!ivHex || !authTagHex || !ciphertextHex) throw new Error("Malformed encrypted token");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextHex, "hex")), decipher.final()]).toString("utf8");
};
