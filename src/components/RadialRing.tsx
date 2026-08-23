import { useEffect, useMemo, useRef, useState, useCallback } from "react";

interface RadialRingProps {
  isOpen: boolean;
  expandedSegment: string | null;
  onSegmentClick: (segment: string) => void;
  onClose: () => void;
  /** Height 0-1 of the dock, used to push ring upward */
  dockProgress?: number;
}

const SEGMENTS = [
  { id: "Persona", startDeg: 155, endDeg: 225, icon: "\u263A" },
  { id: "Avatar", startDeg: 245, endDeg: 315, icon: "\u25C6" },
  { id: "Voice", startDeg: 335, endDeg: 45, icon: "\u266B" },
  { id: "Interaction", startDeg: 65, endDeg: 135, icon: "\u21C4" },
] as const;

const SIZE = 220;
const CX = SIZE / 2;
const CY = SIZE / 2;
const R = 88;
const STROKE_W = 4;

function toRad(deg: number) { return (deg * Math.PI) / 180; }
function arcEndpoint(cx: number, cy: number, r: number, deg: number) {
  return { x: cx + r * Math.cos(toRad(deg)), y: cy + r * Math.sin(toRad(deg)) };
}
function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  let span = endDeg - startDeg;
  if (span <= 0) span += 360;
  const sweep = span > 180 ? 1 : 0;
  const s = arcEndpoint(cx, cy, r, startDeg);
  const e = arcEndpoint(cx, cy, r, endDeg);
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${sweep} 1 ${e.x} ${e.y}`;
}
function describeArcClosed(cx: number, cy: number, r: number, startDeg: number, endDeg: number, thickness: number): string {
  let span = endDeg - startDeg;
  if (span <= 0) span += 360;
  const sweep = span > 180 ? 1 : 0;
  const outerStart = arcEndpoint(cx, cy, r + thickness / 2, startDeg);
  const outerEnd = arcEndpoint(cx, cy, r + thickness / 2, endDeg);
  const innerStart = arcEndpoint(cx, cy, r - thickness / 2, startDeg);
  const innerEnd = arcEndpoint(cx, cy, r - thickness / 2, endDeg);
  return `M ${outerStart.x} ${outerStart.y} A ${r + thickness / 2} ${r + thickness / 2} 0 ${sweep} 1 ${outerEnd.x} ${outerEnd.y} L ${innerEnd.x} ${innerEnd.y} A ${r - thickness / 2} ${r - thickness / 2} 0 ${sweep} 0 ${innerStart.x} ${innerStart.y} Z`;
}
function midDeg(start: number, end: number) {
  let span = end - start;
  if (span <= 0) span += 360;
  return start + span / 2;
}

export function RadialRing({ isOpen, expandedSegment, onSegmentClick, onClose, dockProgress = 0 }: RadialRingProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    if (!isOpen) return;
    let running = true;
    const start = performance.now();
    function loop(now: number) {
      if (!running) return;
      setTick(((now - start) % 10000) / 10000);
      rafRef.current = requestAnimationFrame(loop);
    }
    rafRef.current = requestAnimationFrame(loop);
    return () => { running = false; cancelAnimationFrame(rafRef.current); };
  }, [isOpen]);

  const activeSeg = expandedSegment ?? hovered;

  // Push ring upward when dock is open, and fade/shrink it out of the way
  // entirely once the dock covers most of the screen so it never sits on
  // top of the transcript text.
  const dockOffset = dockProgress > 0.15 ? dockProgress * 420 : 0;
  const bottomPos = Math.max(60, 12 * 16 - dockOffset); // 12% in px minus dock offset
  const hiddenByDock = dockProgress > 0.55;

  // Orbiting light
  const orbitAngle = tick * 360;
  const orbitX = CX + R * Math.cos(toRad(orbitAngle));
  const orbitY = CY + R * Math.sin(toRad(orbitAngle));

  // Compute the arc path on the ring's stroke center (R) for the traveling light

  const arcPaths = useMemo(
    () => SEGMENTS.map((seg) => ({
      ...seg,
      d: describeArcClosed(CX, CY, R, seg.startDeg, seg.endDeg, STROKE_W),
      strokeD: describeArc(CX, CY, R, seg.startDeg, seg.endDeg),
      mid: midDeg(seg.startDeg, seg.endDeg),
    })),
    [],
  );

  const handleArcClick = useCallback((id: string) => onSegmentClick(id), [onSegmentClick]);

  return (
    <div
      className="pointer-events-none fixed left-1/2 z-[95]"
      style={{
        bottom: bottomPos,
        transform: `translateX(-50%) scale(${isOpen && !hiddenByDock ? 1 : 0.5})`,
        opacity: isOpen && !hiddenByDock ? 1 : 0,
        pointerEvents: hiddenByDock ? "none" : undefined,
        transition: "opacity 0.35s cubic-bezier(.16,1,.3,1), transform 0.45s cubic-bezier(.34,1.56,.64,1), bottom 0.5s cubic-bezier(.16,1,.3,1)",
      }}
    >
      <div className="pointer-events-auto relative">
        {/* Outer glass halo */}
        <div
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none"
          style={{
            width: SIZE + 30, height: SIZE + 30,
            background: "radial-gradient(circle, var(--aera-border) 40%, transparent 70%)",
            filter: "blur(8px)",
          }}
        />

        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} className="block overflow-visible">
          <defs>
            <filter id="rg-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="rg-soft-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="3" />
            </filter>
            {/* Glass fill gradient for arcs */}
            {SEGMENTS.map((seg) => (
              <linearGradient key={seg.id} id={`arc-fill-${seg.id}`}
                x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="var(--aera-border-strong)" />
                <stop offset="100%" stopColor="var(--aera-border)" />
              </linearGradient>
            ))}
          </defs>

          {/* Background ring track */}
          <circle cx={CX} cy={CY} r={R} fill="none" stroke="var(--aera-border)" strokeWidth={STROKE_W + 6} />

          {/* Glass-filled arc segments */}
          {arcPaths.map((seg) => {
            const isActive = activeSeg === seg.id;
            const isExpanded = expandedSegment === seg.id;
            return (
              <g key={seg.id}>
                {/* Glass fill */}
                <path
                  d={seg.d}
                  fill={`url(#arc-fill-${seg.id})`}
                  stroke="none"
                  opacity={isActive ? 0.9 : 0.5}
                  style={{ transition: "opacity 0.25s ease" }}
                />
                {/* Glow layer (wider, softer) — shown on hover, and stronger while expanded */}
                {(isActive || isExpanded) && (
                  <path
                    d={seg.d}
                    fill="none"
                    stroke="var(--aera-border-strong)"
                    strokeWidth={isExpanded ? STROKE_W + 8 : STROKE_W + 4}
                    strokeLinecap="round"
                    filter="url(#rg-soft-glow)"
                    style={{ pointerEvents: "none", transition: "stroke-width 0.3s cubic-bezier(.16,1,.3,1)" }}
                  />
                )}
                {/* Main arc stroke */}
                <path
                  d={seg.d}
                  fill="none"
                  stroke={isExpanded ? "rgb(var(--aera-ink))" : isActive ? "rgb(var(--aera-ink))" : "var(--aera-border-strong)"}
                  strokeWidth={isExpanded ? STROKE_W + 2 : isActive ? STROKE_W + 1 : STROKE_W}
                  strokeLinecap="round"
                  filter={isActive || isExpanded ? "url(#rg-glow)" : undefined}
                  style={{
                    cursor: "pointer",
                    transition: "stroke 0.25s ease, stroke-width 0.25s ease",
                    pointerEvents: "stroke",
                  }}
                  onMouseEnter={() => setHovered(seg.id)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => handleArcClick(seg.id)}
                />
                {/* Segment label ON the arc */}
                <text
                  x={CX + (R) * Math.cos(toRad(seg.mid))}
                  y={CY + (R) * Math.sin(toRad(seg.mid))}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={isActive ? "rgb(var(--aera-ink))" : "rgb(var(--aera-ink) / 0.58)"}
                  style={{
                    fontSize: 9,
                    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                    textTransform: "uppercase",
                    letterSpacing: "0.14em",
                    transition: "fill 0.25s ease, font-size 0.2s ease",
                    pointerEvents: "none",
                    userSelect: "none",
                    fontWeight: isActive ? 600 : 400,
                  }}
                >
                  {seg.id}
                </text>
              </g>
            );
          })}

          {/* Traveling light along the full ring path */}
          {isOpen && (
            <>
              {/* Light glow trail */}
              <circle cx={orbitX} cy={orbitY} r={5} fill="var(--aera-border-strong)" filter="url(#rg-soft-glow)" />
              {/* Light core */}
              <circle cx={orbitX} cy={orbitY} r={2.5} fill="rgb(var(--aera-ink))" opacity={0.95} />
            </>
          )}

          {/* Inner decorative ring */}
          <circle cx={CX} cy={CY} r={R - 20} fill="none" stroke="var(--aera-border)" strokeWidth={0.5} />
        </svg>

        {/* Close button (center) */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings ring"
          className="absolute left-1/2 top-1/2 z-10 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-ink/[0.10] bg-ink/[0.04] font-mono text-[0.6rem] text-ink-faint backdrop-blur-xl transition-all duration-300 hover:border-ink/[0.25] hover:bg-ink/[0.08] hover:text-ink"
          style={{ boxShadow: "0 0 20px rgba(0,0,0,0.4), inset 0 1px 0 var(--aera-glass-border)" }}
        >
          &#x2715;
        </button>

        {/* Expanded segment card */}
        {expandedSegment && (
          <div
            className="absolute left-1/2 z-20 w-56 -translate-x-1/2 rounded-2xl border border-ink/[0.10] p-4 backdrop-blur-2xl"
            style={{
              bottom: SIZE / 2 + 24,
              background: "var(--aera-glass-bg)",
              boxShadow: "0 24px 80px rgba(0,0,0,0.6), 0 0 1px var(--aera-border), inset 0 1px 0 var(--aera-glass-border)",
              opacity: expandedSegment ? 1 : 0,
              transform: `translateX(-50%) translateY(${expandedSegment ? "0" : "8px"})`,
              transition: "opacity 0.3s cubic-bezier(.16,1,.3,1), transform 0.35s cubic-bezier(.34,1.56,.64,1)",
              pointerEvents: expandedSegment ? "auto" : "none",
            }}
          >
            <p className="mb-1 font-mono text-[0.6rem] uppercase tracking-[0.18em] text-ink-faint">
              {expandedSegment}
            </p>
            <div className="h-px w-full bg-ink/[0.06]" />
            <p className="mt-2 text-[0.7rem] leading-relaxed text-ink-dim">
              Configure {expandedSegment.toLowerCase()} settings
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
