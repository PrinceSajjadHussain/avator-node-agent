import { useEffect, useState, useRef, useCallback } from "react";

interface Notification {
  id: number;
  message: string;
  type: "info" | "success" | "error";
  timestamp: number;
}

interface NotificationStackProps {
  notifications: Notification[];
  onDismiss: (id: number) => void;
}

const MAX_VISIBLE = 4;
const AUTO_DISMISS_MS = 4000;

function InfoIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

const ICON_MAP: Record<Notification["type"], () => JSX.Element> = {
  info: InfoIcon,
  success: CheckIcon,
  error: WarningIcon,
};

const BORDER_MAP: Record<Notification["type"], string> = {
  info: "border border-ink/[0.08]",
  success: "border border-ink/[0.08]",
  error: "border border-err/40",
};

const TINT_MAP: Record<Notification["type"], string> = {
  info: "",
  success: "shadow-[inset_0_0_20px_rgba(74,222,128,0.04)]",
  error: "",
};

interface NotificationCardProps {
  notification: Notification;
  onDismiss: (id: number) => void;
}

function NotificationCard({ notification, onDismiss }: NotificationCardProps) {
  const [exiting, setExiting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<ReturnType<typeof setTimeout>>();
  const tickRef = useRef<ReturnType<typeof setInterval>>();
  const mountedAt = useRef(Date.now());

  useEffect(() => {
    mountedAt.current = Date.now();
    tickRef.current = setInterval(() => {
      setElapsed(Date.now() - mountedAt.current);
    }, 50);

    timerRef.current = setTimeout(() => {
      setExiting(true);
      setTimeout(() => onDismiss(notification.id), 250);
    }, AUTO_DISMISS_MS);

    return () => {
      clearTimeout(timerRef.current);
      clearInterval(tickRef.current);
    };
  }, [notification.id, onDismiss]);

  const handleDismiss = useCallback(() => {
    clearTimeout(timerRef.current);
    setExiting(true);
    setTimeout(() => onDismiss(notification.id), 250);
  }, [notification.id, onDismiss]);

  const Icon = ICON_MAP[notification.type];
  const progress = Math.min(elapsed / AUTO_DISMISS_MS, 1);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`group relative flex items-start gap-3 overflow-hidden rounded-2xl bg-void-2/90 px-4 py-3 shadow-panel backdrop-blur-2xl ${BORDER_MAP[notification.type]} ${TINT_MAP[notification.type]} ${
        exiting
          ? "translate-y-2 opacity-0 scale-95"
          : "translate-y-0 opacity-100 scale-100"
      }`}
      style={{
        transition: "transform 300ms cubic-bezier(.16,1,.3,1), opacity 300ms cubic-bezier(.16,1,.3,1), scale 300ms cubic-bezier(.16,1,.3,1), height 250ms cubic-bezier(.16,1,.3,1)",
      }}
    >
      <span className="mt-0.5 shrink-0 text-ink-dim" aria-hidden="true">
        <Icon />
      </span>
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink-dim">
        {notification.message}
      </p>
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss"
        className="shrink-0 grid h-5 w-5 place-items-center rounded-lg text-ink-faint opacity-0 transition-all duration-200 hover:bg-ink/[0.08] hover:text-ink group-hover:opacity-100"
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
      <div
        className="absolute bottom-0 left-0 h-[2px] bg-ink/20"
        style={{
          width: `${(1 - progress) * 100}%`,
          transition: "width 50ms linear",
        }}
      />
    </div>
  );
}

export function NotificationStack({ notifications, onDismiss }: NotificationStackProps) {
  const visible = notifications.slice(-MAX_VISIBLE);

  return (
    <div className="fixed bottom-20 left-4 z-[90] flex w-[320px] flex-col gap-2">
      {visible.map((n) => (
        <NotificationCard key={n.id} notification={n} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

export type { Notification, NotificationStackProps };
