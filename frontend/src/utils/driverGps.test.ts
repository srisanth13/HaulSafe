import { describe, expect, it } from 'vitest';
import type { TruckRoute } from '../types/routing';
import { evaluateDriverProgress } from './driverGps';

const sampleRoute = {
  id: 'r1',
  rank: 1,
  source: 'here_primary',
  summary: { length_meters: 160934, duration_seconds: 7200, base_duration_seconds: 7200 },
  bbox: [-87.7, 41.8, -86.0, 42.0],
  notices: [],
  geometry: {
    type: 'LineString',
    coordinates: [
      [-87.6, 41.88],
      [-86.8, 41.88],
      [-86.0, 41.88],
    ],
  },
  checkpoints: [
    {
      index: 0,
      kind: 'origin',
      lat: 41.88,
      lng: -87.6,
      distance_miles: 0,
      progress_ratio: 0,
      elapsed_seconds: 0,
      eta_utc: '2026-12-16T14:00:00Z',
      eta_local: '2026-12-16T08:00:00-06:00',
      eta_display: 'Dec 16, 8:00 AM',
      timezone: 'UTC-06:00',
      risk: {
        level: 0,
        label: 'Low',
        components: { wind: 0, rain: 0, snow: 0, load_restriction: 0 },
        driving_factors: [],
      },
    },
    {
      index: 1,
      kind: 'destination',
      lat: 41.88,
      lng: -86.0,
      distance_miles: 82,
      progress_ratio: 1,
      elapsed_seconds: 7200,
      eta_utc: '2026-12-16T16:00:00Z',
      eta_local: '2026-12-16T10:00:00-06:00',
      eta_display: 'Dec 16, 10:00 AM',
      timezone: 'UTC-06:00',
      risk: {
        level: 2,
        label: 'High',
        components: { wind: 2, rain: 0, snow: 0, load_restriction: 0 },
        driving_factors: ['wind'],
      },
    },
  ],
  risk_summary: {
    max_risk_level: 2,
    max_risk_label: 'High',
    weighted_avg_risk: 2.0,
    total_miles: 82,
    no_travel_miles: 0,
    severe_miles: 0,
    high_miles: 82,
    moderate_miles: 0,
    low_miles: 0,
    miles_by_risk: { High: 82 },
  },
} as unknown as TruckRoute;

describe('driverGps helpers', () => {
  it('computes on-route progress, remaining distance, and upcoming risk', () => {
    const res = evaluateDriverProgress(
      {
        lat: 41.88,
        lng: -86.8,
        accuracyMeters: 15,
        heading: 90,
        speedMps: 25,
        timestampMs: Date.now(),
      },
      sampleRoute,
    );

    expect(res).not.toBeNull();
    expect(res!.offRoute).toBe(false);
    expect(res!.poorAccuracy).toBe(false);
    expect(res!.distanceFromRouteMiles).toBeLessThan(0.1);
    expect(res!.distanceRemainingMiles).toBeGreaterThan(35);
    expect(res!.remainingWorstRiskLabel).toBe('High');
  });

  it('detects off-route deviation and poor GPS accuracy', () => {
    const res = evaluateDriverProgress(
      {
        lat: 42.1, // ~15 miles north of corridor
        lng: -86.8,
        accuracyMeters: 250,
        heading: null,
        speedMps: null,
        timestampMs: Date.now(),
      },
      sampleRoute,
    );

    expect(res).not.toBeNull();
    expect(res!.offRoute).toBe(true);
    expect(res!.poorAccuracy).toBe(true);
    expect(res!.distanceFromRouteMiles).toBeGreaterThan(10);
  });
});
