import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { embedTexts, embedQuery } from "./gemini.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KNOWLEDGE_DIR = path.join(__dirname, "data", "knowledge");

/** Same scoping key used by memory.js — long-term knowledge lives per-device,
 *  not per-session, so a client's uploaded docs persist across reloads/sessions. */
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

/** Chunking + retrieval limits. Kept deliberately simple (no vector DB /
 *  embeddings dependency) — this is TF-IDF-ish keyword scoring over chunks,
 *  which is good enough for grounding short spoken answers and avoids adding
 *  an external embedding API as a hard dependency. */
const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 150;
const MAX_DOCS = 25;
const MAX_CHUNKS_PER_DOC = 400;
const TOP_K = 4;
const MAX_CONTEXT_CHARS = 3200;

function knowledgePath(deviceId) {
  return path.join(KNOWLEDGE_DIR, `${deviceId}.json`);
}

function ensureDir() {
  fs.mkdirSync(KNOWLEDGE_DIR, { recursive: true });
}

function loadStore(deviceId) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return { docs: [] };
  try {
    const raw = fs.readFileSync(knowledgePath(deviceId), "utf-8");
    const data = JSON.parse(raw);
    return { docs: Array.isArray(data?.docs) ? data.docs : [] };
  } catch {
    return { docs: [] };
  }
}

function saveStore(deviceId, store) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return;
  ensureDir();
  try {
    fs.writeFileSync(knowledgePath(deviceId), JSON.stringify(store, null, 2));
  } catch (err) {
    console.error("[knowledge] failed to save:", err.message || err);
  }
}

/** Splits raw text into overlapping chunks on paragraph/sentence-ish boundaries. */
function chunkText(text) {
  const clean = text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (!clean) return [];
  const chunks = [];
  let start = 0;
  while (start < clean.length && chunks.length < MAX_CHUNKS_PER_DOC) {
    let end = Math.min(start + CHUNK_SIZE, clean.length);
    if (end < clean.length) {
      // try to break on a paragraph or sentence boundary near the target end
      const window = clean.slice(start, end);
      const lastBreak = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(". "));
      if (lastBreak > CHUNK_SIZE * 0.4) end = start + lastBreak + 1;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks;
}

function tokenize(text) {
  return (text.toLowerCase().match(/[a-z0-9\u0600-\u06ff]+/g) || []).filter((w) => w.length > 1);
}

const STOPWORDS = new Set(
  "the a an is are was were be been being to of in on for and or but with as at by from this that these those it its i you he she they we what who how when where why do does did can could should would will just".split(" ")
);

/** Adds a document (already-extracted plain text) to a device's knowledge base.
 *  If an apiKey is supplied, chunks are embedded with Gemini for semantic
 *  retrieval; ingestion still succeeds without one (falls back to keyword
 *  scoring at query time). */
export async function addDocument(deviceId, source, text, apiKey = null) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) throw new Error("Invalid deviceId");
  if (!text || !text.trim()) throw new Error("No text content to ingest");
  const store = loadStore(deviceId);
  const chunks = chunkText(text);
  if (chunks.length === 0) throw new Error("Document produced no usable content");

  let embeddings = [];
  if (apiKey) {
    try {
      embeddings = await embedTexts(apiKey, chunks, "RETRIEVAL_DOCUMENT");
    } catch (err) {
      console.error("[knowledge] embedding failed, falling back to keyword search:", err.message || err);
      embeddings = [];
    }
  }

  const doc = {
    id: crypto.randomUUID(),
    source: (source || "Untitled document").toString().slice(0, 200),
    addedAt: Date.now(),
    chunkCount: chunks.length,
    chunks: chunks.map((c, i) => ({ id: `${i}`, text: c, embedding: embeddings[i] || null })),
  };

  store.docs.push(doc);
  if (store.docs.length > MAX_DOCS) store.docs.splice(0, store.docs.length - MAX_DOCS);
  saveStore(deviceId, store);
  return { id: doc.id, source: doc.source, chunkCount: doc.chunkCount, addedAt: doc.addedAt };
}

export function listDocuments(deviceId) {
  const store = loadStore(deviceId);
  return store.docs.map((d) => ({ id: d.id, source: d.source, chunkCount: d.chunkCount, addedAt: d.addedAt }));
}

export function removeDocument(deviceId, docId) {
  const store = loadStore(deviceId);
  const before = store.docs.length;
  store.docs = store.docs.filter((d) => d.id !== docId);
  saveStore(deviceId, store);
  return store.docs.length < before;
}

export function clearKnowledge(deviceId) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return;
  try {
    fs.unlinkSync(knowledgePath(deviceId));
  } catch {
    /* nothing to remove */
  }
}

/** Scores a chunk against a query using simple term-overlap weighted by
 *  inverse document frequency across the device's own chunk set. */
function scoreChunks(query, allChunks) {
  const qTerms = tokenize(query).filter((t) => !STOPWORDS.has(t));
  if (qTerms.length === 0) return [];

  const df = new Map();
  for (const c of allChunks) {
    const terms = new Set(tokenize(c.text).filter((t) => !STOPWORDS.has(t)));
    for (const t of terms) df.set(t, (df.get(t) || 0) + 1);
  }
  const N = allChunks.length || 1;

  return allChunks
    .map((c) => {
      const terms = tokenize(c.text).filter((t) => !STOPWORDS.has(t));
      const tf = new Map();
      for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
      let score = 0;
      for (const qt of qTerms) {
        if (!tf.has(qt)) continue;
        const idf = Math.log(1 + N / (1 + (df.get(qt) || 0)));
        score += tf.get(qt) * idf;
      }
      return { chunk: c, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Retrieves the most relevant chunks (with source labels) for a query,
 *  across all of a device's documents, capped to a character budget so it
 *  never blows out the system prompt. Uses Gemini embeddings (cosine
 *  similarity) when an apiKey is supplied and chunks have embeddings;
 *  otherwise falls back to keyword/TF-IDF scoring per chunk. Returns null
 *  if there's no knowledge base or nothing relevant enough to bother
 *  grounding on. */
export async function retrieveContext(deviceId, query, apiKey = null) {
  const store = loadStore(deviceId);
  if (!store.docs.length) return null;

  const allChunks = [];
  for (const doc of store.docs) {
    for (const chunk of doc.chunks) {
      allChunks.push({ text: chunk.text, source: doc.source, embedding: chunk.embedding || null });
    }
  }
  if (!allChunks.length) return null;

  const embeddedChunks = allChunks.filter((c) => Array.isArray(c.embedding) && c.embedding.length > 0);
  let ranked = null;

  if (apiKey && embeddedChunks.length > 0) {
    try {
      const queryVector = await embedQuery(apiKey, query);
      if (queryVector.length > 0) {
        ranked = allChunks
          .map((c) => ({ chunk: c, score: c.embedding ? cosineSimilarity(queryVector, c.embedding) : 0 }))
          .filter((r) => r.score > 0.5)
          .sort((a, b) => b.score - a.score);
      }
    } catch (err) {
      console.error("[knowledge] query embedding failed, falling back to keyword search:", err.message || err);
    }
  }

  if (!ranked) {
    ranked = scoreChunks(query, allChunks);
  }

  ranked = ranked.slice(0, TOP_K);
  if (!ranked.length) return null;

  let used = 0;
  const picked = [];
  for (const r of ranked) {
    if (used + r.chunk.text.length > MAX_CONTEXT_CHARS && picked.length > 0) break;
    picked.push(r.chunk);
    used += r.chunk.text.length;
  }

  const sources = [...new Set(picked.map((c) => c.source))];
  const block = picked.map((c, i) => `[${i + 1}] (from "${c.source}")\n${c.text}`).join("\n\n");
  return { sources, block };
}

/** Renders the retrieved context (if any) as a system-prompt addendum
 *  instructing the model to ground its answer in it and cite by source name. */
export function renderKnowledgeBlock(context) {
  if (!context) return "";
  return `\n\n---\nThe user has uploaded reference material. Relevant excerpts follow. If they answer the user's question, base your reply ONLY on them and mention the source name naturally (e.g. "according to <source>..."). If they don't actually help answer this specific question, ignore them and answer normally — never force a citation that isn't relevant.\n\n${context.block}\n---`;
}
