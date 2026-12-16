import { describe, expect, it } from 'vitest';
import type { TruckRoute } from '../types/routing';
import { buildRouteHeatmapData, RISK_LEVEL_META } from './heatmap';

function makeRoute(overrides: Partial<TruckRoute> = {}): TruckRoute {
  return {
    id: 'r1',
    index: 1,
    rank: 1,
    label: 'I-80 W',
    source: 'here_primary',
    summary: {
      duration_seconds: 7200,
      base_duration_seconds: 7200,
      traffic_delay_seconds: 0,
      length_meters: 80467,
    },
    bbox: [-87.6, 41.8, -86.6, 41.8],
    point_count: 3,
    geometry: {
      type: 'LineString',
      coordinates: [
        [-87.6, 41.8],
        [-87.1, 41.8],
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
          wind_speed_mph: 10,
          rain_in: 0,
          showers_in: 0,
          rainfall_in: 0,
          snowfall_in: 0,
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
      {
        index: 1,
        kind: 'waypoint',
        lng: -87.1,
        lat: 41.8,
        distance_miles: 25.7,
        progress_ratio: 0.5,
        elapsed_seconds: 3600,
        eta_utc: '2026-12-20T15:00:00Z',
        eta_local: '2026-12-20T09:00:00-06:00',
        eta_display: 'Dec 20, 09:00 AM',
        timezone: 'UTC-06:00',
        weather: {
          forecast_time_utc: '2026-12-20T15:00:00Z',
          wind_speed_mph: 46,
          rain_in: 0,
          showers_in: 0,
          rainfall_in: 0,
          snowfall_in: 0,
          units: {
            wind_speed: 'mph',
            rain: 'inch',
            showers: 'inch',
            rainfall: 'inch',
            snowfall: 'inch',
          },
        },
        risk: {
          level: 3,
          label: 'Severe',
          components: { wind: 3, rain: 0, snow: 0, load_restriction: 0 },
          driving_factors: ['wind'],
        },
      },
      {
        index: 2,
        kind: 'destination',
        lng: -86.6,
        lat: 41.8,
        distance_miles: 51.4,
        progress_ratio: 1.0,
        elapsed_seconds: 7200,
        eta_utc: '2026-12-20T16:00:00Z',
        eta_local: '2026-12-20T10:00:00-06:00',
        eta_display: 'Dec 20, 10:00 AM',
        timezone: 'UTC-06:00',
        weather: {
          forecast_time_utc: '2026-12-20T16:00:00Z',
          wind_speed_mph: 60,
          rain_in: 0,
          showers_in: 0,
          rainfall_in: 0,
          snowfall_in: 0,
          units: {
            wind_speed: 'mph',
            rain: 'inch',
            showers: 'inch',
            rainfall: 'inch',
            snowfall: 'inch',
          },
        },
        risk: {
          level: 4,
          label: 'No Travel',
          components: { wind: 4, rain: 0, snow: 0, load_restriction: 4 },
          driving_factors: ['wind', 'load_restriction'],
        },
      },
    ],
    segments: [
      {
        index: 0,
        start_checkpoint_index: 0,
        end_checkpoint_index: 1,
        start_mile: 0,
        end_mile: 25.7,
        distance_miles: 25.7,
        risk_level: 3,
        risk_label: 'Severe',
      },
      {
        index: 1,
        start_checkpoint_index: 1,
        end_checkpoint_index: 2,
        start_mile: 25.7,
        end_mile: 51.4,
        distance_miles: 25.7,
        risk_level: 4,
        risk_label: 'No Travel',
      },
    ],
    ...overrides,
  };
}

describe('buildRouteHeatmapData', () => {
  it('returns empty status when no route is selected', () => {
    const result = buildRouteHeatmapData(null);
    expect(result.status).toBe('empty');
    expect(result.segments).toHaveLength(0);
    expect(result.points).toHaveLength(0);
  });

  it('builds segment and point features matching risk levels 0..4 along road geometry', () => {
    const route = makeRoute();
    const result = buildRouteHeatmapData(route);

    expect(result.status).toBe('ready');
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0].properties.riskLevel).toBe(3);
    expect(result.segments[0].properties.riskLabel).toBe('Severe');
    expect(result.segments[0].properties.color).toBe(RISK_LEVEL_META[3].color);

    expect(result.segments[1].properties.riskLevel).toBe(4);
    expect(result.segments[1].properties.riskLabel).toBe('No Travel');
    expect(result.segments[1].properties.color).toBe(RISK_LEVEL_META[4].color);

    expect(result.points.length).toBeGreaterThanOrEqual(4);
    expect(result.points[0].properties.weight).toBe(RISK_LEVEL_META[3].weight);
  });

  it('updates heatmap features when switching between routes', () => {
    const severeRoute = makeRoute({ id: 'r1' });
    const moderateRoute = makeRoute({
      id: 'r2',
      segments: [
        {
          index: 0,
          start_checkpoint_index: 0,
          end_checkpoint_index: 1,
          start_mile: 0,
          end_mile: 25.7,
          distance_miles: 25.7,
          risk_level: 1,
          risk_label: 'Moderate',
        },
        {
          index: 1,
          start_checkpoint_index: 1,
          end_checkpoint_index: 2,
          start_mile: 25.7,
          end_mile: 51.4,
          distance_miles: 25.7,
          risk_level: 2,
          risk_label: 'High',
        },
      ],
    });

    const res1 = buildRouteHeatmapData(severeRoute);
    const res2 = buildRouteHeatmapData(moderateRoute);

    expect(res1.segments[0].properties.riskLevel).toBe(3);
    expect(res2.segments[0].properties.riskLevel).toBe(1);
    expect(res2.segments[1].properties.riskLevel).toBe(2);
    expect(res2.segments[0].properties.color).toBe(RISK_LEVEL_META[1].color);
  });

  it('treats missing weather or segment risk data as incomplete, never Low risk', () => {
    const missingSegments = makeRoute({ segments: undefined });
    const resSegments = buildRouteHeatmapData(missingSegments);
    expect(resSegments.status).toBe('incomplete');
    expect(resSegments.missingReason).toBeTruthy();
    expect(resSegments.segments).toHaveLength(0);

    const routeMissingWeather = makeRoute();
    routeMissingWeather.checkpoints![1] = {
      ...routeMissingWeather.checkpoints![1],
      weather: undefined,
    };
    const resWeather = buildRouteHeatmapData(routeMissingWeather);
    expect(resWeather.status).toBe('incomplete');
    expect(resWeather.missingReason).toMatch(/missing data is not treated as Low/i);
  });
});
