import { describe, expect, it } from 'vitest';
import type { RoutePlanResponse, TruckRoute } from '../types/routing';
import { evaluateDriveOrWait, HAULSAFE_DISCLAIMER } from './driveWaitDecision';

function makeScoredRoute(
  id: string,
  rank: number,
  noTravelMiles: number,
  windMph = 18,
): TruckRoute {
  const maxLevel = noTravelMiles > 0 ? 4 : 1;
  const maxLabel = noTravelMiles > 0 ? 'No Travel' : 'Moderate';
  return {
    id,
    index: rank,
    rank,
    label: `Route ${id}`,
    source: 'here_primary',
    summary: {
      duration_seconds: 7200,
      base_duration_seconds: 7200,
      traffic_delay_seconds: 0,
      length_meters: 80467,
    },
    bbox: [-87.6, 41.8, -86.6, 41.8],
    point_count: 2,
    geometry: {
      type: 'LineString',
      coordinates: [
        [-87.6, 41.8],
        [-86.6, 41.8],
      ],
    },
    notices: [],
    checkpoints: [
      {
        index: 0,
        kind: 'origin',
        lng: -87.6,
        lat: 41.8,
        distance_miles: 0,
        progress_ratio: 0,
        elapsed_seconds: 0,
        eta_utc: '2026-12-20T14:00:00Z',
        eta_local: '2026-12-20T08:00:00-06:00',
        eta_display: 'Dec 20, 08:00 AM',
        timezone: 'UTC-06:00',
        weather: {
          forecast_time_utc: '2026-12-20T14:00:00Z',
          wind_speed_mph: windMph,
          rain_in: 0.12,
          showers_in: 0.0,
          rainfall_in: 0.12,
          snowfall_in: 0.0,
          units: {
            wind_speed: 'mph',
            rain: 'inch',
            showers: 'inch',
            rainfall: 'inch',
            snowfall: 'inch',
          },
        },
        risk: {
          level: maxLevel,
          label: maxLabel,
          components: { wind: maxLevel, rain: 1, snow: 0, load_restriction: 0 },
          driving_factors: ['wind'],
        },
      },
      {
        index: 1,
        kind: 'destination',
        lng: -86.6,
        lat: 41.8,
        distance_miles: 50,
        progress_ratio: 1,
        elapsed_seconds: 7200,
        eta_utc: '2026-12-20T16:00:00Z',
        eta_local: '2026-12-20T10:00:00-06:00',
        eta_display: 'Dec 20, 10:00 AM',
        timezone: 'UTC-06:00',
        weather: {
          forecast_time_utc: '2026-12-20T16:00:00Z',
          wind_speed_mph: 12,
          rain_in: 0.0,
          showers_in: 0.0,
          rainfall_in: 0.0,
          snowfall_in: 0.0,
          units: {
            wind_speed: 'mph',
            rain: 'inch',
            showers: 'inch',
            rainfall: 'inch',
            snowfall: 'inch',
          },
        },
        risk: {
          level: 0,
          label: 'Low',
          components: { wind: 0, rain: 0, snow: 0, load_restriction: 0 },
          driving_factors: [],
        },
      },
    ],
    segments: [
      {
        index: 0,
        start_checkpoint_index: 0,
        end_checkpoint_index: 1,
        start_mile: 0,
        end_mile: 50,
        distance_miles: 50,
        risk_level: maxLevel,
        risk_label: maxLabel,
      },
    ],
    risk_summary: {
      max_risk_level: maxLevel,
      max_risk_label: maxLabel,
      weighted_avg_risk: maxLevel,
      total_miles: 50,
      no_travel_miles: noTravelMiles,
      severe_miles: 0,
      high_miles: 0,
      moderate_miles: noTravelMiles > 0 ? 0 : 50,
      low_miles: 0,
      miles_by_risk: {},
    },
  };
}

function makePlan(routes: TruckRoute[], shouldWait = false): RoutePlanResponse {
  return {
    origin: { label: 'Chicago, IL', lat: 41.8, lng: -87.6, source: 'here_geocode' },
    destination: { label: 'South Bend, IN', lat: 41.8, lng: -86.6, source: 'here_geocode' },
    bbox: [-87.6, 41.8, -86.6, 41.8],
    routes,
    meta: {
      route_count: routes.length,
      max_routes_requested: 3,
      fallback_used: false,
      fallback_strategies: [],
      warnings: [],
      empty_truck_weight_lb: 35000,
      cargo_weight_lb: 20000,
      total_weight_lb: 55000,
      gross_weight_kg: 24948,
      departure_time: '2026-12-20T08:00:00-06:00',
      checkpoint_spacing_miles: 25,
      recommendation: {
        recommended_route_id: shouldWait ? null : routes[0]?.id ?? null,
        should_wait: shouldWait,
        warning: shouldWait ? 'Wait for safer weather.' : null,
      },
      provider: 'HERE Routing API v8',
      transport_mode: 'truck',
    },
  };
}

describe('evaluateDriveOrWait', () => {
  it('recommends Drive when selected route has zero No Travel miles', () => {
    const safeRoute = makeScoredRoute('r1', 1, 0, 22);
    const plan = makePlan([safeRoute], false);

    const res = evaluateDriveOrWait(plan, safeRoute);
    expect(res?.decision).toBe('drive');
    expect(res?.decisionLabel).toBe('Drive');
    expect(res?.weatherHighlights?.maxWindMph).toBe(22);
    expect(res?.disclaimer).toBe(HAULSAFE_DISCLAIMER);
  });

  it('updates decision from Drive to Wait when switching to a route with No Travel miles', () => {
    const safeRoute = makeScoredRoute('r1', 1, 0, 20);
    const noTravelRoute = makeScoredRoute('r2', 2, 50, 62);
    const plan = makePlan([safeRoute, noTravelRoute], false);

    const driveEval = evaluateDriveOrWait(plan, safeRoute);
    const waitEval = evaluateDriveOrWait(plan, noTravelRoute);

    expect(driveEval?.decision).toBe('drive');
    expect(waitEval?.decision).toBe('wait');
    expect(waitEval?.explanation).toMatch(/not safe to drive/i);
    expect(waitEval?.explanation).toMatch(/Rank #1/i);
  });

  it('recommends Wait with no recommended route when every route has No Travel miles', () => {
    const nt1 = makeScoredRoute('r1', 1, 50, 60);
    const nt2 = makeScoredRoute('r2', 2, 50, 65);
    const plan = makePlan([nt1, nt2], true);

    const res = evaluateDriveOrWait(plan, nt1);
    expect(res?.decision).toBe('wait');
    expect(res?.recommendedRouteId).toBeNull();
    expect(res?.explanation).toMatch(/All 2 candidate route/i);
  });

  it('returns Unable to determine when risk or weather data is incomplete', () => {
    const incompleteRoute = makeScoredRoute('r1', 1, 0);
    incompleteRoute.checkpoints![0] = {
      ...incompleteRoute.checkpoints![0],
      weather: undefined,
    };
    const plan = makePlan([incompleteRoute], false);

    const res = evaluateDriveOrWait(plan, incompleteRoute);
    expect(res?.decision).toBe('unable_to_determine');
    expect(res?.decisionLabel).toBe('Unable to determine');
  });
});
