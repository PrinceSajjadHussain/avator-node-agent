import { useCallback, useRef, useState } from "react";
import type { ChatTurn } from "../types";

const HISTORY_KEY = "aera_chat_history_v1";

function loadHistory(): ChatTurn[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(raw) ? (raw as ChatTurn[]) : [];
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
  error?: string;
}

export interface UseChatResult {
  history: ChatTurn[];
  sessionId: string;
  logTurn: (role: ChatTurn["role"], text: string) => void;
  clearHistory: () => void;
  sendMessage: (message: string) => Promise<ChatApiResult>;
}

/** Handles session id, POST /api/chat, and a localStorage-persisted transcript. */
export function useChat(): UseChatResult {
  const sessionIdRef = useRef(`sess_${Math.random().toString(36).slice(2)}`);
  const [history, setHistory] = useState<ChatTurn[]>(() => loadHistory());

  const logTurn = useCallback((role: ChatTurn["role"], text: string) => {
    if (!text) return;
    setHistory((prev) => {
      const next = [...prev, { role, text, ts: Date.now() }];
      saveHistory(next);
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    saveHistory([]);
  }, []);

  const sendMessage = useCallback(async (message: string): Promise<ChatApiResult> => {
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sessionIdRef.current, message }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (!res.ok) return { ok: false, error: data.error || "unknown error" };
      return { ok: true, reply: data.reply };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Request failed" };
    }
  }, []);

  return { history, sessionId: sessionIdRef.current, logTurn, clearHistory, sendMessage };
}
