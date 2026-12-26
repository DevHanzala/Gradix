import { createHash } from "crypto";
import { extractTextWithMethod } from "./textProcessor.js";
import { embedPassages, EMBEDDING_MODEL } from "./embeddingGenerator.js";
import { chunkDocument, CHUNKING_VERSION } from "./chunker.js";
import { detectLanguage } from "./language.js";
import { extractLinkText } from "./linkIngest.js";
import { createResourceQuery } from "../repositories/resourceRepository.js";
import { createResourceChunkQuery } from "../repositories/assessmentRepository.js";
import { AppError } from "../utils/AppError.js";
import { storage, safeFileName } from "./storage.js";
import { withTiming } from "./timing.js";
import { enqueue } from "../jobs/queue.js";

/**
 * A document with more chunks than this embeds only a representative, evenly
 * spread sample synchronously during upload; the rest embed afterwards in the
 * background (resources.embed-remaining). Objective extraction already only
 * ever looks at a handful of chunks (CANDIDATE_CHUNKS in objectives.service.js),
 * so a sample well above that is already enough material to start from, and a
 * long document no longer makes the upload request itself slow.
 */
export const EMBED_SAMPLE_LIMIT = 48;

/** `limit` indices spread evenly across [0, total). */
export const sampleIndices = (total, limit) =>
  total <= limit ? Array.from({ length: total }, (_, i) => i) : Array.from({ length: limit }, (_, i) => Math.floor((i * total) / limit));

/**
 * Two-phase ingestion so uploads are atomic:
 *   1. prepare*: extract text, chunk and embed — slow, may fail, writes nothing.
 *   2. insertPreparedResource: write resource + chunks with a transaction client.
 * If anything fails in phase 1 the database is untouched; phase 2 runs inside
 * the caller's transaction, so it is all-or-nothing.
 */

/** Multer decodes UTF-8 filenames as latin1; recover the real (e.g. Urdu) name. */
export const decodeFilename = (name) => {
  try {
    const decoded = Buffer.from(String(name), "latin1").toString("utf8");
    return decoded.includes("�") ? String(name) : decoded;
  } catch {
    return String(name);
  }
};

export const prepareUploadedFile = async (file) => {
  const name = decodeFilename(file.originalname);
  let text;
  let method;
  try {
    ({ text, method } = await withTiming("ingest.extract", () => extractTextWithMethod(file.buffer, file.mimetype), name));
  } catch (error) {
    if (error instanceof AppError) {
      throw new AppError(error.code, error.status, `${name}: ${error.message}`);
    }
    throw new AppError("UNREADABLE_DOCUMENT", 422, `${name}: the file could not be read.`);
  }

  // Which extraction path was used is logged and stored (resources.extraction_method).
  console.info(`[ingest] ${name}: text extracted via ${method}`);
  return {
    name,
    mimetype: file.mimetype,
    size: file.size,
    buffer: file.buffer,
    extractionMethod: method,
    ...(await prepareText(text, { sampleLargeDocuments: true })),
  };
};

/** sha256 of the normalised text; identical material hashes the same. */
export const contentHash = (text) =>
  createHash("sha256").update(String(text).normalize("NFC").replace(/\s+/gu, " ").trim()).digest("hex");

/**
 * Chunk + embed extracted text. Pure (writes nothing).
 * With sampleLargeDocuments, a document over EMBED_SAMPLE_LIMIT chunks only embeds
 * an evenly spread sample now (pendingEmbedding: true); the caller is responsible
 * for queuing resources.embed-remaining for the rest. Used only for uploads/links,
 * which embed synchronously inside the HTTP request; the rechunk job (already a
 * background job, nothing to speed up) always embeds everything.
 */
export const prepareText = async (text, { sampleLargeDocuments = false } = {}) => {
  const chunks = await withTiming("ingest.chunk", () => chunkDocument(text), `chars=${text.length}`);
  const pendingEmbedding = sampleLargeDocuments && chunks.length > EMBED_SAMPLE_LIMIT;
  const sampled = pendingEmbedding ? sampleIndices(chunks.length, EMBED_SAMPLE_LIMIT) : chunks.map((_, i) => i);
  const sampledSet = new Set(sampled);
  const vectors = await withTiming(
    "ingest.embed",
    () => embedPassages(sampled.map((i) => chunks[i].text)),
    `chunks=${sampled.length}/${chunks.length}${pendingEmbedding ? " (sample now, rest in background)" : ""}`
  );
  let vi = 0;
  const embeddings = chunks.map((_, i) => (sampledSet.has(i) ? vectors[vi++] : null));
  return {
    text,
    hash: contentHash(text),
    language: detectLanguage(text),
    chunks,
    embeddings,
    pendingEmbedding,
  };
};

/** Replace a resource's chunks (used by upload and by the re-chunk job). A null embedding is filled in later. */
export const insertChunks = async (client, resourceId, prepared) => {
  for (const [i, chunk] of prepared.chunks.entries()) {
    await createResourceChunkQuery(
      {
        resourceId,
        chunkText: chunk.text,
        embedding: prepared.embeddings[i] ?? null,
        chunkIndex: chunk.index,
        tokenCount: chunk.tokenCount,
        embeddingModel: EMBEDDING_MODEL,
      },
      client
    );
  }
};

/** Prepare every file or fail on the first unusable one (nothing is written). */
export const prepareUploadedFiles = async (files = []) => {
  const prepared = [];
  for (const file of files) {
    prepared.push(await prepareUploadedFile(file));
  }
  return prepared;
};

/** Read a web page or YouTube transcript and chunk/embed it (writes nothing). */
export const prepareLink = async (url, { language } = {}) => {
  const { title, text, method } = await withTiming("ingest.download", () => extractLinkText(url, { language }), url);
  return {
    name: String(title).slice(0, 250),
    url: String(url).trim(),
    contentType: "link",
    extractionMethod: method,
    ...(await prepareText(text, { sampleLargeDocuments: true })),
  };
};

/**
 * Insert a prepared resource, or return the uploader's existing resource
 * with the same content (dedupe by content hash): { ...resource, duplicate }.
 */
export const insertPreparedResource = async (client, prepared, { userId, visibility = "private", name } = {}) => {
  const existing = await client.query(
    `SELECT * FROM resources WHERE uploaded_by = $1 AND content_hash = $2 ORDER BY id LIMIT 1`,
    [userId, prepared.hash]
  );
  if (existing.rows[0]) return { ...existing.rows[0], duplicate: true };

  const resource = await createResourceQuery(
    {
      name: (name && String(name).trim()) || prepared.name,
      url: prepared.url || null,
      file_type: prepared.mimetype || null,
      file_size: prepared.size || null,
      content_type: prepared.contentType || "file",
      visibility,
      uploaded_by: userId,
      content_text: prepared.text,
      content_hash: prepared.hash,
      language: prepared.language,
      chunking_version: CHUNKING_VERSION,
      embedding_model: EMBEDDING_MODEL,
      extraction_method: prepared.extractionMethod || null,
    },
    client
  );

  await insertChunks(client, resource.id, prepared);

  // Keep the original upload in file storage (private; served through signed URLs).
  if (prepared.buffer?.length) {
    const key = `resources/${resource.id}/${safeFileName(prepared.name)}`;
    await storage.put(key, prepared.buffer, { contentType: prepared.mimetype || "application/octet-stream" });
    await client.query(`UPDATE resources SET storage_key = $2 WHERE id = $1`, [resource.id, key]);
    resource.storage_key = key;
  }

  return resource;
};

/**
 * A resource whose upload only embedded a representative sample (prepared.pendingEmbedding)
 * finishes embedding the rest in the background. Call with insertPreparedResource's own
 * return value once its transaction has committed; a duplicate resource is someone else's
 * upload (or none at all, if it is simply unchanged), so it is never queued from here.
 */
export const queueRemainingEmbedding = async (resource, prepared) => {
  if (!prepared.pendingEmbedding || resource.duplicate) return;
  try {
    await enqueue("resources.embed-remaining", { resourceId: resource.id }, { singletonKey: `resource-${resource.id}` });
  } catch (error) {
    // The resource and its sample embeddings are already saved and usable; this just finishes the rest.
    console.error(`[ingest] could not queue background embedding for resource ${resource.id}: ${error.message}`);
  }
};
