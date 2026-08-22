/**
 * Shared audio capture node that taps into the avatar's TTS audio output.
 * Any audio played through the shared AudioContext can be recorded.
 */
let sharedCtx: AudioContext | null = null;
let destination: MediaStreamAudioDestinationNode | null = null;
let tapSource: MediaStreamAudioSourceNode | null = null;

export function getCaptureStream(): MediaStream | null {
  return destination?.stream ?? null;
}

/**
 * Route a MediaStream (from TTS playback) into the capture graph.
 * Call with null to disconnect.
 */
export function tapStream(stream: MediaStream | null) {
  if (tapSource) {
    try { tapSource.disconnect(); } catch { /* */ }
    tapSource = null;
  }
  if (!stream || !destination) return;
  try {
    const ctx = ensureContext();
    tapSource = ctx.createMediaStreamSource(stream);
    tapSource.connect(destination);
  } catch {
    /* mic or capture not available */
  }
}

/** Expose the shared AudioContext so TTS playback can route through it. */
export function ensureContext(): AudioContext {
  if (sharedCtx && sharedCtx.state !== "closed") return sharedCtx;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  sharedCtx = new AudioCtx();
  destination = sharedCtx.createMediaStreamDestination();
  return sharedCtx;
}

export function getDestination(): MediaStreamAudioDestinationNode | null {
  ensureContext();
  return destination;
}
