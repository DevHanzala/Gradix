import request from "supertest";
import app from "../app.js";
import { pool, resetDatabase, createUser, auth, installFakes, createAssessment } from "./helpers.js";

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
const student = (email, name) => ({ profile: { name: { fullName: name }, emailAddress: email } });

const importCourse = async (googleCourseId, students = []) => {
  fakes.classroom.courses.push(course(googleCourseId));
  fakes.classroom.studentsByCourse[String(googleCourseId)] = students;
  const res = await request(app).post(`/api/integrations/google-classroom/courses/${googleCourseId}/import`).set(A(instructor));
  return res.body.data;
};

describe("Google Classroom: post assessments to Classroom", () => {
  let assessment;
  beforeEach(async () => {
    await connectInstructor();
    fakes.classroom.courses = [];
    assessment = await createAssessment(instructor, [{ type: "multiple_choice", count: 4, duration: 60, positive: 2.5, negative: 0 }]);
  });

  test("posts a CourseWork item with maxPoints computed from the assessment's blocks, and enrolls the group", async () => {
    const student1 = await createUser({ role: "student", email: "a@school.edu" });
    const { groupId } = await importCourse(1, [student("a@school.edu", "Ali")]);

    const res = await request(app)
      .post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`)
      .set(A(instructor))
      .send({ courseLinkIds: [(await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id] });

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    const [posting] = res.body.data;
    expect(posting.coursework.max_points).toBe(10); // 4 questions * 2.5 marks
    expect(posting.enrolled).toMatchObject({ enrolled: 1 });

    const courseWork = fakes.classroom.courseWork[posting.coursework.google_coursework_id];
    expect(courseWork.title).toBe(assessment.title);
    expect(courseWork.maxPoints).toBe(10);
    expect(courseWork.materials[0].link.url).toContain(`/student/assessments/${assessment.id}/take`);
    expect(courseWork.state).toBe("PUBLISHED");

    const enrolled = await pool.query(`SELECT 1 FROM enrollments WHERE assessment_id = $1 AND student_id = $2`, [assessment.id, student1.id]);
    expect(enrolled.rows).toHaveLength(1);
  });

  test("the due date comes from the exam window end, converted to UTC date/time fields", async () => {
    const { groupId } = await importCourse(1);
    await request(app)
      .put(`/api/assessments/${assessment.id}/exam-settings`)
      .set(A(instructor))
      .send({ windowEnd: "2026-03-15T18:30:00.000Z" });
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;

    const res = await request(app)
      .post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`)
      .set(A(instructor))
      .send({ courseLinkIds: [linkId] });

    const courseWork = fakes.classroom.courseWork[res.body.data[0].coursework.google_coursework_id];
    expect(courseWork.dueDate).toEqual({ year: 2026, month: 3, day: 15 });
    expect(courseWork.dueTime).toEqual({ hours: 18, minutes: 30 });
  });

  test("re-posting the same assessment to the same class patches the existing CourseWork instead of creating a duplicate", async () => {
    const { groupId } = await importCourse(1);
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    const post = () => request(app).post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`).set(A(instructor)).send({ courseLinkIds: [linkId] });

    const first = await post();
    const second = await post();
    expect(second.body.data[0].coursework.google_coursework_id).toBe(first.body.data[0].coursework.google_coursework_id);
    expect(Object.keys(fakes.classroom.courseWork)).toHaveLength(1);
  });

  test("editing the assessment's title updates the posted CourseWork", async () => {
    const { groupId } = await importCourse(1);
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    await request(app).post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`).set(A(instructor)).send({ courseLinkIds: [linkId] });

    await pool.query(`UPDATE assessments SET title = 'Renamed Quiz' WHERE id = $1`, [assessment.id]);
    const res = await request(app).post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`).set(A(instructor)).send({ courseLinkIds: [linkId] });
    const courseWork = fakes.classroom.courseWork[res.body.data[0].coursework.google_coursework_id];
    expect(courseWork.title).toBe("Renamed Quiz");
  });

  test("posting settings (sync mode, grade basis, grade mode) default sensibly and can be chosen", async () => {
    const { groupId } = await importCourse(1);
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    const res = await request(app)
      .post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`)
      .set(A(instructor))
      .send({ courseLinkIds: [linkId], syncMode: "automatic", gradeMode: "assigned" });
    expect(res.body.data[0].coursework).toMatchObject({ sync_mode: "automatic", grade_basis: "adjusted", grade_mode: "assigned" });

    const postings = (await request(app).get(`/api/integrations/google-classroom/assessments/${assessment.id}/postings`).set(A(instructor))).body.data;
    expect(postings).toHaveLength(1);

    const updated = await request(app)
      .put(`/api/integrations/google-classroom/postings/${postings[0].id}`)
      .set(A(instructor))
      .send({ gradeBasis: "raw" });
    expect(updated.body.data).toMatchObject({ grade_basis: "raw", sync_mode: "automatic", grade_mode: "assigned" });
  });

  test("someone who does not own the assessment cannot post it", async () => {
    const otherInstructor = await createUser({ role: "instructor" });
    const { groupId } = await importCourse(1);
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    const res = await request(app)
      .post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`)
      .set(A(otherInstructor))
      .send({ courseLinkIds: [linkId] });
    expect(res.status).toBe(403);
  });

  test("posting with no course links chosen is rejected clearly", async () => {
    const res = await request(app).post(`/api/integrations/google-classroom/assessments/${assessment.id}/post`).set(A(instructor)).send({ courseLinkIds: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_COURSE_LINKS");
  });
});
