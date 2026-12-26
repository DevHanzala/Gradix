import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";
import { pool, resetDatabase, createUser, auth, installFakes } from "./helpers.js";
import { ensureAccessToken } from "../services/integrations/googleClassroom/oauth.service.js";
import { decryptToken } from "../helper/tokenCrypto.js";
import { getConnectionByUserId } from "../repositories/googleClassroomRepository.js";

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

const connect = async (user, code = "auth-code-1") => {
  const { url } = (await request(app).get("/api/integrations/google-classroom/connect").set("Authorization", auth(user))).body.data;
  const state = new URL(url).searchParams.get("state");
  return request(app).get("/api/integrations/google-classroom/callback").query({ code, state });
};

describe("Google Classroom: connect a teacher's Google account", () => {
  test("enabled reports true when configured", async () => {
    expect((await request(app).get("/api/integrations/google-classroom/enabled")).body.data).toEqual({ enabled: true });
  });

  test("the whole feature hides when GOOGLE_CLIENT_ID is unset", async () => {
    const saved = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "";
    try {
      expect((await request(app).get("/api/integrations/google-classroom/enabled")).body.data).toEqual({ enabled: false });
      const res = await request(app).get("/api/integrations/google-classroom/connect").set("Authorization", auth(instructor));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("CLASSROOM_DISABLED");
      expect((await request(app).get("/api/integrations/google-classroom/status").set("Authorization", auth(instructor))).body.data).toEqual({
        enabled: false,
        connection: null,
      });
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved;
    }
  });

  test("only instructors can connect (students and admins are refused)", async () => {
    const student = await createUser({ role: "student" });
    const admin = await createUser({ role: "admin" });
    expect((await request(app).get("/api/integrations/google-classroom/connect").set("Authorization", auth(student))).status).toBe(403);
    expect((await request(app).get("/api/integrations/google-classroom/connect").set("Authorization", auth(admin))).status).toBe(403);
  });

  test("connect returns Google's consent URL with offline access and a signed, CSRF-bound state", async () => {
    const res = await request(app).get("/api/integrations/google-classroom/connect").set("Authorization", auth(instructor));
    expect(res.status).toBe(200);
    const url = new URL(res.body.data.url);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    expect(url.searchParams.get("prompt")).toBe("consent");
    const decoded = jwt.verify(url.searchParams.get("state"), process.env.JWT_SECRET);
    expect(decoded).toMatchObject({ uid: instructor.id, purpose: "google-classroom-connect" });
  });

  test("the callback stores an encrypted connection, keyed by the state's user, and redirects to the profile page", async () => {
    const res = await connect(instructor, "auth-code-42");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${process.env.FRONTEND_URL}/profile?classroom=connected`);

    const row = await getConnectionByUserId(instructor.id);
    expect(row.google_email).toBe("teacher@school.edu");
    expect(row.status).toBe("connected");
    // Tokens are encrypted at rest, never the raw value.
    expect(row.encrypted_refresh_token).not.toContain("fake-refresh-auth-code-42");
    expect(decryptToken(row.encrypted_refresh_token)).toBe("fake-refresh-auth-code-42");

    const status = (await request(app).get("/api/integrations/google-classroom/status").set("Authorization", auth(instructor))).body.data;
    expect(status).toEqual({
      enabled: true,
      connection: expect.objectContaining({ googleEmail: "teacher@school.edu", status: "connected", missingScopes: [] }),
    });
  });

  test("an expired or tampered state redirects to an error instead of crashing", async () => {
    const badState = jwt.sign({ uid: instructor.id, purpose: "google-classroom-connect" }, process.env.JWT_SECRET, { expiresIn: "-1s" });
    const res = await request(app).get("/api/integrations/google-classroom/callback").query({ code: "x", state: badState });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${process.env.FRONTEND_URL}/profile?classroom=error`);
    expect(await getConnectionByUserId(instructor.id)).toBeNull();
  });

  test("a state signed for a different purpose (or forged) is rejected", async () => {
    const wrongPurpose = jwt.sign({ uid: instructor.id, purpose: "something-else" }, process.env.JWT_SECRET, { expiresIn: "5m" });
    const res = await request(app).get("/api/integrations/google-classroom/callback").query({ code: "x", state: wrongPurpose });
    expect(res.headers.location).toBe(`${process.env.FRONTEND_URL}/profile?classroom=error`);
  });

  test("missing required scopes are reported, not hidden", async () => {
    fakes.classroom.scope = "openid email profile https://www.googleapis.com/auth/classroom.courses.readonly";
    const res = await connect(instructor);
    expect(res.headers.location).toContain("classroomScopeWarning=1");
    const status = (await request(app).get("/api/integrations/google-classroom/status").set("Authorization", auth(instructor))).body.data;
    expect(status.connection.missingScopes).toEqual(["classroom.coursework.students"]);
  });

  test("access tokens refresh automatically when expired", async () => {
    await connect(instructor);
    await pool.query(`UPDATE google_connections SET access_token_expires_at = NOW() - interval '1 hour' WHERE user_id = $1`, [instructor.id]);
    const { accessToken } = await ensureAccessToken(instructor.id);
    expect(accessToken).toBe("fake-access-refreshed-fake-refresh-auth-code-1");
  });

  test("invalid_grant on refresh marks the connection for reconnection, notifies the instructor, and never throws an unhandled error", async () => {
    await connect(instructor);
    await pool.query(`UPDATE google_connections SET access_token_expires_at = NOW() - interval '1 hour' WHERE user_id = $1`, [instructor.id]);
    fakes.classroom.refreshTokenFails = true;

    await expect(ensureAccessToken(instructor.id)).rejects.toMatchObject({ code: "CLASSROOM_RECONNECT_REQUIRED" });

    const row = await getConnectionByUserId(instructor.id);
    expect(row.status).toBe("needs_reconnect");
    expect(row.last_error).toMatch(/invalid_grant/);

    const notifications = (await request(app).get("/api/notifications").set("Authorization", auth(instructor))).body.data;
    expect(notifications.items.map((n) => n.type)).toContain("classroom_reconnect_needed");

    // A connection already marked needs_reconnect fails fast without calling Google again.
    await expect(ensureAccessToken(instructor.id)).rejects.toMatchObject({ code: "CLASSROOM_RECONNECT_REQUIRED" });
  });

  test("disconnect revokes the token at Google and deletes the stored connection", async () => {
    await connect(instructor);
    const res = await request(app).post("/api/integrations/google-classroom/disconnect").set("Authorization", auth(instructor));
    expect(res.body.data).toEqual({ disconnected: true });
    expect(fakes.classroom.revoked).toEqual(["fake-refresh-auth-code-1"]);
    expect(await getConnectionByUserId(instructor.id)).toBeNull();
  });

  test("disconnecting with no connection is a harmless no-op", async () => {
    const res = await request(app).post("/api/integrations/google-classroom/disconnect").set("Authorization", auth(instructor));
    expect(res.body.data).toEqual({ disconnected: false });
  });
});
