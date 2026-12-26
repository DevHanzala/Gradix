import { jest } from "@jest/globals";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";
import { pool, resetDatabase, createUser, createAssessment, enroll, installFakes, PASSWORD } from "./helpers.js";

let fakes;

beforeEach(async () => {
  await resetDatabase();
  fakes = installFakes();
});

afterAll(async () => {
  await pool.end();
});

const COOKIE_NAME = "gradix_refresh";
const cookieValue = (res) => {
  const raw = (res.headers["set-cookie"] || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
  return raw ? raw.split(";")[0].slice(COOKIE_NAME.length + 1) : null;
};
const login = (agentOrRequest, user) => agentOrRequest.post("/api/auth/login").send({ email: user.email, password: PASSWORD, captchaToken: "ok" });
const expiredAccessToken = (user) => jwt.sign({ id: user.id, email: user.email, role: user.role }, process.env.JWT_SECRET, { expiresIn: "-10s" });

describe("login and google-auth issue a refresh cookie", () => {
  test("login sets an httpOnly, path-scoped refresh cookie alongside the access token", async () => {
    const user = await createUser({ role: "student" });
    const res = await login(request(app), user);
    expect(res.status).toBe(200);
    const raw = (res.headers["set-cookie"] || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(raw).toBeTruthy();
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/Path=\/api\/auth/i);
  });

  test("google-auth also sets the refresh cookie", async () => {
    fakes.verifiedTokens["good-token"] = { uid: "g-1", email: "new.student@test.io", email_verified: true, name: "New" };
    const res = await request(app).post("/api/auth/google-auth").send({ idToken: "good-token" });
    expect(res.status).toBe(200);
    expect(cookieValue(res)).toBeTruthy();
  });
});

describe("POST /auth/refresh", () => {
  test("a valid refresh cookie silently issues a working, different access token and rotates the cookie", async () => {
    const user = await createUser({ role: "student" });
    const agent = request.agent(app);
    const first = await login(agent, user);

    const refreshed = await agent.post("/api/auth/refresh").send({});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.token).toBeTruthy();
    expect(cookieValue(refreshed)).toBeTruthy();
    expect(cookieValue(refreshed)).not.toBe(cookieValue(first));

    const probe = await request(app).get("/api/notifications").set("Authorization", `Bearer ${refreshed.body.token}`);
    expect(probe.status).toBe(200);
  });

  test("no cookie at all is rejected", async () => {
    const res = await request(app).post("/api/auth/refresh").send({});
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_REFRESH_TOKEN");
  });

  test("a garbage cookie is rejected", async () => {
    const res = await request(app).post("/api/auth/refresh").set("Cookie", `${COOKIE_NAME}=not-a-real-token`).send({});
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_REFRESH_TOKEN");
  });

  test("an expired refresh token is rejected", async () => {
    const user = await createUser({ role: "student" });
    const agent = request.agent(app);
    await login(agent, user);
    await pool.query("UPDATE refresh_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = $1", [user.id]);

    const res = await agent.post("/api/auth/refresh").send({});
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_REFRESH_TOKEN");
  });

  test("reusing an already-rotated refresh token is treated as theft: every session for that user is killed", async () => {
    const user = await createUser({ role: "student" });
    const agent = request.agent(app);
    const first = await login(agent, user);
    const originalCookie = cookieValue(first);

    // Rotate once (normal use) ...
    const rotated = await agent.post("/api/auth/refresh").send({});
    expect(rotated.status).toBe(200);
    const rotatedCookie = cookieValue(rotated);

    // ... then present the now-stale original cookie again (as a copied/stolen token would).
    const reuse = await request(app).post("/api/auth/refresh").set("Cookie", `${COOKIE_NAME}=${originalCookie}`).send({});
    expect(reuse.status).toBe(401);

    // Even the legitimately rotated cookie from the step in between no longer works.
    const afterTheft = await request(app).post("/api/auth/refresh").set("Cookie", `${COOKIE_NAME}=${rotatedCookie}`).send({});
    expect(afterTheft.status).toBe(401);
  });
});

describe("POST /auth/logout", () => {
  test("revokes the refresh token and clears the cookie; it can no longer renew the session", async () => {
    const user = await createUser({ role: "student" });
    const agent = request.agent(app);
    await login(agent, user);

    const out = await agent.post("/api/auth/logout").send({});
    expect(out.status).toBe(200);
    const cleared = (out.headers["set-cookie"] || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(cleared).toBeTruthy();
    expect(cookieValue(out)).toBe("");

    const afterLogout = await agent.post("/api/auth/refresh").send({});
    expect(afterLogout.status).toBe(401);
  });

  test("logging out with no session at all still succeeds (idempotent)", async () => {
    const res = await request(app).post("/api/auth/logout").send({});
    expect(res.status).toBe(200);
  });
});

describe("expired-token logging stays quiet", () => {
  test("an expired access token logs at debug level, not error; a malformed one still logs as an error", async () => {
    const user = await createUser({ role: "student" });
    const debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const expired = await request(app).get("/api/notifications").set("Authorization", `Bearer ${expiredAccessToken(user)}`);
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe("TOKEN_EXPIRED");
    expect(debugSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    debugSpy.mockClear();
    errorSpy.mockClear();

    const malformed = await request(app).get("/api/notifications").set("Authorization", "Bearer not-a-jwt-at-all");
    expect(malformed.status).toBe(401);
    expect(malformed.body.code).toBe("INVALID_TOKEN");
    expect(errorSpy).toHaveBeenCalled();

    debugSpy.mockRestore();
    errorSpy.mockRestore();
  });

  test("a missing token also logs at debug level only", async () => {
    const debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const res = await request(app).get("/api/notifications");
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("NO_TOKEN");
    expect(debugSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    debugSpy.mockRestore();
    errorSpy.mockRestore();
  });
});

describe("an access token expiring mid-exam loses no answers", () => {
  test("saving an answer with an expired access token fails, but refreshing and retrying the exact same save succeeds", async () => {
    const instructor = await createUser({ role: "instructor" });
    const student = await createUser({ role: "student" });
    const assessment = await createAssessment(
      instructor,
      [{ type: "multiple_choice", count: 2, duration: 60, positive: 2, negative: 0.5 }],
      { status: "published" }
    );
    await enroll(assessment, student);

    // A real login (not the test-only `auth()` helper) so there is a genuine refresh cookie.
    const agent = request.agent(app);
    const loggedIn = await login(agent, student);

    const started = await agent
      .post(`/api/taking/assessments/${assessment.id}/start`)
      .set("Authorization", `Bearer ${loggedIn.body.token}`)
      .send({ language: "en" });
    expect(started.status).toBe(200);
    const { attemptId, question } = started.body.data;

    // The access token just expired (imagine 15 minutes passed); this specific request fails.
    const failedSave = await request(app)
      .put(`/api/taking/attempts/${attemptId}/answers/${question.id}`)
      .set("Authorization", `Bearer ${expiredAccessToken(student)}`)
      .send({ answer: "A" });
    expect(failedSave.status).toBe(401);

    // This is what apiClient does automatically on the frontend: silently refresh, then
    // retry the exact same save with the new access token.
    const refreshed = await agent.post("/api/auth/refresh").send({});
    expect(refreshed.status).toBe(200);
    const retriedSave = await request(app)
      .put(`/api/taking/attempts/${attemptId}/answers/${question.id}`)
      .set("Authorization", `Bearer ${refreshed.body.token}`)
      .send({ answer: "A" });
    expect(retriedSave.status).toBe(200);

    // Persisted (not lost): canonicalized to the chosen option's text, not the raw letter sent.
    const { rows } = await pool.query("SELECT student_answer FROM student_answers WHERE attempt_id = $1 AND question_id = $2", [
      attemptId,
      question.id,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].student_answer).toBeTruthy();
  });
});
