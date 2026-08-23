/** Discriminated union for the widget/avatar's current interaction state. */
export type WidgetState =
  | { kind: "idle" }
  | { kind: "listening" }
  | { kind: "thinking" }
  | { kind: "speaking" }
  | { kind: "error"; message: string };

export type WidgetStateKind = WidgetState["kind"];

export const STATE_META: Record<WidgetStateKind, { icon: string; label: string }> = {
  idle: { icon: "◎", label: "IDLE" },
  listening: { icon: "◐", label: "LISTENING" },
  thinking: { icon: "◑", label: "THINKING" },
  speaking: { icon: "●", label: "SPEAKING" },
  error: { icon: "◆", label: "ERROR" },
};

export type SttLang = "en-US" | "ur-PK" | "hi-IN" | "ar-SA" | "es-ES";

/** Speech-recognition / TTS languages offered in the UI. */
export const STT_LANGS: { code: SttLang; label: string; note?: string }[] = [
  { code: "en-US", label: "English" },
  { code: "ur-PK", label: "Urdu (اردو)", note: "Best on Chrome/Edge desktop." },
  { code: "hi-IN", label: "Hindi (हिन्दी)", note: "Best on Chrome/Edge desktop." },
  { code: "ar-SA", label: "Arabic (العربية)", note: "Best on Chrome/Edge desktop." },
  { code: "es-ES", label: "Spanish (Español)" },
];

/** Conversation personas; the server swaps its system prompt for these. */
export type PersonaId = "companion" | "tutor" | "interviewer" | "urdu-teacher";

export const PERSONA_META: Record<PersonaId, { label: string; hint: string }> = {
  companion: { label: "Companion", hint: "Warm, casual conversation." },
  tutor: { label: "Tutor", hint: "Explains concepts step by step." },
  interviewer: { label: "Interviewer", hint: "Runs a one-question-at-a-time interview." },
  "urdu-teacher": { label: "Urdu teacher", hint: "Teaches Urdu conversationally." },
};

/** Industry vertical mode; layered on top of PersonaId on the server (see server/verticals.js). */
export type VerticalId = "none" | "support" | "healthcare" | "retail" | "education" | "hr";

export const VERTICAL_META: Record<VerticalId, { label: string; hint: string }> = {
  none: { label: "General", hint: "No industry-specific behavior." },
  support: { label: "Customer Support", hint: "Help-desk scope, clean escalation." },
  healthcare: { label: "Healthcare", hint: "Patient intake/education, forced disclaimer." },
  retail: { label: "Retail", hint: "Shopping assistant, catalog-grounded." },
  education: { label: "Education", hint: "Tutoring — guides instead of just answering." },
  hr: { label: "HR / Internal", hint: "Employee policy Q&A, escalates sensitive cases." },
};

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

/** A persona built via the no-code Persona Builder (see server/personas.js). */
export interface CustomPersona {
  id: string;
  name: string;
  role: string;
  tone: string;
  rules: string[];
  boundaries: string[];
  openingLine: string;
  vertical: VerticalId | string;
  createdAt: number;
  updatedAt: number;
}

export const TONE_PRESETS = ["warm", "professional", "playful", "direct", "gentle", "energetic", "calm", "witty"] as const;

export interface ChatTurn {
  role: "user" | "agent";
  text: string;
  ts: number;
  toolCalls?: ToolCall[];
}

/** One entry on the voice-activity timeline: who spoke (or typed) and when. */
export type TimelineEntry =
  | { id: number; kind: "user-voice"; time: number; text?: string }
  | { id: number; kind: "avatar-voice"; time: number; text?: string }
  | { id: number; kind: "typed"; time: number; text: string };

export type AvatarMode = "real" | "procedural";

/** Emotional tone of the avatar, usually derived from the agent's reply. */
export type Emotion = "neutral" | "happy" | "sad" | "angry" | "surprised" | "thinking" | "excited" | "confused";

/** Colors for the avatar's appearance (skin, hair, outfit, eyes) as hex strings. */
export interface AvatarAppearance {
  skin: string;
  hair: string;
  outfit: string;
  eye: string;
}

export const DEFAULT_APPEARANCE: AvatarAppearance = {
  skin: "#ffdfc4",
  hair: "#4a2f1d",
  outfit: "#e8e8ee",
  eye: "#5a8fc2",
};

/** Mic interaction: tap once to start/stop, or press-and-hold while talking. */
export type MicMode = "toggle" | "hold";

/** Push-to-talk keyboard shortcuts offered in settings. */
export const PTT_KEYS = ["Space", "Enter", "Ctrl+Space", "Alt+Space", "KeyC", "KeyM", "F9"] as const;
export type PttKey = (typeof PTT_KEYS)[number];

export function parsePttKey(key: string): { code: string; ctrl: boolean; alt: boolean; shift: boolean } {
  const parts = key.split("+");
  return {
    code: parts[parts.length - 1],
    ctrl: parts.includes("Ctrl"),
    alt: parts.includes("Alt"),
    shift: parts.includes("Shift"),
  };
}

/**
 * Handle for speaking text as it streams in. Utterances are enqueued (never
 * cancelling the current one), and `done` resolves when everything that was
 * appended has finished speaking.
 */
export interface SpeechStreamHandle {
  append: (text: string, opts?: { lang?: SttLang; mood?: Emotion | null; intensity?: number }) => void;
  done: Promise<void>;
  abort: () => void;
}

export interface AvatarHandle {
  mode: AvatarMode;
  setListening: (v: boolean) => void;
  setThinking: (v: boolean) => void;
  setMouthOpen: (v: number) => void;
  /** intensity (0..1, default 1) blends how strongly the emotion reads —
   *  gesture speed and expression magnitude scale together with it,
   *  rather than the avatar snapping discretely between fixed poses. */
  setEmotion: (e: Emotion, intensity?: number) => void;
  setAppearance: (a: AvatarAppearance) => void;
  startStream: (opts?: { lang?: SttLang }) => SpeechStreamHandle;
  speak: (text: string, opts?: { rate?: number; lang?: SttLang; mood?: Emotion | null; intensity?: number }) => Promise<void>;
  stopSpeaking: () => void;
  /**
   * Barge-in polish: temporarily lower speaking volume (0-1 multiplier on
   * top of the user's own volume setting) instead of an instant hard cut,
   * while the app is still confirming whether the user really started
   * talking. Call restoreSpeaking() if it turns out to be a false alarm.
   * No-ops safely on engines that can't control in-flight audio volume.
   */
  duckSpeaking: (factor: number) => void;
  restoreSpeaking: () => void;
  resumeAudio: () => void;
  /**
   * Gaze tracking: nx/ny are normalized -1..1 offsets from center (e.g. of
   * the avatar stage, or of a detected face in a webcam frame). Pass null
   * to release the gaze and let the avatar fall back to its own idle-look
   * behavior. Implementations should no-op safely if gaze isn't supported.
   */
  setGazeTarget: (nx: number | null, ny?: number) => void;
  dispose: () => void;
}

export interface AvatarSettings {
  voiceURI: string | null;
  rate: number;
  reducedMotion: boolean;
}

/** Voice tone that naturally matches an avatar (or a specific voice). */
export type AvatarGender = "female" | "male";

/**
 * One selectable 3D avatar preset. The `baseline`/`retarget` bits are
 * TalkingHead tweaks straight from the official siteconfig.js, applied when
 * the GLB is shown so each model looks right out of the box.
 */
export interface AvatarPreset {
  id: string;
  label: string;
  gender: AvatarGender;
  url: string;
  body: "M" | "F";
  baseline?: Record<string, number>;
  retarget?: Record<string, unknown>;
}

// CDN avatars (TalkingHead official models) — commented out per request,
// local bundled models below are used instead. Keep for future reference.
// const TALKINGHEAD_AVATAR_URL = "https://cdn.jsdelivr.net/gh/met4citizen/TalkingHead@main/avatars";
//
// const RPM_AVATAR_URL =
//   "https://models.readyplayer.me/64bfa15f0e72c63d7c3934a6.glb?morphTargets=ARKit,Oculus+Visemes,mouthOpen,mouthSmile,eyesClosed,eyesLookUp,eyesLookDown&textureSizeLimit=1024&textureFormat=png";

export const AVATAR_PRESETS: AvatarPreset[] = [
  {
    id: "denim-boy",
    label: "Denim Boy",
    gender: "male",
    url: "/avatarsdk.glb",
    body: "M",
    baseline: { headRotateX: -0.04, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
    retarget: {
      Neck: { z: -0.01, rx: -0.15 },
      Neck1: { z: -0.01, rx: -0.15 },
      Neck2: { z: -0.01, rx: -0.15 },
      LeftShoulder: { rz: -0.3 },
      RightShoulder: { rz: 0.3 },
      scaleToEyesLevel: 1.0,
      origin: { y: -0.1 },
    },
  },
  {
    id: "white-girl",
    label: "White Girl",
    gender: "female",
    url: "/brunette.glb",
    body: "F",
    baseline: { headRotateX: -0.02, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
  },
  {
    id: "realistic-boy",
    label: "Realistic Boy",
    gender: "male",
    url: "/mpboy.glb",
    body: "M",
    baseline: { headRotateX: -0.02, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
    retarget: {
      Neck: { z: -0.01, rx: -0.15 },
      scaleToEyesLevel: 1.0,
      origin: { y: -0.1 },
    },
  },
  // { id: "brunette", label: "Brunette", gender: "female", url: `${TALKINGHEAD_AVATAR_URL}/brunette.glb`, body: "F" },
  // { id: "brunette-t", label: "Brunette · T", gender: "female", url: `${TALKINGHEAD_AVATAR_URL}/brunette-t.glb`, body: "F" },
  // {
  //   id: "mpfb",
  //   label: "Maya (MPFB)",
  //   gender: "female",
  //   url: `${TALKINGHEAD_AVATAR_URL}/mpfb.glb`,
  //   body: "F",
  //   baseline: { headRotateX: -0.01, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
  // },
  // {
  //   id: "avaturn",
  //   label: "Ava (Avaturn)",
  //   gender: "female",
  //   url: `${TALKINGHEAD_AVATAR_URL}/avaturn.glb`,
  //   body: "F",
  //   baseline: { headRotateX: -0.05, eyeBlinkLeft: 0.15, eyeBlinkRight: 0.15 },
  //   retarget: {
  //     Hips: { y: 0.03 },
  //     Spine: { y: 0.02 },
  //     Spine1: { y: 0.02, z: 0.01 },
  //     Spine2: { y: 0.02, z: 0.01 },
  //     Neck: { z: 0.02, y: 0.01 },
  //     Head: { z: 0.02 },
  //     LeftShoulder: { rx: -0.5 },
  //     RightShoulder: { rx: -0.5 },
  //     scaleToHipsLevel: 1.0,
  //   },
  // },
  // {
  //   id: "avatarsdk",
  //   label: "Alex (AvatarSDK)",
  //   gender: "male",
  //   url: `${TALKINGHEAD_AVATAR_URL}/avatarsdk.glb`,
  //   body: "M",
  //   baseline: { headRotateX: -0.04, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
  //   retarget: {
  //     Neck: { z: -0.01, rx: -0.15 },
  //     Neck1: { z: -0.01, rx: -0.15 },
  //     Neck2: { z: -0.01, rx: -0.15 },
  //     LeftShoulder: { rz: -0.3 },
  //     RightShoulder: { rz: 0.3 },
  //     scaleToEyesLevel: 1.0,
  //     origin: { y: -0.1 },
  //   },
  // },
  // {
  //   id: "vroid",
  //   label: "Yuki (VRoid)",
  //   gender: "female",
  //   url: `${TALKINGHEAD_AVATAR_URL}/vroid.glb`,
  //   body: "F",
  //   baseline: { headRotateX: -0.1, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
  // },
  // { id: "readyplayerme", label: "Ready Player Me", gender: "female", url: RPM_AVATAR_URL, body: "F" },
];

export const AVATAR_PRESET_BY_ID: Record<string, AvatarPreset> = Object.fromEntries(
  AVATAR_PRESETS.map((p) => [p.id, p])
);

/** Sentinel id for the user-supplied GLB URL avatar. */
export const CUSTOM_AVATAR_ID = "custom";

export function isCustomAvatarId(id: string): boolean {
  return id === CUSTOM_AVATAR_ID;
}

export function isValidGlbUrl(url: string): boolean {
  try {
    const u = new URL(url, window.location.href);
    return (
      (u.protocol === "https:" || u.protocol === "http:" || u.protocol === "file:") &&
      /\.glb(?:\?|$)/i.test(u.pathname)
    );
  } catch {
    return false;
  }
}

/** TTS engine selection: Kokoro-82M, Edge neural, or browser-native. */
export type VoiceEngine = "kokoro" | "edge" | "browser";

export const VOICE_ENGINE_META: Record<VoiceEngine, { label: string; hint: string }> = {
  kokoro: { label: "Kokoro (local AI)", hint: "82M-param model, runs locally" },
  edge: { label: "Edge Neural", hint: "Microsoft Edge free neural voices" },
  browser: { label: "Browser built-in", hint: "OS speech synthesis" },
};

/** Kokoro-82M voice presets per language. */
export const KOKORO_VOICES: Record<string, { female: string[]; male: string[] }> = {
  "en-US": {
    female: ["af_heart", "af_bella", "af_nicole", "af_sarah", "af_sky", "af_nova", "af_aoede", "af_kore", "af_alloy", "af_jessica", "af_river"],
    male: ["am_michael", "am_fenrir", "am_puck", "am_echo", "am_eric", "am_liam", "am_onyx", "am_adam", "am_santa"],
  },
  "en-GB": {
    female: ["bf_emma", "bf_isabella", "bf_alice", "bf_lily"],
    male: ["bm_george", "bm_fable", "bm_lewis", "bm_daniel"],
  },
  "hi-IN": {
    female: ["hf_alpha", "hf_beta"],
    male: ["hm_omega", "hm_psi"],
  },
  "es-ES": {
    female: ["ef_dora"],
    male: ["em_alex", "em_santa"],
  },
  "fr-FR": {
    female: ["ff_siwis"],
    male: [],
  },
  "it-IT": {
    female: ["if_sara"],
    male: ["im_nicola"],
  },
  "pt-BR": {
    female: ["pf_dora"],
    male: ["pm_alex", "pm_santa"],
  },
  "ja-JP": {
    female: ["jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro"],
    male: ["jm_kumo"],
  },
  "zh-CN": {
    female: ["zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi"],
    male: ["zm_yunjian", "zm_yunxi", "zm_yunxia", "zm_yunyang"],
  },
};

export type VoiceGender = "female" | "male" | "other";

const FEMALE_VOICE_RE =
  /\b(female|zira|samantha|victoria|susan|karen|moira|tessa|fiona|jenny|aria|libby|sonia|natasha|emily|serena|allison|ava|joanna|kendra|kimberly|salli|ivy|nicole|amy|emma|hannah|olivia|ruth|zeina|lena|maya|joana|mila|hazel|callie|whisper|selma|noora|vivienne|seraphina|katya|lyubov|polina|milena|maria|elena|oksana|helena|laura|sara|emma|sofie|ida|elin|astrid|freya)\b/i;

const MALE_VOICE_RE =
  /\b(male|david|mark|james|george|daniel|alex(?!a)|guy|eric|roger|thomas|matthew|brian|joey|justin|russell|jesus|enrique|miguel|jorge|antonio|ricardo|victor|sergio|andrea|kenny|steffan|ryan|arun|ravi|karan|wajid|salim|harri|tony|lucien|florian|oleg|dmitry|pavel|tomas|petr|maxim|boris|viktor|anders|erik|johan|lars|olof|hugo|noah|william|lucas|oliver|theo)\b/i;

/** Best-effort guess of a speech voice's tone from its name. */
export function voiceGender(name: string): VoiceGender {
  const female = FEMALE_VOICE_RE.test(name);
  const male = MALE_VOICE_RE.test(name);
  if (female && !male) return "female";
  if (male && !female) return "male";
  return "other";
}
