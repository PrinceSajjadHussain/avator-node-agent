interface ToastProps {
  message: string | null;
}

export function Toast({ message }: ToastProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-6 left-1/2 z-[110] max-w-[90vw] -translate-x-1/2 rounded-full border border-line-strong bg-void-2/95 px-4 py-2.5 text-center text-xs text-ink-dim shadow-panel backdrop-blur-md transition-all duration-300 ${
        message ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0"
      }`}
    >
      {message}
    </div>
  );
}
