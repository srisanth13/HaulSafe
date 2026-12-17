export interface LocationInput {
  query?: string;
  lat?: number;
  lng?: number;
  label?: string;
}

export interface GeocodeCandidate {
  id: string | null;
  label: string;
  title?: string;
  lat: number;
  lng: number;
  result_type: string | null;
  address: {
    label: string | null;
    city: string | null;
    state: string | null;
    country: string | null;
    postal_code: string | null;
  };
}

export type MapSelectionMode = 'none' | 'origin' | 'destination' | 'waypoint';

export type TripTrackingStatus = 'idle' | 'active' | 'paused' | 'ended';

export interface DriverGpsPosition {
  lat: number;
  lng: number;
  accuracyMeters: number;
  heading: number | null;
  speedMps: number | null;
  timestampMs: number;
}

export type CheckpointSpacingMiles = 10 | 25 | 50;
export type TruckProfilePreset = 'tractor_trailer' | 'box_truck' | 'custom';
export type CargoWeightUnit = 'lb' | 'kg' | 'short_tons' | 'metric_tonnes';
export type RoutingPreference =
  | 'fastest'
  | 'safest'
  | 'prefer_highways'
  | 'avoid_city_congestion'
  | 'balanced';

export type PoiCategory =
  | 'truck_stops'
  | 'rest_areas'
  | 'restaurants'
  | 'fuel_stations'
  | 'weigh_stations'
  | 'truck_parking';

export interface TruckPoi {
  id: string;
  category: PoiCategory;
  category_label: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  distance_from_route_miles: number;
  estimated_detour_miles: number;
  estimated_detour_minutes: number;
  diesel_price: string;
  parking_availability: string;
}

export interface PoiSearchResponse {
  count: number;
  pois: TruckPoi[];
  meta: {
    provider: string;
    anchors_queried: number;
    cache_hits: number;
    api_calls: number;
  };
}

export interface TrafficFlowSegment {
  coordinates: [number, number][];
  jam_factor: number;
  congestion_level: 'free' | 'moderate' | 'heavy' | string;
  color: string;
  speed_mph: number | null;
  free_flow_mph: number | null;
}

export interface TrafficIncident {
  id: string;
  type: string;
  criticality: string;
  road_closed: boolean;
  description: string;
  start_time: string | null;
  end_time: string | null;
  lng: number;
  lat: number;
}

export interface TrafficResponse {
  flow_segments: TrafficFlowSegment[];
  incidents: TrafficIncident[];
  meta: {
    provider: string;
    source_updated_utc: string;
    flow_count: number;
    incident_count: number;
    cache_hit: boolean;
  };
}

export interface TruckProfileInput {
  preset: TruckProfilePreset;
  empty_weight_lb: number;
  height_m: number;
  width_m: number;
  length_m: number;
  axle_count: number;
}

export type MapStyleId = 'standard' | 'satellite' | 'terrain' | 'hybrid';

export interface ReverseGeocodeResult {
  label: string;
  lat: number;
  lng: number;
  result_type?: string | null;
  address: {
    label?: string | null;
    street?: string | null;
    city?: string | null;
    state?: string | null;
    country?: string | null;
    postal_code?: string | null;
  };
  found: boolean;
}

export interface DroppedPin {
  lat: number;
  lng: number;
  label: string;
  addressLabel?: string;
  loading: boolean;
  error?: string | null;
}

export interface RoutePlanRequest {
  origin: LocationInput | string;
  destination: LocationInput | string;
  waypoints?: LocationInput[];
  load_weight: number;
  cargo_weight?: number;
  cargo_weight_unit?: CargoWeightUnit;
  truck?: TruckProfileInput;
  departure: string;
  spacing: CheckpointSpacingMiles;
  avoid_tolls?: boolean;
  avoid_highways?: boolean;
  avoid_ferries?: boolean;
  routing_preference?: RoutingPreference;
  routing_preferences?: RoutingPreference[];
  max_routes?: number;
}

export interface RouteManoeuvre {
  index: number;
  action: string;
  direction?: string | null;
  instruction: string;
  length_meters: number;
  duration_seconds: number;
  offset: number;
  lat: number | null;
  lng: number | null;
  road_name?: string | null;
}

export interface RouteNotice {
  code: string;
  title: string;
  severity: string;
}

export interface CheckpointWeather {
  forecast_time_utc: string;
  wind_speed_mph: number;
  wind_gusts_mph?: number | null;
  rain_in: number;
  showers_in: number;
  rainfall_in: number;
  snowfall_in: number;
  visibility_miles?: number | null;
  units: {
    wind_speed: string;
    wind_gusts?: string;
    rain: string;
    showers: string;
    rainfall: string;
    snowfall: string;
    visibility?: string;
  };
}

export interface CheckpointRisk {
  level: 0 | 1 | 2 | 3 | 4;
  label: 'Low' | 'Moderate' | 'High' | 'Severe' | 'No Travel' | string;
  components: {
    wind: number;
    wind_gusts?: number;
    rain: number;
    snow: number;
    visibility?: number;
    load_restriction: number;
  };
  driving_factors: string[];
}

export interface ForecastSlot {
  offset_hours: number;
  available: boolean;
  forecast_time_utc?: string;
  wind_speed_mph?: number;
  wind_gusts_mph?: number | null;
  rain_in?: number;
  showers_in?: number;
  rainfall_in?: number;
  snowfall_in?: number;
  visibility_miles?: number | null;
  units?: CheckpointWeather['units'];
  risk?: CheckpointRisk;
}

export interface RouteSegment {
  index: number;
  start_checkpoint_index: number;
  end_checkpoint_index: number;
  start_mile: number;
  end_mile: number;
  distance_miles: number;
  risk_level: number;
  risk_label: string;
}

export interface RouteRiskSummary {
  max_risk_level: number;
  max_risk_label: string;
  weighted_avg_risk: number;
  total_miles: number;
  no_travel_miles: number;
  severe_miles: number;
  high_miles: number;
  moderate_miles: number;
  low_miles: number;
  miles_by_risk: Record<string, number>;
}

export interface RouteRecommendation {
  recommended_route_id: string | null;
  should_wait: boolean;
  routing_preference?: RoutingPreference;
  routing_preferences?: RoutingPreference[];
  warning: string | null;
  explanation?: string | null;
}

export interface RouteCheckpoint {
  index: number;
  kind: 'origin' | 'waypoint' | 'destination' | string;
  lng: number;
  lat: number;
  distance_miles: number;
  progress_ratio: number;
  elapsed_seconds: number;
  eta_utc: string;
  eta_local: string;
  eta_display: string;
  timezone: string;
  weather?: CheckpointWeather;
  forecast_48h?: ForecastSlot[];
  risk?: CheckpointRisk;
}

export interface TruckRoute {
  id: string;
  index: number;
  rank?: number;
  label: string;
  source:
    | 'here_primary'
    | 'here_alternative'
    | 'fallback_via_point'
    | 'fallback_avoid_tolls'
    | 'fallback_short'
    | string;
  summary: {
    duration_seconds: number;
    base_duration_seconds: number;
    traffic_delay_seconds: number;
    congestion_exposure?: 'low' | 'moderate' | 'high' | string;
    highway_percentage?: number | null;
    length_meters: number;
  };
  detour_vs_fastest?: {
    extra_miles: number;
    extra_minutes: number;
  };
  bbox: [number, number, number, number];
  point_count: number;
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
  notices: RouteNotice[];
  manoeuvres?: RouteManoeuvre[];
  avoidance_warnings?: string[];
  checkpoints?: RouteCheckpoint[];
  segments?: RouteSegment[];
  risk_summary?: RouteRiskSummary;
}

export interface ResolvedLocation {
  label: string;
  lat: number;
  lng: number;
  source: 'coordinates' | 'here_geocode';
}

export interface NwsAlert {
  id: string;
  event: string;
  severity: string;
  urgency: string;
  certainty: string;
  headline: string;
  area_desc: string;
  effective?: string | null;
  expires?: string | null;
  lat: number;
  lng: number;
}

export interface NwsAlertsMeta {
  provider: string;
  status: 'ok' | 'outside_us' | 'unavailable';
  coverage_note: string;
  alerts: NwsAlert[];
  fetched_at_utc: string;
  cache_hits: number;
  api_requests_made: number;
  error?: string | null;
}

export interface RoutePlanResponse {
  origin: ResolvedLocation;
  destination: ResolvedLocation;
  waypoints?: ResolvedLocation[];
  routes: TruckRoute[];
  bbox: [number, number, number, number];
  meta: {
    route_count: number;
    max_routes_requested: number;
    fallback_used: boolean;
    fallback_strategies: string[];
    warnings: string[];
    empty_truck_weight_lb: number;
    cargo_weight_lb: number;
    total_weight_lb: number;
    gross_weight_kg: number;
    truck_profile?: Partial<TruckProfileInput>;
    avoidances?: {
      tolls: boolean;
      highways: boolean;
      ferries: boolean;
    };
    departure_time: string;
    checkpoint_spacing_miles: CheckpointSpacingMiles;
    recommendation?: RouteRecommendation;
    weather?: {
      provider: string;
      status?: 'ok' | 'stale' | 'partial' | 'unavailable';
      rate_limited?: boolean;
      warning?: string | null;
      unique_locations?: number;
      cache_hits?: number;
      stale_hits?: number;
      unavailable_locations?: number;
      cache_misses?: number;
      api_requests_made?: number;
      fetched_at_utc?: string;
      cache_ttl_seconds?: number;
      forecast_horizon_hours?: number;
    };
    nws_alerts?: NwsAlertsMeta;
    provider: string;
    transport_mode: string;
  };
}

export interface HealthStatus {
  status: string;
  service: string;
  phase: number;
  here_api_configured: boolean;
}
