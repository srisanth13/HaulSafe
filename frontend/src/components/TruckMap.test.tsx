import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import type { RoutePlanResponse } from '../types/routing';
import { getMapLibreStyle } from '../utils/mapStyles';
import { TruckMap } from './TruckMap';

const mockState = vi.hoisted(() => {
  const sources = new Map<string, { data: unknown; setData: ReturnType<typeof vi.fn> }>();
  const layers = new Map<string, Record<string, unknown>>();
  const listeners = new Map<string, Array<(e?: unknown) => void>>();
  let styleLoaded = true;
  let fitBoundsSpy = vi.fn();
  let resizeSpy = vi.fn();
  let setStyleSpy = vi.fn();
  let setLayoutPropertySpy = vi.fn();
  const markerInstances: Array<{
    remove: ReturnType<typeof vi.fn>;
    setLngLat: ReturnType<typeof vi.fn>;
  }> = [];

  class MockMarker {
    remove = vi.fn();
    setLngLat = vi.fn().mockReturnThis();
    setPopup = vi.fn().mockReturnThis();
    getPopup = vi.fn(() => new MockPopup());
    addTo = vi.fn(() => {
      markerInstances.push(this);
      return this;
    });
    on = vi.fn().mockReturnThis();
    getLngLat = vi.fn(() => ({ lat: 41.8, lng: -87.6 }));
  }

  class MockPopup {
    remove = vi.fn();
    setLngLat = vi.fn().mockReturnThis();
    setText = vi.fn().mockReturnThis();
    setDOMContent = vi.fn().mockReturnThis();
    addTo = vi.fn().mockReturnThis();
  }

  class MockMap {
    addControl = vi.fn();
    remove = vi.fn();
    isStyleLoaded = vi.fn(() => styleLoaded);
    getCanvas = vi.fn(() => ({ style: { cursor: '' } }));
    getZoom = vi.fn(() => 6);
    flyTo = vi.fn();
    queryRenderedFeatures = vi.fn(() => []);
    resize = (...args: unknown[]) => resizeSpy(...args);
    fitBounds = (...args: unknown[]) => fitBoundsSpy(...args);
    setLayoutProperty = (...args: unknown[]) => setLayoutPropertySpy(...args);
    getSource = vi.fn((id: string) => sources.get(id));
    addSource = vi.fn((id: string, spec: { data?: unknown }) => {
      const src = {
        data: spec.data,
        setData: vi.fn((next: unknown) => {
          src.data = next;
        }),
      };
      sources.set(id, src);
    });
    getLayer = vi.fn((id: string) => layers.get(id));
    addLayer = vi.fn((spec: { id: string } & Record<string, unknown>) => {
      layers.set(spec.id, spec);
    });
    on = vi.fn((event: string, layerOrCb: unknown, maybeCb?: unknown) => {
      const cb = (typeof layerOrCb === 'function' ? layerOrCb : maybeCb) as (e?: unknown) => void;
      if (typeof layerOrCb === 'string') return;
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    });
    once = vi.fn();
    setStyle = vi.fn((style: unknown) => {
      setStyleSpy(style);
      // MapLibre clears all style sources and layers on setStyle
      sources.clear();
      layers.clear();
      styleLoaded = false;
      styleLoaded = true;
      for (const cb of listeners.get('style.load') ?? []) {
        cb();
      }
    });
  }

  return {
    sources,
    layers,
    listeners,
    markerInstances,
    MockMap,
    MockMarker,
    MockPopup,
    reset() {
      sources.clear();
      layers.clear();
      listeners.clear();
      markerInstances.length = 0;
      styleLoaded = true;
      fitBoundsSpy = vi.fn();
      resizeSpy = vi.fn();
      setStyleSpy = vi.fn();
      setLayoutPropertySpy = vi.fn();
    },
    get fitBoundsSpy() {
      return fitBoundsSpy;
    },
    get resizeSpy() {
      return resizeSpy;
    },
    get setStyleSpy() {
      return setStyleSpy;
    },
    emitStyleLoad() {
      for (const cb of listeners.get('style.load') ?? []) {
        cb();
      }
    },
  };
});

vi.mock('maplibre-gl', () => ({
  default: {
    Map: mockState.MockMap,
    Marker: mockState.MockMarker,
    Popup: mockState.MockPopup,
    NavigationControl: vi.fn(),
  },
}));

const samplePlan = {
  origin: { lat: 41.8781, lng: -87.6298, label: 'Chicago, IL', source: 'user_coordinates' },
  destination: { lat: 42.3314, lng: -83.0458, label: 'Detroit, MI', source: 'user_coordinates' },
  departure: '2026-12-20T08:00:00-06:00',
  load_weight_lb: 20000,
  empty_truck_weight_lb: 35000,
  gross_weight_lb: 55000,
  spacing_miles: 25,
  bbox: [-87.7, 41.8, -83.0, 42.4],
  routes: [
    {
      id: 'route-1',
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
          [-85.0, 42.0],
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
          eta_display: 'Dec 20, 8:00 AM CST',
          timezone: 'UTC-06:00',
          weather: {
            forecast_time_utc: '2026-12-20T14:00:00Z',
            wind_speed_mph: 12,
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
        },
        {
          index: 1,
          kind: 'destination',
          lat: 42.3314,
          lng: -83.0458,
          distance_miles: 280,
          progress_ratio: 1,
          elapsed_seconds: 16200,
          eta_utc: '2026-12-20T18:30:00Z',
          eta_local: '2026-12-20T13:30:00-05:00',
          eta_display: 'Dec 20, 1:30 PM EST',
          timezone: 'UTC-05:00',
          weather: {
            forecast_time_utc: '2026-12-20T19:00:00Z',
            wind_speed_mph: 28,
            wind_gusts_mph: 36,
            rain_in: 0.15,
            showers_in: 0,
            rainfall_in: 0.15,
            snowfall_in: 0,
            visibility_miles: 4,
            units: {
              wind_speed: 'mph',
              rain: 'inch',
              showers: 'inch',
              rainfall: 'inch',
              snowfall: 'inch',
            },
          },
          risk: {
            level: 1,
            label: 'Moderate',
            components: { wind: 1, rain: 1, snow: 0, load_restriction: 0 },
            driving_factors: ['wind'],
          },
        },
      ],
      segments: [
        {
          start_index: 0,
          end_index: 1,
          start_miles: 0,
          end_miles: 280,
          length_miles: 280,
          risk_level: 1,
          risk_label: 'Moderate',
          coordinates: [
            [-87.6298, 41.8781],
            [-85.0, 42.0],
            [-83.0458, 42.3314],
          ],
        },
      ],
    },
    {
      id: 'route-2',
      rank: 2,
      source: 'here_alternative',
      summary: {
        length_meters: 470000,
        duration_seconds: 17100,
        base_duration_seconds: 17100,
      },
      bbox: [-87.7, 41.8, -83.0, 42.4],
      notices: [],
      geometry: {
        type: 'LineString',
        coordinates: [
          [-87.6298, 41.8781],
          [-85.2, 41.7],
          [-83.0458, 42.3314],
        ],
      },
    },
  ],
  meta: {
    route_count: 2,
    max_routes_requested: 3,
    fallback_used: false,
    fallback_strategies: [],
    total_weight_lb: 55000,
    empty_truck_weight_lb: 35000,
    cargo_weight_lb: 20000,
    checkpoint_spacing_miles: 25,
    departure_iso: '2026-12-20T08:00:00-06:00',
    recommendation: {
      recommended_route_id: 'route-1',
      all_routes_no_travel: false,
      wait_recommended: false,
      warning: null,
      reason: 'Lowest risk route.',
    },
  },
} as unknown as RoutePlanResponse;

describe('TruckMap style switching persistence', () => {
  beforeEach(() => {
    mockState.reset();
  });

  it('re-adds route, checkpoint, risk, traffic, and POI layers across all four map styles without duplicating or resetting zoom', () => {
    render(
      <TruckMap
        plan={samplePlan}
        selectedRouteId="route-1"
        focusedCheckpoint={null}
        originLocation={samplePlan.origin}
        destinationLocation={samplePlan.destination}
        waypoints={[]}
        mapSelectionMode="none"
        droppedPin={null}
        pois={[
          {
            id: 'poi-1',
            name: 'Pilot Travel Center',
            category: 'truck_stops',
            category_label: 'Truck Stop',
            lat: 41.9,
            lng: -86.0,
            address: 'I-94 Exit 12',
            distance_from_route_miles: 0.4,
            estimated_detour_miles: 0.8,
            estimated_detour_minutes: 2,
            diesel_price: 'Not available',
            parking_availability: 'Not available',
          },
        ]}
        trafficData={{
          flow_segments: [
            {
              coordinates: [
                [-87.6, 41.87],
                [-87.2, 41.85],
              ],
              jam_factor: 6.5,
              congestion_level: 'moderate',
              color: '#f97316',
              speed_mph: 28,
              free_flow_mph: 60,
            },
          ],
          incidents: [
            {
              id: 'inc-1',
              type: 'construction',
              criticality: 'major',
              road_closed: false,
              description: 'Lane closure',
              start_time: '2026-12-20T14:00:00Z',
              end_time: '2026-12-20T18:00:00Z',
              lat: 41.95,
              lng: -86.5,
            },
          ],
          meta: {
            provider: 'HERE Traffic v7',
            source_updated_utc: '2026-12-20T14:00:00Z',
            flow_count: 1,
            incident_count: 1,
            cache_hit: false,
          },
        }}
        trafficEnabled={true}
        trafficLoading={false}
        trafficError={null}
        loading={false}
        onSelectRoute={vi.fn()}
        onChangeSelectionMode={vi.fn()}
        onMapSelectCoordinate={vi.fn()}
        onDragOrigin={vi.fn()}
        onDragDestination={vi.fn()}
        onDragWaypoint={vi.fn()}
        onDropPin={vi.fn()}
        onUpdatePinLabel={vi.fn()}
        onDeletePin={vi.fn()}
        onAddPinAsWaypoint={vi.fn()}
        onToggleTraffic={vi.fn()}
      />,
    );

    // Trigger initial style.load
    mockState.emitStyleLoad();
    expect(mockState.fitBoundsSpy).toHaveBeenCalledTimes(1);

    const expectedLayers = [
      'haulsafe-routes-recommended-casing',
      'haulsafe-routes-alt-casing',
      'haulsafe-routes-alt',
      'haulsafe-routes-active-casing',
      'haulsafe-routes-active',
      'haulsafe-risk-segments-line',
      'haulsafe-risk-zones',
      'haulsafe-checkpoints-dots',
      'haulsafe-checkpoint-labels',
      'haulsafe-route-labels-text',
      'haulsafe-traffic-flow-line',
      'haulsafe-traffic-incidents-dots',
      'haulsafe-poi-clusters',
      'haulsafe-poi-cluster-count',
      'haulsafe-poi-points',
      'haulsafe-poi-labels',
    ];

    for (const styleLabel of ['Satellite', 'Terrain', 'Hybrid', 'Standard']) {
      fireEvent.click(screen.getByRole('button', { name: styleLabel }));

      for (const layerId of expectedLayers) {
        expect(mockState.layers.has(layerId)).toBe(true);
      }

      const routeSrc = mockState.sources.get('haulsafe-routes');
      expect((routeSrc?.data as { features: unknown[] }).features).toHaveLength(2);

      const cpSrc = mockState.sources.get('haulsafe-checkpoints');
      expect((cpSrc?.data as { features: unknown[] }).features).toHaveLength(2);

      const trafficSrc = mockState.sources.get('haulsafe-traffic-flow');
      expect((trafficSrc?.data as { features: unknown[] }).features).toHaveLength(1);

      const poiSrc = mockState.sources.get('haulsafe-pois');
      expect((poiSrc?.data as { features: unknown[] }).features).toHaveLength(1);
    }

    // Switching styles must not reset zoom/position via fitBounds
    expect(mockState.fitBoundsSpy).toHaveBeenCalledTimes(1);
    // Repeated style changes must not duplicate layers
    expect(mockState.layers.size).toBe(expectedLayers.length);
  });

  it('calls map.resize() when sidebarCollapsed changes without resetting zoom or style', () => {
    const baseProps = {
      plan: samplePlan,
      selectedRouteId: 'route-1',
      focusedCheckpoint: null,
      originLocation: samplePlan.origin,
      destinationLocation: samplePlan.destination,
      waypoints: [],
      mapSelectionMode: 'none' as const,
      droppedPin: null,
      pois: [],
      trafficData: null,
      trafficEnabled: false,
      trafficLoading: false,
      trafficError: null,
      loading: false,
      sidebarCollapsed: false,
      onSelectRoute: vi.fn(),
      onChangeSelectionMode: vi.fn(),
      onMapSelectCoordinate: vi.fn(),
      onDragOrigin: vi.fn(),
      onDragDestination: vi.fn(),
      onDragWaypoint: vi.fn(),
      onDropPin: vi.fn(),
      onUpdatePinLabel: vi.fn(),
      onDeletePin: vi.fn(),
      onAddPinAsWaypoint: vi.fn(),
      onToggleTraffic: vi.fn(),
    };

    const { rerender } = render(<TruckMap {...baseProps} />);
    mockState.emitStyleLoad();
    const fitCallsBefore = mockState.fitBoundsSpy.mock.calls.length;
    const styleCallsBefore = mockState.setStyleSpy.mock.calls.length;

    rerender(<TruckMap {...baseProps} sidebarCollapsed={true} />);
    expect(mockState.resizeSpy).toHaveBeenCalled();
    expect(mockState.fitBoundsSpy).toHaveBeenCalledTimes(fitCallsBefore);
    expect(mockState.setStyleSpy).toHaveBeenCalledTimes(styleCallsBefore);
  });

  it('moves live driver truck marker without reloading map or breaking route layers', () => {
    const baseProps = {
      plan: samplePlan,
      selectedRouteId: 'route-1',
      focusedCheckpoint: null,
      originLocation: samplePlan.origin,
      destinationLocation: samplePlan.destination,
      waypoints: [],
      mapSelectionMode: 'none' as const,
      droppedPin: null,
      pois: [],
      trafficData: null,
      trafficEnabled: false,
      trafficLoading: false,
      trafficError: null,
      loading: false,
      sidebarCollapsed: false,
      onSelectRoute: vi.fn(),
      onChangeSelectionMode: vi.fn(),
      onMapSelectCoordinate: vi.fn(),
      onDragOrigin: vi.fn(),
      onDragDestination: vi.fn(),
      onDragWaypoint: vi.fn(),
      onDropPin: vi.fn(),
      onUpdatePinLabel: vi.fn(),
      onDeletePin: vi.fn(),
      onAddPinAsWaypoint: vi.fn(),
      onToggleTraffic: vi.fn(),
    };

    const { rerender } = render(
      <TruckMap
        {...baseProps}
        tripStatus="active"
        driverPosition={{
          lat: 41.9,
          lng: -87.0,
          accuracyMeters: 12,
          heading: 90,
          speedMps: 25,
          timestampMs: 1000,
        }}
      />,
    );
    mockState.emitStyleLoad();
    const styleCallsAfterLoad = mockState.setStyleSpy.mock.calls.length;
    const layersBefore = mockState.layers.size;

    rerender(
      <TruckMap
        {...baseProps}
        tripStatus="active"
        driverPosition={{
          lat: 41.95,
          lng: -86.5,
          accuracyMeters: 10,
          heading: 90,
          speedMps: 25,
          timestampMs: 2000,
        }}
      />,
    );

    expect(mockState.setStyleSpy).toHaveBeenCalledTimes(styleCallsAfterLoad);
    expect(mockState.layers.size).toBe(layersBefore);
    expect(mockState.layers.has('haulsafe-routes-active')).toBe(true);
    const lastMarker = mockState.markerInstances[mockState.markerInstances.length - 1];
    const movedToUpdatedCoords = mockState.markerInstances.some((m) =>
      m.setLngLat.mock.calls.some(
        (call) => Array.isArray(call[0]) && call[0][0] === -86.5 && call[0][1] === 41.95,
      ),
    );
    expect(movedToUpdatedCoords).toBe(true);
    expect(lastMarker).toBeDefined();
  });

  it('includes OpenFreeMap vector geographic label layers, clean satellite tiles, and glyphs on satellite, terrain, and hybrid styles', () => {
    const sat = getMapLibreStyle('satellite') as StyleSpecification;
    expect(sat.glyphs).toContain('openfreemap.org/fonts');
    expect(sat.sources).toHaveProperty('eox-s2cloudless');
    expect(sat.sources).toHaveProperty('openfreemap');
    const satLayerIds = sat.layers.map((l) => l.id);
    expect(satLayerIds[0]).toBe('eox-satellite-layer');
    expect(satLayerIds).toContain('ofm-place-city');
    expect(satLayerIds).toContain('ofm-place-town');
    expect(satLayerIds).toContain('ofm-place-state');
    expect(satLayerIds).toContain('ofm-place-country');
    expect(satLayerIds).toContain('ofm-road-labels');
    expect(satLayerIds).toContain('ofm-water-labels');

    const terrain = getMapLibreStyle('terrain') as StyleSpecification;
    expect(terrain.glyphs).toContain('openfreemap.org/fonts');
    expect(terrain.sources).toHaveProperty('openfreemap');
    expect(terrain.layers[0].id).toBe('osm-terrain-layer');
    expect(terrain.layers.map((l) => l.id)).toContain('ofm-place-city');

    const hybrid = getMapLibreStyle('hybrid') as StyleSpecification;
    expect(hybrid.glyphs).toContain('openfreemap.org/fonts');
    expect(hybrid.sources).toHaveProperty('eox-s2cloudless');
    expect(hybrid.sources).toHaveProperty('openfreemap');
    expect(hybrid.layers[0].id).toBe('eox-satellite-layer');
    expect(hybrid.layers.map((l) => l.id)).toContain('ofm-road-labels');
  });
});
