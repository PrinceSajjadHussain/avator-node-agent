import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANALYTICS_DIR = path.join(__dirname, "data", "analytics");
const RETENTION_DAYS = 90;

function ensureDir() {
  fs.mkdirSync(ANALYTICS_DIR, { recursive: true });
}

function dayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10); // YYYY-MM-DD
}

/**
 * Best-effort region tag from the browser's Accept-Language header — e.g.
 * "en-US,en;q=0.9" -> "US", "fr-FR,fr;q=0.8" -> "FR". No IP geolocation
 * service involved (keeps this dependency-free and works offline), so it
 * reflects the user's locale setting rather than their physical location,
 * but it's enough to see which parts of the world are actually using the
 * product once this ships beyond one dev machine.
 */
export function regionFromAcceptLanguage(header) {
  if (!header || typeof header !== "string") return "unknown";
  const first = header.split(",")[0]?.trim();
  if (!first) return "unknown";
  const tag = first.split(";")[0]; // strip q=0.9 weighting
  const parts = tag.split("-");
  if (parts.length > 1 && parts[1].length === 2) return parts[1].toUpperCase();
  return tag.toUpperCase(); // language-only tag like "en" — no region on it
}

function filePath(day) {
  return path.join(ANALYTICS_DIR, `${day}.jsonl`);
}

/**
 * Record one chat turn. Append-only JSONL, one file per UTC day, so writes
 * are cheap (no read-modify-write) and old days can be pruned by filename.
 */
export function logTurn({
  sessionId,
  deviceId,
  channel, // "sse" | "ws" | "embed"
  responseTimeMs,
  grounded, // whether RAG context was used
  error, // boolean
  messageLength,
  flagged, // boolean — moderation flagged this turn
  flaggedCategories, // string[]
  piiFound, // string[] — PII categories redacted from this turn
  vertical, // string — vertical mode id active for this turn, e.g. "support", "healthcare"
  tenantId, // string — tenant id for this turn, when running multi-tenant (see tenants.js)
  region, // string — best-effort locale region tag, e.g. "US", "FR" (see regionFromAcceptLanguage)
} = {}) {
  try {
    ensureDir();
    const ts = Date.now();
    const row = {
      ts,
      sessionId: sessionId || null,
      deviceId: deviceId || null,
      channel: channel || "unknown",
      responseTimeMs: typeof responseTimeMs === "number" ? Math.round(responseTimeMs) : null,
      grounded: !!grounded,
      error: !!error,
      messageLength: typeof messageLength === "number" ? messageLength : null,
      flagged: !!flagged,
      flaggedCategories: Array.isArray(flaggedCategories) ? flaggedCategories : [],
      piiFound: Array.isArray(piiFound) ? piiFound : [],
      vertical: vertical || "none",
      tenantId: tenantId || null,
      region: region || "unknown",
    };
    fs.appendFileSync(filePath(dayKey(ts)), JSON.stringify(row) + "\n");
  } catch {
    // Analytics must never break the chat path.
  }
}

function readDay(day) {
  try {
    const raw = fs.readFileSync(filePath(day), "utf-8");
    return raw
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function listDays() {
  ensureDir();
  try {
    return fs
      .readdirSync(ANALYTICS_DIR)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.replace(/\.jsonl$/, ""))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Aggregate the last `days` days into a dashboard-ready summary:
 * daily volume, average response time, error rate, grounded (RAG) rate,
 * and distinct session/device counts.
 */
export function getSummary({ days = 14, tenantId } = {}) {
  const allDays = listDays();
  const cutoff = allDays.slice(-days);

  const byDay = [];
  const sessionSet = new Set();
  const deviceSet = new Set();
  let totalTurns = 0;
  let totalErrors = 0;
  let totalGrounded = 0;
  let totalFlagged = 0;
  let totalResponseTime = 0;
  let responseTimeCount = 0;
  const flaggedCategoryCounts = {};
  const byVertical = {};
  const byRegion = {};
  const byChannel = {};

  for (const day of cutoff) {
    const rows = readDay(day).filter((r) => !tenantId || r.tenantId === tenantId);
    let dayErrors = 0;
    let dayGrounded = 0;
    let dayFlagged = 0;
    let dayResponseSum = 0;
    let dayResponseCount = 0;

    for (const row of rows) {
      totalTurns += 1;
      if (row.sessionId) sessionSet.add(row.sessionId);
      if (row.deviceId) deviceSet.add(row.deviceId);
      if (row.error) {
        totalErrors += 1;
        dayErrors += 1;
      }
      if (row.grounded) {
        totalGrounded += 1;
        dayGrounded += 1;
      }
      if (row.flagged) {
        totalFlagged += 1;
        dayFlagged += 1;
        for (const cat of row.flaggedCategories || []) {
          flaggedCategoryCounts[cat] = (flaggedCategoryCounts[cat] || 0) + 1;
        }
      }
      if (typeof row.responseTimeMs === "number") {
        totalResponseTime += row.responseTimeMs;
        responseTimeCount += 1;
        dayResponseSum += row.responseTimeMs;
        dayResponseCount += 1;
      }
      const v = row.vertical || "none";
      byVertical[v] = (byVertical[v] || 0) + 1;
      const r = row.region || "unknown";
      byRegion[r] = (byRegion[r] || 0) + 1;
      const c = row.channel || "unknown";
      byChannel[c] = (byChannel[c] || 0) + 1;
    }

    byDay.push({
      day,
      turns: rows.length,
      errors: dayErrors,
      grounded: dayGrounded,
      flagged: dayFlagged,
      avgResponseTimeMs: dayResponseCount ? Math.round(dayResponseSum / dayResponseCount) : null,
    });
  }

  return {
    rangeDays: cutoff.length,
    totalTurns,
    totalSessions: sessionSet.size,
    totalDevices: deviceSet.size,
    errorRate: totalTurns ? +(totalErrors / totalTurns).toFixed(4) : 0,
    groundedRate: totalTurns ? +(totalGrounded / totalTurns).toFixed(4) : 0,
    flaggedRate: totalTurns ? +(totalFlagged / totalTurns).toFixed(4) : 0,
    flaggedCategoryCounts,
    avgResponseTimeMs: responseTimeCount ? Math.round(totalResponseTime / responseTimeCount) : null,
    byDay,
    byVertical,
    byRegion,
    byChannel,
  };
}

/** Delete day-files older than RETENTION_DAYS. Call once on startup. */
export function pruneOldAnalytics() {
  ensureDir();
  const cutoffDay = dayKey(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  for (const day of listDays()) {
    if (day < cutoffDay) {
      try {
        fs.unlinkSync(filePath(day));
      } catch {
        // ignore
      }
    }
  }
}