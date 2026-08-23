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
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load analytics.");
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const maxTurns = summary ? Math.max(1, ...summary.byDay.map((d) => d.turns)) : 1;

  return (
    <div style={{ minHeight: "100vh", background: "#0b0d10", color: "#e8eaed", fontFamily: "ui-sans-serif, system-ui, sans-serif", padding: "32px" }}>
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 24 }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, letterSpacing: "0.02em" }}>Aera — Analytics</h1>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="password"
              placeholder="Admin token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              style={{ background: "#1a1d21", border: "1px solid #2a2e33", borderRadius: 6, padding: "6px 10px", color: "#e8eaed", fontSize: 13 }}
            />
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              style={{ background: "#1a1d21", border: "1px solid #2a2e33", borderRadius: 6, padding: "6px 10px", color: "#e8eaed", fontSize: 13 }}
            >
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
            </select>
            <button
              onClick={() => void load()}
              style={{ background: "#2563eb", border: "none", borderRadius: 6, padding: "6px 14px", color: "white", fontSize: 13, cursor: "pointer" }}
            >
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>

        {error && (
          <div style={{ background: "#3a1a1a", border: "1px solid #5a2a2a", borderRadius: 8, padding: 16, marginBottom: 24, color: "#ff9b9b", fontSize: 13 }}>
            {error}
          </div>
        )}

        {summary && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, marginBottom: 32 }}>
              <StatCard label="Total conversations" value={summary.totalTurns.toLocaleString()} />
              <StatCard label="Unique sessions" value={summary.totalSessions.toLocaleString()} />
              <StatCard label="Unique devices" value={summary.totalDevices.toLocaleString()} />
              <StatCard label="Avg response time" value={summary.avgResponseTimeMs ? `${summary.avgResponseTimeMs}ms` : "—"} />
              <StatCard label="Error rate" value={`${(summary.errorRate * 100).toFixed(1)}%`} accent={summary.errorRate > 0.05 ? "#ff6b6b" : undefined} />
              <StatCard label="RAG-grounded replies" value={`${(summary.groundedRate * 100).toFixed(1)}%`} />
              <StatCard label="Flagged for review" value={`${(summary.flaggedRate * 100).toFixed(1)}%`} accent={summary.flaggedRate > 0 ? "#ffb84d" : undefined} />
            </div>

            {Object.keys(summary.flaggedCategoryCounts).length > 0 && (
              <div style={{ marginBottom: 32, background: "#1a1508", border: "1px solid #4a3a1a", borderRadius: 8, padding: 16 }}>
                <div style={{ fontSize: 12, color: "#ffb84d", marginBottom: 8, fontWeight: 600 }}>Flagged categories (moderation)</div>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                  {Object.entries(summary.flaggedCategoryCounts).map(([cat, count]) => (
                    <div key={cat} style={{ fontSize: 13 }}>
                      <span style={{ color: "#9aa0a6" }}>{cat}:</span> <span style={{ fontWeight: 600 }}>{count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {summary.byVertical && Object.keys(summary.byVertical).length > 0 && (
              <div style={{ marginBottom: 32, background: "#151719", border: "1px solid #2a2e33", borderRadius: 8, padding: 16 }}>
                <div style={{ fontSize: 12, color: "#9aa0a6", marginBottom: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                  Volume by vertical
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {Object.entries(summary.byVertical)
                    .sort((a, b) => b[1] - a[1])
                    .map(([vertical, count]) => {
                      const maxVerticalCount = Math.max(1, ...Object.values(summary.byVertical));
                      const pct = (count / maxVerticalCount) * 100;
                      return (
                        <div key={vertical} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <div style={{ width: 90, fontSize: 12, color: "#e8eaed", textTransform: "capitalize", flexShrink: 0 }}>{vertical}</div>
                          <div style={{ flex: 1, background: "#0b0d10", borderRadius: 4, overflow: "hidden", height: 16 }}>
                            <div style={{ width: `${pct}%`, height: "100%", background: "#2563eb", borderRadius: 4 }} />
                          </div>
                          <div style={{ width: 44, textAlign: "right", fontSize: 12, color: "#9aa0a6", flexShrink: 0 }}>{count.toLocaleString()}</div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            <h2 style={{ fontSize: 14, fontWeight: 600, marginBottom: 12, color: "#9aa0a6", textTransform: "uppercase", letterSpacing: "0.06em" }}>
              Daily volume
            </h2>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 140, borderBottom: "1px solid #2a2e33", paddingBottom: 4 }}>
              {summary.byDay.map((d) => (
                <div key={d.day} title={`${d.day}: ${d.turns} turns, ${d.errors} errors`} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                  <div
                    style={{
                      width: "100%",
                      maxWidth: 28,
                      height: Math.max(2, (d.turns / maxTurns) * 120),
                      background: d.errors > 0 ? "linear-gradient(to top, #ff6b6b33, #2563eb)" : "#2563eb",
                      borderRadius: "3px 3px 0 0",
                    }}
                  />
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
              {summary.byDay.map((d) => (
                <div key={d.day} style={{ flex: 1, textAlign: "center", fontSize: 9, color: "#6b7075" }}>
                  {d.day.slice(5)}
                </div>
              ))}
            </div>
          </>
        )}

        {!summary && !error && <div style={{ color: "#9aa0a6", fontSize: 13 }}>Loading analytics…</div>}
      </div>
    </div>
  );
}

function StatCard({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div style={{ background: "#151719", border: "1px solid #2a2e33", borderRadius: 10, padding: "14px 16px" }}>
      <div style={{ fontSize: 11, color: "#9aa0a6", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color: accent || "#e8eaed" }}>{value}</div>
    </div>
  );
}
