import { useCallback, useEffect, useRef } from "react";

export interface UseAudioLevelOptions {
  /** Called every analyser frame with the current mic level (0..1), after gating. */
  onLevel?: (level: number) => void;
  /** Noise-gate threshold: levels below this are treated as silence (0). */
  noiseGate?: number;
}

export interface UseAudioLevelResult {
  /** Attach to the element whose `--level` CSS variable should track mic input. */
  meterRef: React.RefObject<HTMLElement>;
  start: () => Promise<void>;
  stop: () => void;
}

/**
 * Drives a `--level` CSS custom property (0..1) from a Web Audio
 * AnalyserNode while listening, so the mic button's glow animates purely
 * via CSS (box-shadow) with no per-frame React state updates. Also reports
 * the gated level through onLevel, used for automatic barge-in detection.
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

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
      void audioCtxRef.current.close();
    }
    audioCtxRef.current = null;
    meterRef.current?.style.setProperty("--level", "0");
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
      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const raw = Math.min(1, (sum / data.length / 255) * 2.4);
        const level = raw < noiseGateRef.current ? 0 : raw;
        meterRef.current?.style.setProperty("--level", level.toFixed(3));
        onLevelRef.current?.(level);
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      console.warn("[aera] mic level meter unavailable:", err);
    }
  }, [stop]);

  useEffect(() => stop, [stop]);

  return { meterRef, start, stop };
}
