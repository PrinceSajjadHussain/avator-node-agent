import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chat } from "./gemini.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MEMORY_DIR = path.join(__dirname, "data", "memory");

/** How many user turns between automatic re-summarizations of a session. */
const SUMMARIZE_EVERY_N_TURNS = 6;
/** Hard cap on stored facts per device, oldest/least-durable dropped first by the model itself during merge. */
const MAX_FACTS = 40;

const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function memoryPath(deviceId) {
  return path.join(MEMORY_DIR, `${deviceId}.json`);
}

function ensureDir() {
  fs.mkdirSync(MEMORY_DIR, { recursive: true });
}

/** Loads the persisted fact list for a device. Returns [] if none/invalid. */
export function loadMemory(deviceId) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return [];
  try {
    const raw = fs.readFileSync(memoryPath(deviceId), "utf-8");
    const data = JSON.parse(raw);
    return Array.isArray(data?.facts) ? data.facts.filter((f) => typeof f === "string" && f.trim()) : [];
  } catch {
    return [];
  }
}

/** Overwrites the persisted fact list for a device. */
export function saveMemory(deviceId, facts) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return;
  ensureDir();
  const trimmed = facts.filter((f) => typeof f === "string" && f.trim()).slice(0, MAX_FACTS);
  try {
    fs.writeFileSync(memoryPath(deviceId), JSON.stringify({ facts: trimmed, updatedAt: Date.now() }, null, 2));
  } catch (err) {
    console.error("[memory] failed to save:", err.message || err);
  }
}

export function clearMemory(deviceId) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return;
  try {
    fs.unlinkSync(memoryPath(deviceId));
  } catch {
    /* already absent */
  }
}

/** Renders stored facts as a compact block to fold into the system prompt. Empty string if nothing stored. */
export function renderMemoryBlock(facts) {
  if (!facts.length) return "";
  return `\n\nWhat you remember about this user from earlier conversations (use naturally, don't recite it as a list):\n${facts.map((f) => `- ${f}`).join("\n")}`;
}

const EXTRACT_PROMPT = `You maintain a short-term-memory-style fact sheet about a user, built from their conversation with an AI companion.
You will be given the user's EXISTING remembered facts (may be empty) and a RECENT conversation excerpt.
Return an updated fact list as JSON: {"facts": ["fact one", "fact two", ...]}.
Rules:
- Keep only durable, reusable facts (name, preferences, ongoing projects, relationships, goals) — not one-off remarks, small talk, or anything time-sensitive ("today I feel tired").
- Merge new facts with existing ones; update a fact if the new conversation contradicts or refines it; drop facts that are no longer true.
- Never store health details, sexual orientation, religion, political views, or other sensitive personal attributes.
- Keep each fact to one short sentence. Keep the list under ${MAX_FACTS} facts, most important first.
- Return ONLY the JSON object, nothing else.`;

/**
 * Calls the model to merge recent conversation turns into the existing
 * fact list, then persists the result. Fire-and-forget from the caller's
 * perspective — failures are logged, never thrown, so a summarization
 * hiccup can't break the chat turn that triggered it.
 */
export async function summarizeAndMergeMemory({ apiKey, deviceId, existingFacts, recentTurns }) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return;
  try {
    const transcript = recentTurns
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
      .join("\n");
    const userMessage = `EXISTING FACTS:\n${existingFacts.length ? existingFacts.map((f) => `- ${f}`).join("\n") : "(none yet)"}\n\nRECENT CONVERSATION:\n${transcript}`;
    const { text } = await chat({ apiKey, systemPrompt: EXTRACT_PROMPT, history: [], userMessage });
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;
    const parsed = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(parsed.facts)) return;
    saveMemory(deviceId, parsed.facts);
  } catch (err) {
    console.error("[memory] summarization failed:", err.message || err);
  }
}

/** Tracks how many user turns each session has accumulated since its last summarization pass. */
const turnCounters = new Map();

/** Called once per user turn; returns true if this turn should trigger a re-summarization. */
export function shouldSummarize(sessionId) {
  const n = (turnCounters.get(sessionId) ?? 0) + 1;
  turnCounters.set(sessionId, n);
  if (n >= SUMMARIZE_EVERY_N_TURNS) {
    turnCounters.set(sessionId, 0);
    return true;
  }
  return false;
}

export function resetTurnCounter(sessionId) {
  turnCounters.delete(sessionId);
}
