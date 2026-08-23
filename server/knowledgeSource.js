/**
 * server/knowledgeSource.js — Auto-refresh knowledge base from a URL or
 * sitemap (Feature 15)
 *
 * knowledge.js already handles storage/retrieval of documents, but every
 * document has to be pasted/uploaded by hand — there's no way to say
 * "keep pulling from our docs site" and have it stay current. This adds
 * that layer on top, without touching knowledge.js's storage format:
 *
 *   • registerSource() — track a URL (or every URL found in a sitemap.xml)
 *     as a live "source" for a device's knowledge base, with a refresh
 *     interval.
 *   • refreshSource() — fetch the URL, strip it to plain text, and only
 *     touch the knowledge base if the content actually changed (hash
 *     comparison) — re-ingesting identical content on every refresh tick
 *     would just churn embeddings for no benefit.
 *   • runDueRefreshes() — call periodically (wired into index.js on a
 *     timer); refreshes only the sources whose interval has elapsed.
 *
 * Uses Node's built-in fetch — no new dependency. HTML→text extraction is
 * intentionally simple (strip script/style/tags, collapse whitespace) —
 * good enough for grounding spoken answers, same "no vector DB dependency"
 * philosophy knowledge.js already follows, not a full readability parser.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { addDocument, removeDocument } from "./knowledge.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCES_DIR = path.join(__dirname, "data", "knowledge-sources");
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const MIN_REFRESH_MS = 15 * 60 * 1000; // don't allow hammering a site more than every 15min
const DEFAULT_REFRESH_MS = 24 * 60 * 60 * 1000; // daily by default
const MAX_SOURCES_PER_DEVICE = 50;
const FETCH_TIMEOUT_MS = 15_000;

function ensureDir() {
  fs.mkdirSync(SOURCES_DIR, { recursive: true });
}

function sourcesPath(deviceId) {
  return path.join(SOURCES_DIR, `${deviceId}.json`);
}

function loadSources(deviceId) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return [];
  try {
    const raw = fs.readFileSync(sourcesPath(deviceId), "utf-8");
    const data = JSON.parse(raw);
    return Array.isArray(data?.sources) ? data.sources : [];
  } catch {
    return [];
  }
}

function saveSources(deviceId, sources) {
  ensureDir();
  fs.writeFileSync(sourcesPath(deviceId), JSON.stringify({ sources }, null, 2), "utf-8");
}

/** Strips a raw HTML document down to plain, whitespace-collapsed text. */
export function htmlToText(html) {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

/** Extracts every <loc>...</loc> URL from a sitemap.xml body. */
export function parseSitemapUrls(xml) {
  if (!xml) return [];
  const matches = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)];
  return matches.map((m) => m[1]).filter(Boolean);
}

async function fetchWithTimeout(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { "User-Agent": "Aera-KnowledgeBot/1.0" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function contentHash(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/**
 * Registers a single URL as a live-refreshing knowledge source. Returns
 * the new source record (before its first fetch — call refreshSource next,
 * or let the periodic job pick it up).
 */
export function registerSource(deviceId, { url, refreshMs } = {}) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) throw new Error("Invalid deviceId");
  if (!url || !/^https?:\/\//i.test(url)) throw new Error("A valid http(s) URL is required");

  const sources = loadSources(deviceId);
  if (sources.some((s) => s.url === url)) throw new Error("This URL is already registered as a source");
  if (sources.length >= MAX_SOURCES_PER_DEVICE) throw new Error(`Maximum of ${MAX_SOURCES_PER_DEVICE} sources per device`);

  const record = {
    id: crypto.randomUUID(),
    url,
    docId: null, // set once first successfully ingested
    refreshMs: Math.max(MIN_REFRESH_MS, Number(refreshMs) || DEFAULT_REFRESH_MS),
    lastFetchedAt: null,
    lastChangedAt: null,
    contentHash: null,
    lastError: null,
  };
  sources.push(record);
  saveSources(deviceId, sources);
  return record;
}

/** Registers every URL found in a sitemap.xml as its own source. Returns
 *  { registered, skipped } — URLs already registered are skipped, not errored. */
export async function registerSitemap(deviceId, sitemapUrl, { refreshMs } = {}) {
  const xml = await fetchWithTimeout(sitemapUrl);
  const urls = parseSitemapUrls(xml);
  const existing = new Set(loadSources(deviceId).map((s) => s.url));
  const registered = [];
  const skipped = [];
  for (const url of urls) {
    if (existing.has(url)) {
      skipped.push(url);
      continue;
    }
    try {
      registered.push(registerSource(deviceId, { url, refreshMs }));
      existing.add(url);
    } catch {
      skipped.push(url);
    }
  }
  return { registered, skipped };
}

export function listSources(deviceId) {
  return loadSources(deviceId);
}

export function removeSource(deviceId, sourceId) {
  const sources = loadSources(deviceId);
  const target = sources.find((s) => s.id === sourceId);
  if (!target) return false;
  if (target.docId) {
    try {
      removeDocument(deviceId, target.docId);
    } catch { /* doc may already be gone; fine */ }
  }
  saveSources(deviceId, sources.filter((s) => s.id !== sourceId));
  return true;
}

/**
 * Fetches one source's URL, and only touches the knowledge base if the
 * extracted text actually changed since the last successful fetch. On
 * fetch/parse failure, records the error on the source and leaves the
 * existing ingested document untouched (a transient site outage
 * shouldn't blow away previously-good knowledge).
 */
export async function refreshSource(deviceId, sourceId, apiKey = null) {
  const sources = loadSources(deviceId);
  const idx = sources.findIndex((s) => s.id === sourceId);
  if (idx === -1) throw new Error("Source not found");
  const source = sources[idx];

  let text;
  try {
    const raw = await fetchWithTimeout(source.url);
    text = htmlToText(raw);
    if (!text) throw new Error("Fetched page produced no extractable text");
  } catch (err) {
    source.lastError = (err && err.message) || String(err);
    source.lastFetchedAt = Date.now();
    saveSources(deviceId, sources);
    return { changed: false, error: source.lastError };
  }

  const hash = contentHash(text);
  source.lastFetchedAt = Date.now();
  source.lastError = null;

  if (hash === source.contentHash) {
    saveSources(deviceId, sources);
    return { changed: false };
  }

  // Content changed (or first fetch): replace the old ingested doc, if any.
  if (source.docId) {
    try {
      removeDocument(deviceId, source.docId);
    } catch { /* fine if already gone */ }
  }
  const doc = await addDocument(deviceId, source.url, text, apiKey);
  source.docId = doc.id;
  source.contentHash = hash;
  source.lastChangedAt = Date.now();
  saveSources(deviceId, sources);
  return { changed: true, docId: doc.id };
}

/**
 * Refreshes every source (across every device) whose refresh interval has
 * elapsed. Meant to be called on a timer from index.js. Fails open per
 * source — one broken URL never blocks the rest of the sweep.
 */
export async function runDueRefreshes(apiKey = null) {
  ensureDir();
  let files = [];
  try {
    files = fs.readdirSync(SOURCES_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return { checked: 0, refreshed: 0 };
  }
  let checked = 0;
  let refreshed = 0;
  const now = Date.now();
  for (const file of files) {
    const deviceId = file.replace(/\.json$/, "");
    const sources = loadSources(deviceId);
    for (const source of sources) {
      const due = !source.lastFetchedAt || now - source.lastFetchedAt >= source.refreshMs;
      if (!due) continue;
      checked++;
      try {
        const result = await refreshSource(deviceId, source.id, apiKey);
        if (result.changed) refreshed++;
      } catch (err) {
        console.warn(`[knowledgeSource] refresh failed for ${source.url}:`, err.message || err);
      }
    }
  }
  return { checked, refreshed };
}
