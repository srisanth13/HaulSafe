import type { RoutePlanResponse, TruckRoute } from '../types/routing';
import { buildRouteHeatmapData } from './heatmap';

export type DriveWaitDecisionType = 'drive' | 'wait' | 'unable_to_determine';

export interface RouteWeatherHighlights {
  maxWindMph: number;
  maxRainfallIn: number;
  maxSnowfallIn: number;
  peakHazardSummary: string;
}

export interface DriveWaitEvaluation {
  decision: DriveWaitDecisionType;
  decisionLabel: 'Drive' | 'Wait' | 'Unable to determine';
  selectedRouteLabel: string;
  selectedRouteRank: number | null;
  recommendedRouteId: string | null;
  noTravelMiles: number | null;
  severeMiles: number | null;
  highMiles: number | null;
  weightedAvgRisk: number | null;
  weatherHighlights: RouteWeatherHighlights | null;
  explanation: string;
  disclaimer: string;
}

export const HAULSAFE_DISCLAIMER =
  'Decision-support tool only: HaulSafe is not a substitute for official DOT road restrictions, weather alerts, or driver judgment.';

function extractWeatherHighlights(route: TruckRoute): RouteWeatherHighlights | null {
  const checkpoints = route.checkpoints ?? [];
  if (checkpoints.length === 0) return null;

  let maxWindMph = 0;
  let maxRainfallIn = 0;
  let maxSnowfallIn = 0;

  for (const cp of checkpoints) {
    if (!cp.weather) return null;
    maxWindMph = Math.max(maxWindMph, cp.weather.wind_speed_mph);
    maxRainfallIn = Math.max(maxRainfallIn, cp.weather.rainfall_in);
    maxSnowfallIn = Math.max(maxSnowfallIn, cp.weather.snowfall_in);
  }

  return {
    maxWindMph: Number(maxWindMph.toFixed(1)),
    maxRainfallIn: Number(maxRainfallIn.toFixed(2)),
    maxSnowfallIn: Number(maxSnowfallIn.toFixed(2)),
    peakHazardSummary:
      `Peak wind ${maxWindMph.toFixed(1)} mph · ` +
      `Peak rain ${maxRainfallIn.toFixed(2)} in/hr · ` +
      `Peak snow ${maxSnowfallIn.toFixed(2)} in/hr`,
  };
}

export function evaluateDriveOrWait(
  plan: RoutePlanResponse | null,
  selectedRoute: TruckRoute | null,
): DriveWaitEvaluation | null {
  if (!plan || !selectedRoute) return null;

  const riskSummary = selectedRoute.risk_summary;
  const heatmapResult = buildRouteHeatmapData(selectedRoute);
  const weatherHighlights = extractWeatherHighlights(selectedRoute);
  const selectedRank = selectedRoute.rank ?? null;

  // Never assume Drive or Low risk when risk, heatmap, or weather data is incomplete.
  if (!riskSummary || heatmapResult.status === 'incomplete' || !weatherHighlights) {
    return {
      decision: 'unable_to_determine',
      decisionLabel: 'Unable to determine',
      selectedRouteLabel: selectedRoute.label,
      selectedRouteRank: selectedRank,
      recommendedRouteId: plan.meta.recommendation?.recommended_route_id ?? null,
      noTravelMiles: riskSummary ? riskSummary.no_travel_miles : null,
      severeMiles: riskSummary ? riskSummary.severe_miles : null,
      highMiles: riskSummary ? riskSummary.high_miles : null,
      weightedAvgRisk: riskSummary ? riskSummary.weighted_avg_risk : null,
      weatherHighlights,
      explanation:
        heatmapResult.missingReason ||
        'Weather or risk data is incomplete for this route. HaulSafe cannot recommend Drive without complete forecast coverage.',
      disclaimer: HAULSAFE_DISCLAIMER,
    };
  }

  const allRoutesHaveNoTravel =
    plan.meta.recommendation?.should_wait === true ||
    (plan.routes.length > 0 &&
      plan.routes.every((r) => (r.risk_summary?.no_travel_miles ?? 0) > 0));

  if (allRoutesHaveNoTravel) {
    return {
      decision: 'wait',
      decisionLabel: 'Wait',
      selectedRouteLabel: selectedRoute.label,
      selectedRouteRank: selectedRank,
      recommendedRouteId: null,
      noTravelMiles: riskSummary.no_travel_miles,
      severeMiles: riskSummary.severe_miles,
      highMiles: riskSummary.high_miles,
      weightedAvgRisk: riskSummary.weighted_avg_risk,
      weatherHighlights,
      explanation:
        `All ${plan.routes.length} candidate route(s) contain No Travel conditions ` +
        `(selected route has ${riskSummary.no_travel_miles.toFixed(1)} No Travel mi). ` +
        'No route is recommended—wait until weather conditions improve.',
      disclaimer: HAULSAFE_DISCLAIMER,
    };
  }

  if (riskSummary.no_travel_miles > 0) {
    const recId = plan.meta.recommendation?.recommended_route_id ?? null;
    const recRoute = recId ? plan.routes.find((r) => r.id === recId) : null;
    const recHint = recRoute
      ? ` Switch to Rank #${recRoute.rank ?? 1} (${recRoute.label}) which has 0.0 No Travel miles, or wait.`
      : ' Wait for safer conditions before dispatching.';

    return {
      decision: 'wait',
      decisionLabel: 'Wait',
      selectedRouteLabel: selectedRoute.label,
      selectedRouteRank: selectedRank,
      recommendedRouteId: recId,
      noTravelMiles: riskSummary.no_travel_miles,
      severeMiles: riskSummary.severe_miles,
      highMiles: riskSummary.high_miles,
      weightedAvgRisk: riskSummary.weighted_avg_risk,
      weatherHighlights,
      explanation:
        `Selected route contains ${riskSummary.no_travel_miles.toFixed(1)} miles of No Travel risk ` +
        `and is not safe to drive.${recHint}`,
      disclaimer: HAULSAFE_DISCLAIMER,
    };
  }

  const recId = plan.meta.recommendation?.recommended_route_id ?? null;
  const cautionDetails =
    riskSummary.severe_miles > 0 || riskSummary.high_miles > 0
      ? `Proceed with caution: ${riskSummary.severe_miles.toFixed(1)} Severe mi and ${riskSummary.high_miles.toFixed(1)} High mi.`
      : 'Conditions along this route remain within Low/Moderate thresholds.';

  return {
    decision: 'drive',
    decisionLabel: 'Drive',
    selectedRouteLabel: selectedRoute.label,
    selectedRouteRank: selectedRank,
    recommendedRouteId: recId,
    noTravelMiles: riskSummary.no_travel_miles,
    severeMiles: riskSummary.severe_miles,
    highMiles: riskSummary.high_miles,
    weightedAvgRisk: riskSummary.weighted_avg_risk,
    weatherHighlights,
    explanation: `0.0 No Travel miles (avg risk ${riskSummary.weighted_avg_risk.toFixed(2)}). ${cautionDetails}`,
    disclaimer: HAULSAFE_DISCLAIMER,
  };
}
