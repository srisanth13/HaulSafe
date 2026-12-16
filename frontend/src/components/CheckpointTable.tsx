import type { RouteCheckpoint, TruckRoute } from '../types/routing';
import { formatRiskReasons } from '../utils/forecastTimeline';

interface CheckpointTableProps {
  route: TruckRoute | null;
  focusedCheckpointIndex: number | null;
  onSelectCheckpoint: (cp: RouteCheckpoint) => void;
}

export function CheckpointTable({
  route,
  focusedCheckpointIndex,
  onSelectCheckpoint,
}: CheckpointTableProps) {
  const checkpoints = route?.checkpoints ?? [];
  if (!route || checkpoints.length === 0) {
    return <p className="table-empty">No checkpoints available for this route.</p>;
  }

  return (
    <div className="table-section">
      <h3>
        Checkpoint Weather ({route.rank ? `Rank #${route.rank}` : route.label})
      </h3>
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Distance</th>
              <th>ETA</th>
              <th>Wind / Gust</th>
              <th>Rain</th>
              <th>Snow</th>
              <th>Visibility</th>
              <th>Risk</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {checkpoints.map((cp) => {
              const w = cp.weather;
              const isFocused = focusedCheckpointIndex === cp.index;
              return (
                <tr
                  key={cp.index}
                  className={isFocused ? 'row-selected' : ''}
                  onClick={() => onSelectCheckpoint(cp)}
                >
                  <td>{cp.index + 1}</td>
                  <td>{cp.distance_miles.toFixed(1)} mi</td>
                  <td title={cp.eta_utc}>{cp.eta_display}</td>
                  <td>
                    {w
                      ? `${w.wind_speed_mph.toFixed(1)}${
                          w.wind_gusts_mph != null ? ` / ${w.wind_gusts_mph.toFixed(1)}` : ''
                        } mph`
                      : 'Missing'}
                  </td>
                  <td>{w ? `${w.rainfall_in.toFixed(2)} in` : 'Missing'}</td>
                  <td>{w ? `${w.snowfall_in.toFixed(2)} in` : 'Missing'}</td>
                  <td>
                    {w?.visibility_miles != null ? `${w.visibility_miles.toFixed(1)} mi` : 'N/A'}
                  </td>
                  <td>
                    {cp.risk ? (
                      <span className={`risk-pill risk-${cp.risk.level}`}>
                        {cp.risk.label}
                      </span>
                    ) : (
                      <span className="risk-pill risk-unknown">Unknown</span>
                    )}
                  </td>
                  <td>{cp.risk ? formatRiskReasons(cp) : 'Missing weather data'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
