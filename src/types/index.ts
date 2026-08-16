/** Discriminated union for the widget/avatar's current interaction state. */
export type WidgetState =
  | { kind: "idle" }
  | { kind: "listening" }
  | { kind: "thinking" }
  | { kind: "speaking" }
  | { kind: "error"; message: string };

export type WidgetStateKind = WidgetState["kind"];

export const STATE_META: Record<WidgetStateKind, { icon: string; label: string }> = {
  idle: { icon: "◎", label: "IDLE" },
  listening: { icon: "◐", label: "LISTENING" },
  thinking: { icon: "◑", label: "THINKING" },
  speaking: { icon: "●", label: "SPEAKING" },
  error: { icon: "◆", label: "ERROR" },
};

export type SttLang = "en-US" | "ur-PK";

export interface ChatTurn {
  role: "user" | "agent";
  text: string;
  ts: number;
}

export type AvatarMode = "real" | "procedural";

export interface AvatarHandle {
  mode: AvatarMode;
  setListening: (v: boolean) => void;
  setThinking: (v: boolean) => void;
  setMouthOpen: (v: number) => void;
  speak: (text: string, opts?: { rate?: number; lang?: SttLang }) => Promise<void>;
  stopSpeaking: () => void;
  resumeAudio: () => void;
  dispose: () => void;
}

export interface AvatarSettings {
  voiceURI: string | null;
  rate: number;
  reducedMotion: boolean;
}
