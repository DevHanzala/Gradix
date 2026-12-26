import db from "../../../DB/db.js";
import { AppError } from "../../../utils/AppError.js";
import { requireAssessmentAccess } from "../../assessmentAccess.js";
import { getExamSettingsService, enrollGroupService } from "../../assessment.service.js";
import { requireGroup } from "../../group.service.js";
import { translate, normalizeLanguage } from "../../../helper/i18n.js";
import { ensureAccessToken } from "./oauth.service.js";
import { googleClassroomAdapter } from "./googleApiClient.js";
import {
  getCourseLinkById,
  getCourseworkLink,
  createCourseworkLink,
  updateCourseworkLink,
  listCourseworkLinksForAssessment,
} from "../../../repositories/googleClassroomRepository.js";

const appUrl = (path) => `${process.env.FRONTEND_URL || ""}${path}`;

const computeMaxPoints = async (assessmentId) => {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(question_count * positive_marks), 0)::float AS max_points FROM question_blocks WHERE assessment_id = $1`,
    [assessmentId]
  );
  return rows[0].max_points || 100;
};

/** Classroom interprets dueDate/dueTime as UTC; windowEnd is already a UTC ISO string. */
const toDueDateTime = (windowEndIso) => {
  if (!windowEndIso) return {};
  const d = new Date(windowEndIso);
  return {
    dueDate: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() },
    dueTime: { hours: d.getUTCHours(), minutes: d.getUTCMinutes() },
  };
};

/**
 * Posts (or re-posts) an assessment as a CourseWork item on one or more linked
 * courses. Enrolls the linked group's students in the assessment first, so
 * everyone who opens the Classroom link is already enrolled on Gradix.
 */
export const postToClassroomService = async (user, assessmentId, { courseLinkIds, syncMode, gradeBasis, gradeMode } = {}) => {
  const ids = Array.isArray(courseLinkIds) ? courseLinkIds.map((id) => Number.parseInt(id, 10)).filter(Number.isInteger) : [];
  if (!ids.length) throw new AppError("INVALID_COURSE_LINKS", 400, "Choose at least one linked class.");

  const assessment = await requireAssessmentAccess(assessmentId, user);
  const settings = await getExamSettingsService(assessment.id, user);
  const maxPoints = await computeMaxPoints(assessment.id);
  const { dueDate, dueTime } = toDueDateTime(settings.windowEnd);
  const language = normalizeLanguage(user.language);
  const description = translate(language, "classroom.courseworkDescription", {
    url: appUrl(`/student/assessments/${assessment.id}/take`),
  });

  const results = [];
  for (const courseLinkId of ids) {
    const link = await getCourseLinkById(courseLinkId);
    if (!link) {
      results.push({ courseLinkId, error: "CLASSROOM_LINK_NOT_FOUND" });
      continue;
    }
    await requireGroup(link.group_id, user);
    const enrolled = await enrollGroupService(assessment.id, link.group_id, user);
    const { accessToken } = await ensureAccessToken(link.connected_by);

    let coursework = await getCourseworkLink(assessment.id, link.id);
    if (coursework) {
      const body = { title: assessment.title, description, maxPoints, ...(dueDate ? { dueDate, dueTime } : {}) };
      await googleClassroomAdapter.patchCourseWork({
        accessToken,
        courseId: link.google_course_id,
        courseWorkId: coursework.google_coursework_id,
        body,
        updateMask: "title,description,maxPoints,dueDate,dueTime",
      });
      coursework = await updateCourseworkLink(coursework.id, {
        maxPoints,
        dueAt: settings.windowEnd || null,
        syncMode,
        gradeBasis,
        gradeMode,
      });
    } else {
      const created = await googleClassroomAdapter.createCourseWork({
        accessToken,
        courseId: link.google_course_id,
        body: {
          title: assessment.title,
          description,
          workType: "ASSIGNMENT",
          state: "PUBLISHED",
          maxPoints,
          materials: [{ link: { url: appUrl(`/student/assessments/${assessment.id}/take`) } }],
          ...(dueDate ? { dueDate, dueTime } : {}),
          assigneeMode: "ALL_STUDENTS",
        },
      });
      coursework = await createCourseworkLink({
        assessmentId: assessment.id,
        courseLinkId: link.id,
        googleCourseworkId: created.id,
        maxPoints,
        dueAt: settings.windowEnd || null,
        syncMode: syncMode === "automatic" ? "automatic" : "manual",
        gradeBasis: gradeBasis === "raw" ? "raw" : "adjusted",
        gradeMode: gradeMode === "assigned" ? "assigned" : "draft",
      });
    }
    results.push({ courseLinkId, groupId: link.group_id, courseName: link.course_name, enrolled, coursework });
  }
  return results;
};

export const listClassroomPostingsService = async (assessmentId, user) => {
  const assessment = await requireAssessmentAccess(assessmentId, user);
  return listCourseworkLinksForAssessment(assessment.id);
};

/** Update an existing posting's sync mode / grade basis / grade mode (section 4 settings). */
export const updateCourseworkSettingsService = async (user, courseworkLinkId, { syncMode, gradeBasis, gradeMode }) => {
  const id = Number.parseInt(courseworkLinkId, 10);
  const { rows } = await db.query(`SELECT ccl.*, gcl.group_id FROM classroom_coursework_links ccl JOIN google_course_links gcl ON gcl.id = ccl.course_link_id WHERE ccl.id = $1`, [id]);
  const coursework = rows[0];
  if (!coursework) throw new AppError("CLASSROOM_COURSEWORK_NOT_FOUND", 404, "This posting was not found.");
  await requireAssessmentAccess(coursework.assessment_id, user);
  await requireGroup(coursework.group_id, user);
  return updateCourseworkLink(id, { syncMode, gradeBasis, gradeMode });
};
