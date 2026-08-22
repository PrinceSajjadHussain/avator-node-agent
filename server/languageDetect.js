/**
 * Unicode-range language detection for Kokoro voice selection.
 * Maps text character ranges to Kokoro language codes and voice prefixes.
 */

const SCRIPT_DETECTORS = [
  { test: /[\u0900-\u097F]/, lang: "hi-IN", prefix: "h", label: "Hindi" },
  { test: /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/, lang: "ar-SA", prefix: "a", label: "Arabic" },
  { test: /[\u0400-\u04FF]/, lang: "ru-RU", prefix: "r", label: "Russian" },
  { test: /[\u3040-\u309F\u30A0-\u30FF]/, lang: "ja-JP", prefix: "j", label: "Japanese" },
  { test: /[\u4E00-\u9FFF\u3400-\u4DBF]/, lang: "zh-CN", prefix: "z", label: "Chinese" },
  { test: /[\u0E00-\u0E7F]/, lang: "th-TH", prefix: "t", label: "Thai" },
  { test: /[\u0AC0-\u0AFF\u0A80-\u0AFF]/, lang: "hi-IN", prefix: "h", label: "Gujarati (fallback Hindi)" },
];

/**
 * Detect the dominant language of a text string by Unicode script analysis.
 * Returns { lang, prefix, label } or null if only Latin script is detected (English).
 */
export function detectLanguage(text) {
  if (!text || typeof text !== "string") return null;

  const counts = {};
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code < 0x0020) continue; // control chars
    if (code >= 0x0041 && code <= 0x005A) continue; // A-Z
    if (code >= 0x0061 && code <= 0x007A) continue; // a-z
    if (code >= 0x00C0 && code <= 0x024F) continue; // Latin Extended
    if (code === 0x20 || code === 0x27 || (code >= 0x2010 && code <= 0x2027)) continue; // spaces, punctuation

    for (const detector of SCRIPT_DETECTORS) {
      if (detector.test.test(char)) {
        counts[detector.lang] = (counts[detector.lang] || 0) + 1;
        break;
      }
    }
  }

  let bestLang = null;
  let bestCount = 0;
  const minCount = Math.max(3, text.length * 0.05); // at least 3 non-Latin chars or 5% of text

  for (const [lang, count] of Object.entries(counts)) {
    if (count > bestCount) {
      bestCount = count;
      bestLang = lang;
    }
  }

  if (!bestLang || bestCount < minCount) return null; // Latin-only or too few non-Latin chars

  return SCRIPT_DETECTORS.find((d) => d.lang === bestLang) || null;
}

/**
 * Given detected language info and gender, return the appropriate Kokoro voice.
 */
export function pickVoiceForLanguage(detected, gender, kokoroVoices) {
  if (!detected) return null;

  const langVoices = kokoroVoices[detected.lang];
  if (!langVoices) return null;

  const list = gender === "male" ? langVoices.male : langVoices.female;
  return list && list.length > 0 ? list[0] : null;
}
