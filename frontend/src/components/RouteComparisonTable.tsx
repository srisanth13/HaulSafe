import { useState } from 'react';
import type { RoutePlanResponse } from '../types/routing';
import { evaluateDriveOrWait } from '../utils/driveWaitDecision';
import { estimateFuelCostUsd } from '../utils/forecastTimeline';
import { formatDistance, formatDuration } from '../utils/formatters';

interface RouteComparisonTableProps {
  plan: RoutePlanResponse;
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
}

export function RouteComparisonTable({
  plan,
  selectedRouteId,
  onSelectRoute,
}: RouteComparisonTableProps) {
  const [mpg, setMpg] = useState('6.5');
  const [dieselPrice, setDieselPrice] = useState('3.85');

  const parsedMpg = Number(mpg);
  const parsedDiesel = Number(dieselPrice);

  return (
    <div className="table-section">
      {plan.meta.recommendation?.explanation && (
        <div className="alert-banner alert-info explanation-banner">
          {plan.meta.recommendation.explanation}
        </div>
      )}

      <div className="table-toolbar">
        <h3>Route Comparison</h3>
        <div className="fuel-inputs">
          <label>
            <span>MPG</span>
            <input
              type="number"
              min={2}
              max={15}
              step={0.5}
              value={mpg}
              onChange={(e) => setMpg(e.target.value)}
            />
          </label>
          <label>
            <span>Diesel ($/gal)</span>
            <input
              type="number"
              min={1}
              max={10}
              step={0.05}
              value={dieselPrice}
              onChange={(e) => setDieselPrice(e.target.value)}
            />
          </label>
        </div>
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Route Name</th>
              <th>Distance</th>
              <th>Travel Time</th>
              <th>Traffic Delay</th>
              <th>Congestion</th>
              <th>Highway %</th>
              <th>Severe</th>
              <th>High</th>
              <th>Avg Risk</th>
              <th>Est. Fuel (Est.)</th>
              <th>Est. Toll</th>
              <th>Truck Warnings</th>
              <th>Decision</th>
            </tr>
          </thead>
          <tbody>
            {plan.routes.map((route) => {
              const dist = formatDistance(route.summary.length_meters);
              const rs = route.risk_summary;
              const decision = evaluateDriveOrWait(plan, route);
              const fuelEst = estimateFuelCostUsd(
                route.summary.length_meters,
                parsedMpg,
                parsedDiesel,
              );
              const isSelected = route.id === selectedRouteId;
              const delayMin = Math.round(route.summary.traffic_delay_seconds / 60);
              const warningsCount =
                (route.notices?.length ?? 0) + (route.avoidance_warnings?.length ?? 0);

              return (
                <tr
                  key={route.id}
                  className={isSelected ? 'row-selected' : ''}
                  onClick={() => onSelectRoute(route.id)}
                >
                  <td>
                    <strong>
                      {route.rank ? `#${route.rank} ` : ''}
                      {route.label}
                    </strong>
                    {route.detour_vs_fastest &&
                      (route.detour_vs_fastest.extra_miles > 0 ||
                        route.detour_vs_fastest.extra_minutes > 0) && (
                        <span className="detour-tag">
                          {' '}
                          (+{route.detour_vs_fastest.extra_miles} mi / +
                          {route.detour_vs_fastest.extra_minutes}m)
                        </span>
                      )}
                  </td>
                  <td>{dist.miles}</td>
                  <td>{formatDuration(route.summary.duration_seconds)}</td>
                  <td>{delayMin > 0 ? `+${delayMin}m` : '0m'}</td>
                  <td style={{ textTransform: 'capitalize' }}>
                    {route.summary.congestion_exposure ?? 'low'}
                  </td>
                  <td>
                    {route.summary.highway_percentage != null
                      ? `${route.summary.highway_percentage.toFixed(0)}%`
                      : 'N/A'}
                  </td>
                  <td>{rs ? `${rs.severe_miles.toFixed(1)} mi` : '—'}</td>
                  <td>{rs ? `${rs.high_miles.toFixed(1)} mi` : '—'}</td>
                  <td>{rs ? rs.weighted_avg_risk.toFixed(2) : '—'}</td>
                  <td>{fuelEst !== null ? `~$${fuelEst.toFixed(2)}` : '—'}</td>
                  <td title="Toll cost data not returned by HERE route summary">N/A</td>
                  <td>{warningsCount > 0 ? `${warningsCount} notice(s)` : 'None'}</td>
                  <td>
                    <span
                      className={`decision-chip decision-chip-${
                        decision?.decision ?? 'unable_to_determine'
                      }`}
                    >
                      {decision?.decisionLabel ?? 'Unable to determine'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
