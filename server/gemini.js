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

const MOOD_RE = /\n?\[mood:\s*(neutral|happy|sad|angry|surprised|thinking)\]\s*$/i;
const SUGGEST_RE = /^\[suggest:\s*([^\]]+)\]\s*$/gm;

/**
 * Strips the trailing "[mood: ...]" tag and any "[suggest: ...]" lines the
 * model appends per the system prompt. Returns { text, mood, suggestions }.
 */
function parseReplyTags(reply) {
  let text = reply;
  const suggestions = [];
  let m;
  while ((m = SUGGEST_RE.exec(text))) suggestions.push(m[1].trim());
  text = text.replace(/^\s*\[suggest:[^\]]+\]\s*$/gm, "");
  const moodMatch = MOOD_RE.exec(text);
  if (moodMatch) text = text.slice(0, moodMatch.index).replace(/\s+$/, "");
  return { text, mood: moodMatch ? moodMatch[1].toLowerCase() : null, suggestions: suggestions.slice(0, 3) };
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
