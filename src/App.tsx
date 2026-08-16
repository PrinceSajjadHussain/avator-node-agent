import { useCallback, useEffect, useRef, useState } from "react";
import { AvatarStage, type AvatarStageHandle } from "./components/AvatarStage";
import { FloatingWidget } from "./components/FloatingWidget";
import { ChatDrawer } from "./components/ChatDrawer";
import { SettingsPanel } from "./components/SettingsPanel";
import { Header } from "./components/Header";
import { Toast } from "./components/Toast";
import { useSpeechRecognition } from "./hooks/useSpeechRecognition";
import { useChat } from "./hooks/useChat";
import { useAudioLevel } from "./hooks/useAudioLevel";
import type { AvatarMode, SttLang, WidgetState } from "./types";

const LANG_KEY = "aera_lang_v1";
const SETTINGS_KEY = "aera_settings_v1";
const AUTO_GREET_KEY = "aera_auto_greeted_v1";

const GREETINGS = [
  "Hi there, happy to see you — how can I help you today?",
  "Hey, good to have you here. What's on your mind?",
  "Hi! I'm here and listening — what would you like to talk about?",
  "Hello there. What can I do for you today?",
];

interface PersistedSettings {
  voiceURI: string | null;
  rate: number;
  reducedMotion: boolean;
}

function loadSettings(): PersistedSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (raw && typeof raw === "object") {
      return { voiceURI: raw.voiceURI ?? null, rate: raw.rate ?? 1.02, reducedMotion: Boolean(raw.reducedMotion) };
    }
  } catch {
    /* ignore */
  }
  return { voiceURI: null, rate: 1.02, reducedMotion: false };
}

export default function App() {
  const [widgetState, setWidgetState] = useState<WidgetState>({ kind: "idle" });
  const [sttLang, setSttLang] = useState<SttLang>(() => (localStorage.getItem(LANG_KEY) as SttLang) || "en-US");
  const [settings, setSettings] = useState<PersistedSettings>(loadSettings);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [status, setStatus] = useState<"pending" | "ready" | "error">("pending");
  const [toast, setToast] = useState<string | null>(null);
  const [footerNote, setFooterNote] = useState("Loading avatar · Web Speech STT/TTS · Gemini reasoning");

  const avatarRef = useRef<AvatarStageHandle>(null);
  const toastTimerRef = useRef<number>();
  const hasAutoGreetedRef = useRef(false);
  const { meterRef, start: startMeter, stop: stopMeter } = useAudioLevel();
  const chat = useChat();

  const showToast = useCallback((message: string, ms = 4200) => {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  useEffect(() => {
    localStorage.setItem(LANG_KEY, sttLang);
  }, [sttLang]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    document.documentElement.dataset.reducedMotion = String(settings.reducedMotion);
  }, [settings]);

  // -------------------- server status --------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/status");
        const data = (await res.json()) as { ready?: boolean };
        if (cancelled) return;
        if (data.ready) {
          setStatus("ready");
        } else {
          setStatus("error");
          showToast("No model is currently available on the server.");
        }
      } catch {
        if (!cancelled) {
          setStatus("error");
          showToast("Couldn't reach the server.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // -------------------- chat + speech --------------------
  const speakReply = useCallback(
    async (text: string) => {
      setWidgetState({ kind: "speaking" });
      chat.logTurn("agent", text);
      await avatarRef.current?.speak(text, { lang: sttLang });
      setWidgetState({ kind: "idle" });
    },
    [chat, sttLang]
  );

  const handleUserMessage = useCallback(
    async (message: string) => {
      if (!message) {
        setWidgetState({ kind: "idle" });
        return;
      }
      setWidgetState({ kind: "thinking" });
      chat.logTurn("user", message);

      const result = await chat.sendMessage(message);
      if (!result.ok) {
        const errMsg = `Chat failed: ${result.error}`;
        setWidgetState({ kind: "error", message: errMsg });
        showToast(errMsg);
        window.setTimeout(() => setWidgetState({ kind: "idle" }), 1800);
        return;
      }
      await speakReply(result.reply ?? "");
    },
    [chat, showToast, speakReply]
  );

  const speech = useSpeechRecognition({
    lang: sttLang,
    onFinalResult: (transcript) => void handleUserMessage(transcript),
    onStart: () => {
      setWidgetState({ kind: "listening" });
      void startMeter();
    },
    onEnd: () => {
      stopMeter();
      setWidgetState((prev) => (prev.kind === "listening" ? { kind: "idle" } : prev));
    },
    onError: (message) => {
      stopMeter();
      showToast(message);
    },
  });

  const startListening = useCallback(() => {
    avatarRef.current?.resumeAudio();
    avatarRef.current?.stopSpeaking();
    speech.start();
  }, [speech]);

  const toggleMic = useCallback(() => {
    if (speech.isListening) speech.stop();
    else startListening();
  }, [speech, startListening]);

  // -------------------- keyboard shortcut: Space to toggle listening --------------------
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.code !== "Space") return;
      const target = e.target as HTMLElement | null;
      if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
      if (target?.isContentEditable) return;
      e.preventDefault();
      toggleMic();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleMic]);

  // -------------------- text input from drawer --------------------
  const handleSendText = useCallback(
    (text: string) => {
      avatarRef.current?.resumeAudio();
      avatarRef.current?.stopSpeaking();
      void handleUserMessage(text);
    },
    [handleUserMessage]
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
        startListening();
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
        onToggleLang={() => {
          const next: SttLang = sttLang === "en-US" ? "ur-PK" : "en-US";
          setSttLang(next);
          showToast(
            next === "en-US"
              ? "Listening in English."
              : "Listening in Urdu — accuracy depends on your browser's Urdu speech support (Chrome/Edge on desktop work best)."
          );
        }}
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
        onMicClick={toggleMic}
        micLevelRef={meterRef}
        stateLabel={widgetState.kind === "error" ? "ERROR" : undefined}
      >
        <AvatarStage
          ref={avatarRef}
          state={widgetState.kind}
          voiceURI={settings.voiceURI}
          rate={settings.rate}
          onModeResolved={handleModeResolved}
        />
      </FloatingWidget>

      <ChatDrawer
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        history={chat.history}
        onClear={chat.clearHistory}
        onSend={handleSendText}
        isListening={speech.isListening}
        micSupported={speech.isSupported}
        onMicClick={toggleMic}
      />

      <SettingsPanel
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        voiceURI={settings.voiceURI}
        onVoiceChange={(voiceURI) => setSettings((s) => ({ ...s, voiceURI }))}
        rate={settings.rate}
        onRateChange={(rate) => setSettings((s) => ({ ...s, rate }))}
        reducedMotion={settings.reducedMotion}
        onReducedMotionChange={(reducedMotion) => setSettings((s) => ({ ...s, reducedMotion }))}
      />

      <Toast message={toast} />
    </div>
  );
}
