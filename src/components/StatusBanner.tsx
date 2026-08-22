interface StatusBannerProps {
  kind: "server" | "notice";
  message: string;
  onRetry: () => void;
  checking: boolean;
  onDismiss?: () => void;
}

export function StatusBanner({ kind, message, onRetry, checking, onDismiss }: StatusBannerProps) {
  return (
    <div
      role={kind === "server" ? "alert" : "status"}
      className="fixed bottom-4 left-4 z-[70] flex max-w-[340px] animate-fade-in-up items-center gap-3 rounded-2xl border border-ink/[0.08] bg-void-2/90 px-4 py-3 shadow-[0_8px_32px_rgba(0,0,0,0.4)] backdrop-blur-2xl"
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full animate-dot-breathe ${
          kind === "server"
            ? "bg-err shadow-[0_0_10px_rgba(255,94,60,0.5)]"
            : "bg-ink shadow-[0_0_8px_var(--aera-border-strong)]"
        }`}
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink-dim">{message}</p>
      {kind === "server" ? (
        <button
          type="button"
          onClick={onRetry}
          disabled={checking}
          className="shrink-0 rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-1.5 font-mono text-[0.6rem] uppercase tracking-widest text-ink transition-all duration-300 hover:border-ink/[0.16] hover:text-ink disabled:opacity-50"
        >
          {checking ? "..." : "Retry"}
        </button>
      ) : (
        onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="shrink-0 grid h-6 w-6 place-items-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.08] hover:text-ink"
          >
            <svg className="h-3 w-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M3 3l6 6M9 3l-6 6" />
            </svg>
          </button>
        )
      )}
    </div>
  );
}
