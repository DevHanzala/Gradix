import crypto from "crypto";
import db from "../../../DB/db.js";
import { AppError } from "../../../utils/AppError.js";
import { requireGroup } from "../../group.service.js";
import { notify } from "../../notification.service.js";
import { updateResetToken } from "../../../models/userModel.js";
import { sendClassroomInvitationEmail } from "../../../helper/emailService.js";
import { ensureAccessToken } from "./oauth.service.js";
import { googleClassroomAdapter } from "./googleApiClient.js";
import {
  getCourseLinkByGoogleCourseId,
  getCourseLinkByGroupId,
  getCourseLinkById,
  createCourseLink,
  touchCourseLinkSync,
  listCourseLinksForInstructor,
  createInvitedStudent,
} from "../../../repositories/googleClassroomRepository.js";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The teacher's active Google Classroom courses, with a live student count and import state. */
export const listClassroomCoursesService = async (user) => {
  const { accessToken } = await ensureAccessToken(user.id);
  const courses = await googleClassroomAdapter.listCourses({ accessToken });
  return Promise.all(
    courses.map(async (course) => {
      const students = await googleClassroomAdapter.listStudents({ accessToken, courseId: course.id });
      const existing = await getCourseLinkByGoogleCourseId(course.id);
      return {
        googleCourseId: course.id,
        name: course.name,
        section: course.section || null,
        studentCount: students.length,
        alreadyImported: Boolean(existing),
      };
    })
  );
};

export const listMyClassroomLinksService = (user) => listCourseLinksForInstructor(user.id);

/** The Classroom link for one group (or null), visible to anyone who can see the group. */
export const getGroupClassroomLinkService = async (user, groupId) => {
  await requireGroup(groupId, user);
  return getCourseLinkByGroupId(Number.parseInt(groupId, 10) || 0);
};

const createClassroomGroup = async (user, course) => {
  const name = (course.section ? `${course.name} (${course.section})` : course.name).slice(0, 150);
  let rows;
  try {
    ({ rows } = await db.query(`INSERT INTO groups (name, description, created_by) VALUES ($1, $2, $3) RETURNING *`, [
      name,
      "Imported from Google Classroom.",
      user.id,
    ]));
  } catch (error) {
    if (error.code === "23505") {
      throw new AppError("CLASSROOM_GROUP_NAME_CONFLICT", 409, `A Gradix group named "${name}" already exists. Rename or delete it, then import again.`);
    }
    throw error;
  }
  const group = rows[0];
  // The importing instructor must be able to see and manage the group they just created.
  await db.query(`INSERT INTO group_memberships (group_id, user_id, added_by) VALUES ($1, $2, $2) ON CONFLICT DO NOTHING`, [group.id, user.id]);
  return group;
};

/**
 * Re-reads a course's roster: adds new students (inviting anyone with no Gradix
 * account), marks students no longer on the Classroom roster as removed from
 * the group (their past results are untouched — they live in enrollments /
 * assessment_attempts, not group_memberships), and reports a summary.
 * Uses the connecting instructor's Google tokens, not the caller's (an admin
 * managing the group may have no Classroom connection of their own).
 */
export const syncRosterService = async (user, courseLinkId) => {
  const link = await getCourseLinkById(courseLinkId);
  if (!link) throw new AppError("CLASSROOM_LINK_NOT_FOUND", 404, "This class is not linked to Google Classroom.");
  await requireGroup(link.group_id, user);

  const { accessToken } = await ensureAccessToken(link.connected_by);
  const students = await googleClassroomAdapter.listStudents({ accessToken, courseId: link.google_course_id });

  const incoming = [];
  let skipped = 0;
  for (const student of students) {
    const email = String(student.profile?.emailAddress || "").trim().toLowerCase();
    if (!email) {
      skipped += 1;
      continue;
    }
    incoming.push({ email, fullName: student.profile?.name?.fullName || email.split("@")[0] });
  }

  const { rows: existingUsers } = await db.query(
    `SELECT id, email, name FROM users WHERE LOWER(email) = ANY($1::text[]) AND deleted_at IS NULL`,
    [incoming.map((s) => s.email)]
  );
  const byEmail = new Map(existingUsers.map((u) => [u.email.toLowerCase(), u]));

  let added = 0;
  let alreadyPresent = 0;
  let invited = 0;
  const memberIds = [];
  for (const { email, fullName } of incoming) {
    let target = byEmail.get(email);
    if (!target) {
      target = await createInvitedStudent({ name: fullName, email });
      const resetId = crypto.randomBytes(32).toString("hex");
      await updateResetToken(target.email, resetId, new Date(Date.now() + INVITE_TTL_MS));
      sendClassroomInvitationEmail(target, link.course_name, resetId);
      invited += 1;
    }
    memberIds.push(target.id);
    const { rowCount } = await db.query(
      `INSERT INTO group_memberships (group_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [link.group_id, target.id, user.id]
    );
    if (rowCount) added += 1;
    else alreadyPresent += 1;
  }

  const { rows: removedRows } = await db.query(
    `DELETE FROM group_memberships gm USING users u
     WHERE gm.group_id = $1 AND gm.user_id = u.id AND u.role = 'student' AND NOT (u.id = ANY($2::int[]))
     RETURNING u.id`,
    [link.group_id, memberIds.length ? memberIds : [0]]
  );

  await touchCourseLinkSync(link.id);
  await notify(link.connected_by, "classroom_roster_synced", { groupName: link.course_name });
  return { added, alreadyPresent, removed: removedRows.length, skipped, invited };
};

/** Import (or re-import) a course: creates/updates the linked group, then syncs its roster. */
export const importCourseService = async (user, googleCourseId) => {
  if (!googleCourseId || typeof googleCourseId !== "string") throw new AppError("INVALID_COURSE", 400, "Missing course id.");
  const { accessToken } = await ensureAccessToken(user.id);
  const courses = await googleClassroomAdapter.listCourses({ accessToken });
  const course = courses.find((c) => c.id === googleCourseId);
  if (!course) throw new AppError("COURSE_NOT_FOUND", 404, "This course was not found among your active Google Classroom courses.");

  let link = await getCourseLinkByGoogleCourseId(course.id);
  if (link) {
    await requireGroup(link.group_id, user);
  } else {
    const group = await createClassroomGroup(user, course);
    link = await createCourseLink({
      groupId: group.id,
      googleCourseId: course.id,
      courseName: course.name,
      section: course.section || null,
      connectedBy: user.id,
    });
  }

  const roster = await syncRosterService(user, link.id);
  return {
    groupId: link.group_id,
    course: { googleCourseId: course.id, name: course.name, section: course.section || null },
    roster,
  };
};
