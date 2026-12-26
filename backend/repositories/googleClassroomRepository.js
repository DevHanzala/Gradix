import db from "../DB/db.js";

// ==================== google_connections ====================

export const getConnectionByUserId = async (userId) => {
  const { rows } = await db.query(`SELECT * FROM google_connections WHERE user_id = $1`, [userId]);
  return rows[0] || null;
};

export const upsertConnection = async ({ userId, googleEmail, encryptedRefreshToken, encryptedAccessToken, accessTokenExpiresAt, grantedScopes }) => {
  const { rows } = await db.query(
    `INSERT INTO google_connections (user_id, google_email, encrypted_refresh_token, encrypted_access_token, access_token_expires_at, granted_scopes, status, last_error, connected_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'connected', NULL, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       google_email = EXCLUDED.google_email,
       encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
       encrypted_access_token = EXCLUDED.encrypted_access_token,
       access_token_expires_at = EXCLUDED.access_token_expires_at,
       granted_scopes = EXCLUDED.granted_scopes,
       status = 'connected',
       last_error = NULL,
       connected_at = NOW(),
       updated_at = NOW()
     RETURNING *`,
    [userId, googleEmail, encryptedRefreshToken, encryptedAccessToken, accessTokenExpiresAt, grantedScopes]
  );
  return rows[0];
};

export const updateConnectionAccessToken = async (userId, { encryptedAccessToken, accessTokenExpiresAt }) => {
  const { rows } = await db.query(
    `UPDATE google_connections SET encrypted_access_token = $2, access_token_expires_at = $3, status = 'connected', last_error = NULL, updated_at = NOW()
     WHERE user_id = $1 RETURNING *`,
    [userId, encryptedAccessToken, accessTokenExpiresAt]
  );
  return rows[0] || null;
};

export const markConnectionNeedsReconnect = async (userId, lastError) => {
  const { rows } = await db.query(
    `UPDATE google_connections SET status = 'needs_reconnect', last_error = $2, updated_at = NOW() WHERE user_id = $1 RETURNING *`,
    [userId, String(lastError || "").slice(0, 500)]
  );
  return rows[0] || null;
};

export const deleteConnection = async (userId) => {
  const { rowCount } = await db.query(`DELETE FROM google_connections WHERE user_id = $1`, [userId]);
  return rowCount > 0;
};

// ==================== google_course_links ====================

export const getCourseLinkByGroupId = async (groupId) => {
  const { rows } = await db.query(`SELECT * FROM google_course_links WHERE group_id = $1`, [groupId]);
  return rows[0] || null;
};

export const getCourseLinkById = async (id) => {
  const { rows } = await db.query(`SELECT * FROM google_course_links WHERE id = $1`, [id]);
  return rows[0] || null;
};

export const getCourseLinkByGoogleCourseId = async (googleCourseId) => {
  const { rows } = await db.query(`SELECT * FROM google_course_links WHERE google_course_id = $1`, [googleCourseId]);
  return rows[0] || null;
};

export const createCourseLink = async ({ groupId, googleCourseId, courseName, section, connectedBy }) => {
  const { rows } = await db.query(
    `INSERT INTO google_course_links (group_id, google_course_id, course_name, section, connected_by, last_synced_at)
     VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING *`,
    [groupId, googleCourseId, courseName, section, connectedBy]
  );
  return rows[0];
};

export const touchCourseLinkSync = async (id) => {
  const { rows } = await db.query(`UPDATE google_course_links SET last_synced_at = NOW() WHERE id = $1 RETURNING *`, [id]);
  return rows[0] || null;
};

// ==================== invited students ====================

/**
 * A student found on a roster with no Gradix account. Pre-verified: Google
 * (via the teacher's classroom.profile.emails grant) already attests this
 * email, so there is no separate "verify your email" step for them.
 */
export const createInvitedStudent = async ({ name, email }) => {
  const { rows } = await db.query(
    `INSERT INTO users (name, email, role, verified, provider, created_at, updated_at)
     VALUES ($1, $2, 'student', TRUE, 'manual', NOW(), NOW())
     RETURNING id, name, email, role, verified, provider, created_at, language_preference`,
    [name.slice(0, 255), email]
  );
  return rows[0];
};

export const listCourseLinksForInstructor = async (userId) => {
  const { rows } = await db.query(
    `SELECT cl.*, g.name AS group_name FROM google_course_links cl JOIN groups g ON g.id = cl.group_id WHERE cl.connected_by = $1 ORDER BY cl.created_at DESC`,
    [userId]
  );
  return rows;
};
