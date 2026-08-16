import type { AvatarHandle, SttLang } from "../types";
import { createProceduralAvatar } from "./proceduralAvatar";
import { createRealAvatar, type SpeechPreferences } from "./talkingHeadAvatar";

const URDU_ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;

function pickVoice(lang: SttLang, voiceURI: string | null): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const explicit = voiceURI ? voices.find((v) => v.voiceURI === voiceURI) : null;
  if (explicit) return explicit;
  if (lang.startsWith("ur")) {
    return (
      voices.find((v) => /^ur/i.test(v.lang)) ||
      voices.find((v) => /^hi/i.test(v.lang)) ||
      voices.find((v) => /^ar/i.test(v.lang)) ||
      voices.find((v) => v.default) ||
      voices[0]
    );
  }
  return (
    voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name)) ||
    voices.find((v) => /^en/i.test(v.lang)) ||
    voices.find((v) => v.default) ||
    voices[0]
  );
}

/** Wraps the procedural (wireframe blob) avatar behind the same AvatarHandle interface. */
function wrapProceduralAvatar(container: HTMLElement, getPrefs: () => SpeechPreferences): AvatarHandle {
  const avatar = createProceduralAvatar(container);

  function speak(text: string, opts: { rate?: number; lang?: SttLang } = {}): Promise<void> {
    return new Promise((resolve) => {
      window.speechSynthesis.cancel();
      const prefs = getPrefs();
      const effectiveLang: SttLang = URDU_ARABIC_SCRIPT_RE.test(text) ? "ur-PK" : opts.lang || "en-US";
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = opts.rate ?? prefs.rate ?? 1.02;
      utter.pitch = 1.0;
      utter.lang = effectiveLang;
      const preferred = pickVoice(effectiveLang, prefs.voiceURI);
      if (preferred) utter.voice = preferred;

      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) {
          avatar.setMouthOpen(0.55 + Math.random() * 0.45);
          setTimeout(() => avatar.setMouthOpen(0.1), 90);
        }
      };
      utter.onend = () => {
        avatar.setMouthOpen(0);
        resolve();
      };
      utter.onerror = () => {
        avatar.setMouthOpen(0);
        resolve();
      };
      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    window.speechSynthesis.cancel();
    avatar.setMouthOpen(0);
  }

  return {
    mode: "procedural",
    setListening: avatar.setListening,
    setThinking: avatar.setThinking,
    setMouthOpen: avatar.setMouthOpen,
    speak,
    stopSpeaking,
    resumeAudio: () => {},
    dispose: avatar.dispose,
  };
}

/**
 * Public entry point. Tries the real rigged-face avatar first; if the
 * TalkingHead library or every GLB candidate fails to load (offline,
 * blocked CDN, dead asset host, etc.), falls back to the procedural
 * wireframe avatar so the app still works end to end.
 */
export async function createAvatar(container: HTMLElement, getPrefs: () => SpeechPreferences): Promise<AvatarHandle> {
  try {
    return await createRealAvatar(container, getPrefs);
  } catch (err) {
    console.warn("[aera] falling back to procedural avatar:", err);
    return wrapProceduralAvatar(container, getPrefs);
  }
}
