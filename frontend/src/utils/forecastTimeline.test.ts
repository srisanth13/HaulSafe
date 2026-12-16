import { describe, expect, it } from 'vitest';
import type { RoutePlanResponse } from '../types/routing';
import {
  applyForecastOffsetToPlan,
  estimateFuelCostUsd,
  generateRouteAlerts,
} from './forecastTimeline';

function makePlanWithForecast(): RoutePlanResponse {
  return {
    origin: { label: 'Chicago, IL', lat: 41.8, lng: -87.6, source: 'here_geocode' },
    destination: { label: 'South Bend, IN', lat: 41.8, lng: -86.6, source: 'here_geocode' },
    bbox: [-87.6, 41.8, -86.6, 41.8],
    routes: [
      {
        id: 'r1',
        index: 1,
        rank: 1,
        label: 'I-94 E',
        source: 'here_primary',
        summary: {
          duration_seconds: 7200,
          base_duration_seconds: 7200,
          traffic_delay_seconds: 0,
          length_meters: 160934.4, // 100 miles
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
        avoidance_warnings: ['Toll road unavoidable near origin'],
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
              wind_gusts_mph: 18,
              rain_in: 0,
              showers_in: 0,
              rainfall_in: 0,
              snowfall_in: 0,
              visibility_miles: 10,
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
            forecast_48h: [
              {
                offset_hours: 12,
                available: true,
                forecast_time_utc: '2026-12-21T02:00:00Z',
                wind_speed_mph: 48,
                wind_gusts_mph: 58,
                rain_in: 0,
                showers_in: 0,
                rainfall_in: 0,
                snowfall_in: 0,
                visibility_miles: 5,
                risk: {
                  level: 3,
                  label: 'Severe',
                  components: { wind: 3, wind_gusts: 3, rain: 0, snow: 0, load_restriction: 0 },
                  driving_factors: ['wind', 'wind_gusts'],
                },
              },
              {
                offset_hours: 48,
                available: false,
              },
            ],
          },
          {
            index: 1,
            kind: 'destination',
            lng: -86.6,
            lat: 41.8,
            distance_miles: 100,
            progress_ratio: 1,
            elapsed_seconds: 7200,
            eta_utc: '2026-12-20T16:00:00Z',
            eta_local: '2026-12-20T10:00:00-06:00',
            eta_display: 'Dec 20, 10:00 AM',
            timezone: 'UTC-06:00',
            weather: {
              forecast_time_utc: '2026-12-20T16:00:00Z',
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
            forecast_48h: [
              {
                offset_hours: 12,
                available: true,
                forecast_time_utc: '2026-12-21T04:00:00Z',
                wind_speed_mph: 12,
                rain_in: 0,
                showers_in: 0,
                rainfall_in: 0,
                snowfall_in: 0,
                risk: {
                  level: 0,
                  label: 'Low',
                  components: { wind: 0, rain: 0, snow: 0, load_restriction: 0 },
                  driving_factors: [],
                },
              },
              {
                offset_hours: 48,
                available: false,
              },
            ],
          },
        ],
      },
    ],
    meta: {
      route_count: 1,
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
      provider: 'HERE Routing API v8',
      transport_mode: 'truck',
    },
  };
}

describe('forecastTimeline helpers', () => {
  it('applies +12h forecast offset and marks +48h unavailable data explicitly', () => {
    const plan = makePlanWithForecast();

    const shifted12 = applyForecastOffsetToPlan(plan, 12);
    expect(shifted12.routes[0].risk_summary?.severe_miles).toBe(100);
    expect(shifted12.routes[0].checkpoints?.[0].weather?.wind_speed_mph).toBe(48);

    const alerts = generateRouteAlerts(shifted12.routes[0]);
    expect(alerts.some((a) => a.message.includes('Toll road unavoidable'))).toBe(true);
    expect(alerts.some((a) => a.message.includes('Severe'))).toBe(true);

    const shifted48 = applyForecastOffsetToPlan(plan, 48);
    expect(shifted48.routes[0].risk_summary).toBeUndefined();
    expect(shifted48.routes[0].checkpoints?.[0].weather).toBeUndefined();
  });

  it('estimates fuel cost cleanly from distance, mpg, and diesel price', () => {
    // 100 miles / 5 mpg * $4.00/gal = $80.00
    expect(estimateFuelCostUsd(160934.4, 5, 4.0)).toBe(80);
  });
});
