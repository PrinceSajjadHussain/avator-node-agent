import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onExecute: (action: string) => void;
}

interface Action {
  id: string;
  label: string;
  icon: string;
  shortcut: string;
}

const ACTIONS: Action[] = [
  { id: "toggle-mic", label: "Toggle Microphone", icon: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Zm6 9a6 6 0 0 1-12 0H4a8 8 0 0 0 7 7.93V21h2v-2.07A8 8 0 0 0 20 11h-2Z", shortcut: "Space" },
  { id: "clear-chat", label: "Clear Conversation", icon: "M7 21h10a2 2 0 0 0 2-2V9l-5-5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Zm0-16h5l5 5h-5a2 2 0 0 0-2 2v-2a2 2 0 0 0-2-2h-1Zm3 10v4m4-4v4m-8-8h8", shortcut: "" },
  { id: "export-txt", label: "Export as Text", icon: "M12 16v6m0 0-3-3m3 3 3-3M2 12l10-10 10 10", shortcut: "" },
  { id: "export-json", label: "Export as JSON", icon: "M12 16v6m0 0-3-3m3 3 3-3M2 12l10-10 10 10", shortcut: "" },
  { id: "export-md", label: "Export as Markdown", icon: "M12 16v6m0 0-3-3m3 3 3-3M2 12l10-10 10 10", shortcut: "" },
  { id: "export-pdf", label: "Export as PDF", icon: "M12 16v6m0 0-3-3m3 3 3-3M2 12l10-10 10 10", shortcut: "" },
  { id: "toggle-settings", label: "Open Settings", icon: "M12 15.5A3.5 3.5 0 0 1 8.5 12 3.5 3.5 0 0 1 12 8.5a3.5 3.5 0 0 1 3.5 3.5 3.5 3.5 0 0 1-3.5 3.5m7.43-2.53a7.76 7.76 0 0 0 0-1.94l2.11-1.65a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1a7.3 7.3 0 0 0-1.69-.98l-.38-2.65A.49.49 0 0 0 14 2h-4a.49.49 0 0 0-.49.42l-.38 2.65a7.3 7.3 0 0 0-1.69.98l-2.49-1a.5.5 0 0 0-.61.22l-2 3.46a.49.49 0 0 0 .12.64l2.11 1.65a7.93 7.93 0 0 0 0 1.94l-2.11 1.65a.5.5 0 0 0-.12.64l2 3.46a.5.5 0 0 0 .61.22l2.49-1a7.3 7.3 0 0 0 1.69.98l.38 2.65c.05.24.26.42.49.42h4c.24 0 .44-.18.49-.42l.38-2.65a7.3 7.3 0 0 0 1.69-.98l2.49 1a.5.5 0 0 0 .61-.22l2-3.46a.49.49 0 0 0-.12-.64Z", shortcut: "" },
  { id: "toggle-chat", label: "Open Chat", icon: "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z", shortcut: "" },
  { id: "toggle-fullscreen", label: "Toggle Fullscreen", icon: "M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3", shortcut: "" },
  { id: "toggle-mute", label: "Mute/Unmute", icon: "M11 5L6 9H2v6h4l5 4V5Zm5.54 1.29a1 1 0 0 0-1.42 0l-.71.71A3 3 0 0 1 12 9a3 3 0 0 1-2.41 2.42l-.71.71a1 1 0 1 0 1.42 1.42l.71-.71A3 3 0 0 0 15 12a3 3 0 0 0-1.42-2.58l-.71-.71a1 1 0 0 0-.33-.42ZM16 12a5 5 0 0 1-1.42 3.41l.71.71a1 1 0 1 0 1.42-1.42l-.71-.71A5 5 0 0 0 16 12Z", shortcut: "" },
  { id: "toggle-recording", label: "Start/Stop Recording", icon: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.93V21h2v-2.07A7 7 0 0 0 19 12h-2Z", shortcut: "" },
  { id: "switch-persona-companion", label: "Switch to Companion", icon: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z", shortcut: "" },
  { id: "switch-persona-tutor", label: "Switch to Tutor", icon: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 1 4 17V4a2 2 0 0 1 2-2h14v14H6.5A2.5 2.5 0 0 0 4 18.5Z", shortcut: "" },
  { id: "switch-voice-kokoro", label: "Voice: Kokoro", icon: "M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 4a2 2 0 1 1-2 2 2 2 0 0 1 2-2Zm-4 8a2 2 0 1 1 2 2 2 2 0 0 1-2-2Zm8 0a2 2 0 1 1 2 2 2 2 0 0 1-2-2Z", shortcut: "" },
  { id: "switch-voice-edge", label: "Voice: Edge", icon: "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z", shortcut: "" },
  { id: "switch-voice-browser", label: "Voice: Browser", icon: "M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 3a3 3 0 1 1-3 3 3 3 0 0 1 3-3Zm0 14a7 7 0 0 1-6-3.5l1.5-1A5 5 0 0 0 12 17a5 5 0 0 0 4.5-2.5l1.5 1A7 7 0 0 1 12 19Z", shortcut: "" },
  { id: "toggle-reduced-motion", label: "Toggle Reduced Motion", icon: "M13 2L3 14h9l-1 8 10-12h-9l1-8Z", shortcut: "" },
  { id: "reset-session", label: "Reset Session", icon: "M1 4v6h6M23 20v-6h-6", shortcut: "" },
  { id: "toggle-theme", label: "Toggle Dark/Light Theme", icon: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z", shortcut: "" },
];

function fuzzyMatch(query: string, label: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const l = label.toLowerCase();
  let qi = 0;
  for (let i = 0; i < l.length && qi < q.length; i++) {
    if (l[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

function highlightFuzzy(query: string, label: string): React.ReactNode {
  if (!query) return label;
  const q = query.toLowerCase();
  const segments: React.ReactNode[] = [];
  let qi = 0;
  let matchStart = -1;

  for (let i = 0; i < label.length; i++) {
    if (qi < q.length && label[i].toLowerCase() === q[qi]) {
      if (matchStart === -1) matchStart = i;
      qi++;
    } else {
      if (matchStart !== -1) {
        segments.push(
          <span key={`m${matchStart}`} className="text-cyan-bright font-medium">
            {label.slice(matchStart, i)}
          </span>
        );
        matchStart = -1;
      }
    }
  }
  if (matchStart !== -1) {
    segments.push(
      <span key={`m${matchStart}`} className="text-cyan-bright font-medium">
        {label.slice(matchStart)}
      </span>
    );
  } else {
    segments.push(label);
  }
  return segments;
}

export function CommandPalette({ isOpen, onClose, onExecute }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    if (!query) return ACTIONS;
    return ACTIONS.filter((a) => fuzzyMatch(query, a.label));
  }, [query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % filtered.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (filtered[activeIndex]) {
          onExecute(filtered[activeIndex].id);
          onClose();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, activeIndex, filtered, onExecute, onClose]);

  useEffect(() => {
    if (!listRef.current || !highlightRef.current) return;
    const item = listRef.current.children[activeIndex] as HTMLElement | undefined;
    if (!item) return;
    highlightRef.current.style.top = `${item.offsetTop}px`;
    highlightRef.current.style.height = `${item.offsetHeight}px`;
  }, [activeIndex, filtered.length]);

  const onInputKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter") {
      e.preventDefault();
    }
  }, []);

  if (!isOpen) return null;

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-label="Command Palette"
        className="fixed inset-x-0 top-[15vh] z-[201] mx-auto flex flex-col rounded-2xl border border-ink/[0.08] bg-void-2/90 p-0 shadow-panel backdrop-blur-3xl animate-scale-in"
        style={{ maxWidth: 560 }}
      >
        <div className="relative px-4 pt-4">
          <svg
            className="pointer-events-none absolute left-7 top-7 h-4 w-4 text-ink-faint"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Type a command…"
            className="w-full bg-transparent py-3 pl-10 pr-4 font-body text-lg text-ink placeholder:text-ink-faint focus:outline-none"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="border-t border-ink/[0.06]" />
        <div ref={listRef} className="relative max-h-[320px] overflow-y-auto px-2 py-2">
          {filtered.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-ink-faint">No matching commands</p>
          )}
          <div
            ref={highlightRef}
            className="absolute left-2 right-2 rounded-xl bg-ink/[0.08] transition-all duration-150 ease-out"
          />
          {filtered.map((action, i) => (
            <button
              key={action.id}
              type="button"
              onClick={() => {
                onExecute(action.id);
                onClose();
              }}
              onMouseEnter={() => setActiveIndex(i)}
              className={`relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-150 ${
                i === activeIndex ? "text-ink" : "text-ink-dim"
              }`}
            >
              <svg
                className="h-4 w-4 shrink-0 text-ink-faint"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={action.icon} />
              </svg>
              <span className="flex-1 truncate text-sm">
                {highlightFuzzy(query, action.label)}
              </span>
              {action.shortcut && (
                <kbd className="shrink-0 rounded-md border border-ink/[0.08] bg-ink/[0.04] px-1.5 py-0.5 font-mono text-[0.6rem] text-ink-faint">
                  {action.shortcut}
                </kbd>
              )}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between border-t border-ink/[0.06] px-4 py-2">
          <span className="font-mono text-[0.55rem] text-ink-faint">
            {filtered.length} {filtered.length === 1 ? "result" : "results"}
          </span>
          <div className="flex items-center gap-2">
            <kbd className="rounded border border-ink/[0.08] bg-ink/[0.04] px-1 py-0.5 font-mono text-[0.55rem] text-ink-faint">↑↓</kbd>
            <span className="text-[0.55rem] text-ink-faint">navigate</span>
            <kbd className="rounded border border-ink/[0.08] bg-ink/[0.04] px-1 py-0.5 font-mono text-[0.55rem] text-ink-faint">↵</kbd>
            <span className="text-[0.55rem] text-ink-faint">select</span>
            <kbd className="rounded border border-ink/[0.08] bg-ink/[0.04] px-1 py-0.5 font-mono text-[0.55rem] text-ink-faint">esc</kbd>
            <span className="text-[0.55rem] text-ink-faint">close</span>
          </div>
        </div>
      </div>
    </>
  );
}
