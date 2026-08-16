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

/**
 * Send a conversation (system prompt + history + new user turn) and get back
 * a plain-text reply meant to be spoken aloud -- short, natural, no markdown.
 */
export async function chat({ apiKey, systemPrompt, history, userMessage }) {
  if (!workingModel) throw new Error("No text model has been resolved yet.");

  const contents = [
    ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
    { role: "user", parts: [{ text: userMessage }] },
  ];

  const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(workingModel)}:generateContent?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.8, maxOutputTokens: 220 },
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Gemini API error ${res.status}: ${body.slice(0, 400)}`);
  }

  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text.trim()) throw new Error("Model returned an empty reply.");
  return text.trim();
}
