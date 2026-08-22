/**
 * Kokoro TTS sidecar manager.
 *
 * Spawns the Python FastAPI sidecar (server/kokoro_server.py) as a child
 * process, monitors its health, and exposes a convenience `synthesize()`
 * function that the /api/tts handler calls.
 *
 * The sidecar is started eagerly at boot from server/index.js.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const KOKORO_PORT = parseInt(process.env.KOKORO_PORT || "5005", 10);
const KOKORO_HOST = "127.0.0.1";
const BASE_URL = `http://${KOKORO_HOST}:${KOKORO_PORT}`;
const HEALTH_INTERVAL_MS = 15_000;
const STARTUP_TIMEOUT_MS = 90_000;
const REQUEST_TIMEOUT_MS = 120_000;

// On Windows, "python" may not be on PATH but "py" (the launcher) usually is.
const PYTHON_CMD = process.platform === "win32" ? "py" : "python3";

let proc = null;
let healthy = false;
let starting = false;
let healthTimer = null;
let lastError = "";

// ---------------------------------------------------------------------------
// Sidecar lifecycle
// ---------------------------------------------------------------------------

export async function startSidecar() {
  if (proc || starting) return;
  starting = true;
  healthy = false;
  lastError = "";

  const script = path.join(__dirname, "kokoro_server.py");
  console.log(`[Kokoro] Starting sidecar: ${PYTHON_CMD} ${script} --port ${KOKORO_PORT}`);
  if (!process.env.HF_TOKEN) {
    console.warn("[Kokoro] HF_TOKEN not set in .env — Hugging Face downloads will be rate-limited/unauthenticated.");
  }

  proc = spawn(PYTHON_CMD, [script, "--port", String(KOKORO_PORT)], {
    cwd: __dirname,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, KOKORO_PORT: String(KOKORO_PORT) },
  });

  proc.stdout.on("data", (chunk) => {
    const line = chunk.toString("utf8").trim();
    if (line) console.log(`[kokoro] ${line}`);
  });

  proc.stderr.on("data", (chunk) => {
    const line = chunk.toString("utf8").trim();
    if (line) console.error(`[kokoro] ${line}`);
  });

  proc.on("error", (err) => {
    console.error("[Kokoro] Sidecar process error:", err.message);
    lastError = err.message;
    proc = null;
    healthy = false;
    starting = false;
  });

  proc.on("exit", (code) => {
    console.log(`[Kokoro] Sidecar exited with code ${code}`);
    proc = null;
    healthy = false;
    starting = false;
    lastError = `exit code ${code}`;
  });

  try {
    await waitForHealthy(STARTUP_TIMEOUT_MS);
    starting = false;
    startHealthMonitor();
    console.log(`[Kokoro] Sidecar ready on ${BASE_URL}`);
  } catch (err) {
    starting = false;
    lastError = String(err);
    console.error(`[Kokoro] Sidecar failed to start: ${err}`);
  }
}

export function stopSidecar() {
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
  if (!proc) return;
  console.log("[Kokoro] Stopping sidecar...");
  proc.kill("SIGTERM");
  const killTimer = setTimeout(() => {
    if (proc) {
      console.log("[Kokoro] Force-killing sidecar...");
      proc.kill("SIGKILL");
    }
  }, 5000);
  proc.on("exit", () => clearTimeout(killTimer));
}

export function isHealthy() {
  return healthy;
}

export function getLastError() {
  return lastError;
}

// ---------------------------------------------------------------------------
// Health monitoring
// ---------------------------------------------------------------------------

async function waitForHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) {
        const data = await res.json();
        if (data.status === "ok" && data.pipeline_loaded) {
          healthy = true;
          return;
        }
      }
    } catch {
      // not ready yet
    }
    await sleep(1000);
  }
  throw new Error(`Sidecar did not become healthy within ${timeoutMs}ms`);
}

function startHealthMonitor() {
  if (healthTimer) clearInterval(healthTimer);
  healthTimer = setInterval(async () => {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) {
        const data = await res.json();
        healthy = data.status === "ok" && data.pipeline_loaded;
      } else {
        healthy = false;
      }
    } catch {
      healthy = false;
    }
  }, HEALTH_INTERVAL_MS);
}

// ---------------------------------------------------------------------------
// Synthesis
// ---------------------------------------------------------------------------

/**
 * Synthesize text using the Kokoro sidecar.
 * @param {string} text     Plain text to speak
 * @param {string|null} voice  Kokoro voice name (e.g. "af_heart") or null for auto
 * @param {string|null} lang   Language prefix (e.g. "en", "hi", "es") or null
 * @param {number} speed    Playback speed multiplier (default 1.0)
 */
export async function synthesize(text, voice = null, lang = null, speed = 1.0) {
  if (!healthy) {
    throw new Error("Kokoro sidecar is not healthy");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(`${BASE_URL}/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        voice: voice || undefined,
        lang: lang || undefined,
        speed,
        include_word_timing: true,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Kokoro API ${res.status}: ${body}`);
    }

    const data = await res.json();

    return {
      audioBase64: data.audio,
      sampleRate: data.sample_rate,
      duration: data.duration,
      wordTimings: data.word_timings || [],
      voice: data.voice,
      langCode: data.lang_code,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
