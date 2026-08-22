import { forwardRef, useEffect, useImperativeHandle } from "react";
import { useAvatar } from "../hooks/useAvatar";
import { AvatarErrorBoundary } from "./AvatarErrorBoundary";
import type {
  AvatarAppearance,
  AvatarMode,
  AvatarPreset,
  Emotion,
  SpeechStreamHandle,
  SttLang,
  WidgetStateKind,
} from "../types";

export interface AvatarStageHandle {
  speak: (text: string, opts?: { lang?: SttLang; mood?: Emotion | null }) => Promise<void>;
  startStream: (opts?: { lang?: SttLang }) => SpeechStreamHandle;
  stopSpeaking: () => void;
  duckSpeaking: (factor: number) => void;
  restoreSpeaking: () => void;
  resumeAudio: () => void;
  mode: AvatarMode | null;
}

interface AvatarStageProps {
  state: WidgetStateKind;
  voiceURI: string | null;
  rate: number;
  volume: number;
  appearance: AvatarAppearance;
  reducedMotion: boolean;
  neuralVoice: boolean;
  voiceEngine: string;
  avatar: AvatarPreset;
  fullscreen?: boolean;
  onModeResolved?: (mode: AvatarMode, fallbackMessage: string | null) => void;
}

/**
 * Hosts the 3D avatar canvas. Owns the TalkingHead/procedural lifecycle via
 * useAvatar (a useEffect + container ref underneath) and exposes
 * speak()/stopSpeaking()/resumeAudio() imperatively so parents can drive
 * speech without re-rendering this subtree.
 */
export const AvatarStage = forwardRef<AvatarStageHandle, AvatarStageProps>(function AvatarStage(
  { state, voiceURI, rate, volume, appearance, reducedMotion, neuralVoice, voiceEngine, avatar, fullscreen, onModeResolved },
  ref
) {
  const {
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
  } = useAvatar({ voiceURI, rate, volume, appearance, reducedMotion, neuralVoice, voiceEngine, avatar });

  useImperativeHandle(
    ref,
    () => ({ speak, startStream, stopSpeaking, duckSpeaking, restoreSpeaking, resumeAudio, mode }),
    [speak, startStream, stopSpeaking, duckSpeaking, restoreSpeaking, resumeAudio, mode]
  );

  useEffect(() => {
    setListening(state === "listening");
    setThinking(state === "thinking");
  }, [state, setListening, setThinking]);

  useEffect(() => {
    if (mode) onModeResolved?.(mode, loadError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  return (
    <div
      className={`relative w-full overflow-hidden ${
        fullscreen ? "h-full rounded-none" : "aspect-[3/4] rounded-[20px]"
      }`}
    >
      <div className="fx-stage-grid" aria-hidden="true" />
      <AvatarErrorBoundary>
        <div ref={stageRef} className="relative z-[2] h-full w-full" />
      </AvatarErrorBoundary>
      <div className="fx-scanline" data-state={state} aria-hidden="true" />
      <div className="fx-pedestal-glow" data-state={state} aria-hidden="true" />

      {isLoading && (
        <div className="absolute inset-0 z-[4] flex flex-col items-center justify-center gap-3 rounded-[20px] bg-void-2/70">
          <div className="fx-loader-ring h-16 w-16 rounded-full" />
          <div className="fx-skeleton h-2 w-28 rounded-full" />
          <p className="font-mono text-[0.6rem] uppercase tracking-widest text-ink-faint">
            Loading avatar…
          </p>
        </div>
      )}
    </div>
  );
});