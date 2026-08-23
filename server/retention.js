import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RETENTION_DIR = path.join(__dirname, "data", "retention");
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

// Global default, overridable by env; individual devices can override this
// with their own policy (e.g. "delete after 30 days", "never store audio").
const DEFAULT_RETENTION_DAYS = parseInt(process.env.AERA_DEFAULT_RETENTION_DAYS, 10) || 90;

function ensureDir() {
  fs.mkdirSync(RETENTION_DIR, { recursive: true });
}

function policyPath(deviceId) {
  return path.join(RETENTION_DIR, `${deviceId}.json`);
}

/**
 * Get the retention policy for a device, falling back to the global
 * default. Policy shape: { memoryDays, knowledgeDays, storeAudio }.
 */
export function getPolicy(deviceId) {
  const fallback = { memoryDays: DEFAULT_RETENTION_DAYS, knowledgeDays: DEFAULT_RETENTION_DAYS, storeAudio: false };
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return fallback;
  try {
    const raw = fs.readFileSync(policyPath(deviceId), "utf-8");
    const data = JSON.parse(raw);
    return {
      memoryDays: Number.isFinite(data.memoryDays) ? data.memoryDays : fallback.memoryDays,
      knowledgeDays: Number.isFinite(data.knowledgeDays) ? data.knowledgeDays : fallback.knowledgeDays,
      storeAudio: !!data.storeAudio,
    };
  } catch {
    return fallback;
  }
}

/**
 * Set the retention policy for a device. Pass `null`/`0` for a field to
 * mean "delete immediately / don't retain" — callers should treat 0 as
 * "no retention window" rather than "unlimited".
 */
export function setPolicy(deviceId, { memoryDays, knowledgeDays, storeAudio } = {}) {
  if (!deviceId || !DEVICE_ID_RE.test(deviceId)) return null;
  ensureDir();
  const current = getPolicy(deviceId);
  const next = {
    memoryDays: memoryDays === undefined ? current.memoryDays : Math.max(0, Number(memoryDays) || 0),
    knowledgeDays: knowledgeDays === undefined ? current.knowledgeDays : Math.max(0, Number(knowledgeDays) || 0),
    storeAudio: storeAudio === undefined ? current.storeAudio : !!storeAudio,
    updatedAt: Date.now(),
  };
  fs.writeFileSync(policyPath(deviceId), JSON.stringify(next, null, 2));
  return next;
}

function listDeviceIdsFromDir(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(/\.json$/, ""));
  } catch {
    return [];
  }
}

/**
 * Sweep memory/ and knowledge/ data directories, deleting any device's
 * stored data older than its policy allows. Age is judged by each file's
 * mtime (last write), which matches the "updatedAt" semantics used when
 * memory/knowledge are saved. Safe to call repeatedly (e.g. on an
 * interval); a no-op for any device with no expired data.
 *
 * Callers pass in the clear functions rather than this module importing
 * memory.js/knowledge.js directly, to avoid a circular import and to keep
 * this module easily unit-testable.
 */
export function enforceRetention({ memoryDir, knowledgeDir, clearMemory, clearKnowledge }) {
  const results = { memoryCleared: [], knowledgeCleared: [] };
  const now = Date.now();

  for (const deviceId of listDeviceIdsFromDir(memoryDir)) {
    const policy = getPolicy(deviceId);
    if (policy.memoryDays <= 0) continue; // 0 handled explicitly elsewhere (immediate deletion on write)
    try {
      const stat = fs.statSync(path.join(memoryDir, `${deviceId}.json`));
      const ageDays = (now - stat.mtimeMs) / (24 * 60 * 60 * 1000);
      if (ageDays > policy.memoryDays) {
        clearMemory(deviceId);
        results.memoryCleared.push(deviceId);
      }
    } catch {
      // file may have been removed concurrently; ignore
    }
  }

  for (const deviceId of listDeviceIdsFromDir(knowledgeDir)) {
    const policy = getPolicy(deviceId);
    if (policy.knowledgeDays <= 0) continue;
    try {
      const stat = fs.statSync(path.join(knowledgeDir, `${deviceId}.json`));
      const ageDays = (now - stat.mtimeMs) / (24 * 60 * 60 * 1000);
      if (ageDays > policy.knowledgeDays) {
        clearKnowledge(deviceId);
        results.knowledgeCleared.push(deviceId);
      }
    } catch {
      // ignore
    }
  }

  return results;
}
