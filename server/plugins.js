/**
 * server/plugins.js — Plugin / Tool-Calling Framework (Feature 6)
 *
 * Provides a registry of "plugins" that the model can call mid-conversation
 * via Gemini's function-calling API.  Each plugin is a named tool with a
 * JSON-Schema declaration and a handler that actually runs the call.
 *
 * Architecture
 * ────────────
 * • BUILT-IN plugins ship with Aera (weather, time, calculator, web-search stub,
 *   URL fetch).  They are always available and cannot be removed.
 * • CUSTOM plugins are registered at runtime via POST /api/plugins and persisted
 *   to server/data/plugins/<id>.json.  Each custom plugin has a `webhookUrl` the
 *   server POSTs to with the resolved arguments; the webhook response is returned
 *   to the model as the tool result.
 * • The agentic loop in callWithTools() handles the Gemini function-calling
 *   protocol: send tools → receive functionCall parts → dispatch to handlers →
 *   send functionResponse parts back → repeat until the model returns plain text
 *   (or we hit MAX_ROUNDS to prevent infinite loops).
 *
 * Adding a new built-in plugin
 * ────────────────────────────
 * 1. Add a declaration object (Gemini FunctionDeclaration shape) to BUILTIN_DECLARATIONS.
 * 2. Add a handler async function to BUILTIN_HANDLERS keyed by the same name.
 * Done.  The loop picks it up automatically.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.join(__dirname, "data", "plugins");
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

// How many tool-call rounds to allow before we force a plain-text reply.
const MAX_ROUNDS = 5;

// ─── Validation ───────────────────────────────────────────────────────────────

const PLUGIN_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const WEBHOOK_URL_RE = /^https?:\/\/.{4,}/;

function validatePluginSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object") return ["spec must be an object"];
  if (!spec.name || !PLUGIN_ID_RE.test(spec.name)) errors.push("name must be 1-64 chars [a-zA-Z0-9_-]");
  if (!spec.description || typeof spec.description !== "string" || spec.description.length < 5)
    errors.push("description must be a string of at least 5 characters");
  if (!spec.webhookUrl || !WEBHOOK_URL_RE.test(spec.webhookUrl))
    errors.push("webhookUrl must be a valid http(s) URL");
  if (spec.parameters !== undefined) {
    if (typeof spec.parameters !== "object" || spec.parameters === null)
      errors.push("parameters must be a JSON Schema object or omitted");
  }
  return errors;
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function ensureDir() {
  fs.mkdirSync(PLUGIN_DIR, { recursive: true });
}

function pluginPath(id) {
  return path.join(PLUGIN_DIR, `${id}.json`);
}

/** Load all persisted custom plugins. Returns array of plugin specs. */
export function listCustomPlugins() {
  ensureDir();
  try {
    return fs
      .readdirSync(PLUGIN_DIR)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        try {
          return [JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, f), "utf-8"))];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** Persist a new custom plugin (overwrites if id already exists). */
export function saveCustomPlugin(spec) {
  ensureDir();
  const record = { ...spec, createdAt: spec.createdAt ?? Date.now(), updatedAt: Date.now() };
  fs.writeFileSync(pluginPath(spec.name), JSON.stringify(record, null, 2));
  return record;
}

/** Delete a custom plugin by id. Returns true if it existed. */
export function deleteCustomPlugin(id) {
  const p = pluginPath(id);
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
}

/** Enable / disable a custom plugin without deleting it. */
export function patchCustomPlugin(id, { enabled }) {
  const p = pluginPath(id);
  if (!fs.existsSync(p)) return null;
  const current = JSON.parse(fs.readFileSync(p, "utf-8"));
  const next = { ...current, enabled: !!enabled, updatedAt: Date.now() };
  fs.writeFileSync(p, JSON.stringify(next, null, 2));
  return next;
}

// ─── Built-in handlers ────────────────────────────────────────────────────────

const BUILTIN_DECLARATIONS = [
  {
    name: "get_current_time",
    description: "Returns the current UTC date and time, and the UTC offset for a given IANA timezone if provided.",
    parameters: {
      type: "OBJECT",
      properties: {
        timezone: {
          type: "STRING",
          description: "Optional IANA timezone name, e.g. 'America/New_York'. Defaults to UTC.",
        },
      },
      required: [],
    },
  },
  {
    name: "calculate",
    description: "Evaluates a safe arithmetic expression and returns the numeric result. Supports +, -, *, /, ** (power), % (modulo), Math.* functions, and parentheses.",
    parameters: {
      type: "OBJECT",
      properties: {
        expression: {
          type: "STRING",
          description: "Arithmetic expression to evaluate, e.g. '(12 * 3.5) + Math.sqrt(144)'.",
        },
      },
      required: ["expression"],
    },
  },
  {
    name: "fetch_url",
    description: "Fetches the text content of a public URL (HTML stripped to plain text, max 4000 chars). Use for reading articles, docs, or API responses the user links to.",
    parameters: {
      type: "OBJECT",
      properties: {
        url: { type: "STRING", description: "The full https:// URL to fetch." },
      },
      required: ["url"],
    },
  },
  {
    name: "unit_convert",
    description: "Converts a quantity between common units (length, mass, temperature, speed, volume, data size).",
    parameters: {
      type: "OBJECT",
      properties: {
        value: { type: "NUMBER", description: "The numeric value to convert." },
        from_unit: { type: "STRING", description: "Source unit, e.g. 'km', 'kg', 'Fahrenheit', 'mph', 'liters', 'MB'." },
        to_unit: { type: "STRING", description: "Target unit." },
      },
      required: ["value", "from_unit", "to_unit"],
    },
  },
];

/** Sandboxed arithmetic evaluator — only allows numeric expressions. */
function safeEval(expr) {
  // Allow digits, operators, whitespace, dots, Math.* references, and parens.
  if (!/^[\d\s+\-*/.%(),^MathsqrtabceilflooroundpowIlog]+$/.test(expr.replace(/Math\.\w+/g, ""))) {
    throw new Error("Expression contains disallowed characters.");
  }
  // Replace ^ with ** for convenience
  const sanitised = expr.replace(/\^/g, "**");
  // eslint-disable-next-line no-new-func
  const result = Function(
    `"use strict"; const Math = globalThis.Math; return (${sanitised});`
  )();
  if (typeof result !== "number" || !isFinite(result)) throw new Error("Result is not a finite number.");
  return result;
}

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Unit conversion table — covers the most common cases without a library. */
function unitConvert(value, from, to) {
  const f = from.toLowerCase().trim();
  const t = to.toLowerCase().trim();
  if (f === t) return value;

  // Normalise to a common base unit then to target.
  const LENGTH_TO_M = { mm: 0.001, cm: 0.01, m: 1, km: 1000, inch: 0.0254, inches: 0.0254, ft: 0.3048, feet: 0.3048, yd: 0.9144, yards: 0.9144, mi: 1609.344, miles: 1609.344 };
  const MASS_TO_KG = { mg: 1e-6, g: 0.001, kg: 1, tonne: 1000, oz: 0.0283495, lb: 0.453592, lbs: 0.453592, pounds: 0.453592, stone: 6.35029 };
  const SPEED_TO_MPS = { "m/s": 1, "km/h": 1 / 3.6, kmh: 1 / 3.6, "mph": 0.44704, knots: 0.514444 };
  const VOL_TO_L = { ml: 0.001, l: 1, liters: 1, litres: 1, gallons: 3.78541, "us gallons": 3.78541, "uk gallons": 4.54609, pints: 0.473176, cups: 0.236588, fl_oz: 0.0295735 };
  const DATA_TO_BYTES = { b: 1, byte: 1, bytes: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

  // Temperature needs special handling
  const tempNames = { c: "c", celsius: "c", f: "f", fahrenheit: "f", k: "k", kelvin: "k" };
  if (tempNames[f] && tempNames[t]) {
    let celsius;
    switch (tempNames[f]) {
      case "c": celsius = value; break;
      case "f": celsius = (value - 32) * 5 / 9; break;
      case "k": celsius = value - 273.15; break;
    }
    switch (tempNames[t]) {
      case "c": return celsius;
      case "f": return celsius * 9 / 5 + 32;
      case "k": return celsius + 273.15;
    }
  }

  function tryConvert(table) {
    if (table[f] !== undefined && table[t] !== undefined) {
      return (value * table[f]) / table[t];
    }
    return null;
  }

  const result =
    tryConvert(LENGTH_TO_M) ??
    tryConvert(MASS_TO_KG) ??
    tryConvert(SPEED_TO_MPS) ??
    tryConvert(VOL_TO_L) ??
    tryConvert(DATA_TO_BYTES);

  if (result === null) throw new Error(`Don't know how to convert '${from}' to '${to}'.`);
  return result;
}

const BUILTIN_HANDLERS = {
  async get_current_time({ timezone } = {}) {
    const now = new Date();
    if (timezone) {
      try {
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", second: "2-digit",
          hour12: false,
          timeZoneName: "short",
        }).formatToParts(now);
        const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
        return {
          utc: now.toISOString(),
          timezone,
          local: `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} ${get("timeZoneName")}`,
        };
      } catch {
        return { error: `Unknown timezone: ${timezone}`, utc: now.toISOString() };
      }
    }
    return { utc: now.toISOString() };
  },

  async calculate({ expression }) {
    if (!expression) return { error: "expression is required" };
    try {
      const result = safeEval(String(expression));
      return { expression, result };
    } catch (e) {
      return { error: e.message };
    }
  },

  async fetch_url({ url }) {
    if (!url || !/^https?:\/\//i.test(url)) return { error: "url must start with http:// or https://" };
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Aera-Plugin/1.0 (+https://github.com/aera-app)" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { error: `HTTP ${res.status}` };
      const ct = res.headers.get("content-type") ?? "";
      const raw = await res.text();
      const text = ct.includes("html") ? stripHtml(raw) : raw;
      return { url, content: text.slice(0, 4000), truncated: text.length > 4000 };
    } catch (e) {
      return { error: e.message };
    }
  },

  async unit_convert({ value, from_unit, to_unit }) {
    try {
      const result = unitConvert(Number(value), String(from_unit), String(to_unit));
      return { value, from_unit, to_unit, result: Math.round(result * 1e10) / 1e10 };
    } catch (e) {
      return { error: e.message };
    }
  },
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Returns a Gemini tools array combining built-ins + enabled custom plugins.
 * Suitable for passing directly into a Gemini generateContent request.
 */
export function buildToolsPayload(customPlugins = listCustomPlugins()) {
  const customDeclarations = customPlugins
    .filter((p) => p.enabled !== false)
    .map((p) => ({
      name: p.name,
      description: p.description,
      parameters: p.parameters ?? {
        type: "OBJECT",
        properties: {},
        required: [],
      },
    }));

  return [
    {
      functionDeclarations: [...BUILTIN_DECLARATIONS, ...customDeclarations],
    },
  ];
}

/**
 * Dispatches a single function call to the appropriate handler.
 * Returns { name, result } where result is JSON-serialisable.
 */
async function dispatch(name, args, customPlugins) {
  // Built-in?
  if (BUILTIN_HANDLERS[name]) {
    const result = await BUILTIN_HANDLERS[name](args);
    return { name, result };
  }

  // Custom webhook?
  const plugin = customPlugins.find((p) => p.name === name && p.enabled !== false);
  if (!plugin) {
    return { name, result: { error: `Unknown tool: ${name}` } };
  }

  // Synchronous tool-call path: the model is waiting on this result, so we
  // can't use the full retry+backoff+DLQ chain (see webhookDelivery.js) —
  // but a single fast retry on a transient failure (timeout/network/5xx)
  // still meaningfully improves reliability without risking a long stall.
  const attempt = async () => {
    const res = await fetch(plugin.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(plugin.webhookSecret ? { "X-Aera-Secret": plugin.webhookSecret } : {}),
      },
      body: JSON.stringify({ plugin: name, args }),
      signal: AbortSignal.timeout(10_000),
    });
    return res;
  };

  try {
    let res;
    try {
      res = await attempt();
    } catch (firstErr) {
      console.warn(`[plugins] webhook "${name}" first attempt failed (${firstErr.message}), retrying once...`);
      res = await attempt();
    }
    if (!res.ok) return { name, result: { error: `Webhook HTTP ${res.status}` } };
    let data;
    try { data = await res.json(); } catch { data = { raw: await res.text().catch(() => "") }; }
    return { name, result: data };
  } catch (e) {
    return { name, result: { error: `Webhook failed: ${e.message}` } };
  }
}

/**
 * Full agentic chat turn with tool-calling support.
 *
 * Sends the request to Gemini with tools declared.  If the model returns
 * functionCall parts, dispatches them, sends the results back, and loops
 * until we get a plain text reply (or hit MAX_ROUNDS).
 *
 * Returns { text, mood, suggestions, toolCalls } where toolCalls is the
 * ordered list of { name, args, result } from this turn (may be empty).
 */
export async function callWithTools({
  apiKey,
  model,
  systemPrompt,
  contents,
  customPlugins,
  generationConfig = { temperature: 0.8, maxOutputTokens: 1024 },
}) {
  const tools = buildToolsPayload(customPlugins);
  let currentContents = [...contents];
  const toolCalls = [];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await fetch(
      `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: currentContents,
          tools,
          generationConfig,
          // On the last round, turn off function calling so we always get text.
          ...(round === MAX_ROUNDS - 1
            ? { tool_config: { function_calling_config: { mode: "NONE" } } }
            : {}),
        }),
      }
    );

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Gemini API error ${res.status}: ${body.slice(0, 400)}`);
    }

    const data = await res.json();
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];

    // Separate text parts from functionCall parts
    const textParts = parts.filter((p) => p.text && !p.thought);
    const fnParts = parts.filter((p) => p.functionCall);

    if (fnParts.length === 0 || round === MAX_ROUNDS - 1) {
      // No more tool calls — return the final text
      const raw = textParts.map((p) => p.text).join("").trim();
      return { raw, toolCalls };
    }

    // Push model's response (with function call parts) onto the conversation
    currentContents.push({ role: "model", parts });

    // Dispatch all function calls in parallel
    const dispatched = await Promise.all(
      fnParts.map((p) =>
        dispatch(p.functionCall.name, p.functionCall.args ?? {}, customPlugins ?? [])
      )
    );

    for (const { name, result } of dispatched) {
      toolCalls.push({ name, args: fnParts.find((p) => p.functionCall.name === name)?.functionCall.args ?? {}, result });
    }

    // Push function results back
    currentContents.push({
      role: "user",
      parts: dispatched.map(({ name, result }) => ({
        functionResponse: {
          name,
          response: { output: JSON.stringify(result) },
        },
      })),
    });
  }

  // Shouldn't reach here but satisfy TS
  return { raw: "", toolCalls };
}

// ─── Route helpers (called from index.js) ─────────────────────────────────────

export { validatePluginSpec };
