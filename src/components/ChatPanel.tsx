import { useEffect, useRef, useState } from "react";
import type { ChatTurn, MicMode, TimelineEntry } from "../types";

interface ChatPanelProps {
  isOpen: boolean;
  onClose: () => void;
  history: ChatTurn[];
  /** The agent's reply currently streaming in, shown live in the bubble. */
  streamingText: string;
  isThinking: boolean;
  onClear: () => void;
  onSend: (text: string, image?: string | null) => void;
  isListening: boolean;
  micSupported: boolean;
  onMicClick: () => void;
  micMode: MicMode;
  onMicDown: () => void;
  onMicUp: () => void;
  suggestions: string[];
  timeline: TimelineEntry[];
}

const KIND_META: Record<TimelineEntry["kind"], { label: string; dot: string; labelClass: string }> = {
  "user-voice": { label: "You spoke", dot: "bg-listening", labelClass: "text-listening" },
  "avatar-voice": { label: "Avatar spoke", dot: "bg-cyan", labelClass: "text-cyan-bright" },
  typed: { label: "You typed", dot: "bg-ink-faint", labelClass: "text-ink-dim" },
};

function downloadFile(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportStamp() {
  return new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * Reads an image file and returns a compact JPEG data URL (max 1024px) so the
 * chat payload stays small enough for the vision model.
 */
function fileToDataUrl(file: File, maxDim = 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(fr.error ?? new Error("Could not read image"));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not decode image"));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        if (scale >= 1 && String(fr.result).length < 2_500_000) {
          resolve(String(fr.result));
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(fr.result));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      img.src = String(fr.result);
    };
    fr.readAsDataURL(file);
  });
}

/**
 * Main chatbot-style conversation panel: real-time bubbles on the right of
 * the avatar, streaming replies, typing indicator, suggestion chips, mic +
 * text input, and an Activity tab for the voice timeline.
 */
export function ChatPanel({
  isOpen,
  onClose,
  history,
  streamingText,
  isThinking,
  onClear,
  onSend,
  isListening,
  micSupported,
  onMicClick,
  micMode,
  onMicDown,
  onMicUp,
  suggestions,
  timeline,
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [view, setView] = useState<"chat" | "activity">("chat");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const atBottomRef = useRef(true);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [history, streamingText, view, isOpen]);

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  function handleSend() {
    const text = draft.trim();
    if (!text && !attachedImage) return;
    setDraft("");
    const image = attachedImage;
    setAttachedImage(null);
    onSend(text || "What do you see in this image?", image);
  }

  async function handleImageFile(file: File | undefined | null) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setAttachedImage(null);
      return;
    }
    try {
      setAttachedImage(await fileToDataUrl(file));
    } catch {
      setAttachedImage(null);
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const file = Array.from(e.clipboardData.items)
      .map((item) => item.getAsFile())
      .find((f) => f && f.type.startsWith("image/"));
    if (file) {
      e.preventDefault();
      void handleImageFile(file);
    }
  }

  function handleExportTxt() {
    if (!history.length) return;
    const lines = [
      `AERA chat export — ${new Date().toLocaleString()}`,
      "================================",
      ...history.map((t) => `[${formatTime(t.ts)}] ${t.role === "user" ? "You" : "Agent"}: ${t.text}`),
    ];
    downloadFile(`aera-chat-${exportStamp()}.txt`, lines.join("\n"), "text/plain;charset=utf-8");
  }

  function handleExportJson() {
    if (!history.length) return;
    downloadFile(
      `aera-chat-${exportStamp()}.json`,
      JSON.stringify({ app: "aera", exportedAt: new Date().toISOString(), turns: history }, null, 2),
      "application/json;charset=utf-8"
    );
  }

  const showStreaming = Boolean(streamingText);

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 z-[95] bg-gradient-to-r from-black/45 via-black/15 to-transparent transition-opacity duration-300 ${
          isOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <div
        role="dialog"
        aria-label="Chat"
        className={`fixed left-0 top-0 z-[96] flex h-full w-full max-w-[400px] flex-col border-r border-line bg-void-2/95 shadow-panel backdrop-blur-md transition-transform duration-300 ${
          isOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[0.64rem] uppercase tracking-[0.28em] text-ink-faint">
              AERA · Chat
            </span>
            <span className="flex gap-1">
              {(
                [
                  { id: "chat", label: "Chat" },
                  { id: "activity", label: "Activity" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setView(tab.id)}
                  aria-pressed={view === tab.id}
                  className={`rounded-full px-2 py-0.5 font-mono text-[0.55rem] uppercase tracking-wider transition-colors ${
                    view === tab.id ? "bg-cyan/15 text-cyan-bright" : "text-ink-faint hover:text-ink"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleExportTxt}
              disabled={history.length === 0}
              title="Download the conversation as plain text"
              className="rounded-full border border-line px-2 py-1 font-mono text-[0.55rem] uppercase tracking-widest text-ink-faint transition-colors hover:border-cyan/40 hover:text-cyan-bright disabled:opacity-40"
            >
              .txt
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              disabled={history.length === 0}
              title="Download the conversation as JSON"
              className="rounded-full border border-line px-2 py-1 font-mono text-[0.55rem] uppercase tracking-widest text-ink-faint transition-colors hover:border-cyan/40 hover:text-cyan-bright disabled:opacity-40"
            >
              .json
            </button>
            <button
              type="button"
              onClick={onClear}
              title="Clear the conversation"
              className="rounded-full border border-line px-2 py-1 font-mono text-[0.55rem] uppercase tracking-widest text-ink-faint transition-colors hover:border-err/40 hover:text-err"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close chat"
              className="grid h-7 w-7 place-items-center rounded-full text-ink-dim transition-colors hover:bg-white/10 hover:text-ink"
            >
              ✕
            </button>
          </div>
        </div>

        <div ref={listRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-4 py-4">
          {view === "activity" ? (
            <div className="space-y-3">
              <p className="font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                Voice activity — mic vs. avatar
              </p>
              {timeline.length === 0 ? (
                <p className="mt-4 text-sm text-ink-faint">
                  No activity yet — say something with your mic to start the timeline.
                </p>
              ) : (
                timeline.map((entry) => {
                  const meta = KIND_META[entry.kind];
                  return (
                    <div key={entry.id} className="flex animate-fade-in items-start gap-2.5">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${meta.dot}`} aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={`font-mono text-[0.6rem] uppercase tracking-wider ${meta.labelClass}`}>
                            {meta.label}
                          </span>
                          <span className="shrink-0 font-mono text-[0.6rem] text-ink-faint">{formatTime(entry.time)}</span>
                        </div>
                        {entry.text && (
                          <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-ink-dim">{entry.text}</p>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {history.length === 0 && !showStreaming && !isThinking ? (
                <div className="mt-10 text-center">
                  <p className="font-mono text-[0.62rem] uppercase tracking-[0.24em] text-ink-faint">
                    Real-time conversation
                  </p>
                  <p className="mt-2 text-sm text-ink-faint">
                    Say hello with your mic, or type a message below — the reply streams in live while the avatar
                    speaks.
                  </p>
                </div>
              ) : (
                history.map((turn, i) => (
                  <div key={i} className={`flex animate-fade-in ${turn.role === "user" ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                        turn.role === "user"
                          ? "rounded-br-sm bg-cyan/15 text-ink"
                          : "rounded-bl-sm bg-white/[0.06] text-ink-dim"
                      }`}
                    >
                      <span
                        className={`mb-0.5 block font-mono text-[0.6rem] uppercase tracking-wider ${
                          turn.role === "user" ? "text-cyan-bright" : "text-ink-faint"
                        }`}
                      >
                        {turn.role === "user" ? "You" : "Agent"}
                      </span>
                      {turn.text}
                    </div>
                  </div>
                ))
              )}

              {isThinking && !showStreaming && (
                <div className="flex animate-fade-in justify-start">
                  <div className="flex items-center gap-1.5 rounded-2xl rounded-bl-sm bg-white/[0.06] px-4 py-3">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan" />
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan [animation-delay:150ms]" />
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan [animation-delay:300ms]" />
                    <span className="ml-1.5 font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                      thinking
                    </span>
                  </div>
                </div>
              )}

              {showStreaming && (
                <div className="flex animate-fade-in justify-start">
                  <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-white/[0.06] px-3.5 py-2.5 text-sm leading-relaxed text-ink-dim">
                    <span className="mb-0.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                      Agent
                    </span>
                    {streamingText}
                    <span className="ml-0.5 inline-block h-3.5 w-[2px] animate-pulse bg-cyan-bright align-text-bottom" />
                  </div>
                </div>
              )}

              {suggestions.length > 0 && (
                <div className="animate-fade-in pt-1">
                  <p className="mb-2 font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">Try asking</p>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.map((s, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => onSend(s)}
                        className="max-w-full rounded-full border border-cyan/35 bg-cyan/[0.08] px-3 py-1.5 text-left text-xs text-cyan-bright transition-colors hover:border-cyan/60 hover:bg-cyan/15"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {attachedImage && (
          <div className="flex items-center gap-2 border-t border-line px-4 py-2">
            <img
              src={attachedImage}
              alt="Attached"
              className="h-12 w-12 rounded-lg border border-line-strong object-cover"
            />
            <span className="min-w-0 flex-1 truncate text-xs text-ink-dim">Image attached — the avatar can see it</span>
            <button
              type="button"
              onClick={() => setAttachedImage(null)}
              aria-label="Remove image"
              className="grid h-6 w-6 place-items-center rounded-full text-ink-faint transition-colors hover:bg-white/10 hover:text-ink"
            >
              ✕
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void handleImageFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            aria-label="Attach an image"
            title="Attach an image (or paste one)"
            onClick={() => fileRef.current?.click()}
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border transition-colors ${
              attachedImage ? "border-cyan/50 bg-cyan/10 text-cyan-bright" : "border-line-strong text-ink-faint hover:text-cyan-bright"
            }`}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M21.4 11.05 12.25 20.2a5.5 5.5 0 0 1-7.78-7.78l9.19-9.19a3.7 3.7 0 0 1 5.24 5.24l-9.2 9.19a1.85 1.85 0 0 1-2.62-2.62l8.53-8.53" />
            </svg>
          </button>
          <button
            type="button"
            disabled={!micSupported}
            aria-label={micMode === "hold" ? "Hold to talk" : "Talk"}
            onClick={micMode === "toggle" ? onMicClick : undefined}
            onPointerDown={
              micMode === "hold"
                ? (e) => {
                    e.preventDefault();
                    onMicDown();
                  }
                : undefined
            }
            onPointerUp={
              micMode === "hold"
                ? (e) => {
                    e.preventDefault();
                    onMicUp();
                  }
                : undefined
            }
            onPointerLeave={micMode === "hold" ? () => onMicUp() : undefined}
            onPointerCancel={micMode === "hold" ? () => onMicUp() : undefined}
            onContextMenu={micMode === "hold" ? (e) => e.preventDefault() : undefined}
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border transition-colors disabled:opacity-30 ${
              micMode === "hold" ? "touch-none select-none" : ""
            } ${
              isListening ? "border-listening bg-listening/15 text-listening" : "border-line-strong text-ink-dim hover:text-cyan-bright"
            }`}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
              <path d="M19 11a7 7 0 0 1-14 0" />
              <path d="M12 18v3" />
            </svg>
          </button>
          <input
            ref={inputRef}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Type a message…"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-full border border-line bg-white/[0.04] px-3.5 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-cyan/50"
          />
          <button
            type="button"
            onClick={handleSend}
            aria-label="Send"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-cyan text-void transition-transform hover:scale-105 active:scale-95"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
              <path d="M3 20.5v-17l19 8.5-19 8.5Zm2-2.9L16.5 12 5 6.4v4.6l7.5 1L5 13Z" />
            </svg>
          </button>
        </div>
      </div>
    </>
  );
}