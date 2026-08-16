import { useEffect, useRef, useState } from "react";
import type { ChatTurn } from "../types";

interface ChatDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  history: ChatTurn[];
  onClear: () => void;
  onSend: (text: string) => void;
  isListening: boolean;
  micSupported: boolean;
  onMicClick: () => void;
}

/** Slide-in chat history drawer: message list, text input, and a mic button. */
export function ChatDrawer({
  isOpen,
  onClose,
  history,
  onClear,
  onSend,
  isListening,
  micSupported,
  onMicClick,
}: ChatDrawerProps) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [history, isOpen]);

  function handleSend() {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    onSend(text);
  }

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 z-[95] bg-black/40 backdrop-blur-[2px] transition-opacity duration-300 ${
          isOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <div
        role="dialog"
        aria-label="Chat history"
        className={`fixed right-0 top-0 z-[96] flex h-full w-full max-w-[380px] flex-col border-l border-line bg-void-2/95 shadow-panel backdrop-blur-md transition-transform duration-300 ${
          isOpen ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <span className="font-mono text-[0.64rem] uppercase tracking-[0.28em] text-ink-faint">
            Chat — You &amp; Agent
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat"
            className="grid h-7 w-7 place-items-center rounded-full text-ink-dim transition-colors hover:bg-white/10 hover:text-ink"
          >
            ✕
          </button>
        </div>

        <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {history.length === 0 ? (
            <p className="mt-8 text-center text-sm text-ink-faint">
              No conversation yet — say hello with your mic, or type a message below.
            </p>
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
                  <span className="mb-0.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                    {turn.role === "user" ? "You" : "Agent"}
                  </span>
                  {turn.text}
                </div>
              </div>
            ))
          )}
        </div>

        <button
          type="button"
          onClick={onClear}
          className="mx-4 mb-3 rounded-full border border-line py-1.5 font-mono text-[0.6rem] uppercase tracking-widest text-ink-faint transition-colors hover:border-err/40 hover:text-err"
        >
          Clear history
        </button>

        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <button
            type="button"
            onClick={onMicClick}
            disabled={!micSupported}
            aria-label="Talk"
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border transition-colors disabled:opacity-30 ${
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
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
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
