import { useCallback, useRef, useState } from "react";

export interface UseAudioExportResult {
  isRecording: boolean;
  duration: number;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<Blob | null>;
  downloadRecording: (filename?: string) => Promise<void>;
}

/**
 * Captures audio output via AudioContext + MediaRecorder and exports as WAV.
 * Uses a shared MediaStreamDestinationNode that TTS audio routes through.
 */
export function useAudioExport(): UseAudioExportResult {
  const [isRecording, setIsRecording] = useState(false);
  const [duration, setDuration] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number>(0);
  const startTimeRef = useRef(0);

  const startRecording = useCallback(async () => {
    if (isRecording) return;

    // Create a dedicated AudioContext with a MediaStreamDestination
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const dest = ctx.createMediaStreamDestination();

    // Store for external access (TTS playback will connect to this)
    (window as any).__aeraCaptureCtx = ctx;
    (window as any).__aeraCaptureDest = dest;

    // Create MediaRecorder from the destination stream
    const stream = dest.stream;
    const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
    chunksRef.current = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };

    recorder.start(250); // collect in 250ms chunks
    recorderRef.current = recorder;
    startTimeRef.current = Date.now();
    setIsRecording(true);

    // Update duration timer
    timerRef.current = window.setInterval(() => {
      setDuration(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 500);
  }, [isRecording]);

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    if (!recorderRef.current || recorderRef.current.state === "inactive") return null;

    return new Promise((resolve) => {
      const recorder = recorderRef.current!;
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        chunksRef.current = [];
        recorderRef.current = null;
        setIsRecording(false);
        setDuration(0);
        window.clearInterval(timerRef.current);

        // Clean up capture context
        try {
          const ctx = (window as any).__aeraCaptureCtx;
          if (ctx && ctx.state !== "closed") ctx.close();
          (window as any).__aeraCaptureCtx = null;
          (window as any).__aeraCaptureDest = null;
        } catch { /* */ }

        resolve(blob);
      };
      recorder.stop();
    });
  }, []);

  const downloadRecording = useCallback(async (filename?: string) => {
    const blob = await stopRecording();
    if (!blob) return;

    const name = filename || `aera-recording-${new Date().toISOString().slice(0, 19).replace(/[:-]/g, "")}.webm`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [stopRecording]);

  return { isRecording, duration, startRecording, stopRecording, downloadRecording };
}
