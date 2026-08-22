import { useCallback, useEffect, useRef } from "react";
import type { PersonaId, SttLang } from "../types";

/** Query params the loader (public/embed.js) appends to the /widget iframe src. */
export interface EmbedParams {
  key: string | null;
  persona: PersonaId;
  lang: SttLang;
  hostOrigin: string | null;
}

const VALID_PERSONAS: PersonaId[] = ["companion", "tutor", "interviewer", "urdu-teacher"];
const VALID_LANGS: SttLang[] = ["en-US", "ur-PK", "hi-IN", "ar-SA", "es-ES"];

export function parseEmbedParams(): EmbedParams {
  const params = new URLSearchParams(window.location.search);
  const persona = params.get("persona") || "companion";
  const lang = params.get("lang") || "en-US";
  return {
    key: params.get("key"),
    persona: (VALID_PERSONAS as string[]).includes(persona) ? (persona as PersonaId) : "companion",
    lang: (VALID_LANGS as string[]).includes(lang) ? (lang as SttLang) : "en-US",
    hostOrigin: params.get("origin"),
  };
}

export interface HostUser {
  id?: string;
  name?: string;
  [key: string]: unknown;
}

/** Commands the host page can send down into the widget via window.AERA.*. */
export interface EmbedCommandHandlers {
  onOpen?: () => void;
  onClose?: () => void;
  onSendMessage?: (text: string) => void;
  onSetPersona?: (persona: PersonaId) => void;
  onSetUser?: (user: HostUser) => void;
}

interface HostMessage {
  source?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

/**
 * Wires the widget page into the postMessage protocol expected by
 * public/embed.js: announces readiness, reports size changes so the host
 * can resize the iframe, forwards internal events out to the host page,
 * and dispatches host commands (open/close/sendMessage/etc.) back into React.
 *
 * Trusts messages from `hostOrigin` (passed by the loader as a query param)
 * when present; falls back to accepting any origin only because the loader
 * itself controls which sites can embed the widget in the first place.
 */
export function useEmbedBridge(hostOrigin: string | null, handlers: EmbedCommandHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const targetOrigin = hostOrigin || "*";

  const post = useCallback(
    (type: string, payload: Record<string, unknown> = {}) => {
      if (window.parent === window) return; // not embedded, nothing to talk to
      window.parent.postMessage({ source: "aera-widget", type, payload }, targetOrigin);
    },
    [targetOrigin]
  );

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (hostOrigin && e.origin !== hostOrigin) return;
      const data = e.data as HostMessage;
      if (!data || data.source !== "aera-host") return;
      const h = handlersRef.current;
      const payload = data.payload || {};
      switch (data.type) {
        case "open":
          h.onOpen?.();
          break;
        case "close":
          h.onClose?.();
          break;
        case "sendMessage":
          if (typeof payload.text === "string") h.onSendMessage?.(payload.text);
          break;
        case "setPersona":
          if (typeof payload.persona === "string") h.onSetPersona?.(payload.persona as PersonaId);
          break;
        case "setUser":
          h.onSetUser?.((payload.user as HostUser) || {});
          break;
        default:
          break;
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [hostOrigin]);

  const sendReady = useCallback(() => post("ready"), [post]);
  const sendResize = useCallback((width: number, height: number) => post("resize", { width, height }), [post]);
  const sendEvent = useCallback(
    (name: string, detail?: Record<string, unknown>) => post("event", { name, detail }),
    [post]
  );

  return { sendReady, sendResize, sendEvent };
}
