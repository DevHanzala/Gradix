import request from "supertest";
import app from "../app.js";
import { pool, resetDatabase, createUser, auth, installFakes } from "./helpers.js";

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

/** Connects `instructor` to the fake Google account. */
const connectInstructor = async (user = instructor) => {
  const { url } = (await request(app).get("/api/integrations/google-classroom/connect").set(A(user))).body.data;
  const state = new URL(url).searchParams.get("state");
  await request(app).get("/api/integrations/google-classroom/callback").query({ code: `code-${user.id}`, state });
};

const course = (id, overrides = {}) => ({ id: String(id), name: `Biology ${id}`, section: "Period 2", ...overrides });
const student = (email, name) => ({ profile: { name: { fullName: name }, emailAddress: email } });

describe("Google Classroom: import classes as groups", () => {
  beforeEach(async () => {
    await connectInstructor();
  });

  test("lists only the teacher's active courses, with a live student count and import state", async () => {
    fakes.classroom.courses = [course(1), course(2)];
    fakes.classroom.studentsByCourse["1"] = [student("a@school.edu", "Ali"), student("b@school.edu", "Bilal")];
    fakes.classroom.studentsByCourse["2"] = [];

    const res = await request(app).get("/api/integrations/google-classroom/courses").set(A(instructor));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { googleCourseId: "1", name: "Biology 1", section: "Period 2", studentCount: 2, alreadyImported: false },
      { googleCourseId: "2", name: "Biology 2", section: "Period 2", studentCount: 0, alreadyImported: false },
    ]);
  });

  test("only instructors can browse or import courses", async () => {
    const admin = await createUser({ role: "admin" });
    expect((await request(app).get("/api/integrations/google-classroom/courses").set(A(admin))).status).toBe(403);
    expect((await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(admin))).status).toBe(403);
  });

  test("importing a course creates a linked group and enrolls matched students by email", async () => {
    const existingStudent = await createUser({ role: "student", email: "existing@school.edu" });
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [student("existing@school.edu", "Existing Student"), student("new@school.edu", "New Student")];

    const res = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));
    expect(res.status).toBe(201);
    expect(res.body.data.course).toEqual({ googleCourseId: "1", name: "Biology 1", section: "Period 2" });
    expect(res.body.data.roster).toEqual({ added: 2, alreadyPresent: 0, removed: 0, skipped: 0, invited: 1 });

    const groupId = res.body.data.groupId;
    const group = (await pool.query(`SELECT * FROM groups WHERE id = $1`, [groupId])).rows[0];
    expect(group.name).toBe("Biology 1 (Period 2)");
    expect(group.created_by).toBe(instructor.id);

    const members = (await pool.query(`SELECT user_id FROM group_memberships WHERE group_id = $1`, [groupId])).rows.map((r) => r.user_id);
    expect(members).toContain(instructor.id);
    expect(members).toContain(existingStudent.id);

    const invited = (await pool.query(`SELECT * FROM users WHERE email = 'new@school.edu'`)).rows[0];
    expect(invited.verified).toBe(true);
    expect(invited.password).toBeNull();
    expect(fakes.sentEmails).toHaveLength(1);
    expect(fakes.sentEmails[0].to).toBe("new@school.edu");
    expect(fakes.sentEmails[0].subject).toContain("Biology 1");

    const link = (await pool.query(`SELECT * FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0];
    expect(link.google_course_id).toBe("1");
    expect(link.connected_by).toBe(instructor.id);
  });

  test("re-importing the same course updates the existing group instead of creating a duplicate", async () => {
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [student("a@school.edu", "Ali")];
    const first = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));

    fakes.classroom.studentsByCourse["1"] = [student("a@school.edu", "Ali"), student("b@school.edu", "Bilal")];
    const second = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));

    expect(second.body.data.groupId).toBe(first.body.data.groupId);
    const groupCount = (await pool.query(`SELECT count(*)::int AS n FROM groups`)).rows[0].n;
    expect(groupCount).toBe(1);
    expect(second.body.data.roster).toMatchObject({ added: 1, alreadyPresent: 1 });
  });

  test("a student with no visible email is skipped, not crashed on", async () => {
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [{ profile: { name: { fullName: "No Email" } } }, student("a@school.edu", "Ali")];
    const res = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));
    expect(res.body.data.roster).toMatchObject({ added: 1, skipped: 1 });
  });

  test("sync roster adds newcomers and removes students no longer on the Classroom roster, keeping their past results", async () => {
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [student("a@school.edu", "Ali"), student("b@school.edu", "Bilal")];
    const imported = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));
    const groupId = imported.body.data.groupId;
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;
    const bilal = (await pool.query(`SELECT id FROM users WHERE email = 'b@school.edu'`)).rows[0];

    // Give Bilal a result to prove it survives his removal from the group.
    await pool.query(`INSERT INTO assessments (title, instructor_id, status) VALUES ('Quiz', $1, 'published')`, [instructor.id]);
    const assessmentId = (await pool.query(`SELECT id FROM assessments WHERE title = 'Quiz'`)).rows[0].id;
    await pool.query(`INSERT INTO enrollments (assessment_id, student_id) VALUES ($1, $2)`, [assessmentId, bilal.id]);

    // Bilal leaves the Classroom roster; Carla joins.
    fakes.classroom.studentsByCourse["1"] = [student("a@school.edu", "Ali"), student("c@school.edu", "Carla")];
    const sync = await request(app).post(`/api/integrations/google-classroom/links/${linkId}/sync`).set(A(instructor));
    expect(sync.status).toBe(200);
    expect(sync.body.data).toEqual({ added: 1, alreadyPresent: 1, removed: 1, skipped: 0, invited: 1 });

    const members = (await pool.query(`SELECT user_id FROM group_memberships WHERE group_id = $1`, [groupId])).rows.map((r) => r.user_id);
    expect(members).not.toContain(bilal.id);
    // The enrollment (and so the result) is untouched by the roster removal.
    const stillEnrolled = await pool.query(`SELECT 1 FROM enrollments WHERE assessment_id = $1 AND student_id = $2`, [assessmentId, bilal.id]);
    expect(stillEnrolled.rows).toHaveLength(1);

    const notifications = (await request(app).get("/api/notifications").set(A(instructor))).body.data.items;
    expect(notifications.map((n) => n.type)).toContain("classroom_roster_synced");
  });

  test("an admin who shares the group can sync roster using the connecting instructor's tokens; outsiders cannot", async () => {
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [];
    const imported = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));
    const groupId = imported.body.data.groupId;
    const linkId = (await pool.query(`SELECT id FROM google_course_links WHERE group_id = $1`, [groupId])).rows[0].id;

    const sharedAdmin = await createUser({ role: "admin" });
    await pool.query(`INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2)`, [groupId, sharedAdmin.id]);
    const outsideAdmin = await createUser({ role: "admin" });

    expect((await request(app).post(`/api/integrations/google-classroom/links/${linkId}/sync`).set(A(sharedAdmin))).status).toBe(200);
    expect((await request(app).post(`/api/integrations/google-classroom/links/${linkId}/sync`).set(A(outsideAdmin))).status).toBe(404);
  });

  test("a non-existent or someone else's Google course cannot be imported", async () => {
    fakes.classroom.courses = [];
    const res = await request(app).post("/api/integrations/google-classroom/courses/999/import").set(A(instructor));
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("COURSE_NOT_FOUND");
  });

  test("a group name clash with an unrelated existing group is reported clearly", async () => {
    await request(app).post("/api/groups").set(A(await createUser({ role: "super_admin" }))).send({ name: "Biology 1 (Period 2)" });
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [];
    const res = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CLASSROOM_GROUP_NAME_CONFLICT");
  });

  test("a roster spread over several Google Classroom pages is still imported in full, with no duplicates", async () => {
    fakes.classroom.pageSize = 1; // force listStudents to return one student per page
    fakes.classroom.courses = [course(1)];
    fakes.classroom.studentsByCourse["1"] = [
      student("amy@school.edu", "Amy"),
      student("ben@school.edu", "Ben"),
      student("cam@school.edu", "Cam"),
    ];

    const imported = await request(app).post("/api/integrations/google-classroom/courses/1/import").set(A(instructor));
    expect(imported.status).toBe(201);
    expect(imported.body.data.roster).toMatchObject({ invited: 3, added: 3 });

    const { rows: members } = await pool.query(
      `SELECT u.email FROM group_memberships gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = $1 ORDER BY u.email`,
      [imported.body.data.groupId]
    );
    expect(members.map((m) => m.email)).toEqual(["amy@school.edu", "ben@school.edu", "cam@school.edu", instructor.email].sort());
  });
});
