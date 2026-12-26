/**
 * Rich demo backend for FYP screenshots: a throwaway PGlite database, every external
 * service faked (same technique as demoServer.mjs), but with a much richer, realistic
 * seed: a "Plant Biology: Photosynthesis" assessment with 6 real objectives, a native
 * English+Urdu question pool, 6 named students with varied completed/in-progress
 * attempts, one proctored attempt with real events, exam controls, a plan assignment,
 * and a full Google Classroom connect/import/post/sync flow (fake Google API server).
 *
 * Does NOT drive the live classroom session or take any screenshots — that needs real
 * browser interaction and is done by captureAll.mjs against the server this starts.
 *
 *   PHOTOSYNTHESIS_PDF_PATH=<path> node screenshotSeed.mjs <backendDir> <port>
 * Prints "SEED READY <port> <json ids>" when listening.
 */
import os from "os";
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { pathToFileURL } from "url";

const backendDir = path.resolve(process.argv[2]);
const port = Number(process.argv[3] || 5099);
const pdfPath = process.env.PHOTOSYNTHESIS_PDF_PATH;
const imp = (rel) => import(pathToFileURL(path.join(backendDir, rel)).href);
const require = createRequire(path.join(backendDir, "package.json"));

Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET: "demo-jwt-secret-not-for-production",
  FRONTEND_URL: process.env.DEMO_FRONTEND_URL || "http://127.0.0.1:5175",
  EMAIL_PROVIDER: "smtp",
  EMAIL_USER: "noreply@example.com",
  EMAIL_PASS: "unused",
  EMAIL_FROM: "",
  BREVO_API_KEY: "",
  RESEND_API_KEY: "",
  RECAPTCHA_SECRET_KEY: "unused",
  FIREBASE_PROJECT_ID: "demo",
  FIREBASE_CLIENT_EMAIL: "demo@example.com",
  FIREBASE_PRIVATE_KEY: "unused",
  GEMINI_API_KEYS: "",
  GEMINI_API_KEY: "",
  GEMINI_CREATION_API_KEY_1: "unused",
  GEMINI_CREATION_API_KEY_2: "",
  GROQ_API_KEY: "",
  TRUST_PROXY: "",
  OCR_GEMINI_FALLBACK: "",
  STORAGE_DRIVER: "local",
  STORAGE_LOCAL_DIR: path.join(os.tmpdir(), "gradix-screenshot-storage"),
  R2_ACCOUNT_ID: "",
  R2_ACCESS_KEY_ID: "",
  R2_SECRET_ACCESS_KEY: "",
  R2_BUCKET: "",
  SENTRY_DSN: "",
  SUPERADMIN_PASSWORD: "",
  SEED_PASSWORD: "",
  // Google Classroom: a dummy client id/secret turns the integration ON; the whole
  // googleapis client is faked below, so no real Google call is ever made.
  GOOGLE_CLIENT_ID: "demo-classroom-client-id",
  GOOGLE_CLIENT_SECRET: "demo-classroom-client-secret",
  GOOGLE_REDIRECT_URI: "http://127.0.0.1:" + port + "/api/integrations/google-classroom/callback",
  TOKEN_ENCRYPTION_KEY: "1122334455667788112233445566778800112233445566778811223344556677",
});

const { runner } = require("node-pg-migrate");
await runner({
  databaseUrl: { host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD },
  dir: path.join(backendDir, "migrations"),
  direction: "up",
  count: Infinity,
  migrationsTable: "pgmigrations",
  log: () => {},
});

const request = require("supertest");
const jwt = require("jsonwebtoken");
const { createServer } = await import("http");
const { default: app } = await imp("app.js");
const { queueAdapter } = await imp("jobs/queue.js");
const { getJobDefinition } = await imp("jobs/registry.js");
const { attachRealtime } = await imp("services/live/realtime.js");
const h = await imp("tests/helpers.js");
const { pool, resetDatabase, createUser, auth, installFakes, enroll, addFakeSubmission } = h;

const fakes = installFakes();
queueAdapter.mode = "inline";

await resetDatabase();

const log = (...a) => console.error("[seed]", ...a);

// ------------------------------------------------------------------ users
const mk = (name, role, email) => createUser({ name, role, email });
const ids = { students: [] };
ids.instructor = (await mk("Dr. Ayesha Raza", "instructor", "ayesha.raza@demo.io")).id;
ids.superAdmin = (await mk("Imran Qureshi", "super_admin", "imran.qureshi@demo.io")).id;
ids.admin = (await mk("Sana Tariq", "admin", "sana.tariq@demo.io")).id;
const studentDefs = [
  ["Ahmed Hassan", "ahmed.hassan@demo.io"],
  ["Fatima Noor", "fatima.noor@demo.io"],
  ["Omer Siddiqui", "omer.siddiqui@demo.io"],
  ["Zainab Malik", "zainab.malik@demo.io"],
  ["Hamza Tariq", "hamza.tariq@demo.io"],
  ["Mariam Yousuf", "mariam.yousuf@demo.io"],
  ["Bilal Sheikh", "bilal.sheikh@demo.io"],
  ["Sara Imran", "sara.imran@demo.io"],
];
for (const [name, email] of studentDefs) ids.students.push((await mk(name, "student", email)).id);

const row = async (sql, params) => (await pool.query(sql, params)).rows[0];
const instructor = await row("SELECT id, email, role, name FROM users WHERE id = $1", [ids.instructor]);
const superAdmin = await row("SELECT id, email, role, name FROM users WHERE id = $1", [ids.superAdmin]);
const admin = await row("SELECT id, email, role, name FROM users WHERE id = $1", [ids.admin]);
const studentRows = await Promise.all(ids.students.map((id) => row("SELECT id, email, role, name FROM users WHERE id = $1", [id])));
const [sAhmed, sFatima, sOmer, sZainab, sHamza, sMariam, sBilal, sSara] = studentRows;

// ------------------------------------------------------------------ realistic objectives
fakes.aiObjectives = (chunkIds) => [
  { text: "Explain the overall process of photosynthesis", description: "How plants convert light energy into chemical energy stored in glucose", source_chunk_ids: chunkIds.slice(0, 2), weight: 2 },
  { text: "Describe the role of chlorophyll in capturing light", description: "Why leaves are green and how chlorophyll absorbs light energy", source_chunk_ids: chunkIds.slice(0, 1), weight: 1.5 },
  { text: "Identify the structure of the chloroplast", description: "Thylakoids, grana and the stroma, and where each stage of photosynthesis happens", source_chunk_ids: chunkIds.slice(1, 2), weight: 1 },
  { text: "Compare the light-dependent and light-independent reactions", description: "What happens in the thylakoid membrane versus the stroma (Calvin cycle)", source_chunk_ids: chunkIds.slice(2, 3), weight: 1.5 },
  { text: "Explain gas exchange through stomata", description: "How carbon dioxide enters and oxygen leaves through small pores on the leaf", source_chunk_ids: chunkIds.slice(-2), weight: 1 },
  { text: "Describe how photosynthesis affects the carbon cycle", description: "Photosynthesis as a sink for atmospheric carbon dioxide and source of oxygen", source_chunk_ids: chunkIds.slice(-1), weight: 1 },
];

// ------------------------------------------------------------------ realistic question bank
const EN_MCQ = [
  { stem: "Which pigment inside the chloroplast absorbs most of the light energy used in photosynthesis?", correct: "Chlorophyll", wrong: ["Keratin", "Hemoglobin", "Melanin"] },
  { stem: "In which plant organelle does photosynthesis mainly take place?", correct: "The chloroplast", wrong: ["The mitochondrion", "The nucleus", "The ribosome"] },
  { stem: "Which gas do plants take in from the air to build glucose?", correct: "Carbon dioxide", wrong: ["Nitrogen", "Helium", "Methane"] },
  { stem: "What gas is released as a by-product of photosynthesis?", correct: "Oxygen", wrong: ["Hydrogen", "Ozone", "Argon"] },
  { stem: "What are the small pores on a leaf's surface that let gases move in and out?", correct: "Stomata", wrong: ["Xylem vessels", "Root hairs", "Petals"] },
  { stem: "Where in the chloroplast do the light-dependent reactions take place?", correct: "The thylakoid membrane", wrong: ["The cell wall", "The vacuole", "The Golgi body"] },
  { stem: "What are the two main raw materials a plant needs to carry out photosynthesis?", correct: "Water and carbon dioxide", wrong: ["Oxygen and nitrogen", "Glucose and starch", "Soil minerals only"] },
  { stem: "What sugar molecule is the main product of photosynthesis?", correct: "Glucose", wrong: ["Sucrose only", "Cellulose", "Lactose"] },
  { stem: "Which part of the plant usually has the most chloroplasts?", correct: "The leaf mesophyll cells", wrong: ["The root tip", "The woody stem", "The seed coat"] },
  { stem: "What is the fluid-filled space surrounding the thylakoids called?", correct: "The stroma", wrong: ["The cytoplasm", "The cell wall", "The vacuole"] },
  { stem: "During the Calvin cycle, carbon dioxide is fixed into which type of molecule?", correct: "A simple sugar", wrong: ["A fatty acid", "An amino acid", "A nucleic acid"] },
  { stem: "What happens to most of the oxygen produced during photosynthesis?", correct: "It diffuses out through the stomata", wrong: ["It is stored permanently in the roots", "It converts back into carbon dioxide", "It is used to digest starch"] },
  { stem: "Why do most leaves appear green to our eyes?", correct: "Chlorophyll reflects green light", wrong: ["Leaves absorb all colours equally", "Green is the only colour in sunlight", "Water droplets scatter green light"] },
  { stem: "Which environmental factor, when increased moderately, generally speeds up photosynthesis?", correct: "Light intensity", wrong: ["Darkness", "Soil salinity", "Air pressure alone"] },
  { stem: "What role does water play during the light-dependent reactions?", correct: "It is split to release electrons and oxygen", wrong: ["It cools the leaf surface only", "It is converted directly into starch", "It blocks sunlight from the chloroplast"] },
  { stem: "How does photosynthesis relate to the global carbon cycle?", correct: "It removes carbon dioxide from the atmosphere", wrong: ["It only adds carbon dioxide to the air", "It has no effect on atmospheric gases", "It converts oxygen into nitrogen"] },
  { stem: "A pair of guard cells on a leaf controls the opening and closing of which structure?", correct: "A stoma", wrong: ["A lenticel", "A root hair", "A petal"] },
  { stem: "Besides chlorophyll, which accessory pigments give autumn leaves their orange and yellow colours?", correct: "Carotenoids", wrong: ["Keratin fibres", "Collagen strands", "Melanin granules"] },
  { stem: "What transports water from the roots up to the leaves for use in photosynthesis?", correct: "Xylem tissue", wrong: ["Phloem tissue", "Nerve tissue", "Epidermal hair"] },
  { stem: "Which organisms are called producers because they make their own food by photosynthesis?", correct: "Green plants and algae", wrong: ["Fungi and bacteria only", "Carnivorous animals", "Decomposers alone"] },
  { stem: "Compared with cellular respiration, what does photosynthesis do with energy?", correct: "It stores energy by building glucose", wrong: ["It releases stored energy as heat only", "It destroys glucose completely", "It has no link to energy at all"] },
  { stem: "On a hot, dry day, what often happens to a leaf's stomata to reduce water loss?", correct: "They close partially or fully", wrong: ["They widen permanently", "They turn red", "They detach from the leaf"] },
];
const EN_TF = [
  { stem: "Photosynthesis in plants only happens at night.", correct: false },
  { stem: "Chlorophyll is the main pigment that captures light energy for photosynthesis.", correct: true },
  { stem: "Stomata are mainly responsible for exchanging gases between a leaf and the air.", correct: true },
  { stem: "Animals, not plants, are the main producers of oxygen through photosynthesis.", correct: false },
  { stem: "The Calvin cycle uses carbon dioxide to build sugar molecules.", correct: true },
  { stem: "Photosynthesis takes place inside the mitochondria of a plant cell.", correct: false },
  { stem: "Xylem tissue carries water from the roots up to the leaves.", correct: true },
  { stem: "A plant can carry out photosynthesis without any water at all.", correct: false },
  { stem: "Carotenoid pigments can help capture light energy in addition to chlorophyll.", correct: true },
  { stem: "Guard cells have no role in opening or closing the stomata.", correct: false },
];
const UR_MCQ = [
  { stem: "پودوں میں روشنی کی توانائی جذب کرنے والا بنیادی سبز مادہ کون سا ہے؟", correct: "کلوروفل", wrong: ["کیریٹین", "ہیموگلوبن", "میلانین"] },
  { stem: "پودوں کے خلیے کے کس حصے میں غذائی تیاری کا عمل ہوتا ہے؟", correct: "کلوروپلاسٹ", wrong: ["مائٹوکونڈریا", "مرکزہ", "رائبوسوم"] },
  { stem: "پودے ہوا سے گلوکوز بنانے کے لیے کون سی گیس جذب کرتے ہیں؟", correct: "کاربن ڈائی آکسائیڈ", wrong: ["نائٹروجن", "ہیلیم", "میتھین"] },
  { stem: "غذائی تیاری کے عمل میں کون سی گیس باہر خارج ہوتی ہے؟", correct: "آکسیجن", wrong: ["ہائیڈروجن", "اوزون", "آرگن"] },
  { stem: "پتے کی سطح پر موجود چھوٹے سوراخ جو گیسوں کی آمد و رفت میں مدد دیتے ہیں، کیا کہلاتے ہیں؟", correct: "روزن", wrong: ["زائلم", "جڑ کے بال", "پنکھڑیاں"] },
  { stem: "کلوروپلاسٹ کا وہ حصہ جہاں روشنی پر منحصر عمل ہوتا ہے، کیا کہلاتا ہے؟", correct: "تھائیلاکائیڈ جھلی", wrong: ["خلیے کی دیوار", "خلا", "گولگی جسم"] },
  { stem: "غذائی تیاری کے لیے پودے کو کن دو بنیادی اجزاء کی ضرورت ہوتی ہے؟", correct: "پانی اور کاربن ڈائی آکسائیڈ", wrong: ["آکسیجن اور نائٹروجن", "گلوکوز اور نشاستہ", "صرف معدنیات"] },
  { stem: "غذائی تیاری کی پیداوار میں بننے والی بنیادی شکر کون سی ہے؟", correct: "گلوکوز", wrong: ["صرف سوکروز", "سیلولوز", "لیکٹوز"] },
  { stem: "پودے کا کون سا حصہ عام طور پر سب سے زیادہ کلوروپلاسٹ رکھتا ہے؟", correct: "پتے کے خلیے", wrong: ["جڑ کی نوک", "لکڑی کا تنا", "بیج کا چھلکا"] },
  { stem: "تھائیلاکائیڈ کے ارد گرد موجود مائع سے بھری جگہ کیا کہلاتی ہے؟", correct: "اسٹروما", wrong: ["سائٹوپلازم", "خلیے کی دیوار", "خلا"] },
  { stem: "پانی کو جڑوں سے پتوں تک پہنچانے کا کام کون سا ٹشو کرتا ہے؟", correct: "زائلم", wrong: ["فلوئم", "اعصابی ریشہ", "جلدی بافت"] },
  { stem: "پتے پر موجود روزن کو کھولنے اور بند کرنے کا کام کون سے خلیے کرتے ہیں؟", correct: "محافظ خلیے", wrong: ["جڑ کے بال", "پنکھڑی کے خلیے", "بیج کے خلیے"] },
  { stem: "خزاں میں پتوں کا رنگ نارنجی اور پیلا ہونے کی وجہ کون سا روغن ہے؟", correct: "کیروٹینائیڈ", wrong: ["کیریٹین", "میلانین", "ہیموگلوبن"] },
  { stem: "وہ جاندار جو سورج کی روشنی سے خود اپنی غذا بناتے ہیں، کیا کہلاتے ہیں؟", correct: "پیداکار", wrong: ["صارفین", "قزّاب", "خردبینی جرثومے صرف"] },
  { stem: "گرم اور خشک موسم میں پانی کے ضیاع کو روکنے کے لیے روزن عموماً کیا کرتے ہیں؟", correct: "جزوی یا مکمل بند ہو جاتے ہیں", wrong: ["مستقل کھل جاتے ہیں", "رنگ بدل لیتے ہیں", "پتے سے الگ ہو جاتے ہیں"] },
  { stem: "کیلون سائیکل میں کاربن ڈائی آکسائیڈ کو کس قسم کے مالیکیول میں تبدیل کیا جاتا ہے؟", correct: "سادہ شکر", wrong: ["چکنائی کا تیزاب", "امینو ایسڈ", "نیوکلیک ایسڈ"] },
  { stem: "روشنی پر منحصر مرحلے میں پانی کے ٹوٹنے سے کیا پیدا ہوتا ہے؟", correct: "الیکٹران اور آکسیجن", wrong: ["صرف نشاستہ", "کاربن ڈائی آکسائیڈ", "صرف حرارت"] },
  { stem: "پتوں کا سبز رنگ نظر آنے کی بنیادی وجہ کیا ہے؟", correct: "کلوروفل سبز روشنی کو منعکس کرتا ہے", wrong: ["پتے تمام رنگ یکساں جذب کرتے ہیں", "سورج کی روشنی میں صرف سبز رنگ ہوتا ہے", "پانی کے قطرے سبز روشنی بکھیرتے ہیں"] },
  { stem: "غذائی تیاری کے عمل کا موازنہ خلوی تنفس سے کریں تو یہ توانائی کے ساتھ کیا کرتا ہے؟", correct: "گلوکوز بنا کر توانائی ذخیرہ کرتا ہے", wrong: ["ذخیرہ شدہ توانائی صرف حرارت میں بدلتا ہے", "گلوکوز کو مکمل ختم کر دیتا ہے", "توانائی سے اس کا کوئی تعلق نہیں"] },
  { stem: "روشنی کی شدت میں معتدل اضافہ عموماً غذائی تیاری کی رفتار پر کیا اثر ڈالتا ہے؟", correct: "رفتار بڑھا دیتا ہے", wrong: ["رفتار کم کر دیتا ہے", "کوئی اثر نہیں ہوتا", "عمل مکمل رک جاتا ہے"] },
  { stem: "پتے کے کس حصے کے خلیوں میں عام طور پر سب سے زیادہ کلوروپلاسٹ پائے جاتے ہیں؟", correct: "میزوفل خلیے", wrong: ["جلدی خلیے", "نسیجی خلیے صرف", "بیرونی چھلکا"] },
];
const UR_TF = [
  { stem: "پودوں میں غذائی تیاری کا عمل صرف رات کو ہوتا ہے۔", correct: false },
  { stem: "کلوروفل وہ بنیادی مادہ ہے جو روشنی کی توانائی جذب کرتا ہے۔", correct: true },
  { stem: "روزن پتے اور ہوا کے درمیان گیسوں کے تبادلے میں اہم کردار ادا کرتے ہیں۔", correct: true },
  { stem: "آکسیجن پیدا کرنے کا بنیادی ذریعہ جانور ہیں، پودے نہیں۔", correct: false },
  { stem: "زائلم ٹشو جڑوں سے پانی پتوں تک پہنچاتا ہے۔", correct: true },
  { stem: "پودا بغیر پانی کے بھی پوری طرح غذائی تیاری کر سکتا ہے۔", correct: false },
  { stem: "کیروٹینائیڈ روغن کلوروفل کے علاوہ روشنی جذب کرنے میں مدد دے سکتے ہیں۔", correct: true },
  { stem: "محافظ خلیوں کا روزن کھولنے یا بند کرنے میں کوئی کردار نہیں ہوتا۔", correct: false },
  { stem: "کیلون سائیکل اسٹروما میں چلتا ہے، تھائیلاکائیڈ جھلی میں نہیں۔", correct: true },
  { stem: "سبز پودے اور طحالب پیداکار کہلاتے ہیں کیونکہ یہ خود اپنی غذا بناتے ہیں۔", correct: true },
];

let mcqN = 0,
  tfN = 0;
// The exam API never sends the correct answer to a student (by design); the seed script
// has to remember its own answer key by question text so it can "answer correctly" realistically.
const answerKeyByText = new Map();
const buildMcq = (bank, numOptions) => {
  const frame = bank[mcqN % bank.length];
  const variant = Math.floor(mcqN / bank.length);
  mcqN += 1;
  const suffixesEn = ["", " Consider the lesson material.", " Refer to the diagram discussed in class.", " Think about this week's reading.", " Review the chloroplast structure."];
  const suffixesUr = ["", " سبق کے مواد کو مدِنظر رکھیں۔", " جماعت میں زیرِ بحث خاکے سے رہنمائی لیں۔", " اس ہفتے کے سبق پر غور کریں۔"];
  const isUrdu = /[\u0600-\u06FF]/.test(frame.stem);
  const suffix = (isUrdu ? suffixesUr : suffixesEn)[variant % (isUrdu ? suffixesUr.length : suffixesEn.length)];
  const stem = frame.stem + suffix;
  const pos = mcqN % numOptions;
  const distractors = frame.wrong.slice(0, numOptions - 1);
  while (distractors.length < numOptions - 1) distractors.push(distractors[distractors.length % frame.wrong.length] || frame.wrong[0]);
  const options = [...distractors];
  options.splice(pos, 0, frame.correct);
  return { options: options.slice(0, numOptions), correct_answer: frame.correct };
};
const buildTf = (bank) => {
  const frame = bank[tfN % bank.length];
  const variant = Math.floor(tfN / bank.length);
  tfN += 1;
  const suffixesEn = ["", " True or false?", " Is this statement accurate?"];
  const suffixesUr = ["", " درست یا غلط؟", " کیا یہ بیان درست ہے؟"];
  const isUrdu = /[\u0600-\u06FF]/.test(frame.stem);
  const suffix = (isUrdu ? suffixesUr : suffixesEn)[variant % (isUrdu ? suffixesUr.length : suffixesEn.length)];
  return { stem: frame.stem + suffix, correct_answer: frame.correct };
};

fakes.ai.study_plan = (prompt) => {
  const matches = [...prompt.matchAll(/\[objective (\d+)\] ([^(]+)\(accuracy (\d+)/g)];
  const chunks = [...prompt.matchAll(/\[chunk (\d+)\] \(objective (\d+)/g)].map((m) => ({ id: Number(m[1]), objective: Number(m[2]) }));
  const weak = matches.filter((m) => Number(m[3]) < 70);
  const pick = weak.length ? weak : matches.slice(0, 2);
  return JSON.stringify({
    summary: "Your strongest area is how photosynthesis converts light into chemical energy overall; a couple of objectives around gas exchange and the carbon cycle could use another pass before the next assessment.",
    steps: pick.map((m) => {
      const id = Number(m[1]);
      const text = m[2].trim();
      return {
        objective_id: id,
        focus: text,
        why: `Your answers on "${text}" were below the class average, so a short, focused review here will raise your overall accuracy the most.`,
        activities: [
          `Re-read the section of the lesson covering "${text.toLowerCase()}" and note the key terms.`,
          "Try the three practice questions on this objective and check your reasoning against the explanation.",
          "Summarise the idea in your own words in two sentences, then compare with the lesson text.",
        ],
        source_chunk_ids: chunks.filter((c) => c.objective === id).map((c) => c.id).slice(0, 2),
      };
    }),
    encouragement: "You're close to a strong, well-rounded understanding of photosynthesis — a short focused review on these points should close the gap.",
  });
};

fakes.ai.question_generation = (prompt) => {
  const requestMatch = prompt.match(/REQUEST_JSON: (.*)/);
  if (!requestMatch) return JSON.stringify(fakes.aiQuestions);
  const language = (prompt.match(/LANGUAGE: (\w+)/) || [])[1] || "en";
  const chunkIds = [...prompt.matchAll(/\[chunk (\d+)\]/g)].map((m) => Number(m[1]));
  const requests = JSON.parse(requestMatch[1]);
  const out = [];
  for (const r of requests) {
    for (let i = 0; i < r.count; i++) {
      const base = { question_type: r.question_type, difficulty: r.difficulty, source_chunk_ids: chunkIds.slice(0, 2) };
      if (r.question_type === "multiple_choice") {
        const n = r.num_options || 4;
        const { options, correct_answer } = buildMcq(language === "ur" ? UR_MCQ : EN_MCQ, n);
        const frame = (language === "ur" ? UR_MCQ : EN_MCQ)[(mcqN - 1) % (language === "ur" ? UR_MCQ.length : EN_MCQ.length)];
        answerKeyByText.set(frame.stem, correct_answer);
        out.push({ ...base, question_text: frame.stem, options, correct_answer });
      } else if (r.question_type === "true_false") {
        const { stem, correct_answer } = buildTf(language === "ur" ? UR_TF : EN_TF);
        answerKeyByText.set(stem, correct_answer);
        out.push({ ...base, question_text: stem, options: null, correct_answer });
      } else {
        // not used in this seed, but keep valid as a fallback
        out.push({ ...base, question_type: "true_false", question_text: `Review question ${i}`, options: null, correct_answer: true });
      }
    }
  }
  return JSON.stringify(out);
};

// ------------------------------------------------------------------ the main assessment
const pdfBuffer = pdfPath ? fs.readFileSync(pdfPath) : Buffer.from("Photosynthesis lesson placeholder text.");
const created = await request(app)
  .post("/api/assessments")
  .set("Authorization", auth(instructor))
  .field("title", "Plant Biology: Photosynthesis")
  .field("prompt", "A unit test on how plants convert light into chemical energy, covering chlorophyll, chloroplast structure, the light and dark reactions, gas exchange and the carbon cycle.")
  .field(
    "question_blocks",
    JSON.stringify([
      { question_type: "multiple_choice", question_count: 6, duration_per_question: 900, num_options: 4, positive_marks: 2, negative_marks: 0.5 },
      { question_type: "true_false", question_count: 2, duration_per_question: 600, num_options: null, positive_marks: 1, negative_marks: 0.25 },
    ])
  )
  .attach("files", pdfBuffer, { filename: "Plant-Biology-Photosynthesis.pdf", contentType: "application/pdf" });
if (created.status !== 201 && created.status !== 200) throw new Error(`create assessment failed: ${created.status} ${JSON.stringify(created.body)}`);
ids.assessment = created.body.data.id;
log("assessment created", ids.assessment, "status", created.body.data.status);

// Give adaptive + weight edits a moment (objective extraction ran inline already).
await request(app)
  .put(`/api/assessments/${ids.assessment}`)
  .set("Authorization", auth(instructor))
  .send({ adaptive: true, show_live_score: true, negative_marking: true })
  .catch(() => {});

const published = await request(app).post(`/api/assessments/${ids.assessment}/publish`).set("Authorization", auth(instructor)).send({ languages: ["en", "ur"] });
if (published.status >= 300) throw new Error(`publish failed: ${published.status} ${JSON.stringify(published.body)}`);
const anyFailed = published.body.data.languages.some((l) => l.state === "failed");
if (anyFailed) {
  log("WARNING: a language fell short on first pass, retrying publish once:", JSON.stringify(published.body.data));
  const retry = await request(app).post(`/api/assessments/${ids.assessment}/publish/retry`).set("Authorization", auth(instructor));
  log("retry result", retry.status, JSON.stringify(retry.body.data));
}
log("published", JSON.stringify(published.body.data));

// Exam settings: proctoring "warn", an open window, shuffle on.
const nowIso = new Date().toISOString();
const futureIso = new Date(Date.now() + 1000 * 60 * 60 * 24 * 14).toISOString();
const pastIso = new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString();
await request(app)
  .put(`/api/assessments/${ids.assessment}/exam-settings`)
  .set("Authorization", auth(instructor))
  .send({ proctoring: "warn", maxViolations: 5, windowStart: pastIso, windowEnd: futureIso, lateJoinMinutes: 1440, timeZone: "Asia/Karachi", shuffleOptions: true })
  .then((r) => log("exam-settings", r.status));

// Enroll all 6 students.
for (const s of studentRows) {
  const r = await request(app).post(`/api/assessments/${ids.assessment}/enroll`).set("Authorization", auth(instructor)).send({ email: s.email });
  if (r.status >= 300) log("enroll failed for", s.email, r.status, JSON.stringify(r.body));
}
// Extra time for one student.
await request(app).put(`/api/assessments/${ids.assessment}/enrollments/${sZainab.id}/extra-time`).set("Authorization", auth(instructor)).send({ extraTime: 1.5 }).then((r) => log("extra-time", r.status));

// ------------------------------------------------------------------ attempts
const call = async (method, p, user) => {
  const req = request(app)[method](p).set("Authorization", auth(user));
  return req;
};
const answerAndAdvance = async (student, attemptId, question, wantCorrect) => {
  const key = answerKeyByText.get(question.question_text);
  let answer;
  if (question.options) {
    const correctText = key !== undefined ? key : question.options[0];
    answer = wantCorrect ? correctText : question.options.find((o) => o !== correctText) || question.options[0];
  } else {
    const correctBool = typeof key === "boolean" ? key : true;
    answer = wantCorrect ? correctBool : !correctBool;
  }
  await request(app).put(`/api/taking/attempts/${attemptId}/answers/${question.id}`).set("Authorization", auth(student)).send({ answer });
};

/** Drive a full attempt with a per-question correctness pattern (array of booleans, cycled). */
const runAttempt = async (student, language, pattern) => {
  const started = await request(app).post(`/api/taking/assessments/${ids.assessment}/start`).set("Authorization", auth(student)).send({ language, acceptProctoring: true });
  if (started.status !== 200) throw new Error(`start failed for ${student.email}: ${started.status} ${JSON.stringify(started.body)}`);
  let current = started.body.data;
  const attemptId = current.attemptId;
  let i = 0;
  while (current && !current.finished) {
    const wantCorrect = pattern[i % pattern.length];
    await answerAndAdvance(student, attemptId, current.question, wantCorrect);
    const next = await request(app).post(`/api/taking/attempts/${attemptId}/advance`).set("Authorization", auth(student)).send({ fromIndex: i });
    current = next.body.data;
    i += 1;
    if (i > 20) break; // safety
  }
  return attemptId;
};

// Ahmed: strong, mostly correct (adaptive should climb).
const ahmedAttempt = await runAttempt(sAhmed, "en", [true, true, true, true, false, true, true, true]);
log("Ahmed finished attempt", ahmedAttempt);

// Fatima: medium performance.
const fatimaAttempt = await runAttempt(sFatima, "en", [true, false, true, false, true, false, true, false]);
log("Fatima finished attempt", fatimaAttempt);

// Omer: weaker performance (adaptive should drop).
const omerAttempt = await runAttempt(sOmer, "en", [false, false, true, false, false, true, false, false]);
log("Omer finished attempt", omerAttempt);

// Zainab: proctored attempt with real events, then finishes.
const zainabStart = await request(app).post(`/api/taking/assessments/${ids.assessment}/start`).set("Authorization", auth(sZainab)).send({ language: "en", acceptProctoring: true });
let zCurrent = zainabStart.body.data;
const zAttemptId = zCurrent.attemptId;
for (const kind of ["tab_hidden", "copy", "tab_hidden"]) {
  await request(app).post(`/api/taking/attempts/${zAttemptId}/events`).set("Authorization", auth(sZainab)).send({ kind, questionIndex: 0 });
}
{
  let i = 0;
  while (zCurrent && !zCurrent.finished) {
    await answerAndAdvance(sZainab, zAttemptId, zCurrent.question, i % 2 === 0);
    const next = await request(app).post(`/api/taking/attempts/${zAttemptId}/advance`).set("Authorization", auth(sZainab)).send({ fromIndex: i });
    zCurrent = next.body.data;
    i += 1;
    if (i > 20) break;
  }
}
log("Zainab finished (proctored) attempt", zAttemptId);

// Hamza: in-progress exam, English (left on question 2).
const hamzaStart = await request(app).post(`/api/taking/assessments/${ids.assessment}/start`).set("Authorization", auth(sHamza)).send({ language: "en", acceptProctoring: true });
let hCurrent = hamzaStart.body.data;
await answerAndAdvance(sHamza, hCurrent.attemptId, hCurrent.question, true);
const hNext = await request(app).post(`/api/taking/attempts/${hCurrent.attemptId}/advance`).set("Authorization", auth(sHamza)).send({ fromIndex: 0 });
ids.hamzaAttempt = hCurrent.attemptId;
ids.hamzaQuestion = hNext.body.data.question;
log("Hamza left mid-exam (English) on attempt", ids.hamzaAttempt);

// Mariam: in-progress exam, Urdu (left on question 1).
const mariamStart = await request(app).post(`/api/taking/assessments/${ids.assessment}/start`).set("Authorization", auth(sMariam)).send({ language: "ur", acceptProctoring: true });
ids.mariamAttempt = mariamStart.body.data.attemptId;
ids.mariamQuestion = mariamStart.body.data.question;
log("Mariam left mid-exam (Urdu) on attempt", ids.mariamAttempt);

// Bilal: in-progress exam, English, further along than Hamza (for the two-student comparison).
const bilalStart = await request(app).post(`/api/taking/assessments/${ids.assessment}/start`).set("Authorization", auth(sBilal)).send({ language: "en", acceptProctoring: true });
let bCurrent = bilalStart.body.data;
for (let i = 0; i < 3 && bCurrent && !bCurrent.finished; i++) {
  await answerAndAdvance(sBilal, bCurrent.attemptId, bCurrent.question, i % 2 === 0);
  const next = await request(app).post(`/api/taking/attempts/${bCurrent.attemptId}/advance`).set("Authorization", auth(sBilal)).send({ fromIndex: i });
  bCurrent = next.body.data;
}
ids.bilalAttempt = bilalStart.body.data.attemptId;
ids.bilalQuestion = bCurrent.question;
log("Bilal left mid-exam (English, further along) on attempt", ids.bilalAttempt);

// Sara: enrolled but has not started yet (for the proctoring-consent screenshot).
ids.saraId = sSara.id;
log("Sara enrolled, not started");

ids.ahmedAttempt = ahmedAttempt;
ids.fatimaAttempt = fatimaAttempt;
ids.omerAttempt = omerAttempt;
ids.zainabAttempt = zAttemptId;

// ------------------------------------------------------------------ a throwaway assessment to catch "publishing" mid-flight
const throwaway = await request(app)
  .post("/api/assessments")
  .set("Authorization", auth(instructor))
  .field("title", "Plant Biology: Quick Check")
  .field("prompt", "A short follow-up quiz on photosynthesis.")
  .field("question_blocks", JSON.stringify([{ question_type: "multiple_choice", question_count: 3, duration_per_question: 45, num_options: 4, positive_marks: 1, negative_marks: 0 }]))
  .attach("files", pdfBuffer, { filename: "Plant-Biology-Photosynthesis.pdf", contentType: "application/pdf" });
ids.throwawayAssessment = throwaway.body.data.id;
queueAdapter.mode = "record";
const pubThrowaway = await request(app).post(`/api/assessments/${ids.throwawayAssessment}/publish`).set("Authorization", auth(instructor)).send({ languages: ["en"] });
log("throwaway publish (recorded, not run):", pubThrowaway.status, JSON.stringify(pubThrowaway.body.data));
queueAdapter.mode = "inline"; // leave this one stuck in "filling" on purpose; it's never used again

// ------------------------------------------------------------------ plans
await pool.query("UPDATE users SET plan = 'pro' WHERE id = $1", [ids.instructor]);

// ------------------------------------------------------------------ Google Classroom
fakes.classroom.courses = [{ id: "class-901", name: "Biology 9th Grade", section: "Section A", courseState: "ACTIVE" }];
fakes.classroom.studentsByCourse["class-901"] = [
  { profile: { emailAddress: sAhmed.email, name: { fullName: sAhmed.name } } },
  { profile: { emailAddress: sFatima.email, name: { fullName: sFatima.name } } },
  { profile: { emailAddress: sOmer.email, name: { fullName: sOmer.name } } },
  { profile: { emailAddress: sZainab.email, name: { fullName: sZainab.name } } },
  { profile: { emailAddress: "bilal.unmatched@school.edu", name: { fullName: "Bilal Unmatched" } } },
];

const connectResp = await request(app).get("/api/integrations/google-classroom/connect").set("Authorization", auth(instructor));
const authUrl = connectResp.body.data.url;
const state = new URL(authUrl).searchParams.get("state");
const callbackResp = await request(app).get(`/api/integrations/google-classroom/callback?code=test-auth-code&state=${encodeURIComponent(state)}`);
log("classroom connect -> callback status", callbackResp.status);

const importResp = await request(app).post("/api/integrations/google-classroom/courses/class-901/import").set("Authorization", auth(instructor));
log("classroom import", importResp.status, JSON.stringify(importResp.body.data));
ids.classroomGroupId = importResp.body.data?.groupId;

const linksResp = await request(app).get("/api/integrations/google-classroom/links").set("Authorization", auth(instructor));
const link = (linksResp.body.data || [])[0];
ids.courseworkLinkId = null;
if (link) {
  const postResp = await request(app)
    .post(`/api/integrations/google-classroom/assessments/${ids.assessment}/post`)
    .set("Authorization", auth(instructor))
    .send({ courseLinkIds: [link.id], syncMode: "manual", gradeBasis: "adjusted", gradeMode: "draft" });
  log("classroom post", postResp.status, JSON.stringify(postResp.body.data));
  const posting = (postResp.body.data || [])[0]?.coursework;
  if (posting) {
    ids.courseworkLinkId = posting.id;
    // A fake Classroom submission for Ahmed (finished, matched student) so grade sync has something real to sync.
    addFakeSubmission(fakes, posting.google_coursework_id, { userId: sAhmed.id, id: `sub-${sAhmed.id}` });
    const syncResp = await request(app).post(`/api/integrations/google-classroom/postings/${posting.id}/sync-grades`).set("Authorization", auth(instructor));
    log("classroom grade sync", syncResp.status, JSON.stringify(syncResp.body.data));
  }
} else {
  log("WARNING: no classroom link found after import; posting skipped");
}

// ------------------------------------------------------------------ listen
if (process.env.SEED_IDS_FILE) fs.writeFileSync(process.env.SEED_IDS_FILE, JSON.stringify(ids));
const server = createServer(app);
await attachRealtime(server);
server.listen(port, "127.0.0.1", () => console.log(`SEED READY ${port} ${JSON.stringify(ids)}`));
const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
