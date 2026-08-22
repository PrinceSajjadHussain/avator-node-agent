import type { AvatarGender, AvatarHandle, Emotion, SpeechStreamHandle, SttLang } from "../types";
import { DEFAULT_APPEARANCE, isValidGlbUrl, voiceGender } from "../types";
import { detectMoodWithIntensity } from "./mood";
import { createProceduralAvatar } from "./proceduralAvatar";
import { createRealAvatar, type SpeechPreferences } from "./talkingHeadAvatar";
import { fetchTtsAudio, probeTts } from "./remoteTts";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

const URDU_ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;
const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;

function resolveSpeechLang(text: string, requestedLang: SttLang | undefined): SttLang {
  if (DEVANAGARI_SCRIPT_RE.test(text)) return "hi-IN";
  if (URDU_ARABIC_SCRIPT_RE.test(text)) return "ur-PK";
  return requestedLang || "en-US";
}

/**
 * Estimates how open the mouth should be for a given word, for the
 * procedural avatar's browser-speech (Web Speech API) path. That engine
 * only fires per-word `onboundary` events with no shape/viseme data, so
 * this is a cheap proxy: wide-open vowels (a/o) open the mouth more than
 * narrow ones (i/u), consonant-only words barely open it at all, and
 * word length adds a little variance so a lip-synced sentence doesn't
 * look perfectly uniform. Deliberately much simpler than the real
 * avatar's full viseme table in talkingHeadAvatar.ts — this just needs
 * to drive one scalar (setMouthOpen), not select a mouth shape.
 */
function wordOpenness(word: string): number {
  const letters = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!letters) return 0.3 + Math.random() * 0.2;
  const wideVowels = (letters.match(/[ao]/g) ?? []).length;
  const narrowVowels = (letters.match(/[eiu]/g) ?? []).length;
  const base = wideVowels > 0 ? 0.75 : narrowVowels > 0 ? 0.55 : 0.35;
  const jitter = (Math.random() - 0.5) * 0.15;
  return clamp01(base + jitter);
}

function pickVoice(lang: SttLang, voiceURI: string | null, gender?: AvatarGender | null): SpeechSynthesisVoice | null {  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const explicit = voiceURI ? voices.find((v) => v.voiceURI === voiceURI) : null;
  if (explicit) return explicit;
  const prefix = lang.slice(0, 2).toLowerCase();
  const byLang = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
  if (gender) {
    const gendered =
      byLang.find((v) => voiceGender(v.name) === gender) ?? voices.find((v) => voiceGender(v.name) === gender);
    if (gendered) return gendered;
  }
  if (byLang.length) {
    const natural = byLang.find((v) => /Natural|Google|Neural/i.test(v.name));
    return natural ?? byLang[0];
  }
  if (prefix === "ur" || prefix === "hi" || prefix === "ar") {
    return voices.find((v) => /^(ur|hi|ar)/i.test(v.lang)) || voices.find((v) => v.default) || voices[0];
  }
  return voices.find((v) => v.default) || voices[0];
}

/**
 * Plays server-synthesized neural audio for the procedural avatar, driving
 * the mouth from the live audio level so the lip animation is actually in
 * sync with the voice.
 */
function playNeuralAudio(
  url: string,
  volume: number,
  onLevel: (level: number) => void,
  onEnded: () => void
): { stop: () => void; setVolume: (v: number) => void } {
  const audio = new Audio(url);
  const baseVolume = clamp01(volume);
  audio.volume = baseVolume;
  let ctx: AudioContext | null = null;
  let source: MediaElementAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let raf = 0;

  const stop = () => {
    cancelAnimationFrame(raf);
    try {
      source?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      analyser?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    URL.revokeObjectURL(url);
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  };

  // Lets the caller duck the volume (e.g. while confirming a barge-in)
  // and restore it, without touching the base `volume` the caller passed
  // in — `factor` is a multiplier on top of it, 1 = no change.
  const setVolume = (factor: number) => {
    audio.volume = clamp01(baseVolume * clamp01(factor));
  };

  const Ctx =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (Ctx) {
    try {
      ctx = new Ctx();
      source = ctx.createMediaElementSource(audio);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(ctx.destination);

      // Also route to the recording capture node if active
      const captureDest = (window as any).__aeraCaptureDest as MediaStreamAudioDestinationNode | null;
      if (captureDest) {
        try { analyser.connect(captureDest); } catch { /* already connected */ }
      }

      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        raf = requestAnimationFrame(tick);
        analyser?.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        onLevel(clamp01(Math.sqrt(sum / data.length) * 2.4));
      };
      tick();
    } catch {
      /* fall back to plain playback without level analysis */
    }
  }

  audio.onended = () => {
    stop();
    onEnded();
  };
  audio.onerror = () => {
    stop();
    onEnded();
  };
  void audio.play().catch(() => {
    stop();
    onEnded();
  });
  return { stop, setVolume };
}

/** Wraps the procedural (wireframe blob) avatar behind the same AvatarHandle interface. */
function wrapProceduralAvatar(
  container: HTMLElement,
  getPrefs: () => SpeechPreferences,
  neuralAvailable: boolean
): AvatarHandle {
  const avatar = createProceduralAvatar(
    container,
    getPrefs().appearance ?? DEFAULT_APPEARANCE,
    () => Boolean(getPrefs().reducedMotion)
  );

  let activeStream: { abort: () => void } | null = null;
  // Tracks whatever is currently making sound, across both the neural
  // (Audio element) and browser-speech (SpeechSynthesisUtterance) paths,
  // so duckSpeaking/restoreSpeaking can reach whichever is live.
  let currentPlayback: { setVolume: (v: number) => void } | null = null;
  let duckFactor = 1;

  function remoteSpeakText(text: string, lang: SttLang, rate: number): Promise<void> {
    const prefs = getPrefs();
    const gender = prefs.gender ?? prefs.avatar?.gender ?? null;
    return fetchTtsAudio(text, lang, gender, rate, prefs.voiceEngine)
      .then(({ url }) => {
        const volume = prefs.volume ?? 1;
        return new Promise<void>((resolve) => {
          const playback = playNeuralAudio(url, volume, (level) => avatar.setMouthOpen(level), () => {
            if (currentPlayback === playback) currentPlayback = null;
            resolve();
          });
          currentPlayback = playback;
          if (duckFactor !== 1) playback.setVolume(duckFactor);
        });
      })
      .catch((err) => {
        console.warn("[aera] neural TTS failed:", err);
      });
  }

  function startStream(opts: { lang?: SttLang } = {}): SpeechStreamHandle {
    abortActiveStream();
    window.speechSynthesis.cancel();
    duckFactor = 1;
    const prefs = getPrefs();
    let settled = false;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    // ---- neural (server) streaming: fetch + play chunks one at a time ----
    if (neuralAvailable) {
      let bufferedText = "";
      let playing = false;

      const finishAll = () => {
        if (settled) return;
        settled = true;
        if (activeStream === stream) activeStream = null;
        avatar.setMouthOpen(0);
        avatar.setEmotion("neutral");
        resolveDone();
      };

      const pump = () => {
        if (playing || settled || !bufferedText) return;
        playing = true;
        const chunk = bufferedText;
        bufferedText = "";
        const lang = resolveSpeechLang(chunk, opts.lang);
        const { emotion: chunkMood, intensity: chunkIntensity } = detectMoodWithIntensity(chunk);
        avatar.setEmotion(chunkMood, chunkIntensity);
        void remoteSpeakText(chunk, lang, prefs.rate ?? 1.02).then(() => {
          playing = false;
          if (bufferedText) {
            window.setTimeout(pump, 0);
          } else {
            finishAll();
          }
        });
      };

      const stream: SpeechStreamHandle = {
        append: (text) => {
          if (settled || !text) return;
          bufferedText += (bufferedText ? " " : "") + text;
          pump();
        },
        done,
        abort: () => {
          if (settled) return;
          settled = true;
          if (activeStream === stream) activeStream = null;
          bufferedText = "";
          playing = false;
          avatar.setMouthOpen(0);
          avatar.setEmotion("neutral");
          resolveDone();
        },
      };
      activeStream = stream;
      return stream;
    }

    // ---- Web Speech streaming: one utterance at a time (pump) ----
    let bufferedText = "";
    let utterBusy = false;
    let pending = 0;

    const finishAll = () => {
      if (settled) return;
      settled = true;
      if (activeStream === stream) activeStream = null;
      avatar.setMouthOpen(0);
      avatar.setEmotion("neutral");
      resolveDone();
    };

    function pump() {
      if (utterBusy || settled || !bufferedText) return;
      const text = bufferedText;
      bufferedText = "";
      const lang = resolveSpeechLang(text, opts.lang);
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = prefs.rate ?? 1.02;
      utter.pitch = 1.0;
      utter.volume = clamp01((prefs.volume ?? 1) * duckFactor);
      utter.lang = lang;
      const preferred = pickVoice(lang, prefs.voiceURI, prefs.gender ?? prefs.avatar?.gender ?? null);
      if (preferred) utter.voice = preferred;

      const { emotion: utterMood, intensity: utterIntensity } = detectMoodWithIntensity(text);
      avatar.setEmotion(utterMood, utterIntensity);
      pending += 1;
      utterBusy = true;
      const finishOne = () => {
        utterBusy = false;
        pending -= 1;
        if (pending <= 0 && bufferedText) {
          window.setTimeout(pump, 0);
        } else if (pending <= 0) {
          finishAll();
        }
      };
      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) {
          const spokenWord = utter.text.slice(event.charIndex, event.charIndex + (event.charLength || 8));
          avatar.setMouthOpen(wordOpenness(spokenWord));
          setTimeout(() => avatar.setMouthOpen(0.1), 90);
        }
      };
      utter.onend = finishOne;
      utter.onerror = finishOne;
      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utter);
    }

    const stream: SpeechStreamHandle = {
      append: (text) => {
        if (settled || !text) return;
        bufferedText += (bufferedText ? " " : "") + text;
        pump();
      },
      done,
      abort: () => {
        if (settled) return;
        settled = true;
        if (activeStream === stream) activeStream = null;
        bufferedText = "";
        window.speechSynthesis.cancel();
        avatar.setMouthOpen(0);
        avatar.setEmotion("neutral");
        resolveDone();
      },
    };
    activeStream = stream;
    return stream;
  }

  function abortActiveStream() {
    activeStream?.abort();
    activeStream = null;
  }

  function speak(
    text: string,
    opts: { rate?: number; lang?: SttLang; mood?: Emotion | null; intensity?: number } = {}
  ): Promise<void> {
    return new Promise((resolve) => {
      abortActiveStream();
      const detected = detectMoodWithIntensity(text);
      const emotion = opts.mood ?? detected.emotion;
      const intensity = opts.intensity ?? (opts.mood ? 1 : detected.intensity);
      avatar.setEmotion(emotion, intensity);
      window.speechSynthesis.cancel();
      duckFactor = 1;
      const prefs = getPrefs();
      const effectiveLang = resolveSpeechLang(text, opts.lang);

      if (neuralAvailable) {
        void remoteSpeakText(text, effectiveLang, opts.rate ?? prefs.rate ?? 1.02).then(() => {
          avatar.setMouthOpen(0);
          avatar.setEmotion("neutral");
          resolve();
        });
        return;
      }

      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = opts.rate ?? prefs.rate ?? 1.02;
      utter.pitch = 1.0;
      utter.volume = clamp01((prefs.volume ?? 1) * duckFactor);
      utter.lang = effectiveLang;
      const preferred = pickVoice(effectiveLang, prefs.voiceURI, prefs.gender ?? prefs.avatar?.gender ?? null);
      if (preferred) utter.voice = preferred;

      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) {
          const spokenWord = utter.text.slice(event.charIndex, event.charIndex + (event.charLength || 8));
          avatar.setMouthOpen(wordOpenness(spokenWord));
          setTimeout(() => avatar.setMouthOpen(0.1), 90);
        }
      };
      const finish = () => {
        avatar.setMouthOpen(0);
        avatar.setEmotion("neutral");
        resolve();
      };
      utter.onend = finish;
      utter.onerror = finish;
      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    abortActiveStream();
    window.speechSynthesis.cancel();
    avatar.setMouthOpen(0);
    avatar.setEmotion("neutral");
    duckFactor = 1;
    currentPlayback = null;
  }

  function duckSpeaking(factor: number) {
    duckFactor = clamp01(factor);
    currentPlayback?.setVolume(duckFactor);
    // Note: an in-flight SpeechSynthesisUtterance can't have its volume
    // changed after .speak() in most browsers — duckFactor still applies
    // to the *next* sentence chunk pump() queues, so a duck outlasting a
    // single short utterance still has an audible effect.
  }

  function restoreSpeaking() {
    duckFactor = 1;
    currentPlayback?.setVolume(1);
  }

  return {
    mode: "procedural",
    setListening: (v: boolean) => {
      avatar.setListening(v);
      if (v) avatar.setEmotion("neutral");
    },
    setThinking: avatar.setThinking,
    setMouthOpen: avatar.setMouthOpen,
    setEmotion: avatar.setEmotion,
    setAppearance: avatar.setAppearance,
    setGazeTarget: avatar.setGazeTarget,
    startStream,
    speak,
    stopSpeaking,
    duckSpeaking,
    restoreSpeaking,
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
  const chosen = getPrefs().avatar;
  const wantsNeural = getPrefs().neuralVoice !== false;
  let neuralAvailable = false;
  try {
    neuralAvailable = wantsNeural && (await probeTts());
  } catch {
    neuralAvailable = false;
  }
  if (chosen && !isValidGlbUrl(chosen.url)) {
    console.warn("[aera] custom avatar URL is invalid — using the fallback avatar instead");
    return wrapProceduralAvatar(container, getPrefs, neuralAvailable);
  }
  try {
    return await createRealAvatar(container, getPrefs);
  } catch (err) {
    console.warn("[aera] falling back to procedural avatar:", err);
    return wrapProceduralAvatar(container, getPrefs, neuralAvailable);
  }
}