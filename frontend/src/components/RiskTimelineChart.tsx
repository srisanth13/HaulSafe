import type { TruckRoute } from '../types/routing';
import { RISK_LEVEL_META } from '../utils/heatmap';

interface RiskTimelineChartProps {
  route: TruckRoute | null;
}

export function RiskTimelineChart({ route }: RiskTimelineChartProps) {
  const checkpoints = route?.checkpoints ?? [];
  if (!route || checkpoints.length < 2) {
    return <p className="table-empty">Select a route with checkpoints to view risk timeline.</p>;
  }

  const width = 560;
  const height = 150;
  const padX = 36;
  const padY = 20;
  const maxMile = Math.max(1, checkpoints[checkpoints.length - 1].distance_miles);

  const points = checkpoints.map((cp) => {
    const x = padX + (cp.distance_miles / maxMile) * (width - padX * 2);
    const level = cp.risk?.level ?? 0;
    const y = height - padY - (level / 4) * (height - padY * 2);
    return { x, y, level, cp };
  });

  const polylineStr = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <div className="timeline-section">
      <h3>Risk Timeline Along Journey</h3>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="risk-timeline-svg"
        role="img"
        aria-label="Route risk level along distance"
      >
        {[0, 1, 2, 3, 4].map((lvl) => {
          const y = height - padY - (lvl / 4) * (height - padY * 2);
          return (
            <g key={lvl}>
              <line
                x1={padX}
                y1={y}
                x2={width - padX}
                y2={y}
                stroke="rgba(148,163,184,0.2)"
                strokeDasharray="3 3"
              />
              <text x={4} y={y + 4} fill="#94a3b8" fontSize="10">
                {RISK_LEVEL_META[lvl]?.label.slice(0, 4)}
              </text>
            </g>
          );
        })}
        <polyline
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2.5"
          points={polylineStr}
        />
        {points.map((p) => (
          <circle
            key={p.cp.index}
            cx={p.x}
            cy={p.y}
            r={4.5}
            fill={RISK_LEVEL_META[p.level]?.color ?? '#94a3b8'}
            stroke="#0f172a"
            strokeWidth="1.5"
          >
            <title>
              {`CP ${p.cp.index + 1} (${p.cp.distance_miles.toFixed(1)} mi): ${p.cp.risk?.label ?? 'Unknown'}`}
            </title>
          </circle>
        ))}
      </svg>
    </div>
  );
}
