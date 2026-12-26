import { google } from "googleapis";

/**
 * Every Google API call Gradix makes, behind one object so tests can replace
 * methods with fakes (no real network), the same convention as `aiAdapter`,
 * `mailer` and `linkFetcher` in tests/helpers.js. Real implementations below;
 * `tests/helpers.js` overwrites every method in `installFakes()`.
 */
export const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/classroom.courses.readonly",
  "https://www.googleapis.com/auth/classroom.rosters.readonly",
  "https://www.googleapis.com/auth/classroom.profile.emails",
  "https://www.googleapis.com/auth/classroom.coursework.students",
];

const oauthClient = () =>
  new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, process.env.GOOGLE_REDIRECT_URI);

const classroomClient = (accessToken) => {
  const auth = oauthClient();
  auth.setCredentials({ access_token: accessToken });
  return google.classroom({ version: "v1", auth });
};

/** Every page of a Google list endpoint, concatenated. */
export const listAll = async (call, key) => {
  const items = [];
  let pageToken;
  do {
    const { data } = await call(pageToken);
    items.push(...(data[key] || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return items;
};

export const googleClassroomAdapter = {
  getAuthUrl: ({ state }) =>
    oauthClient().generateAuthUrl({
      access_type: "offline",
      include_granted_scopes: true,
      prompt: "consent",
      scope: SCOPES,
      state,
    }),

  exchangeCode: async ({ code }) => {
    const { tokens } = await oauthClient().getToken(code);
    return tokens;
  },

  refreshAccessToken: async ({ refreshToken }) => {
    const client = oauthClient();
    client.setCredentials({ refresh_token: refreshToken });
    const { credentials } = await client.refreshAccessToken();
    return credentials;
  },

  revokeToken: async ({ token }) => {
    await oauthClient().revokeToken(token);
  },

  getUserInfo: async ({ accessToken }) => {
    const auth = oauthClient();
    auth.setCredentials({ access_token: accessToken });
    const oauth2 = google.oauth2({ version: "v2", auth });
    const { data } = await oauth2.userinfo.get();
    return { email: data.email, verifiedEmail: data.verified_email };
  },

  listCourses: ({ accessToken }) =>
    listAll(
      (pageToken) =>
        classroomClient(accessToken).courses.list({ teacherId: "me", courseStates: ["ACTIVE"], pageSize: 100, pageToken }),
      "courses"
    ),

  listStudents: ({ accessToken, courseId }) =>
    listAll((pageToken) => classroomClient(accessToken).courses.students.list({ courseId, pageSize: 100, pageToken }), "students"),

  createCourseWork: async ({ accessToken, courseId, body }) => {
    const { data } = await classroomClient(accessToken).courses.courseWork.create({ courseId, requestBody: body });
    return data;
  },

  patchCourseWork: async ({ accessToken, courseId, courseWorkId, body, updateMask }) => {
    const { data } = await classroomClient(accessToken).courses.courseWork.patch({
      courseId,
      id: courseWorkId,
      updateMask,
      requestBody: body,
    });
    return data;
  },

  listStudentSubmissions: ({ accessToken, courseId, courseWorkId, userId }) =>
    listAll(
      (pageToken) =>
        classroomClient(accessToken).courses.courseWork.studentSubmissions.list({
          courseId,
          courseWorkId,
          userId,
          pageSize: 100,
          pageToken,
        }),
      "studentSubmissions"
    ),

  patchGrade: async ({ accessToken, courseId, courseWorkId, submissionId, body, updateMask }) => {
    const { data } = await classroomClient(accessToken).courses.courseWork.studentSubmissions.patch({
      courseId,
      courseWorkId,
      id: submissionId,
      updateMask,
      requestBody: body,
    });
    return data;
  },

  returnSubmission: async ({ accessToken, courseId, courseWorkId, submissionId }) => {
    await classroomClient(accessToken).courses.courseWork.studentSubmissions.return(
      { courseId, courseWorkId, id: submissionId },
      {}
    );
  },
};
