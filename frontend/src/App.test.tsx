import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { planTruckRoutes, reverseGeocodeLocation } from './api/routingApi';
import { AlertsPanel } from './components/AlertsPanel';
import { CheckpointTable } from './components/CheckpointTable';
import { DriveWaitPanel } from './components/DriveWaitPanel';
import { ForecastSlider } from './components/ForecastSlider';
import { PoiPanel } from './components/PoiPanel';
import { RouteComparisonTable } from './components/RouteComparisonTable';
import { RouteForm } from './components/RouteForm';
import { RouteList } from './components/RouteList';
import type { LocationInput, RoutePlanRequest, RoutePlanResponse } from './types/routing';
import { HAULSAFE_DISCLAIMER } from './utils/driveWaitDecision';
import { getMapLibreStyle, MAP_STYLE_OPTIONS } from './utils/mapStyles';

vi.mock('./components/TruckMap', () => ({
  TruckMap: () => <div data-testid="truck-map-mock" />,
}));

function StatefulRouteForm({ onSubmit }: { onSubmit: (req: RoutePlanRequest) => void }) {
  const [originText, setOriginText] = useState('Chicago, IL');
  const [originSelected, setOriginSelected] = useState<LocationInput | null>({
    lat: 41.8781,
    lng: -87.6298,
    label: 'Chicago, IL',
  });
  const [destinationText, setDestinationText] = useState('Detroit, MI');
  const [destinationSelected, setDestinationSelected] = useState<LocationInput | null>({
    lat: 42.3314,
    lng: -83.0458,
    label: 'Detroit, MI',
  });
  return (
    <RouteForm
      loading={false}
      originText={originText}
      originSelected={originSelected}
      destinationText={destinationText}
      destinationSelected={destinationSelected}
      waypoints={[]}
      onOriginTextChange={(t) => {
        setOriginText(t);
        setOriginSelected(null);
      }}
      onOriginSelect={(loc) => {
        setOriginText(loc.label ?? '');
        setOriginSelected(loc);
      }}
      onOriginClear={() => {
        setOriginText('');
        setOriginSelected(null);
      }}
      onDestinationTextChange={(t) => {
        setDestinationText(t);
        setDestinationSelected(null);
      }}
      onDestinationSelect={(loc) => {
        setDestinationText(loc.label ?? '');
        setDestinationSelected(loc);
      }}
      onDestinationClear={() => {
        setDestinationText('');
        setDestinationSelected(null);
      }}
      onSwapLocations={() => {
        setOriginText(destinationText);
        setDestinationText(originText);
        setOriginSelected(destinationSelected);
        setDestinationSelected(originSelected);
      }}
      onRemoveWaypoint={vi.fn()}
      onSubmit={onSubmit}
    />
  );
}
import {
  computeGrossWeightSummary,
  formatDistance,
  formatDuration,
  formatLocalDateTimeWithOffset,
  parseLocationInput,
  validateCargoWeightLb,
} from './utils/formatters';

describe('formatters and validation helpers', () => {
  it('formats durations and distances accurately', () => {
    expect(formatDuration(3600)).toBe('1h');
    expect(formatDuration(5400)).toBe('1h 30m');
    expect(formatDuration(1800)).toBe('30m');

    const dist = formatDistance(16093.44);
    expect(dist.miles).toBe('10.0 mi');
    expect(dist.km).toBe('16.1 km');
  });

  it('parses coordinate strings vs address queries', () => {
    expect(parseLocationInput('41.8781, -87.6298')).toEqual({
      lat: 41.8781,
      lng: -87.6298,
      label: '41.8781, -87.6298',
    });
    expect(parseLocationInput('95.0, -87.6298')).toBeNull();
    expect(parseLocationInput('Chicago, IL')).toEqual({ query: 'Chicago, IL' });
  });

  it('computes 35,000 lb empty-truck gross weight and preserves timezone offset', () => {
    const summary = computeGrossWeightSummary(20000);
    expect(summary.emptyLb).toBe(35000);
    expect(summary.totalLb).toBe(55000);
    expect(summary.grossKg).toBe(24948);

    expect(validateCargoWeightLb(20000)).toBeNull();
    expect(validateCargoWeightLb(-100)).toContain('between 0');
    expect(validateCargoWeightLb(70000)).toContain('65,000');

    const formatted = formatLocalDateTimeWithOffset('2026-12-20T08:00');
    expect(formatted).toMatch(/^2026-12-20T08:00:00[+-]\d{2}:\d{2}$/);
  });
});

describe('RouteForm', () => {
  it('blocks unconfirmed typed text, swaps coordinates accurately, and submits /api/plan contract fields', () => {
    const onSubmit = vi.fn();
    render(<StatefulRouteForm onSubmit={onSubmit} />);

    const originInput = screen.getByLabelText(/^Origin$/i);
    const cargoInput = screen.getByLabelText(/Cargo Load Weight/i);
    const departureInput = screen.getByLabelText(/Departure Date/i);
    const spacingSelect = screen.getByLabelText(/Checkpoint Spacing/i);

    // Swap should swap both text and coordinates
    fireEvent.click(screen.getByRole('button', { name: /Swap origin and destination/i }));
    expect(originInput).toHaveValue('Detroit, MI');

    fireEvent.change(cargoInput, { target: { value: '20000' } });
    fireEvent.change(departureInput, { target: { value: '2026-12-20T08:00' } });
    fireEvent.change(spacingSelect, { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      origin: { lat: 42.3314, lng: -83.0458, label: 'Detroit, MI' },
      destination: { lat: 41.8781, lng: -87.6298, label: 'Chicago, IL' },
      load_weight: 20000,
      spacing: 25,
      max_routes: 3,
      avoid_tolls: false,
    });

    // Editing origin text clears coordinates and prevents stale submission
    fireEvent.change(originInput, { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Select a location/i);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('RouteList', () => {
  it('renders fewer than 3 routes cleanly when alternatives are unavailable', () => {
    const onSelectRoute = vi.fn();
    const singleRoutePlan: RoutePlanResponse = {
      origin: { label: 'Chicago, IL', lat: 41.8781, lng: -87.6298, source: 'here_geocode' },
      destination: { label: 'Denver, CO', lat: 39.7392, lng: -104.9903, source: 'here_geocode' },
      bbox: [-104.9903, 39.7392, -87.6298, 41.8781],
      routes: [
        {
          id: 'r1-1',
          index: 1,
          label: 'I-80 W',
          source: 'here_primary',
          summary: {
            duration_seconds: 52000,
            base_duration_seconds: 52000,
            traffic_delay_seconds: 0,
            length_meters: 1615000,
          },
          bbox: [-104.9903, 39.7392, -87.6298, 41.8781],
          point_count: 10,
          geometry: {
            type: 'LineString',
            coordinates: [
              [-87.6298, 41.8781],
              [-104.9903, 39.7392],
            ],
          },
          notices: [],
          checkpoints: [
            {
              index: 0,
              kind: 'origin',
              lng: -87.6298,
              lat: 41.8781,
              distance_miles: 0.0,
              progress_ratio: 0.0,
              elapsed_seconds: 0,
              eta_utc: '2026-12-20T14:00:00Z',
              eta_local: '2026-12-20T08:00:00-06:00',
              eta_display: 'Dec 20, 08:00 AM (UTC-06:00)',
              timezone: 'UTC-06:00',
              weather: {
                forecast_time_utc: '2026-12-20T14:00:00Z',
                wind_speed_mph: 18.5,
                rain_in: 0.2,
                showers_in: 0.1,
                rainfall_in: 0.3,
                snowfall_in: 0.0,
                units: {
                  wind_speed: 'mph',
                  rain: 'inch',
                  showers: 'inch',
                  rainfall: 'inch',
                  snowfall: 'inch',
                },
              },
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

    render(
      <RouteList plan={singleRoutePlan} selectedRouteId="r1-1" onSelectRoute={onSelectRoute} />,
    );

    expect(screen.getByText(/Candidate Routes \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/55,000 lb/i)).toBeInTheDocument();
    expect(screen.getByText(/Spacing: 25 mi/i)).toBeInTheDocument();
    expect(screen.getByText('I-80 W')).toBeInTheDocument();
    expect(screen.getByText(/18.5 mph/i)).toBeInTheDocument();
    expect(screen.getByText(/0.30 in/i)).toBeInTheDocument();
  });

  it('renders multiple routes, fallback notice, and triggers selection callback', () => {
    const onSelectRoute = vi.fn();
    const mockPlan: RoutePlanResponse = {
      origin: { label: 'Chicago, IL', lat: 41.8781, lng: -87.6298, source: 'here_geocode' },
      destination: { label: 'Detroit, MI', lat: 42.3314, lng: -83.0458, source: 'here_geocode' },
      bbox: [-87.6298, 41.8781, -83.0458, 42.3314],
      routes: [
        {
          id: 'r1-1',
          index: 1,
          label: 'I-94 E',
          source: 'here_primary',
          summary: {
            duration_seconds: 15000,
            base_duration_seconds: 14400,
            traffic_delay_seconds: 600,
            length_meters: 455000,
          },
          bbox: [-87.6298, 41.8781, -83.0458, 42.3314],
          point_count: 10,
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
              distance_miles: 0.0,
              progress_ratio: 0.0,
              elapsed_seconds: 0,
              eta_utc: '2026-12-20T14:00:00Z',
              eta_local: '2026-12-20T08:00:00-06:00',
              eta_display: 'Dec 20, 08:00 AM (UTC-06:00)',
              timezone: 'UTC-06:00',
              weather: {
                forecast_time_utc: '2026-12-20T14:00:00Z',
                wind_speed_mph: 18.5,
                rain_in: 0.2,
                showers_in: 0.1,
                rainfall_in: 0.3,
                snowfall_in: 0.0,
                units: {
                  wind_speed: 'mph',
                  rain: 'inch',
                  showers: 'inch',
                  rainfall: 'inch',
                  snowfall: 'inch',
                },
              },
            },
          ],
        },
        {
          id: 'r2-2',
          index: 2,
          label: 'Via-Point Alternative 2',
          source: 'fallback_via_point',
          summary: {
            duration_seconds: 16200,
            base_duration_seconds: 16200,
            traffic_delay_seconds: 0,
            length_meters: 462000,
          },
          bbox: [-87.6298, 41.8781, -83.0458, 42.3314],
          point_count: 12,
          geometry: {
            type: 'LineString',
            coordinates: [
              [-87.6298, 41.8781],
              [-83.0458, 42.3314],
            ],
          },
          notices: [{ code: 'truckNotice', title: 'Bridge clearance verified', severity: 'info' }],
        },
      ],
      meta: {
        route_count: 2,
        max_routes_requested: 3,
        fallback_used: true,
        fallback_strategies: ['via_point_left'],
        warnings: [],
        empty_truck_weight_lb: 35000,
        cargo_weight_lb: 25000,
        total_weight_lb: 60000,
        gross_weight_kg: 27216,
        departure_time: '2026-12-15T10:30:00Z',
        checkpoint_spacing_miles: 25,
        provider: 'HERE Routing API v8',
        transport_mode: 'truck',
      },
    };

    render(<RouteList plan={mockPlan} selectedRouteId="r1-1" onSelectRoute={onSelectRoute} />);

    expect(screen.getByText(/Candidate Routes \(2\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Alternative-route fallback active/i)).toBeInTheDocument();
    expect(screen.getByText('Bridge clearance verified')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Via-Point Alternative 2'));
    expect(onSelectRoute).toHaveBeenCalledWith('r2-2');
  });

  it('displays wait warning banner when every route has No Travel miles', () => {
    const waitPlan: RoutePlanResponse = {
      origin: { label: 'Chicago, IL', lat: 41.8781, lng: -87.6298, source: 'here_geocode' },
      destination: { label: 'Denver, CO', lat: 39.7392, lng: -104.9903, source: 'here_geocode' },
      bbox: [-104.9903, 39.7392, -87.6298, 41.8781],
      routes: [
        {
          id: 'r1-1',
          index: 1,
          rank: 1,
          label: 'I-80 W',
          source: 'here_primary',
          summary: {
            duration_seconds: 52000,
            base_duration_seconds: 52000,
            traffic_delay_seconds: 0,
            length_meters: 1615000,
          },
          bbox: [-104.9903, 39.7392, -87.6298, 41.8781],
          point_count: 10,
          geometry: {
            type: 'LineString',
            coordinates: [
              [-87.6298, 41.8781],
              [-104.9903, 39.7392],
            ],
          },
          notices: [],
          risk_summary: {
            max_risk_level: 4,
            max_risk_label: 'No Travel',
            weighted_avg_risk: 4.0,
            total_miles: 100,
            no_travel_miles: 100,
            severe_miles: 0,
            high_miles: 0,
            moderate_miles: 0,
            low_miles: 0,
            miles_by_risk: { 'No Travel': 100 },
          },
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
        recommendation: {
          recommended_route_id: null,
          should_wait: true,
          warning: 'All candidate routes contain No Travel weather conditions. Wait.',
        },
        provider: 'HERE Routing API v8',
        transport_mode: 'truck',
      },
    };

    render(<RouteList plan={waitPlan} selectedRouteId="r1-1" onSelectRoute={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/No Travel/i);
    expect(screen.getByText('Rank #1')).toBeInTheDocument();
  });

  it('renders loading, no-route, and checkpoint selection synchronization', () => {
    render(<RouteList plan={null} loading={true} selectedRouteId={null} onSelectRoute={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Fetching truck-legal routes/i);

    const emptyRoutesPlan: RoutePlanResponse = {
      origin: { label: 'Chicago, IL', lat: 41.8781, lng: -87.6298, source: 'here_geocode' },
      destination: { label: 'Denver, CO', lat: 39.7392, lng: -104.9903, source: 'here_geocode' },
      bbox: [-104.9903, 39.7392, -87.6298, 41.8781],
      routes: [],
      meta: {
        route_count: 0,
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
    render(<RouteList plan={emptyRoutesPlan} selectedRouteId={null} onSelectRoute={vi.fn()} />);
    expect(screen.getByText(/No truck-legal routes were returned/i)).toBeInTheDocument();

    const onSelectCheckpoint = vi.fn();
    const planWithCheckpoint: RoutePlanResponse = {
      ...emptyRoutesPlan,
      routes: [
        {
          id: 'r1-1',
          index: 1,
          rank: 1,
          label: 'I-80 W',
          source: 'here_primary',
          summary: {
            duration_seconds: 52000,
            base_duration_seconds: 52000,
            traffic_delay_seconds: 0,
            length_meters: 1615000,
          },
          bbox: [-104.9903, 39.7392, -87.6298, 41.8781],
          point_count: 10,
          geometry: {
            type: 'LineString',
            coordinates: [
              [-87.6298, 41.8781],
              [-104.9903, 39.7392],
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
              eta_display: 'Dec 20, 08:00 AM (UTC-06:00)',
              timezone: 'UTC-06:00',
              risk: {
                level: 1,
                label: 'Moderate',
                components: { wind: 1, rain: 0, snow: 0, load_restriction: 0 },
                driving_factors: ['wind'],
              },
            },
          ],
        },
      ],
    };

    render(
      <RouteList
        plan={planWithCheckpoint}
        selectedRouteId="r1-1"
        focusedCheckpointIndex={0}
        onSelectRoute={vi.fn()}
        onSelectCheckpoint={onSelectCheckpoint}
      />,
    );
    fireEvent.click(screen.getByText('Start (0.0 mi)'));
    expect(onSelectCheckpoint).toHaveBeenCalledWith(planWithCheckpoint.routes[0].checkpoints![0]);
  });
});

describe('DriveWaitPanel', () => {
  it('displays Drive/Wait decision, metrics, disclaimer, and updates on route switch', () => {
    const baseWeather = {
      forecast_time_utc: '2026-12-20T14:00:00Z',
      wind_speed_mph: 22,
      rain_in: 0.05,
      showers_in: 0,
      rainfall_in: 0.05,
      snowfall_in: 0,
      units: {
        wind_speed: 'mph',
        rain: 'inch',
        showers: 'inch',
        rainfall: 'inch',
        snowfall: 'inch',
      },
    };
    const plan: RoutePlanResponse = {
      origin: { label: 'Chicago, IL', lat: 41.8, lng: -87.6, source: 'here_geocode' },
      destination: { label: 'South Bend, IN', lat: 41.8, lng: -86.6, source: 'here_geocode' },
      bbox: [-87.6, 41.8, -86.6, 41.8],
      routes: [
        {
          id: 'r1',
          index: 1,
          rank: 1,
          label: 'Safe Route',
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
              weather: baseWeather,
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
              lng: -86.6,
              lat: 41.8,
              distance_miles: 50,
              progress_ratio: 1,
              elapsed_seconds: 7200,
              eta_utc: '2026-12-20T16:00:00Z',
              eta_local: '2026-12-20T10:00:00-06:00',
              eta_display: 'Dec 20, 10:00 AM',
              timezone: 'UTC-06:00',
              weather: baseWeather,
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
              risk_level: 0,
              risk_label: 'Low',
            },
          ],
          risk_summary: {
            max_risk_level: 0,
            max_risk_label: 'Low',
            weighted_avg_risk: 0,
            total_miles: 50,
            no_travel_miles: 0,
            severe_miles: 0,
            high_miles: 0,
            moderate_miles: 0,
            low_miles: 50,
            miles_by_risk: { Low: 50 },
          },
        },
        {
          id: 'r2',
          index: 2,
          rank: 2,
          label: 'Storm Route',
          source: 'fallback_via_point',
          summary: {
            duration_seconds: 7800,
            base_duration_seconds: 7800,
            traffic_delay_seconds: 0,
            length_meters: 85000,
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
              weather: { ...baseWeather, wind_speed_mph: 60 },
              risk: {
                level: 4,
                label: 'No Travel',
                components: { wind: 4, rain: 0, snow: 0, load_restriction: 4 },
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
              elapsed_seconds: 7800,
              eta_utc: '2026-12-20T16:10:00Z',
              eta_local: '2026-12-20T10:10:00-06:00',
              eta_display: 'Dec 20, 10:10 AM',
              timezone: 'UTC-06:00',
              weather: baseWeather,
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
              risk_level: 4,
              risk_label: 'No Travel',
            },
          ],
          risk_summary: {
            max_risk_level: 4,
            max_risk_label: 'No Travel',
            weighted_avg_risk: 4,
            total_miles: 50,
            no_travel_miles: 50,
            severe_miles: 0,
            high_miles: 0,
            moderate_miles: 0,
            low_miles: 0,
            miles_by_risk: { 'No Travel': 50 },
          },
        },
      ],
      meta: {
        route_count: 2,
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
          recommended_route_id: 'r1',
          should_wait: false,
          warning: null,
        },
        provider: 'HERE Routing API v8',
        transport_mode: 'truck',
      },
    };

    const { rerender } = render(<DriveWaitPanel plan={plan} selectedRouteId="r1" />);
    expect(screen.getByText('Drive')).toBeInTheDocument();
    expect(screen.getByText(/Peak wind 22.0 mph/i)).toBeInTheDocument();
    expect(screen.getByText(HAULSAFE_DISCLAIMER)).toBeInTheDocument();

    rerender(<DriveWaitPanel plan={plan} selectedRouteId="r2" />);
    expect(screen.getByText('Wait')).toBeInTheDocument();
    expect(screen.getByText('50.0 mi')).toBeInTheDocument();
  });
});

describe('routingApi endpoint contract', () => {
  it('posts to the canonical /api/plan/ endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ routes: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await planTruckRoutes({
        origin: 'Chicago, IL',
        destination: 'Denver, CO',
        departure: '2026-12-20T08:00:00-06:00',
        load_weight: 20000,
        spacing: 25,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/plan\/$/);
      expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Enhanced dashboard components', () => {
  it('supports truck profile presets and avoidance checkboxes in RouteForm', () => {
    const onSubmit = vi.fn();
    render(<StatefulRouteForm onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/Truck Profile/i), {
      target: { value: 'box_truck' },
    });
    fireEvent.click(screen.getByLabelText(/Avoid highways/i));
    fireEvent.click(screen.getByLabelText(/Avoid ferries/i));
    fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      avoid_highways: true,
      avoid_ferries: true,
      truck: {
        preset: 'box_truck',
        empty_weight_lb: 14000,
        axle_count: 2,
      },
    });
  });

  it('renders ForecastSlider, RouteComparisonTable, CheckpointTable, and AlertsPanel', () => {
    const onOffsetChange = vi.fn();
    const mockPlan: RoutePlanResponse = {
      origin: { label: 'Chicago, IL', lat: 41.8, lng: -87.6, source: 'here_geocode' },
      destination: { label: 'Detroit, MI', lat: 42.3, lng: -83.0, source: 'here_geocode' },
      bbox: [-87.6, 41.8, -83.0, 42.3],
      routes: [
        {
          id: 'r1',
          index: 1,
          rank: 1,
          label: 'I-94 E',
          source: 'here_primary',
          summary: {
            duration_seconds: 14400,
            base_duration_seconds: 14400,
            traffic_delay_seconds: 0,
            length_meters: 450616,
          },
          bbox: [-87.6, 41.8, -83.0, 42.3],
          point_count: 2,
          geometry: {
            type: 'LineString',
            coordinates: [
              [-87.6, 41.8],
              [-83.0, 42.3],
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
                wind_speed_mph: 46,
                wind_gusts_mph: 55,
                rain_in: 0,
                showers_in: 0,
                rainfall_in: 0,
                snowfall_in: 0,
                visibility_miles: 6,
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
                components: { wind: 3, wind_gusts: 3, rain: 0, snow: 0, load_restriction: 0 },
                driving_factors: ['wind', 'wind_gusts'],
              },
            },
          ],
          risk_summary: {
            max_risk_level: 3,
            max_risk_label: 'Severe',
            weighted_avg_risk: 3.0,
            total_miles: 280,
            no_travel_miles: 0,
            severe_miles: 280,
            high_miles: 0,
            moderate_miles: 0,
            low_miles: 0,
            miles_by_risk: { Severe: 280 },
          },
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
        weather: {
          provider: 'Open-Meteo',
          fetched_at_utc: '2026-12-20T13:55:00Z',
          forecast_horizon_hours: 48,
          cache_hits: 2,
        },
        recommendation: { recommended_route_id: 'r1', should_wait: false, warning: null },
        provider: 'HERE Routing API v8',
        transport_mode: 'truck',
      },
    };

    render(<ForecastSlider plan={mockPlan} offsetHours={0} onChangeOffset={onOffsetChange} />);
    fireEvent.click(screen.getByRole('button', { name: '+24h' }));
    expect(onOffsetChange).toHaveBeenCalledWith(24);

    render(
      <RouteComparisonTable
        plan={mockPlan}
        selectedRouteId="r1"
        onSelectRoute={vi.fn()}
      />,
    );
    expect(screen.getByText(/Est\. Fuel \(Est\.\)/i)).toBeInTheDocument();
    expect(screen.getAllByText('280.0 mi').length).toBeGreaterThanOrEqual(1);

    render(
      <CheckpointTable
        route={mockPlan.routes[0]}
        focusedCheckpointIndex={null}
        onSelectCheckpoint={vi.fn()}
      />,
    );
    expect(screen.getByText(/46.0 \/ 55.0 mph/i)).toBeInTheDocument();

    render(<AlertsPanel route={mockPlan.routes[0]} />);
    expect(screen.getByText(/Severe sustained wind, wind gusts/i)).toBeInTheDocument();
  });

  it('converts cargo weight units cleanly, renders PoiPanel without fabricated prices, and exposes all 4 map styles', async () => {
    const onSubmit = vi.fn();
    render(<StatefulRouteForm onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/Cargo weight unit/i), {
      target: { value: 'short_tons' },
    });
    const cargoInput = screen.getByLabelText(/Cargo Load Weight/i);
    fireEvent.change(cargoInput, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].load_weight).toBe(20000);
    expect(onSubmit.mock.calls[0][0].cargo_weight_unit).toBe('short_tons');

    const onAddWaypoint = vi.fn();
    render(
      <PoiPanel
        hasRoute={true}
        loading={false}
        error={null}
        selectedCategories={['truck_stops']}
        pois={[
          {
            id: 'p1',
            category: 'truck_stops',
            category_label: 'Truck Stop',
            name: 'Love’s Travel Stop',
            address: 'I-80 Exit 12',
            lat: 41.6,
            lng: -86.5,
            distance_from_route_miles: 0.8,
            estimated_detour_miles: 1.6,
            estimated_detour_minutes: 2,
            diesel_price: 'Not available',
            parking_availability: 'Not available',
          },
        ]}
        onToggleCategory={vi.fn()}
        onSearch={vi.fn()}
        onAddWaypoint={onAddWaypoint}
      />,
    );
    expect(screen.getByText('Love’s Travel Stop')).toBeInTheDocument();
    expect(screen.getAllByText('Not available')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Add Stop/i }));
    expect(onAddWaypoint).toHaveBeenCalledTimes(1);

    expect(MAP_STYLE_OPTIONS.map((o) => o.id)).toEqual([
      'standard',
      'satellite',
      'terrain',
      'hybrid',
    ]);
    expect(typeof getMapLibreStyle('satellite')).toBe('object');

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ label: 'Chicago', lat: 41.88, lng: -87.63, address: {}, found: true }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await reverseGeocodeLocation(41.88, -87.63);
      expect(fetchMock.mock.calls[0][0]).toContain('/api/reverse-geocode/?lat=41.880000&lng=-87.630000');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders all five analytics tabs inside the left sidebar rather than below the map', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/api/health/')) {
        return { ok: true, json: async () => ({ status: 'ok', here_api_configured: true }) };
      }
      if (url.includes('/api/plan/')) {
        return {
          ok: true,
          json: async () => ({
            origin: { lat: 41.8781, lng: -87.6298, label: 'Chicago, IL' },
            destination: { lat: 42.3314, lng: -83.0458, label: 'Detroit, MI' },
            departure: '2026-12-20T08:00:00-06:00',
            load_weight_lb: 20000,
            empty_truck_weight_lb: 35000,
            gross_weight_lb: 55000,
            spacing_miles: 25,
            bbox: [-87.7, 41.8, -83.0, 42.4],
            routes: [
              {
                id: 'r1',
                rank: 1,
                source: 'here_primary',
                summary: {
                  length_meters: 450000,
                  duration_seconds: 16200,
                  base_duration_seconds: 16200,
                },
                bbox: [-87.7, 41.8, -83.0, 42.4],
                notices: [],
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [-87.6298, 41.8781],
                    [-83.0458, 42.3314],
                  ],
                },
                checkpoints: [
                  {
                    index: 0,
                    kind: 'origin',
                    lat: 41.8781,
                    lng: -87.6298,
                    distance_miles: 0,
                    eta_utc: '2026-12-20T14:00:00Z',
                    eta_local: '2026-12-20T08:00:00-06:00',
                    eta_display: 'Dec 20, 8:00 AM CST',
                    weather: {
                      forecast_time_utc: '2026-12-20T14:00:00Z',
                      wind_speed_mph: 10,
                      wind_gust_mph: 15,
                      rain_in: 0,
                      showers_in: 0,
                      rainfall_in: 0,
                      snowfall_in: 0,
                      visibility_miles: 10,
                    },
                    risk: { level: 0, label: 'Low', factors: [] },
                  },
                ],
                risk_summary: {
                  miles_by_risk: { Low: 280 },
                  total_miles: 280,
                  weighted_avg_risk: 0,
                  no_travel_miles: 0,
                  severe_miles: 0,
                  high_miles: 0,
                },
              },
            ],
            meta: {
              route_count: 1,
              max_routes_requested: 3,
              fallback_used: false,
              fallback_strategies: [],
              total_weight_lb: 55000,
              empty_truck_weight_lb: 35000,
              cargo_weight_lb: 20000,
              checkpoint_spacing_miles: 25,
              departure_iso: '2026-12-20T08:00:00-06:00',
              recommendation: {
                recommended_route_id: 'r1',
                wait_recommended: false,
                reason: 'Low risk.',
              },
            },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const { container } = render(<App />);
      fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));

      const sidebar = container.querySelector('aside.sidebar');
      const main = container.querySelector('main.workspace-main');
      expect(sidebar).not.toBeNull();
      expect(main).not.toBeNull();

      const tablist = await screen.findByRole('tablist');
      expect(sidebar?.contains(tablist)).toBe(true);
      expect(main?.querySelector('.analytics-drawer')).toBeNull();

      for (const tabName of [
        /Route Comparison/i,
        /Checkpoints/i,
        /Risk Timeline/i,
        /Alerts/i,
        /Facilities/i,
      ]) {
        const tab = screen.getByRole('tab', { name: tabName });
        expect(sidebar?.contains(tab)).toBe(true);
        fireEvent.click(tab);
        expect(tab).toHaveAttribute('aria-selected', 'true');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('supports collapsing/reopening the sidebar and Dark/Light theme switching with localStorage persistence', () => {
    const store = new Map<string, string>();
    const storageMock = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => {
        store.set(key, String(val));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    };
    vi.stubGlobal('localStorage', storageMock);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'ok', here_api_configured: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const { container, unmount } = render(<App />);

      // Default theme is dark, sidebar expanded
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(container.querySelector('.app-shell')).not.toHaveClass('sidebar-collapsed');

      // Switch to Light theme
      fireEvent.click(screen.getByRole('button', { name: /Switch to light theme/i }));
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(store.get('haulsafe:theme')).toBe('light');

      // Collapse sidebar and verify floating reopen button appears
      fireEvent.click(screen.getByRole('button', { name: /Collapse sidebar/i }));
      expect(container.querySelector('.app-shell')).toHaveClass('sidebar-collapsed');
      expect(store.get('haulsafe:sidebarCollapsed')).toBe('true');
      const reopenBtn = screen.getByRole('button', { name: /Expand sidebar/i });
      expect(reopenBtn).toBeInTheDocument();

      // Remount (simulating page refresh) and verify both preferences persist
      unmount();
      const remounted = render(<App />);
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(remounted.container.querySelector('.app-shell')).toHaveClass('sidebar-collapsed');

      // Reopen sidebar and switch back to Dark theme
      fireEvent.click(screen.getByRole('button', { name: /Expand sidebar/i }));
      expect(remounted.container.querySelector('.app-shell')).not.toHaveClass('sidebar-collapsed');
      fireEvent.click(screen.getByRole('button', { name: /Switch to dark theme/i }));
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(store.get('haulsafe:theme')).toBe('dark');
      expect(store.get('haulsafe:sidebarCollapsed')).toBe('false');
    } finally {
      vi.unstubAllGlobals();
      delete document.documentElement.dataset.theme;
    }
  });

  it('allows selecting multiple routing preferences in RouteForm and submits routing_preferences array', () => {
    const onSubmit = vi.fn();
    render(<StatefulRouteForm onSubmit={onSubmit} />);

    const preferHighways = screen.getByLabelText(/Prefer Highways/i);
    const avoidCongestion = screen.getByLabelText(/Avoid City Congestion/i);
    fireEvent.click(preferHighways);
    fireEvent.click(avoidCongestion);

    fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].routing_preferences).toEqual([
      'safest',
      'prefer_highways',
      'avoid_city_congestion',
    ]);
    expect(onSubmit.mock.calls[0][0].routing_preference).toBe('safest');
  });

  it('handles live GPS start, updates, off-route warning, pause/resume, permission denial, and trip end', async () => {
    let successCb: ((pos: GeolocationPosition) => void) | null = null;
    let errorCb: ((err: GeolocationPositionError) => void) | null = null;
    const watchPosition = vi.fn((onSuccess, onError) => {
      successCb = onSuccess;
      errorCb = onError;
      return 42;
    });
    const clearWatch = vi.fn();
    vi.stubGlobal('navigator', { geolocation: { watchPosition, clearWatch } });

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/api/health/')) {
        return { ok: true, json: async () => ({ status: 'ok', here_api_configured: true }) };
      }
      if (url.includes('/api/plan/')) {
        return {
          ok: true,
          json: async () => ({
            origin: { lat: 41.8781, lng: -87.6298, label: 'Chicago, IL', source: 'coordinates' },
            destination: { lat: 42.3314, lng: -83.0458, label: 'Detroit, MI', source: 'coordinates' },
            bbox: [-87.7, 41.8, -83.0, 42.4],
            routes: [
              {
                id: 'r1',
                rank: 1,
                source: 'here_primary',
                summary: { length_meters: 450000, duration_seconds: 16200, base_duration_seconds: 16200 },
                bbox: [-87.7, 41.8, -83.0, 42.4],
                notices: [],
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [-87.6298, 41.8781],
                    [-83.0458, 42.3314],
                  ],
                },
                checkpoints: [
                  {
                    index: 0,
                    kind: 'origin',
                    lat: 41.8781,
                    lng: -87.6298,
                    distance_miles: 0,
                    progress_ratio: 0,
                    elapsed_seconds: 0,
                    eta_utc: '2026-12-20T14:00:00Z',
                    eta_local: '2026-12-20T08:00:00-06:00',
                    eta_display: 'Dec 20, 8:00 AM',
                    timezone: 'UTC-06:00',
                    weather: {
                      forecast_time_utc: '2026-12-20T14:00:00Z',
                      wind_speed_mph: 10,
                      wind_gusts_mph: 15,
                      rain_in: 0,
                      showers_in: 0,
                      rainfall_in: 0,
                      snowfall_in: 0,
                      visibility_miles: 10,
                    },
                    risk: {
                      level: 0,
                      label: 'Low',
                      components: { wind: 0, rain: 0, snow: 0, load_restriction: 0 },
                      driving_factors: [],
                    },
                  },
                ],
                risk_summary: {
                  miles_by_risk: { Low: 280 },
                  total_miles: 280,
                  weighted_avg_risk: 0,
                  no_travel_miles: 0,
                  severe_miles: 0,
                  high_miles: 0,
                },
              },
            ],
            meta: {
              route_count: 1,
              max_routes_requested: 3,
              fallback_used: false,
              fallback_strategies: [],
              total_weight_lb: 55000,
              empty_truck_weight_lb: 35000,
              cargo_weight_lb: 20000,
              checkpoint_spacing_miles: 25,
              departure_iso: '2026-12-20T08:00:00-06:00',
              recommendation: { recommended_route_id: 'r1', should_wait: false, warning: null },
            },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: /Plan Truck Routes/i }));
      const startBtn = await screen.findByRole('button', { name: /Start Trip/i });
      fireEvent.click(startBtn);
      expect(watchPosition).toHaveBeenCalledTimes(1);

      // Simulate off-route GPS coordinate update
      (successCb as ((pos: GeolocationPosition) => void) | null)?.({
        coords: {
          latitude: 43.0,
          longitude: -85.5,
          accuracy: 15,
          heading: 90,
          speed: 25,
          altitude: null,
          altitudeAccuracy: null,
        },
        timestamp: Date.now(),
      } as GeolocationPosition);

      expect(await screen.findByText(/Off-route warning/i)).toBeInTheDocument();
      expect(screen.getByText(/43\.0000, -85\.5000/)).toBeInTheDocument();

      // Pause and Resume tracking
      fireEvent.click(screen.getByRole('button', { name: /Pause Tracking/i }));
      expect(clearWatch).toHaveBeenCalledWith(42);
      fireEvent.click(screen.getByRole('button', { name: /Resume Tracking/i }));
      expect(watchPosition).toHaveBeenCalledTimes(2);

      // Permission denial pauses tracking and shows error
      (errorCb as ((err: GeolocationPositionError) => void) | null)?.({ code: 1, message: 'User denied' } as GeolocationPositionError);
      expect(await screen.findByText(/Location permission denied/i)).toBeInTheDocument();

      // End Trip stops tracking and clears telemetry
      fireEvent.click(screen.getByRole('button', { name: /End Trip/i }));
      expect(screen.getByText('Trip Ended')).toBeInTheDocument();
      expect(screen.queryByText(/Off-route warning/i)).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
