import { useEffect, useRef, useState } from "react";
import type { AvatarAppearance, AvatarGender, MicMode, PersonaId, PttKey, SttLang, VoiceEngine } from "../types";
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
  VOICE_ENGINE_META,
  voiceGender,
} from "../types";
import { resolveTtsVoice } from "../lib/remoteTts";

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
  pttKey: PttKey;
  onPttKeyChange: (key: PttKey) => void;
  avatarId: string;
  onAvatarIdChange: (id: string) => void;
  customAvatarUrl: string;
  onCustomAvatarUrlChange: (url: string) => void;
  customGender: AvatarGender;
  onCustomGenderChange: (gender: AvatarGender) => void;
}

const COLOR_FIELDS: { key: keyof AvatarAppearance; label: string }[] = [
  { key: "skin", label: "Skin" },
  { key: "hair", label: "Hair" },
  { key: "outfit", label: "Outfit" },
  { key: "eye", label: "Eyes" },
];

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
  pttKey,
  onPttKeyChange,
  avatarId,
  onAvatarIdChange,
  customAvatarUrl,
  onCustomAvatarUrlChange,
  customGender,
  onCustomGenderChange,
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
    "Hi, I'm your AI companion. This is how my voice sounds — natural, clear, and human.";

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
        const lang = STT_LANGS[0].code;
        const kokoroLang = "en-US";
        const langVoices = KOKORO_VOICES[kokoroLang] || KOKORO_VOICES["en-US"];
        const voice = currentGender === "male" ? langVoices.male[0] : langVoices.female[0];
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
      <option key={v.voiceURI} value={v.voiceURI} className="bg-void-2 text-ink">
        {v.name} ({v.lang})
      </option>
    ));

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-[97]" />
<div
          role="dialog"
          aria-label="Settings"
          className="fixed right-4 top-16 z-[98] max-h-[calc(100vh-5rem)] w-80 animate-fade-in overflow-y-auto rounded-2xl border border-line bg-void-2/95 p-4 shadow-panel backdrop-blur-md"
        >
        <div className="mb-3 flex items-center justify-between">
          <span className="font-mono text-[0.62rem] uppercase tracking-[0.24em] text-ink-faint">Settings</span>
          <button type="button" onClick={onClose} aria-label="Close settings" className="text-ink-dim hover:text-ink">
            ✕
          </button>
        </div>

        <label className="mb-3 block">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">Persona</span>
          <select
            value={persona}
            onChange={(e) => onPersonaChange(e.target.value as PersonaId)}
            className="fx-native-dark w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink focus:border-cyan/50"
          >
            {(Object.keys(PERSONA_META) as PersonaId[]).map((id) => (
              <option key={id} value={id} className="bg-void-2 text-ink">
                {PERSONA_META[id].label} — {PERSONA_META[id].hint}
              </option>
            ))}
          </select>
        </label>

        <div className="mb-3">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">Avatar</span>
          <div className="grid grid-cols-2 gap-1.5">
            {AVATAR_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onAvatarIdChange(p.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                  avatarId === p.id
                    ? "border-cyan/60 bg-cyan/10 text-cyan-bright"
                    : "border-line bg-white/[0.04] text-ink-dim hover:text-ink"
                }`}
              >
                <span className="block truncate text-xs font-medium">{p.label}</span>
                <span className="block font-mono text-[0.55rem] uppercase tracking-wider text-ink-faint">
                  {p.gender === "female" ? "♀ Female voice" : "♂ Male voice"}
                </span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => onAvatarIdChange(CUSTOM_AVATAR_ID)}
              className={`rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                isCustomAvatarId(avatarId)
                  ? "border-cyan/60 bg-cyan/10 text-cyan-bright"
                  : "border-line bg-white/[0.04] text-ink-dim hover:text-ink"
              }`}
            >
              <span className="block truncate text-xs font-medium">Custom GLB…</span>
              <span className="block font-mono text-[0.55rem] uppercase tracking-wider text-ink-faint">
                {customGender === "female" ? "♀ Female voice" : "♂ Male voice"}
              </span>
            </button>
          </div>

          {isCustomAvatarId(avatarId) && (
            <div className="mt-2 space-y-2">
              <input
                type="text"
                value={customAvatarUrl}
                onChange={(e) => onCustomAvatarUrlChange(e.target.value)}
                placeholder="https://…/model.glb"
                spellCheck={false}
                className="w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:border-cyan/50"
              />
              {customAvatarUrl && !isValidGlbUrl(customAvatarUrl) && (
                <p className="text-[0.6rem] leading-relaxed text-err">
                  Must be a full https:// URL ending in .glb
                </p>
              )}
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-white/[0.04] p-1">
                {(
                  [
                    { value: "female", label: "♀ Female" },
                    { value: "male", label: "♂ Male" },
                  ] as const
                ).map((g) => (
                  <button
                    key={g.value}
                    type="button"
                    onClick={() => onCustomGenderChange(g.value)}
                    className={`rounded-md px-2 py-1.5 text-xs transition-colors ${
                      customGender === g.value ? "bg-cyan/15 text-cyan-bright" : "text-ink-dim hover:text-ink"
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <p className="mt-1.5 text-[0.6rem] leading-relaxed text-ink-faint">
            The voice tone follows the avatar automatically when Voice is on Auto. Custom GLB accepts any
            TalkingHead-compatible model — e.g. one generated from a photo.
          </p>
        </div>

        {/* Voice Engine Selector */}
        <div className="mb-3">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            Voice engine
          </span>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-white/[0.04] p-1">
            {(Object.keys(VOICE_ENGINE_META) as VoiceEngine[]).map((engine) => (
              <button
                key={engine}
                type="button"
                onClick={() => onVoiceEngineChange(engine)}
                className={`rounded-md px-2 py-1.5 text-center transition-colors ${
                  voiceEngine === engine
                    ? "bg-cyan/15 text-cyan-bright"
                    : "text-ink-dim hover:text-ink"
                }`}
              >
                <span className="block text-xs font-medium">{VOICE_ENGINE_META[engine].label}</span>
                <span className="block font-mono text-[0.5rem] leading-tight text-ink-faint">
                  {VOICE_ENGINE_META[engine].hint}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Voice selection — adapts to engine */}
        <label className="mb-3 block">
          <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            <span>
              Voice
              {voiceEngine === "kokoro" && <span className="ml-1 text-cyan-bright">(Kokoro AI)</span>}
              {voiceEngine === "edge" && <span className="ml-1 text-cyan-bright">(Edge neural)</span>}
            </span>
            <button
              type="button"
              onClick={handlePreview}
              disabled={previewing}
              title="Hear this voice"
              className={`rounded-full border px-2 py-0.5 font-mono text-[0.55rem] uppercase tracking-widest transition-colors ${
                previewing
                  ? "cursor-default border-cyan/40 text-cyan-bright"
                  : "border-line text-ink-faint hover:border-cyan/40 hover:text-cyan-bright"
              }`}
            >
              {previewing ? "Playing…" : "▶ Preview"}
            </button>
          </span>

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
              className="fx-native-dark w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink focus:border-cyan/50"
            >
              <option value="" className="bg-void-2 text-ink">
                Auto (matches avatar)
              </option>
            </select>
          ) : (
            <select
              value={voiceURI ?? ""}
              onChange={(e) => onVoiceChange(e.target.value || null)}
              className="fx-native-dark w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink focus:border-cyan/50"
            >
              <option value="" className="bg-void-2 text-ink">
                Auto (matches avatar)
              </option>
              {femaleVoices.length > 0 && (
                <optgroup label={`♀ Female (${femaleVoices.length})`}>{renderVoiceOptions(femaleVoices)}</optgroup>
              )}
              {maleVoices.length > 0 && (
                <optgroup label={`♂ Male (${maleVoices.length})`}>{renderVoiceOptions(maleVoices)}</optgroup>
              )}
              {otherVoices.length > 0 && (
                <optgroup label={`Other (${otherVoices.length})`}>{renderVoiceOptions(otherVoices)}</optgroup>
              )}
            </select>
          )}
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

        <label className="mb-3 block">
          <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            <span>Output volume</span>
            <span className="text-cyan-bright">{Math.round(volume * 100)}%</span>
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
            className="w-full accent-cyan"
          />
        </label>

        <div className="mb-3">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">Mic mode</span>
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-white/[0.04] p-1">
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
                className={`rounded-md px-2 py-1.5 text-xs transition-colors ${
                  micMode === mode.value ? "bg-cyan/15 text-cyan-bright" : "text-ink-dim hover:text-ink"
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <label className="mb-3 block">
          <span className="mb-1.5 flex items-center justify-between font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            <span>Mic noise gate</span>
            <span className="text-cyan-bright">{noiseGate.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0}
            max={0.8}
            step={0.01}
            value={noiseGate}
            onChange={(e) => onNoiseGateChange(parseFloat(e.target.value))}
            className="w-full accent-cyan"
          />
          <p className="mt-1 text-[0.6rem] leading-relaxed text-ink-faint">
            Levels below this are treated as silence. Higher = less sensitive barge-in.
          </p>
        </label>

        <div className="mb-3">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            Push-to-talk key
          </span>
          <select
            value={pttKey}
            onChange={(e) => onPttKeyChange(e.target.value as PttKey)}
            className="fx-native-dark w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink focus:border-cyan/50"
          >
            {PTT_KEYS.map((k) => (
              <option key={k} value={k} className="bg-void-2 text-ink">
                {k}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[0.6rem] leading-relaxed text-ink-faint">
            Hold to talk with the mic button, or tap {pttKey} as a shortcut.
          </p>
        </div>

        <label className="mb-3 flex cursor-pointer items-center justify-between rounded-lg border border-line px-3 py-2.5">
          <span className="text-sm text-ink-dim">Barge-in (interrupt avatar)</span>
          <input
            type="checkbox"
            checked={bargeIn}
            onChange={(e) => onBargeInChange(e.target.checked)}
            className="h-4 w-4 accent-cyan"
          />
        </label>

        <div className="mb-3">
          <span className="mb-1.5 block font-mono text-[0.6rem] uppercase tracking-wider text-ink-faint">
            Avatar colors
          </span>
          <div className="grid grid-cols-2 gap-2">
            {COLOR_FIELDS.map((field) => (
              <label
                key={field.key}
                className="flex items-center gap-2 rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5"
              >
                <input
                  type="color"
                  value={appearance[field.key]}
                  onChange={(e) => onAppearanceChange({ ...appearance, [field.key]: e.target.value })}
                  className="h-7 w-8 cursor-pointer rounded border border-line bg-transparent p-0"
                  aria-label={`${field.label} color`}
                />
                <span className="text-xs text-ink-dim">{field.label}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onAppearanceChange({ ...DEFAULT_APPEARANCE })}
            className="mt-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-xs text-ink-dim hover:text-ink"
          >
            Reset colors
          </button>
          <p className="mt-2 text-[0.6rem] leading-relaxed text-ink-faint">
            Applies to the stylized avatar; best effort on the realistic one.
          </p>
        </div>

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

/** Kokoro voice dropdown — shows available voices for the current language. */
function KokoroVoiceSelect({
  gender,
  selectedVoice,
  onSelect,
}: {
  gender: AvatarGender;
  selectedVoice: string | null;
  onSelect: (voice: string | null) => void;
}) {
  // Group all Kokoro voices by language
  const allLangs = Object.keys(KOKORO_VOICES);

  return (
    <select
      value={selectedVoice ?? ""}
      onChange={(e) => onSelect(e.target.value || null)}
      className="fx-native-dark w-full rounded-lg border border-line bg-white/[0.04] px-2.5 py-1.5 text-sm text-ink focus:border-cyan/50"
    >
      <option value="" className="bg-void-2 text-ink">
        Auto (matches avatar)
      </option>
      {allLangs.map((lang) => {
        const langVoices = KOKORO_VOICES[lang];
        const females = langVoices.female;
        const males = langVoices.male;
        if (!females.length && !males.length) return null;
        return (
          <optgroup key={lang} label={`${lang} — Kokoro`}>
            {females.map((v) => (
              <option key={v} value={v} className="bg-void-2 text-ink">
                {v} (female)
              </option>
            ))}
            {males.map((v) => (
              <option key={v} value={v} className="bg-void-2 text-ink">
                {v} (male)
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}