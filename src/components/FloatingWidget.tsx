import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useDraggableResizable } from "../hooks/useDraggableResizable";
import { STATE_META, type MicMode, type PttKey, type WidgetStateKind } from "../types";
import { Waveform } from "./Waveform";

interface FloatingWidgetProps {
  state: WidgetStateKind;
  historyCount: number;
  isHistoryOpen: boolean;
  onToggleHistory: () => void;
  isListening: boolean;
  micDisabled: boolean;
  muteDisabled: boolean;
  micMuted: boolean;
  onToggleMute: () => void;
  onMicClick: () => void;
  micMode: MicMode;
  onMicDown: () => void;
  onMicUp: () => void;
  micLevelRef: React.RefObject<HTMLElement>;
  stateLabel?: string;
  pttKey: PttKey;
  isFullscreen: boolean;
  onFullscreenChange: (v: boolean) => void;
  isRecording: boolean;
  recordingDuration: number;
  onToggleRecording: () => void;
  children: ReactNode;
}

const ARC_ANIMATION: Record<WidgetStateKind, string> = {
  idle: "",
  listening: "animate-arc-travel",
  thinking: "animate-arc-orbit",
  speaking: "animate-arc-shimmer",
  error: "",
};

const ARC_GLOW: Record<WidgetStateKind, string> = {
  idle: "opacity-[0.04]",
  listening: "opacity-60",
  thinking: "opacity-40",
  speaking: "opacity-50",
  error: "opacity-0",
};

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function FloatingWidget({
  state,
  historyCount,
  isHistoryOpen,
  onToggleHistory,
  isListening,
  micDisabled,
  muteDisabled,
  micMuted,
  onToggleMute,
  onMicClick,
  micMode,
  onMicDown,
  onMicUp,
  micLevelRef,
  stateLabel,
  pttKey,
  isFullscreen,
  onFullscreenChange,
  isRecording,
  recordingDuration,
  onToggleRecording,
  children,
}: FloatingWidgetProps) {
  const { widgetRef, dragHandleRef, resizeHandleRef, onDragPointerDown, onResizePointerDown } =
    useDraggableResizable();
  const meta = STATE_META[state];

  const [fakeFullscreen, setFakeFullscreen] = useState(false);
  const fullscreen = isFullscreen || fakeFullscreen;

  useEffect(() => {
    const onFsChange = () => onFullscreenChange(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, [onFullscreenChange]);

  useEffect(() => {
    onFullscreenChange(fullscreen);
  }, [fullscreen, onFullscreenChange]);

  useEffect(() => {
    if (!fakeFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFakeFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fakeFullscreen]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    if (fakeFullscreen) {
      setFakeFullscreen(false);
      return;
    }
    const el = widgetRef.current;
    if (!el) return;
    if (typeof el.requestFullscreen === "function") {
      el.requestFullscreen().catch(() => setFakeFullscreen(true));
    } else {
      setFakeFullscreen(true);
    }
  }, [fakeFullscreen, widgetRef]);

  return (
    <div
      ref={widgetRef}
      data-state={state}
      className={`fixed flex flex-col select-none bg-ink/[0.03] backdrop-blur-2xl border border-ink/[0.08] shadow-float-panel transition-all duration-500 ${
        fullscreen
          ? "inset-0 z-[85] h-full w-full rounded-none"
          : "bottom-6 right-6 z-[80] w-[260px] overflow-visible rounded-[28px_28px_28px_10px]"
      }`}
    >
      {/* Light-arc: top-edge animated accent */}
      <div className="pointer-events-none absolute top-0 left-4 right-4 h-[2px] overflow-hidden rounded-full">
        <div
          className={`h-full w-full rounded-full ${ARC_ANIMATION[state]} ${ARC_GLOW[state]}`}
          style={{
            background:
              state === "idle"
                ? "var(--aera-border-strong)"
                : state === "thinking"
                  ? `linear-gradient(90deg, transparent, var(--aera-border-strong), transparent)`
                  : state === "speaking"
                    ? `linear-gradient(90deg, var(--aera-border), var(--aera-border-strong), var(--aera-border))`
                    : `linear-gradient(90deg, transparent 0%, var(--aera-border-strong) 50%, transparent 100%)`,
          }}
        />
      </div>

      {/* Drag handle / control bar */}
      <div
        ref={dragHandleRef}
        onPointerDown={onDragPointerDown}
        className={`relative z-10 flex items-center gap-1 px-3 py-2.5 ${fullscreen ? "" : "cursor-grab active:cursor-grabbing"}`}
      >
        {!fullscreen && <span className="font-mono text-[0.6rem] tracking-widest text-ink-faint select-none">::</span>}
        <span className="flex-1" />

        {/* Record */}
        <button
          data-no-drag
          type="button"
          onClick={onToggleRecording}
          title={isRecording ? "Stop recording" : "Record conversation"}
          aria-label={isRecording ? "Stop recording" : "Record conversation"}
          className="grid h-[26px] w-[26px] place-items-center rounded-lg border border-transparent bg-ink/[0.04] text-ink-faint transition-all duration-300 hover:bg-ink/[0.08] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill={isRecording ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
            {isRecording ? (
              <rect x="6" y="6" width="12" height="12" rx="2" />
            ) : (
              <>
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="4" />
              </>
            )}
          </svg>
        </button>
        {isRecording && (
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-ink/70 animate-recording-blink" />
            <span className="font-mono text-[0.5rem] tracking-wider text-ink-faint">
              {formatDuration(recordingDuration)}
            </span>
          </span>
        )}

        {/* Mute */}
        <button
          data-no-drag
          type="button"
          onClick={onToggleMute}
          disabled={muteDisabled}
          aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
          aria-pressed={micMuted}
          title={micMuted ? "Unmute microphone" : "Mute microphone"}
          className="grid h-[26px] w-[26px] place-items-center rounded-lg border border-transparent bg-ink/[0.04] text-ink-faint transition-all duration-300 hover:bg-ink/[0.08] hover:text-ink disabled:opacity-40"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
            <path d="M19 11a7 7 0 0 1-14 0" />
            <path d="M12 18v3" />
            <line x1="4.5" y1="4.5" x2="19.5" y2="19.5" />
          </svg>
        </button>

        {/* Fullscreen */}
        <button
          data-no-drag
          type="button"
          onClick={toggleFullscreen}
          aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          className="grid h-[26px] w-[26px] place-items-center rounded-lg border border-transparent bg-ink/[0.04] text-ink-faint transition-all duration-300 hover:bg-ink/[0.08] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
            {fullscreen ? (
              <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
            ) : (
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            )}
          </svg>
        </button>

        {/* Chat */}
        <button
          data-no-drag
          type="button"
          onClick={onToggleHistory}
          aria-label="Chat"
          title="Chat"
          className="relative grid h-[26px] w-[26px] place-items-center rounded-lg border border-transparent bg-ink/[0.04] text-ink-faint transition-all duration-300 hover:bg-ink/[0.08] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
          </svg>
          {historyCount > 0 && (
            <span className="absolute -right-1 -top-1 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-ink/15 px-1 font-mono text-[0.45rem] font-bold text-ink">
              {historyCount > 99 ? "99+" : historyCount}
            </span>
          )}
        </button>

        {/* Status chip */}
        <span className="flex items-center gap-1 font-mono text-[0.55rem] uppercase tracking-widest text-ink-faint">
          <span aria-hidden="true">{meta.icon}</span>
          <span>{stateLabel ?? meta.label}</span>
        </span>
      </div>

      {/* Children / content area */}
      <div className={`relative z-10 ${fullscreen ? "mx-4 mb-2 min-h-0 flex-1" : "mx-2.5 mb-2.5"}`}>{children}</div>

      {/* Waveform placeholder */}
      <div className={`relative z-10 ${fullscreen ? "mx-4" : "mx-2.5"} mb-2`}>
        <Waveform
          audioContext={null}
          mode="input"
          width={fullscreen ? 600 : 224}
          height={32}
          active={state === "listening" || state === "speaking"}
          className="w-full opacity-60"
        />
      </div>

      {/* Mic button with presence ring */}
      <div className="relative z-10 flex flex-col items-center gap-2 pb-5 pt-1">
        {/* Presence ring: outer light-arc, mid glass, inner bloom */}
        <div className="relative">
          {/* Outer light-arc ring (state indicator) */}
          <div
            className={`absolute inset-[-6px] rounded-full border border-ink/[0.08] transition-all duration-700 ${
              state === "listening"
                ? "border-ink/[0.25] shadow-[0_0_16px_var(--aera-border-strong)]"
                : state === "thinking"
                  ? "border-ink/[0.18] shadow-[0_0_12px_var(--aera-border)]"
                  : state === "speaking"
                    ? "border-ink/[0.22] shadow-[0_0_20px_var(--aera-border-strong)]"
                    : ""
            }`}
          />
          {/* Mid glass border ring (structural) */}
          <div className="absolute inset-[-3px] rounded-full border border-ink/[0.10]" />
          {/* Inner soft bloom (activity) */}
          {isListening && (
            <span
              className="absolute inset-[-8px] rounded-full bg-ink/[0.04] animate-presence-pulse"
              aria-hidden="true"
            />
          )}

          {/* Mic button */}
          <button
            ref={micLevelRef as React.RefObject<HTMLButtonElement>}
            type="button"
            disabled={micDisabled}
            aria-label={micMode === "hold" ? "Hold to talk" : "Talk"}
            aria-pressed={isListening}
            onClick={micMode === "toggle" ? onMicClick : undefined}
            onPointerDown={micMode === "hold" ? (e) => { e.preventDefault(); onMicDown(); } : undefined}
            onPointerUp={micMode === "hold" ? (e) => { e.preventDefault(); onMicUp(); } : undefined}
            onPointerLeave={micMode === "hold" ? () => onMicUp() : undefined}
            onPointerCancel={micMode === "hold" ? () => onMicUp() : undefined}
            onContextMenu={micMode === "hold" ? (e) => e.preventDefault() : undefined}
            className={`relative grid h-12 w-12 place-items-center rounded-full border border-ink/[0.12] bg-ink/[0.06] text-ink-faint transition-all duration-300 disabled:cursor-not-allowed disabled:opacity-40 ${
              micMode === "hold" ? "touch-none select-none" : ""
            } ${
              isListening
                ? "text-ink border-ink/[0.25]"
                : state === "thinking"
                  ? "text-ink border-ink/[0.18]"
                  : state === "speaking"
                    ? "text-ink border-ink/[0.22]"
                    : "hover:border-ink/[0.20] hover:text-ink"
            }`}
          >
            {isListening && (
              <span className="absolute inset-0 -z-10 animate-mic-pulse rounded-full bg-ink/[0.08]" aria-hidden="true" />
            )}
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
              <path d="M19 11a7 7 0 0 1-14 0" />
              <path d="M12 18v3" />
            </svg>
          </button>
        </div>

        {/* Status text — mono label, ink-faint, no color coding */}
        <p className="font-mono text-[0.55rem] tracking-wider text-ink-faint">
          {micMuted
            ? "Mic muted"
            : isListening
              ? "Listening..."
              : state === "thinking"
                ? "Thinking..."
                : state === "speaking"
                  ? "Speaking..."
                  : micDisabled
                    ? "Mic unavailable"
                    : micMode === "hold"
                      ? "Hold to talk"
                      : "Tap to talk"}
        </p>
      </div>

      {/* Resize handle */}
      {!fullscreen && (
        <div
          ref={resizeHandleRef}
          onPointerDown={onResizePointerDown}
          title="Drag to resize"
          className="absolute bottom-0.5 right-0.5 h-4 w-4 cursor-nwse-resize opacity-30 hover:opacity-60 transition-opacity"
          style={{
            background:
              "linear-gradient(135deg, transparent 0 40%, var(--aera-border) 40% 46%, transparent 46% 60%, var(--aera-border) 60% 66%, transparent 66%)",
          }}
        />
      )}

      {/* Inline keyframe styles for light-arc animations */}
      <style>{`
        @keyframes arc-travel {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(100%); }
        }
        @keyframes arc-orbit {
          0% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
          100% { background-position: 0% 50%; }
        }
        @keyframes arc-shimmer {
          0% { opacity: 0.3; transform: scaleX(0.85); }
          50% { opacity: 0.7; transform: scaleX(1); }
          100% { opacity: 0.3; transform: scaleX(0.85); }
        }
        .animate-arc-travel {
          animation: arc-travel 1.8s ease-in-out infinite;
        }
        .animate-arc-orbit {
          animation: arc-orbit 4s ease-in-out infinite;
          background-size: 200% 100%;
        }
        .animate-arc-shimmer {
          animation: arc-shimmer 1.2s ease-in-out infinite;
        }
      `}</style>
    </div>
  );
}
