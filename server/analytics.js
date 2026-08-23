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
  persona, // string — resolved persona id for this turn (custom personaId, or built-in persona key), for A/B comparisons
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
      persona: persona || "default",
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
  // Per-persona raw rows (kept in-memory only for this summary call) so
  // comparePersonas() below can run real significance tests on them —
  // not just report side-by-side rates that might differ by chance.
  const personaRows = {};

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

      const p = row.persona || "default";
      if (!personaRows[p]) personaRows[p] = [];
      personaRows[p].push(row);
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
    byPersona: summarizePersonas(personaRows),
  };
}

/** Per-persona rates (turns, error/grounded/flagged rate, avg response time),
 *  used both for display and as the input to comparePersonas() below. */
function summarizePersonas(personaRows) {
  const summary = {};
  for (const [persona, rows] of Object.entries(personaRows)) {
    const n = rows.length;
    const errors = rows.filter((r) => r.error).length;
    const grounded = rows.filter((r) => r.grounded).length;
    const flagged = rows.filter((r) => r.flagged).length;
    const responseTimes = rows.map((r) => r.responseTimeMs).filter((v) => typeof v === "number");
    summary[persona] = {
      turns: n,
      errorRate: n ? +(errors / n).toFixed(4) : 0,
      groundedRate: n ? +(grounded / n).toFixed(4) : 0,
      flaggedRate: n ? +(flagged / n).toFixed(4) : 0,
      avgResponseTimeMs: responseTimes.length
        ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
        : null,
    };
  }
  return summary;
}

/**
 * Standard normal CDF via the Abramowitz-Stegun erf approximation (good to
 * ~1e-7), used to turn a z-score into a two-sided p-value without pulling
 * in a stats dependency for what's fundamentally one small closed-form
 * calculation.
 */
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-z * z);
  const erf = z >= 0 ? y : -y;
  return 0.5 * (1 + erf);
}

function twoSidedPFromZ(z) {
  return +(2 * (1 - normalCdf(Math.abs(z)))).toFixed(4);
}

/**
 * Two-proportion z-test (pooled variance) — is the difference in a rate
 * (error rate, grounded rate, flag rate...) between two personas likely
 * real, or plausibly just noise from a small sample? Returns null when
 * either sample is too small (<20 turns) for the test to mean anything.
 */
function twoProportionZTest(count1, n1, count2, n2) {
  if (n1 < 20 || n2 < 20) return null;
  const p1 = count1 / n1;
  const p2 = count2 / n2;
  const pooled = (count1 + count2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (se === 0) return { z: 0, pValue: 1, significant: false, rate1: p1, rate2: p2, diff: p1 - p2 };
  const z = (p1 - p2) / se;
  const pValue = twoSidedPFromZ(z);
  return { z: +z.toFixed(3), pValue, significant: pValue < 0.05, rate1: p1, rate2: p2, diff: +(p1 - p2).toFixed(4) };
}

/**
 * Welch's t-test (unequal variances) for comparing mean response time
 * between two personas — the standard choice when the two groups can have
 * different sample sizes and different variances, which is the normal case
 * here (different personas get very different traffic volumes).
 */
function welchTTest(sample1, sample2) {
  if (sample1.length < 20 || sample2.length < 20) return null;
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const variance = (xs, m) => xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
  const m1 = mean(sample1);
  const m2 = mean(sample2);
  const v1 = variance(sample1, m1);
  const v2 = variance(sample2, m2);
  const se = Math.sqrt(v1 / sample1.length + v2 / sample2.length);
  if (se === 0) return { t: 0, pValue: 1, significant: false, mean1: m1, mean2: m2, diff: m1 - m2 };
  const t = (m1 - m2) / se;
  // Welch-Satterthwaite df — only used to note it's an approximation;
  // the normal approximation to the t-distribution is fine once each
  // group's n is already gated at >=20 above.
  const pValue = twoSidedPFromZ(t);
  return { t: +t.toFixed(3), pValue, significant: pValue < 0.05, mean1: Math.round(m1), mean2: Math.round(m2), diff: Math.round(m1 - m2) };
}

/**
 * A/B compares two personas' metrics over the requested window and reports
 * whether each difference (error rate, grounded rate, flagged rate, avg
 * response time) is statistically significant (p < 0.05) or could plausibly
 * just be noise — the missing piece for Feature 9 (A/B persona testing),
 * which previously only showed side-by-side rates with no significance
 * signal at all.
 */
export function comparePersonas({ personaA, personaB, days = 14, tenantId } = {}) {
  const allDays = listDays();
  const cutoff = allDays.slice(-days);
  const rowsA = [];
  const rowsB = [];
  for (const day of cutoff) {
    for (const row of readDay(day)) {
      if (tenantId && row.tenantId !== tenantId) continue;
      const p = row.persona || "default";
      if (p === personaA) rowsA.push(row);
      else if (p === personaB) rowsB.push(row);
    }
  }

  const errorsA = rowsA.filter((r) => r.error).length;
  const errorsB = rowsB.filter((r) => r.error).length;
  const groundedA = rowsA.filter((r) => r.grounded).length;
  const groundedB = rowsB.filter((r) => r.grounded).length;
  const flaggedA = rowsA.filter((r) => r.flagged).length;
  const flaggedB = rowsB.filter((r) => r.flagged).length;
  const rtA = rowsA.map((r) => r.responseTimeMs).filter((v) => typeof v === "number");
  const rtB = rowsB.map((r) => r.responseTimeMs).filter((v) => typeof v === "number");

  return {
    personaA: { id: personaA, turns: rowsA.length },
    personaB: { id: personaB, turns: rowsB.length },
    errorRate: twoProportionZTest(errorsA, rowsA.length, errorsB, rowsB.length),
    groundedRate: twoProportionZTest(groundedA, rowsA.length, groundedB, rowsB.length),
    flaggedRate: twoProportionZTest(flaggedA, rowsA.length, flaggedB, rowsB.length),
    responseTimeMs: welchTTest(rtA, rtB),
    note:
      rowsA.length < 20 || rowsB.length < 20
        ? "One or both personas have fewer than 20 turns in this window — too little data for a meaningful significance test yet."
        : undefined,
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