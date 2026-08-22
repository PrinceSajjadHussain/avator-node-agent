import { STT_LANGS, type SttLang } from "../types";

interface HeaderProps {
  sttLang: SttLang;
  onLangChange: (lang: SttLang) => void;
  status: "pending" | "ready" | "error";
  onOpenSettings: () => void;
}

export function Header({ sttLang, onLangChange, status, onOpenSettings }: HeaderProps) {
  return (
    <header className="relative flex items-center justify-between border-b border-ink/[0.08] px-[clamp(1.25rem,3vw,2.5rem)] py-4">
      {/* Left — Wordmark + Glyph */}
      <div className="flex items-center gap-3">
        {/* Glyph mark: thin circle with a line through it */}
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          className="text-ink-dim"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
        <span className="font-display text-lg font-bold tracking-[0.2em] text-ink">AERA</span>
        <span className="hidden font-mono text-[0.5rem] uppercase tracking-[0.3em] text-ink-faint sm:inline">
          Neural Interface
        </span>
      </div>

      {/* Right — Command Cluster */}
      <div className="flex items-center gap-1 rounded-full border border-ink/[0.08] bg-ink/[0.04] backdrop-blur-2xl px-2 py-1">
        {/* Language dropdown */}
        <select
          value={sttLang}
          onChange={(e) => onLangChange(e.target.value as SttLang)}
          title="Listening & speaking language"
          aria-label="Language"
          className="fx-native-dark rounded-lg bg-transparent px-2 py-1 font-mono text-[0.6rem] uppercase tracking-widest text-ink-dim transition-colors duration-300 hover:text-ink focus:outline-none cursor-pointer"
        >
          {STT_LANGS.map((l) => (
            <option key={l.code} value={l.code} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
              {l.label}
            </option>
          ))}
        </select>

        {/* Settings button */}
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
          className="grid h-7 w-7 place-items-center rounded-lg text-ink-dim transition-colors duration-300 hover:bg-ink/[0.06] hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="3" width="7" height="7" rx="1" />
            <rect x="14" y="3" width="7" height="7" rx="1" />
            <rect x="3" y="14" width="7" height="7" rx="1" />
            <rect x="14" y="14" width="7" height="7" rx="1" />
          </svg>
        </button>

        {/* Connection status dot */}
        <div
          title={`Status: ${status === "ready" ? "online" : status === "error" ? "error" : "pending"}`}
          className="flex items-center justify-center px-1"
        >
          <span
            className={`h-2 w-2 rounded-full transition-colors duration-300 ${
              status === "ready"
                ? "bg-ink shadow-[0_0_8px_rgba(247,247,245,0.4)]"
                : status === "error"
                  ? "bg-err shadow-[0_0_10px_rgba(255,94,60,0.5)]"
                  : "bg-ink-faint"
            }`}
          />
        </div>
      </div>
    </header>
  );
}
