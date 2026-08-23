import { useEffect, useState } from "react";

interface DaySummary {
  day: string;
  turns: number;
  errors: number;
  grounded: number;
  flagged: number;
  avgResponseTimeMs: number | null;
}

interface Summary {
  rangeDays: number;
  totalTurns: number;
  totalSessions: number;
  totalDevices: number;
  errorRate: number;
  groundedRate: number;
  flaggedRate: number;
  flaggedCategoryCounts: Record<string, number>;
  avgResponseTimeMs: number | null;
  byDay: DaySummary[];
  byVertical: Record<string, number>;
  byRegion: Record<string, number>;
  byChannel: Record<string, number>;
}

interface LeadConfig {
  tenantId: string;
  webhookUrl: string;
  webhookSecret: string;
  minTurns: number;
  enabled: boolean;
  updatedAt?: number;
}

interface Lead {
  sessionId: string;
  deviceId: string;
  vertical: string | null;
  persona: string | null;
  turnCount: number;
  notes: string[];
  lastMessage: string | null;
  capturedAt: string;
  delivered: boolean;
}

const CHANNEL_LABELS: Record<string, string> = {
  sse: "Web (stream)",
  ws: "Web (socket)",
  embed: "Embed widget",
  unknown: "Unknown",
};

// Rough region-name lookup for the country codes we derive from
// Accept-Language. Falls back to the raw code for anything not listed
// here — this is a display nicety, not the source of truth.
const REGION_NAMES: Record<string, string> = {
  US: "United States", GB: "United Kingdom", CA: "Canada", AU: "Australia",
  DE: "Germany", FR: "France", ES: "Spain", IT: "Italy", NL: "Netherlands",
  BR: "Brazil", MX: "Mexico", IN: "India", PK: "Pakistan", JP: "Japan",
  KR: "South Korea", CN: "China", SG: "Singapore", AE: "UAE", ZA: "South Africa",
  NG: "Nigeria", EG: "Egypt", RU: "Russia", TR: "Turkey", ID: "Indonesia",
  PH: "Philippines", VN: "Vietnam", TH: "Thailand", PL: "Poland", SE: "Sweden",
  NO: "Norway", DK: "Denmark", FI: "Finland", IE: "Ireland", PT: "Portugal",
  AR: "Argentina", CL: "Chile", CO: "Colombia", NZ: "New Zealand", IL: "Israel",
  SA: "Saudi Arabia", unknown: "Unknown / unset locale",
};

function regionName(code: string): string {
  return REGION_NAMES[code] || code;
}

function readTokenFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get("token") || "";
}

export function AdminDashboard() {
  const [token, setToken] = useState(readTokenFromUrl());
  const [days, setDays] = useState(14);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<"analytics" | "leads">("analytics");
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const url = `/api/admin/analytics?days=${days}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
      const res = await fetch(url);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      setSummary(await res.json());
      setLastLoadedAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load analytics.");
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (view === "analytics") void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, view]);

  const maxTurns = summary ? Math.max(1, ...summary.byDay.map((d) => d.turns)) : 1;
  const regionEntries = summary ? Object.entries(summary.byRegion).sort((a, b) => b[1] - a[1]) : [];
  const topRegionCount = regionEntries[0]?.[1] ?? 0;
  const countriesReached = regionEntries.filter(([code]) => code !== "unknown").length;

  return (
    <div className="min-h-screen bg-void text-ink font-body">
      <div className="mx-auto max-w-6xl px-6 py-8">
        {/* Header */}
        <div className="mb-8 flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-baseline gap-4">
            <h1 className="font-display text-xl font-semibold tracking-tight">
              Aera <span className="text-ink-faint">—</span> Admin
            </h1>
            <div className="flex gap-1 rounded-lg border border-border bg-surface p-1">
              <TabButton label="Analytics" active={view === "analytics"} onClick={() => setView("analytics")} />
              <TabButton label="Leads" active={view === "leads"} onClick={() => setView("leads")} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              placeholder="Admin token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="w-40 rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] text-ink placeholder:text-ink-faint outline-none focus:border-cyan/50"
            />
            {view === "analytics" && (
              <>
                <select
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  className="rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-cyan/50"
                >
                  <option value={7}>7 days</option>
                  <option value={14}>14 days</option>
                  <option value={30}>30 days</option>
                  <option value={90}>90 days</option>
                </select>
                <button
                  onClick={() => void load()}
                  disabled={loading}
                  className="rounded-md bg-cyan px-4 py-1.5 text-[13px] font-medium text-void transition hover:bg-cyan-bright disabled:opacity-60"
                >
                  {loading ? "Loading…" : "Refresh"}
                </button>
              </>
            )}
          </div>
        </div>

        {view === "leads" && <LeadsPanel token={token} />}

        {view === "analytics" && (
          <>
            {error && (
              <div className="mb-6 rounded-lg border border-err/40 bg-err-soft px-4 py-3 text-[13px] text-err">
                {error}
              </div>
            )}

            {loading && !summary && <DashboardSkeleton />}

            {summary && (
              <div className="animate-fade-in">
                {lastLoadedAt && (
                  <div className="mb-4 flex items-center justify-between text-[11px] text-ink-faint">
                    <span>
                      Live · last {summary.rangeDays} day{summary.rangeDays === 1 ? "" : "s"} of activity
                    </span>
                    <span>Updated {new Date(lastLoadedAt).toLocaleTimeString()}</span>
                  </div>
                )}

                {/* Top-line stats */}
                <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  <StatCard label="Total conversations" value={summary.totalTurns.toLocaleString()} />
                  <StatCard label="Unique sessions" value={summary.totalSessions.toLocaleString()} />
                  <StatCard label="Unique devices" value={summary.totalDevices.toLocaleString()} />
                  <StatCard label="Countries reached" value={countriesReached.toLocaleString()} hint="from locale, not IP geo" />
                  <StatCard label="Avg response time" value={summary.avgResponseTimeMs ? `${summary.avgResponseTimeMs}ms` : "—"} />
                  <StatCard
                    label="Error rate"
                    value={`${(summary.errorRate * 100).toFixed(1)}%`}
                    tone={summary.errorRate > 0.05 ? "bad" : "good"}
                  />
                  <StatCard label="RAG-grounded replies" value={`${(summary.groundedRate * 100).toFixed(1)}%`} />
                  <StatCard
                    label="Flagged for review"
                    value={`${(summary.flaggedRate * 100).toFixed(1)}%`}
                    tone={summary.flaggedRate > 0 ? "warn" : "good"}
                  />
                </div>

                {Object.keys(summary.flaggedCategoryCounts).length > 0 && (
                  <div className="mb-6 rounded-xl border border-[#4a3a1a] bg-[#1a1508] p-4">
                    <div className="mb-2 text-[12px] font-semibold text-[#ffb84d]">Flagged categories (moderation)</div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                      {Object.entries(summary.flaggedCategoryCounts).map(([cat, count]) => (
                        <div key={cat} className="text-[13px]">
                          <span className="text-ink-dim">{cat}:</span>{" "}
                          <span className="font-semibold">{count}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Daily volume */}
                <Panel className="mb-6" title="Daily volume">
                  <div className="flex h-36 items-end gap-1 border-b border-border pb-1">
                    {summary.byDay.map((d) => (
                      <div
                        key={d.day}
                        title={`${d.day}: ${d.turns} turns, ${d.errors} errors`}
                        className="group flex flex-1 flex-col items-center gap-1"
                      >
                        <div
                          className={`w-full max-w-[28px] rounded-t transition group-hover:opacity-80 ${
                            d.errors > 0 ? "bg-gradient-to-t from-err/20 to-cyan" : "bg-cyan"
                          }`}
                          style={{ height: Math.max(2, (d.turns / maxTurns) * 120) }}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="mt-1.5 flex gap-1">
                    {summary.byDay.map((d) => (
                      <div key={d.day} className="flex-1 text-center text-[9px] text-ink-faint">
                        {d.day.slice(5)}
                      </div>
                    ))}
                  </div>
                </Panel>

                <div className="mb-6 grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {/* Global usage — regions */}
                  <Panel title="Global usage · top regions">
                    {regionEntries.length === 0 ? (
                      <EmptyRow text="No requests yet. Regions are inferred from each visitor's browser locale." />
                    ) : (
                      <div className="flex flex-col gap-2">
                        {regionEntries.slice(0, 8).map(([code, count]) => {
                          const pct = topRegionCount ? (count / topRegionCount) * 100 : 0;
                          return (
                            <BarRow
                              key={code}
                              label={regionName(code)}
                              sublabel={code !== "unknown" ? code : undefined}
                              count={count}
                              pct={pct}
                            />
                          );
                        })}
                        {regionEntries.length > 8 && (
                          <div className="pt-1 text-[11px] text-ink-faint">
                            +{regionEntries.length - 8} more region{regionEntries.length - 8 === 1 ? "" : "s"}
                          </div>
                        )}
                      </div>
                    )}
                  </Panel>

                  {/* Channel mix */}
                  <Panel title="Traffic by channel">
                    {Object.keys(summary.byChannel).length === 0 ? (
                      <EmptyRow text="No requests yet." />
                    ) : (
                      <div className="flex flex-col gap-2">
                        {Object.entries(summary.byChannel)
                          .sort((a, b) => b[1] - a[1])
                          .map(([channel, count]) => {
                            const maxChannel = Math.max(1, ...Object.values(summary.byChannel));
                            const pct = (count / maxChannel) * 100;
                            return (
                              <BarRow key={channel} label={CHANNEL_LABELS[channel] || channel} count={count} pct={pct} />
                            );
                          })}
                      </div>
                    )}
                  </Panel>
                </div>

                {summary.byVertical && Object.keys(summary.byVertical).length > 0 && (
                  <Panel className="mb-6" title="Volume by vertical">
                    <div className="flex flex-col gap-2">
                      {Object.entries(summary.byVertical)
                        .sort((a, b) => b[1] - a[1])
                        .map(([vertical, count]) => {
                          const maxVerticalCount = Math.max(1, ...Object.values(summary.byVertical));
                          const pct = (count / maxVerticalCount) * 100;
                          return <BarRow key={vertical} label={vertical} capitalize count={count} pct={pct} />;
                        })}
                    </div>
                  </Panel>
                )}
              </div>
            )}

            {!summary && !error && !loading && (
              <div className="text-[13px] text-ink-dim">Loading analytics…</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="animate-fade-in">
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-[74px] animate-pulse rounded-xl border border-border bg-surface" />
        ))}
      </div>
      <div className="h-44 animate-pulse rounded-xl border border-border bg-surface" />
    </div>
  );
}

function EmptyRow({ text }: { text: string }) {
  return <div className="py-4 text-[12px] text-ink-faint">{text}</div>;
}

function BarRow({
  label,
  sublabel,
  count,
  pct,
  capitalize,
}: {
  label: string;
  sublabel?: string;
  count: number;
  pct: number;
  capitalize?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <div className={`w-28 flex-shrink-0 truncate text-[12px] text-ink ${capitalize ? "capitalize" : ""}`}>
        {label}
        {sublabel && <span className="ml-1 text-ink-faint">({sublabel})</span>}
      </div>
      <div className="h-4 flex-1 overflow-hidden rounded bg-void">
        <div className="h-full rounded bg-cyan transition-all" style={{ width: `${pct}%` }} />
      </div>
      <div className="w-11 flex-shrink-0 text-right text-[12px] text-ink-dim">{count.toLocaleString()}</div>
    </div>
  );
}

function Panel({
  title,
  children,
  className = "",
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-xl border border-border bg-surface p-4 shadow-card ${className}`}>
      {title && <h2 className="mb-3 text-[12px] font-semibold uppercase tracking-wide text-ink-dim">{title}</h2>}
      {children}
    </div>
  );
}

function StatCard({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: string;
  tone?: "good" | "warn" | "bad";
  hint?: string;
}) {
  const toneClass = tone === "bad" ? "text-err" : tone === "warn" ? "text-[#ffb84d]" : "text-ink";
  return (
    <div className="rounded-xl border border-border bg-surface px-4 py-3.5 shadow-card transition hover:border-border-strong">
      <div className="mb-1.5 text-[11px] uppercase tracking-wide text-ink-dim">{label}</div>
      <div className={`text-[22px] font-semibold leading-none ${toneClass}`}>{value}</div>
      {hint && <div className="mt-1 text-[10px] text-ink-faint">{hint}</div>}
    </div>
  );
}

function TabButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md px-3.5 py-1.5 text-[13px] transition ${
        active ? "bg-cyan font-semibold text-void" : "text-ink-dim hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}

/** Feature 19's admin surface: configure a per-tenant lead-capture webhook
 *  and browse recently captured leads, without needing curl. Uses the same
 *  admin token as the analytics tab — set once, shared across both. */
function LeadsPanel({ token }: { token: string }) {
  const [config, setConfig] = useState<LeadConfig | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  // Local editable form state, seeded from the loaded config.
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [minTurns, setMinTurns] = useState(2);
  const [enabled, setEnabled] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const qs = token ? `?token=${encodeURIComponent(token)}` : "";
      const [configRes, leadsRes] = await Promise.all([
        fetch(`/api/leads/config${qs}`),
        fetch(`/api/leads${qs}`),
      ]);
      if (!configRes.ok) {
        const body = await configRes.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${configRes.status})`);
      }
      const configData: LeadConfig = await configRes.json();
      setConfig(configData);
      setWebhookUrl(configData.webhookUrl || "");
      setWebhookSecret(""); // never prefilled — write-only field, server masks it too
      setMinTurns(configData.minTurns || 2);
      setEnabled(configData.enabled ?? true);
      if (leadsRes.ok) {
        const leadsData = await leadsRes.json();
        setLeads(leadsData.leads || []);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load lead settings.");
      setConfig(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function save() {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const qs = token ? `?token=${encodeURIComponent(token)}` : "";
      const res = await fetch(`/api/leads/config${qs}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          webhookUrl,
          // Only send the secret if the operator actually typed a new one —
          // leaving it blank means "keep whatever's already saved server-side".
          ...(webhookSecret ? { webhookSecret } : {}),
          minTurns,
          enabled,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Save failed (${res.status})`);
      }
      setSaved(true);
      await load();
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save lead settings.");
    } finally {
      setSaving(false);
    }
  }

  const inputClass =
    "w-full rounded-md border border-border bg-void px-2.5 py-2 text-[13px] text-ink placeholder:text-ink-faint outline-none focus:border-cyan/50";
  const labelClass = "mb-1.5 block text-[12px] text-ink-dim";

  return (
    <div>
      {error && (
        <div className="mb-6 rounded-lg border border-err/40 bg-err-soft px-4 py-3 text-[13px] text-err">
          {error}
        </div>
      )}

      <div className="mb-6 max-w-xl rounded-xl border border-border bg-surface p-5 shadow-card">
        <div className="mb-1 text-[13px] font-semibold">CRM webhook</div>
        <div className="mb-4 text-[12px] text-ink-dim">
          Sends a lead payload to this URL once a conversation crosses the turn
          threshold below. Works with Zapier, Make, HubSpot workflows, or any
          endpoint you control.
        </div>

        <div className="mb-3.5">
          <label className={labelClass}>Webhook URL</label>
          <input
            className={inputClass}
            placeholder="https://hooks.zapier.com/your-hook"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
          />
        </div>

        <div className="mb-3.5">
          <label className={labelClass}>
            Webhook secret{" "}
            <span className="text-ink-faint">(optional — sent as X-Aera-Secret header; leave blank to keep the current one)</span>
          </label>
          <input
            className={inputClass}
            type="password"
            placeholder={config?.webhookSecret ? "••••••••  (already set)" : "none set"}
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
          />
        </div>

        <div className="mb-4 flex gap-4">
          <div className="flex-1">
            <label className={labelClass}>Min turns before capture</label>
            <input
              className={inputClass}
              type="number"
              min={1}
              value={minTurns}
              onChange={(e) => setMinTurns(Math.max(1, Number(e.target.value) || 1))}
            />
          </div>
          <div className="flex flex-1 items-end pb-2">
            <label className="flex cursor-pointer items-center gap-2 text-[13px]">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              Enabled
            </label>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => void save()}
            disabled={saving}
            className="rounded-md bg-cyan px-4.5 py-2 text-[13px] font-medium text-void transition hover:bg-cyan-bright disabled:opacity-70"
          >
            {saving ? "Saving…" : "Save"}
          </button>
          {saved && <span className="text-[12px] text-[#6bd08a]">Saved</span>}
        </div>
      </div>

      <h2 className="mb-3 text-[14px] font-semibold uppercase tracking-wide text-ink-dim">
        Recent leads {leads.length > 0 && <span className="text-ink-faint">({leads.length})</span>}
      </h2>

      {loading && leads.length === 0 && <div className="text-[13px] text-ink-dim">Loading…</div>}

      {!loading && leads.length === 0 && (
        <div className="rounded-xl border border-border bg-surface p-5 text-[13px] text-ink-faint">
          No leads captured yet. They'll show up here once a conversation crosses the turn threshold above.
        </div>
      )}

      {leads.length > 0 && (
        <div className="flex flex-col gap-2">
          {leads.map((lead, i) => (
            <div key={`${lead.sessionId}-${i}`} className="rounded-lg border border-border bg-surface p-3.5">
              <div className="mb-2 flex justify-between">
                <div className="text-[12px] text-ink-dim">
                  {new Date(lead.capturedAt).toLocaleString()} · {lead.turnCount} turns
                  {lead.vertical && lead.vertical !== "none" ? ` · ${lead.vertical}` : ""}
                </div>
                <div
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    lead.delivered ? "bg-[#0f2a1a] text-[#6bd08a]" : "bg-err-soft text-err"
                  }`}
                >
                  {lead.delivered ? "Delivered" : "Not delivered"}
                </div>
              </div>
              {lead.lastMessage && (
                <div className={`text-[13px] text-ink ${lead.notes?.length ? "mb-2" : ""}`}>"{lead.lastMessage}"</div>
              )}
              {lead.notes && lead.notes.length > 0 && (
                <div className="text-[12px] text-ink-dim">Notes: {lead.notes.join(" · ")}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}