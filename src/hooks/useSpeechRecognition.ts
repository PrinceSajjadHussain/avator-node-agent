import { useCallback, useEffect, useRef, useState } from "react";
import type { SttLang } from "../types";

/** Minimal ambient surface for the (still-prefixed-in-some-browsers) Web Speech API. */
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: { transcript: string };
}
interface SpeechRecognitionEventLike extends Event {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}
interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export interface UseSpeechRecognitionOptions {
  lang: SttLang;
  onFinalResult: (transcript: string) => void;
  /** Called on every recognition tick with the current not-yet-final transcript, so the UI can show a live caption as the user talks. Cleared (called with "") on start/end. */
  onInterimResult?: (transcript: string) => void;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export interface UseSpeechRecognitionResult {
  isSupported: boolean;
  isListening: boolean;
  /** Live, not-yet-final transcript of what's currently being said (empty when silent/not listening). */
  interimTranscript: string;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

/** Wraps Web Speech STT with proper cleanup and live language switching. */
export function useSpeechRecognition(options: UseSpeechRecognitionOptions): UseSpeechRecognitionResult {
  const { lang, onFinalResult, onInterimResult, onStart, onEnd, onError } = options;
  const callbacksRef = useRef({ onFinalResult, onInterimResult, onStart, onEnd, onError });
  callbacksRef.current = { onFinalResult, onInterimResult, onStart, onEnd, onError };

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const [isSupported] = useState(() => getSpeechRecognitionCtor() !== null);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");

  useEffect(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    const recognition = new Ctor();
    recognition.lang = lang;
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      setIsListening(true);
      setInterimTranscript("");
      callbacksRef.current.onStart?.();
    };
    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) transcript += event.results[i][0].transcript;
      const last = event.results[event.results.length - 1];
      if (last?.isFinal) {
        setInterimTranscript("");
        callbacksRef.current.onInterimResult?.("");
        callbacksRef.current.onFinalResult(transcript.trim());
      } else {
        setInterimTranscript(transcript);
        callbacksRef.current.onInterimResult?.(transcript);
      }
    };
    recognition.onerror = (event) => {
      setIsListening(false);
      let message = `Speech recognition error: ${event.error}`;
      if (event.error === "no-speech") message = "Didn't catch that — tap the mic and try again.";
      else if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        message = "Microphone access was denied. Check your browser's site permissions.";
      }
      callbacksRef.current.onError?.(message);
    };
    recognition.onend = () => {
      setIsListening(false);
      setInterimTranscript("");
      callbacksRef.current.onEnd?.();
    };

    recognitionRef.current = recognition;

    return () => {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.stop();
      } catch {
        /* ignore */
      }
      recognitionRef.current = null;
    };
  }, [lang]);

  const start = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition || isListening) return;
    try {
      recognition.start();
    } catch {
      /* recognition can throw if start() is called twice in a row too fast; ignore */
    }
  }, [isListening]);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const toggle = useCallback(() => {
    if (isListening) stop();
    else start();
  }, [isListening, start, stop]);

  return { isSupported, isListening, interimTranscript, start, stop, toggle };
}
