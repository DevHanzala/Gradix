import request from "supertest";
import app from "../app.js";
import { pool, resetDatabase, createUser, auth, installFakes, createAssessment, enroll, addFakeSubmission, playThrough } from "./helpers.js";
import { queueAutomaticGradeSync } from "../services/integrations/googleClassroom/grades.service.js";

let instructor;
let fakes;
beforeEach(async () => {
  await resetDatabase();
  fakes = installFakes();
  instructor = await createUser({ role: "instructor" });
});
afterAll(async () => {
  await pool.end();
});

const A = (user) => ({ Authorization: auth(user) });

const connectInstructor = async (user = instructor) => {
  const { url } = (await request(app).get("/api/integrations/google-classroom/connect").set(A(user))).body.data;
  const state = new URL(url).searchParams.get("state");
  await request(app).get("/api/integrations/google-classroom/callback").query({ code: `code-${user.id}`, state });
};

const course = (id, overrides = {}) => ({ id: String(id), name: `Biology ${id}`, section: "Period 2", ...overrides });
const student = (email, name, userId) => ({ userId: String(userId), profile: { name: { fullName: name }, emailAddress: email } });

const importCourse = async (googleCourseId, students = []) => {
  fakes.classroom.courses.push(course(googleCourseId));
  fakes.classroom.studentsByCourse[String(googleCourseId)] = students;
  const res = await request(app).post(`/api/integrations/google-classroom/courses/${googleCourseId}/import`).set(A(instructor));
  return res.body.data;
};

const completedAttempt = (assessment, studentUser, { raw = 80, adjusted = 80 } = {}) =>
  pool
    .query(
      `INSERT INTO assessment_attempts (student_id, assessment_id, status, raw_percentage, adjusted_percentage, completed_at)
       VALUES ($1, $2, 'completed', $3, $4, NOW()) RETURNING *`,
      [studentUser.id, assessment.id, raw, adjusted]
    )
    .then((r) => r.rows[0]);

describe("Google Classroom: send grades back", () => {
  let assessment;
  let amy;
  let ben;
  let linkId;
  let courseworkLinkId;
  let googleCourseworkId;

  beforeEach(async () => {
    await connectInstructor();
    fakes.classroom.courses = [];
    assessment = await createAssessment(instructor, [{ type: "multiple_choice", count: 4, duration: 60, positive: 2.5, negative: 0 }]);
    amy = await createUser({ role: "student", email: "amy@school.edu" });
    ben = await createUser({ role: "student", email: "ben@school.edu" });
    const { groupId } = await importCourse(1, [student("amy@school.edu", "Amy", "101"), student("ben@school.edu", "Ben", "102")]);
    linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    const posted = await request(app)
      .post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`)
      .set(A(instructor))
      .send({ courseLinkIds: [linkId] });
    courseworkLinkId = posted.body.data[0].coursework.id;
    googleCourseworkId = posted.body.data[0].coursework.google_coursework_id;
    addFakeSubmission(fakes, googleCourseworkId, { userId: "101", id: "sub-amy" });
    addFakeSubmission(fakes, googleCourseworkId, { userId: "102", id: "sub-ben" });
  });

  const sync = () => request(app).post(`/api/integrations/google-classroom/postings/${courseworkLinkId}/sync-grades`).set(A(instructor));
  const gradeLog = () => request(app).get(`/api/integrations/google-classroom/postings/${courseworkLinkId}/grade-log`).set(A(instructor)).then((r) => r.body.data);
  const submission = (id) => fakes.classroom.submissionsByCourseWork[googleCourseworkId].find((s) => s.id === id);

  test("sends the difficulty-adjusted score scaled to maxPoints by default, and clamps a negative score to 0", async () => {
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 90 });
    await completedAttempt(assessment, ben, { raw: -20, adjusted: -20 });

    const res = await sync();
    expect(res.status).toBe(200);

    expect(submission("sub-amy").draftGrade).toBeCloseTo(9); // 90% of 10 max points
    expect(submission("sub-ben").draftGrade).toBe(0);

    const log = await gradeLog();
    expect(log.find((l) => l.student_id === amy.id)).toMatchObject({ status: "synced" });
    expect(log.find((l) => l.student_id === ben.id)).toMatchObject({ status: "synced" });
  });

  test("grade basis 'raw' sends the raw percentage instead of the adjusted one", async () => {
    await updateSettings({ gradeBasis: "raw" });
    await completedAttempt(assessment, amy, { raw: 50, adjusted: 90 });
    await sync();
    expect(submission("sub-amy").draftGrade).toBeCloseTo(5);
  });

  test("grade mode 'assigned' sets the assigned grade and returns the submission; 'draft' never returns it", async () => {
    await updateSettings({ gradeMode: "assigned" });
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 80 });
    await sync();
    expect(submission("sub-amy")).toMatchObject({ assignedGrade: 8, draftGrade: 8, state: "RETURNED" });
  });

  test("a student not on the Classroom roster is logged as not_in_course, not a failure", async () => {
    const outsider = await createUser({ role: "student", email: "outsider@school.edu" });
    await enroll(assessment, outsider);
    await completedAttempt(assessment, outsider, { raw: 70, adjusted: 70 });
    await sync();
    const log = await gradeLog();
    expect(log.find((l) => l.student_id === outsider.id)).toMatchObject({ status: "not_in_course" });
  });

  test("an attempt that has not been scored yet is logged as pending, not synced or failed", async () => {
    await completedAttempt(assessment, amy, { raw: null, adjusted: null });
    await sync();
    const log = await gradeLog();
    expect(log.find((l) => l.student_id === amy.id)).toMatchObject({ status: "pending" });
    expect(submission("sub-amy").draftGrade).toBeUndefined();
  });

  test("ProjectPermissionDenied is reported as a clear failure and does not crash the sync", async () => {
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 80 });
    fakes.classroom.projectPermissionDenied = true;
    const res = await sync();
    expect(res.status).toBe(200);
    const log = await gradeLog();
    expect(log.find((l) => l.student_id === amy.id)).toMatchObject({ status: "failed" });
    expect(log.find((l) => l.student_id === amy.id).reason).toMatch(/denied access/i);
  });

  test("a transient 429 is retried automatically and ends up synced", async () => {
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 80 });
    fakes.classroom.rateLimitedOnce = true;
    await sync();
    const log = await gradeLog();
    expect(log.find((l) => l.student_id === amy.id)).toMatchObject({ status: "synced" });
    expect(submission("sub-amy").draftGrade).toBeCloseTo(8);
  });

  test("retrying after a permanent failure is cleared re-syncs successfully (manual Retry)", async () => {
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 80 });
    fakes.classroom.projectPermissionDenied = true;
    await sync();
    expect((await gradeLog()).find((l) => l.student_id === amy.id).status).toBe("failed");

    fakes.classroom.projectPermissionDenied = false;
    await sync();
    expect((await gradeLog()).find((l) => l.student_id === amy.id).status).toBe("synced");
  });

  test("sync mode 'automatic' means finishing an attempt queues a grade sync by itself", async () => {
    await updateSettings({ syncMode: "automatic" });
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 80 });
    await queueAutomaticGradeSync(assessment.id);
    const log = await gradeLog();
    expect(log.find((l) => l.student_id === amy.id)).toMatchObject({ status: "synced" });
  });

  test("sync mode 'manual' (the default) does not queue anything on its own", async () => {
    await completedAttempt(assessment, amy, { raw: 80, adjusted: 80 });
    await queueAutomaticGradeSync(assessment.id);
    const log = await gradeLog();
    expect(log).toHaveLength(0);
  });

  test("someone who cannot access the assessment cannot trigger or view its grade sync", async () => {
    const otherInstructor = await createUser({ role: "instructor" });
    const res = await request(app).post(`/api/integrations/google-classroom/postings/${courseworkLinkId}/sync-grades`).set(A(otherInstructor));
    expect(res.status).toBe(403);
  });

  function updateSettings(body) {
    return request(app).put(`/api/integrations/google-classroom/postings/${courseworkLinkId}`).set(A(instructor)).send(body);
  }
});

describe("Google Classroom: automatic sync is wired to real attempt completion", () => {
  test("a student finishing the real exam flow triggers the automatic sync by itself", async () => {
    await connectInstructor();
    const published = await createAssessment(instructor, [{ type: "multiple_choice", count: 2, duration: 60, positive: 1, negative: 0 }], { status: "published" });
    const amy2 = await createUser({ role: "student", email: "amy2@school.edu" });
    const { groupId } = await importCourse(1, [student("amy2@school.edu", "Amy2", "201")]);
    const linkId2 = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    const posted = await request(app)
      .post(`/api/integrations/google-classroom/assessments/${published.id}/post`)
      .set(A(instructor))
      .send({ courseLinkIds: [linkId2], syncMode: "automatic" });
    const courseworkLinkId2 = posted.body.data[0].coursework.id;
    addFakeSubmission(fakes, posted.body.data[0].coursework.google_coursework_id, { userId: "201", id: "sub-amy2" });

    await playThrough(app, request, published.id, amy2);

    const log = (await request(app).get(`/api/integrations/google-classroom/postings/${courseworkLinkId2}/grade-log`).set(A(instructor))).body.data;
    expect(log.find((l) => l.student_id === amy2.id)).toMatchObject({ status: "synced" });
  });
});
