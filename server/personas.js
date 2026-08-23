/**
 * server/personas.js — No-Code Persona Builder (Feature 11)
 *
 * Lets an operator build a custom persona from a structured form instead of
 * hand-writing a raw system prompt: name/role, tone, a set of behavior
 * rules, boundaries (things to avoid), an opening line, and an optional
 * vertical to inherit scope/compliance rules from. compilePersonaPrompt()
 * turns that structured spec into the same kind of system-prompt string the
 * built-in PERSONAS[...] constants in index.js already are, so it slots
 * into the existing pipeline with zero changes to the chat path's shape —
 * a custom persona is just another string source, same as `customPrompt`.
 *
 * Architecture
 * ────────────
 * • Persisted to server/data/personas/<id>.json, same read/write pattern as
 *   plugins.js / experiments.js / webhooks.js.
 * • id is a slug derived from name if not supplied, so the builder UI never
 *   needs to ask a non-technical user to invent one.
 * • A persona can reference a `vertical` id (see verticals.js) purely as a
 *   label/starting point in the UI; the actual vertical prompt layering
 *   still happens the normal way via the `vertical` field on /api/chat, so
 *   nothing here needs to know about verticals.js internals.
 *
 * Usage in the chat path
 * ──────────────────────
 *   const custom = getCustomPersona(personaBuilderId);
 *   const systemPrompt = custom ? compilePersonaPrompt(custom) : PERSONAS[persona] ?? PERSONAS.companion;
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PERSONA_DIR = path.join(__dirname, "data", "personas");

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const TONE_PRESETS = ["warm", "professional", "playful", "direct", "gentle", "energetic", "calm", "witty"];

function slugify(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 48) || `persona-${Date.now().toString(36)}`;
}

// ─── Validation ───────────────────────────────────────────────────────────────

export function validatePersonaSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object") return ["spec must be an object"];
  if (!spec.name || typeof spec.name !== "string" || spec.name.trim().length < 2)
    errors.push("name must be at least 2 characters");
  if (spec.id !== undefined && spec.id !== "" && !ID_RE.test(spec.id))
    errors.push("id must be 1-64 chars [a-zA-Z0-9_-] if provided");
  if (spec.rules !== undefined && !Array.isArray(spec.rules)) errors.push("rules must be an array of strings if provided");
  if (spec.boundaries !== undefined && !Array.isArray(spec.boundaries)) errors.push("boundaries must be an array of strings if provided");
  if (spec.tone !== undefined && typeof spec.tone !== "string") errors.push("tone must be a string if provided");
  return errors;
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function ensureDir() {
  fs.mkdirSync(PERSONA_DIR, { recursive: true });
}

function personaPath(id) {
  return path.join(PERSONA_DIR, `${id}.json`);
}

export function listCustomPersonas() {
  ensureDir();
  try {
    return fs
      .readdirSync(PERSONA_DIR)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        try { return [JSON.parse(fs.readFileSync(path.join(PERSONA_DIR, f), "utf-8"))]; }
        catch { return []; }
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function getCustomPersona(id) {
  if (!id || !ID_RE.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(personaPath(id), "utf-8")); }
  catch { return null; }
}

/** Create or overwrite a custom persona. Generates a slug id from `name` if none given. */
export function saveCustomPersona(spec) {
  ensureDir();
  const id = spec.id && ID_RE.test(spec.id) ? spec.id : slugify(spec.name);
  const existing = getCustomPersona(id);
  const record = {
    id,
    name: spec.name.trim(),
    role: typeof spec.role === "string" ? spec.role.trim() : "",
    tone: typeof spec.tone === "string" ? spec.tone.trim() : "warm",
    rules: Array.isArray(spec.rules) ? spec.rules.filter((r) => typeof r === "string" && r.trim()).slice(0, 20) : [],
    boundaries: Array.isArray(spec.boundaries) ? spec.boundaries.filter((b) => typeof b === "string" && b.trim()).slice(0, 20) : [],
    openingLine: typeof spec.openingLine === "string" ? spec.openingLine.trim() : "",
    vertical: typeof spec.vertical === "string" ? spec.vertical : "none",
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  fs.writeFileSync(personaPath(id), JSON.stringify(record, null, 2));
  return record;
}

export function deleteCustomPersona(id) {
  const p = personaPath(id);
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
}

// ─── Compilation ──────────────────────────────────────────────────────────────

/**
 * Turns a structured persona spec into a system-prompt string in the same
 * voice/shape as the hand-written PERSONAS[...] constants in index.js, so
 * it drops straight into the existing chat pipeline.
 */
export function compilePersonaPrompt(spec) {
  if (!spec) return "";
  const roleLine = spec.role
    ? `You are ${spec.name}, ${spec.role}, appearing as a 3D hologram avatar talking face-to-face with the user.`
    : `You are ${spec.name}, a conversational persona appearing as a 3D hologram avatar talking face-to-face with the user.`;

  const toneLine = spec.tone ? `Your tone is ${spec.tone}.` : "";

  const rulesBlock = spec.rules?.length
    ? `\nBehavior rules:\n${spec.rules.map((r) => `- ${r}`).join("\n")}`
    : "";

  const boundariesBlock = spec.boundaries?.length
    ? `\nThings you never do:\n${spec.boundaries.map((b) => `- ${b}`).join("\n")}`
    : "";

  const openingBlock = spec.openingLine
    ? `\nIf this is the start of a new conversation, open in the spirit of: "${spec.openingLine}" (adapt naturally, don't recite it verbatim every time).`
    : "";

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
  Each tag must be complete on its own line and closed with "]" before you
  start the next one or finish your reply — never leave a tag open, and
  never write more than one mood tag. Never mention the tags in the spoken text.`;

  return [roleLine, toneLine, SHARED_RULES, rulesBlock, boundariesBlock, openingBlock]
    .filter(Boolean)
    .join("\n");
}

export const TONE_PRESET_LIST = TONE_PRESETS;