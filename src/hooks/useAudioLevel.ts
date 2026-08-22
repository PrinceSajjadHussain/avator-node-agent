import { useCallback, useEffect, useRef, useState } from "react";

export interface UseAudioLevelOptions {
  /** Called every analyser frame with the current mic level (0..1), after gating. */
  onLevel?: (level: number) => void;
  /** Noise-gate threshold: levels below this are treated as silence (0). */
  noiseGate?: number;
  /** Hangover time in ms after speech drops below threshold */
  hangoverMs?: number;
}

export interface UseAudioLevelResult {
  /** Attach to the element whose `--level` CSS custom property should track mic input. */
  meterRef: React.RefObject<HTMLElement>;
  start: () => Promise<void>;
  stop: () => void;
  /** Current VAD state */
  vadState: "silence" | "speech" | "hangover";
}

/** Number of consecutive frames above threshold required to confirm speech onset. */
const ONSET_FRAMES = 3;
/** Circular buffer size for tracking recent energy frames. */
const ENERGY_BUFFER_SIZE = 5;

/**
 * Drives a `--level` CSS custom property (0..1) from a Web Audio
 * AnalyserNode while listening, so the mic button's glow animates purely
 * via CSS (box-shadow) with no per-frame React state updates. Also reports
 * the gated level through onLevel, used for automatic barge-in detection.
 *
 * Implements energy-based Voice Activity Detection (VAD) with:
 * - Frequency-weighted energy analysis (speech band emphasis)
 * - Onset detection requiring consecutive frames above threshold
 * - Hangover period to prevent cutting off word endings
 */
export function useAudioLevel(options: UseAudioLevelOptions = {}): UseAudioLevelResult {
  const meterRef = useRef<HTMLElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const onLevelRef = useRef(options.onLevel);
  onLevelRef.current = options.onLevel;
  const noiseGateRef = useRef(options.noiseGate ?? 0);
  noiseGateRef.current = options.noiseGate ?? 0;
  const hangoverMsRef = useRef(options.hangoverMs ?? 300);
  hangoverMsRef.current = options.hangoverMs ?? 300;

  const [vadState, setVadState] = useState<"silence" | "speech" | "hangover">("silence");
  const vadStateRef = useRef<"silence" | "speech" | "hangover">("silence");

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
      void audioCtxRef.current.close();
    }
    audioCtxRef.current = null;
    meterRef.current?.style.setProperty("--level", "0");
    document.documentElement.style.setProperty("--mic-level", "0");
    vadStateRef.current = "silence";
    setVadState("silence");
  }, []);

  const start = useCallback(async () => {
    stop();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      const timeData = new Uint8Array(analyser.fftSize);

      // Circular buffer for recent energy values (onset detection)
      const energyBuffer = new Float32Array(ENERGY_BUFFER_SIZE);
      let energyIdx = 0;
      let consecutiveAbove = 0;

      // Hangover tracking
      let lastSpeechTime = 0;

      const tick = () => {
        analyser.getByteFrequencyData(data);
        analyser.getByteTimeDomainData(timeData);

        // --- Energy computation ---
        // Broadband energy from frequency data
        let freqSum = 0;
        for (let i = 0; i < data.length; i++) freqSum += data[i];
        const broadband = Math.min(1, (freqSum / data.length / 255) * 2.4);

        // Speech-band energy (bins ~300Hz–3kHz, roughly bins 5-25 for fftSize=256, sampleRate~48kHz)
        // This weights frequencies where speech energy is concentrated
        let speechBandSum = 0;
        let speechBandCount = 0;
        const binHz = (ctx.sampleRate || 48000) / analyser.fftSize;
        for (let i = 0; i < data.length; i++) {
          const freq = i * binHz;
          if (freq >= 200 && freq <= 3500) {
            speechBandSum += data[i];
            speechBandCount++;
          }
        }
        const speechBand = speechBandCount > 0
          ? Math.min(1, (speechBandSum / speechBandCount / 255) * 2.8)
          : broadband;

        // RMS from time-domain data (captures amplitude directly)
        let rmsSum = 0;
        for (let i = 0; i < timeData.length; i++) {
          const v = (timeData[i] - 128) / 128;
          rmsSum += v * v;
        }
        const rms = Math.min(1, Math.sqrt(rmsSum / timeData.length) * 2.5);

        // Combined energy: emphasize speech-band, blend with broadband and RMS
        const raw = Math.min(1, speechBand * 0.5 + broadband * 0.25 + rms * 0.25);
        const level = raw < noiseGateRef.current ? 0 : raw;

        // --- VAD state machine ---
        const now = performance.now();

        // Store energy in circular buffer
        energyBuffer[energyIdx % ENERGY_BUFFER_SIZE] = level;
        energyIdx++;

        // Onset detection: require N consecutive frames above noise gate
        if (level > 0) {
          consecutiveAbove = Math.min(consecutiveAbove + 1, ONSET_FRAMES);
        } else {
          consecutiveAbove = 0;
        }

        const isSpeechOnset = consecutiveAbove >= ONSET_FRAMES;
        const isAboveThreshold = level > 0;

        let newState: "silence" | "speech" | "hangover";

        if (isSpeechOnset || (isAboveThreshold && vadStateRef.current === "speech")) {
          // Actively speaking: speech onset confirmed or continuing speech
          newState = "speech";
          lastSpeechTime = now;
        } else if (
          vadStateRef.current === "speech" &&
          now - lastSpeechTime < hangoverMsRef.current
        ) {
          // Recently stopped speaking: keep in hangover
          newState = "hangover";
        } else if (
          vadStateRef.current === "hangover" &&
          now - lastSpeechTime < hangoverMsRef.current
        ) {
          // Still within hangover window
          newState = "hangover";
        } else {
          newState = "silence";
          consecutiveAbove = 0;
        }

        if (newState !== vadStateRef.current) {
          vadStateRef.current = newState;
          setVadState(newState);
        }

        meterRef.current?.style.setProperty("--level", level.toFixed(3));
        document.documentElement.style.setProperty("--mic-level", level.toFixed(3));
        onLevelRef.current?.(level);
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      console.warn("[aera] mic level meter unavailable:", err);
    }
  }, [stop]);

  useEffect(() => stop, [stop]);

  return { meterRef, start, stop, vadState };
}
