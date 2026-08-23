import { useCallback, useEffect, useRef, useState } from "react";
import type { PersonaId } from "./types";
import { PERSONA_META } from "./types";
import { useChat } from "./hooks/useChat";
import { useSpeechRecognition } from "./hooks/useSpeechRecognition";
import { parseEmbedParams, useEmbedBridge, type HostUser } from "./lib/embedBridge";

const COLLAPSED_SIZE = { width: 72, height: 72 };
const EXPANDED_SIZE = { width: 360, height: 540 };

interface WidgetMessage {
  id: string;
  role: "user" | "agent";
  text: string;
}

/** White-label branding applied from the tenant returned by
 *  /api/embed/validate/:key (see server/tenants.js publicBranding()). */
interface TenantBranding {
  id: string;
  brandName: string;
  logoUrl: string;
  primaryColor: string;
  accentColor: string;
}

/** Speaks a reply aloud with the browser's built-in TTS — no extra audio
 *  round-trip, keeps the embed bundle light. Silently no-ops if unsupported. */
function speak(text: string, lang: string) {
  if (!("speechSynthesis" in window) || !text.trim()) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang;
    utter.rate = 1.02;
    window.speechSynthesis.speak(utter);
  } catch {
    /* speech synthesis can throw in some embedded/sandboxed contexts — ignore */
  }
}

export function EmbedWidget() {
  const params = useRef(parseEmbedParams()).current;
  const chat = useChat();

  const [open, setOpen] = useState(false);
  const [persona, setPersona] = useState<PersonaId>(params.persona);
  const [messages, setMessages] = useState<WidgetMessage[]>([]);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [muted, setMuted] = useState(false);
  const [hostUser, setHostUser] = useState<HostUser | null>(null);
  const [tenant, setTenant] = useState<TenantBranding | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const appendMessage = useCallback((role: "user" | "agent", text: string) => {
    setMessages((prev) => [...prev, { id: `${Date.now()}_${Math.random().toString(36).slice(2)}`, role, text }]);
  }, []);

  const { sendReady, sendResize, sendEvent } = useEmbedBridge(params.hostOrigin, {
    onOpen: () => setOpen(true),
    onClose: () => setOpen(false),
    onSendMessage: (text) => void doSendRef.current(text),
    onSetPersona: (p) => setPersona(p),
    onSetUser: (user) => setHostUser(user),
  });

  const doSend = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isSending) return;
      appendMessage("user", trimmed);
      setInput("");
      setIsSending(true);
      const result = await chat.sendMessage(trimmed, { persona, embedKey: params.key || undefined });
      setIsSending(false);
      if (result.ok && result.reply) {
        appendMessage("agent", result.reply);
        sendEvent("message", { role: "agent", text: result.reply });
        if (!muted) speak(result.reply, params.lang);
      } else {
        appendMessage("agent", "Sorry — I couldn't reach the server just now.");
      }
    },
    [chat, persona, isSending, muted, appendMessage, sendEvent, params.lang]
  );

  // Kept in a ref so the bridge's onSendMessage handler (registered above,
  // before doSend exists) always calls the latest version.
  const doSendRef = useRef(doSend);
  doSendRef.current = doSend;

  const speech = useSpeechRecognition({
    lang: params.lang,
    onFinalResult: (transcript) => void doSendRef.current(transcript),
  });

  // Announce readiness once, then keep the host iframe sized to whichever
  // state (bubble vs panel) we're currently showing.
  useEffect(() => {
    sendReady();
    if (params.key) {
      fetch(`/api/embed/validate/${encodeURIComponent(params.key)}`)
        .then((r) => r.json())
        .then((data) => {
          if (!data.valid) console.warn("[AERA] This embed key is not recognized by the server.");
          if (data.tenant) setTenant(data.tenant as TenantBranding);
        })
        .catch(() => {
          /* validation is best-effort — never blocks the widget from working */
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const size = open ? EXPANDED_SIZE : COLLAPSED_SIZE;
    sendResize(size.width, size.height);
  }, [open, sendResize]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, isSending]);

  const handleToggleOpen = () => {
    const next = !open;
    setOpen(next);
    sendEvent(next ? "opened" : "closed");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void doSend(input);
  };

  const primaryColor = tenant?.primaryColor || "#6d5efc";
  const accentColor = tenant?.accentColor || "#a06bfc";
  const brandName = tenant?.brandName || "Aera";

  if (!open) {
    return (
      <button
        type="button"
        onClick={handleToggleOpen}
        aria-label="Open chat"
        className="flex h-full w-full items-center justify-center rounded-full border border-white/10 text-white shadow-lg transition-transform hover:scale-105"
        style={{ background: `linear-gradient(135deg, ${primaryColor}, ${accentColor})` }}
      >
        {tenant?.logoUrl ? (
          <img src={tenant.logoUrl} alt={brandName} className="h-8 w-8 rounded-full object-cover" />
        ) : (
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
        )}
      </button>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0b0b12] text-white shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {tenant?.logoUrl && (
            <img src={tenant.logoUrl} alt={brandName} className="h-6 w-6 shrink-0 rounded-full object-cover" />
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {brandName}
              {hostUser?.name ? ` · ${hostUser.name}` : ""}
            </p>
            <p className="truncate text-[11px] text-white/50">{PERSONA_META[persona]?.label ?? "Companion"}</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? "Unmute voice replies" : "Mute voice replies"}
            className="grid h-7 w-7 place-items-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          >
            {muted ? (
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                <line x1="23" y1="9" x2="17" y2="15" strokeLinecap="round" />
                <line x1="17" y1="9" x2="23" y2="15" strokeLinecap="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                <path d="M15.5 8.5a5 5 0 0 1 0 7" strokeLinecap="round" />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={handleToggleOpen}
            aria-label="Close chat"
            className="grid h-7 w-7 place-items-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M1 1l12 12M13 1L1 13" />
            </svg>
          </button>
        </div>
      </div>

      {/* Messages */}
      <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {messages.length === 0 && (
          <p className="mt-6 text-center text-xs text-white/40">Say hi to get started.</p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-snug ${
                m.role === "user" ? "text-white" : "bg-white/10 text-white/90"
              }`}
              style={m.role === "user" ? { background: primaryColor } : undefined}
            >
              {m.text}
            </div>
          </div>
        ))}
        {isSending && (
          <div className="flex justify-start">
            <div className="rounded-2xl bg-white/10 px-3 py-2 text-sm text-white/50">…</div>
          </div>
        )}
      </div>

      {/* Input */}
      <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-white/10 px-3 py-2.5">
        {speech.isSupported && (
          <button
            type="button"
            onClick={speech.toggle}
            aria-label={speech.isListening ? "Stop listening" : "Start voice input"}
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-white/70 transition-colors ${
              speech.isListening ? "text-white" : "bg-white/10 hover:bg-white/20"
            }`}
            style={speech.isListening ? { background: primaryColor } : undefined}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
              <path d="M19 11a7 7 0 0 1-14 0" />
              <path d="M12 18v3" />
            </svg>
          </button>
        )}
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type a message..."
          className="flex-1 rounded-full border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-white outline-none placeholder:text-white/30 focus:border-white/25"
        />
        <button
          type="submit"
          disabled={!input.trim() || isSending}
          aria-label="Send"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-white transition-opacity disabled:opacity-30"
          style={{ background: primaryColor }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 2 11 13" />
            <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
          </svg>
        </button>
      </form>
    </div>
  );
}
