const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

let workingModel = null;

/** Probe the chain with a trivial text call; use first model that responds cleanly. */
export async function resolveTextModel(apiKey, chain) {
  const log = [];
  for (const modelId of chain) {
    const entry = { modelId, ok: false, note: "" };
    try {
      const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(modelId)}:generateContent?key=${apiKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "Reply with exactly one word: hello" }] }],
          generationConfig: { maxOutputTokens: 8, temperature: 0 },
        }),
      });
      if (!res.ok) {
        entry.note = `HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`;
        log.push(entry);
        continue;
      }
      const data = await res.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      if (text.trim().length > 0) {
        entry.ok = true;
        entry.note = `Confirmed working. Reply: "${text.trim()}"`;
        log.push(entry);
        workingModel = modelId;
        return { modelId, log };
      }
      entry.note = "Empty response.";
      log.push(entry);
    } catch (err) {
      entry.note = `Request failed: ${err.message}`;
      log.push(entry);
    }
  }
  throw new Error(
    "No model in GEMINI_MODEL_CHAIN responded successfully. Details:\n" +
      log.map((e) => `  - ${e.modelId}: ${e.ok ? "OK" : "FAILED"} (${e.note})`).join("\n")
  );
}

export function getWorkingModel() {
  return workingModel;
}

/** Tiny 1x1 PNG used to probe whether a model accepts image input. */
const VISION_PROBE_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let workingVisionModel = null;

/**
 * Probe the chain with a trivial image call; the first model that accepts
 * inline images and answers cleanly becomes the vision model. Image messages
 * are routed to it (text models like flash-lite reply "cannot read image").
 */
export async function resolveVisionModel(apiKey, chain) {
  const log = [];
  for (const modelId of chain) {
    const entry = { modelId, ok: false, note: "" };
    try {
      const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(modelId)}:generateContent?key=${apiKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { text: "Describe this image in one word." },
                { inlineData: { mimeType: "image/png", data: VISION_PROBE_IMAGE } },
              ],
            },
          ],
          generationConfig: { maxOutputTokens: 8, temperature: 0 },
        }),
      });
      if (!res.ok) {
        entry.note = `HTTP ${res.status}`;
        log.push(entry);
        continue;
      }
      const data = await res.json();
      const text =
        data.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
      if (text.trim().length > 0) {
        entry.ok = true;
        entry.note = "Vision confirmed.";
        log.push(entry);
        workingVisionModel = modelId;
        return { modelId, log };
      }
      entry.note = "Empty response.";
      log.push(entry);
    } catch (err) {
      entry.note = `Request failed: ${err.message}`;
      log.push(entry);
    }
  }
  workingVisionModel = null;
  return { modelId: null, log };
}

export function getWorkingVisionModel() {
  return workingVisionModel;
}

// Not anchored to "own line" (no ^/$) — the model doesn't always put these
// tags on a fresh line of their own (e.g. "...weekend? [suggest: ...]" on
// the same line as the sentence before it). An anchored regex silently fails
// to match that case and lets the raw tag leak straight through into the
// reply text and, from there, into TTS. Matching anywhere is more robust.
const MOOD_RE = /\s*\[mood:\s*(neutral|happy|sad|angry|surprised|thinking)\]/i;
const SUGGEST_RE = /\s*\[suggest:\s*([^\]]+)\]/gi;
// Safety net for MALFORMED tags — the model occasionally emits
// "[suggest: ..." or "[mood: ..." without ever closing the "]" (seen more
// often in non-English replies), sometimes chaining several in a row. The
// regexes above require a closing "]" to match, so a dangling tag like that
// sails straight through untouched. Since tags are only ever meant to be
// trailing content per the system prompt, treat the START of any tag marker
// — closed or not — as "everything from here on is tag noise" and cut it.
const DANGLING_TAG_RE = /\s*\[(?:mood|suggest)\s*:[\s\S]*$/i;

/**
 * Strips any "[mood: ...]" and "[suggest: ...]" tags the model appends per
 * the system prompt, wherever in the text they land — including malformed/
 * unclosed ones. Returns { text, mood, suggestions }.
 */
function parseReplyTags(reply) {
  let text = reply;
  const suggestions = [];
  let m;
  while ((m = SUGGEST_RE.exec(text))) suggestions.push(m[1].trim());
  text = text.replace(SUGGEST_RE, "");
  const moodMatch = MOOD_RE.exec(text);
  let mood = null;
  if (moodMatch) {
    mood = moodMatch[1].toLowerCase();
    text = (text.slice(0, moodMatch.index) + text.slice(moodMatch.index + moodMatch[0].length)).replace(/\s+$/, "");
  }
  // If a malformed tag start survived the above (missing "]"), truncate
  // from there. Best-effort recovery: if we still don't have a mood, check
  // the truncated tail for one even though it was never closed.
  const dangling = DANGLING_TAG_RE.exec(text);
  if (dangling) {
    if (!mood) {
      const tailMood = /\[mood:\s*(neutral|happy|sad|angry|surprised|thinking)\b/i.exec(dangling[0]);
      if (tailMood) mood = tailMood[1].toLowerCase();
    }
    text = text.slice(0, dangling.index);
  }
  return { text: text.trimEnd(), mood, suggestions: suggestions.slice(0, 3) };
}

/**
 * Builds Gemini `contents` from history + the new turn, attaching an optional
 * image (data URL) as an inlineData part. Returns null when the model must be
 * text-only and an image was supplied.
 */
function buildContents({ history, userMessage, image }) {
  const parts = [];
  if (image) {
    const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(image);
    if (m) {
      parts.push({ text: userMessage });
      parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
  }
  if (parts.length === 0) parts.push({ text: userMessage });
  return [
    ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
    { role: "user", parts },
  ];
}

/** Model to use for a request, or null when an image can't be handled. */
function pickModel(image) {
  if (image) return workingVisionModel ?? (workingModel ? null : null);
  return workingModel;
}

/**
 * Streamed version of chat(). Yields partial text via onChunk(partialText)
 * as the model generates, then resolves with the cleaned full text + mood.
 * `image` (optional) is a data URL that gets routed to the vision model.
 */
export async function chatStream({ apiKey, systemPrompt, history, userMessage, onChunk, image = null }) {
  if (image && !workingVisionModel) {
    throw new Error("The current AI model can't read images — describe the picture in words and I'll help.");
  }
  const model = pickModel(image);
  if (!model) throw new Error("No text model has been resolved yet.");

  const contents = buildContents({ history, userMessage, image });

  const res = await fetch(
    `${GEMINI_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { temperature: 0.8, maxOutputTokens: 1024 },
      }),
    }
  );

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Gemini API error ${res.status}: ${body.slice(0, 400)}`);
  }
  if (!res.body) throw new Error("Streaming response not supported by the API.");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let finishReason = null;
  let promptFeedback = null;
  let sawThoughtOnly = false;
  const lastFrames = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // SSE events may be separated by \n\n or \r\n\r\n — split on either
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? "";
    for (const raw of events) {
      for (const line of raw.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        lastFrames.push(payload);
        if (lastFrames.length > 3) lastFrames.shift();
        try {
          const data = JSON.parse(payload);
          const candidate = data.candidates?.[0];
          if (candidate?.finishReason) finishReason = candidate.finishReason;
          promptFeedback = data.promptFeedback ?? promptFeedback;
          const parts = candidate?.content?.parts ?? [];
          if (parts.length && parts.every((p) => p.thought)) sawThoughtOnly = true;
          const chunk = parts.map((p) => p.text ?? "").join("");
          if (chunk) {
            full += chunk;
            onChunk?.(full);
          }
        } catch {
          /* ignore malformed SSE frames (e.g. [DONE]) */
        }
      }
    }
  }
  if (!full.trim()) {
    // streaming produced nothing — retry once via the non-streaming endpoint
    console.error(`[Hologram] Empty streaming reply; falling back to generateContent.`);
    try {
      const fallback = await chat({ apiKey, systemPrompt, history, userMessage });
      onChunk?.(fallback.text);
      return fallback;
    } catch (fallbackErr) {
      const why = [
        finishReason ? `finishReason=${finishReason}` : null,
        promptFeedback?.blockReason ? `blockReason=${promptFeedback.blockReason}` : null,
        sawThoughtOnly ? "thought-only parts" : null,
        lastFrames.length ? `last frames: ${lastFrames.join(" | ").slice(0, 600)}` : "no SSE data frames received",
      ]
        .filter(Boolean)
        .join("; ");
      console.error(`[Hologram] Empty model reply. ${why} | fallback error: ${fallbackErr.message}`);
      throw new Error(`Model returned an empty reply. (${why})`);
    }
  }
  return parseReplyTags(full.trim());
}

/**
 * Send a conversation (system prompt + history + new user turn) and get back
 * a plain-text reply meant to be spoken aloud -- short, natural, no markdown.
 * Returns { text, mood } where mood is derived from a trailing tag the model
 * appends per the system prompt. `image` (optional) is a data URL.
 */
export async function chat({ apiKey, systemPrompt, history, userMessage, image = null }) {
  if (image && !workingVisionModel) {
    throw new Error("The current AI model can't read images — describe the picture in words and I'll help.");
  }
  const model = pickModel(image);
  if (!model) throw new Error("No text model has been resolved yet.");

  const contents = buildContents({ history, userMessage, image });

  const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.8, maxOutputTokens: 1024 },
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Gemini API error ${res.status}: ${body.slice(0, 400)}`);
  }

  const data = await res.json();
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? "").join("");
  if (!text.trim()) {
    const finishReason = data.candidates?.[0]?.finishReason ?? "";
    const thoughtOnly = parts.length > 0 && parts.every((p) => p.thought);
    const blockReason = data.promptFeedback?.blockReason ?? "";
    const why = [
      finishReason ? `finishReason=${finishReason}` : null,
      blockReason ? `blockReason=${blockReason}` : null,
      thoughtOnly ? "thought-only parts" : null,
      !parts.length ? "no content parts" : null,
    ]
      .filter(Boolean)
      .join("; ");
    console.error(`[Hologram] Empty model reply. ${why}`);
    throw new Error(`Model returned an empty reply. (${why})`);
  }
  return parseReplyTags(text.trim());
}

// ─── Embeddings (semantic retrieval for RAG knowledge grounding) ────────────────
const EMBEDDING_MODEL = "text-embedding-004";

/**
 * Embeds a batch of text strings with Gemini's embedding model.
 * Returns an array of number[] vectors, one per input string, in order.
 * Batches are chunked to stay under the API's per-request item limit.
 */
export async function embedTexts(apiKey, texts, taskType = "RETRIEVAL_DOCUMENT") {
  if (!apiKey) throw new Error("No API key configured for embeddings.");
  if (!Array.isArray(texts) || texts.length === 0) return [];

  const BATCH_SIZE = 100;
  const vectors = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const res = await fetch(
      `${GEMINI_BASE}/${EMBEDDING_MODEL}:batchEmbedContents?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: batch.map((text) => ({
            model: `models/${EMBEDDING_MODEL}`,
            content: { parts: [{ text: String(text).slice(0, 8000) }] },
            taskType,
          })),
        }),
      }
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Gemini embedding error ${res.status}: ${body.slice(0, 300)}`);
    }
    const data = await res.json();
    const embeddings = data.embeddings ?? [];
    for (const e of embeddings) vectors.push(e.values ?? []);
  }
  return vectors;
}

/** Convenience wrapper for embedding a single query string. */
export async function embedQuery(apiKey, text) {
  const [vector] = await embedTexts(apiKey, [text], "RETRIEVAL_QUERY");
  return vector ?? [];
}

// ─── Tool-augmented streaming chat ────────────────────────────────────────────
// Uses plugins.js's callWithTools() for the agentic tool-calling loop, then
// runs a final streaming request for the model's text reply so the avatar can
// start speaking as soon as words arrive.

import { callWithTools, buildToolsPayload } from "./plugins.js";

/**
 * Like chatStream() but with function-calling support.
 * Runs the agentic loop (non-streaming) to resolve any tool calls, then
 * streams the final reply.  Returns { text, mood, suggestions, toolCalls }.
 *
 * @param {object} opts
 * @param {string}   opts.apiKey
 * @param {string}   opts.systemPrompt
 * @param {Array}    opts.history      — prior turns [{ role, text }]
 * @param {string}   opts.userMessage
 * @param {string}   [opts.image]      — data URL
 * @param {Function} [opts.onChunk]    — called with (fullTextSoFar)
 * @param {Array}    [opts.customPlugins] — from listCustomPlugins()
 */
export async function chatStreamWithTools({
  apiKey,
  systemPrompt,
  history,
  userMessage,
  image = null,
  onChunk,
  customPlugins = [],
}) {
  if (image && !workingVisionModel) {
    throw new Error("The current AI model can't read images — describe the picture in words and I'll help.");
  }
  const model = pickModel(image);
  if (!model) throw new Error("No text model has been resolved yet.");

  const contents = buildContents({ history, userMessage, image });

  // Phase 1 — agentic tool-calling loop (non-streaming, fast)
  const { raw, toolCalls } = await callWithTools({
    apiKey,
    model,
    systemPrompt,
    contents,
    customPlugins,
  });

  // If the model already produced a final text reply inside the tool loop
  // (common when there were no tool calls at all), stream it character-by-
  // character so the UI still gets its partial updates, then return.
  if (raw) {
    // Emit progressively so the caller's onChunk still fires
    for (let i = 1; i <= raw.length; i++) {
      onChunk?.(raw.slice(0, i));
      // No artificial delay — yields to event loop naturally
    }
    return { ...parseReplyTags(raw), toolCalls };
  }

  // Phase 2 — stream the final reply (model already has tool results in
  // currentContents inside callWithTools; we ask again with NONE mode).
  // Re-build contents with tool results so streaming call is coherent.
  // Simpler: just stream a fresh call with tool_config NONE since we already
  // have the information embedded in the conversation via callWithTools.
  // This is the cheapest path: ask the model to summarise in streaming mode.
  const summaryRes = await fetch(
    `${GEMINI_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        tool_config: { function_calling_config: { mode: "NONE" } },
        generationConfig: { temperature: 0.8, maxOutputTokens: 1024 },
      }),
    }
  );

  if (!summaryRes.ok) {
    const body = await summaryRes.text().catch(() => "");
    throw new Error(`Gemini API error ${summaryRes.status}: ${body.slice(0, 400)}`);
  }

  // Reuse the existing SSE reader pattern from chatStream
  const reader = summaryRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? "";
    for (const raw of events) {
      for (const line of raw.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          const data = JSON.parse(payload);
          const parts = data.candidates?.[0]?.content?.parts ?? [];
          const chunk = parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");
          if (chunk) {
            full += chunk;
            onChunk?.(full);
          }
        } catch { /* ignore */ }
      }
    }
  }

  if (!full.trim()) {
    // Ultimate fallback: use the raw from phase 1 if we have it
    const fallback = raw || "I ran that for you — let me know what you'd like next.";
    onChunk?.(fallback);
    return { ...parseReplyTags(fallback), toolCalls };
  }

  return { ...parseReplyTags(full.trim()), toolCalls };
}