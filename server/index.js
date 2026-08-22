import express from "express";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import dotenv from "dotenv";

import { resolveTextModel, getWorkingModel, chatStream, resolveVisionModel, getWorkingVisionModel } from "./gemini.js";
import { handleTts, handleKokoroTts } from "./tts.js";
import { startSidecar, stopSidecar, isHealthy as kokoroHealthy, getLastError as kokoroError } from "./kokoro.js";
import { loadMemory, renderMemoryBlock, summarizeAndMergeMemory, shouldSummarize, resetTurnCounter, clearMemory } from "./memory.js";
import { addDocument, listDocuments, removeDocument, clearKnowledge, retrieveContext, renderKnowledgeBlock } from "./knowledge.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL_CHAIN = (process.env.GEMINI_MODEL_CHAIN || "gemini-3.5-flash-lite,gemini-2.5-flash,gemini-3.1-flash-lite")
  .split(",").map((s) => s.trim()).filter(Boolean);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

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
  app.use(express.static(DIST_DIR));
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
  const facts = loadMemory(req.params.deviceId);
  res.json({ facts });
});

app.delete("/api/memory/:deviceId", (req, res) => {
  clearMemory(req.params.deviceId);
  res.json({ ok: true });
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
    const doc = await addDocument(deviceId, source, text, API_KEY);
    res.json({ ok: true, document: doc });
  } catch (err) {
    res.status(400).json({ error: err.message || "Failed to add document." });
  }
});

app.get("/api/knowledge/:deviceId", (req, res) => {
  res.json({ documents: listDocuments(req.params.deviceId) });
});

app.delete("/api/knowledge/:deviceId/:docId", (req, res) => {
  const removed = removeDocument(req.params.deviceId, req.params.docId);
  res.json({ ok: removed });
});

app.delete("/api/knowledge/:deviceId", (req, res) => {
  clearKnowledge(req.params.deviceId);
  res.json({ ok: true });
});

app.post("/api/chat", async (req, res) => {
  const { sessionId, message, persona, customPrompt, image, deviceId } = req.body || {};
  if (!sessionId || !message) return res.status(400).json({ error: "sessionId and message are required" });
  if (!getWorkingModel()) return res.status(503).json({ error: "No text model is available." });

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
  const memoryFacts = loadMemory(deviceId);
  const knowledgeContext = deviceId ? await retrieveContext(deviceId, message, API_KEY) : null;
  const systemPrompt = ((typeof customPrompt === "string" && customPrompt.trim())
    ? customPrompt.trim()
    : (PERSONAS[persona] ?? PERSONAS.companion)) + renderMemoryBlock(memoryFacts) + renderKnowledgeBlock(knowledgeContext);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  try {
    const { text, mood, suggestions } = await chatStream({
      apiKey: API_KEY,
      systemPrompt,
      history: session.history.slice(-16),
      userMessage: message,
      image: imageDataUrl,
      onChunk: (partial) => {
        res.write(`data: ${JSON.stringify({ text: partial })}\n\n`);
      },
    });

    session.history.push({ role: "user", text: message });
    session.history.push({ role: "model", text });

    res.write(`data: ${JSON.stringify({ done: true, text, mood, suggestions, sources: knowledgeContext?.sources || [] })}\n\n`);
    res.end();

    // Periodic long-term memory update — fire-and-forget so it never
    // delays or can fail the response already sent above.
    if (deviceId && shouldSummarize(sessionId)) {
      void summarizeAndMergeMemory({
        apiKey: API_KEY,
        deviceId,
        existingFacts: memoryFacts,
        recentTurns: session.history.slice(-16),
      });
    }
  } catch (err) {
    res.write(`data: ${JSON.stringify({ error: err.message || "Unknown error during model call." })}\n\n`);
    res.end();
  }
});

// ─── Embeddable widget (public/embed.js + /widget route) ─────────────────
// Lightweight key gate: set AERA_EMBED_KEYS (comma-separated) to restrict
// which data-aera-key values the loader accepts. Left unset, any key works
// — fine for a single-tenant deploy; the multi-tenant/billing version of
// this check belongs to the enterprise features on the roadmap.
const ALLOWED_EMBED_KEYS = (process.env.AERA_EMBED_KEYS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);

app.get("/api/embed/validate/:key", (req, res) => {
  const valid = ALLOWED_EMBED_KEYS.length === 0 || ALLOWED_EMBED_KEYS.includes(req.params.key);
  res.json({ valid });
});

// ─── WebSocket server for real-time chat ─────────────────────────────────────

const server = http.createServer(app);

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/ws/chat") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  } else {
    socket.destroy();
  }
});

wss.on("connection", (ws) => {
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

    const { sessionId, message, persona, customPrompt, image, deviceId } = data;
    if (!sessionId || !message) {
      ws.send(JSON.stringify({ type: "error", message: "sessionId and message are required" }));
      return;
    }
    if (!getWorkingModel()) {
      ws.send(JSON.stringify({ type: "error", message: "No text model is available." }));
      return;
    }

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
    const memoryFacts = loadMemory(deviceId);
    const knowledgeContext = deviceId ? await retrieveContext(deviceId, message, API_KEY) : null;
    const systemPrompt = ((typeof customPrompt === "string" && customPrompt.trim())
      ? customPrompt.trim()
      : (PERSONAS[persona] ?? PERSONAS.companion)) + renderMemoryBlock(memoryFacts) + renderKnowledgeBlock(knowledgeContext);

    try {
      const { text, mood, suggestions } = await chatStream({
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

      session.history.push({ role: "user", text: message });
      session.history.push({ role: "model", text });

      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "done", text, mood, suggestions, sources: knowledgeContext?.sources || [] }));
      }

      if (deviceId && shouldSummarize(sessionId)) {
        void summarizeAndMergeMemory({
          apiKey: API_KEY,
          deviceId,
          existingFacts: memoryFacts,
          recentTurns: session.history.slice(-16),
        });
      }
    } catch (err) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "error", message: err.message || "Unknown error during model call." }));
      }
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
async function resolveBackgroundServices() {
  console.log(`[Hologram] Resolving a text model from chain: ${MODEL_CHAIN.join(", ")}`);
  try {
    const { modelId, log } = await resolveTextModel(API_KEY, MODEL_CHAIN);
    console.log(`[Hologram] Resolved model: ${modelId}`);
    log.forEach((e) => console.log(`  - ${e.modelId}: ${e.ok ? "OK" : "skip"} (${e.note})`));
  } catch (err) {
    console.error(`[Hologram] ERROR resolving text model: ${err.message}`);
    console.error("[Hologram] /api/chat and /ws/chat will return 503 until a model resolves.");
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

async function start() {
  if (!API_KEY) {
    console.error("\n[Hologram] FATAL: GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.\n");
    process.exit(1);
  }

  server.listen(PORT, () => {
    console.log(`[Hologram] Listening on http://localhost:${PORT}`);
    console.log("[Hologram] Resolving models and starting Kokoro in the background...");
    resolveBackgroundServices();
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
    res.sendFile(DIST_INDEX);
  });
}

// Express error-handling middleware — catches anything thrown/passed to
// next(err) in a route so it's logged with a stack trace and the client
// still gets a JSON 500 instead of a hung connection.
app.use((err, req, res, next) => {
  console.error(`[req] ERROR on ${req.method} ${req.originalUrl}:`, err.stack || err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "Internal server error." });
});

start();
