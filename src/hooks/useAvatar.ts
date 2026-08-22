import { useCallback, useEffect, useRef, useState } from "react";
import { createAvatar } from "../lib/avatarEngine";
import type {
  AvatarAppearance,
  AvatarHandle,
  AvatarMode,
  AvatarPreset,
  Emotion,
  SpeechStreamHandle,
  SttLang,
  VoiceEngine,
} from "../types";

const NOOP_STREAM: SpeechStreamHandle = {
  append: () => {},
  done: Promise.resolve(),
  abort: () => {},
};

export interface UseAvatarOptions {
  voiceURI: string | null;
  rate: number;
  volume: number;
  appearance: AvatarAppearance;
  reducedMotion: boolean;
  /** Use the server's neural voices (edge-tts) when reachable. */
  neuralVoice: boolean;
  /** TTS engine: "kokoro" | "edge" | "browser". */
  voiceEngine: string;
  /** Which GLB to load; switching to a different model rebuilds the avatar. */
  avatar: AvatarPreset;
}

export interface UseAvatarResult {
  stageRef: React.RefObject<HTMLDivElement>;
  mode: AvatarMode | null;
  isLoading: boolean;
  loadError: string | null;
  speak: (text: string, opts?: { lang?: SttLang; mood?: Emotion | null }) => Promise<void>;
  startStream: (opts?: { lang?: SttLang }) => SpeechStreamHandle;
  stopSpeaking: () => void;
  duckSpeaking: (factor: number) => void;
  restoreSpeaking: () => void;
  setListening: (v: boolean) => void;
  setThinking: (v: boolean) => void;
  resumeAudio: () => void;
}

/**
 * Owns the TalkingHead (or procedural-fallback) avatar's lifecycle inside a
 * DOM container ref, so callers never touch the underlying engine directly.
 */
export function useAvatar(options: UseAvatarOptions): UseAvatarResult {
  const stageRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<AvatarHandle | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [mode, setMode] = useState<AvatarMode | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const avatarKey = options.avatar?.url ?? "none";

  useEffect(() => {
    if (!stageRef.current) return;
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    createAvatar(stageRef.current, () => ({
      voiceURI: optionsRef.current.voiceURI,
      rate: optionsRef.current.rate,
      volume: optionsRef.current.volume,
      appearance: optionsRef.current.appearance,
      reducedMotion: optionsRef.current.reducedMotion ?? false,
      neuralVoice: optionsRef.current.neuralVoice,
      voiceEngine: optionsRef.current.voiceEngine as VoiceEngine | undefined,
      avatar: optionsRef.current.avatar,
      gender: optionsRef.current.avatar?.gender ?? null,
    }))
      .then((handle) => {
        if (cancelled) {
          handle.dispose();
          return;
        }
        avatarRef.current = handle;
        setMode(handle.mode);
        setIsLoading(false);
        if (handle.mode !== "real") {
          setLoadError("Couldn't load the realistic 3D face — showing the fallback avatar instead.");
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setIsLoading(false);
        setLoadError(err instanceof Error ? err.message : "Avatar failed to load.");
      });

    return () => {
      cancelled = true;
      avatarRef.current?.dispose();
      avatarRef.current = null;
      // remove any leftover canvases so the new avatar renders in place
      if (stageRef.current) stageRef.current.innerHTML = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avatarKey]);

  useEffect(() => {
    avatarRef.current?.setAppearance(options.appearance);
  }, [options.appearance]);

  // Gaze tracking: while the cursor is over the avatar stage, the
  // avatar's eyes/head follow it; on leave (or when reduced motion is
  // requested) it releases back to the engine's own idle-look behavior.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    if (optionsRef.current.reducedMotion) return;

    const handleMove = (e: PointerEvent) => {
      if (optionsRef.current.reducedMotion) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      avatarRef.current?.setGazeTarget(nx, ny);
    };
    const handleLeave = () => {
      avatarRef.current?.setGazeTarget(null);
    };

    el.addEventListener("pointermove", handleMove);
    el.addEventListener("pointerleave", handleLeave);
    return () => {
      el.removeEventListener("pointermove", handleMove);
      el.removeEventListener("pointerleave", handleLeave);
      avatarRef.current?.setGazeTarget(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.reducedMotion, avatarKey]);

  const speak = useCallback((text: string, opts: { lang?: SttLang; mood?: Emotion | null } = {}) => {
    if (!avatarRef.current) return Promise.resolve();
    return avatarRef.current.speak(text, { ...opts, rate: optionsRef.current.rate });
  }, []);

  const startStream = useCallback((opts: { lang?: SttLang } = {}) => {
    if (!avatarRef.current) return NOOP_STREAM;
    return avatarRef.current.startStream(opts);
  }, []);

  const stopSpeaking = useCallback(() => {
    avatarRef.current?.stopSpeaking();
  }, []);

  const duckSpeaking = useCallback((factor: number) => {
    avatarRef.current?.duckSpeaking(factor);
  }, []);

  const restoreSpeaking = useCallback(() => {
    avatarRef.current?.restoreSpeaking();
  }, []);

  const setListening = useCallback((v: boolean) => {
    avatarRef.current?.setListening(v);
  }, []);

  const setThinking = useCallback((v: boolean) => {
    avatarRef.current?.setThinking(v);
  }, []);

  const resumeAudio = useCallback(() => {
    avatarRef.current?.resumeAudio();
  }, []);

  return {
    stageRef,
    mode,
    isLoading,
    loadError,
    speak,
    startStream,
    stopSpeaking,
    duckSpeaking,
    restoreSpeaking,
    setListening,
    setThinking,
    resumeAudio,
  };
}