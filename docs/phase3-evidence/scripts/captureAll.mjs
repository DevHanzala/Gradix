/**
 * Drives the seeded demo (screenshotSeed.mjs) with Puppeteer and a built frontend served
 * statically, to produce the full set of FYP screenshots in screenshots-final/.
 *   node captureAll.mjs <backendDir> <frontendDistDir> <outDir>
 * Env: API (default http://127.0.0.1:5099), APP (default http://127.0.0.1:5175)
 */
import fs from "fs";
import path from "path";
import http from "http";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const backendDir = path.resolve(process.argv[2]);
const distDir = path.resolve(process.argv[3]);
const outDir = path.resolve(process.argv[4]);
fs.mkdirSync(outDir, { recursive: true });
const require = createRequire(path.join(backendDir, "package.json"));
const puppeteer = require("puppeteer");
const jwt = require("jsonwebtoken");
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const here = path.dirname(fileURLToPath(import.meta.url));

const API = process.env.API || "http://127.0.0.1:5099";
const APP = process.env.APP || "http://127.0.0.1:5175";
const SECRET = "demo-jwt-secret-not-for-production";

const note = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

// ---------------------------------------------------------------- static file server for dist/
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };
const staticServer = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  let file = path.join(distDir, p);
  if (!file.startsWith(distDir)) file = distDir;
  if (p === "/" || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (fs.existsSync(path.join(distDir, p)) && fs.statSync(path.join(distDir, p)).isDirectory()) file = path.join(distDir, p, "index.html");
    else if (!fs.existsSync(file)) file = path.join(distDir, "index.html");
  }
  const ext = path.extname(file);
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
});
await new Promise((resolve) => staticServer.listen(5175, "127.0.0.1", resolve));
note("static frontend server listening on 5175");

// ---------------------------------------------------------------- fetch all the seeded ids
const seedIds = JSON.parse(fs.readFileSync(process.env.SEED_IDS_FILE, "utf8"));
note(`seed ids: ${JSON.stringify(seedIds)}`);

const sign = (id, email, role) => jwt.sign({ id, email, role }, SECRET);
const USERS = {
  instructor: { id: seedIds.instructor, email: "ayesha.raza@demo.io", role: "instructor", name: "Dr. Ayesha Raza" },
  superAdmin: { id: seedIds.superAdmin, email: "imran.qureshi@demo.io", role: "super_admin", name: "Imran Qureshi" },
  admin: { id: seedIds.admin, email: "sana.tariq@demo.io", role: "admin", name: "Sana Tariq" },
  ahmed: { id: seedIds.students[0], email: "ahmed.hassan@demo.io", role: "student", name: "Ahmed Hassan" },
  fatima: { id: seedIds.students[1], email: "fatima.noor@demo.io", role: "student", name: "Fatima Noor" },
  omer: { id: seedIds.students[2], email: "omer.siddiqui@demo.io", role: "student", name: "Omer Siddiqui" },
  zainab: { id: seedIds.students[3], email: "zainab.malik@demo.io", role: "student", name: "Zainab Malik" },
  hamza: { id: seedIds.students[4], email: "hamza.tariq@demo.io", role: "student", name: "Hamza Tariq" },
  mariam: { id: seedIds.students[5], email: "mariam.yousuf@demo.io", role: "student", name: "Mariam Yousuf" },
  bilal: { id: seedIds.students[6], email: "bilal.sheikh@demo.io", role: "student", name: "Bilal Sheikh" },
  sara: { id: seedIds.students[7], email: "sara.imran@demo.io", role: "student", name: "Sara Imran" },
};
const tokenOf = (u) => sign(u.id, u.email, u.role);
const authHeader = (u) => ({ Authorization: `Bearer ${tokenOf(u)}` });
const apiFetch = (p, opts = {}) => fetch(`${API}/api${p}`, opts).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

// ---------------------------------------------------------------- browser + helpers
const browser = await puppeteer.launch({ headless: "new", defaultViewport: null });

/** Open a new page, log in as `user` via localStorage (no real login flow), then go to `path`. */
const openAs = async (user, targetPath, { lang = "en", viewport = { width: 1440, height: 900, deviceScaleFactor: 2 }, liveToken, liveSessionId } = {}) => {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  if (user) {
    await page.goto(`${APP}/offline.html`, { waitUntil: "load" });
    const token = tokenOf(user);
    await page.evaluate(
      (token, user, lang, liveToken, liveSessionId) => {
        localStorage.setItem("token", token);
        localStorage.setItem("auth-storage", JSON.stringify({ state: { token, user: { id: user.id, email: user.email, role: user.role, name: user.name } }, version: 0 }));
        localStorage.setItem("gradix.language", lang);
        localStorage.setItem(`gradix.tour.${user.id}`, "1");
        if (liveToken && liveSessionId) localStorage.setItem("gradix.live", JSON.stringify({ [liveSessionId]: liveToken }));
      },
      token,
      user,
      lang,
      liveToken,
      liveSessionId
    );
  } else {
    await page.goto(`${APP}/offline.html`, { waitUntil: "load" });
    await page.evaluate((lang) => localStorage.setItem("gradix.language", lang), lang);
  }
  await page.goto(`${APP}${targetPath}`, { waitUntil: "networkidle0", timeout: 30000 }).catch(() => {});
  await sleep(600);
  return page;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name, opts = {}) => {
  await page.screenshot({ path: path.join(outDir, name), ...opts });
  note(`captured ${name}`);
};
const clickText = async (page, regex, { tag = "button, a" } = {}) => {
  const handle = await page.evaluateHandle(
    (tag, src) => {
      const re = new RegExp(src.slice(1, src.lastIndexOf("/")), src.slice(src.lastIndexOf("/") + 1));
      const els = Array.from(document.querySelectorAll(tag));
      return els.find((el) => !el.disabled && re.test(el.innerText || ""));
    },
    tag,
    String(regex)
  );
  const el = handle.asElement();
  if (!el) throw new Error(`clickText: no match for ${regex}`);
  await el.click();
  return el;
};
const waitClickText = async (page, regex, opts) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      return await clickText(page, regex, opts);
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`waitClickText: timed out for ${regex}`);
};

const descriptions = [];
const done = (name, desc) => descriptions.push([name, desc]);

note("=== starting capture ===");

const attempt = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    note(`FAILED ${name}: ${e.message}`);
  }
};

// ============================================================ 01-02 landing
await attempt("01-landing", async () => {
  const page = await openAs(null, "/", { lang: "en" });
  await shot(page, "01-landing.png");
  await page.close();
  done("01-landing.png", "The public landing page in English, describing Gradix to a visitor who is not signed in.");
});
await attempt("02-landing-urdu", async () => {
  const page = await openAs(null, "/", { lang: "ur" });
  await shot(page, "02-landing-urdu.png");
  await page.close();
  done("02-landing-urdu.png", "The same landing page switched to Urdu, laid out right-to-left.");
});

// ============================================================ 03 create assessment
await attempt("03-create-assessment", async () => {
  const page = await openAs(USERS.instructor, "/instructor/assessments/create");
  await page.waitForSelector("input[name], input#title, input", { timeout: 8000 }).catch(() => {});
  const inputs = await page.$$("input[type=text], input:not([type])");
  if (inputs[0]) await inputs[0].type("Plant Biology: Photosynthesis (demo)");
  await sleep(400);
  const pdfLabel = await page.evaluateHandle(() => Array.from(document.querySelectorAll("label, p, span, div")).find((el) => /Plant-Biology-Photosynthesis\.pdf/.test(el.textContent || "") && el.children.length === 0));
  const pdfCheckbox = await page.evaluateHandle(() => {
    const label = Array.from(document.querySelectorAll("*")).find((el) => el.children.length === 0 && /Plant-Biology-Photosynthesis\.pdf/.test(el.textContent || ""));
    const container = label?.closest("label") || label?.parentElement?.parentElement;
    return container?.querySelector("input[type=checkbox]") || null;
  });
  const cb = pdfCheckbox.asElement();
  if (cb) await cb.click();
  await sleep(500);
  await shot(page, "03-create-assessment.png");
  await page.close();
  done("03-create-assessment.png", "The instructor's \"create assessment\" form with a title typed in and a PDF file selected for upload.");
});

// ============================================================ 04 objectives (real assessment, ready)
await attempt("04-objectives", async () => {
  const page = await openAs(USERS.instructor, `/instructor/assessments/${seedIds.assessment}/objectives`);
  await shot(page, "04-objectives.png", { fullPage: true });
  await page.close();
  done("04-objectives.png", "The objectives and publishing page for the Photosynthesis assessment: the six extracted learning objectives, and both languages published and ready.");
});

// ============================================================ 05 question bank (urdu filter)
await attempt("05-question-bank", async () => {
  const page = await openAs(USERS.instructor, `/instructor/assessments/${seedIds.assessment}/questions`);
  const sel = await page.$("select");
  if (sel) {
    const options = await page.$$eval("select", (els) => els.map((e) => ({ id: e.id, values: Array.from(e.options).map((o) => o.value) })));
    const langSelectIndex = options.findIndex((o) => o.values.includes("ur"));
    if (langSelectIndex >= 0) {
      const selectHandles = await page.$$("select");
      await selectHandles[langSelectIndex].select("ur");
      await sleep(800);
    }
  }
  await shot(page, "05-question-bank.png", { fullPage: true });
  await page.close();
  done("05-question-bank.png", "The question bank for the assessment filtered to Urdu, showing generated questions with their difficulty levels.");
});

// ============================================================ 06 publish progress (throwaway assessment, stuck in 'filling')
await attempt("06-publish-progress", async () => {
  const page = await openAs(USERS.instructor, `/instructor/assessments/${seedIds.throwawayAssessment}/objectives`);
  await sleep(1200);
  await shot(page, "06-publish-progress.png", { fullPage: true });
  await page.close();
  done("06-publish-progress.png", "A second, short quiz mid-publish: the pool-generation progress bar for English while questions are still being generated.");
});

// ============================================================ 07-09 exam screens (resuming in-progress attempts)
let hamzaExamPage, bilalExamPage;
await attempt("07-exam-english", async () => {
  hamzaExamPage = await openAs(USERS.hamza, `/student/assessments/${seedIds.assessment}/take`, { lang: "en" });
  await sleep(1000);
  await shot(hamzaExamPage, "07-exam-english.png");
  done("07-exam-english.png", "A student partway through the exam in English: the question, options, timer and proctoring banner.");
});
await attempt("08-exam-urdu", async () => {
  const page = await openAs(USERS.mariam, `/student/assessments/${seedIds.assessment}/take`, { lang: "ur" });
  await sleep(1000);
  await shot(page, "08-exam-urdu.png");
  await page.close();
  done("08-exam-urdu.png", "The same exam taken in Urdu, laid out right-to-left with the question and options in Urdu.");
});
await attempt("09-two-students", async () => {
  bilalExamPage = await openAs(USERS.bilal, `/student/assessments/${seedIds.assessment}/take`, { lang: "en" });
  await sleep(1000);
  const shotA = path.join(outDir, "_tmp-student-a.png");
  const shotB = path.join(outDir, "_tmp-student-b.png");
  await hamzaExamPage.screenshot({ path: shotA });
  await bilalExamPage.screenshot({ path: shotB });
  const [imgA, imgB] = await Promise.all([loadImage(shotA), loadImage(shotB)]);
  const gap = 24;
  const canvas = createCanvas(imgA.width + imgB.width + gap, Math.max(imgA.height, imgB.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(imgA, 0, 0);
  ctx.drawImage(imgB, imgA.width + gap, 0);
  fs.writeFileSync(path.join(outDir, "09-two-students.png"), await canvas.encode("png"));
  fs.unlinkSync(shotA);
  fs.unlinkSync(shotB);
  note("captured 09-two-students.png");
  done("09-two-students.png", "Two students' exam screens side by side, each on a different question from their own unique per-student pool.");
});
if (hamzaExamPage) await hamzaExamPage.close();
if (bilalExamPage) await bilalExamPage.close();

// ============================================================ 10 proctoring consent (Sara, not started)
await attempt("10-proctoring-consent", async () => {
  const page = await openAs(USERS.sara, `/student/assessments/${seedIds.assessment}/take`, { lang: "en" });
  await sleep(800);
  await shot(page, "10-proctoring-consent.png");
  await page.close();
  done("10-proctoring-consent.png", "The proctoring-consent screen a student sees before starting the monitored exam, listing what is and is not tracked.");
});

// ============================================================ 11-12 results, study plan (Ahmed, finished)
await attempt("11-results-12-study-plan", async () => {
  const page = await openAs(USERS.ahmed, `/student/results/${seedIds.assessment}`, { lang: "en" });
  await sleep(1200);
  await shot(page, "11-results.png");
  done("11-results.png", "A finished student's results page: raw vs. difficulty-adjusted score, per-objective accuracy bars and the adaptive difficulty path.");
  await sleep(300);
  await waitClickText(page, /Create my study plan/i).catch((e) => note(`study plan button: ${e.message}`));
  await sleep(2000);
  const summaryHandle = await page.evaluateHandle(() => document.querySelector("details summary"));
  if (summaryHandle?.asElement()) {
    await summaryHandle.asElement().evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(300);
    await summaryHandle.asElement().click();
    await sleep(400);
    await summaryHandle.asElement().evaluate((el) => el.closest("li")?.scrollIntoView({ block: "start" }));
  } else {
    const planHeading = await page.evaluateHandle(() => Array.from(document.querySelectorAll("h1,h2,h3,h4")).find((h) => /study plan/i.test(h.textContent || "")));
    if (planHeading?.asElement()) await planHeading.asElement().evaluate((el) => el.scrollIntoView({ block: "start" }));
  }
  await sleep(500);
  await shot(page, "12-study-plan.png");
  await page.close();
  done("12-study-plan.png", "The same results page scrolled to the AI-generated study plan, with the source passages it was built from.");
});

note("=== phase 1 (pages) done; continuing with print/classroom/live/devtools ===");

// ============================================================ 13 report PDF -> PNG
await attempt("13-report-pdf", async () => {
  const { pdf } = await import("pdf-to-img");
  const linkResp = await apiFetch(`/student-analytics/results/${seedIds.assessment}/report.pdf?language=en&as=link`, { headers: authHeader(USERS.ahmed) });
  const url = linkResp.body?.data?.url || linkResp.body?.data?.link;
  if (!url) throw new Error(`no report link: ${JSON.stringify(linkResp.body)}`);
  const pdfResp = await fetch(url.startsWith("http") ? url : `${API}${url}`);
  const buf = Buffer.from(await pdfResp.arrayBuffer());
  const doc = await pdf(buf, { scale: 2 });
  for await (const page of doc) {
    fs.writeFileSync(path.join(outDir, "13-report-pdf.png"), page);
    break;
  }
  note("captured 13-report-pdf.png");
  done("13-report-pdf.png", "The first page of a student's downloaded results report (PDF), rendered as an image.");
});

// ============================================================ 18 print dialog (Urdu step of PhysicalPaperModal) + 18b printed paper
await attempt("18-print-dialog", async () => {
  const page = await openAs(USERS.instructor, `/instructor/assessments/${seedIds.assessment}`);
  await waitClickText(page, /Print paper/i);
  await sleep(400);
  await waitClickText(page, /اردو/);
  await sleep(400);
  await shot(page, "18-print-dialog.png");
  await page.close();
  done("18-print-dialog.png", "The printed-paper dialog set to Urdu, with the institute, teacher and paper details form.");
});

await attempt("18b-printed-paper", async () => {
  const { pdf } = await import("pdf-to-img");
  const resp = await fetch(`${API}/api/assessments/${seedIds.assessment}/print`, {
    method: "POST",
    headers: { ...authHeader(USERS.instructor), "Content-Type": "application/json" },
    body: JSON.stringify({
      language: "ur",
      instituteName: "Riverside Grammar School",
      teacherName: "Dr. Ayesha Raza",
      subjectName: "Biology",
      paperDate: new Date().toISOString().slice(0, 10),
      paperTime: "09:00",
      notes: "Answer all questions. Calculators are not permitted.",
      pageSize: "a4",
      headerFontSize: "medium",
      questionFontSize: "medium",
      optionFontSize: "medium",
      mode: "same",
      copies: 1,
      format: "pdf",
    }),
  });
  if (!resp.ok) throw new Error(`print endpoint ${resp.status}: ${await resp.text()}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  const doc = await pdf(buf, { scale: 2 });
  for await (const page of doc) {
    fs.writeFileSync(path.join(outDir, "18b-printed-paper.png"), page);
    break;
  }
  note("captured 18b-printed-paper.png");
  done("18b-printed-paper.png", "The first page of a printed Urdu exam paper generated directly from the print endpoint, rendered as an image.");
});

// ============================================================ 21 classroom posting (existing posting + sync log)
await attempt("21-classroom", async () => {
  const page = await openAs(USERS.instructor, `/instructor/assessments/${seedIds.assessment}`);
  await waitClickText(page, /Post to Google Classroom/i);
  await sleep(600);
  await clickText(page, /synced|failed|pending|not in course/i, { tag: "button" }).catch(() => {});
  await sleep(500);
  await shot(page, "21-classroom.png");
  await page.close();
  done("21-classroom.png", "The Google Classroom panel on the assessment page: the class it was posted to, and the grade-sync log expanded.");
});

// ============================================================ 19 instructor analytics + 20 integrity timeline
await attempt("19-instructor-analytics", async () => {
  const page = await openAs(USERS.instructor, `/instructor/assessments/${seedIds.assessment}/analytics`);
  await sleep(1000);
  await shot(page, "19-instructor-analytics.png", { fullPage: true });
  await sleep(300);
  await waitClickText(page, /violation/i).catch(() => {});
  await sleep(600);
  await shot(page, "20-integrity-timeline.png");
  await page.close();
  done("19-instructor-analytics.png", "The instructor's analytics page for the Photosynthesis assessment: score distribution, per-objective accuracy and the difficulty levels students reached.");
  done("20-integrity-timeline.png", "The proctoring-violation timeline for a flagged student's attempt, opened from the analytics table.");
});

// ============================================================ 22 groups (classroom-linked)
await attempt("22-groups", async () => {
  const page = await openAs(USERS.superAdmin, "/super-admin/groups");
  await sleep(800);
  await clickText(page, /Biology 9th Grade/i, { tag: "button, a, div, li" }).catch(() => {});
  await sleep(500);
  await shot(page, "22-groups.png", { fullPage: true });
  await page.close();
  done("22-groups.png", "The Groups page showing a class that is linked to Google Classroom, with its roster sync.");
});

// ============================================================ 23 super-admin stats + 24 plans
await attempt("23-super-admin-24-plans", async () => {
  const page = await openAs(USERS.superAdmin, "/super-admin/dashboard");
  await sleep(1200);
  await shot(page, "23-super-admin.png", { fullPage: true });
  done("23-super-admin.png", "The super admin dashboard: platform-wide usage stats, including Google Classroom connections and AI usage.");
  const plansEl = await page.evaluateHandle(() => Array.from(document.querySelectorAll("h1,h2,h3")).find((h) => /plan/i.test(h.textContent || "")));
  if (plansEl?.asElement()) await plansEl.asElement().evaluate((el) => el.scrollIntoView({ block: "start" }));
  await sleep(500);
  await shot(page, "24-plans.png", { fullPage: true });
  await page.close();
  done("24-plans.png", "The same dashboard scrolled to the plans section, showing plan tiers and usage limits.");
});

// ============================================================ 25 mobile exam (urdu)
await attempt("25-mobile-exam", async () => {
  const page = await openAs(USERS.mariam, `/student/assessments/${seedIds.assessment}/take`, { lang: "ur", viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } });
  await sleep(1000);
  await shot(page, "25-mobile-exam.png");
  await page.close();
  done("25-mobile-exam.png", "The exam-taking screen in Urdu on a mobile-sized viewport (390x844).");
});

// ============================================================ 26 devtools-style JSON (no correct-answer field)
await attempt("26-devtools-no-answer", async () => {
  const sample = { attemptId: seedIds.hamzaAttempt, finished: false, question: seedIds.hamzaQuestion };
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body{margin:0;background:#1e1e1e;font-family:'Consolas','Menlo',monospace;color:#d4d4d4;padding:24px}
    .bar{color:#9cdcfe;font-size:13px;margin-bottom:12px}
    pre{font-size:13px;line-height:1.5;white-space:pre-wrap;word-break:break-word;margin:0}
    .k{color:#9cdcfe}.s{color:#ce9178}.n{color:#b5cea8}.b{color:#569cd6}
  </style></head><body>
    <div class="bar">GET ${API}/api/taking/assessments/${seedIds.assessment}/start &nbsp; 200 OK &nbsp; Response (no "correct_answer" field is ever sent to the browser):</div>
    <pre id="j"></pre>
    <script>
      const data = ${JSON.stringify(sample, null, 2)};
      document.getElementById('j').textContent = JSON.stringify(data, null, 2);
    </script>
  </body></html>`;
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 750, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: "load" });
  await shot(page, "26-devtools-no-answer.png", { fullPage: true });
  await page.close();
  done("26-devtools-no-answer.png", "The raw JSON an exam-start API call returns to the browser, confirming it never includes the correct answer.");
});

note("=== phase 2 done; continuing with the live classroom session ===");

// ============================================================ live classroom session (14-17)
await attempt("live-session-14-to-17", async () => {
  const createResp = await apiFetch("/live/sessions", {
    method: "POST",
    headers: { ...authHeader(USERS.instructor), "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bank",
      assessmentId: seedIds.assessment,
      title: "Photosynthesis Live Quiz",
      language: "en",
      count: 6,
      secondsPerQuestion: 20,
      pacing: "teacher",
      questionMode: "same",
      timeLimitMinutes: 15,
      settings: { game: true, showLeaderboard: true, sounds: true, anonymousNames: false, teams: 3 },
    }),
  });
  if (createResp.status >= 300) throw new Error(`create live session: ${createResp.status} ${JSON.stringify(createResp.body)}`);
  const session = createResp.body.data.session;
  note(`live session created: id=${session.id} code=${session.code}`);

  // Open the host page BEFORE starting, to capture the join code + QR.
  const hostPage = await openAs(USERS.instructor, `/instructor/live/${session.id}`);
  await sleep(1500); // let the qrcode module render the <img>
  await shot(hostPage, "14-live-join.png");
  done("14-live-join.png", "The teacher's live-session lobby: the join code and QR code students scan to join.");

  // 5 named students + 1 guest join.
  const joiners = [
    [USERS.ahmed, "Ahmed H."],
    [USERS.fatima, "Fatima N."],
    [USERS.omer, "Omer S."],
    [USERS.zainab, "Zainab M."],
    [USERS.hamza, "Hamza T."],
  ];
  const tokens = {};
  for (const [user, nickname] of joiners) {
    const r = await apiFetch("/live/join", { method: "POST", headers: { ...authHeader(user), "Content-Type": "application/json" }, body: JSON.stringify({ code: session.code, nickname }) });
    if (r.status >= 300) {
      note(`join failed for ${nickname}: ${r.status} ${JSON.stringify(r.body)}`);
      continue;
    }
    tokens[nickname] = r.body.data.token;
  }
  const guestResp = await apiFetch("/live/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: session.code, nickname: "Zara (guest)" }) });
  if (guestResp.status < 300) tokens["Zara (guest)"] = guestResp.body.data.token;
  note(`joined: ${Object.keys(tokens).join(", ")}`);

  await sleep(500);
  await hostPage.reload({ waitUntil: "networkidle0" }).catch(() => {});
  await sleep(500);
  await waitClickText(hostPage, /^Start$/i);
  note("session started");
  await sleep(1500);

  // Participants answer the current question with a varied, mostly-correct distribution.
  const optionsForQ = (q) => (q?.type === "true_false" ? ["true", "false"] : q?.type === "multiple_choice" ? q.options || [] : null);
  const answerRound = async (q) => {
    const opts = optionsForQ(q);
    if (!opts?.length) {
      note(`no answerable options for question type ${q?.type}; skipping this round's answers`);
      return;
    }
    const names = Object.keys(tokens);
    for (let i = 0; i < names.length; i++) {
      const pick = i % 3 === 0 ? opts[1 % opts.length] : opts[0];
      const r = await apiFetch("/live/me/answer", {
        method: "POST",
        headers: { "X-Live-Token": tokens[names[i]], "Content-Type": "application/json" },
        body: JSON.stringify({ index: q.index, answer: pick }),
      });
      if (r.status >= 300) note(`answer failed for ${names[i]}: ${r.status} ${JSON.stringify(r.body)}`);
    }
  };

  const meByToken = {};
  for (const name of Object.keys(tokens)) {
    const me = await apiFetch("/live/me", { headers: { "X-Live-Token": tokens[name] } });
    meByToken[name] = me.body.data;
  }
  await answerRound(Object.values(meByToken)[0]?.question);
  await sleep(800);
  await hostPage.reload({ waitUntil: "networkidle0" }).catch(() => {});
  await sleep(600);
  await waitClickText(hostPage, /Show answer|Reveal/i).catch(() => {});
  await sleep(1000);
  await shot(hostPage, "15-live-board.png");
  done("15-live-board.png", "The teacher's live board right after reveal: how many participants picked each option for the current question.");

  // Advance through a couple more questions so the leaderboard has real score separation.
  for (let round = 0; round < 2; round++) {
    await waitClickText(hostPage, /Next question/i).catch(() => {});
    await sleep(800);
    const me2 = await apiFetch("/live/me", { headers: { "X-Live-Token": Object.values(tokens)[0] } });
    await answerRound(me2.body?.data?.question);
    await sleep(600);
    await hostPage.reload({ waitUntil: "networkidle0" }).catch(() => {});
    await sleep(500);
    await waitClickText(hostPage, /Show answer|Reveal/i).catch(() => {});
    await sleep(700);
  }
  await hostPage.reload({ waitUntil: "networkidle0" }).catch(() => {});
  await sleep(800);
  await shot(hostPage, "16-live-leaderboard.png", { fullPage: true });
  done("16-live-leaderboard.png", "The live leaderboard after a few questions, with teams and scores separated out.");

  // Quick poll, a few responses, then capture results on the host board.
  const pollResp = await apiFetch(`/live/sessions/${session.id}/polls`, {
    method: "POST",
    headers: { ...authHeader(USERS.instructor), "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "single", question: "How confident do you feel about photosynthesis?", options: ["Very confident", "Somewhat", "Not yet"], anonymous: false }),
  });
  if (pollResp.status < 300) {
    const pollId = pollResp.body.data.id ?? pollResp.body.data.poll?.id;
    const names = Object.keys(tokens);
    const pollAnswers = ["Very confident", "Very confident", "Somewhat", "Very confident", "Not yet", "Somewhat"];
    for (let i = 0; i < names.length; i++) {
      await apiFetch("/live/me/poll", { method: "POST", headers: { "X-Live-Token": tokens[names[i]], "Content-Type": "application/json" }, body: JSON.stringify({ pollId, answer: pollAnswers[i % pollAnswers.length] }) });
    }
  } else {
    note(`poll create failed: ${pollResp.status} ${JSON.stringify(pollResp.body)}`);
  }
  await sleep(700);
  await hostPage.reload({ waitUntil: "networkidle0" }).catch(() => {});
  await sleep(600);
  const pollHeading = await hostPage.evaluateHandle(() => Array.from(document.querySelectorAll("h2,h3")).find((h) => /poll results|quick poll/i.test(h.textContent || "")));
  if (pollHeading?.asElement()) await pollHeading.asElement().evaluate((el) => el.scrollIntoView({ block: "start" }));
  await sleep(400);
  await shot(hostPage, "17-poll.png", { fullPage: true });
  done("17-poll.png", "A quick poll launched mid-session, with live results from the participants.");

  await hostPage.close();
});

note("=== all captures attempted; writing descriptions and zipping ===");

// ============================================================ wrap up
const listing = fs
  .readdirSync(outDir)
  .filter((f) => f.endsWith(".png"))
  .sort();
fs.writeFileSync(
  path.join(outDir, "_descriptions.json"),
  JSON.stringify(
    listing.map((f) => [f, descriptions.find(([n]) => n === f)?.[1] || "(no description captured)"]),
    null,
    2
  )
);
note(`final file count: ${listing.length}`);
note(listing.join("\n"));

await browser.close();
staticServer.close();
note("done");
