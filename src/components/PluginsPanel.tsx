/**
 * PluginsPanel.tsx — UI for Feature 6: Plugin / Tool-Calling Framework
 *
 * Lists built-in tools (read-only) and lets the user add, enable/disable,
 * and delete custom webhook plugins.
 */

import { useState, useEffect, useCallback } from "react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface BuiltinTool {
  name: string;
  description: string;
  example?: string;
}

interface CustomPlugin {
  name: string;
  description: string;
  webhookUrl: string;
  webhookSecret?: string;
  parameters?: object;
  enabled: boolean;
  createdAt?: number;
  updatedAt?: number;
}

// ─── Built-in tool catalogue (mirrors server/plugins.js declarations) ─────────

const BUILTIN_TOOLS: BuiltinTool[] = [
  {
    name: "get_current_time",
    description: "Returns the current UTC time and optionally the local time in any IANA timezone.",
    example: "What time is it in Tokyo?",
  },
  {
    name: "calculate",
    description: "Evaluates arithmetic expressions — basic maths, powers, and Math.* functions.",
    example: "What's the square root of 144 times 3.5?",
  },
  {
    name: "unit_convert",
    description: "Converts between units of length, mass, temperature, speed, volume, and data size.",
    example: "Convert 72°F to Celsius.",
  },
  {
    name: "fetch_url",
    description: "Reads the text content of any public URL (HTML stripped, max 4 000 chars).",
    example: "Summarise https://example.com/article for me.",
  },
];

// ─── Sub-components ───────────────────────────────────────────────────────────

function BuiltinCard({ tool }: { tool: BuiltinTool }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p className="font-mono text-sm font-semibold text-purple-300 truncate">{tool.name}</p>
          <p className="mt-1 text-xs text-white/60 leading-relaxed">{tool.description}</p>
          {tool.example && (
            <p className="mt-2 text-[11px] text-white/40 italic">e.g. "{tool.example}"</p>
          )}
        </div>
        <span className="shrink-0 rounded-full bg-green-500/20 px-2 py-0.5 text-[10px] font-medium text-green-400 border border-green-500/30">
          built-in
        </span>
      </div>
    </div>
  );
}

interface AddPluginFormProps {
  onSaved: (plugin: CustomPlugin) => void;
  onCancel: () => void;
}

function AddPluginForm({ onSaved, onCancel }: AddPluginFormProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [paramsRaw, setParamsRaw] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSubmit() {
    setError("");
    let parameters: object | undefined;
    if (paramsRaw.trim()) {
      try {
        parameters = JSON.parse(paramsRaw);
      } catch {
        setError("Parameters JSON is invalid.");
        return;
      }
    }
    setSaving(true);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          webhookUrl: webhookUrl.trim(),
          webhookSecret: webhookSecret.trim() || undefined,
          parameters,
          enabled: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Save failed");
      onSaved(data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const labelCls = "block text-xs font-medium text-white/60 mb-1";
  const inputCls =
    "w-full rounded-lg bg-white/10 border border-white/10 px-3 py-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-purple-500/60 focus:bg-white/15 transition";

  return (
    <div className="rounded-xl border border-purple-500/30 bg-purple-900/20 p-5 space-y-4">
      <h3 className="text-sm font-semibold text-white">Add custom plugin</h3>

      {error && (
        <p className="rounded-lg bg-red-500/20 border border-red-500/30 px-3 py-2 text-xs text-red-300">
          {error}
        </p>
      )}

      <div>
        <label className={labelCls}>Tool name <span className="text-purple-400">*</span></label>
        <input
          className={inputCls}
          placeholder="e.g. get_weather"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="mt-1 text-[10px] text-white/30">Letters, digits, underscores, hyphens — max 64 chars.</p>
      </div>

      <div>
        <label className={labelCls}>Description <span className="text-purple-400">*</span></label>
        <textarea
          className={inputCls + " resize-none"}
          rows={2}
          placeholder="Tell the AI when and how to use this tool."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div>
        <label className={labelCls}>Webhook URL <span className="text-purple-400">*</span></label>
        <input
          className={inputCls}
          placeholder="https://your-api.example.com/aera-hook"
          value={webhookUrl}
          onChange={(e) => setWebhookUrl(e.target.value)}
        />
        <p className="mt-1 text-[10px] text-white/30">
          Aera will POST <code className="text-purple-300">{"{ plugin, args }"}</code> here and pass the JSON response back to the model.
        </p>
      </div>

      <div>
        <label className={labelCls}>Webhook secret <span className="text-white/30">(optional)</span></label>
        <input
          className={inputCls}
          type="password"
          placeholder="Sent as X-Aera-Secret header"
          value={webhookSecret}
          onChange={(e) => setWebhookSecret(e.target.value)}
        />
      </div>

      <div>
        <label className={labelCls}>Parameters schema <span className="text-white/30">(optional JSON Schema)</span></label>
        <textarea
          className={inputCls + " resize-none font-mono text-xs"}
          rows={4}
          placeholder={'{\n  "type": "OBJECT",\n  "properties": { "city": { "type": "STRING" } },\n  "required": ["city"]\n}'}
          value={paramsRaw}
          onChange={(e) => setParamsRaw(e.target.value)}
        />
      </div>

      <div className="flex gap-2 justify-end pt-1">
        <button
          onClick={onCancel}
          className="px-4 py-2 rounded-lg text-sm text-white/60 hover:text-white hover:bg-white/10 transition"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={saving || !name.trim() || !description.trim() || !webhookUrl.trim()}
          className="px-4 py-2 rounded-lg text-sm font-medium bg-purple-600 hover:bg-purple-500 disabled:opacity-40 disabled:cursor-not-allowed text-white transition"
        >
          {saving ? "Saving…" : "Add plugin"}
        </button>
      </div>
    </div>
  );
}

interface CustomPluginCardProps {
  plugin: CustomPlugin;
  onToggle: (name: string, enabled: boolean) => void;
  onDelete: (name: string) => void;
}

function CustomPluginCard({ plugin, onToggle, onDelete }: CustomPluginCardProps) {
  const [confirming, setConfirming] = useState(false);

  return (
    <div
      className={`rounded-xl border p-4 transition ${
        plugin.enabled
          ? "border-white/10 bg-white/5"
          : "border-white/5 bg-white/[0.02] opacity-60"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="font-mono text-sm font-semibold text-cyan-300 truncate">{plugin.name}</p>
            <span className="shrink-0 rounded-full bg-cyan-500/20 px-2 py-0.5 text-[10px] font-medium text-cyan-400 border border-cyan-500/30">
              webhook
            </span>
          </div>
          <p className="mt-1 text-xs text-white/60 leading-relaxed">{plugin.description}</p>
          <p className="mt-1 text-[10px] text-white/30 font-mono truncate">{plugin.webhookUrl}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Toggle */}
          <button
            onClick={() => onToggle(plugin.name, !plugin.enabled)}
            title={plugin.enabled ? "Disable" : "Enable"}
            className={`w-10 h-5 rounded-full transition relative ${
              plugin.enabled ? "bg-purple-600" : "bg-white/10"
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                plugin.enabled ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </button>

          {/* Delete */}
          {confirming ? (
            <div className="flex gap-1">
              <button
                onClick={() => { onDelete(plugin.name); setConfirming(false); }}
                className="px-2 py-0.5 rounded text-[10px] bg-red-600 hover:bg-red-500 text-white transition"
              >
                Delete
              </button>
              <button
                onClick={() => setConfirming(false)}
                className="px-2 py-0.5 rounded text-[10px] text-white/40 hover:text-white transition"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirming(true)}
              className="text-white/30 hover:text-red-400 transition"
              title="Delete plugin"
            >
              <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M8.75 1A2.75 2.75 0 006 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 10.23 1.482l.149-.022.841 10.518A2.75 2.75 0 007.596 19h4.807a2.75 2.75 0 002.742-2.53l.841-10.52.149.023a.75.75 0 00.23-1.482A41.03 41.03 0 0014 4.193V3.75A2.75 2.75 0 0011.25 1h-2.5zM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4zM8.58 7.72a.75.75 0 00-1.5.06l.3 7.5a.75.75 0 101.5-.06l-.3-7.5zm4.34.06a.75.75 0 10-1.5-.06l-.3 7.5a.75.75 0 101.5.06l.3-7.5z" clipRule="evenodd"/>
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main panel ───────────────────────────────────────────────────────────────

interface PluginsPanelProps {
  /** Called when the panel wants to be closed. */
  onClose?: () => void;
}

export default function PluginsPanel({ onClose }: PluginsPanelProps) {
  const [customPlugins, setCustomPlugins] = useState<CustomPlugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/plugins");
      const data = await res.json();
      setCustomPlugins(Array.isArray(data) ? data : []);
    } catch {
      setError("Failed to load plugins.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function handleToggle(name: string, enabled: boolean) {
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(name)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setCustomPlugins((prev) => prev.map((p) => (p.name === name ? data : p)));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleDelete(name: string) {
    try {
      await fetch(`/api/plugins/${encodeURIComponent(name)}`, { method: "DELETE" });
      setCustomPlugins((prev) => prev.filter((p) => p.name !== name));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/10 shrink-0">
        <div>
          <h2 className="text-base font-semibold text-white">Plugins & Tools</h2>
          <p className="text-xs text-white/50 mt-0.5">Let Aera call external APIs mid-conversation</p>
        </div>
        {onClose && (
          <button onClick={onClose} className="text-white/40 hover:text-white transition">
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-5 h-5">
              <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"/>
            </svg>
          </button>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
        {error && (
          <p className="rounded-lg bg-red-500/20 border border-red-500/30 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}

        {/* Built-in tools */}
        <section>
          <h3 className="text-xs font-semibold text-white/40 uppercase tracking-wider mb-3">
            Built-in tools (always on)
          </h3>
          <div className="space-y-2">
            {BUILTIN_TOOLS.map((t) => (
              <BuiltinCard key={t.name} tool={t} />
            ))}
          </div>
        </section>

        {/* Custom plugins */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-semibold text-white/40 uppercase tracking-wider">
              Custom webhook plugins
            </h3>
            {!adding && (
              <button
                onClick={() => setAdding(true)}
                className="flex items-center gap-1.5 text-xs font-medium text-purple-400 hover:text-purple-300 transition"
              >
                <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                  <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z"/>
                </svg>
                Add plugin
              </button>
            )}
          </div>

          {adding && (
            <div className="mb-3">
              <AddPluginForm
                onSaved={(plugin) => {
                  setCustomPlugins((prev) => {
                    const idx = prev.findIndex((p) => p.name === plugin.name);
                    return idx >= 0 ? prev.map((p, i) => (i === idx ? plugin : p)) : [...prev, plugin];
                  });
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          )}

          {loading ? (
            <p className="text-xs text-white/30 py-2">Loading…</p>
          ) : customPlugins.length === 0 && !adding ? (
            <div className="rounded-xl border border-dashed border-white/10 py-8 text-center">
              <p className="text-sm text-white/30">No custom plugins yet</p>
              <p className="text-xs text-white/20 mt-1">Add a webhook to let Aera call your own APIs</p>
            </div>
          ) : (
            <div className="space-y-2">
              {customPlugins.map((p) => (
                <CustomPluginCard
                  key={p.name}
                  plugin={p}
                  onToggle={handleToggle}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          )}
        </section>

        {/* How it works callout */}
        <section className="rounded-xl bg-white/5 border border-white/10 p-4">
          <h3 className="text-xs font-semibold text-white/60 mb-2">How it works</h3>
          <ol className="space-y-1.5 text-xs text-white/40 list-decimal list-inside">
            <li>You speak or type a message to Aera.</li>
            <li>The AI decides if a tool would help and calls it automatically.</li>
            <li>For custom plugins, Aera POSTs the resolved arguments to your webhook URL.</li>
            <li>Your webhook returns JSON — the AI reads it and replies to you.</li>
          </ol>
          <p className="mt-3 text-[10px] text-white/25">
            Webhook requests include an <code className="text-purple-300">X-Aera-Secret</code> header if you set one.
            Your endpoint should respond within 10 seconds.
          </p>
        </section>
      </div>
    </div>
  );
}
