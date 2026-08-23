import { useCallback, useRef, useState } from "react";

/** Must match VOICE_FEATURE_DIMS in server/voiceBiometrics.js */
const FFT_BINS = 32;
/** How long to sample the mic for a single enroll/verify capture. */
const CAPTURE_MS = 1800;
/** Analyser FFT size — frequencyBinCount will be this / 2 (1024), which we
 *  then downsample into FFT_BINS averaged energy buckets. */
const ANALYSER_FFT_SIZE = 2048;

export interface VoiceEnrollResult {
  deviceId: string;
  sampleCount: number;
  enrolledAt: number;
  updatedAt: number;
}

export interface VoiceVerifyResult {
  enrolled: boolean;
  similarity: number | null;
  match: boolean;
  threshold: number;
}

export interface VoiceStatusResult {
  enrolled: boolean;
  dims: number;
}

interface UseVoiceBiometricsResult {
  /** true while actively capturing mic audio for a sample. */
  capturing: boolean;
  /** true while an enroll/verify/status/delete request is in flight. */
  busy: boolean;
  error: string | null;
  /** Capture ~1.8s of mic audio and enroll (or refine) the voiceprint for deviceId. */
  enroll: () => Promise<VoiceEnrollResult | null>;
  /** Capture ~1.8s of mic audio and compare it against the stored voiceprint. */
  verify: (threshold?: number) => Promise<VoiceVerifyResult | null>;
  /** Check whether deviceId has an enrolled voiceprint, without touching the mic. */
  status: () => Promise<VoiceStatusResult | null>;
  /** Delete the stored voiceprint for deviceId. */
  remove: () => Promise<boolean>;
}

/**
 * Captures a short mic sample via a Web Audio AnalyserNode (same pattern as
 * useAudioLevel.ts), reduces it to a 32-bin averaged frequency-energy
 * vector, and talks to the voice biometrics endpoints in server/index.js.
 *
 * See server/voiceBiometrics.js for the scope caveat: this is a soft
 * speaker-similarity signal for UX/personalization, not secure auth.
 */
export function useVoiceBiometrics(deviceId: string): UseVoiceBiometricsResult {
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef(false);

  /** Records CAPTURE_MS of mic audio and reduces it to a 32-dim energy vector. */
  const captureVector = useCallback(async (): Promise<number[]> => {
    if (activeRef.current) throw new Error("Already capturing a voice sample.");
    activeRef.current = true;
    setCapturing(true);
    setError(null);

    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ANALYSER_FFT_SIZE;
      analyser.smoothingTimeConstant = 0.3;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      // Accumulate averaged energy across FFT_BINS buckets over the capture window.
      const accum = new Float64Array(FFT_BINS);
      let frames = 0;
      const binsPerBucket = Math.max(1, Math.floor(data.length / FFT_BINS));

      await new Promise<void>((resolve) => {
        const startedAt = performance.now();
        const tick = () => {
          analyser.getByteFrequencyData(data);
          for (let b = 0; b < FFT_BINS; b++) {
            let sum = 0;
            const start = b * binsPerBucket;
            const end = Math.min(data.length, start + binsPerBucket);
            for (let i = start; i < end; i++) sum += data[i];
            accum[b] += end > start ? sum / (end - start) / 255 : 0;
          }
          frames++;
          if (performance.now() - startedAt >= CAPTURE_MS) {
            resolve();
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });

      const vector = Array.from(accum, (v) => (frames > 0 ? v / frames : 0));
      return vector;
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx.state !== "closed") void ctx.close();
      activeRef.current = false;
      setCapturing(false);
    }
  }, []);

  const enroll = useCallback(async (): Promise<VoiceEnrollResult | null> => {
    if (!deviceId) return null;
    try {
      const vector = await captureVector();
      setBusy(true);
      const res = await fetch(`/api/voice/enroll/${encodeURIComponent(deviceId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vector }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Enrollment failed.");
      return data as VoiceEnrollResult;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't capture your voice sample.");
      return null;
    } finally {
      setBusy(false);
    }
  }, [deviceId, captureVector]);

  const verify = useCallback(
    async (threshold?: number): Promise<VoiceVerifyResult | null> => {
      if (!deviceId) return null;
      try {
        const vector = await captureVector();
        setBusy(true);
        const res = await fetch(`/api/voice/verify/${encodeURIComponent(deviceId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vector, threshold }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Verification failed.");
        return data as VoiceVerifyResult;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't capture your voice sample.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [deviceId, captureVector]
  );

  const status = useCallback(async (): Promise<VoiceStatusResult | null> => {
    if (!deviceId) return null;
    setBusy(true);
    try {
      const res = await fetch(`/api/voice/status/${encodeURIComponent(deviceId)}`);
      const data = await res.json();
      return data as VoiceStatusResult;
    } catch {
      setError("Couldn't check voice enrollment status.");
      return null;
    } finally {
      setBusy(false);
    }
  }, [deviceId]);

  const remove = useCallback(async (): Promise<boolean> => {
    if (!deviceId) return false;
    setBusy(true);
    try {
      const res = await fetch(`/api/voice/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
      const data = await res.json();
      return Boolean(data.deleted);
    } catch {
      setError("Couldn't delete your voiceprint.");
      return false;
    } finally {
      setBusy(false);
    }
  }, [deviceId]);

  return { capturing, busy, error, enroll, verify, status, remove };
}
