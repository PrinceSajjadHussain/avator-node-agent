import { useCallback, useEffect, useRef } from "react";

export interface UseAudioLevelResult {
  /** Attach to the element whose `--level` CSS variable should track mic input. */
  meterRef: React.RefObject<HTMLElement>;
  start: () => Promise<void>;
  stop: () => void;
}

/**
 * Drives a `--level` CSS custom property (0..1) from a Web Audio
 * AnalyserNode while listening, so the mic button's glow animates purely
 * via CSS (box-shadow) with no per-frame React state updates.
 */
export function useAudioLevel(): UseAudioLevelResult {
  const meterRef = useRef<HTMLElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);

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
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
        const level = Math.min(1, (sum / data.length / 255) * 2.4);
        meterRef.current?.style.setProperty("--level", level.toFixed(3));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      console.warn("[aera] mic level meter unavailable:", err);
    }
  }, []);

  useEffect(() => stop, [stop]);

  return { meterRef, start, stop };
}
