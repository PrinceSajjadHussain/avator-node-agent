// Google-Cloud-TTS-compatible endpoint for TalkingHead.
//
// TalkingHead posts its SSML (with <mark> tags between words) here and
// expects back { audioContent: base64, timepoints: [{ markName,
// timeSeconds }] }. The timepoints are what let it align every viseme to
// the exact moment the word is heard.
//
// TTS engine selection:
//   - "kokoro" (default when available): Kokoro-82M via Python sidecar
//   - "edge": Microsoft Edge neural TTS (free, WebSocket-based)
//   When Kokoro is enabled and healthy, it's tried first; on failure,
//   Edge TTS is used as automatic fallback.
import { synthesize as edgeSynthesize } from "./edgeTts.js";
import * as kokoro from "./kokoro.js";
import { detectLanguage } from "./languageDetect.js";

const FALLBACK_VOICES = {
  en: "en-US-JennyNeural",
  ur: "ur-PK-AsadNeural",
  hi: "hi-IN-SwaraNeural",
  ar: "ar-SA-ZariyahNeural",
  es: "es-ES-ElviraNeural",
};

// Map app language prefixes to Kokoro voice names
const KOKORO_VOICES = {
  "en-US": { female: "af_heart", male: "am_michael" },
  "en-GB": { female: "bf_emma", male: "bm_george" },
  "ur-PK": { female: "af_heart", male: "am_michael" }, // fallback to English
  "hi-IN": { female: "hf_alpha", male: "hm_omega" },
  "ar-SA": { female: "af_heart", male: "am_michael" }, // fallback to English
  "es-ES": { female: "ef_dora", male: "em_alex" },
  "fr-FR": { female: "ff_siwis", male: "ff_siwis" },
  "it-IT": { female: "if_sara", male: "im_nicola" },
  "pt-BR": { female: "pf_dora", male: "pm_alex" },
  "ja-JP": { female: "jf_alpha", male: "jm_kumo" },
  "zh-CN": { female: "zf_xiaoxiao", male: "zm_yunyang" },
};

function unescapeXml(s) {
  return s
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'");
}

/** Strips SSML tags; collects <mark name='N'/> names in document order. */
function parseSsml(ssml) {
  const marks = [];
  const clean = ssml
    .replace(/<mark\s+name\s*=\s*["']([^"']*)["']\s*\/?>/gi, (_, name) => {
      marks.push(name);
      return " ";
    })
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
  const words = unescapeXml(clean).trim().split(" ").filter(Boolean);
  return { marks, words };
}

function escapeXmlText(s) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Prosody-aware SSML builder: reads punctuation/casing cues out of the
 * already-tokenized `words` array and emits real SSML markup — <emphasis>
 * around exclaimed or ALL-CAPS words, and <break> pauses after em dashes,
 * ellipses, and (shorter) commas/semicolons — instead of flat, uniformly
 * delivered text. Word text itself is escaped here since callers must not
 * double-escape when this is used as pre-built `innerSsml`.
 *
 * Marks are preserved in-place (immediately before the word they preceded
 * in the original SSML) so timepoint alignment in buildTimepoints() is
 * unaffected by the added tags.
 */
function buildProsodySsml(marks, words) {
  // markBeforeWord[i] = list of mark names that appeared right before words[i]
  const markBeforeWord = new Map();
  // Reconstruct: marks[] is in document order; since parseSsml() replaces
  // each <mark> with a literal space, mark order matches word order 1:1
  // for the common case (one mark per word). We rely on that same
  // assumption buildTimepoints() already makes.
  for (let i = 0; i < marks.length && i < words.length; i++) {
    const list = markBeforeWord.get(i) ?? [];
    list.push(marks[i]);
    markBeforeWord.set(i, list);
  }

  const CAPS_WORD_RE = /^[A-Z]{2,}[!?.,;:]*$/;
  const parts = [];
  for (let i = 0; i < words.length; i++) {
    const raw = words[i];
    const marksHere = markBeforeWord.get(i);
    if (marksHere) {
      for (const m of marksHere) parts.push(`<mark name='${m}'/>`);
    }

    const strippedTrailing = raw.replace(/[!?.,;:—-]+$/, "");
    const isShout = CAPS_WORD_RE.test(raw) && strippedTrailing.length > 1;
    const endsExclaim = /!+$/.test(raw);
    const endsEllipsis = /\.{3}$|…$/.test(raw);
    const endsEmDash = /—$|--$/.test(raw);
    const endsComma = /,$/.test(raw);
    const endsSemiColon = /[;:]$/.test(raw);

    const text = escapeXmlText(raw);
    if (isShout || endsExclaim) {
      parts.push(`<emphasis level="strong">${text}</emphasis>`);
    } else {
      parts.push(text);
    }

    // Pauses roughly matched to how a person actually reads the punctuation.
    if (endsEllipsis) parts.push(`<break time="450ms"/>`);
    else if (endsEmDash) parts.push(`<break time="300ms"/>`);
    else if (endsExclaim) parts.push(`<break time="200ms"/>`);
    else if (endsSemiColon) parts.push(`<break time="220ms"/>`);
    else if (endsComma) parts.push(`<break time="150ms"/>`);

    parts.push(" ");
  }
  return parts.join("").trim();
}

function toRateString(speakingRate) {
  const rate = typeof speakingRate === "number" && Number.isFinite(speakingRate) ? speakingRate : 1;
  if (rate === 1) return "+0%";
  const pct = Math.round((rate - 1) * 100);
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

/** Formats a signed Hz delta for SSML `<prosody pitch>`, e.g. 18 -> "+18Hz". */
function toPitchString(pitchHz) {
  const hz = typeof pitchHz === "number" && Number.isFinite(pitchHz) ? Math.round(pitchHz) : 0;
  if (hz === 0) return "+0Hz";
  return hz > 0 ? `+${hz}Hz` : `${hz}Hz`;
}

/** Formats a signed percent delta for SSML `<prosody volume>`, e.g. 10 -> "+10%". */
function toVolumeString(volumePct) {
  const pct = typeof volumePct === "number" && Number.isFinite(volumePct) ? Math.round(volumePct) : 0;
  if (pct === 0) return "+0%";
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

/**
 * Builds TalkingHead's `timepoints` array from Edge TTS word boundaries.
 */
function buildTimepoints(marks, words, boundaries, audioDurationSec) {
  const starts = [];
  const usableBoundaries = boundaries.slice(0, words.length);
  if (usableBoundaries.length >= Math.max(2, words.length * 0.6)) {
    for (let i = 0; i < words.length; i++) {
      const b = usableBoundaries[i];
      if (b && typeof b.offsetNs === "number") {
        starts.push(Math.max(0, b.offsetNs / 1e7 - 0.3));
      } else {
        starts.push((starts[i - 1] ?? 0) + Math.max(0.05, words[i].length * 0.06));
      }
    }
  } else {
    const totalChars = words.reduce((a, w) => a + w.length, 0) || 1;
    let acc = 0;
    for (let i = 0; i < words.length; i++) {
      starts.push(acc * audioDurationSec);
      acc += words[i].length / totalChars;
    }
  }

  const timepoints = [];
  for (let i = 0; i < marks.length; i++) {
    const wordIndex = parseInt(marks[i], 10);
    if (Number.isInteger(wordIndex) && wordIndex >= 0 && wordIndex < starts.length) {
      timepoints.push({ markName: marks[i], timeSeconds: starts[wordIndex] });
    } else {
      timepoints.push({ markName: marks[i], timeSeconds: 0 });
    }
  }
  return timepoints;
}

/**
 * Builds TalkingHead's `timepoints` array from Kokoro word timings.
 */
function buildTimepointsFromKokoro(marks, words, wordTimings, audioDurationSec) {
  const starts = [];
  // Match word timings to our word list by position
  for (let i = 0; i < words.length; i++) {
    if (i < wordTimings.length) {
      starts.push(wordTimings[i].start);
    } else {
      // Estimate from previous timing or position
      const prev = starts[i - 1] ?? 0;
      const wordLen = words[i].length;
      starts.push(prev + Math.max(0.05, wordLen * 0.06));
    }
  }

  const timepoints = [];
  for (let i = 0; i < marks.length; i++) {
    const wordIndex = parseInt(marks[i], 10);
    if (Number.isInteger(wordIndex) && wordIndex >= 0 && wordIndex < starts.length) {
      timepoints.push({ markName: marks[i], timeSeconds: starts[wordIndex] });
    } else {
      timepoints.push({ markName: marks[i], timeSeconds: 0 });
    }
  }
  return timepoints;
}

/**
 * Synthesize with Kokoro (via Python sidecar), returning audio as base64 MP3
 * and word-boundary timepoints. Falls back to Edge TTS on any error.
 *
 * Supports automatic language detection: when no explicit Kokoro voice is
 * provided, the text is analysed for its script and the matching Kokoro
 * voice is used (e.g. Hindi text -> hf_alpha).
 */
async function synthesizeWithKokoro(text, voice, langPrefix, speakingRate, marks, words, emotionPitchHz) {
  const isMaleVoice = /\b(Guy|Ryan|Asad|Hamed|Alvaro|Madhur|Eric|Liam|Fenrir|Puck|Michael|Onyx|Santa|Adam|Echo|George|Daniel|Fable|Lewis)\b/i.test(voice || "");
  const genderKey = isMaleVoice ? "male" : "female";
  let kokoroVoice;
  let kokoroLangPrefix = langPrefix || "en";

  if (voice && voice.includes("_")) {
    kokoroVoice = voice;
    kokoroLangPrefix = voice[0] === "a" ? "en" : voice[0] === "b" ? "en" : voice[0] === "h" ? "hi" : voice[0] === "e" ? "es" : voice[0] === "j" ? "ja" : voice[0] === "z" ? "zh" : langPrefix || "en";
  } else {
    const detected = detectLanguage(text);
    if (detected) {
      const langKey = Object.keys(KOKORO_VOICES).find((k) => k.startsWith(detected.lang.slice(0, 2))) || "en-US";
      const langVoices = KOKORO_VOICES[langKey];
      const list = genderKey === "male" ? (langVoices?.male || []) : (langVoices?.female || []);
      kokoroVoice = list[0] || null;
      kokoroLangPrefix = detected.lang.slice(0, 2);
      if (!kokoroVoice) {
        const enKey = Object.keys(KOKORO_VOICES).find((k) => k.startsWith("en")) || "en-US";
        const enList = genderKey === "male" ? KOKORO_VOICES[enKey].male : KOKORO_VOICES[enKey].female;
        kokoroVoice = enList[0] || "af_heart";
        kokoroLangPrefix = "en";
      }
    } else {
      const enKey = Object.keys(KOKORO_VOICES).find((k) => k.startsWith(langPrefix || "en")) || "en-US";
      const enList = genderKey === "male" ? KOKORO_VOICES[enKey].male : KOKORO_VOICES[enKey].female;
      kokoroVoice = enList[0] || "af_heart";
    }
  }

  const baseSpeed = typeof speakingRate === "number" && Number.isFinite(speakingRate) ? speakingRate : 1;
  // Kokoro has no SSML, so per-word emphasis/pauses aren't possible here —
  // per-segment stitching would need real WAV splicing, which isn't worth
  // the fragility. The one honest signal we CAN apply utterance-wide is a
  // small rate nudge: text with a lot of exclamations reads a touch faster
  // and more energetic; text with ellipses/em dashes reads a touch slower.
  const exclaimCount = (text.match(/!/g) || []).length;
  const pauseCount = (text.match(/(\.{3}|…|—|--)/g) || []).length;
  const wordCount = Math.max(1, words.length);
  const exclaimRatio = exclaimCount / wordCount;
  const pauseRatio = pauseCount / wordCount;
  const prosodyNudge = Math.max(-0.08, Math.min(0.08, exclaimRatio * 0.35 - pauseRatio * 0.4));
  // Kokoro can't shift pitch directly, but a detected emotion's pitch intent
  // still correlates with pace (excited/happy read faster, sad reads
  // slower), so fold a damped slice of the emotion pitch signal into the
  // same rate nudge rather than dropping emotion prosody entirely on this engine.
  const emotionNudge = typeof emotionPitchHz === "number" && Number.isFinite(emotionPitchHz)
    ? Math.max(-0.05, Math.min(0.05, emotionPitchHz / 400))
    : 0;
  const speed = Math.max(0.6, Math.min(1.6, baseSpeed + prosodyNudge + emotionNudge));

  const result = await kokoro.synthesize(text, kokoroVoice, kokoroLangPrefix, speed);

  // Kokoro returns WAV; convert to base64 and report as WAV encoding
  // TalkingHead supports WAV if we tell it the right encoding
  const audioDurationSec = result.duration;

  return {
    audioBase64: result.audioBase64,
    timepoints: buildTimepointsFromKokoro(marks, words, result.wordTimings, audioDurationSec),
    encoding: "WAV",
    engine: "kokoro",
    voice: result.voice,
  };
}

/**
 * Synthesize with Edge TTS. Prosody-aware: punctuation and emphasis cues
 * from the source text are translated into real SSML <emphasis>/<break>
 * tags (see buildProsodySsml) so delivery isn't perfectly flat.
 */
async function synthesizeWithEdge(text, voice, speakingRate, marks, words, pitchHz, volumePct) {
  const rateStr = toRateString(speakingRate);
  const pitchStr = toPitchString(pitchHz);
  const volumeStr = toVolumeString(volumePct);
  const innerSsml = words && words.length ? buildProsodySsml(marks || [], words) : null;
  const { audio, boundaries } = await edgeSynthesize(text, {
    voice: voice || "en-US-JennyNeural",
    rate: rateStr,
    volume: volumeStr,
    pitch: pitchStr,
    innerSsml,
  });
  return { audio, boundaries };
}

export async function handleTts(req, res) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const ssml = (body.input && typeof body.input.ssml === "string" && body.input.ssml) || "";
  const languageCode = (body.voice && typeof body.voice.languageCode === "string" && body.voice.languageCode) || "en-US";
  const requestedVoice = body.voice && typeof body.voice.name === "string" ? body.voice.name : "";
  const audioConfig = body.audioConfig && typeof body.audioConfig === "object" ? body.audioConfig : {};
  // Client can request a specific engine: "kokoro" | "edge" | "auto" (default: auto).
  // TalkingHead's built-in speakText() can't send custom body fields, so it's
  // called as /api/tts?engine=... from talkingHeadAvatar.ts — accept both.
  const engine = body.engine || req.query.engine || "auto";
  // Emotion-driven prosody deltas, sent as query params by the client (see
  // remoteSpeechOptions() in talkingHeadAvatar.ts) since the TalkingHead
  // library builds its own request body and doesn't forward custom fields.
  const emotionPitchHz = req.query.pitchHz !== undefined ? Number(req.query.pitchHz) : 0;
  const emotionVolumePct = req.query.volumePct !== undefined ? Number(req.query.volumePct) : 0;

  if (!ssml.trim()) {
    return res.status(400).json({ error: "input.ssml is required" });
  }

  const { marks, words } = parseSsml(ssml);
  const langPrefix = languageCode.slice(0, 2).toLowerCase();
  const edgeVoice =
    requestedVoice ||
    FALLBACK_VOICES[langPrefix] ||
    (languageCode === "ur-PK" ? "ur-PK-AsadNeural" : "en-US-JennyNeural");

  console.log(
    `[tts] request engine=${engine} lang=${languageCode} voice=${requestedVoice || "(auto)"} words=${words.length} pitchHz=${emotionPitchHz} volumePct=${emotionVolumePct} kokoroHealthy=${kokoro.isHealthy()}`
  );

  // --- Try Kokoro first (when engine is "auto" or "kokoro") ---
  if (engine === "kokoro" || engine === "auto") {
    if (kokoro.isHealthy()) {
      try {
        const result = await synthesizeWithKokoro(
          words.join(" "),
          requestedVoice,
          langPrefix,
          audioConfig.speakingRate,
          marks,
          words,
          emotionPitchHz
        );
        if (result.audioBase64 && result.audioBase64.length > 0) {
          console.log(`[tts] engine=kokoro OK voice=${result.voice} bytes=${result.audioBase64.length}`);
          return res.json({
            audioContent: result.audioBase64,
            timepoints: result.timepoints,
            encoding: result.encoding,
            engine: result.engine,
            voice: result.voice,
          });
        }
        console.warn("[tts] engine=kokoro returned empty audio, falling back to Edge TTS");
      } catch (err) {
        console.warn(`[tts] engine=kokoro FAILED (${err.message}), falling back to Edge TTS`);
        if (engine === "kokoro") {
          // Explicit Kokoro request — don't silently fall back
          return res.status(502).json({ error: `Kokoro TTS failed: ${err.message}` });
        }
      }
    } else if (engine === "kokoro") {
      console.warn("[tts] engine=kokoro requested but sidecar is unhealthy");
      return res.status(503).json({ error: "Kokoro sidecar is not available" });
    } else {
      console.log("[tts] kokoro unhealthy, using Edge TTS");
    }
  }

  // --- Edge TTS fallback ---
  try {
    const { audio, boundaries } = await synthesizeWithEdge(
      words.join(" "),
      edgeVoice,
      audioConfig.speakingRate,
      marks,
      words,
      emotionPitchHz,
      emotionVolumePct
    );
    if (!audio.length) {
      console.error("[tts] engine=edge returned no audio");
      return res.status(502).json({ error: "Edge TTS returned no audio" });
    }
    console.log(`[tts] engine=edge OK voice=${edgeVoice} bytes=${audio.length}`);

    let audioDurationSec = 0;
    const last = boundaries.length ? boundaries[boundaries.length - 1] : null;
    if (last && typeof last.offsetNs === "number" && typeof last.durationNs === "number") {
      audioDurationSec = (last.offsetNs + last.durationNs) / 1e7;
    } else {
      const chars = words.join(" ").length;
      const rate = toRateString(audioConfig.speakingRate);
      const mult = rate === "+0%" ? 1 : 1 + parseFloat(rate) / 100;
      audioDurationSec = Math.max(0.4, chars / 13 / mult);
    }

    res.json({
      audioContent: audio.toString("base64"),
      timepoints: buildTimepoints(marks, words, boundaries, audioDurationSec),
      encoding: "MP3",
      engine: "edge",
      voice: edgeVoice,
    });
  } catch (err) {
    console.error("[Hologram] /api/tts failed:", err.message);
    res.status(502).json({ error: `TTS failed: ${err.message}` });
  }
}

/**
 * Dedicated Kokoro endpoint. Client sends plain text (not SSML).
 * Returns audio + word timings for direct playback (procedural avatar).
 */
export async function handleKokoroTts(req, res) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const text = (typeof body.text === "string" && body.text.trim()) || "";
  const voice = typeof body.voice === "string" ? body.voice : undefined;
  const lang = typeof body.lang === "string" ? body.lang : undefined;
  const speed = typeof body.speed === "number" ? body.speed : 1;

  if (!text) {
    return res.status(400).json({ error: "text is required" });
  }

  if (!kokoro.isHealthy()) {
    return res.status(503).json({ error: "Kokoro sidecar is not available" });
  }

  try {
    const result = await kokoro.synthesize(text, voice || null, lang || null, speed);

    // Estimate word timings for TalkingHead timepoints format
    const words = text.split(/\s+/).filter(Boolean);
    const timepoints = result.wordTimings.map((wt, i) => ({
      markName: String(i),
      timeSeconds: wt.start,
    }));

    res.json({
      audioContent: result.audioBase64,
      timepoints,
      encoding: "WAV",
      duration: result.duration,
      voice: result.voice,
      langCode: result.lang_code,
      engine: "kokoro",
    });
  } catch (err) {
    console.error("[Hologram] /api/tts/kokoro failed:", err.message);
    res.status(502).json({ error: `Kokoro TTS failed: ${err.message}` });
  }
}
