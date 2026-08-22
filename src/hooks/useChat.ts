import { useCallback, useRef, useState } from "react";
import type { ChatTurn, Emotion, PersonaId } from "../types";

const HISTORY_KEY = "aera_chat_history_v1";

/** Matches the trailing "[mood: ...]" tag the model appends per the system prompt. */
const MOOD_TAG_RE = /\n?\[mood:\s*(?:neutral|happy|sad|angry|surprised|thinking)\]\s*$/i;
/** Matches "[suggest: ...]" lines (must never be spoken aloud). */
const SUGGEST_LINE_RE = /^\s*\[suggest:[^\]]+\]\s*$/gm;

/** Matches model-error text that must never survive in history (e.g. "Cannot read image.png"). */
const MODEL_ERROR_TEXT_RE =
  /(?:^|[\s("])ERROR[:,\s]|cannot read .*\.(?:png|jpe?g|gif|webp|pdf|txt|mp[34]|json|zip)|does not support (?:image|file|multimodal)|inform the user/i;

function loadHistory(): ChatTurn[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return (raw as ChatTurn[]).filter(
      (t) =>
        t &&
        typeof t.text === "string" &&
        t.text.trim().length > 0 &&
        !MODEL_ERROR_TEXT_RE.test(t.text) &&
        (t.role === "user" || t.role === "agent")
    );
  } catch {
    return [];
  }
}

function saveHistory(history: ChatTurn[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-200)));
  } catch {
    /* storage may be full/unavailable — history just won't persist */
  }
}

export interface ChatApiResult {
  ok: boolean;
  reply?: string;
  mood?: Emotion;
  suggestions?: string[];
  error?: string;
}

export interface SendMessageOptions {
  persona?: PersonaId;
  /** Optional image as a data URL — routed to a vision-capable model. */
  image?: string;
  /** Called as text streams in: (fullTextSoFar, deltaSinceLastCall). */
  onPartial?: (fullText: string, delta: string) => void;
}

export interface UseChatResult {
  history: ChatTurn[];
  sessionId: string;
  logTurn: (role: ChatTurn["role"], text: string) => void;
  clearHistory: () => void;
  initSession: () => Promise<void>;
  sendMessage: (message: string, opts?: SendMessageOptions) => Promise<ChatApiResult>;
}

/** Strips mood tags and suggest lines so they're never spoken aloud. */
function cleanReplyTags(text: string): string {
  return text.replace(SUGGEST_LINE_RE, "").replace(MOOD_TAG_RE, "");
}

/**
 * Handles session id, streaming POST /api/chat (SSE), a localStorage
 * transcript, and seeding the server session from saved history so
 * conversations resume across reloads.
 */
export function useChat(): UseChatResult {
  const sessionIdRef = useRef(`sess_${Math.random().toString(36).slice(2)}`);
  const [history, setHistory] = useState<ChatTurn[]>(() => loadHistory());
  const historyRef = useRef(history);
  historyRef.current = history;

  const logTurn = useCallback((role: ChatTurn["role"], text: string) => {
    if (!text) return;
    // model error text must never reach the transcript (belt & suspenders)
    if (role === "agent" && MODEL_ERROR_TEXT_RE.test(text)) return;
    setHistory((prev) => {
      const next = [...prev, { role, text, ts: Date.now() }];
      saveHistory(next);
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    saveHistory([]);
    fetch("/api/session/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sessionIdRef.current }),
    }).catch(() => {
      /* server may be down — the next /api/chat call will surface it */
    });
  }, []);

  /** Rebuild the server-side session from locally persisted history. */
  const initSession = useCallback(async () => {
    const turns = historyRef.current;
    if (!turns.length) return;
    try {
      await fetch("/api/session/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          history: turns.map(({ role, text }) => ({ role: role === "user" ? "user" : "model", text })),
        }),
      });
    } catch {
      /* server may be down — chat will surface it */
    }
  }, []);

  const sendMessage = useCallback(
    async (message: string, opts: SendMessageOptions = {}): Promise<ChatApiResult> => {
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({
            sessionId: sessionIdRef.current,
            message,
            persona: opts.persona ?? "companion",
            image: opts.image ?? undefined,
          }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          return { ok: false, error: data.error || `HTTP ${res.status}` };
        }
        if (!res.body) return { ok: false, error: "Streaming is not supported by this browser." };

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let full = "";
        let mood: Emotion | undefined;
        let suggestions: string[] = [];

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n\n")) !== -1) {
            const raw = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            for (const line of raw.split("\n")) {
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (!payload) continue;
              let data: { text?: string; done?: boolean; mood?: Emotion; suggestions?: string[]; error?: string };
              try {
                data = JSON.parse(payload);
              } catch {
                continue;
              }
              if (data.error) return { ok: false, error: data.error };
              if (data.done) {
                mood = data.mood;
                suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
                const cleanFull = cleanReplyTags(data.text ?? full);
                if (cleanFull.length > full.length) {
                  const delta = cleanFull.slice(full.length);
                  full = cleanFull;
                  opts.onPartial?.(full, delta);
                }
              } else if (data.text) {
                const cleanPartial = cleanReplyTags(data.text);
                if (cleanPartial.length > full.length) {
                  const delta = cleanPartial.slice(full.length);
                  full = cleanPartial;
                  opts.onPartial?.(full, delta);
                }
              }
            }
          }
        }
        return { ok: true, reply: full, mood, suggestions };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Request failed" };
      }
    },
    []
  );

  return { history, sessionId: sessionIdRef.current, logTurn, clearHistory, initSession, sendMessage };
}