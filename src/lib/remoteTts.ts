import type { AvatarGender, SttLang, VoiceEngine } from "../types";
import { KOKORO_VOICES } from "../types";

/**
 * Server-side neural voices (free Microsoft Edge TTS). The avatar engine
 * prefers these over the OS Web Speech voices because they sound human,
 * and TalkingHead can align its lip-sync to the audio exactly.
 */
export const TTS_VOICES: Record<string, { female: string; male: string }> = {
  "en-US": { female: "en-US-JennyNeural", male: "en-US-GuyNeural" },
  "en-GB": { female: "en-GB-SoniaNeural", male: "en-GB-RyanNeural" },
  "ur-PK": { female: "ur-PK-UzmaNeural", male: "ur-PK-AsadNeural" },
  "hi-IN": { female: "hi-IN-SwaraNeural", male: "hi-IN-MadhurNeural" },
  "ar-SA": { female: "ar-SA-ZariyahNeural", male: "ar-SA-HamedNeural" },
  "es-ES": { female: "es-ES-ElviraNeural", male: "es-ES-AlvaroNeural" },
};

export function resolveTtsVoice(lang: SttLang, gender: AvatarGender | null | undefined, engine?: VoiceEngine): string {
  if (engine === "kokoro") {
    return resolveKokoroVoice(lang, gender);
  }
  const table = TTS_VOICES[lang] ?? TTS_VOICES["en-US"];
  return table[gender ?? "female"];
}

/**
 * Resolve a Kokoro voice name from language and gender.
 * Maps app language codes to Kokoro voice IDs.
 */
export function resolveKokoroVoice(lang: SttLang, gender: AvatarGender | null | undefined): string {
  const prefix = lang.slice(0, 2).toLowerCase();
  const kokoroLang =
    prefix === "ur" || prefix === "ar"
      ? "en-US" // no Urdu/Arabic in Kokoro, fallback to English
      : prefix === "hi"
        ? "hi-IN"
        : prefix === "es"
          ? "es-ES"
          : prefix === "fr"
            ? "fr-FR"
            : prefix === "it"
              ? "it-IT"
              : prefix === "pt"
                ? "pt-BR"
                : prefix === "ja"
                  ? "ja-JP"
                  : prefix === "zh"
                    ? "zh-CN"
                    : "en-US";

  const voices = KOKORO_VOICES[kokoroLang] || KOKORO_VOICES["en-US"];
  const list = gender === "male" ? voices.male : voices.female;
  return list?.[0] || "af_heart";
}

// ---------------------------------------------------------------------------
// Health probe (shared by both engines)
// ---------------------------------------------------------------------------

let probeCache: boolean | null = null;
let probeFailedAt = 0;

/**
 * One cheap synth round-trip to learn whether /api/tts is reachable.
 * Failed probes are cached for a short window so a server restart mid-page
 * doesn't lock the app out of neural voices for the whole session.
 *
 * BUGFIX: the original check order was `if (!force && probeCache !== null)
 * return probeCache;` BEFORE the 15s-retry check — since `false !== null`,
 * that first line returned the cached `false` unconditionally on every
 * call once a single probe failed, making the 15s retry window below it
 * dead code. In practice this meant: if the very first probe happened to
 * run before the Kokoro sidecar had finished starting up (a real race on
 * page load — see server/index.js resolveBackgroundServices, which starts
 * the sidecar in the background after the server starts listening), the
 * app fell back to browser Web Speech for the ENTIRE session and never
 * retried — matching the "selecting Kokoro still speaks in browser TTS"
 * symptom exactly, since no engine choice matters once useRemoteTts() is
 * permanently false. Fixed by checking the true-cache and the failed-cache
 * TTL separately, so a failed probe actually gets retried after 15s.
 */
export async function probeTts(force = false): Promise<boolean> {
  if (!force) {
    if (probeCache === true) {
      console.log("[aera:tts] probeTts: using cached SUCCESS");
      return true;
    }
    if (probeCache === false && Date.now() - probeFailedAt < 15000) {
      console.log(`[aera:tts] probeTts: using cached FAILURE (retry in ${Math.max(0, 15000 - (Date.now() - probeFailedAt))}ms)`);
      return false;
    }
  }
  console.log(`[aera:tts] probeTts: probing /api/tts now (force=${force})...`);
  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: { ssml: "<speak>hi</speak>" },
        voice: { languageCode: "en-US", name: "en-US-JennyNeural" },
        audioConfig: { speakingRate: 1 },
        enableTimePointing: [1],
      }),
    });
    if (!res.ok) {
      console.warn(`[aera:tts] probeTts: /api/tts responded ${res.status} — treating as unavailable`);
      probeCache = false;
      probeFailedAt = Date.now();
      return false;
    }
    const data = (await res.json()) as { audioContent?: string };
    probeCache = Boolean(data.audioContent && data.audioContent.length > 0);
    if (!probeCache) {
      console.warn("[aera:tts] probeTts: /api/tts returned no audioContent — treating as unavailable");
      probeFailedAt = Date.now();
    } else {
      console.log("[aera:tts] probeTts: SUCCESS — remote neural TTS is available");
    }
  } catch (err) {
    console.warn("[aera:tts] probeTts: fetch threw", err);
    probeCache = false;
    probeFailedAt = Date.now();
  }
  return probeCache === true;
}

let kokoroProbeCache: boolean | null = null;
let kokoroProbeCheckedAt = 0;

/** Check if the Kokoro sidecar is reachable. Cached briefly like probeTts, so
 * frequent status checks (e.g. on every settings render) don't hammer the
 * server — pass force=true to bypass the cache and check right now. */
export async function probeKokoro(force = false): Promise<boolean> {
  if (!force && kokoroProbeCache !== null && Date.now() - kokoroProbeCheckedAt < 10000) {
    return kokoroProbeCache;
  }
  try {
    const res = await fetch("/api/status");
    if (!res.ok) {
      kokoroProbeCache = false;
    } else {
      const data = (await res.json()) as { kokoro?: boolean };
      kokoroProbeCache = Boolean(data.kokoro);
    }
  } catch {
    kokoroProbeCache = false;
  }
  kokoroProbeCheckedAt = Date.now();
  return kokoroProbeCache;
}

// ---------------------------------------------------------------------------
// Audio fetchers
// ---------------------------------------------------------------------------

/**
 * Synthesizes text using the configured engine (Kokoro or Edge) and returns
 * a playable object URL plus the audio duration. Used by the procedural
 * (fallback) avatar.
 */
export async function fetchTtsAudio(
  text: string,
  lang: SttLang,
  gender: AvatarGender | null | undefined,
  rate: number,
  engine: VoiceEngine | "auto" = "auto"
): Promise<{ url: string; durationMs: number }> {
  let data: { audioContent?: string; duration?: number; engine?: string };

  if (engine === "kokoro") {
    data = await fetchKokoroAudio(text, lang, gender, rate);
  } else {
    data = await fetchEdgeAudio(text, lang, gender, rate, engine === "auto" ? "auto" : undefined);
  }

  if (!data.audioContent) throw new Error("TTS returned no audio");

  const binary = atob(data.audioContent);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  // Kokoro returns WAV, Edge returns MP3
  const mime = data.engine === "kokoro" ? "audio/wav" : "audio/mpeg";
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));

  // If duration was provided (Kokoro), use it; otherwise probe
  if (data.duration && data.duration > 0) {
    return { url, durationMs: data.duration * 1000 };
  }

  return await new Promise((resolve) => {
    const probe = new Audio();
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      const durationMs = Number.isFinite(probe.duration) ? probe.duration * 1000 : 0;
      URL.revokeObjectURL(probe.src);
      resolve({ url, durationMs });
    };
    probe.onerror = () => resolve({ url, durationMs: 0 });
    probe.src = url;
  });
}

/** Fetch audio from Edge TTS via /api/tts */
async function fetchEdgeAudio(
  text: string,
  lang: SttLang,
  gender: AvatarGender | null | undefined,
  rate: number,
  _engineOverride?: string
): Promise<{ audioContent?: string; duration?: number; engine?: string }> {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      input: { ssml: `<speak>${escapeXml(text)}</speak>` },
      voice: { languageCode: lang, name: resolveTtsVoice(lang, gender) },
      audioConfig: { speakingRate: rate || 1.02 },
      enableTimePointing: [1],
      engine: _engineOverride || "edge",
    }),
  });
  if (!res.ok) throw new Error(`TTS request failed (${res.status})`);
  return (await res.json()) as { audioContent?: string; duration?: number; engine?: string };
}

/** Fetch audio from Kokoro via /api/tts/kokoro */
async function fetchKokoroAudio(
  text: string,
  lang: SttLang,
  gender: AvatarGender | null | undefined,
  rate: number
): Promise<{ audioContent?: string; duration?: number; engine?: string }> {
  const voice = resolveKokoroVoice(lang, gender);
  const langPrefix = lang.slice(0, 2).toLowerCase();

  const res = await fetch("/api/tts/kokoro", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      voice,
      lang: langPrefix,
      speed: rate || 1,
    }),
  });
  if (!res.ok) throw new Error(`Kokoro TTS request failed (${res.status})`);
  const result = (await res.json()) as {
    audioContent?: string;
    duration?: number;
    engine?: string;
  };
  // Mark engine for mime type detection
  result.engine = "kokoro";
  return result;
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
