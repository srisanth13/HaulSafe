import {
  AlertTriangle,
  Crosshair,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DriverGpsPosition, TripTrackingStatus, TruckRoute } from '../types/routing';
import {
  evaluateDriverProgress,
  isSecureGeolocationContext,
  STALE_LOCATION_THRESHOLD_MS,
} from '../utils/driverGps';

interface DriverTripPanelProps {
  route: TruckRoute | null;
  tripStatus: TripTrackingStatus;
  driverPosition: DriverGpsPosition | null;
  gpsError: string | null;
  onStartTrip: () => void;
  onPauseTracking: () => void;
  onResumeTracking: () => void;
  onEndTrip: () => void;
  onCenterOnDriver: () => void;
  onRefreshRemainingWeather?: () => void;
  navEnabled?: boolean;
  onToggleNavigation?: () => void;
}

export function DriverTripPanel({
  route,
  tripStatus,
  driverPosition,
  gpsError,
  onStartTrip,
  onPauseTracking,
  onResumeTracking,
  onEndTrip,
  onCenterOnDriver,
  onRefreshRemainingWeather,
  navEnabled = false,
  onToggleNavigation,
}: DriverTripPanelProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (tripStatus !== 'active') return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 5000);
    return () => window.clearInterval(interval);
  }, [tripStatus]);

  if (!route) return null;

  const progress = driverPosition ? evaluateDriverProgress(driverPosition, route) : null;
  const isStale =
    tripStatus === 'active' &&
    driverPosition !== null &&
    nowMs - driverPosition.timestampMs > STALE_LOCATION_THRESHOLD_MS;
  const secureOk = isSecureGeolocationContext();
  const geoSupported = typeof navigator !== 'undefined' && 'geolocation' in navigator;

  return (
    <section className="driver-trip-panel" aria-label="Live Driver GPS Tracking">
      <div className="driver-trip-header">
        <div className="driver-trip-title">
          <Navigation size={15} className="brand-icon" />
          <strong>Live Driver GPS</strong>
        </div>
        <span className={`gps-status-pill gps-${tripStatus}`}>
          {tripStatus === 'active'
            ? 'Live Tracking'
            : tripStatus === 'paused'
              ? 'Paused'
              : tripStatus === 'ended'
                ? 'Trip Ended'
                : 'Ready'}
        </span>
      </div>

      {tripStatus === 'idle' && (
        <p className="gps-disclosure">
          Uses your browser&apos;s Geolocation API locally to display your truck on the map, track
          remaining weather risk, and detect off-route movement. Precise coordinates are not stored
          or transmitted.
        </p>
      )}

      {(!secureOk || !geoSupported) && (
        <div className="alert-banner alert-error" role="alert">
          <AlertTriangle size={14} />
          <span>
            {!geoSupported
              ? 'Geolocation is not supported by this browser.'
              : 'Live GPS requires HTTPS or localhost (secure context).'}
          </span>
        </div>
      )}

      <div className="driver-trip-controls">
        {(tripStatus === 'idle' || tripStatus === 'ended') && (
          <button
            type="button"
            className="btn-primary trip-btn"
            onClick={onStartTrip}
            disabled={!secureOk || !geoSupported}
          >
            <Play size={14} /> Start Trip
          </button>
        )}
        {tripStatus === 'active' && (
          <button type="button" className="btn-secondary trip-btn" onClick={onPauseTracking}>
            <Pause size={14} /> Pause Tracking
          </button>
        )}
        {tripStatus === 'paused' && (
          <button type="button" className="btn-primary trip-btn" onClick={onResumeTracking}>
            <Play size={14} /> Resume Tracking
          </button>
        )}
        {(tripStatus === 'active' || tripStatus === 'paused') && (
          <button type="button" className="btn-secondary trip-btn" onClick={onEndTrip}>
            <Square size={14} /> End Trip
          </button>
        )}
        {driverPosition && (
          <button
            type="button"
            className="btn-secondary trip-btn"
            onClick={onCenterOnDriver}
            title="Center map on live truck position"
          >
            <Crosshair size={14} /> Center
          </button>
        )}
        {onToggleNavigation && (
          <button
            type="button"
            className={`btn-secondary trip-btn ${navEnabled ? 'active-toggle' : ''}`}
            onClick={onToggleNavigation}
            aria-pressed={navEnabled}
            title={navEnabled ? 'Disable Turn-by-Turn Navigation' : 'Enable Turn-by-Turn Navigation'}
          >
            <Navigation size={14} /> {navEnabled ? 'Disable Navigation' : 'Enable Navigation'}
          </button>
        )}
      </div>

      {gpsError && (
        <div className="alert-banner alert-error" role="alert">
          <AlertTriangle size={14} />
          <span>{gpsError}</span>
        </div>
      )}

      {progress?.offRoute && (
        <div className="alert-banner alert-error" role="alert">
          <AlertTriangle size={14} />
          <span>
            Off-route warning: {progress.distanceFromRouteMiles.toFixed(2)} mi away from planned
            corridor.
          </span>
        </div>
      )}

      {progress?.poorAccuracy && (
        <div className="alert-banner alert-info" role="status">
          <AlertTriangle size={14} />
          <span>
            Poor GPS accuracy (±{Math.round(driverPosition?.accuracyMeters ?? 0)} m). Position may
            be approximate.
          </span>
        </div>
      )}

      {isStale && (
        <div className="alert-banner alert-info" role="status">
          <AlertTriangle size={14} />
          <span>GPS signal stale: no location update in over 30 seconds.</span>
        </div>
      )}

      {driverPosition && progress && (
        <div className="gps-telemetry-grid">
          <div className="decision-metric">
            <span className="metric-key">Coordinates</span>
            <span className="metric-val">
              {driverPosition.lat.toFixed(4)}, {driverPosition.lng.toFixed(4)}
            </span>
          </div>
          <div className="decision-metric">
            <span className="metric-key">Remaining</span>
            <span className="metric-val">{progress.distanceRemainingMiles.toFixed(1)} mi</span>
          </div>
          <div className="decision-metric">
            <span className="metric-key">Accuracy</span>
            <span className="metric-val">±{Math.round(driverPosition.accuracyMeters)} m</span>
          </div>
          <div className="decision-metric">
            <span className="metric-key">Updated</span>
            <span className="metric-val">
              {new Date(driverPosition.timestampMs).toLocaleTimeString()}
            </span>
          </div>
        </div>
      )}

      {progress && progress.remainingWorstRiskLabel && (
        <div className="gps-remaining-risk">
          <span>
            Remaining route risk: <strong>{progress.remainingWorstRiskLabel}</strong> (
            {progress.remainingCheckpoints.length} checkpoint(s) ahead)
          </span>
          {onRefreshRemainingWeather && (
            <button
              type="button"
              className="preset-chip"
              onClick={onRefreshRemainingWeather}
              title="Refresh forecast slider to current elapsed trip hour"
            >
              <RefreshCw size={11} /> Sync Weather
            </button>
          )}
        </div>
      )}
    </section>
  );
}
