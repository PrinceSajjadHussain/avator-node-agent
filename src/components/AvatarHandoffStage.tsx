/**
 * src/components/AvatarHandoffStage.tsx — Visual persona handoff (Feature 14)
 *
 * SCOPE NOTE: "multiple avatars in one scene" doesn't mean two skeletons
 * merged into a single THREE.Scene here — the underlying TalkingHead
 * library (see src/lib/talkingHeadAvatar.ts) owns one scene/renderer per
 * container it's given, and there's no supported way to make it share a
 * scene with a second instance. This achieves the same user-visible
 * result — two avatars, a live handoff between them — by mounting two
 * independent avatar instances in two stacked, absolutely-positioned
 * containers and crossfading opacity between them. The user sees one
 * avatar smoothly replaced by another; underneath, it's two WebGL
 * contexts, not one shared scene graph. Flagging this plainly rather
 * than describing it as literally the same thing.
 *
 * Usage: mount <AvatarHandoffStage> once where the single avatar
 * container used to go. It creates the initial avatar itself, exposes
 * a ref with speak/setEmotion/etc. proxied to whichever avatar is
 * currently "live," and a `handoff(prefs)` method that crossfades to a
 * new avatar built from different SpeechPreferences (e.g. a different
 * persona's preferred appearance/voice). Wire it to the server's
 * `handoff` suggestion (server/personaHandoff.js output on the chat
 * response) by calling `handoff()` when the user accepts the prompt.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createAvatar } from "../lib/avatarEngine";
import type { AvatarHandle } from "../types";
import type { SpeechPreferences } from "../lib/talkingHeadAvatar";

const CROSSFADE_MS = 700;

export interface AvatarHandoffStageHandle extends AvatarHandle {
  /**
   * Crossfades from the current avatar to a newly-built one using
   * `nextPrefs`. Resolves once the new avatar is loaded and fully faded
   * in and the old one has been disposed. Safe to call again before a
   * prior handoff finishes — the older in-flight build is abandoned
   * (its avatar is disposed as soon as it resolves) rather than raced
   * onto the stage.
   */
  handoff: (nextPrefs: SpeechPreferences) => Promise<void>;
  /** True while a handoff crossfade is in progress. */
  isHandingOff: boolean;
}

interface Props {
  getPrefs: () => SpeechPreferences;
  className?: string;
}

export const AvatarHandoffStage = forwardRef<AvatarHandoffStageHandle, Props>(function AvatarHandoffStage(
  { getPrefs, className },
  ref
) {
  const containerARef = useRef<HTMLDivElement | null>(null);
  const containerBRef = useRef<HTMLDivElement | null>(null);
  const avatarARef = useRef<AvatarHandle | null>(null);
  const avatarBRef = useRef<AvatarHandle | null>(null);
  const liveSlotRef = useRef<"A" | "B">("A");
  const handoffTokenRef = useRef(0);

  const [opacityA, setOpacityA] = useState(1);
  const [opacityB, setOpacityB] = useState(0);
  const [isHandingOff, setIsHandingOff] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!containerARef.current) return;
      const avatar = await createAvatar(containerARef.current, getPrefs);
      if (cancelled) {
        avatar.dispose();
        return;
      }
      avatarARef.current = avatar;
    })();
    return () => {
      cancelled = true;
      avatarARef.current?.dispose();
      avatarBRef.current?.dispose();
    };
    // Intentionally only on mount — persona/voice changes to the *live*
    // avatar go through handoff() below, not a remount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handoff(nextPrefs: SpeechPreferences) {
    const incomingContainer = liveSlotRef.current === "A" ? containerBRef.current : containerARef.current;
    if (!incomingContainer) return;

    const token = ++handoffTokenRef.current;
    setIsHandingOff(true);

    const incomingAvatar = await createAvatar(incomingContainer, () => nextPrefs);

    // If another handoff started while this one was loading, this build
    // lost the race — dispose it immediately instead of putting a stale
    // avatar on stage.
    if (token !== handoffTokenRef.current) {
      incomingAvatar.dispose();
      return;
    }

    const outgoingSlot = liveSlotRef.current;
    const outgoingAvatar = outgoingSlot === "A" ? avatarARef.current : avatarBRef.current;

    if (outgoingSlot === "A") {
      avatarBRef.current = incomingAvatar;
    } else {
      avatarARef.current = incomingAvatar;
    }

    // Trigger the CSS opacity crossfade.
    if (outgoingSlot === "A") {
      setOpacityB(1);
      setOpacityA(0);
    } else {
      setOpacityA(1);
      setOpacityB(0);
    }

    await new Promise((resolve) => setTimeout(resolve, CROSSFADE_MS));

    if (token !== handoffTokenRef.current) return; // superseded mid-fade; leave cleanup to the newer call

    outgoingAvatar?.dispose();
    if (outgoingSlot === "A") {
      avatarARef.current = null;
    } else {
      avatarBRef.current = null;
    }
    liveSlotRef.current = outgoingSlot === "A" ? "B" : "A";
    setIsHandingOff(false);
  }

  function live(): AvatarHandle | null {
    return liveSlotRef.current === "A" ? avatarARef.current : avatarBRef.current;
  }

  useImperativeHandle(
    ref,
    () => ({
      get mode() {
        return live()?.mode ?? "procedural";
      },
      setListening: (v) => live()?.setListening(v),
      setThinking: (v) => live()?.setThinking(v),
      setMouthOpen: (v) => live()?.setMouthOpen(v),
      setEmotion: (e, intensity) => live()?.setEmotion(e, intensity),
      setAppearance: (a) => live()?.setAppearance(a),
      startStream: (opts) => {
        const h = live();
        if (!h) throw new Error("No live avatar to start a stream on");
        return h.startStream(opts);
      },
      speak: (text, opts) => live()?.speak(text, opts) ?? Promise.resolve(),
      stopSpeaking: () => live()?.stopSpeaking(),
      duckSpeaking: (factor) => live()?.duckSpeaking(factor),
      restoreSpeaking: () => live()?.restoreSpeaking(),
      resumeAudio: () => live()?.resumeAudio(),
      setGazeTarget: (nx, ny) => live()?.setGazeTarget(nx, ny),
      dispose: () => {
        avatarARef.current?.dispose();
        avatarBRef.current?.dispose();
      },
      handoff,
      isHandingOff,
    }),
    [isHandingOff]
  );

  return (
    <div className={className} style={{ position: "relative", width: "100%", height: "100%" }}>
      <div
        ref={containerARef}
        style={{ position: "absolute", inset: 0, opacity: opacityA, transition: `opacity ${CROSSFADE_MS}ms ease` }}
      />
      <div
        ref={containerBRef}
        style={{ position: "absolute", inset: 0, opacity: opacityB, transition: `opacity ${CROSSFADE_MS}ms ease` }}
      />
    </div>
  );
});
