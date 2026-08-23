/**
 * server/transcriptExport.js — Signed, compliance-grade transcript export (Feature 9)
 *
 * The client already builds Markdown/PDF transcripts (src/lib/exportTranscript.ts),
 * but that export is entirely client-side: a user (or anyone with dev tools) can
 * edit the in-browser history before it's rendered, so the file has no evidentiary
 * value for a compliance/legal/support-dispute use case ("prove what the bot said").
 *
 * This module adds the missing server-side half:
 *   1. buildExportBundle() — takes the turn history the client is holding and
 *      produces a canonical bundle (stable key order) so the same content always
 *      hashes/signs identically.
 *   2. signBundle() — HMAC-SHA256 over the canonical bundle using a server-only
 *      secret (AERA_EXPORT_SIGNING_SECRET). The client never sees the secret, so
 *      it cannot forge a signature — only the server that logged the conversation
 *      can produce a valid one.
 *   3. verifyBundle() — recomputes the signature and does a constant-time compare,
 *      so a support/legal reviewer (or an automated check) can confirm a bundle is
 *      exactly what this server exported and hasn't been edited since.
 *   4. appendAuditLog() / listAuditLog() — an append-only per-tenant record of
 *      every export (who/when/session/exportId), independent of the bundle itself,
 *      so "was this conversation ever exported, and by whom" has an answer even
 *      if the exported file is later lost.
 *
 * This deliberately does NOT do PKI/certificate-based signing (a proper
 * compliance pipeline might want that) — HMAC with a securely-stored server
 * secret is the right amount of rigor for "prove this came from our server and
 * wasn't tampered with," without the operational overhead of key management.
 * Swapping in asymmetric signing later only touches signBundle()/verifyBundle().
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_DIR = path.join(__dirname, "data", "audit-log");
const TENANT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function ensureDir() {
  fs.mkdirSync(AUDIT_DIR, { recursive: true });
}

function auditPath(tenantId) {
  const safe = tenantId && TENANT_ID_RE.test(tenantId) ? tenantId : "_global";
  return path.join(AUDIT_DIR, `${safe}.jsonl`);
}

/**
 * Signing secret. Falls back to a process-lifetime random secret with a loud
 * warning if AERA_EXPORT_SIGNING_SECRET isn't set — signatures still verify
 * correctly within a single running server, but won't survive a restart or
 * work across a multi-instance deployment. Set the env var for real use.
 */
let fallbackSecret = null;
function getSigningSecret() {
  const fromEnv = process.env.AERA_EXPORT_SIGNING_SECRET;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  if (!fallbackSecret) {
    fallbackSecret = crypto.randomBytes(32).toString("hex");
    console.warn(
      "[TranscriptExport] AERA_EXPORT_SIGNING_SECRET not set — using an ephemeral " +
        "in-memory secret. Signed exports will fail verification after a restart " +
        "or on any other instance. Set AERA_EXPORT_SIGNING_SECRET before relying " +
        "on this for real compliance exports."
    );
  }
  return fallbackSecret;
}

/** Deterministic stringify: object keys sorted recursively so the same
 *  logical content always produces the same bytes to sign/hash. */
function canonicalStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Builds the canonical, signable bundle from a chat history. Strips any
 * fields the caller shouldn't be able to inject (only role/text/ts survive
 * per turn), so a client can't smuggle an arbitrary field into what gets
 * signed as "the transcript."
 */
export function buildExportBundle({ tenantId, sessionId, deviceId, persona, history, exportedBy }) {
  const cleanTurns = Array.isArray(history)
    ? history
        .filter((t) => t && (t.role === "user" || t.role === "model") && typeof t.text === "string")
        .map((t) => ({
          role: t.role,
          text: t.text,
          ts: Number.isFinite(t.ts) ? t.ts : null,
        }))
    : [];

  const bundle = {
    exportId: crypto.randomUUID(),
    exportedAt: new Date().toISOString(),
    exportedBy: typeof exportedBy === "string" && exportedBy ? exportedBy.slice(0, 200) : "unknown",
    tenantId: tenantId || null,
    sessionId: typeof sessionId === "string" ? sessionId.slice(0, 200) : null,
    deviceId: typeof deviceId === "string" ? deviceId.slice(0, 200) : null,
    persona: typeof persona === "string" ? persona.slice(0, 200) : null,
    turnCount: cleanTurns.length,
    turns: cleanTurns,
  };
  return bundle;
}

/** Signs a bundle built by buildExportBundle(). Returns the bundle plus a
 *  `signature` block — this combined object is what should be delivered. */
export function signBundle(bundle) {
  const secret = getSigningSecret();
  const canonical = canonicalStringify(bundle);
  const signature = crypto.createHmac("sha256", secret).update(canonical).digest("hex");
  const contentHash = crypto.createHash("sha256").update(canonical).digest("hex");
  return {
    ...bundle,
    signature: {
      algorithm: "HMAC-SHA256",
      contentHash,
      value: signature,
      signedAt: new Date().toISOString(),
    },
  };
}

/**
 * Verifies a signed bundle (as produced by signBundle). Returns
 * { valid: boolean, reason?: string }. Re-derives the canonical form from
 * the bundle's own fields (excluding the signature block itself), so any
 * edit to turns/metadata after export is detected.
 */
export function verifyBundle(signedBundle) {
  if (!signedBundle || typeof signedBundle !== "object" || !signedBundle.signature) {
    return { valid: false, reason: "missing signature block" };
  }
  const { signature, ...bundle } = signedBundle;
  if (signature.algorithm !== "HMAC-SHA256" || typeof signature.value !== "string") {
    return { valid: false, reason: "unsupported or malformed signature" };
  }
  const secret = getSigningSecret();
  const canonical = canonicalStringify(bundle);
  const expected = crypto.createHmac("sha256", secret).update(canonical).digest("hex");

  const expectedBuf = Buffer.from(expected, "hex");
  const actualBuf = Buffer.from(signature.value, "hex");
  const valid =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

  return valid ? { valid: true } : { valid: false, reason: "signature mismatch (content altered or wrong secret)" };
}

/** Appends one line to the tenant's append-only export audit log. Fails
 *  open (logs a warning, doesn't throw) — an audit-log write hiccup must
 *  never block delivering the export itself. */
export function appendAuditLog({ tenantId, exportId, sessionId, deviceId, exportedBy, turnCount }) {
  try {
    ensureDir();
    const entry = {
      exportId,
      sessionId: sessionId || null,
      deviceId: deviceId || null,
      exportedBy: exportedBy || "unknown",
      turnCount: Number.isFinite(turnCount) ? turnCount : null,
      loggedAt: new Date().toISOString(),
    };
    fs.appendFileSync(auditPath(tenantId), JSON.stringify(entry) + "\n", "utf-8");
    return entry;
  } catch (err) {
    console.warn("[TranscriptExport] failed to write audit log entry:", err.message);
    return null;
  }
}

/** Lists the most recent audit-log entries for a tenant (newest first). */
export function listAuditLog(tenantId, limit = 200) {
  try {
    const raw = fs.readFileSync(auditPath(tenantId), "utf-8");
    const lines = raw.split("\n").filter(Boolean);
    const entries = lines.map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    }).filter(Boolean);
    return entries.slice(-limit).reverse();
  } catch {
    return [];
  }
}
