import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import dotenv from "dotenv";

import { resolveTextModel, getWorkingModel, chatStream, resolveVisionModel, getWorkingVisionModel } from "./gemini.js";
import { handleTts, handleKokoroTts } from "./tts.js";
import { startSidecar, stopSidecar, isHealthy as kokoroHealthy, getLastError as kokoroError } from "./kokoro.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL_CHAIN = (process.env.GEMINI_MODEL_CHAIN || "gemini-3.5-flash-lite,gemini-2.5-flash,gemini-3.1-flash-lite")
  .split(",").map((s) => s.trim()).filter(Boolean);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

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

app.post("/api/chat", async (req, res) => {
  const { sessionId, message, persona, customPrompt, image } = req.body || {};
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
  const systemPrompt = (typeof customPrompt === "string" && customPrompt.trim())
    ? customPrompt.trim()
    : (PERSONAS[persona] ?? PERSONAS.companion);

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

    res.write(`data: ${JSON.stringify({ done: true, text, mood, suggestions })}\n\n`);
    res.end();
  } catch (err) {
    res.write(`data: ${JSON.stringify({ error: err.message || "Unknown error during model call." })}\n\n`);
    res.end();
  }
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

    const { sessionId, message, persona, customPrompt, image } = data;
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
    const systemPrompt = (typeof customPrompt === "string" && customPrompt.trim())
      ? customPrompt.trim()
      : (PERSONAS[persona] ?? PERSONAS.companion);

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
        ws.send(JSON.stringify({ type: "done", text, mood, suggestions }));
      }
    } catch (err) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "error", message: err.message || "Unknown error during model call." }));
      }
    }
  });
});

// ─── Start ───────────────────────────────────────────────────────────────────

async function start() {
  if (!API_KEY) {
    console.error("\n[Hologram] FATAL: GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.\n");
    process.exit(1);
  }

  console.log(`[Hologram] Resolving a text model from chain: ${MODEL_CHAIN.join(", ")}`);
  try {
    const { modelId, log } = await resolveTextModel(API_KEY, MODEL_CHAIN);
    console.log(`[Hologram] Resolved model: ${modelId}`);
    log.forEach((e) => console.log(`  - ${e.modelId}: ${e.ok ? "OK" : "skip"} (${e.note})`));
  } catch (err) {
    console.error(`\n[Hologram] FATAL: ${err.message}\n`);
    process.exit(1);
  }

  const { modelId: visionId, log: visionLog } = await resolveVisionModel(API_KEY, MODEL_CHAIN);
  console.log(
    visionId
      ? `[Hologram] Vision model: ${visionId}`
      : "[Hologram] No vision model found — image requests will be answered with a friendly text-only notice."
  );
  visionLog.forEach((e) => console.log(`  - ${e.modelId}: ${e.ok ? "OK" : "skip"} (${e.note})`));

  startSidecar().catch(() => {});

  server.listen(PORT, () => console.log(`[Hologram] Listening on http://localhost:${PORT}`));
}

function shutdown(signal) {
  console.log(`\n[Hologram] Received ${signal}, shutting down...`);
  stopSidecar();
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start();
