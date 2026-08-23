/**
 * server/webhookDelivery.js — Retry + dead-letter queue for outbound webhooks
 * (Feature: reliable delivery for lead-capture / plugin / any future webhook
 * consumer)
 *
 * Every outbound webhook this app fires (lead capture, custom plugin
 * webhooks) is best-effort HTTP to someone else's server, which can be
 * slow, flaky, or briefly down. Previously a single failed `fetch()` just
 * silently dropped the payload. This module wraps webhook delivery with:
 *
 *   1. A few retries with exponential backoff + jitter, for transient
 *      failures (network error, timeout, 5xx, 429).
 *   2. A per-tenant dead-letter queue (JSONL on disk) for payloads that
 *      exhaust all retries, so nothing is silently lost — an operator can
 *      inspect or manually replay them later.
 *
 * Deliberately NOT used for the synchronous plugin tool-call path inside a
 * live model turn (see plugins.js) — that path needs a result back before
 * the model can continue, so it keeps its own single fast attempt. This
 * module is for genuinely fire-and-forget notifications like lead capture,
 * where the caller never awaits final delivery.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DLQ_DIR = path.join(__dirname, "data", "webhook-dlq");

const MAX_ATTEMPTS = 4; // 1 initial try + 3 retries
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 15_000;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

function ensureDlqDir() {
  fs.mkdirSync(DLQ_DIR, { recursive: true });
}

function dlqPath(namespace) {
  const safe = (namespace || "default").toString().replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(DLQ_DIR, `${safe}.jsonl`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelay(attempt) {
  // attempt is 1-indexed (first retry = attempt 2). Exponential + up to 30% jitter.
  const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
  return Math.round(base * (0.85 + Math.random() * 0.3));
}

/** Appends a payload that exhausted all retries to the dead-letter queue. */
function appendDeadLetter(namespace, entry) {
  try {
    ensureDlqDir();
    fs.appendFileSync(dlqPath(namespace), JSON.stringify(entry) + "\n");
  } catch (err) {
    console.error("[webhookDelivery] failed to write dead-letter entry:", err?.message || err);
  }
}

/** Reads the most recent dead-lettered deliveries for a namespace (tenant id, "default", etc). */
export function listDeadLetters(namespace, limit = 50) {
  try {
    const file = dlqPath(namespace);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, "utf-8").trim().split("\n").filter(Boolean);
    return lines
      .slice(-limit)
      .reverse()
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** Removes all dead-lettered entries for a namespace (e.g. after manual triage). */
export function clearDeadLetters(namespace) {
  try {
    fs.unlinkSync(dlqPath(namespace));
    return true;
  } catch {
    return false;
  }
}

/**
 * Delivers a webhook with retry + backoff, writing to the dead-letter queue
 * on final failure. Returns a promise that resolves once delivery either
 * succeeds or is exhausted — callers on a hot path should not await this;
 * call with `void deliverWebhook(...)` instead.
 *
 * @param {object} opts
 * @param {string} opts.url - destination webhook URL
 * @param {object} opts.payload - JSON-serializable request body
 * @param {string} [opts.secret] - optional shared secret sent as X-Aera-Secret
 * @param {string} [opts.namespace] - dead-letter queue partition (tenant id, "default", plugin name, ...)
 * @param {string} [opts.kind] - short label for what this webhook is (e.g. "lead", "plugin:my_tool") for logging/DLQ context
 * @param {number} [opts.timeoutMs] - per-attempt timeout
 * @returns {Promise<{ delivered: boolean, attempts: number, status?: number, error?: string }>}
 */
export async function deliverWebhook({ url, payload, secret, namespace = "default", kind = "webhook", timeoutMs = 10_000 }) {
  let lastError = null;
  let lastStatus = undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(secret ? { "X-Aera-Secret": secret } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.ok) {
        return { delivered: true, attempts: attempt, status: res.status };
      }

      lastStatus = res.status;
      lastError = `HTTP ${res.status}`;
      if (!RETRYABLE_STATUS.has(res.status)) {
        // Non-retryable (4xx other than 408/425/429): fail fast, still dead-letter it.
        break;
      }
    } catch (err) {
      lastError = err?.message || String(err);
      // Network errors / timeouts are always worth retrying.
    }

    if (attempt < MAX_ATTEMPTS) {
      console.warn(`[webhookDelivery] ${kind} attempt ${attempt}/${MAX_ATTEMPTS} failed (${lastError}), retrying...`);
      await sleep(backoffDelay(attempt));
    }
  }

  console.error(`[webhookDelivery] ${kind} delivery to ${url} failed after ${MAX_ATTEMPTS} attempts (${lastError}) — writing to dead-letter queue`);
  appendDeadLetter(namespace, {
    url,
    kind,
    payload,
    error: lastError,
    status: lastStatus,
    attempts: MAX_ATTEMPTS,
    failedAt: Date.now(),
  });
  return { delivered: false, attempts: MAX_ATTEMPTS, status: lastStatus, error: lastError };
}
