import { useEffect, useState } from "react";

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  voiceURI: string | null;
  onVoiceChange: (voiceURI: string | null) => void;
  rate: number;
  onRateChange: (rate: number) => void;
  reducedMotion: boolean;
  onReducedMotionChange: (v: boolean) => void;
}

/** Popover settings panel: TTS voice, speech rate, and a reduced-motion toggle. */
export function SettingsPanel({
  isOpen,
  onClose,
  voiceURI,
  onVoiceChange,
  rate,
  onRateChange,
  reducedMotion,
  onReducedMotionChange,
}: SettingsPanelProps) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    const loadVoices = () => setVoices(window.speechSynthesis.getVoices());
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  if (!isOpen) return null;

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-[97]" />
      <div
        role="dialog"
        aria-label="Settings"
        className="fixed right-4 top-16 z-[98] w-72 animate-fade-in rounded-2xl border border-line bg-void-2/95 p-4 shadow-panel backdrop-blur-md"
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="font-mono text-[0.62rem] uppercase tracking-[0.24em] text-ink-faint">Settings</span>
          <button type="button" onClick={onClose} aria-label="Close settings" className="text-ink-dim hover:text-ink">
            ✕
          </button>
        </div>

        <label className="mb-3 block">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">Voice</span>
          <select
            value={voiceURI ?? ""}
            onChange={(e) => onVoiceChange(e.target.value || null)}
            className="w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink focus:border-cyan/50"
          >
            <option value="">Auto (best match)</option>
            {voices.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
        </label>

        <label className="mb-3 block">
          <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            <span>Speech rate</span>
            <span className="text-cyan-bright">{rate.toFixed(2)}×</span>
          </span>
          <input
            type="range"
            min={0.6}
            max={1.6}
            step={0.02}
            value={rate}
            onChange={(e) => onRateChange(parseFloat(e.target.value))}
            className="w-full accent-cyan"
          />
        </label>

        <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line px-3 py-2.5">
          <span className="text-sm text-ink-dim">Reduced motion</span>
          <input
            type="checkbox"
            checked={reducedMotion}
            onChange={(e) => onReducedMotionChange(e.target.checked)}
            className="h-4 w-4 accent-cyan"
          />
        </label>
      </div>
    </>
  );
}
