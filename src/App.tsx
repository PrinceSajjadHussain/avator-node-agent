import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AvatarStage, type AvatarStageHandle } from "./components/AvatarStage";
import PresenceCanvas from "./components/PresenceCanvas";
import { BottomDock } from "./components/BottomDock";
import { RadialRing } from "./components/RadialRing";
import { SettingsPanel } from "./components/SettingsPanel";
import { PersonaBuilderPanel } from "./components/PersonaBuilderPanel";
import { KnowledgePanel } from "./components/KnowledgePanel";
import { SessionTrace } from "./components/SessionTrace";
import { Toast } from "./components/Toast";
import { StatusBanner } from "./components/StatusBanner";
import { CommandPalette } from "./components/CommandPalette";
import { NotificationStack, type Notification } from "./components/NotificationStack";
import { useSpeechRecognition } from "./hooks/useSpeechRecognition";
import { useChat } from "./hooks/useChat";
import { useAudioLevel } from "./hooks/useAudioLevel";
import { useScreenShare } from "./hooks/useScreenShare";
import { useAudioExport } from "./hooks/useAudioExport";
import { useCommandPalette } from "./hooks/useCommandPalette";
import { detectMood } from "./lib/mood";
import { downloadHistoryAsPdf, downloadTextFile, historyToMarkdown } from "./lib/exportTranscript";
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
  VerticalId,
  VoiceEngine,
} from "./types";
import {
  AVATAR_PRESETS,
  AVATAR_PRESET_BY_ID,
  CUSTOM_AVATAR_ID,
  DEFAULT_APPEARANCE,
  isCustomAvatarId,
  parsePttKey,
  PTT_KEYS,
} from "./types";

const LANG_KEY = "aera_lang_v1";
const SETTINGS_KEY = "aera_settings_v1";
const AUTO_GREET_KEY = "aera_auto_greeted_v1";
const APPEARANCE_KEY = "aera_appearance_v1";
const TIMELINE_KEY = "aera_timeline_v1";
const THEME_KEY = "aera_theme_v1";

const BARGE_IN_MIN_LEVEL = 0.18;
const BARGE_IN_HOLD_MS = 140;

const FILE_REF_RE =
  /\b[a-zA-Z0-9_]+\.(?:png|jpe?g|gif|webp|bmp|svg|pdf|txt|md|csv|docx?|xlsx?|pptx?|zip|rar|7z|mp3|mp4|wav|ogg|json)\b/i;
const MODEL_ERROR_RE = /(?:^|[\s("])ERROR[:,\s]/i;
const CANNOT_READ_RE = /cannot read .*\.(?:png|jpe?g|gif|webp|pdf|txt|mp[34]|json|zip)|does not support (?:image|file|multimodal)/i;
const FILES_NOTE = "I can't open files — describe what you're trying to do and I'll help.";
// ---- multi-turn barge-in memory ----
const RESUME_INTENT_RE =
  /\b(what were you saying|you were saying|where were we|go on\b|continue (?:that|your|what you were saying)|finish (?:that|your) thought|as you were saying|what('?s| was) that (again|about)|keep going)\b/i;
const INTERRUPTED_MEMORY_TTL_MS = 10 * 60 * 1000;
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
  customPrompt: string;
  personaId: string;
  vertical: VerticalId;
  pttKey: PttKey;
  avatarId: string;
  customAvatarUrl: string;
  customGender: AvatarGender;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const VERTICAL_IDS: string[] = ["none", "support", "healthcare", "retail", "education", "hr"];

function loadSettings(): PersistedSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (raw && typeof raw === "object") {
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
        customPrompt: typeof raw.customPrompt === "string" ? raw.customPrompt : "",
        personaId: typeof raw.personaId === "string" ? raw.personaId : "",
        vertical: VERTICAL_IDS.includes(raw.vertical) ? (raw.vertical as VerticalId) : "none",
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
    customPrompt: "",
    personaId: "",
    vertical: "none",
    pttKey: "Space",
    avatarId: "denim-boy",
    customAvatarUrl: "",
    customGender: "female",
  };
}

const MODEL_ERROR_TEXT_RE = /^ERROR[:\s]|cannot read .*\.(?:png|jpe?g|gif|webp|pdf|txt|mp[34]|json|zip)|does not support (?:image|file|multimodal)|inform the user/i;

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
  // ---- persisted state ----
  const [settings, setSettings] = useState<PersistedSettings>(loadSettings);
  const [appearance, setAppearance] = useState<AvatarAppearance>(loadAppearance);
  const [sttLang, setSttLang] = useState<SttLang>(() => (localStorage.getItem(LANG_KEY) as SttLang) || "en-US");
  const [timeline, setTimeline] = useState<TimelineEntry[]>(loadTimeline);

  // ---- runtime state ----
  const [widgetState, setWidgetState] = useState<{ kind: string; message?: string }>({ kind: "idle" });
  const [streamingText, setStreamingText] = useState("");
  const [status, setStatus] = useState<"pending" | "ready" | "error">("pending");
  const [banner, setBanner] = useState<{ kind: "server" | "notice"; message: string } | null>(null);
  const [statusChecking, setStatusChecking] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [micMuted, setMicMuted] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const notifIdRef = useRef(0);

  // ---- MONOLITH layout state ----
  const [dockProgress, setDockProgress] = useState(0.05);
  const [radialOpen, setRadialOpen] = useState(false);
  const [expandedSegment, setExpandedSegment] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isPersonaBuilderOpen, setIsPersonaBuilderOpen] = useState(false);
  const [isKnowledgeOpen, setIsKnowledgeOpen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    return (localStorage.getItem(THEME_KEY) as "dark" | "light") || "dark";
  });
  const tabPressRef = useRef(false);

  const commandPalette = useCommandPalette();
  const avatarRef = useRef<AvatarStageHandle>(null);

  // ---- ref guards ----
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
  const bargeInLevelRef = useRef(Math.max(settings.noiseGate, BARGE_IN_MIN_LEVEL));
  bargeInLevelRef.current = Math.max(settings.noiseGate, BARGE_IN_MIN_LEVEL);

  const firstVoiceAtRef = useRef<number | null>(null);
  const bargedInRef = useRef(false);
  const speakingEchoRef = useRef(0);

  const chat = useChat();
  const toastTimerRef = useRef<number>();
  const hasAutoGreetedRef = useRef(false);
  const speechStreamRef = useRef<SpeechStreamHandle | null>(null);
  const autoListenTimerRef = useRef<number>();
  const scheduleAutoListenRef = useRef<((delayMs?: number) => void) | null>(null);
  const lastSpokenTextRef = useRef("");
  // ---- multi-turn barge-in memory ----
  // What the avatar was saying when the user last interrupted it, so a
  // later "what were you saying?" can resume/recap it instead of the
  // model having no idea an interruption happened. Cleared once consumed
  // by a resume-intent turn, or after INTERRUPTED_MEMORY_TTL_MS.
  const interruptedReplyRef = useRef<{ text: string; ts: number } | null>(null);

  // ---- notifications ----
  const addNotification = useCallback((message: string, type: Notification["type"] = "info") => {
    const id = ++notifIdRef.current;
    setNotifications((prev) => [...prev.slice(-3), { id, message, type, timestamp: Date.now() }]);
  }, []);

  const dismissNotification = useCallback((id: number) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  // ---- avatar preset ----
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

  // ---- toast ----
  const showToast = useCallback((message: string, ms = 4200) => {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  // ---- banner auto-dismiss ----
  const bannerTimerRef = useRef<number>();
  useEffect(() => {
    if (banner?.kind !== "notice") return;
    bannerTimerRef.current = window.setTimeout(() => setBanner(null), 8000);
    return () => window.clearTimeout(bannerTimerRef.current);
  }, [banner]);

  // ---- auto-match voice to avatar gender ----
  const prevAvatarGenderRef = useRef<AvatarGender | null>(null);
  useEffect(() => {
    const g = avatar.gender ?? null;
    if (prevAvatarGenderRef.current !== null && prevAvatarGenderRef.current !== g && settings.voiceURI) {
      setSettings((s) => ({ ...s, voiceURI: null }));
      showToast("Voice matched to the new avatar.");
    }
    prevAvatarGenderRef.current = g;
  }, [settings.avatarId]);

  // ---- persist ----
  useEffect(() => {
    localStorage.setItem(LANG_KEY, sttLang);
  }, [sttLang]);

  // ---- theme sync ----
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    document.documentElement.dataset.reducedMotion = String(settings.reducedMotion);
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
  }, [appearance]);

  // ---- timeline ----
  const timelineIdRef = useRef(0);
  const addTimeline = useCallback((entry: Omit<TimelineEntry, "id" | "time">) => {
    setTimeline((prev) => [
      ...prev.slice(-299),
      { ...entry, id: ++timelineIdRef.current, time: Date.now() } as TimelineEntry,
    ]);
  }, []);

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

  // ---- server status ----
  useEffect(() => {
    if (status === "ready") void chat.initSession();
  }, [status, chat.initSession]);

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
  }, []);

  useEffect(() => {
    if (status !== "error") return;
    const id = window.setInterval(() => void checkStatus({ silent: true }), 30000);
    return () => window.clearInterval(id);
  }, [status, checkStatus]);

  const handleRetry = useCallback(() => {
    void checkStatus();
  }, [checkStatus]);

  // ---- speak reply ----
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

  // ---- screen-share co-browsing ----
  const screenShare = useScreenShare();

  // ---- handle user message ----
  const handleUserMessage = useCallback(
    async (message: string, image?: string | null) => {
      if (!message) {
        setWidgetState({ kind: "idle" });
        return;
      }

      // Screen-share co-browsing (Feature 14): if the user is sharing their
      // screen and didn't attach an explicit image, send the most recent
      // captured frame along automatically — same as if they'd just
      // screenshotted and attached it themselves.
      const effectiveImage = image ?? (screenShare.isSharing ? screenShare.captureFrame() : null);

      if (!effectiveImage && FILE_REF_RE.test(message)) {
        await speakReply(FILES_NOTE);
        setWidgetState((prev) => (prev.kind === "speaking" ? { kind: "idle" } : prev));
        return;
      }

      setWidgetState({ kind: "thinking" });
      chat.logTurn("user", message);
      setSuggestions([]);
      try {
        speech.stop();
      } catch {
        /* recognition may already be stopped */
      }
      setStreamingText("");

      // ---- multi-turn barge-in memory ----
      // If the user is asking to resume/recap something the avatar was
      // interrupted mid-sentence on, fold that context into the message
      // sent to the model so it can actually continue or summarize it,
      // instead of having no idea an interruption happened.
      let effectiveMessage = message;
      const pendingInterruption = interruptedReplyRef.current;
      if (
        pendingInterruption &&
        Date.now() - pendingInterruption.ts < INTERRUPTED_MEMORY_TTL_MS &&
        RESUME_INTENT_RE.test(message)
      ) {
        effectiveMessage = `(Context: you were interrupted before finishing this response — "${pendingInterruption.text}". Briefly resume or recap it, then address what I say next.) ${message}`;
        interruptedReplyRef.current = null;
      }

      const stream = avatarRef.current?.startStream({ lang: sttLang }) ?? null;
      speechStreamRef.current = stream;

      let startedSpeaking = false;
      let detectedError = false;
      const result = await chat.sendMessage(effectiveMessage, {
        persona: settingsRef.current.persona,
        customPrompt: settingsRef.current.customPrompt || undefined,
        personaId: settingsRef.current.personaId || undefined,
        vertical: settingsRef.current.vertical,
        image: effectiveImage ?? undefined,
        onPartial: (full, delta) => {
          if (!startedSpeaking) {
            startedSpeaking = true;
            setWidgetState({ kind: "speaking" });
            addTimeline({ kind: "avatar-voice" });
          }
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
          message: "The AI couldn't process that request — it may have tried to read a file. Try describing what you need in words.",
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
      setStreamingText(""); // clear immediately — reply is now in history, avoid rendering it twice while TTS finishes
      setSuggestions(result.suggestions ?? []);
      patchTimelineText("avatar-voice", reply);
      try {
        await stream?.done;
      } catch {
        /* aborted mid-speech */
      }
      if (speechStreamRef.current === stream) {
        speechStreamRef.current = null;
        setWidgetState((prev) =>
          prev.kind === "speaking" || prev.kind === "thinking" ? { kind: "idle" } : prev
        );
        scheduleAutoListenRef.current?.(900);
      }
    },
    [addTimeline, chat, patchTimelineText, screenShare, showToast, speakReply, sttLang]
  );

  // ---- speech recognition ----
  const speech = useSpeechRecognition({
    lang: sttLang,
    onFinalResult: (transcript) => {
      if (isEchoTranscript(transcript, lastSpokenTextRef.current)) {
        speech.stop();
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

  // ---- barge-in ----
  // Duck factor applied while a candidate interruption is still within its
  // confirmation hold window — quiets the avatar immediately so the user
  // isn't talking over it, without fully committing until we're sure it's
  // really speech and not a cough, echo, or background noise.
  const BARGE_IN_DUCK_FACTOR = 0.25;

  const triggerBargeIn = useCallback(() => {
    const interrupted = lastSpokenTextRef.current.trim();
    if (interrupted) {
      interruptedReplyRef.current = { text: interrupted, ts: Date.now() };
    }
    avatarRef.current?.stopSpeaking();
    setWidgetState({ kind: "idle" });
    speech.start();
  }, [speech]);

  const handleLevel = useCallback(
    (level: number) => {
      if (micMutedRef.current) {
        if (firstVoiceAtRef.current !== null) avatarRef.current?.restoreSpeaking();
        firstVoiceAtRef.current = null;
        bargedInRef.current = false;
        return;
      }
      if (!bargeInRef.current) {
        if (firstVoiceAtRef.current !== null) avatarRef.current?.restoreSpeaking();
        firstVoiceAtRef.current = null;
        return;
      }
      if (stateKindRef.current !== "speaking") {
        firstVoiceAtRef.current = null;
        bargedInRef.current = false;
        speakingEchoRef.current = 0;
        return;
      }
      speakingEchoRef.current = Math.max(level, speakingEchoRef.current * 0.9);
      const threshold = Math.max(bargeInLevelRef.current, speakingEchoRef.current * 1.35 + 0.03);
      if (level >= threshold && vadStateRef.current === "speech") {
        if (firstVoiceAtRef.current === null) {
          firstVoiceAtRef.current = performance.now();
          avatarRef.current?.duckSpeaking(BARGE_IN_DUCK_FACTOR);
        } else if (!bargedInRef.current && performance.now() - firstVoiceAtRef.current > BARGE_IN_HOLD_MS) {
          bargedInRef.current = true;
          triggerBargeIn();
        }
      } else if (firstVoiceAtRef.current !== null) {
        // False alarm — the candidate voice dropped out before the hold
        // window confirmed it was real speech. Bring the avatar back up.
        firstVoiceAtRef.current = null;
        avatarRef.current?.restoreSpeaking();
      }
    },
    [triggerBargeIn]
  );

  const handleLevelRef = useRef<(level: number) => void>(() => {});
  handleLevelRef.current = handleLevel;

  const { start: startMeter, stop: stopMeter, vadState } = useAudioLevel({
    onLevel: (level) => handleLevelRef.current(level),
    noiseGate: settings.noiseGate,
  });

  const vadStateRef = useRef<"silence" | "speech" | "hangover">("silence");
  vadStateRef.current = vadState;

  const { isRecording, duration: recordingDuration, startRecording, downloadRecording } = useAudioExport();

  const handleToggleRecording = useCallback(async () => {
    if (isRecording) {
      const savedDuration = recordingDuration;
      await downloadRecording();
      const secs = Math.max(1, Math.round(savedDuration / 1000));
      setToast(`Recording saved (${secs}s)`);
    } else {
      await startRecording();
      setToast("Recording started");
    }
  }, [isRecording, recordingDuration, startRecording, downloadRecording]);

  // ---- mic meter ----
  useEffect(() => {
    if (!micMuted && (speech.isListening || (widgetState.kind === "speaking" && settings.bargeIn))) {
      void startMeter();
    } else {
      stopMeter();
    }
  }, [micMuted, speech.isListening, widgetState.kind, settings.bargeIn, startMeter, stopMeter]);

  // ---- listening controls ----
  const startListening = useCallback(() => {
    if (micMutedRef.current) {
      showToast("Mic is muted — unmute to talk.");
      return;
    }
    avatarRef.current?.resumeAudio();
    avatarRef.current?.stopSpeaking();
    speech.start();
  }, [speech, showToast]);

  const scheduleAutoListen = useCallback(
    (delayMs = 900) => {
      window.clearTimeout(autoListenTimerRef.current);
      if (micModeRef.current !== "toggle") return;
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

  // ---- voice click from dock ----
  const handleDockVoiceClick = useCallback(() => {
    toggleMic();
  }, [toggleMic]);

  // ---- send text from dock ----
  const handleSendText = useCallback(
    (text: string, image?: string | null) => {
      addTimeline({ kind: "typed", text: text || (image ? "Image attached" : "") });
      avatarRef.current?.resumeAudio();
      avatarRef.current?.stopSpeaking();
      void handleUserMessage(text, image);
    },
    [addTimeline, handleUserMessage]
  );

  // ---- dock open/close via tapping the breathing dot ----
  const toggleDock = useCallback(() => {
    setDockProgress((p) => (p > 0.15 ? 0.05 : 0.4));
  }, []);

  // ---- radial ring ----
  const toggleRadial = useCallback(() => {
    setRadialOpen((o) => {
      if (o) setExpandedSegment(null);
      return !o;
    });
  }, []);

  const handleSegmentClick = useCallback((segment: string) => {
    setExpandedSegment((prev) => (prev === segment ? null : segment));
    setIsSettingsOpen(true);
    setRadialOpen(false);
  }, []);

  // ---- command palette actions ----
  const handleCommandPaletteAction = useCallback(
    (action: string) => {
      commandPalette.close();
      switch (action) {
        case "toggle-mic":
          toggleMic();
          break;
        case "clear-chat":
          chat.clearHistory();
          setSuggestions([]);
          setTimeline([]);
          setStreamingText("");
          interruptedReplyRef.current = null;
          break;
        case "export-txt": {
          const lines = chat.history.map(
            (t) => `[${new Date(t.ts).toLocaleTimeString()}] ${t.role === "user" ? "You" : "Agent"}: ${t.text}`
          );
          const blob = new Blob([lines.join("\n")], { type: "text/plain" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "aera-chat.txt";
          a.click();
          URL.revokeObjectURL(url);
          addNotification("Chat exported as text", "success");
          break;
        }
        case "export-json": {
          const blob = new Blob(
            [JSON.stringify({ app: "aera", turns: chat.history }, null, 2)],
            { type: "application/json" }
          );
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "aera-chat.json";
          a.click();
          URL.revokeObjectURL(url);
          addNotification("Chat exported as JSON", "success");
          break;
        }
        case "export-md": {
          if (!chat.history.length) {
            addNotification("Nothing to export yet", "info");
            break;
          }
          downloadTextFile(historyToMarkdown(chat.history), "aera-chat.md", "text/markdown");
          addNotification("Chat exported as Markdown", "success");
          break;
        }
        case "export-pdf": {
          if (!chat.history.length) {
            addNotification("Nothing to export yet", "info");
            break;
          }
          downloadHistoryAsPdf(chat.history, "aera-chat.pdf").catch(() => {
            addNotification("PDF export failed", "error");
          });
          addNotification("Chat exported as PDF", "success");
          break;
        }
        case "toggle-settings":
          toggleRadial();
          break;
        case "toggle-chat":
          toggleDock();
          break;
        case "toggle-mute":
          toggleMute();
          break;
        case "toggle-recording":
          void handleToggleRecording();
          break;
        case "switch-persona-companion":
          setSettings((s) => ({ ...s, persona: "companion" as PersonaId }));
          break;
        case "switch-persona-tutor":
          setSettings((s) => ({ ...s, persona: "tutor" as PersonaId }));
          break;
        case "switch-voice-kokoro":
          setSettings((s) => ({ ...s, voiceEngine: "kokoro" as VoiceEngine, neuralVoice: true }));
          break;
        case "switch-voice-edge":
          setSettings((s) => ({ ...s, voiceEngine: "edge" as VoiceEngine, neuralVoice: true }));
          break;
        case "switch-voice-browser":
          setSettings((s) => ({ ...s, voiceEngine: "browser" as VoiceEngine, neuralVoice: false }));
          break;
        case "toggle-reduced-motion":
          setSettings((s) => ({ ...s, reducedMotion: !s.reducedMotion }));
          break;
        case "reset-session":
          chat.clearHistory();
          setSuggestions([]);
          setTimeline([]);
          setStreamingText("");
          interruptedReplyRef.current = null;
          addNotification("Session reset", "info");
          break;
        case "toggle-theme":
          setTheme((t) => (t === "dark" ? "light" : "dark"));
          break;
      }
    },
    [commandPalette, toggleMic, toggleMute, toggleDock, toggleRadial, chat, addNotification, setTheme, handleToggleRecording]
  );

  // ---- keyboard shortcuts ----
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // "/" while idle opens command palette
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
        if (target?.isContentEditable) return;
        commandPalette.open();
        return;
      }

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
  }, [toggleMic, startListening, speech, commandPalette]);

  // ---- first Tab press reveals all hidden chrome ----
  useEffect(() => {
    function onFirstTab(e: KeyboardEvent) {
      if (e.key === "Tab" && !tabPressRef.current) {
        tabPressRef.current = true;
        setChromeVisible(true);
      }
    }
    window.addEventListener("keydown", onFirstTab, { capture: true });
    return () => window.removeEventListener("keydown", onFirstTab, { capture: true });
  }, []);

  // ---- auto-open dock when mic not supported ----
  useEffect(() => {
    if (!speech.isSupported && status === "ready") {
      setDockProgress(0.4);
      showToast("Voice input isn't supported in this browser — type your messages instead.");
    }
  }, [speech.isSupported, status, showToast]);

  // ---- auto-greet ----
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
  }, [status, speakReply]);

  // ---- mode resolved callback ----
  const handleModeResolved = useCallback((_mode: AvatarMode, fallbackMessage: string | null) => {
    if (fallbackMessage) showToast(fallbackMessage);
  }, []);

  // ---- session trace scrub ----
  const handleScrubToTurn = useCallback(
    (index: number) => {
      const turn = chat.history[index];
      if (turn) {
        showToast(`Turn ${index + 1}: ${turn.text.slice(0, 60)}${turn.text.length > 60 ? "..." : ""}`);
      }
    },
    [chat.history, showToast]
  );

  // ---- presence canvas click handler ----
  const handleCanvasActivity = useCallback(() => {
    setChromeVisible(true);
  }, []);

  // ---- computed values ----
  const isDockOpen = dockProgress > 0.15;
  const avatarState = widgetState.kind as "idle" | "listening" | "thinking" | "speaking" | "error";
  const currentDockHeight = 64 + dockProgress * (window.innerHeight * 0.9 - 64);

  return (
    <>
      <div className="fx-grain" aria-hidden="true" />

      {/* PRESENCE STATE — full-screen avatar canvas */}
      <PresenceCanvas
        amplitude={vadState === "speech" ? 0.8 : vadState === "hangover" ? 0.3 : 0.05}
        state={avatarState}
        layoutProgress={isDockOpen ? dockProgress : 0}
        chromeVisible={chromeVisible}
        onActivity={handleCanvasActivity}
      >
        <div className="pointer-events-auto relative">
          {/* Avatar Stage */}
          <AvatarStage
            ref={avatarRef}
            state={widgetState.kind as "idle" | "listening" | "thinking" | "speaking" | "error"}
            voiceURI={settings.voiceURI}
            rate={settings.rate}
            volume={settings.volume}
            appearance={appearance}
            reducedMotion={settings.reducedMotion}
            neuralVoice={settings.neuralVoice}
            voiceEngine={settings.voiceEngine}
            avatar={avatar}
            fullscreen={false}
            onModeResolved={handleModeResolved}
          />
        </div>
      </PresenceCanvas>

      {/* CONVERSATION STATE — bottom dock */}
      <BottomDock
        isOpen={isDockOpen}
        onClose={() => setDockProgress(0.05)}
        history={chat.history}
        streamingText={streamingText}
        isThinking={widgetState.kind === "thinking"}
        onSend={handleSendText}
        suggestions={suggestions}
        onVoiceClick={handleDockVoiceClick}
        isListening={speech.isListening}
        interimTranscript={speech.interimTranscript}
        heightProgress={dockProgress}
        onHeightChange={setDockProgress}
      />

      {/* CONFIGURE STATE — radial settings ring */}
      <RadialRing
        isOpen={radialOpen}
        expandedSegment={expandedSegment}
        onSegmentClick={handleSegmentClick}
        dockProgress={dockProgress}
        onClose={() => {
          setRadialOpen(false);
          setExpandedSegment(null);
        }}
      />

      {/* Session history trace */}
      <SessionTrace
        history={chat.history}
        streamingText={streamingText}
        onScrubToTurn={handleScrubToTurn}
      />

      {/* Chrome controls — visible on mouse activity or first Tab press */}
      <div
        className={`fixed left-1/2 top-4 z-[80] flex -translate-x-1/2 gap-1.5 rounded-2xl px-1.5 py-1 transition-opacity duration-500 ${
          chromeVisible ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        style={{
          background: "var(--aera-glass-bg)",
          backdropFilter: "blur(24px) saturate(var(--aera-glass-saturate))",
          WebkitBackdropFilter: "blur(24px) saturate(var(--aera-glass-saturate))",
          border: "1px solid var(--aera-glass-border)",
          boxShadow: "0 8px 32px rgba(0,0,0,0.4), inset 0 1px 0 var(--aera-glass-border)",
        }}
      >
        {/* Settings glyph */}
        <button
          type="button"
          onClick={toggleRadial}
          aria-label="Open settings"
          className="grid h-8 w-8 place-items-center rounded-xl text-ink-faint transition-all duration-150 hover:bg-ink/[0.06] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3" />
            <path d="M12 1v2m0 18v2M4.22 4.22l1.42 1.42m12.72 12.72 1.42 1.42M1 12h2m18 0h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
          </svg>
        </button>
        {/* Knowledge base glyph */}
        <button
          type="button"
          onClick={() => setIsKnowledgeOpen(true)}
          aria-label="Open knowledge base"
          className="grid h-8 w-8 place-items-center rounded-xl text-ink-faint transition-all duration-150 hover:bg-ink/[0.06] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
          </svg>
        </button>
        {/* Screen-share co-browsing toggle */}
        <button
          type="button"
          onClick={() => {
            if (screenShare.isSharing) {
              screenShare.stop();
              showToast("Screen sharing stopped");
            } else {
              void screenShare.start().then((ok) => {
                if (ok) showToast("Screen sharing started — I can see what you share now");
                else if (screenShare.error) showToast(screenShare.error);
              });
            }
          }}
          aria-label={screenShare.isSharing ? "Stop screen sharing" : "Share your screen"}
          title={screenShare.isSharing ? "Stop screen sharing" : "Share your screen"}
          className={`grid h-8 w-8 place-items-center rounded-xl transition-all duration-150 ${
            screenShare.isSharing
              ? "bg-emerald-500/20 text-emerald-400"
              : "text-ink-faint hover:bg-ink/[0.06] hover:text-ink"
          }`}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="2" y="4" width="20" height="13" rx="2" />
            <path d="M8 21h8M12 17v4" />
            {screenShare.isSharing && <circle cx="19" cy="7" r="2.2" fill="currentColor" stroke="none" />}
          </svg>
        </button>
        {/* Mute toggle */}
        <button
          type="button"
          onClick={toggleMute}
          aria-label={micMuted ? "Unmute mic" : "Mute mic"}
          className={`grid h-8 w-8 place-items-center rounded-xl transition-all duration-150 ${
            micMuted
              ? "bg-ink/[0.08] text-ink"
              : "text-ink-faint hover:bg-ink/[0.06] hover:text-ink"
          }`}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
            {micMuted ? (
              <>
                <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
                <path d="M19 11a7 7 0 0 1-14 0" />
                <path d="M12 18v3" />
                <line x1="1" y1="1" x2="23" y2="23" strokeWidth="2" />
              </>
            ) : (
              <>
                <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
                <path d="M19 11a7 7 0 0 1-14 0" />
                <path d="M12 18v3" />
              </>
            )}
          </svg>
        </button>
        {/* Status indicator */}
        <div
          className="grid h-8 w-8 place-items-center rounded-xl"
          style={{
            background: status === "error" ? "rgba(255,90,69,0.08)" : "transparent",
          }}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              status === "ready" ? "bg-emerald-400" : status === "error" ? "bg-red-400" : "bg-amber-400 animate-pulse"
            }`}
          />
        </div>
        {/* Theme toggle */}
        <button
          type="button"
          onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          className="grid h-8 w-8 place-items-center rounded-xl text-ink-faint transition-all duration-150 hover:bg-ink/[0.06] hover:text-ink"
        >
          {theme === "dark" ? (
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5">
              <circle cx="12" cy="12" r="5" />
              <path d="M12 1v2m0 18v2M4.22 4.22l1.42 1.42m12.72 12.72 1.42 1.42M1 12h2m18 0h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
        {/* Cmd+K hint */}
        <div className="grid h-8 place-items-center rounded-xl px-2">
          <span className="font-mono text-[0.5rem] text-ink-faint/50">/</span>
        </div>
        {/* Admin dashboard — opens /admin (analytics + leads) in a new tab */}
        <a
          href="/admin"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open admin dashboard"
          title="Admin dashboard"
          className="grid h-8 w-8 place-items-center rounded-xl text-ink-faint transition-all duration-150 hover:bg-ink/[0.06] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M12 2 4 5v6c0 5 3.4 8.7 8 11 4.6-2.3 8-6 8-11V5l-8-3Z" />
            <path d="M9 12l2 2 4-4" />
          </svg>
        </a>
      </div>

      {/* Breathing dot — tap to toggle dock */}
      <button
        type="button"
        onClick={toggleDock}
        aria-label={isDockOpen ? "Close chat" : "Open chat"}
        className="fixed left-1/2 z-[70] -translate-x-1/2 transition-all duration-500"
        style={{ bottom: isDockOpen ? Math.min(currentDockHeight + 16, window.innerHeight * 0.9 + 76) : 24 }}
      >
        <span
          className="block h-2.5 w-2.5 rounded-full"
          style={{
            background: "rgb(var(--aera-ink))",
            boxShadow: `0 0 12px var(--aera-border-strong), 0 0 4px var(--aera-border)`,
            animation: "animate-dot-breathe 2.4s ease-in-out infinite",
          }}
        />
      </button>

      {/* Settings panel — opened by radial ring segments */}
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
        sttLang={sttLang}
        onSttLangChange={setSttLang}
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
        vertical={settings.vertical}
        onVerticalChange={(vertical) => setSettings((s) => ({ ...s, vertical }))}
        personaId={settings.personaId}
        onOpenPersonaBuilder={() => setIsPersonaBuilderOpen(true)}
        customPrompt={settings.customPrompt}
        onCustomPromptChange={(customPrompt) => setSettings((s) => ({ ...s, customPrompt }))}
        pttKey={settings.pttKey}
        onPttKeyChange={(pttKey) => setSettings((s) => ({ ...s, pttKey }))}
        avatarId={settings.avatarId}
        onAvatarIdChange={(avatarId) => setSettings((s) => ({ ...s, avatarId }))}
        customAvatarUrl={settings.customAvatarUrl}
        onCustomAvatarUrlChange={(customAvatarUrl) => setSettings((s) => ({ ...s, customAvatarUrl }))}
        customGender={settings.customGender}
        onCustomGenderChange={(customGender) => setSettings((s) => ({ ...s, customGender }))}
        deviceId={chat.deviceId}
      />

      {/* Persona Builder — no-code custom persona creation, opened from Settings */}
      <PersonaBuilderPanel
        isOpen={isPersonaBuilderOpen}
        onClose={() => setIsPersonaBuilderOpen(false)}
        selectedPersonaId={settings.personaId}
        onSelectPersona={(personaId) => setSettings((s) => ({ ...s, personaId }))}
      />

      {/* Knowledge base panel — upload/paste docs to ground answers (RAG) */}
      <KnowledgePanel
        isOpen={isKnowledgeOpen}
        onClose={() => setIsKnowledgeOpen(false)}
        deviceId={chat.deviceId}
      />

      {/* Toast */}
      <Toast message={toast} />

      {/* Notification stack */}
      <NotificationStack notifications={notifications} onDismiss={dismissNotification} />

      {/* Command palette (Cmd/Ctrl+K or /) */}
      <CommandPalette
        isOpen={commandPalette.isOpen}
        onClose={commandPalette.close}
        onExecute={handleCommandPaletteAction}
      />

      {/* Status banner */}
      {banner && (
        <StatusBanner
          kind={banner.kind}
          message={banner.message}
          onRetry={handleRetry}
          checking={statusChecking}
          onDismiss={banner.kind === "notice" ? () => setBanner(null) : undefined}
        />
      )}
    </>
  );
}