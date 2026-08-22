interface StatusBannerProps {
  kind: "server" | "notice";
  message: string;
  onRetry: () => void;
  checking: boolean;
  onDismiss?: () => void;
}

/**
 * Persistent error banner on the left side of the screen.
 * kind="server" → the backend is unreachable: shows a Retry button.
 * kind="notice" → a text-only notice (e.g. a model error reply): dismissible.
 */
export function StatusBanner({ kind, message, onRetry, checking, onDismiss }: StatusBannerProps) {
  return (
    <div
      role={kind === "server" ? "alert" : "status"}
      className="fixed bottom-4 left-4 z-[70] flex max-w-[320px] animate-fade-in items-center gap-3 rounded-2xl border border-line bg-void-2/95 px-4 py-3 shadow-panel backdrop-blur-md"
    >
      <span
        className={`h-2 w-2 shrink-0 animate-dot-breathe rounded-full ${
          kind === "server" ? "bg-err" : "bg-thinking"
        }`}
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink-dim">{message}</p>
      {kind === "server" ? (
        <button
          type="button"
          onClick={onRetry}
          disabled={checking}
          className="shrink-0 rounded-full border border-line px-3 py-1.5 font-mono text-[0.6rem] uppercase tracking-widest text-ink transition-colors hover:border-cyan/40 hover:text-cyan-bright disabled:opacity-50"
        >
          {checking ? "…" : "Retry"}
        </button>
      ) : (
        onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="shrink-0 grid h-5 w-5 place-items-center rounded-full text-ink-faint transition-colors hover:bg-white/10 hover:text-ink"
          >
            ✕
          </button>
        )
      )}
    </div>
  );
}