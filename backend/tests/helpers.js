import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import pool from "../DB/db.js";
import { aiAdapter } from "../services/ai/generateContent.js";
import { mailer } from "../helper/emailService.js";
import { captchaVerifier } from "../validator/verifyCaptcha.js";
import { firebaseVerifier } from "../config/firebaseAdmin.js";
import { embeddingAdapter } from "../helper/embeddingGenerator.js";
import { linkFetcher } from "../helper/linkIngest.js";
import { googleClassroomAdapter, SCOPES, listAll } from "../services/integrations/googleClassroom/googleApiClient.js";

/** Serves a fake in-memory list through the real pagination helper, `fakes.classroom.pageSize` items at a time. */
const paged = (fakes, items) =>
  listAll((pageToken) => {
    const size = fakes.classroom.pageSize || 1000;
    const start = pageToken ? Number(pageToken) : 0;
    const page = items.slice(start, start + size);
    const nextPageToken = start + size < items.length ? String(start + size) : undefined;
    return Promise.resolve({ data: { items: page, nextPageToken } });
  }, "items");

export { pool };

export const PASSWORD = "Passw0rdGood";
let passwordHash;

const TABLES = [
  "feedback",
  "live_poll_responses",
  "live_polls",
  "live_answers",
  "live_questions",
  "live_participants",
  "live_sessions",
  "llm_usage_log",
  "practice_sessions",
  "learning_reports",
  "notifications",
  "group_memberships",
  "groups",
  "pool_language_state",
  "question_pool",
  "learning_objectives",
  "student_answers",
  "generated_questions",
  "assessment_attempts",
  "assessment_resources",
  "resource_chunks",
  "resources",
  "enrollments",
  "question_blocks",
  "assessments",
  "users",
];

export const resetDatabase = async () => {
  await pool.query(`TRUNCATE ${TABLES.join(", ")} RESTART IDENTITY CASCADE`);
};

export const createUser = async ({ name, role = "student", verified = true, email } = {}) => {
  passwordHash ??= await bcrypt.hash(PASSWORD, 4);
  const userName = name || `${role}-${Math.random().toString(36).slice(2, 8)}`;
  const { rows } = await pool.query(
    `INSERT INTO users (name, email, password, role, verified, provider)
     VALUES ($1, $2, $3, $4, $5, 'manual')
     RETURNING id, name, email, role`,
    [userName, email || `${userName}@test.io`, passwordHash, role, verified]
  );
  return rows[0];
};

export const auth = (user) =>
  `Bearer ${jwt.sign({ id: user.id, email: user.email, role: user.role }, process.env.JWT_SECRET)}`;

/**
 * A Phase 1-style assessment (no objectives). `status: "published"` makes it
 * startable by students through the legacy generator.
 */
export const createAssessment = async (
  instructor,
  blocks = [{ type: "multiple_choice", count: 2, duration: 60, positive: 1, negative: 0 }],
  { status = "draft" } = {}
) => {
  const { rows } = await pool.query(
    `INSERT INTO assessments (title, prompt, instructor_id, status) VALUES ('Sample', 'General knowledge', $1, $2) RETURNING *`,
    [instructor.id, status]
  );
  for (const b of blocks) {
    await pool.query(
      `INSERT INTO question_blocks (assessment_id, question_type, question_count, duration_per_question, num_options, positive_marks, negative_marks)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [rows[0].id, b.type, b.count, b.duration, b.type === "multiple_choice" ? 4 : null, b.positive ?? 1, b.negative ?? 0]
    );
  }
  return rows[0];
};

export const enroll = (assessment, student) =>
  pool.query(`INSERT INTO enrollments (assessment_id, student_id) VALUES ($1, $2)`, [assessment.id, student.id]);

/** Move an attempt's clock into the past to simulate elapsed time. */
export const shiftAttemptTime = (attemptId, seconds) =>
  pool.query(
    `UPDATE assessment_attempts
     SET started_at = started_at - make_interval(secs => $2),
         current_question_started_at = current_question_started_at - make_interval(secs => $2)
     WHERE id = $1`,
    [attemptId, seconds]
  );

export const MCQ_QUESTIONS = [
  { question_type: "multiple_choice", question_text: "Capital of France?", options: ["A. Paris", "B. Rome", "C. Madrid", "D. Berlin"], correct_answer: "A" },
  { question_type: "multiple_choice", question_text: "2 + 2 = ?", options: ["3", "4", "5", "6"], correct_answer: "B. 4" },
  { question_type: "true_false", question_text: "The sky is blue.", options: null, correct_answer: true },
];

const SYNTH = {
  en: { stem: (n) => `Synthetic question number ${n} about the lesson?`, options: (n) => ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"].map((o) => `${o} ${n}`), answer: (n) => `Model answer ${n}`, keyword: "lesson" },
  ur: { stem: (n) => `سبق کے بارے میں سوال نمبر ${n} کیا ہے؟`, options: (n) => ["پہلا", "دوسرا", "تیسرا", "چوتھا", "پانچواں", "چھٹا"].map((o) => `${o} ${n}`), answer: (n) => `نمونہ جواب ${n}`, keyword: "سبق" },
  ar: { stem: (n) => `ما هو السؤال رقم ${n} عن الدرس؟`, options: (n) => ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس"].map((o) => `${o} ${n}`), answer: (n) => `إجابة نموذجية ${n}`, keyword: "الدرس" },
  fa: { stem: (n) => `پرسش شماره ${n} درباره درس چیست؟`, options: (n) => ["یکم", "دوم", "سوم", "چهارم", "پنجم", "ششم"].map((o) => `${o} ${n}`), answer: (n) => `پاسخ نمونه ${n}`, keyword: "درس" },
};
let synthCounter = 0;

/** A valid question for a generator request (unique stem per call). */
export const syntheticQuestion = (request, language, chunkIds = []) => {
  synthCounter += 1;
  const n = synthCounter;
  const t = SYNTH[language] || SYNTH.en;
  const base = { question_type: request.question_type, difficulty: request.difficulty, question_text: t.stem(n), source_chunk_ids: chunkIds.slice(0, 2) };
  if (request.question_type === "multiple_choice") {
    const options = t.options(n).slice(0, request.num_options || 4);
    return { ...base, options, correct_answer: options[n % options.length] };
  }
  if (request.question_type === "true_false") return { ...base, options: null, correct_answer: n % 2 === 0 };
  if (request.question_type === "fill_blank") {
    const [a, b] = t.options(n);
    return { ...base, question_text: `${t.stem(n)} [[1]] … [[2]]`, options: null, correct_answer: { blanks: [[a], [b, `${b}!`]] } };
  }
  if (request.question_type === "matching") {
    const words = t.options(n).slice(0, request.num_options || 4);
    return { ...base, options: null, pairs: words.map((w, i) => [w, `${t.answer(n)} ${i + 1}`]), correct_answer: { partial_credit: true } };
  }
  return { ...base, options: null, correct_answer: { answer: t.answer(n), required_keywords: [t.keyword], min_required_match: 1 } };
};

/** Deterministic bag-of-words vector: texts sharing words are similar. */
export const fakeEmbedding = (text) => {
  const vector = new Array(384).fill(0);
  const words = String(text)
    .replace(/^(passage|query): /, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  for (const word of words) {
    let h = 0;
    for (const ch of word) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    vector[h % 384] += 1;
  }
  vector[383] += 0.01; // never the zero vector
  const norm = Math.hypot(...vector);
  return vector.map((v) => v / norm);
};

/** Roughly what the e5 tokenizer reports: ~1.9 tokens per word plus 2 specials. */
export const fakeTokenCount = (text) => Math.ceil(String(text).split(/\s+/u).filter(Boolean).length * 1.9) + 2;

/**
 * Replace every external service with an in-memory fake.
 * Returns the captured emails and lets tests change the AI output.
 */
export const installFakes = () => {
  const sentEmails = [];
  const fakes = {
    sentEmails,
    aiQuestions: MCQ_QUESTIONS,
    verifiedTokens: {},
  };
  // Purpose-aware fake LLM. Tests can override a purpose via fakes.ai[purpose].
  fakes.ai = {
    objective_extraction: (prompt) => {
      const chunkIds = [...prompt.matchAll(/\[chunk (\d+)\]/g)].map((m) => Number(m[1]));
      return JSON.stringify(fakes.aiObjectives(chunkIds));
    },
  };
  fakes.aiObjectives = (chunkIds) => [
    { text: "Explain how plants make food", description: "Photosynthesis inputs and outputs", source_chunk_ids: chunkIds.slice(0, 2), weight: 2 },
    { text: "Describe the role of chlorophyll", description: "Light absorption", source_chunk_ids: chunkIds.slice(0, 1), weight: 1 },
    { text: "Identify where photosynthesis happens", description: "Chloroplasts and leaves", source_chunk_ids: chunkIds.slice(-1), weight: 1 },
  ];
  fakes.prompts = [];
  fakes.ai.study_plan = (prompt) => {
    const objectiveIds = [...prompt.matchAll(/\[objective (\d+)\]/g)].map((m) => Number(m[1]));
    const chunks = [...prompt.matchAll(/\[chunk (\d+)\] \(objective (\d+)/g)].map((m) => ({ id: Number(m[1]), objective: Number(m[2]) }));
    return JSON.stringify({
      summary: "Focus on the weak objectives.",
      steps: objectiveIds.map((id) => ({
        objective_id: id,
        focus: `Review objective ${id}`,
        why: "Low accuracy",
        activities: ["Re-read the passages", "Practise questions"],
        source_chunk_ids: chunks.filter((c) => c.objective === id).map((c) => c.id).concat([999999]),
      })),
      encouragement: "You can do it.",
    });
  };
  fakes.ai.question_generation = (prompt) => {
    const request = prompt.match(/REQUEST_JSON: (.*)/);
    if (!request) return JSON.stringify(fakes.aiQuestions);
    const language = (prompt.match(/LANGUAGE: (\w+)/) || [])[1] || "en";
    const chunkIds = [...prompt.matchAll(/\[chunk (\d+)\]/g)].map((m) => Number(m[1]));
    return JSON.stringify(
      JSON.parse(request[1]).flatMap((r) =>
        Array.from({ length: r.count }, () => syntheticQuestion(r, language, chunkIds))
      )
    );
  };
  aiAdapter.generate = async (prompt, options = {}) => {
    fakes.prompts.push({ purpose: options.purpose, prompt });
    // Pool generation purposes share the question generator's fake (looked up at call time).
    const generatorPrompt = !fakes.ai[options.purpose] && String(prompt).includes("REQUEST_JSON:");
    const purpose = String(options.purpose || "").startsWith("pool_") || generatorPrompt ? "question_generation" : options.purpose;
    const responder = fakes.ai[purpose];
    if (responder) return responder(prompt, options);
    return JSON.stringify(fakes.aiQuestions);
  };
  mailer.send = async (message) => {
    sentEmails.push(message);
  };
  captchaVerifier.verify = async () => ({ success: true, score: 0.9 });
  firebaseVerifier.verifyIdToken = async (token) => {
    const decoded = fakes.verifiedTokens[token];
    if (!decoded) throw new Error("Firebase: invalid token");
    return decoded;
  };
  embeddingAdapter.embed = async (texts) => texts.map(fakeEmbedding);
  // Web pages: fakes.pages[url] = { body, contentType } or a default article.
  fakes.pages = {};
  fakes.fetchedUrls = [];
  linkFetcher.fetch = async (url) => {
    fakes.fetchedUrls.push(String(url));
    const page = fakes.pages[String(url)];
    if (page instanceof Error) throw page;
    return {
      body:
        page?.body ??
        `<html><head><title>Lesson page</title></head><body><nav>Menu Home About</nav><article><h1>Photosynthesis</h1>${"<p>Plants use sunlight, water and carbon dioxide to make sugar in their green leaves every single day.</p>".repeat(20)}</article></body></html>`,
      contentType: page?.contentType || "text/html; charset=utf-8",
      finalUrl: String(url),
    };
  };
  embeddingAdapter.countTokens = async (text) => fakeTokenCount(text);

  // Fake Google Classroom "server": tests configure fakes.classroom.* before acting.
  fakes.classroom = {
    email: "teacher@school.edu",
    scope: SCOPES.join(" "),
    exchangeCodeFails: false,
    refreshTokenFails: false,
    courses: [],
    studentsByCourse: {},
    pageSize: null, // set small to exercise real multi-page pagination (listAll)
    courseWork: {},
    submissionsByCourseWork: {},
    nextCourseWorkId: 1,
    rateLimitedOnce: false,
    projectPermissionDenied: false,
    revoked: [],
  };
  googleClassroomAdapter.getAuthUrl = ({ state }) =>
    `https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&include_granted_scopes=true&prompt=consent&scope=${encodeURIComponent(
      fakes.classroom.scope
    )}&state=${encodeURIComponent(state)}`;
  googleClassroomAdapter.exchangeCode = async ({ code }) => {
    if (fakes.classroom.exchangeCodeFails || code === "bad-code") {
      const e = new Error("invalid_grant: Malformed auth code.");
      e.code = "invalid_grant";
      throw e;
    }
    return { access_token: `fake-access-${code}`, refresh_token: `fake-refresh-${code}`, expiry_date: Date.now() + 3600_000, scope: fakes.classroom.scope };
  };
  googleClassroomAdapter.refreshAccessToken = async ({ refreshToken }) => {
    if (fakes.classroom.refreshTokenFails) {
      const e = new Error("invalid_grant: Token has been expired or revoked.");
      e.code = "invalid_grant";
      throw e;
    }
    return { access_token: `fake-access-refreshed-${refreshToken}`, expiry_date: Date.now() + 3600_000, scope: fakes.classroom.scope };
  };
  googleClassroomAdapter.revokeToken = async ({ token }) => {
    fakes.classroom.revoked.push(token);
  };
  googleClassroomAdapter.getUserInfo = async () => ({ email: fakes.classroom.email, verifiedEmail: true });
  googleClassroomAdapter.listCourses = async () => paged(fakes, fakes.classroom.courses);
  googleClassroomAdapter.listStudents = async ({ courseId }) => paged(fakes, fakes.classroom.studentsByCourse[courseId] || []);
  googleClassroomAdapter.createCourseWork = async ({ courseId, body }) => {
    const id = String(fakes.classroom.nextCourseWorkId++);
    const courseWork = { id, courseId, state: "PUBLISHED", ...body };
    fakes.classroom.courseWork[id] = courseWork;
    fakes.classroom.submissionsByCourseWork[id] = [];
    return courseWork;
  };
  googleClassroomAdapter.patchCourseWork = async ({ courseWorkId, body }) => {
    const existing = fakes.classroom.courseWork[courseWorkId];
    if (!existing) throw new Error("courseWork not found");
    Object.assign(existing, body);
    return existing;
  };
  googleClassroomAdapter.listStudentSubmissions = async ({ courseWorkId, userId }) => {
    const subs = fakes.classroom.submissionsByCourseWork[courseWorkId] || [];
    return userId ? subs.filter((s) => s.userId === userId) : subs;
  };
  googleClassroomAdapter.patchGrade = async ({ courseWorkId, submissionId, body }) => {
    if (fakes.classroom.projectPermissionDenied) {
      const e = new Error("ProjectPermissionDenied: coursework was not created by this project.");
      e.code = 403;
      throw e;
    }
    if (fakes.classroom.rateLimitedOnce) {
      fakes.classroom.rateLimitedOnce = false;
      const e = new Error("Quota exceeded for quota metric.");
      e.code = 429;
      throw e;
    }
    const sub = (fakes.classroom.submissionsByCourseWork[courseWorkId] || []).find((s) => s.id === submissionId);
    if (!sub) throw new Error("submission not found");
    Object.assign(sub, body);
    return sub;
  };
  googleClassroomAdapter.returnSubmission = async ({ courseWorkId, submissionId }) => {
    const sub = (fakes.classroom.submissionsByCourseWork[courseWorkId] || []).find((s) => s.id === submissionId);
    if (sub) sub.state = "RETURNED";
  };

  return fakes;
};

/** Add a fake Classroom submission for a student on a courseWork created via the fake adapter. */
export const addFakeSubmission = (fakes, courseWorkId, { userId, id }) => {
  fakes.classroom.submissionsByCourseWork[courseWorkId] ??= [];
  fakes.classroom.submissionsByCourseWork[courseWorkId].push({ id: id || `sub-${userId}-${courseWorkId}`, userId: String(userId), courseWorkId, state: "CREATED" });
};

/**
 * Start an exam and move through every question without answering (the
 * engine serves one question at a time, so a full set exists only after
 * the student has gone through it). Returns { attemptId, result }.
 */
export const playThrough = async (app, request, assessmentId, student, language = "en") => {
  const started = await request(app)
    .post(`/api/taking/assessments/${assessmentId}/start`)
    .set("Authorization", auth(student))
    .send({ language });
  if (started.status !== 200) throw new Error(`start failed: ${started.status} ${JSON.stringify(started.body)}`);
  let current = started.body.data;
  for (let i = 0; i < current.totalQuestions; i++) {
    const next = await request(app)
      .post(`/api/taking/attempts/${started.body.data.attemptId}/advance`)
      .set("Authorization", auth(student))
      .send({ fromIndex: i });
    if (next.body.data.finished) return { attemptId: started.body.data.attemptId, result: next.body.data.result };
    current = next.body.data;
  }
  throw new Error("exam did not finish");
};

/** Emails are sent fire-and-forget; give them a tick to be captured. */
export const flushEmails = () => new Promise((resolve) => setTimeout(resolve, 20));
