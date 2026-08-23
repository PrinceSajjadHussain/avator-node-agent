import { useEffect, useRef, useState } from "react";
import type { AvatarAppearance, AvatarGender, MicMode, PersonaId, PttKey, SttLang, VerticalId, VoiceEngine } from "../types";
import {
  AVATAR_PRESET_BY_ID,
  AVATAR_PRESETS,
  CUSTOM_AVATAR_ID,
  DEFAULT_APPEARANCE,
  isCustomAvatarId,
  isValidGlbUrl,
  KOKORO_VOICES,
  PERSONA_META,
  PTT_KEYS,
  STT_LANGS,
  VERTICAL_META,
  VOICE_ENGINE_META,
  voiceGender,
} from "../types";
import { resolveTtsVoice } from "../lib/remoteTts";
import { useVoiceBiometrics } from "../hooks/useVoiceBiometrics";

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  voiceURI: string | null;
  onVoiceChange: (voiceURI: string | null) => void;
  rate: number;
  onRateChange: (rate: number) => void;
  volume: number;
  onVolumeChange: (volume: number) => void;
  reducedMotion: boolean;
  onReducedMotionChange: (v: boolean) => void;
  neuralVoice: boolean;
  voiceEngine: VoiceEngine;
  onVoiceEngineChange: (engine: VoiceEngine) => void;
  sttLang: SttLang;
  onSttLangChange: (lang: SttLang) => void;
  appearance: AvatarAppearance;
  onAppearanceChange: (a: AvatarAppearance) => void;
  micMode: MicMode;
  onMicModeChange: (mode: MicMode) => void;
  noiseGate: number;
  onNoiseGateChange: (gate: number) => void;
  bargeIn: boolean;
  onBargeInChange: (v: boolean) => void;
  persona: PersonaId;
  onPersonaChange: (p: PersonaId) => void;
  vertical: VerticalId;
  onVerticalChange: (v: VerticalId) => void;
  personaId: string;
  onOpenPersonaBuilder: () => void;
  customPrompt: string;
  onCustomPromptChange: (v: string) => void;
  pttKey: PttKey;
  onPttKeyChange: (key: PttKey) => void;
  avatarId: string;
  onAvatarIdChange: (id: string) => void;
  customAvatarUrl: string;
  onCustomAvatarUrlChange: (url: string) => void;
  customGender: AvatarGender;
  onCustomGenderChange: (gender: AvatarGender) => void;
  /** Per-browser device id — used to key the voice biometrics enrollment (Feature 13). */
  deviceId: string;
}

const COLOR_FIELDS: { key: keyof AvatarAppearance; label: string }[] = [
  { key: "skin", label: "Skin" },
  { key: "hair", label: "Hair" },
  { key: "outfit", label: "Outfit" },
  { key: "eye", label: "Eyes" },
];

function GlassCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-ink/[0.03] border border-ink/[0.08] rounded-2xl p-5 space-y-3">
      <h3 className="font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">{title}</h3>
      {children}
    </div>
  );
}

function PillToggle({ checked, onToggle }: { checked: boolean; onToggle: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onToggle(!checked)}
      className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 bg-ink/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/20"
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-in-out ${
          checked ? "translate-x-[1.25rem]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

/** Popover settings panel: persona, TTS voice, rate/volume, mic tuning, avatar colors. */
export function SettingsPanel({
  isOpen,
  onClose,
  voiceURI,
  onVoiceChange,
  rate,
  onRateChange,
  volume,
  onVolumeChange,
  reducedMotion,
  onReducedMotionChange,
  neuralVoice,
  voiceEngine,
  onVoiceEngineChange,
  sttLang,
  onSttLangChange,
  appearance,
  onAppearanceChange,
  micMode,
  onMicModeChange,
  noiseGate,
  onNoiseGateChange,
  bargeIn,
  onBargeInChange,
  persona,
  onPersonaChange,
  vertical,
  onVerticalChange,
  personaId,
  onOpenPersonaBuilder,
  customPrompt,
  onCustomPromptChange,
  pttKey,
  onPttKeyChange,
  avatarId,
  onAvatarIdChange,
  customAvatarUrl,
  onCustomAvatarUrlChange,
  customGender,
  onCustomGenderChange,
  deviceId,
}: SettingsPanelProps) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const previewTimerRef = useRef<number>();
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const loadVoices = () => setVoices(window.speechSynthesis.getVoices());
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
      window.clearTimeout(previewTimerRef.current);
      previewAudioRef.current?.pause();
      window.speechSynthesis.cancel();
    };
  }, []);

  const previewSample =
    "Hi, I'm your AI companion. This is how my voice sounds \u2014 natural, clear, and human.";

  const currentGender: AvatarGender = isCustomAvatarId(avatarId)
    ? customGender
    : (AVATAR_PRESET_BY_ID[avatarId]?.gender ?? "female");

  async function handlePreview() {
    if (previewing) return;
    setPreviewing(true);
    window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = window.setTimeout(() => setPreviewing(false), 4000);
    try {
      if (voiceEngine === "kokoro") {
        const kokoroLang = "en-US";
        const langVoices = KOKORO_VOICES[kokoroLang] || KOKORO_VOICES["en-US"];
        const voice = voiceURI || (currentGender === "male" ? langVoices.male[0] : langVoices.female[0]);
        const res = await fetch("/api/tts/kokoro", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: previewSample, voice, lang: "en", speed: rate || 1 }),
        });
        if (!res.ok) throw new Error(`Kokoro TTS ${res.status}`);
        const data = (await res.json()) as { audioContent?: string };
        if (!data.audioContent) throw new Error("empty audio");
        const binary = atob(data.audioContent);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
        const audio = new Audio(url);
        previewAudioRef.current?.pause();
        previewAudioRef.current = audio;
        audio.onended = () => URL.revokeObjectURL(url);
        void audio.play().catch(() => URL.revokeObjectURL(url));
      } else if (voiceEngine === "edge") {
        const voice = resolveTtsVoice("en-US", currentGender);
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            input: { ssml: `<speak>${previewSample}</speak>` },
            voice: { languageCode: "en-US", name: voice },
            audioConfig: { speakingRate: 1.02 },
            enableTimePointing: [1],
          }),
        });
        if (!res.ok) throw new Error(`TTS ${res.status}`);
        const data = (await res.json()) as { audioContent?: string };
        if (!data.audioContent) throw new Error("empty audio");
        const binary = atob(data.audioContent);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        const audio = new Audio(url);
        previewAudioRef.current?.pause();
        previewAudioRef.current = audio;
        audio.onended = () => URL.revokeObjectURL(url);
        void audio.play().catch(() => URL.revokeObjectURL(url));
      } else {
        const utter = new SpeechSynthesisUtterance(previewSample);
        utter.rate = rate;
        utter.volume = 1;
        const selected = voiceURI ? voices.find((v) => v.voiceURI === voiceURI) : undefined;
        if (selected) utter.voice = selected;
        else if (currentGender) {
          const byLang = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
          const gendered = byLang.find((v) => voiceGender(v.name) === currentGender);
          if (gendered) utter.voice = gendered;
        }
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      console.warn("[aera] voice preview failed:", err);
    }
  }

  if (!isOpen) return null;

  const femaleVoices = voices.filter((v) => voiceGender(v.name) === "female");
  const maleVoices = voices.filter((v) => voiceGender(v.name) === "male");
  const otherVoices = voices.filter((v) => voiceGender(v.name) === "other");

  const renderVoiceOptions = (list: SpeechSynthesisVoice[]) =>
    list.map((v) => (
      <option key={v.voiceURI} value={v.voiceURI} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
        {v.name} ({v.lang})
      </option>
    ));

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-[97]" />
      <div
        role="dialog"
        aria-label="Settings"
        className="fixed right-0 top-0 z-[98] h-full w-[360px] animate-slide-in-left overflow-y-auto border-l border-ink/[0.08] bg-void-2/90 backdrop-blur-3xl"
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-2">
          <span className="font-[family-name:var(--font-space-grotesk)] text-base font-medium text-ink">
            Settings
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M1 1l12 12M13 1L1 13" />
            </svg>
          </button>
        </div>

        <div className="space-y-3 px-5 pb-8">
          {/* Card 1: Persona */}
          <GlassCard title="Persona">
            <select
              value={persona}
              onChange={(e) => onPersonaChange(e.target.value as PersonaId)}
              className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
            >
              {(Object.keys(PERSONA_META) as PersonaId[]).map((id) => (
                <option key={id} value={id} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                  {PERSONA_META[id].label} {"\u2014"} {PERSONA_META[id].hint}
                </option>
              ))}
            </select>
          </GlassCard>

          {/* Card 1b: Vertical — industry-specific behavior layered on top of persona */}
          <GlassCard title="Vertical mode">
            <select
              value={vertical}
              onChange={(e) => onVerticalChange(e.target.value as VerticalId)}
              className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
            >
              {(Object.keys(VERTICAL_META) as VerticalId[]).map((id) => (
                <option key={id} value={id} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                  {VERTICAL_META[id].label} {"\u2014"} {VERTICAL_META[id].hint}
                </option>
              ))}
            </select>
          </GlassCard>

          {/* Card 1c: No-code Persona Builder — custom personas layered in place of the built-ins */}
          <GlassCard title="Custom persona">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs text-ink-faint">
                {personaId ? `Using custom persona (${personaId})` : "Using built-in persona above"}
              </span>
              <button
                type="button"
                onClick={onOpenPersonaBuilder}
                className="shrink-0 rounded-lg border border-ink/[0.1] px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink/[0.06]"
              >
                {personaId ? "Edit" : "Build one"}
              </button>
            </div>
          </GlassCard>

          {/* Card 2: Avatar */}
          <GlassCard title="Avatar">
            <div className="grid grid-cols-2 gap-2">
              {AVATAR_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onAvatarIdChange(p.id)}
                  className={`rounded-xl border px-3 py-2 text-left transition-all duration-200 ${
                    avatarId === p.id
                      ? "border-ink/20 bg-ink/[0.08] text-ink"
                      : "border-ink/[0.08] bg-ink/[0.02] text-ink-dim hover:border-ink/[0.14] hover:text-ink"
                  }`}
                >
                  <span className="block truncate text-xs font-medium">{p.label}</span>
                  <span className="block font-mono text-[0.5rem] uppercase tracking-wider text-ink-faint">
                    {p.gender === "female" ? "\u2640 Female voice" : "\u2642 Male voice"}
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => onAvatarIdChange(CUSTOM_AVATAR_ID)}
                className={`rounded-xl border px-3 py-2 text-left transition-all duration-200 ${
                  isCustomAvatarId(avatarId)
                    ? "border-ink/20 bg-ink/[0.08] text-ink"
                    : "border-ink/[0.08] bg-ink/[0.02] text-ink-dim hover:border-ink/[0.14] hover:text-ink"
                }`}
              >
                <span className="block truncate text-xs font-medium">Custom GLB...</span>
                <span className="block font-mono text-[0.5rem] uppercase tracking-wider text-ink-faint">
                  {customGender === "female" ? "\u2640 Female voice" : "\u2642 Male voice"}
                </span>
              </button>
            </div>

            {isCustomAvatarId(avatarId) && (
              <div className="mt-3 space-y-2">
                <input
                  type="text"
                  value={customAvatarUrl}
                  onChange={(e) => onCustomAvatarUrlChange(e.target.value)}
                  placeholder="https://.../model.glb"
                  spellCheck={false}
                  className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink placeholder:text-ink-faint outline-none transition-colors focus:border-ink/[0.16]"
                />
                {customAvatarUrl && !isValidGlbUrl(customAvatarUrl) && (
                  <p className="text-[0.6rem] leading-relaxed text-red-400">
                    Must be a full https:// URL ending in .glb
                  </p>
                )}
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-ink/[0.08] bg-ink/[0.03] p-1">
                  {(
                    [
                      { value: "female", label: "\u2640 Female" },
                      { value: "male", label: "\u2642 Male" },
                    ] as const
                  ).map((g) => (
                    <button
                      key={g.value}
                      type="button"
                      onClick={() => onCustomGenderChange(g.value)}
                      className={`rounded-lg px-2 py-1.5 text-xs transition-colors ${
                        customGender === g.value ? "bg-ink/[0.10] text-ink" : "text-ink-dim hover:text-ink"
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="text-[0.6rem] leading-relaxed text-ink-faint">
              The voice tone follows the avatar automatically when Voice is on Auto. Custom GLB accepts any
              TalkingHead-compatible model {"\u2014"} e.g. one generated from a photo.
            </p>
          </GlassCard>

          {/* Card 2.5: Language */}
          <GlassCard title="Language">
            <label className="block">
              <span className="mb-1.5 block text-[0.65rem] uppercase tracking-widest text-ink-faint">
                Speech &amp; recognition language
              </span>
              <select
                value={sttLang}
                onChange={(e) => onSttLangChange(e.target.value as SttLang)}
                className="w-full rounded-xl border border-border bg-ink/[0.04] px-3 py-2 text-sm text-ink"
              >
                {STT_LANGS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            {STT_LANGS.find((l) => l.code === sttLang)?.note ? (
              <p className="mt-1.5 text-[0.6rem] leading-relaxed text-ink-faint">
                {STT_LANGS.find((l) => l.code === sttLang)?.note}
              </p>
            ) : null}
          </GlassCard>

          {/* Card 3: Voice Engine */}
          <GlassCard title="Voice Engine">
            {neuralVoice ? (
              <p className="-mt-1 text-[0.6rem] uppercase tracking-widest text-listening">Neural voice active</p>
            ) : (
              <p className="-mt-1 text-[0.6rem] uppercase tracking-widest text-ink-faint">Browser voice (no neural TTS)</p>
            )}
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(VOICE_ENGINE_META) as VoiceEngine[]).map((engine) => (
                <button
                  key={engine}
                  type="button"
                  onClick={() => onVoiceEngineChange(engine)}
                  className={`rounded-xl px-2 py-2 text-center transition-all duration-200 ${
                    voiceEngine === engine
                      ? "bg-ink/[0.10] text-ink"
                      : "bg-ink/[0.03] text-ink-dim hover:bg-ink/[0.06] hover:text-ink"
                  }`}
                >
                  <span className="block text-xs font-medium">{VOICE_ENGINE_META[engine].label}</span>
                  <span className="block font-mono text-[0.5rem] leading-tight text-ink-faint">
                    {VOICE_ENGINE_META[engine].hint}
                  </span>
                </button>
              ))}
            </div>
          </GlassCard>

          {/* Card 4: Voice */}
          <GlassCard title="Voice">
            <div className="flex items-center justify-between mb-2">
              <span className="font-mono text-[0.55rem] uppercase tracking-wider text-ink-faint">
                {voiceEngine === "kokoro" ? "Kokoro AI" : voiceEngine === "edge" ? "Edge neural" : "Browser"}
              </span>
              <button
                type="button"
                onClick={handlePreview}
                disabled={previewing}
                title="Hear this voice"
                className={`inline-flex items-center gap-1.5 rounded-full bg-ink/[0.08] px-3 py-1 font-mono text-[0.55rem] uppercase tracking-widest transition-all duration-200 ${
                  previewing
                    ? "cursor-default text-ink"
                    : "text-ink-faint hover:bg-ink/[0.14] hover:text-ink"
                }`}
              >
                {previewing ? (
                  <>
                    <span className="inline-block h-1 w-1 animate-pulse rounded-full bg-white" />
                    Playing...
                  </>
                ) : (
                  <>
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
                      <polygon points="2,1 9,5 2,9" />
                    </svg>
                    Preview
                  </>
                )}
              </button>
            </div>

            {voiceEngine === "kokoro" ? (
              <KokoroVoiceSelect
                gender={currentGender}
                selectedVoice={voiceURI}
                onSelect={onVoiceChange}
              />
            ) : voiceEngine === "edge" ? (
              <select
                value=""
                disabled
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none"
              >
                <option value="" style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                  Auto (matches avatar)
                </option>
              </select>
            ) : (
              <select
                value={voiceURI ?? ""}
                onChange={(e) => onVoiceChange(e.target.value || null)}
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
              >
                <option value="" style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                  Auto (matches avatar)
                </option>
                {femaleVoices.length > 0 && (
                  <optgroup label={`\u2640 Female (${femaleVoices.length})`}>{renderVoiceOptions(femaleVoices)}</optgroup>
                )}
                {maleVoices.length > 0 && (
                  <optgroup label={`\u2642 Male (${maleVoices.length})`}>{renderVoiceOptions(maleVoices)}</optgroup>
                )}
                {otherVoices.length > 0 && (
                  <optgroup label={`Other (${otherVoices.length})`}>{renderVoiceOptions(otherVoices)}</optgroup>
                )}
              </select>
            )}
          </GlassCard>

          {/* Card 5: Speech */}
          <GlassCard title="Speech">
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                <span>Speech rate</span>
                <span className="text-ink">{rate.toFixed(2)}x</span>
              </span>
              <input
                type="range"
                min={0.6}
                max={1.6}
                step={0.02}
                value={rate}
                onChange={(e) => onRateChange(parseFloat(e.target.value))}
                className="w-full accent-white"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                <span>Output volume</span>
                <span className="text-ink">{Math.round(volume * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
                className="w-full accent-white"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                <span>Custom prompt</span>
                {customPrompt && (
                  <button type="button" onClick={() => onCustomPromptChange("")} className="text-red-400 hover:underline">
                    Reset
                  </button>
                )}
              </span>
              <textarea
                value={customPrompt}
                onChange={(e) => onCustomPromptChange(e.target.value)}
                placeholder="Leave empty to use the persona default."
                rows={3}
                spellCheck={false}
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-xs leading-relaxed text-ink placeholder:text-ink-faint outline-none transition-colors focus:border-ink/[0.16]"
              />
              <p className="mt-1 text-[0.6rem] leading-relaxed text-ink-faint">
                Override the AI system prompt. Leave empty for persona defaults.
              </p>
            </label>
          </GlassCard>

          {/* Card 6: Interaction */}
          <GlassCard title="Interaction">
            <div className="space-y-3">
              <div>
                <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">Mic mode</span>
                <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-ink/[0.08] bg-ink/[0.03] p-1">
                  {(
                    [
                      { value: "toggle", label: "Tap to talk" },
                      { value: "hold", label: "Hold to talk" },
                    ] as const
                  ).map((mode) => (
                    <button
                      key={mode.value}
                      type="button"
                      onClick={() => onMicModeChange(mode.value)}
                      className={`rounded-lg px-2 py-1.5 text-xs transition-colors ${
                        micMode === mode.value ? "bg-ink/[0.10] text-ink" : "text-ink-dim hover:text-ink"
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                  <span>Noise gate</span>
                  <span className="text-ink">{noiseGate.toFixed(2)}</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.01}
                  value={noiseGate}
                  onChange={(e) => onNoiseGateChange(parseFloat(e.target.value))}
                  className="w-full accent-white"
                />
                <p className="mt-1 text-[0.6rem] leading-relaxed text-ink-faint">
                  Levels below this are treated as silence. Higher = less sensitive barge-in.
                </p>
              </label>

              <label className="block">
                <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
                  Push-to-talk key
                </span>
                <select
                  value={pttKey}
                  onChange={(e) => onPttKeyChange(e.target.value as PttKey)}
                  className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
                >
                  {PTT_KEYS.map((k) => (
                    <option key={k} value={k} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex items-center justify-between rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-3 py-2.5">
                <span className="text-sm text-ink-dim">Barge-in (interrupt avatar)</span>
                <PillToggle checked={bargeIn} onToggle={onBargeInChange} />
              </div>
            </div>
          </GlassCard>

          {/* Card 7: Appearance */}
          <GlassCard title="Appearance">
            <div className="grid grid-cols-2 gap-2">
              {COLOR_FIELDS.map((field) => (
                <label
                  key={field.key}
                  className="flex items-center gap-2 rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-2.5 py-1.5"
                >
                  <input
                    type="color"
                    value={appearance[field.key]}
                    onChange={(e) => onAppearanceChange({ ...appearance, [field.key]: e.target.value })}
                    className="h-7 w-8 cursor-pointer rounded border border-ink/[0.12] bg-transparent p-0"
                    aria-label={`${field.label} color`}
                  />
                  <span className="text-xs text-ink-dim">{field.label}</span>
                </label>
              ))}
            </div>
            <button
              type="button"
              onClick={() => onAppearanceChange({ ...DEFAULT_APPEARANCE })}
              className="mt-2 w-full rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-3 py-1.5 text-xs text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink"
            >
              Reset colors
            </button>
            <div className="flex items-center justify-between rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-3 py-2.5">
              <span className="text-sm text-ink-dim">Reduced motion</span>
              <PillToggle checked={reducedMotion} onToggle={onReducedMotionChange} />
            </div>
          </GlassCard>

          <GlassCard title="Voice biometrics">
            <VoiceBiometricsSection deviceId={deviceId} isOpen={isOpen} />
          </GlassCard>
        </div>
      </div>
    </>
  );
}

/**
 * Feature 13 UI: lets the person enroll a short voice sample and later
 * verify against it. Strictly a soft similarity signal for personalization/
 * continuity — see server/voiceBiometrics.js — never used to gate access.
 */
function VoiceBiometricsSection({ deviceId, isOpen }: { deviceId: string; isOpen: boolean }) {
  const bio = useVoiceBiometrics(deviceId);
  const [status, setStatus] = useState<{ enrolled: boolean } | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    void bio.status().then((s) => setStatus(s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, deviceId]);

  const handleEnroll = async () => {
    setLastResult(null);
    const res = await bio.enroll();
    if (res) {
      setLastResult(`Enrolled (sample ${res.sampleCount}).`);
      setStatus({ enrolled: true });
    }
  };

  const handleVerify = async () => {
    setLastResult(null);
    const res = await bio.verify();
    if (res) {
      setLastResult(
        res.enrolled
          ? `Similarity ${(res.similarity ?? 0).toFixed(2)} — ${res.match ? "matches" : "doesn't match"} your enrolled voice.`
          : "No voiceprint enrolled yet."
      );
    }
  };

  const handleForget = async () => {
    setLastResult(null);
    const ok = await bio.remove();
    if (ok) {
      setStatus({ enrolled: false });
      setLastResult("Voiceprint deleted.");
    }
  };

  return (
    <div className="space-y-2.5">
      <p className="text-xs text-ink-dim">
        A soft, on-device speaker-similarity signal — not secure authentication. A ~2s mic
        sample is reduced to a spectral fingerprint stored per-device.
      </p>
      <div className="flex items-center justify-between rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-3 py-2">
        <span className="text-sm text-ink-dim">Status</span>
        <span className="text-xs text-ink">
          {status === null ? "Checking..." : status.enrolled ? "Enrolled" : "Not enrolled"}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => void handleEnroll()}
          disabled={bio.capturing || bio.busy}
          className="rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-2 py-1.5 text-xs text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:opacity-40"
        >
          {bio.capturing ? "Listening..." : "Enroll"}
        </button>
        <button
          type="button"
          onClick={() => void handleVerify()}
          disabled={bio.capturing || bio.busy || !status?.enrolled}
          className="rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-2 py-1.5 text-xs text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:opacity-40"
        >
          {bio.capturing ? "Listening..." : "Verify"}
        </button>
        <button
          type="button"
          onClick={() => void handleForget()}
          disabled={bio.busy || !status?.enrolled}
          className="rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-2 py-1.5 text-xs text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:opacity-40"
        >
          Forget
        </button>
      </div>
      {(lastResult || bio.error) && (
        <p className={`text-xs ${bio.error ? "text-red-400" : "text-ink-dim"}`}>{bio.error ?? lastResult}</p>
      )}
    </div>
  );
}

/** Kokoro voice dropdown with language grouping. */
function KokoroVoiceSelect({
  gender,
  selectedVoice,
  onSelect,
}: {
  gender: AvatarGender;
  selectedVoice: string | null;
  onSelect: (voice: string | null) => void;
}) {
  const allLangs = Object.keys(KOKORO_VOICES);

  return (
    <select
      value={selectedVoice ?? ""}
      onChange={(e) => onSelect(e.target.value || null)}
      className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
    >
      <option value="" style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
        Auto (matches avatar)
      </option>
      {allLangs.map((lang) => {
        const langVoices = KOKORO_VOICES[lang];
        const females = langVoices.female;
        const males = langVoices.male;
        if (!females.length && !males.length) return null;
        // Voices matching the avatar's current gender are listed first, with
        // a marker — `gender` was previously accepted but never applied here.
        const primary = gender === "male" ? males : females;
        const secondary = gender === "male" ? females : males;
        const primaryLabel = gender === "male" ? "male" : "female";
        const secondaryLabel = gender === "male" ? "female" : "male";
        return (
          <optgroup key={lang} label={`${lang} — Kokoro`}>
            {primary.map((v) => (
              <option key={v} value={v} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                {v} ({primaryLabel}, matches avatar)
              </option>
            ))}
            {secondary.map((v) => (
              <option key={v} value={v} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                {v} ({secondaryLabel})
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}
