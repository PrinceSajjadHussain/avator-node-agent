import { useCallback, useEffect, useRef, useState } from "react";

/**
 * useScreenShare — Screen-Share Co-Browsing (Feature 14)
 *
 * Lets the user share their screen with the assistant the same way they'd
 * share it on a support call. Under the hood this doesn't add any new
 * server capability — it captures periodic frames from getDisplayMedia()
 * and hands them to the existing chat `image` field (see server/index.js,
 * which already accepts a data-URL image on every /api/chat and /ws/chat
 * request for vision-capable models). So "co-browsing" here means: the
 * assistant sees a recent screenshot of what the user is looking at,
 * attached automatically to their next message, without the user needing
 * to manually screenshot-and-upload.
 *
 * Not implemented (and clearly out of scope for this hook): live two-way
 * cursor/annotation co-browsing, WebRTC peer-to-peer streaming to a human
 * agent, or continuous video analysis. This is periodic-snapshot screen
 * sharing into the existing vision pipeline — a real, useful feature, but
 * narrower than a full co-browsing/session-replay product.
 */

export interface UseScreenShareResult {
  isSharing: boolean;
  /** True once at least one frame has been captured and is ready to attach. */
  hasFrame: boolean;
  error: string | null;
  start: () => Promise<boolean>;
  stop: () => void;
  /** Latest captured frame as a data URL (image/jpeg), or null if none yet. */
  captureFrame: () => string | null;
}

const CAPTURE_INTERVAL_MS = 4000;
const MAX_DIMENSION = 1280; // keep payload reasonable — matches the 8MB body cap on /api/chat
const JPEG_QUALITY = 0.7;

export function useScreenShare(): UseScreenShareResult {
  const [isSharing, setIsSharing] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFrameRef = useRef<string | null>(null);
  const intervalRef = useRef<number | null>(null);

  const grabFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth) return;
    if (!canvasRef.current) canvasRef.current = document.createElement("canvas");
    const canvas = canvasRef.current;
    const scale = Math.min(1, MAX_DIMENSION / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      lastFrameRef.current = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
      setHasFrame(true);
    } catch {
      // Cross-origin canvas taint or an unsupported format — screen capture
      // itself still works, just this particular frame can't be exported.
    }
  }, []);

  const stop = useCallback(() => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current = null;
    }
    setIsSharing(false);
  }, []);

  const start = useCallback(async (): Promise<boolean> => {
    setError(null);
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("Screen sharing isn't supported in this browser.");
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 5 },
        audio: false,
      });
      streamRef.current = stream;

      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play().catch(() => {
        /* some browsers require a user gesture already satisfied by the
           getDisplayMedia() prompt itself — play() rejecting here is rare
           and non-fatal, the frame grab below will just wait for readyState */
      });
      videoRef.current = video;

      // If the user stops sharing from the browser's own "Stop sharing"
      // control (not our button), tear down cleanly on our side too.
      stream.getVideoTracks()[0]?.addEventListener("ended", stop);

      setIsSharing(true);
      window.setTimeout(grabFrame, 300); // let the first frame paint
      intervalRef.current = window.setInterval(grabFrame, CAPTURE_INTERVAL_MS);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't start screen sharing.";
      // The user dismissing the picker throws NotAllowedError — not a real error to surface loudly.
      setError(message.includes("NotAllowedError") || message.includes("Permission") ? null : message);
      return false;
    }
  }, [grabFrame, stop]);

  const captureFrame = useCallback((): string | null => {
    grabFrame();
    return lastFrameRef.current;
  }, [grabFrame]);

  useEffect(() => stop, [stop]);

  return { isSharing, hasFrame, error, start, stop, captureFrame };
}
