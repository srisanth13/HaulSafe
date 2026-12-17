import { Clock } from 'lucide-react';
import { useState } from 'react';
import type { RoutePlanResponse, TruckRoute } from '../types/routing';
import {
  computeRouteEtaBreakdown,
  computeVehicleLoadEtaScenarios,
} from '../utils/etaScenarios';
import { formatDuration } from '../utils/formatters';

interface EtaScenariosPanelProps {
  plan: RoutePlanResponse | null;
  selectedRoute: TruckRoute | null;
  onSelectRoute: (routeId: string) => void;
}

export function EtaScenariosPanel({
  plan,
  selectedRoute,
  onSelectRoute,
}: EtaScenariosPanelProps) {
  const [vehicleFilter, setVehicleFilter] = useState<string>('all');

  if (!plan || !selectedRoute) return null;

  const breakdown = computeRouteEtaBreakdown(plan, selectedRoute);
  const scenarios = computeVehicleLoadEtaScenarios(plan, selectedRoute);
  const vehicleNames = Array.from(new Set(scenarios.map((s) => s.vehicleLabel)));
  const visibleScenarios =
    vehicleFilter === 'all'
      ? scenarios
      : scenarios.filter((s) => s.vehicleLabel === vehicleFilter);

  return (
    <div className="eta-scenarios-panel">
      <div className="table-toolbar">
        <h3>
          <Clock size={14} /> ETA Breakdown &amp; Vehicle/Load Scenarios
        </h3>
      </div>

      <div className="eta-summary-grid">
        <div className="decision-metric">
          <span className="metric-key">Departure</span>
          <span className="metric-val">{breakdown.departureDisplay}</span>
        </div>
        <div className="decision-metric">
          <span className="metric-key">Free-Flow ETA</span>
          <span className="metric-val">
            {breakdown.freeFlowEtaDisplay} ({formatDuration(breakdown.freeFlowDurationSec)})
          </span>
        </div>
        <div className="decision-metric">
          <span className="metric-key">HERE Traffic ETA</span>
          <span className="metric-val">
            {breakdown.trafficEtaDisplay} (+{breakdown.trafficDelayMin}m)
          </span>
        </div>
        <div className="decision-metric">
          <span className="metric-key">Weather-Adj. ETA</span>
          <span className="metric-val">
            {breakdown.weatherEtaDisplay}
            {!breakdown.hasNoTravel && breakdown.weatherDelayMin > 0
              ? ` (+${breakdown.weatherDelayMin}m)`
              : ''}
          </span>
        </div>
      </div>

      {plan.routes.length > 1 && (
        <div className="eta-routes-mini">
          <span className="field-label">All Candidate Routes (Current Vehicle &amp; Load)</span>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Route</th>
                  <th>Traffic ETA</th>
                  <th>Weather-Adj. ETA</th>
                  <th>Duration</th>
                </tr>
              </thead>
              <tbody>
                {plan.routes.map((r) => {
                  const b = computeRouteEtaBreakdown(plan, r);
                  const active = r.id === selectedRoute.id;
                  return (
                    <tr
                      key={r.id}
                      className={active ? 'row-selected' : ''}
                      onClick={() => onSelectRoute(r.id)}
                    >
                      <td>#{r.rank ?? r.index} {r.label}</td>
                      <td>{b.trafficEtaDisplay}</td>
                      <td>{b.weatherEtaDisplay}</td>
                      <td>{formatDuration(b.weatherAdjustedDurationSec)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="eta-filter-row" role="group" aria-label="Filter ETA scenarios by vehicle">
        <button
          type="button"
          className={`preset-chip ${vehicleFilter === 'all' ? 'active' : ''}`}
          onClick={() => setVehicleFilter('all')}
        >
          All Vehicles
        </button>
        {vehicleNames.map((name) => (
          <button
            key={name}
            type="button"
            className={`preset-chip ${vehicleFilter === name ? 'active' : ''}`}
            onClick={() => setVehicleFilter(name)}
          >
            {name}
          </button>
        ))}
      </div>

      <div className="table-scroll">
        <table className="data-table" aria-label="Vehicle and cargo load ETA scenarios">
          <thead>
            <tr>
              <th>Vehicle Type</th>
              <th>Cargo Load</th>
              <th>Gross</th>
              <th>Travel Time</th>
              <th>Est. Arrival (ETA)</th>
              <th>Risk / Load</th>
            </tr>
          </thead>
          <tbody>
            {visibleScenarios.map((sc) => (
              <tr
                key={sc.id}
                className={sc.isCurrentConfig ? 'row-selected' : ''}
                title={sc.statusNote}
              >
                <td>
                  {sc.vehicleLabel}
                  {sc.isCurrentConfig ? ' (Current)' : ''}
                </td>
                <td>{sc.cargoLabel}</td>
                <td>{sc.grossWeightLb.toLocaleString()} lb</td>
                <td>{sc.estimatedDurationText}</td>
                <td>{sc.estimatedArrivalDisplay}</td>
                <td>
                  <span
                    className={`risk-badge risk-badge-${sc.weatherLoadStatus
                      .toLowerCase()
                      .replace(/\s+/g, '-')}`}
                  >
                    {sc.weatherLoadStatus}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="gps-disclosure">
        HERE Traffic ETA uses live HERE Routing v8 truck travel time for your configured vehicle;
        other vehicle/weight/weather scenarios are estimated projections from route distance,
        gross weight, and forecast risk.
      </p>
    </div>
  );
}
