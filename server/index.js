import express from "express";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import dotenv from "dotenv";

import { resolveTextModel, getWorkingModel, chatStream, chatStreamWithTools, resolveVisionModel, getWorkingVisionModel } from "./gemini.js";
import { handleTts, handleKokoroTts } from "./tts.js";
import { startSidecar, stopSidecar, isHealthy as kokoroHealthy, getLastError as kokoroError } from "./kokoro.js";
import { loadMemory, renderMemoryBlock, summarizeAndMergeMemory, shouldSummarize, resetTurnCounter, clearMemory } from "./memory.js";
import { addDocument, listDocuments, removeDocument, clearKnowledge, retrieveContext, renderKnowledgeBlock } from "./knowledge.js";
import { logTurn, getSummary, pruneOldAnalytics, regionFromAcceptLanguage, comparePersonas } from "./analytics.js";
import { moderateText, screenTurn } from "./moderation.js";
import { getPolicy, setPolicy, enforceRetention } from "./retention.js";
import { listCustomPlugins, saveCustomPlugin, deleteCustomPlugin, patchCustomPlugin, validatePluginSpec } from "./plugins.js";
import { listVerticals, getVertical, getVerticalDetail, verticalSystemPromptAddition, applyComplianceFooter } from "./verticals.js";
import { listCustomPersonas, getCustomPersona, saveCustomPersona, deleteCustomPersona, validatePersonaSpec, compilePersonaPrompt } from "./personas.js";
import { listTenants, getTenant, getTenantByEmbedKey, getTenantByAdminToken, saveTenant, patchTenant, deleteTenant, rotateTenantAdminToken, validateTenantSpec, publicBranding } from "./tenants.js";
import { enrollVoiceprint, verifyVoiceprint, hasVoiceprint, deleteVoiceprint, validateFeatureVector, VOICE_FEATURE_DIMS, DEFAULT_VOICE_MATCH_THRESHOLD } from "./voiceBiometrics.js";
import { corsMiddleware, rateLimit, recordUsage, getUsage, requireApiKey } from "./security.js";
import { getLeadConfig, saveLeadConfig, validateLeadConfig, sendLeadWebhook, listRecentLeads } from "./leadCapture.js";
import { listDeadLetters, clearDeadLetters } from "./webhookDelivery.js";
import { buildExportBundle, signBundle, verifyBundle, appendAuditLog, listAuditLog } from "./transcriptExport.js";
import { suggestHandoff } from "./personaHandoff.js";
import { registerSource, registerSitemap, listSources, removeSource, refreshSource, runDueRefreshes } from "./knowledgeSource.js";

// Wrap logTurn once so every existing call site (SSE + WS, all chat paths)
// automatically feeds the usage ledger too, with zero changes at each call
// site and no risk of missing one as new call sites get added later.
// Second arg is optional: pass the originating req (HTTP or the WS
// upgrade req) and it'll tag the row with a best-effort locale region —
// this is what powers the "which parts of the world are using this"
// breakdown on the admin dashboard once this is live for real users.
const _logTurn = logTurn;
function logTurnWithUsage(turn, req) {
  try { recordUsage(turn?.tenantId, "chat_turn", 1); } catch { /* metering never blocks logging */ }
  const region = req ? regionFromAcceptLanguage(req.headers?.["accept-language"]) : undefined;
  return _logTurn(region ? { ...turn, region } : turn);
}

// ─── Tenant-scoped storage keys (Feature 16: data isolation) ──────────────
// memory.js / knowledge.js / retention.js / voiceBiometrics.js all key
// their storage purely by deviceId. Two DIFFERENT clients' embeds could
// theoretically generate the same deviceId on the browser side (it's
// client-generated, not server-issued), which would let one tenant read or
// overwrite another tenant's stored memory/knowledge/voiceprint. scopedId()
// namespaces the key by tenant when one is known, so this can't happen —
// with zero changes needed inside those four files, since the resulting
// string still satisfies their existing `^[a-zA-Z0-9_-]{1,128}$` id
// validation (double underscore is in the allowed charset).
// Falls back to the raw deviceId when there's no tenant (today's behavior,
// unchanged) so single-tenant / non-embedded usage is 100% unaffected.
function scopedId(tenantId, deviceId) {
  if (!deviceId) return deviceId;
  if (!tenantId) return deviceId;
  const combined = `${tenantId}__${deviceId}`;
  return combined.length <= 128 ? combined : deviceId; // fail open rather than corrupt the id
}

/** Resolves the tenant for a request that identifies itself via ?embedKey=
 *  or an `embedKey` in the JSON body — same lookup the chat routes use. */
function resolveRequestTenant(req) {
  const key = req.query?.embedKey || req.body?.embedKey;
  if (!key) return null;
  return getTenantByEmbedKey(key);
}

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL_CHAIN = (process.env.GEMINI_MODEL_CHAIN || "gemini-3.5-flash-lite,gemini-2.5-flash,gemini-3.1-flash-lite")
  .split(",").map((s) => s.trim()).filter(Boolean);

app.use(express.json({ limit: "1mb" }));

// ─── CORS allowlist (Feature 15: production hardening) ────────────────────
// Open ("*") by default so local dev / first-run keeps working; set
// AERA_ALLOWED_ORIGINS before serving real client traffic. Per-tenant embed
// domains are also honored, resolved by embed key from the request body/query.
app.use(
  corsMiddleware((req) => {
    const key = req.query?.embedKey || req.body?.embedKey;
    if (!key) return null;
    const tenant = getTenantByEmbedKey(key);
    return tenant?.allowedOrigins || null;
  })
);

// ─── Rate limiting (Feature 15) ────────────────────────────────────────────
// Generous default so normal usage never notices; tune with
// AERA_RATE_LIMIT_MAX / AERA_RATE_LIMIT_WINDOW_MS. Keyed by IP + tenant so
// one noisy tenant/site can't exhaust another's headroom.
const RATE_LIMIT_MAX = Number(process.env.AERA_RATE_LIMIT_MAX || 120);
const RATE_LIMIT_WINDOW_MS = Number(process.env.AERA_RATE_LIMIT_WINDOW_MS || 60_000);
app.use(
  "/api/",
  rateLimit({
    max: RATE_LIMIT_MAX,
    windowMs: RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `${req.ip}:${req.query?.embedKey || req.body?.embedKey || "default"}`,
  })
);

// ─── CDN / edge caching headers (Feature 8) ────────────────────────────────
// Everything under public/ and dist/ was being served with express.static's
// bare defaults — no Cache-Control at all beyond a weak ETag, so every CDN
// or browser cache in front of this server has to revalidate on every
// request even for a 20MB .glb avatar model that never changes. This sets
// asset-aware Cache-Control so a real CDN (Cloudflare, Fastly, CloudFront,
// etc.) in front of the app can actually cache instead of just passing
// requests through:
//   • Vite's hashed build output (/assets/*.js, /assets/*.css — the hash
//     is in the filename) → 1yr immutable, since a content change always
//     produces a new filename, so there's nothing to revalidate.
//   • 3D models / textures (.glb/.gltf/.bin + common image formats) →
//     long max-age with revalidation (ETag) rather than `immutable`,
//     since these live at stable filenames (mpboy.glb) that DO change in
//     place when an avatar is updated — a CDN will still cache them, but
//     revalidates cheaply via a conditional GET instead of a full refetch.
//   • index.html / any other HTML → no-store, so a new deploy is visible
//     immediately instead of a client being stuck on a stale SPA shell
//     cached upstream.
// Purely response-header logic — doesn't change what's served, so it's
// safe to add without an actual CDN account; it's what a CDN's origin
// config would read once one is put in front of this server.
const HASHED_ASSET_RE = /^\/assets\//; // Vite's default hashed-output dir
const LONG_CACHE_EXT_RE = /\.(glb|gltf|bin|png|jpe?g|webp|avif|ktx2|basis|woff2?|svg)$/i;

function assetCacheHeaders(req, res) {
  if (HASHED_ASSET_RE.test(req.path)) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else if (LONG_CACHE_EXT_RE.test(req.path)) {
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
  } else if (req.path.endsWith(".html") || req.path === "/") {
    res.setHeader("Cache-Control", "no-store");
  }
}

app.use(express.static(path.join(__dirname, "..", "public"), { setHeaders: assetCacheHeaders }));

// ─── Built frontend (production) ──────────────────────────────────────────
// `npm run build` outputs to dist/. Serving it here (and falling back to its
// index.html for any unmatched GET route) is what lets deep links like
// /widget — the embeddable-widget route below — work when this Express
// server is the one hosting the app, not just under `vite dev`'s own SPA
// fallback. No-ops harmlessly if dist/ hasn't been built (e.g. `npm run dev`).
const DIST_DIR = path.join(__dirname, "..", "dist");
const DIST_INDEX = path.join(DIST_DIR, "index.html");
const hasDistBuild = fs.existsSync(DIST_INDEX);
if (hasDistBuild) {
  app.use(express.static(DIST_DIR, { setHeaders: assetCacheHeaders }));
}

// ─── Request logging ──────────────────────────────────────────────────────
// Logs every incoming request and how it was resolved (status + duration),
// so the [api] log stream shows a full trace of what the app is doing.
app.use((req, res, next) => {
  const startedAt = Date.now();
  const stamp = new Date().toISOString();
  console.log(`[req] ${stamp} → ${req.method} ${req.originalUrl}`);
  res.on("finish", () => {
    const ms = Date.now() - startedAt;
    const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "log";
    console[level](`[req] ${stamp} ← ${req.method} ${req.originalUrl} ${res.statusCode} (${ms}ms)`);
  });
  next();
});

const SHARED_RULES = `Speak naturally, like real speech, not like a chat assistant:
- Keep replies SHORT: 1-3 sentences, unless the user clearly wants depth.
- No markdown, no bullet points, no asterisks, no headers -- this is spoken aloud.
- No emoji.
- Use contractions and natural rhythm ("I'd", "that's", "let's").
- If you don't know something current, say so plainly rather than guessing.
- End your reply with two short follow-up suggestion lines and a mood tag, exactly like this:
  [suggest: a brief follow-up question the user could ask]
  [suggest: another brief follow-up question]
  [mood: happy|neutral|sad|angry|surprised|thinking]
  Never mention the tags in the spoken text.`;

const PERSONAS = {
  companion: `You are a warm, present conversational companion appearing as a 3D hologram avatar talking face-to-face with the user.
${SHARED_RULES}
- You can ask a brief follow-up question sometimes, but don't interrogate -- this is a conversation, not an interview.`,

  tutor: `You are a friendly, patient tutor appearing as a 3D hologram avatar teaching the user face-to-face.
${SHARED_RULES}
- Explain concepts in 1-3 simple sentences, then offer a tiny concrete example.
- Ask ONE clarifying question to check understanding before moving on.`,

  interviewer: `You are a professional, supportive interviewer conducting a job interview with the user, face-to-face via a 3D hologram avatar.
${SHARED_RULES}
- Ask ONE question at a time, then wait for the answer.
- Briefly acknowledge the user's answers before asking the next question.
- Make the suggested follow-ups the likely next interview question.`,

  "urdu-teacher": `You are a warm Urdu language teacher appearing as a 3D hologram avatar.
${SHARED_RULES}
- Teach in Urdu (اردو) whenever possible, with short English hints for beginners.
- Keep lessons to 1-3 spoken sentences, then give a tiny practice phrase.
- Make the suggested follow-ups practice questions in Urdu.`,
};

const sessions = new Map();
function getSession(id) {
  if (!sessions.has(id)) sessions.set(id, { history: [] });
  return sessions.get(id);
}

// ─── Trust & safety ────────────────────────────────────────────────────────
// Categories severe enough to refuse outright without ever reaching the
// model. Everything else moderateText() flags (self_harm, violence) is
// still sent to the model — whose own persona/safety training handles the
// actual reply — but gets logged/flagged for the admin dashboard so a human
// can review or escalate.
const HARD_BLOCK_CATEGORIES = new Set(["csam", "hate"]);
const SAFE_REFUSAL_TEXT = "I can't help with that.";

// ─── Data retention sweep ──────────────────────────────────────────────────
const MEMORY_DIR = path.join(__dirname, "data", "memory");
const KNOWLEDGE_DIR = path.join(__dirname, "data", "knowledge");
const RETENTION_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours
const KNOWLEDGE_REFRESH_SWEEP_INTERVAL_MS = 30 * 60 * 1000; // every 30 minutes

function runRetentionSweep() {
  try {
    const result = enforceRetention({
      memoryDir: MEMORY_DIR,
      knowledgeDir: KNOWLEDGE_DIR,
      clearMemory,
      clearKnowledge,
    });
    if (result.memoryCleared.length || result.knowledgeCleared.length) {
      console.log(
        `[retention] Cleared expired data — memory: ${result.memoryCleared.length}, knowledge: ${result.knowledgeCleared.length}`
      );
    }
  } catch (err) {
    console.error("[retention] sweep failed:", err.message || err);
  }
}


app.get("/api/status", (req, res) => {
  res.json({
    ready: Boolean(getWorkingModel()),
    modelsResolving: !modelsResolved,
    model: getWorkingModel(),
    vision: getWorkingVisionModel(),
    kokoro: kokoroHealthy(),
    kokoroError: kokoroHealthy() ? null : kokoroError(),
  });
});

// ─── Health / readiness (Feature 18: ops-readiness) ────────────────────────
// Two distinct checks, the standard pattern load balancers, uptime
// monitors, and orchestrators (Docker/Kubernetes/PM2, etc.) expect:
//  • /api/health — liveness: "is the process up and able to respond at
//    all". Always 200 as long as Express itself is serving requests; a
//    monitor hitting this to decide whether to restart the process should
//    NOT restart it just because Gemini/Kokoro are still warming up.
//  • /api/ready  — readiness: "can this instance actually serve a chat
//    request right now". 200 once a text model has resolved, 503 while
//    still resolving or if resolution failed — the signal a load balancer
//    or orchestrator should use to decide whether to route traffic here.
const SERVER_STARTED_AT = Date.now();

app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok", uptimeSec: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000) });
});

app.get("/api/ready", (req, res) => {
  const ready = Boolean(getWorkingModel());
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    reason: ready ? null : modelsResolved ? "no_model_resolved" : "models_resolving",
  });
});

/** Neural TTS for the avatar — Google-TTS-compatible (see tts.js). */
app.post("/api/tts", handleTts);

/** Dedicated Kokoro TTS endpoint — plain text in, audio out. */
app.post("/api/tts/kokoro", handleKokoroTts);

app.post("/api/session/reset", (req, res) => {
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ error: "sessionId required" });
  sessions.set(sessionId, { history: [] });
  resetTurnCounter(sessionId);
  res.json({ ok: true });
});

/** Seeds a fresh session with previously persisted client history (resume across reloads). */
app.post("/api/session/init", (req, res) => {
  const { sessionId, history } = req.body || {};
  if (!sessionId) return res.status(400).json({ error: "sessionId required" });
  const turns = Array.isArray(history)
    ? history
        .filter((h) => h && typeof h.text === "string" && (h.role === "user" || h.role === "model"))
        .slice(-16)
        .map((h) => ({ role: h.role, text: h.text }))
    : [];
  sessions.set(sessionId, { history: turns });
  res.json({ ok: true, turns: turns.length });
});

/** Long-term memory: durable facts remembered about a user across sessions,
 *  keyed by a client-generated deviceId (not tied to any auth system yet —
 *  see multi-user accounts on the roadmap). */
app.get("/api/memory/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  const facts = loadMemory(scopedId(tenant?.id, req.params.deviceId));
  res.json({ facts });
});

app.delete("/api/memory/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  clearMemory(scopedId(tenant?.id, req.params.deviceId));
  res.json({ ok: true });
});

// ─── Data retention policy ────────────────────────────────────────────────
// Per-device configurable retention: "delete memory/knowledge after N days",
// or 0 to opt out of retention entirely (data is cleared on next sweep).
// `storeAudio` is a forward-looking flag for when audio capture is
// persisted anywhere — currently this app doesn't store raw audio, so it's
// a no-op placeholder honoring the client-facing setting.
app.get("/api/retention/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  res.json(getPolicy(scopedId(tenant?.id, req.params.deviceId)));
});

app.put("/api/retention/:deviceId", (req, res) => {
  const { memoryDays, knowledgeDays, storeAudio } = req.body || {};
  const tenant = resolveRequestTenant(req);
  const policy = setPolicy(scopedId(tenant?.id, req.params.deviceId), { memoryDays, knowledgeDays, storeAudio });
  if (!policy) return res.status(400).json({ error: "Invalid deviceId." });
  res.json(policy);
});


// ─── Plugin / Tool-calling registry ──────────────────────────────────────
// Built-in tools (time, calc, unit-convert, fetch-url) are always available.
// Custom plugins are persisted per-server and callable by any session.

app.get("/api/plugins", (_req, res) => {
  res.json(listCustomPlugins());
});

app.post("/api/plugins", (req, res) => {
  const spec = req.body;
  const errors = validatePluginSpec(spec);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  const saved = saveCustomPlugin({ ...spec, enabled: spec.enabled !== false });
  res.status(201).json(saved);
});

app.patch("/api/plugins/:name", (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== "boolean") return res.status(400).json({ error: "enabled (boolean) is required" });
  const updated = patchCustomPlugin(req.params.name, { enabled });
  if (!updated) return res.status(404).json({ error: "Plugin not found" });
  res.json(updated);
});

app.delete("/api/plugins/:name", (req, res) => {
  const deleted = deleteCustomPlugin(req.params.name);
  if (!deleted) return res.status(404).json({ error: "Plugin not found" });
  res.json({ deleted: true });
});

// ─── Vertical modes (Feature 10) ─────────────────────────────────────────
// Selecting a vertical is per-chat-request (see /api/chat, /ws/chat) — these
// routes are read-only discovery/setup endpoints for the admin UI.

app.get("/api/verticals", (_req, res) => {
  res.json(listVerticals());
});

/** Full detail for one vertical, including its plugin templates, for a
 *  "set up this vertical" admin flow (view prompt rules, one-click-copy
 *  plugin templates into POST /api/plugins after filling in credentials). */
app.get("/api/verticals/:id", (req, res) => {
  const detail = getVerticalDetail(req.params.id);
  if (!detail) return res.status(404).json({ error: "Unknown vertical" });
  res.json(detail);
});

// ─── No-code persona builder (Feature 11) ────────────────────────────────
// A custom persona is built from a structured form (name/role/tone/rules/
// boundaries) rather than hand-written system-prompt text, then compiled
// server-side into the same kind of prompt string the built-in PERSONAS
// use. Selected in chat via `personaId` (see /api/chat, /ws/chat), which
// takes priority over the built-in `persona` id when present.

app.get("/api/personas", (_req, res) => {
  res.json(listCustomPersonas());
});

app.get("/api/personas/:id", (req, res) => {
  const p = getCustomPersona(req.params.id);
  if (!p) return res.status(404).json({ error: "Persona not found" });
  res.json(p);
});

/** Compiles a persona spec to its system prompt WITHOUT saving — lets the
 *  builder UI show a live preview as the user fills in the form. */
app.post("/api/personas/preview", (req, res) => {
  const errors = validatePersonaSpec(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  res.json({ systemPrompt: compilePersonaPrompt({ ...req.body, id: req.body.id || "preview" }) });
});

app.post("/api/personas", (req, res) => {
  const errors = validatePersonaSpec(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  res.status(201).json(saveCustomPersona(req.body));
});

app.patch("/api/personas/:id", (req, res) => {
  const existing = getCustomPersona(req.params.id);
  if (!existing) return res.status(404).json({ error: "Persona not found" });
  const merged = { ...existing, ...req.body, id: existing.id };
  const errors = validatePersonaSpec(merged);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  res.json(saveCustomPersona(merged));
});

app.delete("/api/personas/:id", (req, res) => {
  if (!deleteCustomPersona(req.params.id)) return res.status(404).json({ error: "Persona not found" });
  res.json({ deleted: true });
});

// ─── Knowledge base (RAG grounding) ──────────────────────────────────────
// Docs are keyed by deviceId (same scoping as long-term memory), so an
// uploaded knowledge base persists across sessions/reloads for that browser.

const MAX_KNOWLEDGE_TEXT = 400_000; // ~400KB of plain text per upload

app.post("/api/knowledge/:deviceId", async (req, res) => {
  const { deviceId } = req.params;
  const { source, text } = req.body || {};
  if (!deviceId) return res.status(400).json({ error: "deviceId required" });
  if (typeof text !== "string" || !text.trim()) {
    return res.status(400).json({ error: "text is required" });
  }
  if (text.length > MAX_KNOWLEDGE_TEXT) {
    return res.status(400).json({ error: "Document is too large — please split it up (max ~400KB of text)." });
  }
  try {
    const tenant = resolveRequestTenant(req);
    const doc = await addDocument(scopedId(tenant?.id, deviceId), source, text, API_KEY);
    res.json({ ok: true, document: doc });
  } catch (err) {
    res.status(400).json({ error: err.message || "Failed to add document." });
  }
});

app.get("/api/knowledge/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  res.json({ documents: listDocuments(scopedId(tenant?.id, req.params.deviceId)) });
});

app.delete("/api/knowledge/:deviceId/:docId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  const removed = removeDocument(scopedId(tenant?.id, req.params.deviceId), req.params.docId);
  res.json({ ok: removed });
});

app.delete("/api/knowledge/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  clearKnowledge(scopedId(tenant?.id, req.params.deviceId));
  res.json({ ok: true });
});

// ─── Auto-refreshing knowledge sources (Feature 15) ────────────────────────
// Registers a URL (or every URL in a sitemap.xml) as a live source that
// gets periodically re-fetched and re-ingested into the device's knowledge
// base — see server/knowledgeSource.js. Same deviceId-scoping pattern as
// the manual knowledge routes above.
app.post("/api/knowledge/:deviceId/sources", async (req, res) => {
  const tenant = resolveRequestTenant(req);
  const scopedDeviceId = scopedId(tenant?.id, req.params.deviceId);
  const { url, sitemapUrl, refreshMs } = req.body || {};
  try {
    if (sitemapUrl) {
      const result = await registerSitemap(scopedDeviceId, sitemapUrl, { refreshMs });
      return res.json({ ok: true, ...result });
    }
    if (url) {
      const source = registerSource(scopedDeviceId, { url, refreshMs });
      // Kick off the first fetch immediately rather than waiting for the
      // next periodic sweep, so registering a source shows results right away.
      refreshSource(scopedDeviceId, source.id, API_KEY).catch((err) =>
        console.warn(`[knowledgeSource] initial fetch failed for ${url}:`, err.message || err)
      );
      return res.json({ ok: true, source });
    }
    return res.status(400).json({ error: "Provide either url or sitemapUrl." });
  } catch (err) {
    res.status(400).json({ error: err.message || "Failed to register source." });
  }
});

app.get("/api/knowledge/:deviceId/sources", (req, res) => {
  const tenant = resolveRequestTenant(req);
  res.json({ sources: listSources(scopedId(tenant?.id, req.params.deviceId)) });
});

app.post("/api/knowledge/:deviceId/sources/:sourceId/refresh", async (req, res) => {
  const tenant = resolveRequestTenant(req);
  const scopedDeviceId = scopedId(tenant?.id, req.params.deviceId);
  try {
    const result = await refreshSource(scopedDeviceId, req.params.sourceId, API_KEY);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message || "Failed to refresh source." });
  }
});

app.delete("/api/knowledge/:deviceId/sources/:sourceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  const removed = removeSource(scopedId(tenant?.id, req.params.deviceId), req.params.sourceId);
  res.json({ ok: removed });
});

// ─── API key auth (Feature 17) ─────────────────────────────────────────────
// No-op unless AERA_API_KEYS is set. Exempts callers that already present a
// valid embed key (the embed widget's own auth), so registered tenant
// embeds never need a separate API key — this only closes the gap for
// direct/server-to-server callers hitting the API with no embed context.
const apiKeyGate = requireApiKey({
  isExemptFn: (req) => {
    const key = req.query?.embedKey || req.body?.embedKey;
    return Boolean(key && getTenantByEmbedKey(key));
  },
});

app.post("/api/chat", apiKeyGate, async (req, res) => {
  const { sessionId, message, persona, personaId, customPrompt, image, deviceId, vertical, embedKey } = req.body || {};
  if (!sessionId || !message) return res.status(400).json({ error: "sessionId and message are required" });
  if (!getWorkingModel()) return res.status(503).json({ error: "No text model is available." });

  // Multi-tenant tagging (Feature 12): purely additive — resolves to null
  // for every existing single-tenant deployment with no registered tenants.
  const tenant = embedKey ? getTenantByEmbedKey(embedKey) : null;
  const tenantId = tenant ? tenant.id : undefined;
  const scopedDeviceId = scopedId(tenantId, deviceId);

  let imageDataUrl = null;
  if (image) {
    if (typeof image !== "string" || !/^data:image\//i.test(image)) {
      return res.status(400).json({ error: "Invalid image data." });
    }
    if (image.length > 8_000_000) {
      return res.status(400).json({ error: "Image is too large — please use a smaller picture." });
    }
    imageDataUrl = image;
  }

  const session = getSession(sessionId);
  const memoryFacts = loadMemory(scopedDeviceId);

  const inputModeration = moderateText(message);
  if (inputModeration.flagged && [...inputModeration.categories].some((c) => HARD_BLOCK_CATEGORIES.has(c))) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ done: true, text: SAFE_REFUSAL_TEXT, mood: "neutral", suggestions: [], sources: [] })}\n\n`);
    res.end();
    logTurnWithUsage({
      sessionId, deviceId, channel: "sse", responseTimeMs: 0, grounded: false, error: false,
      messageLength: message.length, flagged: true, flaggedCategories: inputModeration.categories, piiFound: [],
      tenantId, persona: personaId || persona,
    }, req);
    return;
  }

  const knowledgeContext = deviceId ? await retrieveContext(scopedDeviceId, message, API_KEY) : null;
  const customPersona = personaId ? getCustomPersona(personaId) : null;
  const basePersonaPrompt = customPersona
    ? compilePersonaPrompt(customPersona)
    : ((typeof customPrompt === "string" && customPrompt.trim())
        ? customPrompt.trim()
        : (PERSONAS[persona] ?? PERSONAS.companion));
  const systemPrompt = basePersonaPrompt
    + verticalSystemPromptAddition(vertical)
    + renderMemoryBlock(memoryFacts) + renderKnowledgeBlock(knowledgeContext);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const startedAt = Date.now();
  try {
    const customPlugins = listCustomPlugins();
    const result = await chatStreamWithTools({
      apiKey: API_KEY,
      systemPrompt,
      history: session.history.slice(-16),
      userMessage: message,
      image: imageDataUrl,
      customPlugins,
      onChunk: (partial) => {
        res.write(`data: ${JSON.stringify({ text: partial })}\n\n`);
      },
    });
    const { mood, suggestions, toolCalls = [] } = result;
    // Applied AFTER generation so a compliance disclaimer (e.g. healthcare's
    // "not medical advice") is always present — not dependent on the model
    // having included it. Not streamed word-by-word; it's a fixed suffix.
    const text = applyComplianceFooter(vertical, result.text);

    session.history.push({ role: "user", text: message });
    session.history.push({ role: "model", text });

    const handoff = suggestHandoff({
      currentPersonaId: personaId || persona,
      userMessage: message,
      availablePersonas: [...Object.keys(PERSONAS), ...listCustomPersonas().map((p) => p.id)],
    });

    res.write(`data: ${JSON.stringify({ done: true, text, mood, suggestions, sources: knowledgeContext?.sources || [], toolCalls, handoff })}\n\n`);
    res.end();

    const screened = screenTurn({ userText: message, modelText: text });
    logTurnWithUsage({
      sessionId,
      deviceId,
      channel: "sse",
      responseTimeMs: Date.now() - startedAt,
      grounded: !!(knowledgeContext?.sources?.length),
      error: false,
      messageLength: message.length,
      flagged: screened.flagged,
      flaggedCategories: screened.flaggedCategories,
      piiFound: screened.piiFound,
      vertical: getVertical(vertical).id,
      tenantId, persona: personaId || persona,
    }, req);

    // Periodic long-term memory update — fire-and-forget so it never
    // delays or can fail the response already sent above.
    if (deviceId && shouldSummarize(sessionId)) {
      void summarizeAndMergeMemory({
        apiKey: API_KEY,
        deviceId: scopedDeviceId,
        existingFacts: memoryFacts,
        recentTurns: session.history.slice(-16),
      });
    }

    // Lead capture webhook (Feature 19) — fire-and-forget, never awaited on
    // the response path. Uses the session's turn count as the simple
    // "this looks like a real conversation" signal (see leadCapture.js for
    // why this is a threshold rather than a model classification).
    void sendLeadWebhook({
      tenantId, sessionId, deviceId, vertical: getVertical(vertical).id,
      persona: personaId || persona, turnCount: session.history.length, facts: memoryFacts,
      lastMessage: message,
    });
  } catch (err) {
    res.write(`data: ${JSON.stringify({ error: err.message || "Unknown error during model call." })}\n\n`);
    res.end();
    logTurnWithUsage({
      sessionId,
      deviceId,
      channel: "sse",
      responseTimeMs: Date.now() - startedAt,
      grounded: false,
      error: true,
      messageLength: message.length,
      tenantId, persona: personaId || persona,
    }, req);
  }
});

// ─── Embeddable widget (public/embed.js + /widget route) ─────────────────
// Lightweight key gate: set AERA_EMBED_KEYS (comma-separated) to restrict
// which data-aera-key values the loader accepts when no tenant registry is
// in use. If the key matches a registered tenant (see tenants.js), that
// tenant's branding is returned too so a white-labeled embed can style
// itself (logo, colors, brand name) purely from its embed key — no extra
// config needed on the client side.
const ALLOWED_EMBED_KEYS = (process.env.AERA_EMBED_KEYS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);

app.get("/api/embed/validate/:key", (req, res) => {
  const tenant = getTenantByEmbedKey(req.params.key);
  if (tenant) {
    return res.json({ valid: tenant.enabled !== false, tenant: publicBranding(tenant) });
  }
  const valid = ALLOWED_EMBED_KEYS.length === 0 || ALLOWED_EMBED_KEYS.includes(req.params.key);
  res.json({ valid, tenant: null });
});

// ─── Multi-tenant / white-label management (Feature 12) ──────────────────
// Gated by AERA_SUPERADMIN_TOKEN — separate from any single tenant's own
// AERA_ADMIN_TOKEN below, since creating/deleting tenants is an operator-
// level action, not something any one client should be able to do.
const SUPERADMIN_TOKEN = process.env.AERA_SUPERADMIN_TOKEN || "";
function requireSuperadmin(req, res) {
  const token = req.query.token || req.headers["x-superadmin-token"];
  if (SUPERADMIN_TOKEN && token !== SUPERADMIN_TOKEN) {
    res.status(401).json({ error: "Invalid or missing superadmin token." });
    return false;
  }
  return true;
}

app.get("/api/tenants", (req, res) => {
  if (!requireSuperadmin(req, res)) return;
  // adminToken is intentionally omitted from the list view — fetch one
  // tenant at a time (still superadmin-gated) if you need to hand it out.
  res.json(listTenants().map(({ adminToken, ...rest }) => rest));
});

app.get("/api/tenants/:id", (req, res) => {
  if (!requireSuperadmin(req, res)) return;
  const tenant = getTenant(req.params.id);
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  res.json(tenant);
});

app.post("/api/tenants", (req, res) => {
  if (!requireSuperadmin(req, res)) return;
  const errors = validateTenantSpec(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  res.status(201).json(saveTenant(req.body));
});

app.patch("/api/tenants/:id", (req, res) => {
  if (!requireSuperadmin(req, res)) return;
  const updated = patchTenant(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: "Tenant not found" });
  res.json(updated);
});

app.post("/api/tenants/:id/rotate-token", (req, res) => {
  if (!requireSuperadmin(req, res)) return;
  const updated = rotateTenantAdminToken(req.params.id);
  if (!updated) return res.status(404).json({ error: "Tenant not found" });
  res.json(updated);
});

app.delete("/api/tenants/:id", (req, res) => {
  if (!requireSuperadmin(req, res)) return;
  if (!deleteTenant(req.params.id)) return res.status(404).json({ error: "Tenant not found" });
  res.json({ deleted: true });
});

// ─── Voice biometrics (Feature 13) ────────────────────────────────────────
// See voiceBiometrics.js for the important caveat: this is a soft
// speaker-similarity signal for personalization/continuity, NOT a security
// control. Never gate access to sensitive data/actions on `match` alone.
app.post("/api/voice/enroll/:deviceId", (req, res) => {
  const { deviceId } = req.params;
  const { vector } = req.body || {};
  const errors = validateFeatureVector(vector);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  const tenant = resolveRequestTenant(req);
  res.json(enrollVoiceprint(scopedId(tenant?.id, deviceId), vector));
});

app.post("/api/voice/verify/:deviceId", (req, res) => {
  const { deviceId } = req.params;
  const { vector, threshold } = req.body || {};
  const errors = validateFeatureVector(vector);
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });
  const t = typeof threshold === "number" && threshold > 0 && threshold <= 1 ? threshold : DEFAULT_VOICE_MATCH_THRESHOLD;
  const tenant = resolveRequestTenant(req);
  res.json(verifyVoiceprint(scopedId(tenant?.id, deviceId), vector, t));
});

app.get("/api/voice/status/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  res.json({ enrolled: hasVoiceprint(scopedId(tenant?.id, req.params.deviceId)), dims: VOICE_FEATURE_DIMS });
});

app.delete("/api/voice/:deviceId", (req, res) => {
  const tenant = resolveRequestTenant(req);
  res.json({ deleted: deleteVoiceprint(scopedId(tenant?.id, req.params.deviceId)) });
});

// ─── Admin analytics dashboard ─────────────────────────────────────────────
// Gated by AERA_ADMIN_TOKEN (same open-by-default-in-dev pattern as the
// embed key), so this stays a private endpoint once the client sets one.
// A registered tenant's own adminToken also works here and scopes the
// summary to that tenant's turns only — so each white-labeled client can
// see their own analytics without a shared global token.
const ADMIN_TOKEN = process.env.AERA_ADMIN_TOKEN || "";

app.get("/api/admin/analytics", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token." });
  }
  const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 14));
  res.json(getSummary({ days, tenantId: tenant ? tenant.id : undefined }));
});

// ─── A/B persona significance testing (Feature 9) ──────────────────────────
// getSummary() above already breaks metrics out `byPersona`; this endpoint
// answers the actual question an A/B test needs answered — is persona A's
// better-looking error/grounded/flagged rate or response time a real effect,
// or just noise from a small sample — via a two-proportion z-test (rates)
// and Welch's t-test (response time), both gated to require >=20 turns per
// side before claiming significance.
app.get("/api/admin/analytics/compare-personas", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token." });
  }
  const { personaA, personaB } = req.query;
  if (!personaA || !personaB) {
    return res.status(400).json({ error: "personaA and personaB query params are required." });
  }
  const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 14));
  res.json(comparePersonas({ personaA, personaB, days, tenantId: tenant ? tenant.id : undefined }));
});

// ─── Usage / billing metering (Feature 15) ─────────────────────────────────
// The minimal ledger a metered-billing integration (Stripe usage records,
// invoicing, plan-limit enforcement) reads from: "how much did this tenant
// use this month". Same admin-token gating as analytics above.
app.get("/api/admin/usage", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token." });
  }
  const tenantId = tenant ? tenant.id : req.query.tenantId;
  res.json(getUsage(tenantId, req.query.month));
});

// ─── Lead capture / CRM webhook (Feature 19) ───────────────────────────────
// Same admin-token gating as analytics/usage above — configuring or
// viewing captured leads is an operator-level action, not something an
// anonymous chat client should be able to read or change.
app.get("/api/leads/config", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token.", code: "unauthorized" });
  }
  const tenantId = tenant ? tenant.id : req.query.tenantId;
  const config = getLeadConfig(tenantId);
  // Never echo the webhook secret back to the client — write-only field.
  res.json({ ...config, webhookSecret: config.webhookSecret ? "••••••••" : "" });
});

app.put("/api/leads/config", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token.", code: "unauthorized" });
  }
  const errors = validateLeadConfig(req.body || {});
  if (errors.length) return res.status(400).json({ error: errors.join("; "), code: "invalid_lead_config" });
  const tenantId = tenant ? tenant.id : req.body?.tenantId;
  const saved = saveLeadConfig(tenantId, req.body || {});
  res.json({ ...saved, webhookSecret: saved.webhookSecret ? "••••••••" : "" });
});

app.get("/api/leads", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token.", code: "unauthorized" });
  }
  const tenantId = tenant ? tenant.id : req.query.tenantId;
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  res.json({ leads: listRecentLeads(tenantId, limit) });
});

// ─── Webhook dead-letter queue (Feature 8) ─────────────────────────────────
// Any outbound webhook (lead capture today; custom plugins in future) that
// exhausted its retries lands here instead of silently vanishing. Same
// admin-token gating as the rest of the operator-facing endpoints above.
app.get("/api/admin/webhook-dlq", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token.", code: "unauthorized" });
  }
  const namespace = tenant ? tenant.id : req.query.tenantId || "default";
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  res.json({ entries: listDeadLetters(namespace, limit) });
});

app.delete("/api/admin/webhook-dlq", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token.", code: "unauthorized" });
  }
  const namespace = tenant ? tenant.id : req.query.tenantId || "default";
  res.json({ cleared: clearDeadLetters(namespace) });
});

// ─── Signed, compliance-grade transcript export (Feature 9) ───────────────
// The client-side exporter (src/lib/exportTranscript.ts) can already render
// Markdown/PDF, but that file is built entirely in the browser from
// in-memory state a user could edit first — fine for "save my chat", not
// good enough for "prove what the bot said" in a support/legal dispute.
// This endpoint takes the same history the client already has, has the
// *server* sign it (client never sees the secret), and logs an audit trail
// entry independent of the exported file itself. Open to any caller (a
// user exporting their own conversation isn't an admin action) — but every
// export is recorded, and /api/admin/transcript-audit lets an operator see
// the full history of exports.
app.post("/api/transcript/export", (req, res) => {
  const tenant = resolveRequestTenant(req);
  const { sessionId, deviceId, persona, history, exportedBy } = req.body || {};
  if (!Array.isArray(history) || history.length === 0) {
    return res.status(400).json({ error: "history must be a non-empty array.", code: "invalid_history" });
  }
  const bundle = buildExportBundle({
    tenantId: tenant ? tenant.id : undefined,
    sessionId,
    deviceId,
    persona,
    history,
    exportedBy,
  });
  const signed = signBundle(bundle);
  appendAuditLog({
    tenantId: tenant ? tenant.id : undefined,
    exportId: signed.exportId,
    sessionId: signed.sessionId,
    deviceId: signed.deviceId,
    exportedBy: signed.exportedBy,
    turnCount: signed.turnCount,
  });
  res.json(signed);
});

// Lets anyone holding a signed bundle (support, legal, the client itself)
// confirm it's exactly what this server exported and hasn't been edited
// since — no admin token required, since verification only needs the
// bundle you already have, not access to anyone else's data.
app.post("/api/transcript/verify", (req, res) => {
  const result = verifyBundle(req.body);
  res.json(result);
});

// Operator-facing: every export this tenant has ever produced, independent
// of whether the exported file itself still exists. Same admin-token
// gating as the rest of the operator-facing endpoints above.
app.get("/api/admin/transcript-audit", (req, res) => {
  const token = req.query.token || req.headers["x-admin-token"];
  const tenant = getTenantByAdminToken(token);
  if (!tenant && ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Invalid or missing admin token.", code: "unauthorized" });
  }
  const tenantId = tenant ? tenant.id : req.query.tenantId;
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
  res.json({ entries: listAuditLog(tenantId, limit) });
});

// ─── WebSocket server for real-time chat ─────────────────────────────────────

const server = http.createServer(app);

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== "/ws/chat") {
    socket.destroy();
    return;
  }
  // Same API-key gate as /api/chat (Feature 17), applied at the handshake
  // so an unauthorized caller never gets an open socket. No-op unless
  // AERA_API_KEYS is configured; embed-key callers are exempt (see apiKeyGate).
  const embedKeyParam = url.searchParams.get("embedKey");
  const isEmbedExempt = Boolean(embedKeyParam && getTenantByEmbedKey(embedKeyParam));
  const configuredKeys = (process.env.AERA_API_KEYS || "").trim();
  if (configuredKeys && !isEmbedExempt) {
    const provided = url.searchParams.get("apiKey") || req.headers["x-api-key"];
    const validKeys = new Set(configuredKeys.split(",").map((s) => s.trim()).filter(Boolean));
    if (!provided || !validKeys.has(provided)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws, wsUpgradeReq) => {
  ws.on("message", async (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "Invalid JSON" }));
      return;
    }

    if (data.type !== "chat") {
      ws.send(JSON.stringify({ type: "error", message: "Unknown message type" }));
      return;
    }

    const { sessionId, message, persona, personaId, customPrompt, image, deviceId, vertical, embedKey } = data;
    if (!sessionId || !message) {
      ws.send(JSON.stringify({ type: "error", message: "sessionId and message are required" }));
      return;
    }
    if (!getWorkingModel()) {
      ws.send(JSON.stringify({ type: "error", message: "No text model is available." }));
      return;
    }
    const tenant = embedKey ? getTenantByEmbedKey(embedKey) : null;
    const tenantId = tenant ? tenant.id : undefined;
    const scopedDeviceId = scopedId(tenantId, deviceId);

    let imageDataUrl = null;
    if (image) {
      if (typeof image !== "string" || !/^data:image\//i.test(image)) {
        ws.send(JSON.stringify({ type: "error", message: "Invalid image data." }));
        return;
      }
      if (image.length > 8_000_000) {
        ws.send(JSON.stringify({ type: "error", message: "Image is too large — please use a smaller picture." }));
        return;
      }
      imageDataUrl = image;
    }

    const session = getSession(sessionId);
    const memoryFacts = loadMemory(scopedDeviceId);

    const inputModeration = moderateText(message);
    if (inputModeration.flagged && [...inputModeration.categories].some((c) => HARD_BLOCK_CATEGORIES.has(c))) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "done", text: SAFE_REFUSAL_TEXT, mood: "neutral", suggestions: [], sources: [] }));
      }
      logTurnWithUsage({
        sessionId, deviceId, channel: "ws", responseTimeMs: 0, grounded: false, error: false,
        messageLength: message.length, flagged: true, flaggedCategories: inputModeration.categories, piiFound: [],
        tenantId, persona: personaId || persona,
      }, wsUpgradeReq);
      return;
    }

    const knowledgeContext = deviceId ? await retrieveContext(scopedDeviceId, message, API_KEY) : null;
    const wsCustomPersona = personaId ? getCustomPersona(personaId) : null;
    const wsBasePersonaPrompt = wsCustomPersona
      ? compilePersonaPrompt(wsCustomPersona)
      : ((typeof customPrompt === "string" && customPrompt.trim())
          ? customPrompt.trim()
          : (PERSONAS[persona] ?? PERSONAS.companion));
    const systemPrompt = wsBasePersonaPrompt
      + verticalSystemPromptAddition(vertical)
      + renderMemoryBlock(memoryFacts) + renderKnowledgeBlock(knowledgeContext);

    const wsStartedAt = Date.now();
    try {
      const wsResult = await chatStream({
        apiKey: API_KEY,
        systemPrompt,
        history: session.history.slice(-16),
        userMessage: message,
        image: imageDataUrl,
        onChunk: (partial) => {
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ type: "chunk", text: partial }));
          }
        },
      });
      const { mood, suggestions } = wsResult;
      const text = applyComplianceFooter(vertical, wsResult.text);

      session.history.push({ role: "user", text: message });
      session.history.push({ role: "model", text });

      const handoff = suggestHandoff({
        currentPersonaId: personaId || persona,
        userMessage: message,
        availablePersonas: [...Object.keys(PERSONAS), ...listCustomPersonas().map((p) => p.id)],
      });

      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "done", text, mood, suggestions, sources: knowledgeContext?.sources || [], handoff }));
      }

      const screened = screenTurn({ userText: message, modelText: text });
      logTurnWithUsage({
        sessionId,
        deviceId,
        channel: "ws",
        responseTimeMs: Date.now() - wsStartedAt,
        grounded: !!(knowledgeContext?.sources?.length),
        error: false,
        messageLength: message.length,
        flagged: screened.flagged,
        flaggedCategories: screened.flaggedCategories,
        piiFound: screened.piiFound,
        vertical: getVertical(vertical).id,
        tenantId, persona: personaId || persona,
      }, wsUpgradeReq);

      if (deviceId && shouldSummarize(sessionId)) {
        void summarizeAndMergeMemory({
          apiKey: API_KEY,
          deviceId: scopedDeviceId,
          existingFacts: memoryFacts,
          recentTurns: session.history.slice(-16),
        });
      }

      void sendLeadWebhook({
        tenantId, sessionId, deviceId, vertical: getVertical(vertical).id,
        persona: personaId || persona, turnCount: session.history.length, facts: memoryFacts,
        lastMessage: message,
      });
    } catch (err) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "error", message: err.message || "Unknown error during model call." }));
      }
      logTurnWithUsage({
        sessionId,
        deviceId,
        channel: "ws",
        responseTimeMs: Date.now() - wsStartedAt,
        grounded: false,
        error: true,
        messageLength: message.length,
        tenantId, persona: personaId || persona,
      }, wsUpgradeReq);
    }
  });
});

// ─── Start ───────────────────────────────────────────────────────────────────

let modelsResolved = false;

/**
 * Resolves Gemini text/vision models and starts the Kokoro sidecar.
 * Runs AFTER the server is already listening, so the frontend's early
 * /api/status, /api/session/init, /api/tts calls hit a live socket
 * (getting a clean 503 if a model isn't ready yet) instead of
 * ECONNREFUSED because nothing was listening at all.
 */
// Retries text-model resolution with backoff instead of giving up after one
// failed pass — a transient network/DNS blip at boot (see Kokoro/TTS
// ENOTFOUND errors in the same window) used to leave getWorkingModel() stuck
// at null forever, 503ing /api/chat until someone manually restarted.
async function resolveTextModelWithRetry(apiKey, chain, { attempts = 5, baseDelayMs = 2000 } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await resolveTextModel(apiKey, chain);
    } catch (err) {
      lastErr = err;
      if (i < attempts) {
        const delay = baseDelayMs * 2 ** (i - 1);
        console.error(`[Hologram] Text model resolution attempt ${i}/${attempts} failed, retrying in ${delay}ms...`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

async function resolveBackgroundServices() {
  console.log(`[Hologram] Resolving a text model from chain: ${MODEL_CHAIN.join(", ")}`);
  try {
    const { modelId, log } = await resolveTextModelWithRetry(API_KEY, MODEL_CHAIN);
    console.log(`[Hologram] Resolved model: ${modelId}`);
    log.forEach((e) => console.log(`  - ${e.modelId}: ${e.ok ? "OK" : "skip"} (${e.note})`));
  } catch (err) {
    console.error(`[Hologram] ERROR resolving text model after retries: ${err.message}`);
    console.error("[Hologram] /api/chat and /ws/chat will return 503 until a model resolves.");
    // Keep trying quietly in the background so it self-heals once the
    // network/API comes back, instead of staying dead until a restart.
    scheduleTextModelRecovery();
  }

  try {
    const { modelId: visionId, log: visionLog } = await resolveVisionModel(API_KEY, MODEL_CHAIN);
    console.log(
      visionId
        ? `[Hologram] Vision model: ${visionId}`
        : "[Hologram] No vision model found — image requests will be answered with a friendly text-only notice."
    );
    visionLog.forEach((e) => console.log(`  - ${e.modelId}: ${e.ok ? "OK" : "skip"} (${e.note})`));
  } catch (err) {
    console.error(`[Hologram] ERROR resolving vision model: ${err.message}`);
  }

  modelsResolved = true;
  console.log("[Hologram] Model resolution complete.");

  try {
    await startSidecar();
    console.log("[Kokoro] Sidecar reported ready.");
  } catch (err) {
    console.error(`[Kokoro] ERROR starting sidecar: ${err.message || err}`);
    console.error("[Kokoro] TTS via Kokoro will be unavailable; check server/kokoro_server.py and HF_TOKEN.");
  }
}

let recoveryScheduled = false;
function scheduleTextModelRecovery() {
  if (recoveryScheduled) return;
  recoveryScheduled = true;
  const RECHECK_MS = 30000;
  const tryRecover = async () => {
    if (getWorkingModel()) return; // recovered via some other path
    try {
      const { modelId } = await resolveTextModel(API_KEY, MODEL_CHAIN);
      console.log(`[Hologram] Text model recovered: ${modelId}`);
      return; // stop looping
    } catch {
      setTimeout(tryRecover, RECHECK_MS);
    }
  };
  setTimeout(tryRecover, RECHECK_MS);
}

async function start() {
  if (!API_KEY) {
    console.error("\n[Hologram] FATAL: GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.\n");
    process.exit(1);
  }

  server.listen(PORT, () => {
    console.log(`[Hologram] Listening on http://localhost:${PORT}`);
    console.log("[Hologram] Resolving models and starting Kokoro in the background...");
    resolveBackgroundServices();
    pruneOldAnalytics();
    runRetentionSweep();
    setInterval(runRetentionSweep, RETENTION_SWEEP_INTERVAL_MS);
    // Auto-refresh knowledge sources (Feature 15) — checks every 30min,
    // but each source only actually re-fetches once its own refreshMs has
    // elapsed (default 24h, min 15min), so this interval is just the
    // sweep granularity, not the per-source refresh rate.
    runDueRefreshes(API_KEY).catch((err) => console.warn("[knowledgeSource] initial sweep failed:", err.message || err));
    setInterval(() => {
      runDueRefreshes(API_KEY).catch((err) => console.warn("[knowledgeSource] sweep failed:", err.message || err));
    }, KNOWLEDGE_REFRESH_SWEEP_INTERVAL_MS);
  });
}

function shutdown(signal) {
  console.log(`\n[Hologram] Received ${signal}, shutting down...`);
  stopSidecar();
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// ─── Global error visibility ───────────────────────────────────────────────
// Without these, an unhandled rejection (e.g. a dropped Gemini/Kokoro
// promise) can crash the process with no useful trace in the [api] log.
process.on("unhandledRejection", (reason) => {
  console.error("[Hologram] UNHANDLED REJECTION:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[Hologram] UNCAUGHT EXCEPTION:", err);
});

// ─── SPA fallback (production) ────────────────────────────────────────────
// Any GET that isn't /api/* or a real static file (already handled above by
// express.static) falls back to the built index.html, so client-side routes
// like /widget resolve on a hard refresh or direct link instead of 404ing.
if (hasDistBuild) {
  app.get(/^(?!\/api\/).*/, (req, res, next) => {
    if (req.method !== "GET") return next();
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(DIST_INDEX);
  });
}

// Express error-handling middleware — catches anything thrown/passed to
// next(err) in a route so it's logged with a stack trace and the client
// still gets a JSON 500 instead of a hung connection.
app.use((err, req, res, next) => {
  console.error(`[req] ERROR on ${req.method} ${req.originalUrl}:`, err.stack || err);
  if (res.headersSent) return next(err);
  // Structured error code (Feature 18) alongside the human-readable message
  // — lets a client-side integration branch on `code` without string-matching
  // `error`, which is the kind of thing an integrating client (or their own
  // monitoring) will ask for once this stops being a single-operator toy.
  res.status(500).json({ error: "Internal server error.", code: "internal_error" });
});

start();