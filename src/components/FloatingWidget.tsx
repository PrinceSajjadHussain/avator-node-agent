import type { ReactNode } from "react";
import { useDraggableResizable } from "../hooks/useDraggableResizable";
import { STATE_META, type WidgetStateKind } from "../types";

interface FloatingWidgetProps {
  state: WidgetStateKind;
  historyCount: number;
  isHistoryOpen: boolean;
  onToggleHistory: () => void;
  isListening: boolean;
  micDisabled: boolean;
  onMicClick: () => void;
  micLevelRef: React.RefObject<HTMLElement>;
  stateLabel?: string;
  children: ReactNode;
}

const STATE_RING_CLASS: Record<WidgetStateKind, string> = {
  idle: "border-line-strong",
  listening: "border-listening/60",
  thinking: "border-thinking/60",
  speaking: "border-cyan/60",
  error: "border-err/60",
};

const CHIP_TEXT_CLASS: Record<WidgetStateKind, string> = {
  idle: "text-ink-dim",
  listening: "text-listening",
  thinking: "text-thinking",
  speaking: "text-cyan-bright",
  error: "text-err",
};

/** The draggable/resizable floating panel that hosts the avatar stage and mic controls. */
export function FloatingWidget({
  state,
  historyCount,
  isHistoryOpen,
  onToggleHistory,
  isListening,
  micDisabled,
  onMicClick,
  micLevelRef,
  stateLabel,
  children,
}: FloatingWidgetProps) {
  const { widgetRef, dragHandleRef, resizeHandleRef, onDragPointerDown, onResizePointerDown } =
    useDraggableResizable();
  const meta = STATE_META[state];

  return (
    <div
      ref={widgetRef}
      data-state={state}
      className={`fixed bottom-6 right-6 z-[80] flex w-[252px] select-none flex-col overflow-visible rounded-[26px_26px_26px_8px] border bg-gradient-to-b from-cyan/[0.06] to-void-2 to-[55%] shadow-float-panel transition-colors duration-300 ${STATE_RING_CLASS[state]}`}
    >
      {/* corner accents */}
      <span className="pointer-events-none absolute -left-px -top-px h-4 w-4 rounded-tl-[26px] border-l border-t border-line-strong" />
      <span className="pointer-events-none absolute -right-px -top-px h-4 w-4 rounded-tr-[26px] border-r border-t border-line-strong" />
      <span className="pointer-events-none absolute -bottom-px -left-px h-4 w-4 border-b border-l border-line-strong" />
      <span className="pointer-events-none absolute -bottom-px -right-px h-4 w-4 border-b border-r border-line-strong" />

      <div
        ref={dragHandleRef}
        onPointerDown={onDragPointerDown}
        className="flex cursor-grab items-center gap-2 px-3.5 py-2.5 active:cursor-grabbing"
      >
        <span className="font-mono text-xs tracking-widest text-ink-faint">⋮⋮</span>
        <span className="flex-1" />
        <button
          data-no-drag
          type="button"
          onClick={onToggleHistory}
          aria-label="Chat history"
          title="Chat history"
          className={`relative grid h-[22px] w-[22px] place-items-center rounded-full border border-transparent text-ink-dim transition-all duration-200 hover:border-line hover:bg-white/[0.08] hover:text-cyan-bright ${
            isHistoryOpen ? "border-line-strong text-cyan-bright" : ""
          }`}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
          </svg>
          {historyCount > 0 && (
            <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-cyan px-1 font-mono text-[0.55rem] font-medium text-void">
              {historyCount > 99 ? "99+" : historyCount}
            </span>
          )}
        </button>
        <span className={`flex items-center gap-1 font-mono text-[0.6rem] uppercase tracking-widest ${CHIP_TEXT_CLASS[state]}`}>
          <span aria-hidden="true">{meta.icon}</span>
          <span>{stateLabel ?? meta.label}</span>
        </span>
      </div>

      <div className="relative mx-2.5 mb-2.5">{children}</div>

      <div className="flex flex-col items-center gap-1.5 pb-4 pt-1">
        <button
          ref={micLevelRef as React.RefObject<HTMLButtonElement>}
          type="button"
          onClick={onMicClick}
          disabled={micDisabled}
          aria-label="Talk"
          aria-pressed={isListening}
          className={`fx-mic-level relative grid h-11 w-11 place-items-center rounded-full border transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-40 ${
            isListening
              ? "border-listening bg-listening/15 text-listening"
              : state === "thinking"
                ? "border-thinking bg-thinking/15 text-thinking"
                : state === "speaking"
                  ? "border-cyan bg-cyan/15 text-cyan-bright"
                  : "border-line-strong bg-white/[0.04] text-ink hover:border-cyan/40 hover:text-cyan-bright"
          }`}
        >
          {isListening && (
            <span className="absolute inset-0 -z-10 animate-mic-pulse rounded-full bg-listening/40" aria-hidden="true" />
          )}
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
            <path d="M19 11a7 7 0 0 1-14 0" />
            <path d="M12 18v3" />
          </svg>
        </button>
        <p className="font-mono text-[0.58rem] tracking-wider text-ink-faint">
          {isListening ? "Listening…" : state === "thinking" ? "Thinking…" : state === "speaking" ? "Speaking…" : "Tap to talk · Space"}
        </p>
      </div>

      <div
        ref={resizeHandleRef}
        onPointerDown={onResizePointerDown}
        title="Drag to resize"
        className="absolute bottom-0.5 right-0.5 h-4 w-4 cursor-nwse-resize opacity-70"
        style={{
          background:
            "linear-gradient(135deg, transparent 0 40%, rgba(255,255,255,0.16) 40% 46%, transparent 46% 60%, rgba(255,255,255,0.16) 60% 66%, transparent 66%)",
        }}
      />
    </div>
  );
}
