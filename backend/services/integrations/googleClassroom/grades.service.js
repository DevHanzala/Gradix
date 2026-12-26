import db from "../../../DB/db.js";
import { AppError } from "../../../utils/AppError.js";
import { requireAssessmentAccess } from "../../assessmentAccess.js";
import { requireGroup } from "../../group.service.js";
import { notify } from "../../notification.service.js";
import { enqueue } from "../../../jobs/queue.js";
import { ensureAccessToken } from "./oauth.service.js";
import { googleClassroomAdapter } from "./googleApiClient.js";
import { getCourseworkLinkContext, upsertGradeSyncLog, listGradeSyncLog, listAutomaticCourseworkLinksForAssessment } from "../../../repositories/googleClassroomRepository.js";

const isRateLimited = (error) => error.code === 429 || /quota|rate limit/i.test(error.message || "");
const isPermissionDenied = (error) => error.code === 403 || /ProjectPermissionDenied/i.test(error.message || "");

/** Difficulty-adjusted or raw percentage, scaled to the posting's maxPoints and clamped to [0, maxPoints]. */
const computeGrade = (attempt, coursework) => {
  const percentage = coursework.grade_basis === "raw" ? attempt.raw_percentage : attempt.adjusted_percentage;
  if (percentage === null || percentage === undefined) return null;
  const grade = (Number(percentage) / 100) * Number(coursework.max_points);
  return Math.round(Math.max(0, Math.min(Number(coursework.max_points), grade)) * 100) / 100;
};

/**
 * Sends grades for every completed, uniquely-graded attempt on this posting's assessment to its
 * Google Classroom CourseWork. Students not on the Classroom roster (or with no submission there
 * yet) are logged as "not_in_course", never as failures. A 429 marks the run for a retry — the
 * pg-boss job queue backs off and retries automatically (see jobs/definitions/googleClassroom.js);
 * only the final attempt's outcome is reported to the instructor.
 */
export const syncGradesJob = async ({ courseworkLinkId }, ctx = {}) => {
  const coursework = await getCourseworkLinkContext(courseworkLinkId);
  if (!coursework) return { skipped: "missing" };

  const { accessToken } = await ensureAccessToken(coursework.connected_by);
  const [students, submissions, attempts] = await Promise.all([
    googleClassroomAdapter.listStudents({ accessToken, courseId: coursework.google_course_id }),
    googleClassroomAdapter.listStudentSubmissions({
      accessToken,
      courseId: coursework.google_course_id,
      courseWorkId: coursework.google_coursework_id,
    }),
    db.query(
      `SELECT id AS attempt_id, student_id, raw_percentage, adjusted_percentage FROM assessment_attempts
       WHERE assessment_id = $1 AND status = 'completed' AND is_physical_paper = FALSE AND superseded = FALSE`,
      [coursework.assessment_id]
    ).then((r) => r.rows),
  ]);

  const googleUserIdByEmail = new Map(students.map((s) => [String(s.profile?.emailAddress || "").toLowerCase(), s.userId]));
  const submissionByUserId = new Map(submissions.map((s) => [s.userId, s]));
  const { rows: users } = attempts.length
    ? await db.query(`SELECT id, email FROM users WHERE id = ANY($1::int[])`, [attempts.map((a) => a.student_id)])
    : { rows: [] };
  const emailByStudentId = new Map(users.map((u) => [u.id, String(u.email || "").toLowerCase()]));

  let synced = 0;
  let failed = 0;
  let notInCourse = 0;
  let pending = 0;
  let hadRateLimit = false;

  for (const attempt of attempts) {
    const log = (status, reason) =>
      upsertGradeSyncLog({ courseworkLinkId, studentId: attempt.student_id, attemptId: attempt.attempt_id, status, reason, synced: status === "synced" });

    const googleUserId = googleUserIdByEmail.get(emailByStudentId.get(attempt.student_id));
    const submission = googleUserId && submissionByUserId.get(googleUserId);
    if (!submission) {
      notInCourse += 1;
      await log("not_in_course", "This student is not in the linked Google Classroom course.");
      continue;
    }

    const grade = computeGrade(attempt, coursework);
    if (grade === null) {
      pending += 1;
      await log("pending", "This attempt has not been scored yet.");
      continue;
    }

    const assigned = coursework.grade_mode === "assigned";
    try {
      await googleClassroomAdapter.patchGrade({
        accessToken,
        courseId: coursework.google_course_id,
        courseWorkId: coursework.google_coursework_id,
        submissionId: submission.id,
        body: assigned ? { assignedGrade: grade, draftGrade: grade } : { draftGrade: grade },
        updateMask: assigned ? "assignedGrade,draftGrade" : "draftGrade",
      });
      if (assigned) {
        await googleClassroomAdapter.returnSubmission({
          accessToken,
          courseId: coursework.google_course_id,
          courseWorkId: coursework.google_coursework_id,
          submissionId: submission.id,
        });
      }
      synced += 1;
      await log("synced", null);
    } catch (error) {
      failed += 1;
      if (isRateLimited(error)) {
        hadRateLimit = true;
        await log("failed", "Google Classroom rate-limited this request; it will be retried.");
      } else if (isPermissionDenied(error)) {
        await log("failed", "Google Classroom denied access to this coursework (it may no longer belong to this app).");
      } else {
        await log("failed", String(error.message || error).slice(0, 500));
      }
    }
  }

  const isLastAttempt = ctx.attempt && ctx.maxAttempts && ctx.attempt >= ctx.maxAttempts;
  if (hadRateLimit && !isLastAttempt) {
    throw new Error("CLASSROOM_RATE_LIMITED_RETRY");
  }
  await notify(coursework.connected_by, "classroom_grades_synced", {
    assessmentId: coursework.assessment_id,
    title: coursework.assessment_title,
    synced,
    failed,
  });
  return { synced, failed, notInCourse, pending };
};

const requireCourseworkAccess = async (user, courseworkLinkId) => {
  const coursework = await getCourseworkLinkContext(courseworkLinkId);
  if (!coursework) throw new AppError("CLASSROOM_COURSEWORK_NOT_FOUND", 404, "This posting was not found.");
  await requireAssessmentAccess(coursework.assessment_id, user);
  await requireGroup(coursework.group_id, user);
  return coursework;
};

/** Manually triggered sync (also used to retry failures), queued the same way an automatic sync is. */
export const triggerGradeSyncService = async (user, courseworkLinkId) => {
  await requireCourseworkAccess(user, courseworkLinkId);
  await enqueue("classroom.sync-grades", { courseworkLinkId: Number(courseworkLinkId) }, { singletonKey: `coursework-${courseworkLinkId}` });
  return { queued: true };
};

export const getGradeSyncLogService = async (user, courseworkLinkId) => {
  await requireCourseworkAccess(user, courseworkLinkId);
  return listGradeSyncLog(courseworkLinkId);
};

/** Called right after an attempt is scored: queues every "automatic" posting of this assessment. */
export const queueAutomaticGradeSync = async (assessmentId) => {
  const links = await listAutomaticCourseworkLinksForAssessment(assessmentId);
  for (const { id } of links) {
    await enqueue("classroom.sync-grades", { courseworkLinkId: id }, { singletonKey: `coursework-${id}` });
  }
};
