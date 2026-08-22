import { useEffect, useRef, useState, useCallback, useMemo } from "react";

interface PresenceCanvasProps {
  children: React.ReactNode;
  amplitude: number;
  state: "idle" | "listening" | "thinking" | "speaking" | "error";
  layoutProgress: number;
  chromeVisible: boolean;
  onActivity: () => void;
}

const CHROME_TIMEOUT_MS = 3000;

export default function PresenceCanvas({
  children,
  amplitude,
  state,
  layoutProgress,
  chromeVisible,
  onActivity,
}: PresenceCanvasProps) {
  const activityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [localChromeVisible, setLocalChromeVisible] = useState(chromeVisible);

  const avatarScale = useMemo(() => 1 - layoutProgress * 0.28, [layoutProgress]);
  const avatarOpacity = useMemo(() => 1 - layoutProgress * 0.15, [layoutProgress]);
  const avatarWidth = useMemo(() => Math.max(280, 420 * (1 - layoutProgress * 0.45)), [layoutProgress]);
  const avatarHeight = useMemo(() => Math.max(350, 540 * (1 - layoutProgress * 0.45)), [layoutProgress]);

  const lightPoolOpacity = 0.03 + amplitude * 0.07;
  const lightPoolScale = 1 + amplitude * 0.35;

  const handleMouseMove = useCallback(() => {
    onActivity();
    setLocalChromeVisible(true);
    if (activityTimerRef.current) clearTimeout(activityTimerRef.current);
    activityTimerRef.current = setTimeout(() => setLocalChromeVisible(false), CHROME_TIMEOUT_MS);
  }, [onActivity]);

  useEffect(() => () => { if (activityTimerRef.current) clearTimeout(activityTimerRef.current); }, []);

  useEffect(() => {
    if (chromeVisible) {
      setLocalChromeVisible(true);
      if (activityTimerRef.current) clearTimeout(activityTimerRef.current);
      activityTimerRef.current = setTimeout(() => setLocalChromeVisible(false), CHROME_TIMEOUT_MS);
    }
  }, [chromeVisible]);

  const stateColor =
    state === "speaking" ? "rgba(234,242,255,0.10)" :
    state === "listening" ? "rgba(230,250,244,0.10)" :
    state === "thinking" ? "rgba(241,236,255,0.10)" :
    "var(--aera-border)";

  return (
    <div
      className="relative w-screen h-screen overflow-hidden"
      style={{ backgroundColor: "rgb(var(--aera-void))" }}
      onMouseMove={handleMouseMove}
    >
      {/* Background */}
      <div className="absolute inset-0 pointer-events-none" style={{
        background: `radial-gradient(ellipse 80% 50% at 50% 0%, var(--aera-border), transparent 70%),
                     radial-gradient(ellipse 60% 40% at 50% 50%, ${stateColor}, transparent 60%)`,
      }} />

      {/* Light pool at bottom */}
      <div className="absolute left-1/2 bottom-0 -translate-x-1/2 pointer-events-none" style={{
        width: "60vw", height: "22vh",
        background: "radial-gradient(ellipse 100% 100% at 50% 100%, var(--aera-border-strong), transparent 70%)",
        opacity: lightPoolOpacity,
        transform: `translateX(-50%) scaleX(${lightPoolScale}) scaleY(${0.9 + amplitude * 0.15})`,
        transition: "opacity 0.15s ease-out, transform 0.15s ease-out",
      }} />

      {/* Avatar container */}
      <div
        className="absolute inset-0 flex items-center justify-center pointer-events-none"
        style={{
          transform: `scale(${avatarScale})`,
          opacity: avatarOpacity,
          transition: "transform 0.45s cubic-bezier(.34,1.56,.64,1), opacity 0.35s ease-out",
        }}
      >
        <div style={{ width: avatarWidth, height: avatarHeight }} className="pointer-events-auto relative">
          {children}
        </div>
      </div>

      {/* Wordmark */}
      <div
        className="absolute top-6 left-6 pointer-events-none select-none"
        style={{ opacity: localChromeVisible ? 1 : 0, transition: "opacity 0.6s ease-in-out" }}
      >
        <span className="text-ink-faint" style={{
          fontSize: "0.65rem",
          fontFamily: "var(--font-space-grotesk)",
          letterSpacing: "0.3em", lineHeight: 1,
        }}>
          AERA
        </span>
      </div>

      {/* Breathing dot */}
      <div
        className="absolute left-1/2 bottom-6 -translate-x-1/2 pointer-events-none"
        style={{ opacity: localChromeVisible ? 1 : 0, transition: "opacity 0.4s ease-in-out" }}
      >
        <div className="h-2 w-2 rounded-full" style={{ background: "rgb(var(--aera-ink))", animation: "animate-dot-breathe 2.4s ease-in-out infinite" }} />
      </div>
    </div>
  );
}
