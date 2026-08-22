import { STT_LANGS, type SttLang } from "../types";

interface HeaderProps {
  sttLang: SttLang;
  onLangChange: (lang: SttLang) => void;
  status: "pending" | "ready" | "error";
  onOpenSettings: () => void;
}

export function Header({ sttLang, onLangChange, status, onOpenSettings }: HeaderProps) {
  return (
    <header className="flex items-center justify-between border-b border-line px-[clamp(1.25rem,3vw,2.5rem)] py-5">
      <div className="flex items-center gap-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-cyan shadow-glow" aria-hidden="true" />
        <span className="font-display text-lg font-semibold tracking-[0.18em] text-ink">AERA</span>
      </div>
      <div className="flex items-center gap-2.5">
        <select
          value={sttLang}
          onChange={(e) => onLangChange(e.target.value as SttLang)}
          title="Listening & speaking language"
          aria-label="Language"
          className={`fx-native-dark rounded-full border bg-white/[0.04] px-3 py-1.5 font-mono text-[0.62rem] uppercase tracking-widest transition-all duration-200 focus:outline-none ${
            sttLang !== "en-US"
              ? "border-cyan/45 bg-cyan/[0.14] text-cyan-bright"
              : "border-line text-ink-dim hover:border-line-strong hover:text-cyan-bright"
          }`}
        >
          {STT_LANGS.map((l) => (
            <option key={l.code} value={l.code} className="bg-void-2 text-ink">
              {l.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
          className="grid h-8 w-8 place-items-center rounded-full border border-line bg-white/[0.04] text-ink-dim transition-colors hover:border-line-strong hover:text-cyan-bright"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
          </svg>
        </button>
        <div
          title="Connection status"
          className="flex items-center gap-1.5 rounded-full border border-line bg-white/[0.04] px-2.5 py-1.5"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full animate-dot-breathe ${
              status === "ready" ? "bg-listening" : status === "error" ? "bg-err" : "bg-ink-faint"
            }`}
          />
        </div>
      </div>
    </header>
  );
}