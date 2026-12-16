import { AlertTriangle, CheckCircle2, OctagonAlert, ShieldAlert } from 'lucide-react';
import type { NwsAlertsMeta, TruckRoute } from '../types/routing';
import { generateRouteAlerts } from '../utils/forecastTimeline';

interface AlertsPanelProps {
  route: TruckRoute | null;
  nwsAlerts?: NwsAlertsMeta;
}

export function AlertsPanel({ route, nwsAlerts }: AlertsPanelProps) {
  if (!route) return null;

  const alerts = generateRouteAlerts(route);
  const activeNws = nwsAlerts?.alerts ?? [];

  return (
    <div className="alerts-panel">
      <h3>Route Weather &amp; Restriction Alerts ({alerts.length})</h3>
      {alerts.length === 0 ? (
        <div className="alert-banner alert-ok">
          <CheckCircle2 size={15} />
          <span>No High, Severe, No Travel, or avoidance alerts on this route.</span>
        </div>
      ) : (
        <div className="alerts-list">
          {alerts.map((alert, idx) => (
            <div
              key={idx}
              className={`alert-banner ${
                alert.severity === 'no_travel' || alert.severity === 'severe'
                  ? 'alert-error'
                  : 'alert-info'
              }`}
            >
              {alert.severity === 'no_travel' ? (
                <OctagonAlert size={15} />
              ) : (
                <AlertTriangle size={15} />
              )}
              <span>{alert.message}</span>
            </div>
          ))}
        </div>
      )}

      {nwsAlerts && (
        <div className="nws-alerts-section">
          <div className="nws-alerts-header">
            <h4>
              <ShieldAlert size={14} /> US NWS Active Alerts ({activeNws.length})
            </h4>
            <span className="nws-freshness">
              {new Date(nwsAlerts.fetched_at_utc).toLocaleTimeString()}
            </span>
          </div>
          <p className="nws-coverage-note">{nwsAlerts.coverage_note}</p>
          {nwsAlerts.status === 'unavailable' && nwsAlerts.error ? (
            <div className="alert-banner alert-info">
              <AlertTriangle size={14} />
              <span>NWS alerts temporarily unavailable: {nwsAlerts.error}</span>
            </div>
          ) : activeNws.length === 0 ? (
            <div className="alert-banner alert-ok">
              <CheckCircle2 size={14} />
              <span>No active NWS watches or warnings along sampled US corridor points.</span>
            </div>
          ) : (
            <div className="alerts-list">
              {activeNws.map((item) => (
                <div
                  key={item.id}
                  className={`alert-banner ${
                    item.severity === 'Extreme' || item.severity === 'Severe'
                      ? 'alert-error'
                      : 'alert-info'
                  }`}
                >
                  <OctagonAlert size={14} />
                  <div>
                    <strong>
                      {item.event} ({item.severity})
                    </strong>
                    <div>{item.headline}</div>
                    {item.expires && (
                      <div className="nws-meta-line">
                        Expires: {new Date(item.expires).toLocaleString()}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
