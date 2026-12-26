import db from "../DB/db.js";

export const insertRefreshToken = async (userId, tokenHash, expiresAt) => {
  const { rows } = await db.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING *`,
    [userId, tokenHash, expiresAt]
  );
  return rows[0];
};

export const findRefreshTokenByHash = async (tokenHash) => {
  const { rows } = await db.query(`SELECT * FROM refresh_tokens WHERE token_hash = $1`, [tokenHash]);
  return rows[0] || null;
};

export const revokeRefreshTokenByHash = async (tokenHash, replacedByHash = null) => {
  await db.query(`UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_hash = $2 WHERE token_hash = $1 AND revoked_at IS NULL`, [
    tokenHash,
    replacedByHash,
  ]);
};

/** Reuse-detection: a stolen-and-already-rotated token was presented again. */
export const revokeAllRefreshTokensForUser = async (userId) => {
  await db.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
};
