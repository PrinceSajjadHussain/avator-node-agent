import { useState, useEffect, useCallback, useRef } from "react";

interface SessionTraceProps {
  history: Array<{ role: "user" | "agent"; text: string; ts: number }>;
  streamingText: string;
  onScrubToTurn: (index: number) => void;
}

export function SessionTrace({ history, streamingText, onScrubToTurn }: SessionTraceProps) {
  const [visible, setVisible] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleFadeOut = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setVisible(false), 2400);
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (e.clientY > window.innerHeight - 120) {
        setVisible(true);
        scheduleFadeOut();
      }
    };
    window.addEventListener("mousemove", onMove, { passive: true });
    scheduleFadeOut();
    return () => {
      window.removeEventListener("mousemove", onMove);
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, [scheduleFadeOut]);

  const preview = hoveredIndex !== null ? history[hoveredIndex] : null;
  const previewSnippet = preview ? preview.text.slice(0, 40) + (preview.text.length > 40 ? "…" : "") : "";

  return (
    <div
      className={`fixed bottom-0 left-0 right-0 z-[60] flex h-8 items-center justify-center transition-opacity duration-700 pointer-events-none ${
        visible ? "opacity-100" : "opacity-0"
      }`}
    >
      <div className="relative flex w-full max-w-3xl mx-auto items-center justify-center">
        {/* horizontal line */}
        <div className="h-px w-full bg-ink/[0.06]" />

        {/* ticks overlaid on the line */}
        <div className="absolute inset-x-0 flex items-center justify-center gap-3">
          {history.map((turn, i) => {
            const isLast = i === history.length - 1;
            return (
              <button
                key={`${turn.ts}-${i}`}
                type="button"
                aria-label={`Turn ${i + 1} — ${turn.role}`}
                onClick={() => onScrubToTurn(i)}
                onMouseEnter={() => setHoveredIndex(i)}
                onMouseLeave={() => setHoveredIndex(null)}
                className={`relative pointer-events-auto w-px h-3 rounded-full transition-transform cursor-pointer hover:scale-y-150 ${
                  turn.role === "user" ? "bg-ink/[0.20]" : "bg-ink/[0.40]"
                } ${isLast ? "shadow-[0_0_6px_var(--aera-border-strong)]" : ""}`}
              />
            );
          })}

          {/* streaming pulse */}
          {streamingText && (
            <span className="pointer-events-none w-1 h-1 rounded-full bg-ink/40 animate-mic-pulse" />
          )}
        </div>

        {/* tooltip */}
        {hoveredIndex !== null && (
          <div className="absolute bottom-full left-1/2 mb-2 -translate-x-1/2 px-2 py-1 rounded-lg bg-void-2/95 backdrop-blur-xl border border-ink/[0.08] text-[0.55rem] text-ink-faint font-mono whitespace-nowrap pointer-events-none">
            {previewSnippet}
          </div>
        )}
      </div>
    </div>
  );
}
