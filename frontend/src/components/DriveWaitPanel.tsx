import { CheckCircle2, Clock, CloudLightning, HelpCircle, OctagonAlert } from 'lucide-react';
import type { RoutePlanResponse } from '../types/routing';
import { evaluateDriveOrWait } from '../utils/driveWaitDecision';
import { findBestDepartureWindow } from '../utils/forecastTimeline';

interface DriveWaitPanelProps {
  plan: RoutePlanResponse | null;
  selectedRouteId: string | null;
  onPreviewOffset?: (offsetHours: number) => void;
}

export function DriveWaitPanel({ plan, selectedRouteId, onPreviewOffset }: DriveWaitPanelProps) {
  if (!plan || plan.routes.length === 0) {
    return null;
  }

  const selectedRoute =
    plan.routes.find((r) => r.id === selectedRouteId) ?? plan.routes[0] ?? null;
  const evaluation = evaluateDriveOrWait(plan, selectedRoute);
  if (!evaluation) {
    return null;
  }

  const bestWindow = findBestDepartureWindow(selectedRoute);

  const DecisionIcon =
    evaluation.decision === 'drive'
      ? CheckCircle2
      : evaluation.decision === 'wait'
        ? OctagonAlert
        : HelpCircle;

  return (
    <section
      className={`decision-panel decision-${evaluation.decision}`}
      aria-label="Drive or Wait decision"
    >
      <div className="decision-header">
        <div className="decision-badge-row">
          <DecisionIcon size={18} />
          <span className="decision-label">{evaluation.decisionLabel}</span>
        </div>
        <span className="decision-route-tag">
          {evaluation.selectedRouteRank ? `Rank #${evaluation.selectedRouteRank}` : 'Selected'} ·{' '}
          {evaluation.selectedRouteLabel}
        </span>
      </div>

      <div className="decision-metrics-grid">
        <div className="decision-metric">
          <span className="metric-key">No Travel</span>
          <span className="metric-val">
            {evaluation.noTravelMiles !== null ? `${evaluation.noTravelMiles.toFixed(1)} mi` : '—'}
          </span>
        </div>
        <div className="decision-metric">
          <span className="metric-key">Severe</span>
          <span className="metric-val">
            {evaluation.severeMiles !== null ? `${evaluation.severeMiles.toFixed(1)} mi` : '—'}
          </span>
        </div>
        <div className="decision-metric">
          <span className="metric-key">High</span>
          <span className="metric-val">
            {evaluation.highMiles !== null ? `${evaluation.highMiles.toFixed(1)} mi` : '—'}
          </span>
        </div>
        <div className="decision-metric">
          <span className="metric-key">Avg Risk</span>
          <span className="metric-val">
            {evaluation.weightedAvgRisk !== null ? evaluation.weightedAvgRisk.toFixed(2) : '—'}
          </span>
        </div>
      </div>

      {evaluation.weatherHighlights && (
        <div className="decision-weather">
          <CloudLightning size={13} />
          <span>{evaluation.weatherHighlights.peakHazardSummary}</span>
        </div>
      )}

      {bestWindow && (
        <div className="departure-window-bar">
          <span className="departure-window-text">
            <Clock size={12} /> Best 48h window: <strong>{bestWindow.label}</strong> (avg risk{' '}
            {bestWindow.avgRiskScore.toFixed(2)})
          </span>
          {onPreviewOffset && (
            <button
              type="button"
              className="preset-chip"
              onClick={() => onPreviewOffset(bestWindow.offsetHours)}
            >
              Preview +{bestWindow.offsetHours}h
            </button>
          )}
        </div>
      )}

      <p className="decision-explanation">{evaluation.explanation}</p>
      <p className="decision-disclaimer">{evaluation.disclaimer}</p>
    </section>
  );
}
