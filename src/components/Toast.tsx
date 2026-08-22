import { useEffect, useState } from "react";

interface ToastProps {
  message: string | null;
}

export function Toast({ message }: ToastProps) {
  const [key, setKey] = useState(0);

  useEffect(() => {
    if (message) setKey((k) => k + 1);
  }, [message]);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-6 left-1/2 z-[110] flex max-w-[90vw] -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-ink/[0.08] bg-void-2/90 px-5 py-3 text-center text-xs text-ink shadow-[0_8px_32px_rgba(0,0,0,0.4)] backdrop-blur-2xl transition-all duration-400 ${
        message
          ? "translate-y-0 opacity-100 scale-100"
          : "pointer-events-none translate-y-4 opacity-0 scale-95"
      }`}
    >
      {message && (
        <svg
          className="h-3.5 w-3.5 shrink-0 text-ink"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="8" cy="8" r="7" />
          <path d="M5.5 8l2 2 3-3.5" />
        </svg>
      )}
      <span>{message}</span>
      {message && (
        <div key={key} className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden rounded-b-2xl">
          <div className="h-full w-full origin-left animate-[shrink_4s_linear_forwards] bg-ink/20" />
        </div>
      )}
      <style>{`
        @keyframes shrink {
          from { transform: scaleX(1); }
          to { transform: scaleX(0); }
        }
      `}</style>
    </div>
  );
}
