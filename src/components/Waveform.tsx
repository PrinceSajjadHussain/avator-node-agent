import { useRef, useEffect, useCallback } from "react";

interface WaveformProps {
  audioContext: AudioContext | null;
  mode: "input" | "output";
  width?: number;
  height?: number;
  color?: string;
  active?: boolean;
  className?: string;
}

export function Waveform({
  audioContext,
  mode,
  width = 200,
  height = 48,
  color = "#f7f7f5",
  active = false,
  className,
}: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animRef = useRef<number>(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | AudioNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timeRef = useRef(0);
  const noiseOffsetRef = useRef(0);

  const drawFrame = useCallback(
    (ctx: CanvasRenderingContext2D, dpr: number, isActive: boolean, elapsed: number) => {
      const w = width * dpr;
      const h = height * dpr;
      ctx.clearRect(0, 0, w, h);

      const centerY = h / 2;
      const analyser = analyserRef.current;
      let dataArray: Uint8Array | null = null;

      if (isActive && analyser) {
        dataArray = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteTimeDomainData(dataArray as Uint8Array<ArrayBuffer>);
      }

      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";

      const sliceWidth = w / 64;

      for (let i = 0; i <= 64; i++) {
        const x = i * sliceWidth;
        let amplitude: number;

        if (dataArray) {
          const dataIndex = Math.floor((i / 64) * dataArray.length);
          amplitude = ((dataArray[dataIndex] ?? 128) - 128) / 128;
        } else {
          const t = elapsed * 0.001;
          amplitude =
            Math.sin(t * 1.2 + i * 0.15) * 0.02 +
            Math.sin(t * 2.7 + i * 0.08) * 0.015 +
            Math.sin(t * 0.6 + i * 0.3) * 0.01;
          amplitude += (Math.sin(noiseOffsetRef.current + i * 13.37) * 0.005);
          noiseOffsetRef.current += 0.0003;
        }

        const y = centerY + amplitude * centerY * 0.85;

        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          const prevX = (i - 1) * sliceWidth;
          const prevY =
            centerY +
            (dataArray
              ? ((dataArray[Math.floor(((i - 1) / 64) * dataArray.length)] ?? 128) - 128) / 128
              : Math.sin(elapsed * 0.001 * 1.2 + (i - 1) * 0.15) * 0.02 +
                Math.sin(elapsed * 0.001 * 2.7 + (i - 1) * 0.08) * 0.015 +
                Math.sin(elapsed * 0.001 * 0.6 + (i - 1) * 0.3) * 0.01) *
              centerY *
              0.85;

          const cpX = (prevX + x) / 2;
          ctx.bezierCurveTo(cpX, prevY, cpX, y, x, y);
        }
      }

      ctx.stroke();
    },
    [width, height, color]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;

    let cancelled = false;
    let lastFrame = 0;
    const MIN_FRAME_MS = 1000 / 30;

    const tick = (now: number) => {
      if (cancelled) return;

      if (document.hidden) {
        animRef.current = requestAnimationFrame(tick);
        return;
      }

      if (now - lastFrame < MIN_FRAME_MS) {
        animRef.current = requestAnimationFrame(tick);
        return;
      }

      lastFrame = now;
      timeRef.current = now;
      drawFrame(ctx, dpr, active, now);
      animRef.current = requestAnimationFrame(tick);
    };

    animRef.current = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      cancelAnimationFrame(animRef.current);
    };
  }, [width, height, active, drawFrame]);

  useEffect(() => {
    if (!audioContext || !active) {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (sourceRef.current) {
        try { sourceRef.current.disconnect(); } catch {}
        sourceRef.current = null;
      }
      if (analyserRef.current) {
        try { analyserRef.current.disconnect(); } catch {}
        analyserRef.current = null;
      }
      return;
    }

    let cancelled = false;

    const setup = async () => {
      try {
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8;
        analyserRef.current = analyser;

        if (mode === "input") {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          const source = audioContext.createMediaStreamSource(stream);
          source.connect(analyser);
          sourceRef.current = source;
        } else {
          const source = audioContext.createMediaStreamSource(audioContext.destination as unknown as MediaStream);
          source.connect(analyser);
          sourceRef.current = source;
        }
      } catch {
        analyserRef.current = null;
      }
    };

    setup();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (sourceRef.current) {
        try { sourceRef.current.disconnect(); } catch {}
        sourceRef.current = null;
      }
      if (analyserRef.current) {
        try { analyserRef.current.disconnect(); } catch {}
        analyserRef.current = null;
      }
    };
  }, [audioContext, mode, active]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={className}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}
