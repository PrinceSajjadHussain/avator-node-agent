import type { Emotion } from "../types";

const SAD_RE = /sorry|unfortunately|sad|afsos|dukh|regret|apologiz|i can'?t|not able|😢|😞/i;
const HAPPY_RE = /!|great|awesome|zabardast|khushi|amazing|excited|love it|thank|glad|wonderful|fantastic|😄|😊|😁/i;
const SURPRISED_RE = /wow|whoa|really|surpris|incredible|unbelievable/i;
const THINKING_RE = /\b(how|why|what|when|where|which|who|maybe|perhaps|let me think)\b/i;

/**
 * Lightweight text-to-mood heuristic used when the server doesn't return an
 * explicit mood (old server, greeting, etc.). Kept intentionally cheap.
 */
export function detectMood(text: string): Emotion {
  if (SAD_RE.test(text)) return "sad";
  if (HAPPY_RE.test(text)) return "happy";
  if (SURPRISED_RE.test(text)) return "surprised";
  if (THINKING_RE.test(text)) return "thinking";
  return "neutral";
}
