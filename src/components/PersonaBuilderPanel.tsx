import { useEffect, useState } from "react";
import type { CustomPersona } from "../types";
import { TONE_PRESETS } from "../types";

interface PersonaBuilderPanelProps {
  isOpen: boolean;
  onClose: () => void;
  /** Currently selected custom persona id (empty string = none / use built-in persona). */
  selectedPersonaId: string;
  onSelectPersona: (id: string) => void;
}

const emptyDraft = {
  id: "",
  name: "",
  role: "",
  tone: "warm",
  rules: [] as string[],
  boundaries: [] as string[],
  openingLine: "",
};

export function PersonaBuilderPanel({ isOpen, onClose, selectedPersonaId, onSelectPersona }: PersonaBuilderPanelProps) {
  const [personas, setPersonas] = useState<CustomPersona[]>([]);
  const [draft, setDraft] = useState(emptyDraft);
  const [ruleInput, setRuleInput] = useState("");
  const [boundaryInput, setBoundaryInput] = useState("");
  const [preview, setPreview] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch("/api/personas");
      if (res.ok) setPersonas(await res.json());
    } catch {
      /* non-fatal — list stays empty */
    }
  }

  useEffect(() => {
    if (isOpen) void load();
  }, [isOpen]);

  // Live preview of the compiled system prompt as the form changes.
  useEffect(() => {
    if (!draft.name.trim()) {
      setPreview("");
      return;
    }
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/personas/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft),
        });
        if (res.ok) {
          const data = await res.json();
          setPreview(data.systemPrompt || "");
        }
      } catch {
        /* preview is best-effort */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [draft]);

  function addRule() {
    if (!ruleInput.trim()) return;
    setDraft((d) => ({ ...d, rules: [...d.rules, ruleInput.trim()] }));
    setRuleInput("");
  }
  function addBoundary() {
    if (!boundaryInput.trim()) return;
    setDraft((d) => ({ ...d, boundaries: [...d.boundaries, boundaryInput.trim()] }));
    setBoundaryInput("");
  }

  async function handleSave() {
    if (!draft.name.trim()) {
      setError("Give the persona a name first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const isEdit = Boolean(draft.id);
      const res = await fetch(isEdit ? `/api/personas/${draft.id}` : "/api/personas", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Save failed (${res.status})`);
      }
      const saved: CustomPersona = await res.json();
      await load();
      onSelectPersona(saved.id);
      setDraft({ ...emptyDraft, id: saved.id, name: saved.name, role: saved.role, tone: saved.tone, rules: saved.rules, boundaries: saved.boundaries, openingLine: saved.openingLine });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save persona.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await fetch(`/api/personas/${id}`, { method: "DELETE" });
      if (selectedPersonaId === id) onSelectPersona("");
      if (draft.id === id) setDraft(emptyDraft);
      await load();
    } catch {
      /* non-fatal */
    }
  }

  function editExisting(p: CustomPersona) {
    setDraft({ id: p.id, name: p.name, role: p.role, tone: p.tone, rules: p.rules, boundaries: p.boundaries, openingLine: p.openingLine });
  }

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-label="Persona Builder"
      className="fixed inset-0 z-[99] flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-[720px] max-w-[92vw] flex-col overflow-hidden rounded-2xl border border-ink/[0.08] bg-void-2/95 backdrop-blur-3xl"
      >
        <div className="flex items-center justify-between border-b border-ink/[0.08] px-5 py-4">
          <span className="font-[family-name:var(--font-space-grotesk)] text-base font-medium text-ink">
            Persona Builder
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M1 1l12 12M13 1L1 13" />
            </svg>
          </button>
        </div>

        <div className="grid flex-1 grid-cols-[220px_1fr] overflow-hidden">
          {/* Saved personas list */}
          <div className="overflow-y-auto border-r border-ink/[0.08] p-3">
            <button
              type="button"
              onClick={() => setDraft(emptyDraft)}
              className="mb-2 w-full rounded-lg border border-ink/[0.1] px-3 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-ink/[0.06]"
            >
              + New persona
            </button>
            {personas.map((p) => (
              <div
                key={p.id}
                className={`mb-1 flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                  selectedPersonaId === p.id ? "bg-ink/[0.1] text-ink" : "text-ink-faint hover:bg-ink/[0.04]"
                }`}
              >
                <button type="button" onClick={() => { onSelectPersona(p.id); editExisting(p); }} className="flex-1 truncate text-left">
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(p.id)}
                  aria-label={`Delete ${p.name}`}
                  className="shrink-0 rounded px-1 text-ink-faint hover:text-red-400"
                >
                  ✕
                </button>
              </div>
            ))}
            {personas.length === 0 && <div className="px-2 py-1 text-[11px] text-ink-faint">No custom personas yet.</div>}
          </div>

          {/* Form */}
          <div className="overflow-y-auto p-5 space-y-4">
            <div>
              <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Name</label>
              <input
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder="e.g. Maya"
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Role</label>
              <input
                value={draft.role}
                onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))}
                placeholder="e.g. a friendly onboarding specialist"
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Tone</label>
              <select
                value={draft.tone}
                onChange={(e) => setDraft((d) => ({ ...d, tone: e.target.value }))}
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
              >
                {TONE_PRESETS.map((t) => (
                  <option key={t} value={t} style={{ background: "rgb(var(--aera-void-2))", color: "rgb(var(--aera-ink))" }}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Behavior rules</label>
              <div className="mb-2 flex gap-2">
                <input
                  value={ruleInput}
                  onChange={(e) => setRuleInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addRule())}
                  placeholder="e.g. Always confirm the user's name before booking"
                  className="flex-1 rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
                />
                <button type="button" onClick={addRule} className="rounded-xl border border-ink/[0.1] px-3 text-sm text-ink hover:bg-ink/[0.06]">
                  Add
                </button>
              </div>
              <ul className="space-y-1">
                {draft.rules.map((r, i) => (
                  <li key={i} className="flex items-center justify-between rounded-lg bg-ink/[0.04] px-2 py-1 text-xs text-ink">
                    <span className="truncate">{r}</span>
                    <button type="button" onClick={() => setDraft((d) => ({ ...d, rules: d.rules.filter((_, j) => j !== i) }))} className="text-ink-faint hover:text-red-400">
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Boundaries (things it never does)</label>
              <div className="mb-2 flex gap-2">
                <input
                  value={boundaryInput}
                  onChange={(e) => setBoundaryInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addBoundary())}
                  placeholder="e.g. Never quote a price without checking the catalog"
                  className="flex-1 rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
                />
                <button type="button" onClick={addBoundary} className="rounded-xl border border-ink/[0.1] px-3 text-sm text-ink hover:bg-ink/[0.06]">
                  Add
                </button>
              </div>
              <ul className="space-y-1">
                {draft.boundaries.map((b, i) => (
                  <li key={i} className="flex items-center justify-between rounded-lg bg-ink/[0.04] px-2 py-1 text-xs text-ink">
                    <span className="truncate">{b}</span>
                    <button type="button" onClick={() => setDraft((d) => ({ ...d, boundaries: d.boundaries.filter((_, j) => j !== i) }))} className="text-ink-faint hover:text-red-400">
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Opening line</label>
              <input
                value={draft.openingLine}
                onChange={(e) => setDraft((d) => ({ ...d, openingLine: e.target.value }))}
                placeholder="e.g. Hey there! Ready to get you set up?"
                className="w-full rounded-xl border border-ink/[0.08] bg-ink/[0.04] px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-ink/[0.16]"
              />
            </div>

            {preview && (
              <div>
                <label className="mb-1 block text-[11px] uppercase tracking-wide text-ink-faint">Preview (compiled system prompt)</label>
                <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-ink/[0.08] bg-ink/[0.03] px-3 py-2 text-[11px] leading-relaxed text-ink-faint">
                  {preview}
                </pre>
              </div>
            )}

            {error && <div className="rounded-lg border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-300">{error}</div>}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="rounded-xl bg-ink px-4 py-2 text-sm font-medium text-void-1 transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {saving ? "Saving…" : draft.id ? "Save changes" : "Create persona"}
              </button>
              {selectedPersonaId && (
                <button
                  type="button"
                  onClick={() => onSelectPersona("")}
                  className="rounded-xl border border-ink/[0.1] px-4 py-2 text-sm text-ink-faint hover:bg-ink/[0.06]"
                >
                  Use built-in persona instead
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
