import {
  AlertTriangle,
  Clock,
  CloudRain,
  Info,
  MapPin,
  Route,
  Snowflake,
  Wind,
} from 'lucide-react';
import type { RouteCheckpoint, RoutePlanResponse } from '../types/routing';
import {
  formatDistance,
  formatDuration,
  formatRouteSource,
  getRouteColor,
} from '../utils/formatters';

interface RouteListProps {
  plan: RoutePlanResponse | null;
  loading?: boolean;
  selectedRouteId: string | null;
  focusedCheckpointIndex?: number | null;
  onSelectRoute: (routeId: string) => void;
  onSelectCheckpoint?: (checkpoint: RouteCheckpoint) => void;
}

export function RouteList({
  plan,
  loading = false,
  selectedRouteId,
  focusedCheckpointIndex = null,
  onSelectRoute,
  onSelectCheckpoint,
}: RouteListProps) {
  if (loading && !plan) {
    return (
      <div className="empty-state" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <p>Fetching truck-legal routes, ETAs, and hourly weather forecasts...</p>
      </div>
    );
  }

  if (!plan) {
    return (
      <div className="empty-state">
        <Route size={24} />
        <p>
          Enter an origin, destination, cargo weight, departure time, and checkpoint spacing to
          compare up to 3 truck-legal routes.
        </p>
      </div>
    );
  }

  if (plan.routes.length === 0) {
    return (
      <div className="empty-state" role="status">
        <AlertTriangle size={24} />
        <p>
          No truck-legal routes were returned between {plan.origin.label} and{' '}
          {plan.destination.label}. Adjust your locations or avoid-tolls setting and try again.
        </p>
      </div>
    );
  }

  const selectedRoute =
    plan.routes.find((r) => r.id === selectedRouteId) ?? plan.routes[0] ?? null;
  const checkpoints = selectedRoute?.checkpoints ?? [];

  return (
    <div className="route-results">
      <div className="results-header">
        <div>
          <h2>Candidate Routes ({plan.routes.length})</h2>
          <p className="results-corridor">
            {plan.origin.label} → {plan.destination.label}
          </p>
          <p className="results-meta">
            Gross: {plan.meta.total_weight_lb.toLocaleString()} lb (
            {plan.meta.empty_truck_weight_lb.toLocaleString()} lb empty +{' '}
            {plan.meta.cargo_weight_lb.toLocaleString()} lb cargo) · Spacing:{' '}
            {plan.meta.checkpoint_spacing_miles} mi
          </p>
        </div>
      </div>

      {plan.meta.recommendation?.should_wait && plan.meta.recommendation.warning && (
        <div className="alert-banner alert-error" role="alert">
          <AlertTriangle size={16} />
          <span>{plan.meta.recommendation.warning}</span>
        </div>
      )}

      {plan.meta.fallback_used && (
        <div className="alert-banner alert-info">
          <Info size={15} />
          <span>
            Alternative-route fallback active ({plan.meta.fallback_strategies.join(', ')}).
          </span>
        </div>
      )}

      <div className="route-cards">
        {plan.routes.map((route, idx) => {
          const isSelected = route.id === selectedRoute?.id;
          const isRecommended =
            plan.meta.recommendation?.recommended_route_id === route.id;
          const color = getRouteColor(idx);
          const dist = formatDistance(route.summary.length_meters);
          const riskSummary = route.risk_summary;

          return (
            <button
              key={route.id}
              type="button"
              className={`route-card ${isSelected ? 'selected' : ''}`}
              onClick={() => onSelectRoute(route.id)}
              style={{ borderLeftColor: color }}
              aria-pressed={isSelected}
            >
              <div className="route-card-top">
                <div className="route-badges-group">
                  <span className="route-badge" style={{ backgroundColor: color }}>
                    {route.rank ? `Rank #${route.rank}` : `Route ${route.index}`}
                  </span>
                  {isRecommended && (
                    <span className="recommended-pill">Recommended</span>
                  )}
                  {riskSummary && (
                    <span className={`risk-pill risk-${riskSummary.max_risk_level}`}>
                      {riskSummary.max_risk_label}
                    </span>
                  )}
                </div>
                <span className="route-source-pill">{formatRouteSource(route.source)}</span>
              </div>

              <div className="route-title">{route.label}</div>

              <div className="route-metrics">
                <span>
                  <Clock size={14} /> {formatDuration(route.summary.duration_seconds)}
                </span>
                <span>
                  {dist.miles} ({dist.km})
                </span>
              </div>

              {riskSummary && (
                <div className="risk-breakdown">
                  <span>Avg risk: {riskSummary.weighted_avg_risk.toFixed(2)}</span>
                  <span>
                    NT {riskSummary.no_travel_miles.toFixed(1)} · Sev{' '}
                    {riskSummary.severe_miles.toFixed(1)} · High{' '}
                    {riskSummary.high_miles.toFixed(1)} mi
                  </span>
                </div>
              )}

              {route.summary.traffic_delay_seconds > 60 && (
                <div className="traffic-delay">
                  +{formatDuration(route.summary.traffic_delay_seconds)} traffic delay
                </div>
              )}

              {route.notices.length > 0 && (
                <div className="route-notices">
                  {route.notices.slice(0, 2).map((notice, nIdx) => (
                    <div key={`${notice.code}-${nIdx}`} className="notice-item">
                      <AlertTriangle size={12} />
                      <span>{notice.title}</span>
                    </div>
                  ))}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {checkpoints.length > 0 && (
        <div className="checkpoint-panel">
          <h3>
            {selectedRoute?.rank ? `Rank #${selectedRoute.rank}` : `Route ${selectedRoute?.index}`}{' '}
            Checkpoints ({checkpoints.length})
          </h3>
          <div className="checkpoint-list">
            {checkpoints.map((cp) => {
              const isFocused = focusedCheckpointIndex === cp.index;
              return (
                <button
                  key={cp.index}
                  type="button"
                  className={`checkpoint-row checkpoint-btn ${isFocused ? 'focused' : ''}`}
                  onClick={() => onSelectCheckpoint?.(cp)}
                >
                  <div className="checkpoint-top">
                    <span className="checkpoint-mile">
                      <MapPin size={12} />
                      {cp.kind === 'origin'
                        ? 'Start (0.0 mi)'
                        : cp.kind === 'destination'
                          ? `Dest (${cp.distance_miles.toFixed(1)} mi)`
                          : `Mile ${cp.distance_miles.toFixed(0)}`}
                    </span>
                    <span className="checkpoint-eta" title={`UTC: ${cp.eta_utc}`}>
                      {cp.eta_display}
                    </span>
                    {cp.risk && (
                      <span className={`risk-pill risk-${cp.risk.level}`}>
                        {cp.risk.label}
                      </span>
                    )}
                  </div>
                  {cp.weather && (
                    <div className="checkpoint-weather">
                      <span>
                        <Wind size={12} /> {cp.weather.wind_speed_mph.toFixed(1)} mph
                      </span>
                      <span
                        title={`Rain ${cp.weather.rain_in}" + Showers ${cp.weather.showers_in}"`}
                      >
                        <CloudRain size={12} /> {cp.weather.rainfall_in.toFixed(2)} in
                      </span>
                      <span>
                        <Snowflake size={12} /> {cp.weather.snowfall_in.toFixed(2)} in
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
