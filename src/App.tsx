import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AvatarStage, type AvatarStageHandle } from "./components/AvatarStage";
import { FloatingWidget } from "./components/FloatingWidget";
import { ChatPanel } from "./components/ChatPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { Header } from "./components/Header";
import { Toast } from "./components/Toast";
import { StatusBanner } from "./components/StatusBanner";
import { useSpeechRecognition } from "./hooks/useSpeechRecognition";
import { useChat } from "./hooks/useChat";
import { useAudioLevel } from "./hooks/useAudioLevel";
import { detectMood } from "./lib/mood";
import type {
  AvatarAppearance,
  AvatarGender,
  AvatarMode,
  AvatarPreset,
  Emotion,
  MicMode,
  PersonaId,
  PttKey,
  SpeechStreamHandle,
  SttLang,
  TimelineEntry,
  VoiceEngine,
  WidgetState,
} from "./types";
import {
  AVATAR_PRESETS,
  AVATAR_PRESET_BY_ID,
  CUSTOM_AVATAR_ID,
  DEFAULT_APPEARANCE,
  isCustomAvatarId,
  parsePttKey,
  PTT_KEYS,
  STT_LANGS,
} from "./types";

const LANG_KEY = "aera_lang_v1";
const SETTINGS_KEY = "aera_settings_v1";
const AUTO_GREET_KEY = "aera_auto_greeted_v1";
const APPEARANCE_KEY = "aera_appearance_v1";
const TIMELINE_KEY = "aera_timeline_v1";

const BARGE_IN_MIN_LEVEL = 0.18;
const BARGE_IN_HOLD_MS = 140;

/** User messages that reference a file by name — the model can't read files, so answer locally. */
const FILE_REF_RE =
  /\b[a-zA-Z0-9_]+\.(?:png|jpe?g|gif|webp|bmp|svg|pdf|txt|md|csv|docx?|xlsx?|pptx?|zip|rar|7z|mp3|mp4|wav|ogg|json)\b/i;

/** Model replies that are really error text (e.g. "Cannot read image.png — no image support"). */
const MODEL_ERROR_RE = /(?:^|[\s("])ERROR[:,\s]/i;
const CANNOT_READ_RE = /cannot read .*\.(?:png|jpe?g|gif|webp|pdf|txt|mp[34]|json|zip)|does not support (?:image|file|multimodal)/i;

/** Friendly local reply used whenever the model can't handle a file. */
const FILES_NOTE = "I can't open files — describe what you're trying to do and I'll help.";

const GREETINGS = [
  "Hi there, happy to see you — how can I help you today?",
  "Hey, good to have you here. What's on your mind?",
  "Hi! I'm here and listening — what would you like to talk about?",
  "Hello there. What can I do for you today?",
];

interface PersistedSettings {
  voiceURI: string | null;
  rate: number;
  volume: number;
  reducedMotion: boolean;
  neuralVoice: boolean;
  voiceEngine: VoiceEngine;
  micMode: MicMode;
  noiseGate: number;
  bargeIn: boolean;
  persona: PersonaId;
  pttKey: PttKey;
  avatarId: string;
  customAvatarUrl: string;
  customGender: AvatarGender;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function loadSettings(): PersistedSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (raw && typeof raw === "object") {
      // Migrate old neuralVoice boolean to voiceEngine
      let voiceEngine: VoiceEngine = raw.voiceEngine;
      if (!voiceEngine) {
        voiceEngine = raw.neuralVoice === false ? "browser" : "kokoro";
      }
      return {
        voiceURI: raw.voiceURI ?? null,
        rate: raw.rate ?? 1.02,
        volume: clamp(typeof raw.volume === "number" ? raw.volume : 1, 0, 1),
        reducedMotion: Boolean(raw.reducedMotion),
        neuralVoice: voiceEngine !== "browser",
        voiceEngine,
        micMode: raw.micMode === "hold" ? "hold" : "toggle",
        noiseGate: clamp(typeof raw.noiseGate === "number" ? raw.noiseGate : 0.12, 0, 0.8),
        bargeIn: raw.bargeIn !== false,
        persona: raw.persona === "tutor" || raw.persona === "interviewer" || raw.persona === "urdu-teacher" ? raw.persona : "companion",
        pttKey: (PTT_KEYS as readonly string[]).includes(raw.pttKey) ? (raw.pttKey as PttKey) : "Space",
        avatarId: isCustomAvatarId(raw.avatarId) || raw.avatarId in AVATAR_PRESET_BY_ID ? raw.avatarId : "denim-boy",
        customAvatarUrl: typeof raw.customAvatarUrl === "string" ? raw.customAvatarUrl : "",
        customGender: raw.customGender === "male" ? "male" : "female",
      };
    }
  } catch {
    /* ignore */
  }
  return {
    voiceURI: null,
    rate: 1.02,
    volume: 1,
    reducedMotion: false,
    neuralVoice: true,
    voiceEngine: "kokoro",
    micMode: "toggle",
    noiseGate: 0.12,
    bargeIn: false,
    persona: "companion",
    pttKey: "Space",
    avatarId: "denim-boy",
    customAvatarUrl: "",
    customGender: "female",
  };
}

/** Stale model-error text (e.g. "Cannot read image.png") that must not reappear in the timeline. */
const MODEL_ERROR_TEXT_RE = /^ERROR[:\s]|cannot read .*\.(?:png|jpe?g|gif|webp|pdf|txt|mp[34]|json|zip)|does not support (?:image|file|multimodal)|inform the user/i;

/**
 * True when a speech-to-text transcript is really the avatar's own voice
 * echoing back through the speakers. Without this guard, auto-listen and
 * barge-in pick up the avatar's reply, submit it as a "user" message and
 * loop forever (and cut the reply short while doing it).
 */
function isEchoTranscript(transcript: string, spoken: string): boolean {
  if (!spoken || !transcript) return false;
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const t = norm(transcript);
  const s = norm(spoken);
  if (!t || !s) return false;
  const tWords = t.split(" ").filter(Boolean);
  if (tWords.length < 3) return false;
  if (s.includes(t)) return true;
  const sWords = new Set(s.split(" ").filter(Boolean));
  const hits = tWords.filter((w) => sWords.has(w)).length;
  return hits / tWords.length >= 0.6;
}

function loadTimeline(): TimelineEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(TIMELINE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is TimelineEntry =>
        e &&
        typeof e === "object" &&
        (e.kind === "user-voice" || e.kind === "avatar-voice" || e.kind === "typed") &&
        typeof e.time === "number" &&
        !(typeof e.text === "string" && MODEL_ERROR_TEXT_RE.test(e.text))
    );
  } catch {
    return [];
  }
}

function loadAppearance(): AvatarAppearance {
  try {
    const raw = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || "null");
    if (raw && typeof raw === "object") {
      // migrate the old dark default (or an untouched copy of it) to the new
      // light "white" look so the avatar isn't dark unless the user chose so
      const isOldDefault =
        raw.skin === "#1a2740" && raw.hair === "#0f1524" && raw.outfit === "#1c2a4d" && raw.eye === "#a9ccff";
      if (isOldDefault) return { ...DEFAULT_APPEARANCE };
      return {
        skin: typeof raw.skin === "string" ? raw.skin : DEFAULT_APPEARANCE.skin,
        hair: typeof raw.hair === "string" ? raw.hair : DEFAULT_APPEARANCE.hair,
        outfit: typeof raw.outfit === "string" ? raw.outfit : DEFAULT_APPEARANCE.outfit,
        eye: typeof raw.eye === "string" ? raw.eye : DEFAULT_APPEARANCE.eye,
      };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_APPEARANCE };
}

export default function App() {
  const [widgetState, setWidgetState] = useState<WidgetState>({ kind: "idle" });
  const [sttLang, setSttLang] = useState<SttLang>(() => (localStorage.getItem(LANG_KEY) as SttLang) || "en-US");
  const [settings, setSettings] = useState<PersistedSettings>(loadSettings);
  const [appearance, setAppearance] = useState<AvatarAppearance>(loadAppearance);
  const [isHistoryOpen, setIsHistoryOpen] = useState(true);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [status, setStatus] = useState<"pending" | "ready" | "error">("pending");
  const [banner, setBanner] = useState<{ kind: "server" | "notice"; message: string } | null>(null);
  const [statusChecking, setStatusChecking] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [footerNote, setFooterNote] = useState("Loading avatar · Web Speech STT/TTS · Gemini reasoning");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [micMuted, setMicMuted] = useState(false);
  const [timeline, setTimeline] = useState<TimelineEntry[]>(loadTimeline);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // resolve the current avatar preset; the custom GLB entry is built from
  // its persisted URL + tone so the rest of the app sees a normal preset
  const avatar = useMemo<AvatarPreset>(() => {
    if (isCustomAvatarId(settings.avatarId)) {
      return {
        id: CUSTOM_AVATAR_ID,
        label: "Custom GLB",
        gender: settings.customGender,
        body: settings.customGender === "male" ? "M" : "F",
        url: settings.customAvatarUrl,
      };
    }
    return AVATAR_PRESET_BY_ID[settings.avatarId] ?? AVATAR_PRESETS[0];
  }, [settings.avatarId, settings.customGender, settings.customAvatarUrl]);

  const avatarRef = useRef<AvatarStageHandle>(null);
  const toastTimerRef = useRef<number>();
  const hasAutoGreetedRef = useRef(false);
  const speechStreamRef = useRef<SpeechStreamHandle | null>(null);
  const stateKindRef = useRef(widgetState.kind);
  stateKindRef.current = widgetState.kind;
  const bargeInRef = useRef(settings.bargeIn);
  bargeInRef.current = settings.bargeIn;
  const micModeRef = useRef(settings.micMode);
  micModeRef.current = settings.micMode;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const micMutedRef = useRef(micMuted);
  micMutedRef.current = micMuted;
  const pttRef = useRef(settings.pttKey);
  pttRef.current = settings.pttKey;
  const noiseGateRef = useRef(settings.noiseGate);
  noiseGateRef.current = settings.noiseGate;
  // barge-in needs a level clearly above the noise gate to trigger
  const bargeInLevelRef = useRef(Math.max(settings.noiseGate, BARGE_IN_MIN_LEVEL));
  bargeInLevelRef.current = Math.max(settings.noiseGate, BARGE_IN_MIN_LEVEL);

  // automatic barge-in: sustained mic level while speaking interrupts the avatar
  const firstVoiceAtRef = useRef<number | null>(null);
  const bargedInRef = useRef(false);
  // tracks how loud the avatar's own voice is at the mic (speaker echo) so
  // barge-in doesn't trip on it; decays so it adapts to volume changes
  const speakingEchoRef = useRef(0);

  const chat = useChat();

  const showToast = useCallback((message: string, ms = 4200) => {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  // text-only notices (model error replies) auto-dismiss; server banners persist
  const bannerTimerRef = useRef<number>();
  useEffect(() => {
    if (banner?.kind !== "notice") return;
    bannerTimerRef.current = window.setTimeout(() => setBanner(null), 8000);
    return () => window.clearTimeout(bannerTimerRef.current);
  }, [banner]);

  // auto-match the voice to the avatar's gender: an explicitly selected OS
  // voice that clashes with the new avatar is dropped so the gendered
  // auto-pick takes over (neural voices always follow the avatar gender)
  const prevAvatarGenderRef = useRef<AvatarGender | null>(null);
  useEffect(() => {
    const g = avatar.gender ?? null;
    if (prevAvatarGenderRef.current !== null && prevAvatarGenderRef.current !== g && settings.voiceURI) {
      setSettings((s) => ({ ...s, voiceURI: null }));
      showToast("Voice matched to the new avatar.");
    }
    prevAvatarGenderRef.current = g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.avatarId]);

  useEffect(() => {
    localStorage.setItem(LANG_KEY, sttLang);
  }, [sttLang]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    document.documentElement.dataset.reducedMotion = String(settings.reducedMotion);
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
  }, [appearance]);

  // -------------------- voice-activity timeline --------------------
  const timelineIdRef = useRef(0);

  const addTimeline = useCallback((entry: Omit<TimelineEntry, "id" | "time">) => {
    setTimeline((prev) => [
      ...prev.slice(-299),
      { ...entry, id: ++timelineIdRef.current, time: Date.now() } as TimelineEntry,
    ]);
  }, []);

  /** Attaches the final transcript/reply text to the most recent entry of a kind. */
  const patchTimelineText = useCallback((kind: TimelineEntry["kind"], text: string) => {
    if (!text) return;
    setTimeline((prev) => {
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].kind === kind) {
          const next = [...prev];
          next[i] = { ...next[i], text };
          return next;
        }
      }
      return prev;
    });
  }, []);

  useEffect(() => {
    localStorage.setItem(TIMELINE_KEY, JSON.stringify(timeline.slice(-300)));
  }, [timeline]);

  // -------------------- resume conversation on the server once it's ready --------------------
  useEffect(() => {
    if (status === "ready") void chat.initSession();
  }, [status, chat.initSession]);

  // -------------------- server status: check + graceful error + retry --------------------
  const checkStatus = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      setStatusChecking(true);
      try {
        const res = await fetch("/api/status");
        const data = (await res.json()) as { ready?: boolean };
        if (data.ready) {
          setStatus("ready");
          setBanner(null);
          return true;
        }
        setStatus("error");
        setBanner({ kind: "server", message: "No AI model is available on the server — check GEMINI_API_KEY." });
        if (!opts.silent) showToast("No model is currently available on the server.");
        return false;
      } catch {
        setStatus("error");
        setBanner({ kind: "server", message: "Can't reach the AI server — make sure the backend is running." });
        if (!opts.silent) showToast("Couldn't reach the server.");
        return false;
      } finally {
        setStatusChecking(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void checkStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // while errored, auto-repoll so the app recovers when the server comes back
  useEffect(() => {
    if (status !== "error") return;
    const id = window.setInterval(() => void checkStatus({ silent: true }), 30000);
    return () => window.clearInterval(id);
  }, [status, checkStatus]);

  const handleRetry = useCallback(() => {
    void checkStatus();
  }, [checkStatus]);

  // -------------------- chat + speech --------------------
  const autoListenTimerRef = useRef<number>();
  const scheduleAutoListenRef = useRef<((delayMs?: number) => void) | null>(null);
  // text the avatar has most recently spoken — used to discard STT echoes
  const lastSpokenTextRef = useRef("");

  const speakReply = useCallback(
    async (text: string, mood?: Emotion | null) => {
      setWidgetState({ kind: "speaking" });
      addTimeline({ kind: "avatar-voice" });
      chat.logTurn("agent", text);
      lastSpokenTextRef.current = text;
      await avatarRef.current?.speak(text, { lang: sttLang, mood });
      setWidgetState((prev) => (prev.kind === "speaking" ? { kind: "idle" } : prev));
      scheduleAutoListenRef.current?.(900);
    },
    [addTimeline, chat, sttLang]
  );

  const handleUserMessage = useCallback(
    async (message: string, image?: string | null) => {
      if (!message) {
        setWidgetState({ kind: "idle" });
        return;
      }

      // the model can't open files — answer locally so it never generates error text
      // (a real attached image is fine: it goes to the vision model)
      if (!image && FILE_REF_RE.test(message)) {
        await speakReply(FILES_NOTE);
        setWidgetState((prev) => (prev.kind === "speaking" ? { kind: "idle" } : prev));
        return;
      }

      setWidgetState({ kind: "thinking" });
      chat.logTurn("user", message);
      setSuggestions([]);
      // don't keep listening while the avatar thinks/replies — the mic would
      // pick up the avatar's own voice and restart the loop
      try {
        speech.stop();
      } catch {
        /* recognition may already be stopped */
      }
      setStreamingText("");

      // stream the reply and speak each chunk as it arrives
      const stream = avatarRef.current?.startStream({ lang: sttLang }) ?? null;
      speechStreamRef.current = stream;

      let startedSpeaking = false;
      let detectedError = false;
      const result = await chat.sendMessage(message, {
        persona: settingsRef.current.persona,
        image: image ?? undefined,
        onPartial: (full, delta) => {
          if (!startedSpeaking) {
            startedSpeaking = true;
            setWidgetState({ kind: "speaking" });
            addTimeline({ kind: "avatar-voice" });
          }
          // Error text (e.g. "ERROR: Cannot read image.png …") must never be
          // spoken or shown — cut it off as soon as it starts streaming in.
          if (!detectedError && (MODEL_ERROR_RE.test(full) || CANNOT_READ_RE.test(full))) {
            detectedError = true;
            stream?.abort();
            setStreamingText("");
          }
          if (detectedError) return;
          stream?.append(delta, { lang: sttLang, mood: detectMood(full) });
          lastSpokenTextRef.current = full;
          setStreamingText(full);
        },
      });

      const reply = result.reply ?? "";

      if (detectedError) {
        if (speechStreamRef.current === stream) speechStreamRef.current = null;
        setBanner({
          kind: "notice",
          message:
            "The AI couldn't process that request — it may have tried to read a file. Try describing what you need in words.",
        });
        patchTimelineText("avatar-voice", FILES_NOTE);
        await speakReply(FILES_NOTE);
        return;
      }

      if (!result.ok) {
        stream?.abort();
        if (speechStreamRef.current === stream) speechStreamRef.current = null;
        setStreamingText("");
        const errMsg = `Chat failed: ${result.error}`;
        setWidgetState({ kind: "error", message: errMsg });
        showToast(errMsg);
        if (/no text model|failed to fetch|fetch failed|network|ECONN|5\d\d/i.test(result.error ?? "")) {
          setStatus("error");
          setBanner({ kind: "server", message: "The AI server is unavailable — check that the backend is running." });
        }
        window.setTimeout(
          () => setWidgetState((prev) => (prev.kind === "error" ? { kind: "idle" } : prev)),
          1800
        );
        return;
      }

      // model emitted error text instead of an answer — never log/speak it
      if (MODEL_ERROR_RE.test(reply) || CANNOT_READ_RE.test(reply)) {
        stream?.abort();
        if (speechStreamRef.current === stream) speechStreamRef.current = null;
        setStreamingText("");
        setBanner({
          kind: "notice",
          message: "The AI couldn't process that request — it may have tried to read a file. Try describing what you need in words.",
        });
        setWidgetState((prev) => (prev.kind === "speaking" || prev.kind === "thinking" ? { kind: "idle" } : prev));
        return;
      }

      chat.logTurn("agent", reply);
      setSuggestions(result.suggestions ?? []);
      patchTimelineText("avatar-voice", reply);
      try {
        await stream?.done;
      } catch {
        /* aborted mid-speech (barge-in, new message) — nothing to do */
      }
      setStreamingText("");
      if (speechStreamRef.current === stream) {
        speechStreamRef.current = null;
        setWidgetState((prev) =>
          prev.kind === "speaking" || prev.kind === "thinking" ? { kind: "idle" } : prev
        );
        // the avatar finished the full reply — listen for the next instruction
        scheduleAutoListenRef.current?.(900);
      }
    },
    [addTimeline, chat, patchTimelineText, showToast, speakReply, sttLang]
  );

  const speech = useSpeechRecognition({
    lang: sttLang,
    onFinalResult: (transcript) => {
      if (isEchoTranscript(transcript, lastSpokenTextRef.current)) {
        // the mic heard the avatar's own voice — discard it, never submit
        speech.stop();
        // if the avatar was interrupted mid-reply by its own echo, resume
        // speaking the part the user never heard
        const spoken = lastSpokenTextRef.current;
        if (spoken && spoken.length > transcript.length + 20) {
          const idx = spoken.toLowerCase().indexOf(transcript.toLowerCase());
          if (idx >= 0) {
            const remainder = spoken.slice(idx + transcript.length).replace(/^\s+/, "");
            const words = remainder.split(/\s+/).filter(Boolean);
            if (words.length >= 3 && !MODEL_ERROR_TEXT_RE.test(remainder)) {
              void speakReply(remainder);
              return;
            }
          }
        }
        scheduleAutoListenRef.current?.(1200);
        return;
      }
      patchTimelineText("user-voice", transcript);
      void handleUserMessage(transcript);
    },
    onStart: () => {
      setWidgetState({ kind: "listening" });
      addTimeline({ kind: "user-voice" });
    },
    onEnd: () => {
      setWidgetState((prev) => (prev.kind === "listening" ? { kind: "idle" } : prev));
    },
    onError: (message) => {
      showToast(message);
    },
  });

  // -------------------- automatic barge-in (audio level) --------------------
  const triggerBargeIn = useCallback(() => {
    avatarRef.current?.stopSpeaking();
    setWidgetState({ kind: "idle" });
    speech.start();
  }, [speech]);

  const handleLevel = useCallback(
    (level: number) => {
      if (micMutedRef.current) {
        firstVoiceAtRef.current = null;
        bargedInRef.current = false;
        return;
      }
      if (!bargeInRef.current) {
        firstVoiceAtRef.current = null;
        return;
      }
      if (stateKindRef.current !== "speaking") {
        firstVoiceAtRef.current = null;
        bargedInRef.current = false;
        speakingEchoRef.current = 0;
        return;
      }
      // track the avatar's own voice echoing through the speakers; a real
      // user must speak clearly louder than the echo to interrupt
      speakingEchoRef.current = Math.max(level, speakingEchoRef.current * 0.9);
      const threshold = Math.max(bargeInLevelRef.current, speakingEchoRef.current * 1.35 + 0.03);
      if (level >= threshold) {
        if (firstVoiceAtRef.current === null) {
          firstVoiceAtRef.current = performance.now();
        } else if (!bargedInRef.current && performance.now() - firstVoiceAtRef.current > BARGE_IN_HOLD_MS) {
          bargedInRef.current = true;
          triggerBargeIn();
        }
      } else {
        firstVoiceAtRef.current = null;
      }
    },
    [triggerBargeIn]
  );

  const handleLevelRef = useRef<(level: number) => void>(() => {});
  handleLevelRef.current = handleLevel;

  const { meterRef, start: startMeter, stop: stopMeter } = useAudioLevel({
    onLevel: (level) => handleLevelRef.current(level),
    noiseGate: settings.noiseGate,
  });

  // -------------------- mic level meter: while listening, or while speaking with barge-in on --------------------
  useEffect(() => {
    if (!micMuted && (speech.isListening || (widgetState.kind === "speaking" && settings.bargeIn))) {
      void startMeter();
    } else {
      stopMeter();
    }
  }, [micMuted, speech.isListening, widgetState.kind, settings.bargeIn, startMeter, stopMeter]);

  const startListening = useCallback(() => {
    if (micMutedRef.current) {
      showToast("Mic is muted — unmute to talk.");
      return;
    }
    avatarRef.current?.resumeAudio();
    avatarRef.current?.stopSpeaking();
    speech.start();
  }, [speech, showToast]);

  // -------------------- auto-listen loop: speak fully, THEN listen -------------
  const scheduleAutoListen = useCallback(
    (delayMs = 900) => {
      window.clearTimeout(autoListenTimerRef.current);
      if (micModeRef.current !== "toggle") return; // hold mode: the user presses the mic themselves
      if (micMutedRef.current) return;
      autoListenTimerRef.current = window.setTimeout(() => {
        if (stateKindRef.current === "idle") startListening();
      }, delayMs);
    },
    [startListening]
  );
  scheduleAutoListenRef.current = scheduleAutoListen;

  const toggleMic = useCallback(() => {
    if (speech.isListening) speech.stop();
    else startListening();
  }, [speech, startListening]);

  // -------------------- mute / unmute the microphone --------------------
  const toggleMute = useCallback(() => {
    const next = !micMutedRef.current;
    micMutedRef.current = next;
    setMicMuted(next);
    if (next) {
      if (speech.isListening) speech.stop();
      stopMeter();
      showToast("Mic muted.");
    } else {
      showToast("Mic unmuted.");
    }
  }, [speech, stopMeter, showToast]);

  // -------------------- language selector --------------------
  const handleLangChange = useCallback(
    (next: SttLang) => {
      setSttLang(next);
      const meta = STT_LANGS.find((l) => l.code === next);
      showToast(meta?.note ? `Listening in ${meta.label} — ${meta.note}` : `Listening in ${meta?.label ?? next}.`);
    },
    [showToast]
  );

  // -------------------- keyboard shortcut: customizable push-to-talk key --------------------
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const cfg = parsePttKey(pttRef.current);
      if (e.code !== cfg.code) return;
      if (e.ctrlKey !== cfg.ctrl || e.altKey !== cfg.alt || e.shiftKey !== cfg.shift) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
      if (target?.isContentEditable) return;
      e.preventDefault();
      if (micModeRef.current === "hold") {
        if (!speech.isListening) startListening();
      } else {
        toggleMic();
      }
    }
    function onKeyUp(e: KeyboardEvent) {
      const cfg = parsePttKey(pttRef.current);
      if (e.code !== cfg.code) return;
      if (e.ctrlKey !== cfg.ctrl || e.altKey !== cfg.alt || e.shiftKey !== cfg.shift) return;
      if (micModeRef.current === "hold" && speech.isListening) speech.stop();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [toggleMic, startListening, speech]);

  // -------------------- press-and-hold mic handlers (hold mode) --------------------
  const handleMicDown = useCallback(() => {
    if (micModeRef.current === "hold") startListening();
  }, [startListening]);

  const handleMicUp = useCallback(() => {
    if (micModeRef.current === "hold") speech.stop();
  }, [speech]);

  // -------------------- auto-open chat drawer when the mic isn't supported --------------------
  useEffect(() => {
    if (!speech.isSupported && status === "ready") {
      setIsHistoryOpen(true);
      showToast("Voice input isn't supported in this browser — type your messages instead.");
    }
  }, [speech.isSupported, status, showToast]);

  // -------------------- text input from drawer --------------------
  const handleSendText = useCallback(
    (text: string, image?: string | null) => {
      addTimeline({ kind: "typed", text: text || (image ? "Image attached" : "") });
      avatarRef.current?.resumeAudio();
      avatarRef.current?.stopSpeaking();
      void handleUserMessage(text, image);
    },
    [addTimeline, handleUserMessage]
  );

  // -------------------- auto-greet + auto-listen once ready --------------------
  useEffect(() => {
    if (status !== "ready" || hasAutoGreetedRef.current) return;
    hasAutoGreetedRef.current = true;
    localStorage.setItem(AUTO_GREET_KEY, "1");
    (async () => {
      try {
        const greeting = GREETINGS[Math.floor(Math.random() * GREETINGS.length)];
        await speakReply(greeting);
      } catch (err) {
        console.warn("[aera] auto-greet skipped:", err);
      }
    })();
  }, [status, speakReply, startListening]);

  const handleModeResolved = useCallback((mode: AvatarMode, fallbackMessage: string | null) => {
    setFooterNote(
      mode === "real"
        ? "TalkingHead 3D avatar · Web Speech STT/TTS · Gemini reasoning"
        : "Procedural avatar (fallback) · Web Speech STT/TTS · Gemini reasoning"
    );
    if (fallbackMessage) showToast(fallbackMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <div className="fx-grain" aria-hidden="true" />

      <Header
        sttLang={sttLang}
        onLangChange={handleLangChange}
        status={status}
        onOpenSettings={() => setIsSettingsOpen((v) => !v)}
      />

      <main className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
        <div className="fx-ambient-grid" aria-hidden="true" />
        <div className="fx-ambient-particles" aria-hidden="true" />
      </main>

      <footer className="border-t border-line px-[clamp(1.25rem,3vw,2.5rem)] py-3 text-center">
        <span className="font-mono text-[0.62rem] tracking-wide text-ink-faint">{footerNote}</span>
      </footer>

      <FloatingWidget
        state={widgetState.kind}
        historyCount={chat.history.length}
        isHistoryOpen={isHistoryOpen}
        onToggleHistory={() => setIsHistoryOpen((v) => !v)}
        isListening={speech.isListening}
        micDisabled={!speech.isSupported || status !== "ready"}
        muteDisabled={!speech.isSupported}
        micMuted={micMuted}
        onToggleMute={toggleMute}
        onMicClick={toggleMic}
        micMode={settings.micMode}
        onMicDown={handleMicDown}
        onMicUp={handleMicUp}
        micLevelRef={meterRef}
        stateLabel={widgetState.kind === "error" ? "ERROR" : undefined}
        pttKey={settings.pttKey}
        isFullscreen={isFullscreen}
        onFullscreenChange={setIsFullscreen}
      >
        <AvatarStage
          ref={avatarRef}
          state={widgetState.kind}
          voiceURI={settings.voiceURI}
          rate={settings.rate}
          volume={settings.volume}
          appearance={appearance}
          reducedMotion={settings.reducedMotion}
          neuralVoice={settings.neuralVoice}
          avatar={avatar}
          fullscreen={isFullscreen}
          onModeResolved={handleModeResolved}
        />
      </FloatingWidget>

      <ChatPanel
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        history={chat.history}
        streamingText={streamingText}
        isThinking={widgetState.kind === "thinking"}
        onClear={() => {
          chat.clearHistory();
          setSuggestions([]);
          setTimeline([]);
          setStreamingText("");
        }}
        onSend={handleSendText}
        isListening={speech.isListening}
        micSupported={speech.isSupported}
        onMicClick={toggleMic}
        micMode={settings.micMode}
        onMicDown={handleMicDown}
        onMicUp={handleMicUp}
        suggestions={suggestions}
        timeline={timeline}
      />

      <SettingsPanel
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        voiceURI={settings.voiceURI}
        onVoiceChange={(voiceURI) => setSettings((s) => ({ ...s, voiceURI }))}
        rate={settings.rate}
        onRateChange={(rate) => setSettings((s) => ({ ...s, rate }))}
        volume={settings.volume}
        onVolumeChange={(volume) => setSettings((s) => ({ ...s, volume }))}
        reducedMotion={settings.reducedMotion}
        onReducedMotionChange={(reducedMotion) => setSettings((s) => ({ ...s, reducedMotion }))}
        neuralVoice={settings.neuralVoice}
        voiceEngine={settings.voiceEngine}
        onVoiceEngineChange={(voiceEngine) => setSettings((s) => ({
          ...s,
          voiceEngine,
          neuralVoice: voiceEngine !== "browser",
        }))}
        appearance={appearance}
        onAppearanceChange={setAppearance}
        micMode={settings.micMode}
        onMicModeChange={(micMode) => setSettings((s) => ({ ...s, micMode }))}
        noiseGate={settings.noiseGate}
        onNoiseGateChange={(noiseGate) => setSettings((s) => ({ ...s, noiseGate }))}
        bargeIn={settings.bargeIn}
        onBargeInChange={(bargeIn) => setSettings((s) => ({ ...s, bargeIn }))}
        persona={settings.persona}
        onPersonaChange={(persona) => setSettings((s) => ({ ...s, persona }))}
        pttKey={settings.pttKey}
        onPttKeyChange={(pttKey) => setSettings((s) => ({ ...s, pttKey }))}
        avatarId={settings.avatarId}
        onAvatarIdChange={(avatarId) => setSettings((s) => ({ ...s, avatarId }))}
        customAvatarUrl={settings.customAvatarUrl}
        onCustomAvatarUrlChange={(customAvatarUrl) => setSettings((s) => ({ ...s, customAvatarUrl }))}
        customGender={settings.customGender}
        onCustomGenderChange={(customGender) => setSettings((s) => ({ ...s, customGender }))}
      />

      <Toast message={toast} />

      {banner && (
        <StatusBanner
          kind={banner.kind}
          message={banner.message}
          onRetry={handleRetry}
          checking={statusChecking}
          onDismiss={banner.kind === "notice" ? () => setBanner(null) : undefined}
        />
      )}
    </div>
  );
}
