import type { Emotion } from "../types";

const SAD_RE = /sorry|unfortunately|sad|afsos|dukh|regret|apologiz|i can'?t|not able|😢|😞/i;
const ANGRY_RE = /frustrat|annoy|angry|ridiculous|unacceptable|furious|mad at|ghussa|😠|😡/i;
const HAPPY_RE = /great|awesome|zabardast|khushi|amazing|love it|glad|wonderful|fantastic|😊|😁/i;
const EXCITED_RE = /!{1,3}(?!.*!{4,})|excited|can'?t wait|so (cool|fun|good)|yay|woohoo|let'?s go|😄|🎉/i;
const SURPRISED_RE = /wow|whoa|really\?|surpris|incredible|unbelievable|no way/i;
const CONFUSED_RE = /confus|not sure|unclear|don'?t (know|understand)|hmm+\b|what do you mean/i;
const THINKING_RE = /\b(how|why|what|when|where|which|who|maybe|perhaps|let me think)\b/i;

/**
 * Lightweight text-to-mood heuristic used when the server doesn't return an
 * explicit mood (old server, greeting, etc.). Kept intentionally cheap —
 * this runs per sentence chunk while the reply is still streaming, so it
 * can't afford anything heavier than regex scoring.
 *
 * Checks are ordered most-specific-first: excited/angry are stronger,
 * narrower signals than the generic happy/thinking catch-alls, so they're
 * tested first to avoid a sentence like "I'm so excited, let's go!" being
 * flattened to plain "happy".
 */
export function detectMood(text: string): Emotion {
  if (ANGRY_RE.test(text)) return "angry";
  if (SAD_RE.test(text)) return "sad";
  if (EXCITED_RE.test(text)) return "excited";
  if (SURPRISED_RE.test(text)) return "surprised";
  if (CONFUSED_RE.test(text)) return "confused";
  if (HAPPY_RE.test(text)) return "happy";
  if (THINKING_RE.test(text)) return "thinking";
  return "neutral";
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

/**
 * Cheap 0..1 intensity heuristic paired with detectMood() above, so an
 * emotion can be *blended in* by degree (subtle vs full) instead of
 * always snapping to its full expression. Same cost constraint as
 * detectMood: regex-only, runs per streamed sentence chunk.
 */
export function detectIntensity(text: string): number {
  let score = 0.45;
  const exclaims = (text.match(/!/g) ?? []).length;
  score += Math.min(0.3, exclaims * 0.12);
  const emojis = (text.match(EMOJI_RE) ?? []).length;
  score += Math.min(0.2, emojis * 0.1);
  if (/\b[A-Z]{3,}\b/.test(text)) score += 0.15; // an emphasized/shouted word
  if (/([a-zA-Z])\1{2,}/.test(text)) score += 0.1; // elongated letters, e.g. "soooo"
  if (/\?{2,}/.test(text)) score += 0.1;
  return Math.max(0.25, Math.min(1, score));
}

/** Convenience wrapper returning both in one call for the common case. */
export function detectMoodWithIntensity(text: string): { emotion: Emotion; intensity: number } {
  return { emotion: detectMood(text), intensity: detectIntensity(text) };
}
