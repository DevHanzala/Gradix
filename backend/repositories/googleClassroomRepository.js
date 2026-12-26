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

// ==================== classroom_coursework_links ====================

export const getCourseworkLink = async (assessmentId, courseLinkId) => {
  const { rows } = await db.query(`SELECT * FROM classroom_coursework_links WHERE assessment_id = $1 AND course_link_id = $2`, [
    assessmentId,
    courseLinkId,
  ]);
  return rows[0] || null;
};

export const getCourseworkLinkById = async (id) => {
  const { rows } = await db.query(`SELECT * FROM classroom_coursework_links WHERE id = $1`, [id]);
  return rows[0] || null;
};

export const createCourseworkLink = async ({ assessmentId, courseLinkId, googleCourseworkId, maxPoints, dueAt, syncMode, gradeBasis, gradeMode }) => {
  const { rows } = await db.query(
    `INSERT INTO classroom_coursework_links (assessment_id, course_link_id, google_coursework_id, max_points, due_at, sync_mode, grade_basis, grade_mode)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [assessmentId, courseLinkId, googleCourseworkId, maxPoints, dueAt, syncMode, gradeBasis, gradeMode]
  );
  return rows[0];
};

/** Only the fields present in `fields` are changed; omit a key to leave its column untouched. */
export const updateCourseworkLink = async (id, fields = {}) => {
  const columns = { maxPoints: "max_points", dueAt: "due_at", syncMode: "sync_mode", gradeBasis: "grade_basis", gradeMode: "grade_mode" };
  const sets = [];
  const values = [id];
  for (const [key, column] of Object.entries(columns)) {
    if (fields[key] === undefined) continue;
    values.push(fields[key]);
    sets.push(`${column} = $${values.length}`);
  }
  if (!sets.length) return getCourseworkLinkById(id);
  const { rows } = await db.query(
    `UPDATE classroom_coursework_links SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1 RETURNING *`,
    values
  );
  return rows[0] || null;
};

export const getCourseworkLinkContext = async (id) => {
  const { rows } = await db.query(
    `SELECT ccl.*, gcl.group_id, gcl.google_course_id, gcl.connected_by, a.title AS assessment_title
     FROM classroom_coursework_links ccl
     JOIN google_course_links gcl ON gcl.id = ccl.course_link_id
     JOIN assessments a ON a.id = ccl.assessment_id
     WHERE ccl.id = $1`,
    [id]
  );
  return rows[0] || null;
};

export const listAutomaticCourseworkLinksForAssessment = async (assessmentId) => {
  const { rows } = await db.query(`SELECT id FROM classroom_coursework_links WHERE assessment_id = $1 AND sync_mode = 'automatic'`, [assessmentId]);
  return rows;
};

export const listCourseworkLinksForAssessment = async (assessmentId) => {
  const { rows } = await db.query(
    `SELECT ccl.*, gcl.course_name, gcl.section, gcl.group_id, g.name AS group_name
     FROM classroom_coursework_links ccl
     JOIN google_course_links gcl ON gcl.id = ccl.course_link_id
     JOIN groups g ON g.id = gcl.group_id
     WHERE ccl.assessment_id = $1
     ORDER BY ccl.created_at`,
    [assessmentId]
  );
  return rows;
};

// ==================== classroom_grade_sync_log ====================

export const upsertGradeSyncLog = async ({ courseworkLinkId, studentId, attemptId, status, reason, synced }) => {
  const { rows } = await db.query(
    `INSERT INTO classroom_grade_sync_log (coursework_link_id, student_id, attempt_id, status, reason, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (coursework_link_id, student_id) DO UPDATE SET
       attempt_id = EXCLUDED.attempt_id, status = EXCLUDED.status, reason = EXCLUDED.reason,
       synced_at = EXCLUDED.synced_at, updated_at = NOW()
     RETURNING *`,
    [courseworkLinkId, studentId, attemptId || null, status, reason || null, synced ? new Date() : null]
  );
  return rows[0];
};

export const listGradeSyncLog = async (courseworkLinkId) => {
  const { rows } = await db.query(
    `SELECT gsl.*, u.name AS student_name, u.email AS student_email
     FROM classroom_grade_sync_log gsl JOIN users u ON u.id = gsl.student_id
     WHERE gsl.coursework_link_id = $1 ORDER BY u.name`,
    [courseworkLinkId]
  );
  return rows;
};
