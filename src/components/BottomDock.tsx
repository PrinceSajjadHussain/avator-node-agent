import { useState, useEffect, useRef, useCallback } from "react";

interface BottomDockProps {
  isOpen: boolean;
  onClose: () => void;
  history: Array<{ role: "user" | "agent"; text: string; ts: number }>;
  streamingText: string;
  isThinking: boolean;
  onSend: (text: string, image?: string | null) => void;
  suggestions: string[];
  onVoiceClick: () => void;
  isListening: boolean;
  heightProgress: number;
  onHeightChange: (h: number) => void;
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const BAR_HEIGHT = 64;
const MIN_PROGRESS = 0.05;
const MAX_PROGRESS = 1.0;

export function BottomDock({
  isOpen,
  onClose,
  history,
  streamingText,
  isThinking,
  onSend,
  suggestions,
  onVoiceClick,
  isListening,
  heightProgress,
  onHeightChange,
}: BottomDockProps) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const dragRef = useRef({
    dragging: false,
    startY: 0,
    startProgress: 0,
    velocity: 0,
    lastY: 0,
    lastTime: 0,
  });

  const getMaxHeight = useCallback(() => {
    return typeof window !== "undefined" ? window.innerHeight * 0.9 : 800;
  }, []);

  useEffect(() => {
    if (isOpen && heightProgress > 0.1) inputRef.current?.focus();
  }, [isOpen, heightProgress]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [history, streamingText, isOpen]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const el = e.currentTarget as HTMLElement;
      el.setPointerCapture(e.pointerId);
      dragRef.current = {
        dragging: true,
        startY: e.clientY,
        startProgress: heightProgress,
        velocity: 0,
        lastY: e.clientY,
        lastTime: performance.now(),
      };
    },
    [heightProgress]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d.dragging) return;
      const now = performance.now();
      const dt = now - d.lastTime || 1;
      const maxH = getMaxHeight();
      const availableH = maxH - BAR_HEIGHT;
      const deltaY = d.startY - e.clientY;
      const deltaProgress = deltaY / availableH;
      const newProgress = clamp(d.startProgress + deltaProgress, MIN_PROGRESS, MAX_PROGRESS);
      d.velocity = (d.lastY - e.clientY) / dt;
      d.lastY = e.clientY;
      d.lastTime = now;
      onHeightChange(newProgress);
    },
    [getMaxHeight, onHeightChange]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      d.dragging = false;
      const el = e.currentTarget as HTMLElement;
      el.releasePointerCapture(e.pointerId);
      const maxH = getMaxHeight();
      const availableH = maxH - BAR_HEIGHT;
      const momentum = (d.velocity * 120) / availableH;
      const finalProgress = clamp(heightProgress + momentum, MIN_PROGRESS, MAX_PROGRESS);
      onHeightChange(finalProgress);
    },
    [heightProgress, getMaxHeight, onHeightChange]
  );

  const handleSend = useCallback(() => {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  }, [draft, onSend]);

  const showMessages = heightProgress > 0.1;
  const maxH = getMaxHeight();
  const currentHeight = isOpen ? BAR_HEIGHT + heightProgress * (maxH - BAR_HEIGHT) : BAR_HEIGHT;
  const isStreaming = !!streamingText || isThinking;

  return (
    <div
      role="dialog"
      aria-label="Chat dock"
      className="fixed bottom-0 left-0 z-[90] flex w-full flex-col rounded-t-3xl border-t transition-[height] duration-200"
      style={{
        height: currentHeight,
        background: "var(--aera-glass-bg)",
        backdropFilter: "blur(48px) saturate(1.5)",
        WebkitBackdropFilter: "blur(48px) saturate(1.5)",
        borderColor: isStreaming ? "var(--aera-border-strong)" : "var(--aera-border)",
        boxShadow: isStreaming
          ? "0 -8px 40px rgba(128,128,128,0.04), inset 0 1px 0 var(--aera-glass-border)"
          : "inset 0 1px 0 var(--aera-glass-border)",
      }}
    >
      {isStreaming && (
        <div className="absolute top-0 left-0 right-0 h-px pointer-events-none" style={{
          background: "linear-gradient(90deg, transparent 0%, var(--aera-border-strong) 50%, transparent 100%)",
        }} />
      )}

      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="flex shrink-0 cursor-grab items-center justify-center py-2 active:cursor-grabbing"
        style={{ touchAction: "none" }}
      >
        <span className="h-1 w-10 rounded-full" style={{ background: "var(--aera-border-strong)" }} />
      </div>

      {showMessages && (
        <div
          ref={listRef}
          className="flex-1 overflow-y-auto px-5 pb-2"
          style={{ scrollbarWidth: "thin" }}
        >
          {history.length === 0 && !streamingText && !isThinking ? (
            <p className="py-8 text-center font-mono text-[0.62rem] uppercase tracking-[0.24em] text-ink-faint">
              Say something to start
            </p>
          ) : (
            <div className="space-y-3">
              {history.map((turn, i) => (
                <div
                  key={i}
                  className={`flex animate-fade-in ${turn.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  {turn.role === "user" ? (
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-sm leading-relaxed text-ink" style={{
                      background: "var(--aera-border)",
                      border: "1px solid var(--aera-glass-border)",
                    }}>
                      <span className="mb-0.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                        {formatTime(turn.ts)}
                      </span>
                      {turn.text}
                    </div>
                  ) : (
                    <div className="max-w-[85%] py-2.5 pl-3 text-sm leading-relaxed text-ink-dim" style={{ borderLeft: "2px solid var(--aera-border-strong)" }}>
                      <span className="mb-0.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                        {formatTime(turn.ts)}
                      </span>
                      {turn.text}
                    </div>
                  )}
                </div>
              ))}

              {isThinking && !streamingText && (
                <div className="flex animate-fade-in justify-start">
                  <div className="flex items-center gap-1.5 py-2">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: "rgb(var(--aera-ink))" }} />
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full [animation-delay:150ms]" style={{ background: "rgb(var(--aera-ink))" }} />
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full [animation-delay:300ms]" style={{ background: "rgb(var(--aera-ink))" }} />
                  </div>
                </div>
              )}

              {streamingText && (
                <div className="flex animate-fade-in justify-start">
                  <div className="max-w-[85%] py-2.5 pl-3 text-sm leading-relaxed text-ink-dim" style={{ borderLeft: "2px solid var(--aera-border-strong)" }}>
                    {streamingText}
                    <span className="ml-0.5 inline-block h-3.5 w-[2px] animate-pulse align-text-bottom" style={{ background: "rgb(var(--aera-ink))" }} />
                  </div>
                </div>
              )}
            </div>
          )}

          {suggestions.length > 0 && showMessages && (
            <div className="flex flex-wrap gap-2 pt-3">
              {suggestions.map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSend(s)}
                  className="animate-fade-in rounded-full px-3 py-1.5 text-left text-xs text-ink-dim transition-colors hover:bg-ink/[0.08]"
                  style={{
                    background: "var(--aera-border)",
                    border: "1px solid var(--aera-glass-border)",
                    animationDelay: `${i * 60}ms`,
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2 px-4 py-3" style={{ borderTop: "1px solid var(--aera-border)" }}>
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={"Type a message\u2026"}
          autoComplete="off"
          className="min-w-0 flex-1 rounded-full px-4 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none"
          style={{
            background: "var(--aera-border)",
            border: "1px solid var(--aera-glass-border)",
            backdropFilter: "blur(8px)",
          }}
        />
        <button
          type="button"
          onClick={onVoiceClick}
          aria-label={isListening ? "Stop listening" : "Start voice input"}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full transition-all duration-200"
          style={{
            background: isListening ? "var(--aera-border-strong)" : "var(--aera-border)",
            border: `1px solid ${isListening ? "var(--aera-border-strong)" : "var(--aera-border)"}`,
            backdropFilter: "blur(12px)",
            boxShadow: isListening ? "0 0 16px var(--aera-border-strong), inset 0 1px 0 var(--aera-glass-border)" : "inset 0 1px 0 var(--aera-glass-border)",
            color: isListening ? "#f7f7f5" : "rgba(247,247,245,0.55)",
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
            <path d="M19 11a7 7 0 0 1-14 0" />
            <path d="M12 18v3" />
          </svg>
        </button>
        <button
          type="button"
          onClick={handleSend}
          aria-label="Send"
          disabled={!draft.trim()}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full transition-all duration-200 hover:scale-105 active:scale-95 disabled:opacity-30 disabled:hover:scale-100"
          style={{
            background: draft.trim() ? "rgb(var(--aera-ink))" : "var(--aera-border)",
            color: draft.trim() ? "rgb(var(--aera-void))" : "rgb(var(--aera-ink) / 0.32)",
            boxShadow: draft.trim() ? "0 0 16px var(--aera-border), inset 0 1px 0 var(--aera-glass-border)" : "none",
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
            <path d="M3 20.5v-17l19 8.5-19 8.5Zm2-2.9L16.5 12 5 6.4v4.6l7.5 1L5 13Z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dock"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-ink-dim transition-all duration-200 hover:text-ink"
          style={{
            background: "var(--aera-border)",
            border: "1px solid var(--aera-glass-border)",
            backdropFilter: "blur(12px)",
            boxShadow: "inset 0 1px 0 var(--aera-glass-border)",
          }}
        >
          &#x2715;
        </button>
      </div>
    </div>
  );
}
