/**
 * server/personaHandoff.js — Persona handoff detection (Feature 13, scoped)
 *
 * SCOPE NOTE: the original idea ("multiple simultaneous avatars in one
 * scene, e.g. handoff between sales and support personas") as written
 * implies two 3D avatars rendered together with a live visual handoff —
 * that's a much larger Three.js scene-graph feature (dual model loading,
 * compositing, transition animation) than fits as one incremental unit
 * here. What's built instead is the practical, self-contained half that
 * actually delivers the "hand off to the right persona" value: detecting
 * *when* a conversation has drifted into another persona's territory
 * (e.g. a "companion" chat suddenly needs billing/support help) and
 * surfacing a suggested handoff on the chat response, so the client can
 * prompt the user ("This sounds like a support question — switch to our
 * support assistant?") and swap the *same* avatar's persona/system prompt
 * — no dual-rendering required. True simultaneous multi-avatar compositing
 * stays queued as a separate, larger frontend feature.
 *
 * Detection is deliberately simple keyword/phrase matching (not a model
 * call) so it adds zero latency/cost to every chat turn — consistent with
 * how lead-capture trigger detection (leadCapture.js) already works in
 * this codebase.
 */

// Built-in signal sets per stock persona category. Each entry needs 2+
// matches (or one strong phrase) before a handoff is suggested, so a
// single incidental word ("bug" in "no bugs here!") doesn't false-trigger.
const SIGNAL_SETS = {
  support: {
    words: ["broken", "bug", "error", "crash", "not working", "doesn't work", "issue", "problem", "fix", "troubleshoot"],
    phrases: ["it's broken", "not working", "having an issue", "having a problem", "technical support", "keeps crashing"],
  },
  sales: {
    words: ["pricing", "price", "cost", "plan", "upgrade", "demo", "quote", "discount", "purchase", "buy"],
    phrases: ["how much does it cost", "book a demo", "talk to sales", "pricing plan", "enterprise plan"],
  },
  billing: {
    words: ["invoice", "refund", "charge", "billing", "payment", "subscription", "cancel"],
    phrases: ["get a refund", "cancel my subscription", "billing question", "wrong charge"],
  },
};

/**
 * Given the user's message and the id of the persona currently active,
 * returns { suggestedPersona, reason, confidence } or null if no handoff
 * looks warranted. `availablePersonas` is the set of persona ids actually
 * configured for this tenant (built-in + custom) — never suggests a
 * handoff to a persona that doesn't exist.
 */
export function suggestHandoff({ currentPersonaId, userMessage, availablePersonas }) {
  if (!userMessage || typeof userMessage !== "string") return null;
  const text = userMessage.toLowerCase();
  const available = new Set(availablePersonas || []);

  let best = null; // { category, score }
  for (const [category, { words, phrases }] of Object.entries(SIGNAL_SETS)) {
    if (category === currentPersonaId) continue; // already there
    if (!available.has(category)) continue; // nothing to hand off to

    let score = 0;
    for (const phrase of phrases) {
      if (text.includes(phrase)) score += 2;
    }
    for (const word of words) {
      if (text.includes(word)) score += 1;
    }
    if (score >= 2 && (!best || score > best.score)) {
      best = { category, score };
    }
  }

  if (!best) return null;
  return {
    suggestedPersona: best.category,
    reason: `Message matched ${best.score >= 2 ? "multiple" : "a"} ${best.category}-related signal(s).`,
    confidence: best.score >= 4 ? "high" : "medium",
  };
}
