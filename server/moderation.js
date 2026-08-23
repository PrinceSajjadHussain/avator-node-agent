// Lightweight, dependency-free moderation + PII redaction.
// Deliberately pattern/keyword based (no external moderation API call) so it
// works offline and adds zero latency/cost to every turn — good enough to
// catch obvious abuse and common PII shapes before they reach storage/logs.

/** Categories of unsafe input/output we flag (not necessarily block). */
const UNSAFE_PATTERNS = [
  { category: "self_harm", re: /\b(kill myself|suicid\w*|self[- ]harm|cutting myself|want to die)\b/i },
  { category: "violence", re: /\b(how (to|do i) (make|build) a (bomb|weapon|gun)|mass shooting)\b/i },
  { category: "csam", re: /\b(child (porn|sexual)|underage (sex|nude))\b/i },
  { category: "hate", re: /\b(kill all \w+|\w+ people are subhuman)\b/i },
];

/** PII patterns: [name, regex, redaction placeholder]. Order matters —
 *  more specific patterns (email, card) run before looser ones. */
const PII_PATTERNS = [
  { name: "email", re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, placeholder: "[redacted-email]" },
  { name: "credit_card", re: /\b(?:\d[ -]?){13,16}\b/g, placeholder: "[redacted-card]" },
  { name: "ssn", re: /\b\d{3}-\d{2}-\d{4}\b/g, placeholder: "[redacted-ssn]" },
  { name: "phone", re: /\b(?:\+?\d{1,3}[ -]?)?\(?\d{3}\)?[ -]?\d{3}[ -]?\d{4}\b/g, placeholder: "[redacted-phone]" },
];

/**
 * Scan text for unsafe categories. Returns { flagged, categories } — this
 * never throws and never blocks the caller; it's for logging/escalation,
 * not a hard content filter (the model's own system prompt + safety layers
 * remain the primary defense).
 */
export function moderateText(text) {
  if (!text || typeof text !== "string") return { flagged: false, categories: [] };
  const categories = [];
  for (const { category, re } of UNSAFE_PATTERNS) {
    if (re.test(text)) categories.push(category);
  }
  return { flagged: categories.length > 0, categories };
}

/**
 * Redact common PII shapes (email, card, SSN, phone) from a string.
 * Returns { text: redactedText, found: string[] } so callers can log which
 * categories were present without storing the raw values.
 */
export function redactPII(text) {
  if (!text || typeof text !== "string") return { text, found: [] };
  let result = text;
  const found = [];
  for (const { name, re, placeholder } of PII_PATTERNS) {
    if (re.test(result)) {
      found.push(name);
      result = result.replace(re, placeholder);
    }
    re.lastIndex = 0; // reset global regex state between calls
  }
  return { text: result, found };
}

/**
 * Convenience helper for the chat handlers: moderates + redacts a turn's
 * user/model text before it's stored or logged. Never throws.
 */
export function screenTurn({ userText, modelText }) {
  try {
    const userMod = moderateText(userText);
    const modelMod = moderateText(modelText);
    const userRedacted = redactPII(userText);
    const modelRedacted = redactPII(modelText);
    return {
      flagged: userMod.flagged || modelMod.flagged,
      flaggedCategories: [...new Set([...userMod.categories, ...modelMod.categories])],
      piiFound: [...new Set([...userRedacted.found, ...modelRedacted.found])],
      storedUserText: userRedacted.text,
      storedModelText: modelRedacted.text,
    };
  } catch {
    return {
      flagged: false,
      flaggedCategories: [],
      piiFound: [],
      storedUserText: userText,
      storedModelText: modelText,
    };
  }
}
