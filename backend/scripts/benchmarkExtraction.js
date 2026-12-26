import dotenv from "dotenv";

dotenv.config();

/**
 * `node scripts/benchmarkExtraction.js`: real timings for the objective-extraction
 * pipeline (file -> text -> chunks -> embeddings -> objectives) on a synthetic 5-page
 * and 50-page PDF, run against a throwaway local database (an in-process PGlite, like
 * `npm test`'s, never the developer's real one) with the real Gemini/Groq keys from
 * .env, so the LLM-call numbers are genuine. Every stage already logs its own
 * "[timing] ..." line (helper/timing.js); this script just drives the real pipeline
 * end to end and prints a summary. See FIX_REPORT.md for the numbers this produced.
 */

const buildPdf = async (pages) => {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const topics = [
    "photosynthesis",
    "cellular respiration",
    "the water cycle",
    "plate tectonics",
    "Newton's laws of motion",
    "the French Revolution",
    "supply and demand",
    "the structure of DNA",
    "the human circulatory system",
    "machine learning basics",
  ];
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontSize = 11;
  const lineHeight = 14;
  const margin = 50;
  const pageWidth = 595;
  const pageHeight = 842;
  const maxWidth = pageWidth - margin * 2;
  const maxLineChars = Math.floor(maxWidth / (fontSize * 0.5));

  const wrap = (text) => {
    const words = text.split(/\s+/);
    const lines = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (candidate.length > maxLineChars) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    return lines;
  };

  for (let p = 0; p < pages; p++) {
    const topic = topics[p % topics.length];
    const page = doc.addPage([pageWidth, pageHeight]);
    const paragraphs = Array.from({ length: 4 }, (_, para) => {
      const sentences = Array.from(
        { length: 10 },
        (_, s) =>
          `${topic[0].toUpperCase()}${topic.slice(1)} detail ${p}.${para}.${s}: this material explains a specific cause, effect or example ` +
          `of ${topic} that an instructor would expect a student to be able to describe after reading this section carefully.`
      );
      return sentences.join(" ");
    });

    let y = pageHeight - margin;
    for (const paragraph of paragraphs) {
      for (const line of wrap(paragraph)) {
        if (y < margin) break;
        page.drawText(line, { x: margin, y, size: fontSize, font, color: rgb(0, 0, 0) });
        y -= lineHeight;
      }
      y -= lineHeight; // paragraph break
    }
  }
  return Buffer.from(await doc.save());
};

const logSection = (title) => console.log(`\n${"=".repeat(10)} ${title} ${"=".repeat(10)}`);

const run = async () => {
  const { startTestDatabase } = await import("../tests/setup/testDatabase.js");
  logSection("starting local throwaway database (PGlite, disposable)");
  const stopDb = await startTestDatabase();

  try {
    const { default: db } = await import("../DB/db.js");
    const { createAssessmentService } = await import("../services/assessment.service.js");
    const { queueAdapter } = await import("../jobs/index.js");

    await db.query(
      `INSERT INTO users (name, email, password, role, verified) VALUES ('Benchmark Instructor', 'bench@example.com', 'x', 'instructor', true)`
    );
    const { rows } = await db.query(`SELECT id FROM users WHERE email = 'bench@example.com'`);
    const user = { id: rows[0].id };

    // pg-boss itself against PGlite (no real Postgres) turned out unusable here: its
    // dedicated LISTEN/NOTIFY connection resets repeatedly (ECONNRESET), the same
    // failure mode a transaction-mode pooler causes in production (see jobs/queue.js's
    // PGBOSS_PGHOST comment) — itself a useful data point, logged above. Jobs below run
    // "inline" (synchronously, same as `npm test`) so every other stage's timing is real;
    // queue-wait is reported separately from an isolated pg-boss probe (see FIX_REPORT.md).
    queueAdapter.mode = "inline";

    for (const pages of [5, 50]) {
      logSection(`${pages}-page PDF`);
      const buffer = await buildPdf(pages);
      console.log(`generated a ${pages}-page PDF, ${(buffer.length / 1024).toFixed(0)} KB`);

      const started = Date.now();
      const created = await createAssessmentService(
        {
          title: `Benchmark ${pages}-page`,
          prompt: "",
          question_blocks: JSON.stringify([{ question_type: "multiple_choice", question_count: 4, duration_per_question: 60, num_options: 4, positive_marks: 1, negative_marks: 0 }]),
        },
        user,
        [{ originalname: `${pages}-pages.pdf`, mimetype: "application/pdf", size: buffer.length, buffer }]
      );
      // Inline mode (see above) runs objectives.extract and resources.embed-remaining
      // synchronously too, so this total covers the whole pipeline, not just the upload
      // request a real instructor would wait on; the "[timing] ..." lines above break it
      // down stage by stage (that breakdown is what a real deployment's logs would show).
      console.log(`[timing] benchmark-total-all-stages ${Date.now() - started}ms assessment=${created.id}`);

      // Wait for objectives to go "ready" or "failed" (the job runs in the real worker above).
      const deadline = Date.now() + 120000;
      let state = created.objectives_state;
      while (!["ready", "failed"].includes(state) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
        state = (await db.query(`SELECT objectives_state FROM assessments WHERE id = $1`, [created.id])).rows[0].objectives_state;
      }
      console.log(`objectives_state after extraction: ${state} (total since upload call returned: ${Date.now() - started}ms)`);

      const chunkCounts = await db.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedded
         FROM resource_chunks rc JOIN assessment_resources ar ON ar.resource_id = rc.resource_id WHERE ar.assessment_id = $1`,
        [created.id]
      );
      console.log(`chunks: ${chunkCounts.rows[0].embedded}/${chunkCounts.rows[0].total} embedded right after upload`);

      // Background embedding (if deferred) catches up; poll until it does, for the full picture.
      const embedDeadline = Date.now() + 60000;
      let counts = chunkCounts.rows[0];
      while (counts.embedded < counts.total && Date.now() < embedDeadline) {
        await new Promise((r) => setTimeout(r, 500));
        counts = (
          await db.query(
            `SELECT count(*)::int AS total, count(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedded
             FROM resource_chunks rc JOIN assessment_resources ar ON ar.resource_id = rc.resource_id WHERE ar.assessment_id = $1`,
            [created.id]
          )
        ).rows[0];
      }
      console.log(`chunks: ${counts.embedded}/${counts.total} embedded once background embedding finished too`);
    }
  } finally {
    logSection("stopping local database");
    await stopDb();
  }
};

run()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Benchmark failed:", error);
    process.exit(1);
  });
