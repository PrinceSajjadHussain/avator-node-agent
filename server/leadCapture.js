/**
 * server/leadCapture.js — Webhook-based lead capture / CRM export (Feature 19)
 *
 * Many buyers of a chat-avatar product aren't buying "a chatbot" — they're
 * buying a way to turn website visitors into leads in their existing CRM
 * (HubSpot, Salesforce, a Zapier/Make webhook, their own backend). This
 * module gives every tenant (or the global deployment, if unset) an
 * optional webhook that fires with a structured lead payload whenever a
 * conversation looks lead-worthy, so "wire it into our CRM" is a URL to
 * paste in, not a custom integration project.
 *
 * Design
 * ──────
 * • Per-tenant config (webhookUrl + optional secret + minTurns threshold),
 *   persisted the same way tenants.js/plugins.js persist their records —
 *   plain JSON files under server/data/leads-config/.
 * • sendLeadWebhook() is fire-and-forget from the caller's perspective
 *   (same pattern as the plugin webhook call) — a slow/broken CRM webhook
 *   must never delay or break the chat response that triggered it.
 * • Deliberately reuses the same lightweight "long-term memory facts"
 *   already extracted by memory.js as the lead's "notes" — no new LLM
 *   call, no added latency/cost, since that summarization already exists
 *   and already runs periodically per session.
 * • Global fallback via LEAD_WEBHOOK_URL / LEAD_WEBHOOK_SECRET env vars
 *   for single-tenant deployments that don't use the tenants system at all.
 *
 * What this does NOT do
 * ───────────────────────
 * It does not decide whether a conversation legitimately signals a
 * "lead" — that judgment is deliberately simple (turn count threshold +
 * an explicit trigger call) rather than a model classification, so
 * behavior is predictable and doesn't add a hidden extra Gemini call.
 * A more sophisticated intent-classifier trigger is a natural follow-up
 * once there's real usage data to tune it against.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deliverWebhook } from "./webhookDelivery.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.join(__dirname, "data", "leads-config");
const LEAD_LOG_DIR = path.join(__dirname, "data", "leads");

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const WEBHOOK_URL_RE = /^https?:\/\/.+/i;

function ensureDirs() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.mkdirSync(LEAD_LOG_DIR, { recursive: true });
}

function configPath(tenantId) {
  return path.join(CONFIG_DIR, `${tenantId || "default"}.json`);
}

/** Validate a lead-capture config spec before saving. */
export function validateLeadConfig(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object") return ["spec must be an object"];
  if (spec.webhookUrl !== undefined && spec.webhookUrl !== "" && !WEBHOOK_URL_RE.test(spec.webhookUrl)) {
    errors.push("webhookUrl must be a valid http(s) URL");
  }
  if (spec.minTurns !== undefined && (typeof spec.minTurns !== "number" || spec.minTurns < 1)) {
    errors.push("minTurns must be a positive number");
  }
  return errors;
}

/** Get lead-capture config for a tenant (or the global default). */
export function getLeadConfig(tenantId) {
  ensureDirs();
  try {
    return JSON.parse(fs.readFileSync(configPath(tenantId), "utf-8"));
  } catch {
    // Fall back to env-configured global webhook for single-tenant setups.
    const envUrl = (process.env.LEAD_WEBHOOK_URL || "").trim();
    return envUrl
      ? { tenantId: tenantId || "default", webhookUrl: envUrl, webhookSecret: process.env.LEAD_WEBHOOK_SECRET || "", minTurns: 2, enabled: true }
      : { tenantId: tenantId || "default", webhookUrl: "", webhookSecret: "", minTurns: 2, enabled: false };
  }
}

/** Save/update lead-capture config for a tenant. */
export function saveLeadConfig(tenantId, spec) {
  ensureDirs();
  const id = tenantId && ID_RE.test(tenantId) ? tenantId : "default";
  const existing = getLeadConfig(id);
  const record = {
    tenantId: id,
    webhookUrl: spec.webhookUrl !== undefined ? String(spec.webhookUrl).trim() : existing.webhookUrl,
    webhookSecret: spec.webhookSecret !== undefined ? String(spec.webhookSecret).trim() : existing.webhookSecret,
    minTurns: typeof spec.minTurns === "number" ? spec.minTurns : (existing.minTurns || 2),
    enabled: spec.enabled !== undefined ? Boolean(spec.enabled) : (existing.enabled ?? true),
    updatedAt: Date.now(),
  };
  fs.writeFileSync(configPath(id), JSON.stringify(record, null, 2));
  return record;
}

/** Local record of leads sent, so the admin dashboard can show a count even
 *  without querying the receiving CRM (fire-and-forget webhooks give no
 *  guaranteed delivery confirmation from the caller's perspective). */
function appendLeadLog(tenantId, payload, delivered) {
  try {
    ensureDirs();
    const file = path.join(LEAD_LOG_DIR, `${tenantId || "default"}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({ ...payload, delivered, loggedAt: Date.now() }) + "\n");
  } catch (err) {
    console.warn("[leadCapture] appendLeadLog failed (non-fatal):", err?.message || err);
  }
}

/**
 * Fire-and-forget: send a structured lead payload to the tenant's
 * configured webhook, if any. Never throws, never awaited by callers on
 * the hot chat-response path — call with `void sendLeadWebhook(...)`.
 */
export async function sendLeadWebhook({ tenantId, sessionId, deviceId, vertical, persona, turnCount, facts, lastMessage }) {
  const config = getLeadConfig(tenantId);
  const payload = {
    source: "aera",
    tenantId: tenantId || "default",
    sessionId,
    deviceId,
    vertical: vertical || null,
    persona: persona || null,
    turnCount: turnCount || 0,
    notes: Array.isArray(facts) ? facts : [],
    lastMessage: typeof lastMessage === "string" ? lastMessage.slice(0, 500) : null,
    capturedAt: new Date().toISOString(),
  };

  if (!config.enabled || !config.webhookUrl) {
    return { sent: false, reason: "not_configured" };
  }
  if ((turnCount || 0) < (config.minTurns || 2)) {
    return { sent: false, reason: "below_min_turns" };
  }

  try {
    const result = await deliverWebhook({
      url: config.webhookUrl,
      payload,
      secret: config.webhookSecret,
      namespace: tenantId || "default",
      kind: "lead",
    });
    appendLeadLog(tenantId, payload, result.delivered);
    return { sent: result.delivered, status: result.status, attempts: result.attempts, reason: result.delivered ? undefined : "webhook_error", message: result.error };
  } catch (err) {
    appendLeadLog(tenantId, payload, false);
    return { sent: false, reason: "webhook_error", message: err?.message || String(err) };
  }
}

/** Recent leads logged for a tenant (for an admin/leads panel). */
export function listRecentLeads(tenantId, limit = 50) {
  try {
    ensureDirs();
    const file = path.join(LEAD_LOG_DIR, `${tenantId || "default"}.jsonl`);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, "utf-8").trim().split("\n").filter(Boolean);
    return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}
