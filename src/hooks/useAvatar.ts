import { useCallback, useEffect, useRef, useState } from "react";
import { createAvatar } from "../lib/avatarEngine";
import type { AvatarHandle, AvatarMode, SttLang } from "../types";

export interface UseAvatarOptions {
  voiceURI: string | null;
  rate: number;
}

export interface UseAvatarResult {
  stageRef: React.RefObject<HTMLDivElement>;
  mode: AvatarMode | null;
  isLoading: boolean;
  loadError: string | null;
  speak: (text: string, opts?: { lang?: SttLang }) => Promise<void>;
  stopSpeaking: () => void;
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

  useEffect(() => {
    if (!stageRef.current) return;
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    createAvatar(stageRef.current, () => ({
      voiceURI: optionsRef.current.voiceURI,
      rate: optionsRef.current.rate,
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const speak = useCallback((text: string, opts: { lang?: SttLang } = {}) => {
    if (!avatarRef.current) return Promise.resolve();
    return avatarRef.current.speak(text, { lang: opts.lang, rate: optionsRef.current.rate });
  }, []);

  const stopSpeaking = useCallback(() => {
    avatarRef.current?.stopSpeaking();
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

  return { stageRef, mode, isLoading, loadError, speak, stopSpeaking, setListening, setThinking, resumeAudio };
}
