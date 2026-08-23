/**
 * server/voiceBiometrics.js — Voice Biometrics (Feature 13)
 *
 * IMPORTANT — scope and honesty about what this is:
 * This is a lightweight SPEAKER-SIMILARITY signal, not a secure
 * authentication system. The client computes a coarse spectral fingerprint
 * from a short mic sample (an averaged FFT-bin energy vector via the Web
 * Audio API — see src/hooks/useVoiceBiometrics.ts) and the server compares
 * it to a stored fingerprint with cosine similarity. That's useful for
 * soft personalization/continuity signals ("this sounds like the same
 * person who talked to us yesterday", "the voice just changed mid-session
 * — maybe hand the phone back to the account holder") but it is trivially
 * spoofable (a recording of the enrolled voice would pass) and has no
 * anti-replay, liveness, or channel-normalization protection. NEVER use
 * match/no-match from this module to gate access to sensitive actions,
 * data, or funds — treat it strictly as a UX signal, not a security
 * control. If real authentication is needed, that's a dedicated speaker-
 * verification vendor/model, not this.
 *
 * Architecture
 * ────────────
 * • One fingerprint per deviceId (same identity key as memory.js/
 *   knowledge.js), stored at server/data/voiceprints/<deviceId>.json.
 * • enroll() maintains a running average of the feature vector across
 *   repeated enrollments, so the print gets more representative over time
 *   rather than being overwritten by one noisy sample.
 * • verify() returns a cosine similarity in [-1, 1] (in practice ~[0,1]
 *   for these vectors) plus a boolean using a configurable threshold —
 *   the caller decides what to do with a low-confidence result.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VOICEPRINT_DIR = path.join(__dirname, "data", "voiceprints");

const EXPECTED_DIMS = 32; // must match FFT_BINS in useVoiceBiometrics.ts
const DEFAULT_MATCH_THRESHOLD = 0.85;
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function validateFeatureVector(vector) {
  const errors = [];
  if (!Array.isArray(vector)) return ["vector must be an array of numbers"];
  if (vector.length !== EXPECTED_DIMS) errors.push(`vector must have exactly ${EXPECTED_DIMS} dimensions`);
  if (!vector.every((n) => typeof n === "number" && Number.isFinite(n))) errors.push("vector must contain only finite numbers");
  return errors;
}

function ensureDir() {
  fs.mkdirSync(VOICEPRINT_DIR, { recursive: true });
}

function printPath(deviceId) {
  return path.join(VOICEPRINT_DIR, `${deviceId}.json`);
}

function normalize(vector) {
  const mag = Math.sqrt(vector.reduce((s, v) => s + v * v, 0)) || 1;
  return vector.map((v) => v / mag);
}

function cosineSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // both already unit-normalized, so dot product == cosine similarity
}

export function getVoiceprint(deviceId) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return null;
  try { return JSON.parse(fs.readFileSync(printPath(deviceId), "utf-8")); }
  catch { return null; }
}

export function hasVoiceprint(deviceId) {
  return getVoiceprint(deviceId) !== null;
}

/**
 * Enrolls (or refines) a voiceprint for deviceId. Running-averages the new
 * sample into the existing fingerprint (weighted by sampleCount) so the
 * print stabilizes over multiple enrollments rather than being replaced.
 */
export function enrollVoiceprint(deviceId, vector) {
  ensureDir();
  const clean = normalize(vector);
  const existing = getVoiceprint(deviceId);
  let merged = clean;
  let sampleCount = 1;
  if (existing?.vector?.length === EXPECTED_DIMS) {
    sampleCount = (existing.sampleCount || 1) + 1;
    const w = 1 / sampleCount;
    merged = existing.vector.map((v, i) => v * (1 - w) + clean[i] * w);
    merged = normalize(merged);
  }
  const record = {
    deviceId,
    vector: merged,
    sampleCount,
    enrolledAt: existing?.enrolledAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  fs.writeFileSync(printPath(deviceId), JSON.stringify(record));
  return { deviceId, sampleCount, enrolledAt: record.enrolledAt, updatedAt: record.updatedAt };
}

/**
 * Compares a fresh sample against the stored print for deviceId.
 * Returns { enrolled, similarity, match, threshold }. `enrolled: false`
 * means there's nothing to compare against yet — the caller should treat
 * that as "no signal", not as a mismatch.
 */
export function verifyVoiceprint(deviceId, vector, threshold = DEFAULT_MATCH_THRESHOLD) {
  const existing = getVoiceprint(deviceId);
  if (!existing?.vector) return { enrolled: false, similarity: null, match: false, threshold };
  const clean = normalize(vector);
  const similarity = +cosineSimilarity(existing.vector, clean).toFixed(4);
  return { enrolled: true, similarity, match: similarity >= threshold, threshold };
}

export function deleteVoiceprint(deviceId) {
  const p = printPath(deviceId);
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
}

export const VOICE_FEATURE_DIMS = EXPECTED_DIMS;
export const DEFAULT_VOICE_MATCH_THRESHOLD = DEFAULT_MATCH_THRESHOLD;
