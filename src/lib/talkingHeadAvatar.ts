import * as THREE from "three";
import type { AvatarAppearance, AvatarGender, AvatarHandle, AvatarPreset, Emotion, SpeechStreamHandle, SttLang } from "../types";
import { DEFAULT_APPEARANCE, isValidGlbUrl, voiceGender } from "../types";
import { detectMood, detectMoodWithIntensity, emotionProsody } from "./mood";
import { probeTts, resolveTtsVoice } from "./remoteTts";
import type { VoiceEngine } from "../types";

const TALKINGHEAD_MODULE_URL = "https://cdn.jsdelivr.net/gh/met4citizen/TalkingHead@1.7/modules/talkinghead.mjs";

/**
 * Minimal surface of the TalkingHead class actually used here. The real
 * library ships no published types, and several members (renderer/scene/
 * audioCtx, setFixedValue) are documented-but-informal internals, so this
 * interface is intentionally narrow rather than `any`.
 */
interface TalkingHeadOptions {
  ttsEndpoint: string;
  lipsyncModules: string[];
  lipsyncLang: string;
  cameraView: string;
  cameraRotateEnable: boolean;
  cameraPanEnable: boolean;
  cameraZoomEnable: boolean;
  avatarMood: string;
  modelFPS: number;
  /** Built-in idle/speaking life (eye contact + head motion) — from the TalkingHead README. */
  avatarIdleEyeContact?: number;
  avatarIdleHeadMove?: number;
  avatarSpeakingEyeContact?: number;
  avatarSpeakingHeadMove?: number;
  modelMovementFactor?: number;
  /** Google-TTS-compatible neural voice endpoint served by our own backend. */
  ttsLang: string;
  ttsVoice: string;
  ttsRate: number;
  ttsTrimStart?: number;
  ttsTrimEnd?: number;
}

interface ShowAvatarOptions {
  url: string;
  body: string;
  lipsyncLang: string;
  baseline?: Record<string, number>;
  retarget?: Record<string, unknown>;
}

interface ThreeRendererLike {
  setClearColor?: (color: number, alpha: number) => void;
  domElement?: HTMLElement;
  dispose?: () => void;
}
interface ThreeSceneLike {
  background: unknown;
  environment: unknown;
}

interface TalkingHeadInstance {
  renderer?: ThreeRendererLike;
  scene?: ThreeSceneLike;
  audioCtx?: { state: string; resume: () => Promise<void>; close?: () => Promise<void> };
  stop?: () => void;
  showAvatar: (opts: ShowAvatarOptions) => Promise<void>;
  setFixedValue?: (name: string, value: number | null) => void;
  playGesture?: (name: string, seconds: number, mirror: boolean, transitionMs: number) => void;
  stopGesture?: (transitionMs: number) => void;
  setMood?: (mood: string) => void;
  setBlinking?: (enable: boolean) => void;
  stopSpeaking?: () => void;
  pauseSpeaking?: () => void;
  /** Full pipeline: SSML + per-word visemes + (via ttsEndpoint) audio. */
  speakText?: (s: string, opt?: Record<string, unknown>, onsubtitles?: (s: string) => void) => void;
  isSpeaking?: boolean;
  speechQueue?: unknown[];
  audioPlaylist?: unknown[];
  isAudioPlaying?: boolean;
}

interface TalkingHeadCtor {
  new (container: HTMLElement, opts: TalkingHeadOptions): TalkingHeadInstance;
}

interface TalkingHeadModule {
  TalkingHead: TalkingHeadCtor;
}

/**
 * Known-good GLB models used as fallback chain when the chosen preset (or a
 * custom URL) fails to load. GLB files with Mixamo-compatible rigs + ARKit/
 * Oculus viseme blend shapes, which is what TalkingHead needs to animate a
 * face and lip-sync.
 */
const FALLBACK_AVATARS: Pick<AvatarPreset, "url" | "body">[] = [
  {
    url: "https://cdn.jsdelivr.net/gh/met4citizen/TalkingHead@main/avatars/brunette.glb",
    body: "F",
  },
  {
    url: "https://models.readyplayer.me/64bfa15f0e72c63d7c3934a6.glb?morphTargets=ARKit,Oculus+Visemes,mouthOpen,mouthSmile,eyesClosed,eyesLookUp,eyesLookDown&textureSizeLimit=1024&textureFormat=png",
    body: "F",
  },
];

const VISEME_CYCLE = [
  "viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U",
  "viseme_PP", "viseme_FF", "viseme_TH", "viseme_DD", "viseme_kk",
  "viseme_CH", "viseme_SS", "viseme_nn", "viseme_RR",
];

const URDU_ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;
const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;
// Full vocabulary TalkingHead's playGesture() understands (see its README).
const GESTURES = ["handup", "index", "ok", "thumbup", "side", "shrug"];
/** Subtler gestures used for the frequent idle micro-accent (never the
 *  bigger hand gestures above — those stay on their own, sparser timer so
 *  the avatar doesn't look fidgety). */
const MICRO_GESTURES = ["side"];

/** Maps our app-level emotions onto TalkingHead's mood names (its built-in
 *  vocabulary is smaller than ours, so excited/confused fold onto the
 *  closest native mood — animate: gestures below make them still feel
 *  distinct even though the base mood is shared). */
const MOOD_BY_EMOTION: Record<Emotion, string> = {
  neutral: "neutral",
  happy: "happy",
  excited: "happy",
  sad: "sad",
  angry: "angry",
  surprised: "fear",
  confused: "neutral",
  thinking: "neutral",
};

function resolveSpeechLang(text: string, requestedLang: SttLang | undefined): SttLang {
  if (DEVANAGARI_SCRIPT_RE.test(text)) return "hi-IN";
  if (URDU_ARABIC_SCRIPT_RE.test(text)) return "ur-PK";
  return requestedLang || "en-US";
}

function pickVoice(lang: SttLang, gender?: AvatarGender | null): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const prefix = lang.slice(0, 2).toLowerCase();
  const byLang = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
  if (gender) {
    const gendered =
      byLang.find((v) => voiceGender(v.name) === gender) ?? voices.find((v) => voiceGender(v.name) === gender);
    if (gendered) return gendered;
  }
  if (byLang.length) {
    const natural = byLang.find((v) => /Natural|Google|Neural/i.test(v.name));
    return natural ?? byLang[0];
  }
  if (prefix === "ur" || prefix === "hi" || prefix === "ar") {
    return voices.find((v) => /^(ur|hi|ar)/i.test(v.lang)) || voices.find((v) => v.default) || voices[0];
  }
  return voices.find((v) => v.default) || voices[0];
}

/**
 * Conversational-intent gesture cues — distinct from (and checked before)
 * the emotion-based fallback below. Emotion answers "how does the reply
 * feel"; this answers "what is the reply *doing*" (greeting, agreeing,
 * declining, enumerating, offering a suggestion...), which is a real,
 * separate signal a human speaker's hands respond to regardless of mood.
 * Ordered most-specific-first so e.g. "no, that's not right" doesn't fall
 * through to a generic negative-emotion gesture instead of thumbdown.
 */
const GREETING_RE = /^\s*(hi|hello|hey|greetings|assalam|namaste|salaam)\b/i;
const FAREWELL_RE = /\b(goodbye|bye|see you|take care|farewell|khuda hafiz)\b/i;
const AGREEMENT_RE = /\b(yes|yeah|yep|sure|absolutely|definitely|agreed|correct|exactly|of course|zaroor)\b/i;
const DISAGREEMENT_RE = /\b(no,|nope|never|not really|i don'?t think so|incorrect|that'?s wrong|can'?t agree)\b/i;
const ENUMERATION_RE = /\b(first(ly)?|second(ly)?|third(ly)?|one[,:]|two[,:]|next,|finally,|to start|another (thing|point))\b/i;
const SUGGESTION_RE = /\b(i suggest|how about|consider|you (could|might|should)|what if|try (this|doing))\b/i;
const APOLOGY_RE = /\b(sorry|apolog|my (bad|mistake))\b/i;

function detectIntentGesture(text: string): string | null {
  if (GREETING_RE.test(text) || FAREWELL_RE.test(text)) return "handup"; // wave-like
  if (DISAGREEMENT_RE.test(text)) return "thumbdown";
  if (ENUMERATION_RE.test(text)) return "index";
  if (AGREEMENT_RE.test(text)) return "ok";
  if (SUGGESTION_RE.test(text)) return "handup";
  if (APOLOGY_RE.test(text)) return "shrug";
  return null;
}

function pickGesture(text: string, emotion?: Emotion | null): string {
  const intentGesture = detectIntentGesture(text);
  if (intentGesture) return intentGesture;
  if (emotion === "confused") return "shrug";
  if (emotion === "excited" || emotion === "happy") return "thumbup";
  if (/\?/.test(text)) return "shrug";
  if (/[!]/.test(text) || /great|awesome|yes|zaroor|zabardast/i.test(text)) return "thumbup";
  if (/\b(one|first|point|ye|yeh|this)\b/i.test(text)) return "index";
  return GESTURES[Math.floor(Math.random() * GESTURES.length)];
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Preferred voice / speech rate / volume / appearance, settable from the settings panel at runtime. */
export interface SpeechPreferences {
  voiceURI: string | null;
  rate: number;
  volume?: number;
  appearance?: AvatarAppearance;
  reducedMotion?: boolean;
  /** Which GLB to show (plus TalkingHead tweaks). Null/absent = fallback list. */
  avatar?: Pick<AvatarPreset, "url" | "body" | "baseline" | "retarget" | "gender"> | null;
  /** Voice tone to prefer when the user left the voice on Auto. */
  gender?: AvatarGender | null;
  /** Use the server's neural TTS (edge-tts) instead of Web Speech voices. */
  neuralVoice?: boolean;
  /** TTS engine: "kokoro" | "edge" | "browser". */
  voiceEngine?: VoiceEngine;
}

/**
 * Caches GLB models in the Cache API so page reloads / avatar switches are
 * near-instant instead of re-downloading multi-megabyte models. Falls back
 * to the raw URL if caching or fetching fails for any reason.
 */
const glbObjectUrls = new Map<string, string>();

async function cachedModelUrl(url: string): Promise<string> {
  const existing = glbObjectUrls.get(url);
  if (existing) return existing;
  const isRemote = /^https?:/i.test(url);
  if (!isRemote) return url;
  try {
    const cache = await caches.open("aera-avatar-glbs-v1");
    let res = await cache.match(url);
    if (!res) {
      res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await cache.put(url, res.clone());
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(new Blob([blob], { type: "model/gltf-binary" }));
    glbObjectUrls.set(url, objectUrl);
    return objectUrl;
  } catch (err) {
    console.warn("[aera] GLB cache miss (loading from network):", err);
    return url;
  }
}

/**
 * Builds the real, rigged avatar. Returns an object with the same
 * setListening/setThinking/speak API as the procedural avatar, driving
 * actual facial lip-sync (not a scaling box) from real
 * SpeechSynthesisUtterance lifecycle events — see inline notes on why
 * that's the sync anchor instead of TalkingHead's own audio clock.
 */
export async function createRealAvatar(
  container: HTMLElement,
  getPrefs: () => SpeechPreferences
): Promise<AvatarHandle> {
  const mod = (await import(/* @vite-ignore */ TALKINGHEAD_MODULE_URL)) as unknown as TalkingHeadModule;
  const { TalkingHead } = mod;

  const head = new TalkingHead(container, {
    ttsEndpoint: "/api/tts",
    // NOTE: TalkingHead (met4citizen) only ships an English viseme-mapping
    // module. Kokoro's Hindi voice (hi-IN) plays back correctly, but mouth
    // shapes are approximated from English visemes — there is no Hindi
    // lipsync module upstream to swap in. This is a hard library limitation,
    // not a config bug; flagging it here so it isn't mistaken for one later.
    lipsyncModules: ["en"],
    lipsyncLang: "en",
    cameraView: "mid",
    cameraRotateEnable: true,
    cameraPanEnable: false,
    cameraZoomEnable: true,
    avatarMood: "neutral",
    modelFPS: 30,
    // natural life straight from the TalkingHead options: eye contact + head
    // motion while idle and while speaking
    avatarIdleEyeContact: 0.35,
    avatarIdleHeadMove: 0.6,
    avatarSpeakingEyeContact: 0.75,
    avatarSpeakingHeadMove: 0.7,
    modelMovementFactor: 1,
    // our backend serves Google-TTS-compatible neural audio; TalkingHead
    // fetches it per sentence and aligns visemes to the audio timepoints
    ttsLang: "en-US",
    ttsVoice: "en-US-JennyNeural",
    ttsRate: 1,
    ttsTrimStart: 0,
    ttsTrimEnd: 400,
  });

  let lastError: unknown = null;
  let loaded = false;
  const chosen = getPrefs().avatar;
  const candidates: ShowAvatarOptions[] = [];
  if (chosen && isValidGlbUrl(chosen.url)) {
    candidates.push({
      url: chosen.url,
      body: chosen.body ?? "F",
      lipsyncLang: "en",
      baseline: chosen.baseline,
      retarget: chosen.retarget,
    });
  }
  for (const fallback of FALLBACK_AVATARS) {
    candidates.push({ url: fallback.url, body: fallback.body, lipsyncLang: "en" });
  }
  for (const candidate of candidates) {
    try {
      await head.showAvatar({ ...candidate, url: await cachedModelUrl(candidate.url) });
      loaded = true;
      break;
    } catch (err) {
      lastError = err;
      console.warn("[aera] avatar failed to load:", candidate.url, err);
    }
  }
  if (!loaded) {
    throw lastError instanceof Error ? lastError : new Error("No avatar GLB could be loaded");
  }

  function makeBackgroundTransparent() {
    try {
      head.renderer?.setClearColor?.(0x000000, 0);
      if (head.renderer?.domElement) head.renderer.domElement.style.background = "transparent";
      if (head.scene) {
        head.scene.background = null;
        head.scene.environment = head.scene.environment ?? null;
      }
    } catch (err) {
      console.warn("[aera] couldn't force a transparent background:", err);
    }
  }
  makeBackgroundTransparent();

  // natural idle life: blinking + occasional subtle gestures while silent
  let disposed = false;
  let speakingNow = false;
  let idleGestureTimer: number | undefined;
  try {
    head.setBlinking?.(true);
  } catch {
    /* optional — some rigs ignore it */
  }

  let microGestureTimer: number | undefined;

  function startIdleGestures() {
    if (idleGestureTimer !== undefined || !canGesture || disposed) return;
    const schedule = () => {
      idleGestureTimer = window.setTimeout(() => {
        idleGestureTimer = undefined;
        if (speakingNow || disposed) return;
        try {
          const gesture = GESTURES[Math.floor(Math.random() * GESTURES.length)];
          head.playGesture?.(gesture, 1.1 + Math.random() * 0.9, Math.random() < 0.5, 400);
        } catch {
          /* ignore */
        }
        schedule();
      }, 6000 + Math.random() * 6000);
    };
    schedule();

    // Idle micro-expressions: a much subtler, more frequent accent between
    // the bigger gestures above — reads like a brief brow-raise / interest
    // flicker rather than a deliberate hand gesture. TalkingHead already
    // handles blinking and breathing internally once setBlinking(true) is
    // on, so this only needs to add the "not frozen" variety on top.
    const scheduleMicro = () => {
      microGestureTimer = window.setTimeout(() => {
        microGestureTimer = undefined;
        if (speakingNow || disposed) return;
        try {
          const gesture = MICRO_GESTURES[Math.floor(Math.random() * MICRO_GESTURES.length)];
          // short duration + quick fade-in/out — distinct from the fuller,
          // longer idle gestures scheduled above
          head.playGesture?.(gesture, 0.6 + Math.random() * 0.3, Math.random() < 0.5, 200);
        } catch {
          /* ignore */
        }
        scheduleMicro();
      }, 2500 + Math.random() * 3500);
    };
    scheduleMicro();
  }
  function stopIdleGestures() {
    if (idleGestureTimer !== undefined) {
      window.clearTimeout(idleGestureTimer);
      idleGestureTimer = undefined;
    }
    if (microGestureTimer !== undefined) {
      window.clearTimeout(microGestureTimer);
      microGestureTimer = undefined;
    }
  }

  // ---- server neural TTS: TalkingHead's own audio + viseme pipeline ----
  // When available, speech goes through /api/tts (edge-tts neural voices).
  // TalkingHead then fetches audio per sentence, plays it through its Web
  // Audio graph and drives the lips from word-aligned timepoints — the most
  // realistic, truly synced option. Web Speech + our word pulses remain the
  // fallback.
  let remoteTtsAvailable = false;
  try {
    remoteTtsAvailable = await probeTts();
  } catch (err) {
    console.warn("[aera:voice] initial probeTts() threw:", err);
    remoteTtsAvailable = false;
  }
  console.log(`[aera:voice] avatar init: initial remoteTtsAvailable=${remoteTtsAvailable}`);

  const canSpeakText = typeof head.speakText === "function";
  console.log(`[aera:voice] avatar init: canSpeakText (head.speakText exists)=${canSpeakText}`);

  function useRemoteTts(): boolean {
    if (!canSpeakText) {
      console.log("[aera:voice] useRemoteTts: FALSE (head.speakText is not a function — TalkingHead lib didn't expose it)");
      return false;
    }
    if (getPrefs().neuralVoice === false) {
      console.log("[aera:voice] useRemoteTts: FALSE (neuralVoice preference is off — using browser Web Speech)");
      return false;
    }
    // The probe may have failed during a server restart — re-probe lazily
    // (throttled inside remoteTts.ts) so neural voices kick in as soon as
    // the backend is back, without a page reload.
    if (!remoteTtsAvailable) {
      console.log("[aera:voice] useRemoteTts: remoteTtsAvailable=false, triggering a re-probe in the background...");
      void probeTts().then((ok) => {
        console.log(`[aera:voice] re-probe result: ${ok ? "now AVAILABLE" : "still unavailable"}`);
        if (ok) remoteTtsAvailable = true;
      });
    }
    console.log(`[aera:voice] useRemoteTts: ${remoteTtsAvailable} (engine preference: ${getPrefs().voiceEngine ?? "(unset, defaults to auto)"})`);
    return remoteTtsAvailable;
  }

  /** Forces the mouth fully closed after speech (jawOpen is a standard TalkingHead fixed value). */
  function closeMouth() {
    releaseViseme();
    try {
      head.setFixedValue?.("jawOpen", 0);
    } catch {
      /* some rigs lack jawOpen; ignore */
    }
  }

  /**
   * Resolves once TalkingHead's speech queue and audio playlist drain.
   * graceMs: how long the engine must be quiet before resolving — this
   * absorbs the async window between speakText() and the audio actually
   * being queued, so a brand-new stream isn't finished before it starts.
   */
  function waitForSilence(graceMs = 0, moreComing?: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const started = performance.now();
      let lastBusySeenAt = performance.now();
      const tick = () => {
        if (moreComing?.()) {
          window.setTimeout(tick, 200);
          return;
        }
        const busy =
          head.isSpeaking === true ||
          (head.speechQueue?.length ?? 0) > 0 ||
          (head.audioPlaylist?.length ?? 0) > 0 ||
          head.isAudioPlaying === true;
        if (busy) lastBusySeenAt = performance.now();
        const quietLongEnough = performance.now() - lastBusySeenAt >= graceMs;
        const timedOut = performance.now() - started > 120000;
        if ((!busy && quietLongEnough) || timedOut) {
          resolve();
        } else {
          window.setTimeout(tick, 200);
        }
      };
      tick();
    });
  }

  function remoteSpeechOptions(
    text: string,
    lang: SttLang,
    mood: Emotion | null | undefined,
    rate?: number,
    intensity?: number
  ) {
    const prefs = getPrefs();
    const gender = prefs.gender ?? prefs.avatar?.gender ?? null;
    // TalkingHead's speakText() builds its own request body and has no way to
    // pass a custom "engine" field, so the chosen engine (Kokoro/Edge/Browser)
    // is encoded on the endpoint URL itself and re-applied before every
    // utterance — otherwise the server always falls back to its own default
    // ("auto" → try Kokoro first) and the Settings toggle has no effect.
    const engine = prefs.voiceEngine && prefs.voiceEngine !== "browser" ? prefs.voiceEngine : "auto";
    // Same trick for emotion-driven prosody: the detected mood's pitch/volume
    // deltas ride on the endpoint URL as query params (pitchHz/volumePct) so
    // the server can apply them without having to reverse-engineer how the
    // TalkingHead library maps ttsPitch/ttsVolume into its request body.
    const resolvedEmotion = mood ?? detectMood(text);
    const resolvedIntensity = intensity ?? (mood ? 1 : detectMoodWithIntensity(text).intensity);
    const prosody = emotionProsody(resolvedEmotion, resolvedIntensity);
    console.log(`[aera:voice] remoteSpeechOptions: routing to engine="${engine}" (prefs.voiceEngine="${prefs.voiceEngine}") via /api/tts?engine=${engine}`);
    try {
      (head as unknown as { ttsEndpoint?: string }).ttsEndpoint =
        `/api/tts?engine=${engine}&pitchHz=${Math.round(prosody.pitchHz)}&volumePct=${Math.round(prosody.volumePct)}`;
    } catch {
      /* library internals may change; endpoint just stays on its default */
    }
    return {
      ttsLang: lang,
      ttsVoice: resolveTtsVoice(lang, gender, prefs.voiceEngine),
      ttsRate: (rate ?? prefs.rate ?? 1.02) * prosody.rateMult,
      avatarMood: MOOD_BY_EMOTION[resolvedEmotion] ?? "neutral",
      avatarMute: false,
    };
  }

  function stopRemoteSpeech() {
    try {
      head.stopSpeaking?.();
    } catch {
      /* ignore */
    }
    try {
      head.pauseSpeaking?.();
    } catch {
      /* ignore */
    }
  }

  function setListening(_v: boolean) {
    /* handled via CSS state on the widget; TalkingHead has no listening pose */
  }
  function setThinking(_v: boolean) {
    /* same as above */
  }
  function setMouthOpen(_v: number) {
    /* no-op: visemes below drive the mouth, not a single scalar */
  }

  function resumeAudio() {
    try {
      if (head.audioCtx && head.audioCtx.state === "suspended") void head.audioCtx.resume();
    } catch {
      /* ignore */
    }
  }
  resumeAudio();

  const canDriveVisemes = typeof head.setFixedValue === "function";
  let currentViseme: string | null = null;
  let mouthTimer: number | undefined;

  function applyViseme(name: string, value: number) {
    if (!canDriveVisemes) return;
    try {
      if (currentViseme && currentViseme !== name) head.setFixedValue?.(currentViseme, null);
      head.setFixedValue?.(name, value);
      currentViseme = name;
    } catch {
      /* if a given viseme name doesn't exist on this rig, just skip it */
    }
  }
  function releaseViseme() {
    if (!canDriveVisemes || !currentViseme) return;
    try {
      head.setFixedValue?.(currentViseme, null);
    } catch {
      /* ignore */
    }
    currentViseme = null;
  }
  // --- word-driven lip sync ------------------------------------------------
  // When the speech engine reports a word boundary we mouth that word's
  // actual viseme (vowels open the mouth, "m"/"b"/"p" round the lips, etc.)
  // instead of a random shape. The timer below is only a fallback for
  // engines/browsers that never fire boundary events.
  const LATIN_WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]+/g;

  const VOWEL_VISEMES: Record<string, string> = {
    a: "viseme_aa",
    e: "viseme_E",
    i: "viseme_I",
    o: "viseme_O",
    u: "viseme_U",
    y: "viseme_E",
  };

  const CONSONANT_VISEMES: Record<string, string> = {
    b: "viseme_PP",
    m: "viseme_PP",
    p: "viseme_PP",
    w: "viseme_PP",
    f: "viseme_FF",
    v: "viseme_FF",
    t: "viseme_DD",
    d: "viseme_DD",
    k: "viseme_kk",
    g: "viseme_kk",
    c: "viseme_kk",
    q: "viseme_kk",
    x: "viseme_kk",
    n: "viseme_nn",
    l: "viseme_nn",
    r: "viseme_RR",
    s: "viseme_SS",
    z: "viseme_SS",
    j: "viseme_CH",
  };

  function visemeForWord(word: string): string {
    const letters = word.toLowerCase().replace(/[^a-z]/g, "");
    if (!letters) return VISEME_CYCLE[Math.floor(Math.random() * VISEME_CYCLE.length)];
    if (/th/.test(letters)) return "viseme_TH";
    if (/ch|sh/.test(letters)) return "viseme_CH";
    const vowel = letters.match(/[aeiouy]/);
    if (vowel) return VOWEL_VISEMES[vowel[0]] ?? "viseme_aa";
    return CONSONANT_VISEMES[letters[0]] ?? VISEME_CYCLE[Math.floor(Math.random() * VISEME_CYCLE.length)];
  }

  function wordAtChar(text: string, charIndex: number | undefined): string | undefined {
    if (charIndex === undefined || charIndex < 0) return undefined;
    LATIN_WORD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LATIN_WORD_RE.exec(text))) {
      if (charIndex >= m.index && charIndex < m.index + m[0].length) return m[0];
    }
    return undefined;
  }

  function pulseWord(word?: string) {
    const name = word ? visemeForWord(word) : VISEME_CYCLE[Math.floor(Math.random() * VISEME_CYCLE.length)];
    applyViseme(name, 0.5 + Math.random() * 0.45);
  }

  const canGesture = typeof head.playGesture === "function";
  const canMood = typeof head.setMood === "function";
  const canDriveGaze = typeof head.setFixedValue === "function";

  let activeStream: { abort: () => void } | null = null;
  let gazeActive = false;

  // ARKit eye-look blend shapes, present on the GLBs this app loads (see
  // FALLBACK_AVATARS / the ARKit+Oculus visemes morph target list above).
  // Best-effort: if a given model lacks one of these, setFixedValue on an
  // unknown name is a harmless no-op in TalkingHead, so this degrades
  // gracefully instead of throwing.
  const GAZE_SHAPES = [
    "eyeLookInLeft", "eyeLookOutLeft", "eyeLookUpLeft", "eyeLookDownLeft",
    "eyeLookInRight", "eyeLookOutRight", "eyeLookUpRight", "eyeLookDownRight",
  ] as const;

  function clearGazeShapes() {
    for (const shape of GAZE_SHAPES) head.setFixedValue?.(shape, null);
  }

  /** nx/ny normalized -1..1. Drives eye-look blend shapes toward the
   *  target point; pass null to release and let TalkingHead's own idle
   *  eye-contact behavior (avatarIdleEyeContact) take back over. */
  function setGazeTarget(nx: number | null, ny = 0) {
    if (!canDriveGaze) return;
    try {
      if (nx === null) {
        if (gazeActive) {
          gazeActive = false;
          clearGazeShapes();
        }
        return;
      }
      gazeActive = true;
      const x = Math.max(-1, Math.min(1, nx));
      const y = Math.max(-1, Math.min(1, ny));
      // Right/left eyes look the *same* direction in world space, which
      // means opposite in/out blend shapes per eye.
      head.setFixedValue?.("eyeLookOutLeft", x > 0 ? x : null);
      head.setFixedValue?.("eyeLookInLeft", x < 0 ? -x : null);
      head.setFixedValue?.("eyeLookInRight", x > 0 ? x : null);
      head.setFixedValue?.("eyeLookOutRight", x < 0 ? -x : null);
      head.setFixedValue?.("eyeLookUpLeft", y > 0 ? y : null);
      head.setFixedValue?.("eyeLookDownLeft", y < 0 ? -y : null);
      head.setFixedValue?.("eyeLookUpRight", y > 0 ? y : null);
      head.setFixedValue?.("eyeLookDownRight", y < 0 ? -y : null);
    } catch (err) {
      console.warn("[aera] gaze tracking failed:", err);
    }
  }

  let lastEmotionIntensity = 1;
  function setEmotion(e: Emotion, intensity = 1) {
    lastEmotionIntensity = Math.max(0, Math.min(1, intensity));
    if (!canMood) return;
    try {
      // TalkingHead's setMood has no intensity parameter of its own — the
      // magnitude side of the blend is expressed through gesture speed/
      // duration/transition time in animateForSpeech() below, which reads
      // lastEmotionIntensity. Below a low threshold we stay on "neutral"
      // rather than snapping to the full named mood, so a barely-detected
      // emotion doesn't still fully repaint the face.
      const mood = lastEmotionIntensity < 0.3 ? "neutral" : MOOD_BY_EMOTION[e] ?? "neutral";
      head.setMood?.(mood);
    } catch (err) {
      console.warn("[aera] setMood failed:", err);
    }
  }

  let appliedAppearanceKey: string | null = null;
  function setAppearance(a: AvatarAppearance) {
    const key = `${a.skin}\u0000${a.hair}\u0000${a.outfit}\u0000${a.eye}`;
    if (key === appliedAppearanceKey) return;
    appliedAppearanceKey = key;
    try {
      const scene = head.scene as unknown as { traverse?: (cb: (obj: unknown) => void) => void } | null | undefined;
      if (!scene?.traverse) return;
      scene.traverse((obj) => {
        const mesh = obj as { material?: unknown; name?: string };
        const mat = mesh.material as { name?: string; color?: { set: (c: THREE.Color) => void } } | null | undefined;
        if (!mat || typeof mat.color?.set !== "function") return;
        const name = (mat.name || mesh.name || "").toLowerCase();
        const hex = /skin|face|head/.test(name)
          ? a.skin
          : /hair|brow|eyebrow/.test(name)
            ? a.hair
            : /cloth|dress|outfit|top|shirt|jacket|coat|denim|jeans|pants|skirt|torso|sweater|sock|shoe|boot|body|sleeve|collar|necklace/.test(name)
              ? a.outfit
              : /eye|pupil|iris|glasses/.test(name)
                ? a.eye
                : null;
        if (hex) mat.color.set(new THREE.Color(hex));
      });
    } catch (err) {
      console.warn("[aera] avatar appearance tint failed:", err);
    }
  }
  setAppearance(getPrefs().appearance ?? DEFAULT_APPEARANCE);
  startIdleGestures();

  function animateForSpeech(
    text: string,
    approxDurationSec: number,
    mood: Emotion | null | undefined,
    intensity?: number
  ) {
    const emotion = mood ?? detectMood(text);
    const detectedIntensity = intensity ?? (mood ? 1 : detectMoodWithIntensity(text).intensity);
    try {
      setEmotion(emotion, detectedIntensity);
    } catch (err) {
      console.warn("[aera] setMood failed:", err);
    }
    try {
      if (canGesture) {
        // Gesture speed and transition snappiness scale continuously with
        // intensity instead of a hardcoded "excited only" special case —
        // any strongly-felt emotion now plays quicker, punchier gestures,
        // and a mild one plays a slower, gentler version of the same
        // gesture rather than the full-strength pose.
        const speedMult = 1.35 - detectedIntensity * 0.6; // ~0.75 at full intensity, ~1.1 at low
        const dur = Math.min(4.5, Math.max(1.6, approxDurationSec * 0.6 * speedMult));
        const transitionMs = Math.round(450 - detectedIntensity * 200); // snappier at high intensity
        if (detectedIntensity < 0.35 && canGesture) {
          // Low intensity: prefer a subtler micro-gesture over the full one.
          const gesture = MICRO_GESTURES[Math.floor(Math.random() * MICRO_GESTURES.length)];
          head.playGesture?.(gesture, dur, Math.random() < 0.5, transitionMs);
        } else {
          const gesture = pickGesture(text, emotion);
          head.playGesture?.(gesture, dur, Math.random() < 0.5, transitionMs);
        }
      }
    } catch (err) {
      console.warn("[aera] playGesture failed:", err);
    }
  }

  function resetAnimationState() {
    try {
      if (canMood) head.setMood?.("neutral");
    } catch (err) {
      console.warn("[aera] setMood(neutral) failed:", err);
    }
    try {
      if (canGesture) head.stopGesture?.(400);
    } catch (err) {
      console.warn("[aera] stopGesture failed:", err);
    }
  }

  /**
   * Streaming speech: appends short text chunks as they arrive without
   * cancelling what's already speaking. `done` resolves once every appended
   * utterance has finished, so callers can await it before going idle.
   */
  function startStream(opts: { lang?: SttLang } = {}): SpeechStreamHandle {
    abortActiveStream();
    speakingNow = true;
    stopIdleGestures();
    resumeAudio();
    window.speechSynthesis.cancel();
    stopRemoteSpeech();
    window.clearInterval(mouthTimer);
    releaseViseme();

    const prefs = getPrefs();
    let settled = false;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const finishAll = () => {
      if (settled) return;
      settled = true;
      if (activeStream === stream) activeStream = null;
      window.clearInterval(mouthTimer);
      closeMouth();
      resetAnimationState();
      speakingNow = false;
      startIdleGestures();
      resolveDone();
    };

    // ---- remote (server neural voices): TalkingHead fetches audio per
    // sentence and lip-syncs from word-aligned timepoints ----
    if (useRemoteTts()) {
      console.log("[aera:voice] startStream: using REMOTE neural TTS path");
      let pendingText = "";
      let flushTimer: number | undefined;
      let speechStarted = false;
      let waiting = false;
      let firstChunkAt = 0;
      // true between speakText() and the audio actually starting to play —
      // prevents waitForSilence resolving during the async TTS fetch window
      let audioInFlight = false;

      // If the reply turns out to be empty (no deltas ever appended), don't
      // let the stream's `done` promise hang forever.
      const noSpeechWatchdog = window.setTimeout(() => {
        if (!speechStarted && !settled) finishAll();
      }, 20000);

      const startWaiting = () => {
        if (waiting || settled) return;
        waiting = true;
        void waitForSilence(
          1200,
          () => pendingText.length > 0 || flushTimer !== undefined || audioInFlight
        ).then(finishAll);
      };

      const flush = () => {
        flushTimer = undefined;
        if (settled || !pendingText) return;
        const chunk = pendingText;
        pendingText = "";
        speechStarted = true;
        window.clearTimeout(noSpeechWatchdog);
        const lang = resolveSpeechLang(chunk, opts.lang);
        const { emotion: mood, intensity: moodIntensity } = detectMoodWithIntensity(chunk);
        try {
          setEmotion(mood, moodIntensity);
          audioInFlight = true;
          head.speakText?.(chunk, remoteSpeechOptions(chunk, lang, mood, undefined, moodIntensity));
          const watchFlight = window.setInterval(() => {
            if (head.isAudioPlaying === true || head.isSpeaking === true || (head.audioPlaylist?.length ?? 0) > 0) {
              audioInFlight = false;
              window.clearInterval(watchFlight);
            }
          }, 100);
          window.setTimeout(() => {
            audioInFlight = false;
            window.clearInterval(watchFlight);
          }, 10000);
        } catch (err) {
          audioInFlight = false;
          console.warn("[aera] speakText failed:", err);
        }
        // Only start the silence poll after speech is actually queued —
        // otherwise it resolves on the first tick and kills the stream.
        startWaiting();
      };

      // Sentence-aware batching: text is grouped into whole sentences before
      // hitting TTS, so the voice keeps a natural rhythm and never sounds
      // chopped into artificial chunks with awkward pauses.
      const SENTENCE_END_RE = /[.!?…]["')\]]?\s*$/;
      const scheduleFlush = () => {
        if (flushTimer !== undefined || settled) return;
        flushTimer = window.setTimeout(() => {
          flushTimer = undefined;
          if (settled || !pendingText) return;
          const sentenceDone = SENTENCE_END_RE.test(pendingText);
          const sizeCapped = pendingText.length >= 300;
          const timeCapped = Date.now() - firstChunkAt >= 6000;
          if (sentenceDone || sizeCapped || timeCapped) {
            flush();
          } else {
            scheduleFlush();
          }
        }, 250);
      };

      const stream: SpeechStreamHandle = {
        append: (text) => {
          if (settled || !text) return;
          if (!pendingText) firstChunkAt = Date.now();
          // Deltas are raw slices of the model's streamed text and already
          // contain whatever whitespace belongs between them — concatenate
          // directly. Inserting an extra space here used to fracture words
          // across chunk boundaries ("He" + "llo" -> "He llo"), which is
          // what made the voice sound like it was reading word by word.
          pendingText += text;
          scheduleFlush();
        },
        done,
        abort: () => {
          if (settled) return;
          settled = true;
          if (activeStream === stream) activeStream = null;
          window.clearTimeout(flushTimer);
          window.clearTimeout(noSpeechWatchdog);
          stopRemoteSpeech();
          closeMouth();
          resetAnimationState();
          speakingNow = false;
          startIdleGestures();
          resolveDone();
        },
      };
      activeStream = stream;
      return stream;
    }

    // ---- Web Speech streaming: one utterance at a time (pump) so Chrome
    // never drops chunks enqueued while the previous one is starting.
    //
    // Sentence-aware batching: text is grouped into whole sentences before
    // hitting TTS (same approach as the remote-voice branch above) so the
    // voice keeps a natural rhythm. Without this, every append() — which
    // can be as small as a single streamed token/character — fired pump()
    // immediately, so the browser spoke one tiny utterance per chunk and
    // sounded like it was reading character by character.
    console.log("[aera:voice] startStream: falling back to LOCAL browser Web Speech (see [aera:voice] useRemoteTts log above for why)");
    let bufferedText = "";
    let utterBusy = false;
    let pending = 0;
    let flushTimer: number | undefined;
    let firstChunkAt = 0;

    const LOCAL_SENTENCE_END_RE = /[.!?…]["')\]]?\s*$/;

    function speakNow() {
      if (utterBusy || settled || !bufferedText) return;
      const text = bufferedText;
      bufferedText = "";
      const lang = resolveSpeechLang(text, opts.lang);
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = prefs.rate ?? 1.02;
      utter.pitch = 1.0;
      utter.volume = clamp01(prefs.volume ?? 1);
      utter.lang = lang;
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        (prefs.voiceURI ? voices.find((v) => v.voiceURI === prefs.voiceURI) : null) ??
        pickVoice(lang, prefs.gender ?? prefs.avatar?.gender ?? null);
      if (preferred) utter.voice = preferred;

      const { emotion: pumpMood, intensity: pumpIntensity } = detectMoodWithIntensity(text);
      setEmotion(pumpMood, pumpIntensity);
      pending += 1;
      utterBusy = true;
      const finishOne = () => {
        utterBusy = false;
        pending -= 1;
        if (pending <= 0 && bufferedText) {
          // More text arrived while this utterance was playing — apply the
          // same batching check rather than speaking whatever's buffered
          // immediately, so a mid-sentence fragment doesn't become its own
          // tiny utterance either.
          window.setTimeout(pump, 0);
        } else if (pending <= 0) {
          finishAll();
        }
      };
      utter.onstart = () => {
        pulseWord();
        mouthTimer = window.setInterval(() => pulseWord(), 110);
      };
      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) {
          pulseWord(wordAtChar(utter.text, event.charIndex));
        }
      };
      utter.onend = finishOne;
      utter.onerror = finishOne;
      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utter);
    }

    // Decides whether bufferedText is "ready" (ends a sentence, has grown
    // large, or has been waiting long enough) and either speaks it now or
    // reschedules the check — mirrors scheduleFlush() in the remote branch.
    function pump() {
      if (utterBusy || settled || !bufferedText) return;
      const sentenceDone = LOCAL_SENTENCE_END_RE.test(bufferedText);
      const sizeCapped = bufferedText.length >= 300;
      const timeCapped = firstChunkAt > 0 && Date.now() - firstChunkAt >= 4000;
      if (sentenceDone || sizeCapped || timeCapped) {
        window.clearTimeout(flushTimer);
        flushTimer = undefined;
        speakNow();
        return;
      }
      if (flushTimer !== undefined) return;
      flushTimer = window.setTimeout(() => {
        flushTimer = undefined;
        pump();
      }, 250);
    }

    const stream: SpeechStreamHandle = {
      append: (text) => {
        if (settled || !text) return;
        if (!bufferedText) firstChunkAt = Date.now();
        // See the matching comment in the remote-TTS append() above — deltas
        // already carry their own spacing, so concatenate directly instead
        // of forcing a space between every chunk.
        bufferedText += text;
        pump();
      },
      done,
      abort: () => {
        if (settled) return;
        settled = true;
        if (activeStream === stream) activeStream = null;
        window.clearTimeout(flushTimer);
        bufferedText = "";
        window.speechSynthesis.cancel();
        window.clearInterval(mouthTimer);
        closeMouth();
        resetAnimationState();
        speakingNow = false;
        startIdleGestures();
        resolveDone();
      },
    };
    activeStream = stream;
    return stream;
  }

  function abortActiveStream() {
    activeStream?.abort();
    activeStream = null;
  }

  function speak(
    text: string,
    opts: { rate?: number; lang?: SttLang; mood?: Emotion | null; intensity?: number } = {}
  ): Promise<void> {
    return new Promise((resolve) => {
      abortActiveStream();
      speakingNow = true;
      stopIdleGestures();
      resumeAudio();
      window.speechSynthesis.cancel();
      stopRemoteSpeech();
      window.clearInterval(mouthTimer);
      releaseViseme();

      const prefs = getPrefs();
      const effectiveLang = resolveSpeechLang(text, opts.lang);
      const detectedMood = detectMoodWithIntensity(text);
      const mood = opts.mood ?? detectedMood.emotion;
      const moodIntensity = opts.intensity ?? (opts.mood ? 1 : detectedMood.intensity);

      // ---- remote neural voice: TalkingHead plays the audio and lip-syncs ----
      if (useRemoteTts()) {
        console.log("[aera:voice] speak(): using REMOTE neural TTS path");
        setEmotion(mood, moodIntensity);
        // speakText fetches audio asynchronously; until the audio actually
        // starts playing the head looks "quiet", so without this guard
        // waitForSilence would resolve during the fetch and the auto-listen
        // mic would open while the voice is still talking (echo loop).
        let audioInFlight = false;
        try {
          head.speakText?.(text, remoteSpeechOptions(text, effectiveLang, mood, opts.rate, moodIntensity));
          audioInFlight = true;
          const watchFlight = window.setInterval(() => {
            if (head.isAudioPlaying === true || head.isSpeaking === true || (head.audioPlaylist?.length ?? 0) > 0) {
              audioInFlight = false;
              window.clearInterval(watchFlight);
            }
          }, 100);
          window.setTimeout(() => {
            audioInFlight = false;
            window.clearInterval(watchFlight);
          }, 10000);
        } catch (err) {
          audioInFlight = false;
          console.warn("[aera] speakText failed:", err);
        }
        void waitForSilence(1200, () => audioInFlight).then(() => {
          closeMouth();
          resetAnimationState();
          speakingNow = false;
          startIdleGestures();
          resolve();
        });
        return;
      }

      console.log("[aera:voice] speak(): falling back to LOCAL browser Web Speech (see [aera:voice] useRemoteTts log above for why)");
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = opts.rate ?? prefs.rate ?? 1.02;
      utter.pitch = 1.0;
      utter.volume = clamp01(prefs.volume ?? 1);
      utter.lang = effectiveLang;

      const voices = window.speechSynthesis.getVoices();
      const preferred =
        (prefs.voiceURI ? voices.find((v) => v.voiceURI === prefs.voiceURI) : null) ??
        pickVoice(effectiveLang, prefs.gender ?? prefs.avatar?.gender ?? null);
      if (preferred) utter.voice = preferred;

      const words = text.split(/\s+/).filter(Boolean).length;
      animateForSpeech(text, Math.max(1.2, words / 2.6), opts.mood, opts.intensity);

      const finish = () => {
        window.clearInterval(mouthTimer);
        closeMouth();
        resetAnimationState();
        speakingNow = false;
        startIdleGestures();
        resolve();
      };

      utter.onstart = () => {
        pulseWord();
        mouthTimer = window.setInterval(() => pulseWord(), 110);
      };
      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) {
          pulseWord(wordAtChar(utter.text, event.charIndex));
        }
      };
      utter.onend = finish;
      utter.onerror = finish;

      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    abortActiveStream();
    speakingNow = false;
    startIdleGestures();
    window.speechSynthesis.cancel();
    stopRemoteSpeech();
    window.clearInterval(mouthTimer);
    closeMouth();
    resetAnimationState();
    try {
      head.stopSpeaking?.();
    } catch {
      /* ignore */
    }
  }

  function dispose() {
    disposed = true;
    stopIdleGestures();
    stopSpeaking();
    // TalkingHead appends its canvas to the container but never removes it
    // or tears down its render loop — without this, switching avatars would
    // leave the old canvas stacked on top and the new avatar invisible.
    try {
      head.stop?.();
    } catch {
      /* ignore */
    }
    try {
      head.renderer?.dispose?.();
    } catch {
      /* ignore */
    }
    try {
      const canvas = head.renderer?.domElement as HTMLElement | undefined;
      if (canvas && canvas.parentElement === container) container.removeChild(canvas);
    } catch {
      /* ignore */
    }
    try {
      void head.audioCtx?.close?.();
    } catch {
      /* ignore */
    }
  }

  function duckSpeaking(_factor: number) {
    // TalkingHead plays TTS audio through an internal Web Audio graph with
    // no exposed gain node, so there's no safe way to lower its volume
    // in-flight — this path intentionally no-ops rather than reaching into
    // undocumented internals. (The procedural avatar's engine does support
    // real ducking, since we own its audio pipeline directly.)
  }

  function restoreSpeaking() {
    /* see duckSpeaking above */
  }

  return {
    mode: "real",
    setMouthOpen,
    setListening,
    setThinking,
    setEmotion,
    setAppearance,
    setGazeTarget,
    startStream,
    speak,
    stopSpeaking,
    duckSpeaking,
    restoreSpeaking,
    resumeAudio,
    dispose,
  };
}