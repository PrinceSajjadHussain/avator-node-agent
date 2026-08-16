import type { AvatarHandle, SttLang } from "../types";

const TALKINGHEAD_MODULE_URL = "https://cdn.jsdelivr.net/gh/met4citizen/TalkingHead@1.7/modules/talkinghead.mjs";

/**
 * Minimal surface of the TalkingHead class actually used here. The real
 * library ships no published types, and several members (renderer/scene/
 * audioCtx, setFixedValue) are documented-but-informal internals, so this
 * interface is intentionally narrow rather than `any`.
 */
interface TalkingHeadOptions {
  ttsEndpoint: null;
  lipsyncModules: string[];
  lipsyncLang: string;
  cameraView: string;
  cameraRotateEnable: boolean;
  cameraPanEnable: boolean;
  cameraZoomEnable: boolean;
  avatarMood: string;
  modelFPS: number;
}

interface ShowAvatarOptions {
  url: string;
  body: string;
  lipsyncLang: string;
}

interface ThreeRendererLike {
  setClearColor?: (color: number, alpha: number) => void;
  domElement?: HTMLElement;
}
interface ThreeSceneLike {
  background: unknown;
  environment: unknown;
}

interface TalkingHeadInstance {
  renderer?: ThreeRendererLike;
  scene?: ThreeSceneLike;
  audioCtx?: { state: string; resume: () => Promise<void> };
  showAvatar: (opts: ShowAvatarOptions) => Promise<void>;
  setFixedValue?: (name: string, value: number | null) => void;
  playGesture?: (name: string, seconds: number, mirror: boolean, transitionMs: number) => void;
  stopGesture?: (transitionMs: number) => void;
  setMood?: (mood: string) => void;
  stopSpeaking?: () => void;
}

interface TalkingHeadCtor {
  new (container: HTMLElement, opts: TalkingHeadOptions): TalkingHeadInstance;
}

interface TalkingHeadModule {
  TalkingHead: TalkingHeadCtor;
}

/**
 * Real humanoid avatar candidates, tried in order. GLB files with
 * Mixamo-compatible rigs + ARKit/Oculus viseme blend shapes, which is
 * what TalkingHead needs to animate a face and lip-sync.
 */
const AVATAR_CANDIDATES: { url: string; body: string }[] = [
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
const GESTURES = ["handup", "index", "ok", "thumbup", "side", "shrug"];

function resolveSpeechLang(text: string, requestedLang: SttLang | undefined): SttLang {
  if (URDU_ARABIC_SCRIPT_RE.test(text)) return "ur-PK";
  return requestedLang || "en-US";
}

function pickVoice(lang: SttLang): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  if (lang.startsWith("ur")) {
    return (
      voices.find((v) => /^ur/i.test(v.lang)) ||
      voices.find((v) => /^hi/i.test(v.lang)) ||
      voices.find((v) => /^ar/i.test(v.lang)) ||
      voices.find((v) => v.default) ||
      voices[0]
    );
  }
  return (
    voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name)) ||
    voices.find((v) => /^en/i.test(v.lang)) ||
    voices.find((v) => v.default) ||
    voices[0]
  );
}

function detectMood(text: string): string {
  if (/[!]|great|awesome|zabardast|khushi|amazing|love it|excited|😄|😊|😁/i.test(text)) return "happy";
  if (/sorry|unfortunately|sad|afsos|dukh|😢|😞/i.test(text)) return "sad";
  return "neutral";
}

function pickGesture(text: string): string {
  if (/\?/.test(text)) return "shrug";
  if (/[!]/.test(text) || /great|awesome|yes|zaroor|zabardast/i.test(text)) return "thumbup";
  if (/\b(one|first|point|ye|yeh|this)\b/i.test(text)) return "index";
  return GESTURES[Math.floor(Math.random() * GESTURES.length)];
}

/** Preferred voice / speech rate, settable from the settings panel at runtime. */
export interface SpeechPreferences {
  voiceURI: string | null;
  rate: number;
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
    ttsEndpoint: null,
    lipsyncModules: ["en"],
    lipsyncLang: "en",
    cameraView: "mid",
    cameraRotateEnable: true,
    cameraPanEnable: false,
    cameraZoomEnable: true,
    avatarMood: "neutral",
    modelFPS: 30,
  });

  let lastError: unknown = null;
  let loaded = false;
  for (const candidate of AVATAR_CANDIDATES) {
    try {
      await head.showAvatar({ url: candidate.url, body: candidate.body, lipsyncLang: "en" });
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
  function pulseMouth() {
    const name = VISEME_CYCLE[Math.floor(Math.random() * VISEME_CYCLE.length)];
    applyViseme(name, 0.55 + Math.random() * 0.4);
  }

  const canGesture = typeof head.playGesture === "function";
  const canMood = typeof head.setMood === "function";

  function animateForSpeech(text: string, approxDurationSec: number) {
    try {
      if (canMood) head.setMood?.(detectMood(text));
    } catch (err) {
      console.warn("[aera] setMood failed:", err);
    }
    try {
      if (canGesture) {
        const gesture = pickGesture(text);
        const dur = Math.min(4.5, Math.max(1.6, approxDurationSec * 0.6));
        head.playGesture?.(gesture, dur, Math.random() < 0.5, 300);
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

  function speak(text: string, opts: { rate?: number; lang?: SttLang } = {}): Promise<void> {
    return new Promise((resolve) => {
      resumeAudio();
      window.speechSynthesis.cancel();
      window.clearInterval(mouthTimer);

      const prefs = getPrefs();
      const effectiveLang = resolveSpeechLang(text, opts.lang);
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = opts.rate ?? prefs.rate ?? 1.02;
      utter.pitch = 1.0;
      utter.lang = effectiveLang;

      const voices = window.speechSynthesis.getVoices();
      const preferred =
        (prefs.voiceURI ? voices.find((v) => v.voiceURI === prefs.voiceURI) : null) ?? pickVoice(effectiveLang);
      if (preferred) utter.voice = preferred;

      const words = text.split(/\s+/).filter(Boolean).length;
      animateForSpeech(text, Math.max(1.2, words / 2.6));

      const finish = () => {
        window.clearInterval(mouthTimer);
        releaseViseme();
        resetAnimationState();
        resolve();
      };

      utter.onstart = () => {
        pulseMouth();
        mouthTimer = window.setInterval(pulseMouth, 110);
      };
      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) pulseMouth();
      };
      utter.onend = finish;
      utter.onerror = finish;

      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    window.speechSynthesis.cancel();
    window.clearInterval(mouthTimer);
    releaseViseme();
    resetAnimationState();
    try {
      head.stopSpeaking?.();
    } catch {
      /* ignore */
    }
  }

  function dispose() {
    stopSpeaking();
  }

  return { mode: "real", setMouthOpen, setListening, setThinking, speak, stopSpeaking, resumeAudio, dispose };
}
