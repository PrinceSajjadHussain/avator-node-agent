/**
 * server/security.js — Production hardening: CORS, rate limiting, usage metering (Feature 15)
 *
 * Three things a paying client (or Aera's own operator) needs that the
 * rest of the codebase didn't have yet:
 *
 * 1. CORS allowlist — the embed widget is meant to run on a client's
 *    domain, but with no CORS policy at all, ANY site can call the API
 *    from a browser. corsMiddleware() restricts browser-origin requests
 *    to an explicit allowlist (global + per-tenant), while leaving
 *    server-to-server calls (no Origin header) untouched.
 *
 * 2. Rate limiting — a single abusive or runaway client (or an infinite
 *    retry loop in someone's embed integration) can currently exhaust
 *    the Gemini quota for every tenant. rateLimit() is a small in-memory
 *    token-bucket keyed by IP+tenant, good enough for a single-process
 *    deployment; swap the store for Redis if you ever run multiple
 *    instances behind a load balancer.
 *
 * 3. Usage metering — recordUsage() appends a lightweight per-tenant
 *    counter (turns, tokens-ish, TTS calls) to server/data/usage/. This
 *    is deliberately NOT a billing engine — it's the minimal ledger a
 *    billing engine (Stripe metered usage, etc.) would read from, so
 *    "how much did tenant X use this month" has an answer on day one.
 *
 * All three are additive and fail open: if something goes wrong reading
 * a tenant or the usage store, requests are allowed through rather than
 * the whole API going down over a metering bug. Security-by-default
 * where it matters (rate limit, CORS) — but never let telemetry take
 * the product down.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USAGE_DIR = path.join(__dirname, "data", "usage");

// ─── CORS ───────────────────────────────────────────────────────────────

/**
 * Global allowlist from AERA_ALLOWED_ORIGINS (comma-separated). "*" keeps
 * today's open behavior for anyone who hasn't configured it yet — set this
 * before going live with real client traffic.
 */
function globalAllowedOrigins() {
  const raw = (process.env.AERA_ALLOWED_ORIGINS || "*").trim();
  if (raw === "*") return null; // null = allow-all (dev default)
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * getTenantOrigins: optional (origin: string) => string[] | null lookup,
 * injected from index.js so this module doesn't need to import tenants.js
 * directly (keeps it usable standalone/tested in isolation).
 */
export function corsMiddleware(getTenantOrigins) {
  const globalList = globalAllowedOrigins();
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (!origin) return next(); // non-browser / same-origin / server-to-server

    let allowed = globalList === null; // true if wildcard mode
    if (!allowed && globalList && globalList.includes(origin)) allowed = true;
    if (!allowed && typeof getTenantOrigins === "function") {
      try {
        const tenantList = getTenantOrigins(req);
        if (Array.isArray(tenantList) && tenantList.includes(origin)) allowed = true;
      } catch {
        // fail open on lookup errors — don't let a broken tenant record 500 every request
      }
    }

    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Embed-Key,Accept-Language");
      res.setHeader("Access-Control-Allow-Credentials", "false");
    }

    if (req.method === "OPTIONS") {
      res.status(allowed ? 204 : 403).end();
      return;
    }
    if (!allowed) {
      res.status(403).json({ error: "origin_not_allowed", code: "origin_not_allowed", origin });
      return;
    }
    next();
  };
}

// ─── Rate limiting ──────────────────────────────────────────────────────

/**
 * Fixed-window counter per key. Good enough for a single Node process;
 * resets naturally every windowMs. Not persisted across restarts —
 * that's fine, a restart is a reasonable place for limits to reset.
 */
const buckets = new Map();

export function rateLimit({ windowMs = 60_000, max = 60, keyFn } = {}) {
  return (req, res, next) => {
    let key;
    try {
      key = (keyFn ? keyFn(req) : req.ip) || req.ip || "unknown";
    } catch {
      key = req.ip || "unknown";
    }
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { windowStart: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    if (bucket.count > max) {
      const retryAfterSec = Math.ceil((bucket.windowStart + windowMs - now) / 1000);
      res.setHeader("Retry-After", String(Math.max(1, retryAfterSec)));
      res.status(429).json({ error: "rate_limited", code: "rate_limited", retryAfterSec });
      return;
    }
    next();
  };
}

// Periodically drop stale buckets so long-running processes don't leak memory.
setInterval(() => {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [key, bucket] of buckets) {
    if (bucket.windowStart < cutoff) buckets.delete(key);
  }
}, 5 * 60_000).unref?.();

// ─── Usage metering ─────────────────────────────────────────────────────

function ensureUsageDir() {
  fs.mkdirSync(USAGE_DIR, { recursive: true });
}

function usagePath(tenantId, yyyymm) {
  return path.join(USAGE_DIR, `${tenantId || "default"}-${yyyymm}.json`);
}

function currentMonthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Record one metered event for a tenant. kind is a free-form label
 * ("chat_turn", "tts_call", "vision_call") so different call sites can
 * each bump their own counter without coordinating a shared enum.
 */
export function recordUsage(tenantId, kind, amount = 1) {
  try {
    ensureUsageDir();
    const monthKey = currentMonthKey();
    const file = usagePath(tenantId, monthKey);
    let record = { tenantId: tenantId || "default", month: monthKey, counts: {} };
    if (fs.existsSync(file)) {
      try { record = JSON.parse(fs.readFileSync(file, "utf-8")); } catch { /* fall through with fresh record */ }
    }
    record.counts[kind] = (record.counts[kind] || 0) + amount;
    record.updatedAt = Date.now();
    fs.writeFileSync(file, JSON.stringify(record, null, 2));
  } catch (err) {
    console.warn("[security] recordUsage failed (non-fatal):", err?.message || err);
  }
}

/** Read a tenant's usage for the current month (or a specific yyyymm). */
export function getUsage(tenantId, yyyymm) {
  try {
    const monthKey = yyyymm || currentMonthKey();
    const file = usagePath(tenantId, monthKey);
    if (!fs.existsSync(file)) return { tenantId: tenantId || "default", month: monthKey, counts: {} };
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return { tenantId: tenantId || "default", month: yyyymm || currentMonthKey(), counts: {} };
  }
}

// ─── API key auth (Feature 17) ─────────────────────────────────────────────
// Gates direct (non-embed) API access — e.g. someone calling /api/chat from
// a server-side integration rather than through the embed widget/tenant
// flow. Separate from embed keys (which identify a *website*) and admin
// tokens (which identify an *operator*): an API key identifies a *caller*
// allowed to use the chat API programmatically.
//
// Config: AERA_API_KEYS="key1,key2,..." — comma-separated. Unset/empty
// means "no key required" (today's fully-open behavior), so existing
// single-user local setups keep working with zero configuration.
function configuredApiKeys() {
  const raw = (process.env.AERA_API_KEYS || "").trim();
  if (!raw) return null; // null = auth disabled (dev default)
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}

/**
 * Express middleware: requires a valid X-API-Key header (or ?apiKey=) IF
 * AERA_API_KEYS is configured. Requests carrying a valid embed key or a
 * valid tenant admin token are still allowed through even without an API
 * key, since those already prove the caller is a known, registered client
 * — this only closes the gap for direct/anonymous callers.
 */
export function requireApiKey({ isExemptFn } = {}) {
  const keys = configuredApiKeys();
  return (req, res, next) => {
    if (!keys) return next(); // auth not configured — open, as before
    try {
      if (typeof isExemptFn === "function" && isExemptFn(req)) return next();
    } catch {
      // fall through to the key check if the exemption check itself errors
    }
    const provided = req.headers["x-api-key"] || req.query?.apiKey;
    if (provided && keys.has(String(provided))) return next();
    res.status(401).json({ error: "missing_or_invalid_api_key", code: "missing_or_invalid_api_key" });
  };
}
