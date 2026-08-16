import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

import { resolveTextModel, getWorkingModel, chat } from "./gemini.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL_CHAIN = (process.env.GEMINI_MODEL_CHAIN || "gemini-3.5-flash-lite,gemini-2.5-flash,gemini-3.1-flash-lite")
  .split(",").map((s) => s.trim()).filter(Boolean);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

const SYSTEM_PROMPT = `You are a warm, present conversational companion appearing as a 3D hologram avatar talking face-to-face with the user.
Speak naturally, like real speech, not like a chat assistant:
- Keep replies SHORT: 1-3 sentences, unless the user clearly wants depth.
- No markdown, no bullet points, no asterisks, no headers -- this is spoken aloud.
- No emoji.
- Use contractions and natural rhythm ("I'd", "that's", "let's").
- You can ask a brief follow-up question sometimes, but don't interrogate -- this is a conversation, not an interview.
- If you don't know something current, say so plainly rather than guessing.`;

const sessions = new Map();
function getSession(id) {
  if (!sessions.has(id)) sessions.set(id, { history: [] });
  return sessions.get(id);
}

app.get("/api/status", (req, res) => {
  res.json({ ready: Boolean(getWorkingModel()), model: getWorkingModel() });
});

app.post("/api/session/reset", (req, res) => {
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ error: "sessionId required" });
  sessions.set(sessionId, { history: [] });
  res.json({ ok: true });
});

app.post("/api/chat", async (req, res) => {
  const { sessionId, message } = req.body || {};
  if (!sessionId || !message) return res.status(400).json({ error: "sessionId and message are required" });
  if (!getWorkingModel()) return res.status(503).json({ error: "No text model is available." });

  const session = getSession(sessionId);

  try {
    const reply = await chat({
      apiKey: API_KEY,
      systemPrompt: SYSTEM_PROMPT,
      history: session.history.slice(-16), // keep recent context bounded
      userMessage: message,
    });

    session.history.push({ role: "user", text: message });
    session.history.push({ role: "model", text: reply });

    res.json({ reply });
  } catch (err) {
    res.status(502).json({ error: err.message || "Unknown error during model call." });
  }
});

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

  app.listen(PORT, () => console.log(`[Hologram] Listening on http://localhost:${PORT}`));
}

start();
