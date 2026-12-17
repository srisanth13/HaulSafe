import { describe, expect, it } from 'vitest';
import type { RoutePlanResponse, TruckRoute } from '../types/routing';
import {
  computeRouteEtaBreakdown,
  computeVehicleLoadEtaScenarios,
} from './etaScenarios';

const baseRoute = {
  id: 'r1',
  rank: 1,
  label: 'Primary Truck Route',
  source: 'here_primary',
  summary: {
    duration_seconds: 18000, // 5h with traffic
    base_duration_seconds: 16200, // 4h 30m free-flow
    traffic_delay_seconds: 1800,
    congestion_exposure: 'moderate',
    highway_percentage: 88,
    length_meters: 450000,
  },
  bbox: [-87.7, 41.8, -83.0, 42.4],
  point_count: 2,
  geometry: {
    type: 'LineString',
    coordinates: [
      [-87.6298, 41.8781],
      [-83.0458, 42.3314],
    ],
  },
  notices: [],
  checkpoints: [
    {
      index: 0,
      kind: 'origin',
      lng: -87.6298,
      lat: 41.8781,
      distance_miles: 0,
      progress_ratio: 0,
      elapsed_seconds: 0,
      eta_utc: '2026-12-20T14:00:00Z',
      eta_local: '2026-12-20T08:00:00-06:00',
      eta_display: 'Dec 20, 8:00 AM',
      timezone: 'UTC-06:00',
      weather: {
        forecast_time_utc: '2026-12-20T14:00:00Z',
        wind_speed_mph: 47, // >=45 mph triggers No Travel for cargo >30,000 lb
        wind_gusts_mph: 55,
        rain_in: 0,
        showers_in: 0,
        rainfall_in: 0,
        snowfall_in: 0,
        visibility_miles: 8,
      },
      risk: {
        level: 3,
        label: 'Severe',
        components: { wind: 3, rain: 0, snow: 0, load_restriction: 0 },
        driving_factors: ['wind'],
      },
    },
  ],
  risk_summary: {
    max_risk_level: 3,
    max_risk_label: 'Severe',
    weighted_avg_risk: 1.5,
    total_miles: 280,
    no_travel_miles: 0,
    severe_miles: 140,
    high_miles: 0,
    moderate_miles: 0,
    low_miles: 140,
    miles_by_risk: { Severe: 140, Low: 140 },
  },
} as unknown as TruckRoute;

const basePlan = {
  origin: { label: 'Chicago, IL', lat: 41.8781, lng: -87.6298, source: 'here_geocode' },
  destination: { label: 'Detroit, MI', lat: 42.3314, lng: -83.0458, source: 'here_geocode' },
  routes: [baseRoute],
  bbox: [-87.7, 41.8, -83.0, 42.4],
  meta: {
    route_count: 1,
    max_routes_requested: 3,
    fallback_used: false,
    fallback_strategies: [],
    warnings: [],
    empty_truck_weight_lb: 35000,
    cargo_weight_lb: 25000,
    total_weight_lb: 60000,
    gross_weight_kg: 27216,
    departure_time: '2026-12-20T08:00:00-06:00',
    checkpoint_spacing_miles: 25,
    provider: 'HERE Routing API v8',
    transport_mode: 'truck',
  },
} as unknown as RoutePlanResponse;

describe('etaScenarios', () => {
  it('computes free-flow, traffic, and weather-adjusted ETA breakdown', () => {
    const breakdown = computeRouteEtaBreakdown(basePlan, baseRoute);
    expect(breakdown.trafficDelayMin).toBe(30);
    expect(breakdown.weatherDelayMin).toBeGreaterThan(0);
    expect(breakdown.hasNoTravel).toBe(false);
    expect(breakdown.weatherAdjustedDurationSec).toBeGreaterThan(breakdown.trafficDurationSec);
  });

  it('generates scenarios across vehicle types and escalates heavy cargo (>30k lb) in 47 mph wind to No Travel', () => {
    const scenarios = computeVehicleLoadEtaScenarios(basePlan, baseRoute);
    expect(scenarios.length).toBe(6); // 2 vehicle presets x 3 cargo tiers

    const current = scenarios.find((s) => s.isCurrentConfig);
    expect(current).toBeDefined();
    expect(current?.vehicleLabel).toContain('Tractor-Trailer');
    expect(current?.cargoWeightLb).toBe(25000);
    expect(current?.weatherLoadStatus).toBe('Severe');

    const heavy = scenarios.filter((s) => s.cargoWeightLb === 45000);
    expect(heavy.length).toBe(2);
    for (const h of heavy) {
      expect(h.weatherLoadStatus).toBe('No Travel');
      expect(h.estimatedArrivalDisplay).toBe('HOLD (No Travel)');
    }

    const boxLight = scenarios.find(
      (s) => s.vehicleLabel.includes('Box Truck') && s.cargoWeightLb === 10000,
    );
    const tractorHeavy = scenarios.find(
      (s) => s.vehicleLabel.includes('Tractor-Trailer') && s.cargoWeightLb === 45000,
    );
    expect(boxLight!.estimatedDurationSec).toBeLessThan(tractorHeavy!.estimatedDurationSec);
  });
});
