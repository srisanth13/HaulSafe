import { Activity, Flame, Layers, MapPinPlus, Maximize2, Navigation, Trash2 } from 'lucide-react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DriverGpsPosition,
  DroppedPin,
  LocationInput,
  MapSelectionMode,
  MapStyleId,
  RouteCheckpoint,
  RoutePlanResponse,
  TrafficResponse,
  TripTrackingStatus,
  TruckPoi,
} from '../types/routing';
import { getRouteColor } from '../utils/formatters';
import { buildRouteHeatmapData, RISK_LEVEL_META } from '../utils/heatmap';
import { getMapLibreStyle, MAP_STYLE_OPTIONS } from '../utils/mapStyles';
import { POI_CATEGORIES } from './PoiPanel';

interface TruckMapProps {
  plan: RoutePlanResponse | null;
  selectedRouteId: string | null;
  focusedCheckpoint: RouteCheckpoint | null;
  originLocation: LocationInput | null;
  destinationLocation: LocationInput | null;
  waypoints: LocationInput[];
  mapSelectionMode: MapSelectionMode;
  droppedPin: DroppedPin | null;
  pois: TruckPoi[];
  trafficData: TrafficResponse | null;
  trafficEnabled: boolean;
  trafficLoading: boolean;
  trafficError: string | null;
  loading: boolean;
  sidebarCollapsed?: boolean;
  driverPosition?: DriverGpsPosition | null;
  tripStatus?: TripTrackingStatus;
  centerOnDriverSeq?: number;
  onSelectRoute: (routeId: string) => void;
  onChangeSelectionMode: (mode: MapSelectionMode) => void;
  onMapSelectCoordinate: (mode: Exclude<MapSelectionMode, 'none'>, lat: number, lng: number) => void;
  onDragOrigin: (lat: number, lng: number) => void;
  onDragDestination: (lat: number, lng: number) => void;
  onDragWaypoint: (index: number, lat: number, lng: number) => void;
  onDropPin: (lat: number, lng: number) => void;
  onUpdatePinLabel: (label: string) => void;
  onDeletePin: () => void;
  onAddPinAsWaypoint: (pin: DroppedPin) => void;
  onToggleTraffic: () => void;
}

const SOURCE_ID = 'haulsafe-routes';
const RISK_ZONES_LAYER_ID = 'haulsafe-risk-zones';
const RISK_SEGMENTS_SOURCE_ID = 'haulsafe-risk-segments';
const RISK_SEGMENTS_LAYER_ID = 'haulsafe-risk-segments-line';
const LAYER_RECOMMENDED_CASING_ID = 'haulsafe-routes-recommended-casing';
const LAYER_ALT_CASING_ID = 'haulsafe-routes-alt-casing';
const LAYER_ACTIVE_CASING_ID = 'haulsafe-routes-active-casing';
const LAYER_ALT_ID = 'haulsafe-routes-alt';
const LAYER_ACTIVE_ID = 'haulsafe-routes-active';
const CHECKPOINT_SOURCE_ID = 'haulsafe-checkpoints';
const CHECKPOINT_LAYER_ID = 'haulsafe-checkpoints-dots';
const CHECKPOINT_LABELS_LAYER_ID = 'haulsafe-checkpoint-labels';
const ROUTE_LABELS_SOURCE_ID = 'haulsafe-route-labels';
const ROUTE_LABELS_LAYER_ID = 'haulsafe-route-labels-text';
const TRAFFIC_FLOW_SOURCE_ID = 'haulsafe-traffic-flow';
const TRAFFIC_FLOW_LAYER_ID = 'haulsafe-traffic-flow-line';
const TRAFFIC_INCIDENTS_SOURCE_ID = 'haulsafe-traffic-incidents';
const TRAFFIC_INCIDENTS_LAYER_ID = 'haulsafe-traffic-incidents-dots';
const POI_SOURCE_ID = 'haulsafe-pois';
const POI_CLUSTER_LAYER_ID = 'haulsafe-poi-clusters';
const POI_CLUSTER_COUNT_LAYER_ID = 'haulsafe-poi-cluster-count';
const POI_POINT_LAYER_ID = 'haulsafe-poi-points';
const POI_LABEL_LAYER_ID = 'haulsafe-poi-labels';

const POI_COLOR_MAP: Record<string, string> = Object.fromEntries(
  POI_CATEGORIES.map((c) => [c.id, c.color]),
);

const RISK_HEX_COLORS: Record<number, string> = {
  0: '#10b981',
  1: '#eab308',
  2: '#f97316',
  3: '#ef4444',
  4: '#991b1b',
};

function buildCheckpointPopupNode(props: Record<string, unknown>): HTMLElement {
  const root = document.createElement('div');
  root.className = 'map-popup-card';

  const header = document.createElement('div');
  header.className = 'map-popup-header';

  const title = document.createElement('strong');
  const kind = String(props.kind ?? 'waypoint');
  const mile = Number(props.distanceMiles ?? 0).toFixed(1);
  title.textContent =
    kind === 'origin'
      ? 'Start (0.0 mi)'
      : kind === 'destination'
        ? `Destination (${mile} mi)`
        : `Mile ${mile}`;
  header.appendChild(title);

  const riskLevel = Number(props.riskLevel ?? 0);
  const riskLabel = String(props.riskLabel ?? '');
  if (riskLabel) {
    const badge = document.createElement('span');
    badge.className = `map-popup-risk risk-${riskLevel}`;
    badge.textContent = riskLabel;
    header.appendChild(badge);
  }
  root.appendChild(header);

  const eta = document.createElement('div');
  eta.className = 'map-popup-eta';
  eta.textContent = String(props.etaDisplay ?? '');
  root.appendChild(eta);

  const weather = document.createElement('div');
  weather.className = 'map-popup-weather';
  weather.textContent =
    props.hasWeather === false
      ? 'Weather data unavailable'
      : `Wind ${Number(props.windMph ?? 0).toFixed(1)} mph · ` +
        `Rain ${Number(props.rainfallIn ?? 0).toFixed(2)} in · ` +
        `Snow ${Number(props.snowfallIn ?? 0).toFixed(2)} in`;
  root.appendChild(weather);

  return root;
}

export function TruckMap({
  plan,
  selectedRouteId,
  focusedCheckpoint,
  originLocation,
  destinationLocation,
  waypoints,
  mapSelectionMode,
  droppedPin,
  pois,
  trafficData,
  trafficEnabled,
  trafficLoading,
  trafficError,
  loading,
  sidebarCollapsed = false,
  driverPosition = null,
  tripStatus = 'idle',
  centerOnDriverSeq = 0,
  onSelectRoute,
  onChangeSelectionMode,
  onMapSelectCoordinate,
  onDragOrigin,
  onDragDestination,
  onDragWaypoint,
  onDropPin,
  onUpdatePinLabel,
  onDeletePin,
  onAddPinAsWaypoint,
  onToggleTraffic,
}: TruckMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const pinMarkerRef = useRef<maplibregl.Marker | null>(null);
  const driverMarkerRef = useRef<maplibregl.Marker | null>(null);
  const activePopupRef = useRef<maplibregl.Popup | null>(null);
  const listenersBoundRef = useRef(false);

  const onSelectRef = useRef(onSelectRoute);
  onSelectRef.current = onSelectRoute;
  const onDropPinRef = useRef(onDropPin);
  onDropPinRef.current = onDropPin;
  const selectionModeRef = useRef(mapSelectionMode);
  selectionModeRef.current = mapSelectionMode;
  const onMapSelectRef = useRef(onMapSelectCoordinate);
  onMapSelectRef.current = onMapSelectCoordinate;
  const onDragOriginRef = useRef(onDragOrigin);
  onDragOriginRef.current = onDragOrigin;
  const onDragDestRef = useRef(onDragDestination);
  onDragDestRef.current = onDragDestination;
  const onDragWpRef = useRef(onDragWaypoint);
  onDragWpRef.current = onDragWaypoint;

  const [styleError, setStyleError] = useState(false);
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [mapStyleId, setMapStyleId] = useState<MapStyleId>('standard');

  const heatmapEnabledRef = useRef(heatmapEnabled);
  heatmapEnabledRef.current = heatmapEnabled;
  const trafficEnabledRef = useRef(trafficEnabled);
  trafficEnabledRef.current = trafficEnabled;
  const trafficDataRef = useRef(trafficData);
  trafficDataRef.current = trafficData;
  const poisRef = useRef(pois);
  poisRef.current = pois;
  const pendingFitRef = useRef(false);

  const activeRoute = useMemo(() => {
    if (!plan || plan.routes.length === 0) return null;
    return plan.routes.find((r) => r.id === selectedRouteId) ?? plan.routes[0] ?? null;
  }, [plan, selectedRouteId]);

  const heatmapData = useMemo(() => buildRouteHeatmapData(activeRoute), [activeRoute]);

  const ensureLayers = useCallback((map: maplibregl.Map) => {
    if (!map.getSource(RISK_SEGMENTS_SOURCE_ID)) {
      map.addSource(RISK_SEGMENTS_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource(SOURCE_ID)) {
      map.addSource(SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource(CHECKPOINT_SOURCE_ID)) {
      map.addSource(CHECKPOINT_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource(ROUTE_LABELS_SOURCE_ID)) {
      map.addSource(ROUTE_LABELS_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource(TRAFFIC_FLOW_SOURCE_ID)) {
      map.addSource(TRAFFIC_FLOW_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource(TRAFFIC_INCIDENTS_SOURCE_ID)) {
      map.addSource(TRAFFIC_INCIDENTS_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource(POI_SOURCE_ID)) {
      map.addSource(POI_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        cluster: true,
        clusterMaxZoom: 12,
        clusterRadius: 45,
      });
    }

    const vis = heatmapEnabledRef.current ? 'visible' : 'none';

    if (!map.getLayer(LAYER_RECOMMENDED_CASING_ID)) {
      map.addLayer({
        id: LAYER_RECOMMENDED_CASING_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'recommended'], true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#10b981', 'line-width': 9, 'line-opacity': 0.35 },
      });
    }
    if (!map.getLayer(LAYER_ALT_CASING_ID)) {
      map.addLayer({
        id: LAYER_ALT_CASING_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'selected'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#020617', 'line-width': 4.8, 'line-opacity': 0.72 },
      });
    }
    if (!map.getLayer(LAYER_ALT_ID)) {
      map.addLayer({
        id: LAYER_ALT_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'selected'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 2.8,
          'line-opacity': 0.85,
          'line-dasharray': [2.2, 1.4],
        },
      });
    }
    if (!map.getLayer(LAYER_ACTIVE_CASING_ID)) {
      map.addLayer({
        id: LAYER_ACTIVE_CASING_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'selected'], true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#020617', 'line-width': 7.5, 'line-opacity': 0.9 },
      });
    }
    if (!map.getLayer(LAYER_ACTIVE_ID)) {
      map.addLayer({
        id: LAYER_ACTIVE_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'selected'], true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 4.5, 'line-opacity': 1 },
      });
    }
    if (!map.getLayer(RISK_SEGMENTS_LAYER_ID)) {
      map.addLayer({
        id: RISK_SEGMENTS_LAYER_ID,
        type: 'line',
        source: RISK_SEGMENTS_SOURCE_ID,
        filter: ['>', ['get', 'riskLevel'], 0],
        layout: { 'line-join': 'round', 'line-cap': 'round', visibility: vis },
        paint: { 'line-color': ['get', 'color'], 'line-width': 5, 'line-opacity': 0.78 },
      });
    }
    if (!map.getLayer(RISK_ZONES_LAYER_ID)) {
      map.addLayer({
        id: RISK_ZONES_LAYER_ID,
        type: 'circle',
        source: CHECKPOINT_SOURCE_ID,
        filter: ['>', ['get', 'riskLevel'], 0],
        layout: { visibility: vis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 11, 10, 20],
          'circle-color': ['get', 'riskColor'],
          'circle-opacity': 0.16,
          'circle-stroke-color': ['get', 'riskColor'],
          'circle-stroke-width': 1,
          'circle-stroke-opacity': 0.45,
        },
      });
    }
    if (!map.getLayer(CHECKPOINT_LAYER_ID)) {
      map.addLayer({
        id: CHECKPOINT_LAYER_ID,
        type: 'circle',
        source: CHECKPOINT_SOURCE_ID,
        paint: {
          'circle-radius': 5.5,
          'circle-color': ['get', 'riskColor'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });
    }
    if (!map.getLayer(CHECKPOINT_LABELS_LAYER_ID)) {
      map.addLayer({
        id: CHECKPOINT_LABELS_LAYER_ID,
        type: 'symbol',
        source: CHECKPOINT_SOURCE_ID,
        minzoom: 6,
        layout: {
          'text-field': ['get', 'mileLabel'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10.5,
          'text-offset': [0, -1.1],
          'text-anchor': 'bottom',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#f1f5f9',
          'text-halo-color': '#020617',
          'text-halo-width': 1.75,
        },
      });
    }
    if (!map.getLayer(ROUTE_LABELS_LAYER_ID)) {
      map.addLayer({
        id: ROUTE_LABELS_LAYER_ID,
        type: 'symbol',
        source: ROUTE_LABELS_SOURCE_ID,
        minzoom: 2,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 11, 8, 13],
          'text-offset': [0, 1.4],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': '#020617',
          'text-halo-width': 2,
        },
      });
    }

    const trafficVis = trafficEnabledRef.current ? 'visible' : 'none';
    if (!map.getLayer(TRAFFIC_FLOW_LAYER_ID)) {
      map.addLayer({
        id: TRAFFIC_FLOW_LAYER_ID,
        type: 'line',
        source: TRAFFIC_FLOW_SOURCE_ID,
        layout: { 'line-join': 'round', 'line-cap': 'round', visibility: trafficVis },
        paint: { 'line-color': ['get', 'color'], 'line-width': 3.5, 'line-opacity': 0.85 },
      });
    }
    if (!map.getLayer(TRAFFIC_INCIDENTS_LAYER_ID)) {
      map.addLayer({
        id: TRAFFIC_INCIDENTS_LAYER_ID,
        type: 'circle',
        source: TRAFFIC_INCIDENTS_SOURCE_ID,
        layout: { visibility: trafficVis },
        paint: {
          'circle-radius': 6,
          'circle-color': ['case', ['get', 'roadClosed'], '#991b1b', '#f97316'],
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.5,
        },
      });
    }
    if (!map.getLayer(POI_CLUSTER_LAYER_ID)) {
      map.addLayer({
        id: POI_CLUSTER_LAYER_ID,
        type: 'circle',
        source: POI_SOURCE_ID,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#0284c7',
          'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 25, 22],
          'circle-stroke-color': '#e0f2fe',
          'circle-stroke-width': 1.5,
        },
      });
    }
    if (!map.getLayer(POI_CLUSTER_COUNT_LAYER_ID)) {
      map.addLayer({
        id: POI_CLUSTER_COUNT_LAYER_ID,
        type: 'symbol',
        source: POI_SOURCE_ID,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 11,
        },
        paint: { 'text-color': '#ffffff' },
      });
    }
    if (!map.getLayer(POI_POINT_LAYER_ID)) {
      map.addLayer({
        id: POI_POINT_LAYER_ID,
        type: 'circle',
        source: POI_SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': 6.5,
          'circle-color': ['get', 'color'],
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 1.5,
        },
      });
    }
    if (!map.getLayer(POI_LABEL_LAYER_ID)) {
      map.addLayer({
        id: POI_LABEL_LAYER_ID,
        type: 'symbol',
        source: POI_SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        minzoom: 9,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10.5,
          'text-offset': [0, 1.1],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#bae6fd',
          'text-halo-color': '#020617',
          'text-halo-width': 1.75,
        },
      });
    }

    if (!listenersBoundRef.current) {
      listenersBoundRef.current = true;

      map.on('click', CHECKPOINT_LAYER_ID, (e) => {
        const feature = e.features?.[0];
        const props = feature?.properties as Record<string, unknown> | undefined;
        const coords =
          feature?.geometry.type === 'Point'
            ? (feature.geometry.coordinates as [number, number])
            : null;
        if (!props || !coords) return;

        activePopupRef.current?.remove();
        activePopupRef.current = new maplibregl.Popup({ offset: 12 })
          .setLngLat(coords)
          .setDOMContent(buildCheckpointPopupNode(props))
          .addTo(map);
      });

      map.on('mouseenter', CHECKPOINT_LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', CHECKPOINT_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });

      for (const layerId of [LAYER_ALT_ID, LAYER_ACTIVE_ID]) {
        map.on('click', layerId, (e) => {
          const feature = e.features?.[0];
          const routeId = feature?.properties?.routeId;
          if (typeof routeId === 'string') {
            onSelectRef.current(routeId);
          }
        });
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      map.on('click', (e) => {
        const mode = selectionModeRef.current;
        if (mode !== 'none') {
          onMapSelectRef.current(mode, e.lngLat.lat, e.lngLat.lng);
          return;
        }
        const hitLayers = [
          CHECKPOINT_LAYER_ID,
          LAYER_ACTIVE_ID,
          LAYER_ALT_ID,
          TRAFFIC_INCIDENTS_LAYER_ID,
          POI_CLUSTER_LAYER_ID,
          POI_POINT_LAYER_ID,
        ].filter((id) => Boolean(map.getLayer(id)));
        const features = hitLayers.length > 0 ? map.queryRenderedFeatures(e.point, { layers: hitLayers }) : [];
        if (features.length > 0) return;
        onDropPinRef.current(e.lngLat.lat, e.lngLat.lng);
      });

      map.on('click', TRAFFIC_INCIDENTS_LAYER_ID, (e) => {
        const f = e.features?.[0];
        const p = f?.properties as Record<string, unknown> | undefined;
        const coords =
          f?.geometry.type === 'Point' ? (f.geometry.coordinates as [number, number]) : null;
        if (!p || !coords) return;
        activePopupRef.current?.remove();
        const box = document.createElement('div');
        box.className = 'map-popup-card';
        const title = document.createElement('strong');
        title.textContent = `${String(p.type ?? 'Incident')}${p.roadClosed ? ' (ROAD CLOSED)' : ''}`;
        const desc = document.createElement('div');
        desc.textContent = String(p.description ?? '');
        box.appendChild(title);
        box.appendChild(desc);
        activePopupRef.current = new maplibregl.Popup({ offset: 10 })
          .setLngLat(coords)
          .setDOMContent(box)
          .addTo(map);
      });

      map.on('click', POI_POINT_LAYER_ID, (e) => {
        const f = e.features?.[0];
        const p = f?.properties as Record<string, unknown> | undefined;
        const coords =
          f?.geometry.type === 'Point' ? (f.geometry.coordinates as [number, number]) : null;
        if (!p || !coords) return;
        activePopupRef.current?.remove();
        const box = document.createElement('div');
        box.className = 'map-popup-card';
        const title = document.createElement('strong');
        title.textContent = String(p.name ?? 'Facility');
        const sub = document.createElement('div');
        sub.className = 'map-popup-eta';
        sub.textContent = `${String(p.categoryLabel ?? '')} · ${Number(p.distMiles ?? 0).toFixed(1)} mi off-route`;
        const meta = document.createElement('div');
        meta.className = 'map-popup-weather';
        meta.textContent = `Diesel: ${String(p.dieselPrice)} · Parking: ${String(p.parkingAvailability)}`;
        box.appendChild(title);
        box.appendChild(sub);
        box.appendChild(meta);
        activePopupRef.current = new maplibregl.Popup({ offset: 10 })
          .setLngLat(coords)
          .setDOMContent(box)
          .addTo(map);
      });
    }
  }, []);

  const syncMapData = useCallback(
    (map: maplibregl.Map, fitRouteBounds: boolean) => {
      const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (!source) return;

      activePopupRef.current?.remove();
      activePopupRef.current = null;
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];

      const checkpointSource = map.getSource(CHECKPOINT_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      const routeLabelsSource = map.getSource(ROUTE_LABELS_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      const riskSegmentsSource = map.getSource(RISK_SEGMENTS_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;

      const routeLabelFeatures: Array<{
        type: 'Feature';
        properties: { label: string; role: string };
        geometry: { type: 'Point'; coordinates: [number, number] };
      }> = [];

      // Render draggable synchronized Origin (green), Destination (red), and Waypoints (blue)
      const effOrigin =
        originLocation?.lat != null && originLocation?.lng != null
          ? originLocation
          : plan?.origin ?? null;
      if (effOrigin && effOrigin.lat != null && effOrigin.lng != null) {
        const originMarker = new maplibregl.Marker({ color: '#10b981', draggable: true })
          .setLngLat([effOrigin.lng, effOrigin.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 18 }).setText(
              `Origin: ${effOrigin.label ?? `${effOrigin.lat.toFixed(4)}, ${effOrigin.lng.toFixed(4)}`}`,
            ),
          )
          .addTo(map);
        originMarker.on('dragend', () => {
          const pos = originMarker.getLngLat();
          onDragOriginRef.current(pos.lat, pos.lng);
        });
        markersRef.current.push(originMarker);
        routeLabelFeatures.push({
          type: 'Feature',
          properties: {
            label: effOrigin.label ? `Origin: ${effOrigin.label}` : 'Origin',
            role: 'origin',
          },
          geometry: { type: 'Point', coordinates: [effOrigin.lng, effOrigin.lat] },
        });
      }

      const effDest =
        destinationLocation?.lat != null && destinationLocation?.lng != null
          ? destinationLocation
          : plan?.destination ?? null;
      if (effDest && effDest.lat != null && effDest.lng != null) {
        const destMarker = new maplibregl.Marker({ color: '#ef4444', draggable: true })
          .setLngLat([effDest.lng, effDest.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 18 }).setText(
              `Destination: ${effDest.label ?? `${effDest.lat.toFixed(4)}, ${effDest.lng.toFixed(4)}`}`,
            ),
          )
          .addTo(map);
          destMarker.on('dragend', () => {
            const pos = destMarker.getLngLat();
            onDragDestRef.current(pos.lat, pos.lng);
          });
          markersRef.current.push(destMarker);
          routeLabelFeatures.push({
            type: 'Feature',
            properties: {
              label: effDest.label ? `Dest: ${effDest.label}` : 'Destination',
              role: 'destination',
            },
            geometry: { type: 'Point', coordinates: [effDest.lng, effDest.lat] },
          });
        }

      for (let i = 0; i < waypoints.length; i++) {
        const wp = waypoints[i];
        if (wp.lat != null && wp.lng != null) {
          const wpMarker = new maplibregl.Marker({ color: '#3b82f6', draggable: true })
            .setLngLat([wp.lng, wp.lat])
            .setPopup(
              new maplibregl.Popup({ offset: 18 }).setText(
                `Waypoint ${i + 1}: ${wp.label ?? `${wp.lat.toFixed(4)}, ${wp.lng.toFixed(4)}`}`,
              ),
            )
            .addTo(map);
          const wpIdx = i;
          wpMarker.on('dragend', () => {
            const pos = wpMarker.getLngLat();
            onDragWpRef.current(wpIdx, pos.lat, pos.lng);
          });
          markersRef.current.push(wpMarker);
          routeLabelFeatures.push({
            type: 'Feature',
            properties: {
              label: wp.label ? `Stop ${i + 1}: ${wp.label}` : `Stop ${i + 1}`,
              role: 'waypoint',
            },
            geometry: { type: 'Point', coordinates: [wp.lng, wp.lat] },
          });
        }
      }

      routeLabelsSource?.setData({
        type: 'FeatureCollection',
        features: routeLabelFeatures,
      });

      if (!plan || plan.routes.length === 0) {
        source.setData({ type: 'FeatureCollection', features: [] });
        checkpointSource?.setData({ type: 'FeatureCollection', features: [] });
        riskSegmentsSource?.setData({ type: 'FeatureCollection', features: [] });
        return;
      }

      const recommendedId = plan.meta.recommendation?.recommended_route_id ?? null;
      riskSegmentsSource?.setData({
        type: 'FeatureCollection',
        features: heatmapData.segments,
      });

      if (checkpointSource) {
        const cpFeatures = (activeRoute?.checkpoints ?? []).map((cp) => {
          const hasWeather = Boolean(cp.weather);
          const riskLevel = cp.risk?.level ?? 0;
          return {
            type: 'Feature' as const,
            properties: {
              kind: cp.kind,
              distanceMiles: cp.distance_miles,
              etaDisplay: cp.eta_display,
              hasWeather,
              windMph: cp.weather?.wind_speed_mph ?? 0,
              rainfallIn: cp.weather?.rainfall_in ?? 0,
              snowfallIn: cp.weather?.snowfall_in ?? 0,
              riskLevel: cp.risk ? riskLevel : -1,
              riskLabel: cp.risk?.label ?? (hasWeather ? '' : 'Unknown'),
              riskColor: cp.risk ? (RISK_HEX_COLORS[riskLevel] ?? '#f8fafc') : '#64748b',
              mileLabel:
                cp.kind === 'origin'
                  ? 'Start'
                  : cp.kind === 'destination'
                    ? 'Dest'
                    : `Mi ${Math.round(cp.distance_miles)}`,
            },
            geometry: {
              type: 'Point' as const,
              coordinates: [cp.lng, cp.lat],
            },
          };
        });
        checkpointSource.setData({
          type: 'FeatureCollection',
          features: cpFeatures,
        });
      }

      const features = plan.routes.map((route, idx) => ({
        type: 'Feature' as const,
        properties: {
          routeId: route.id,
          color: getRouteColor(idx),
          selected: route.id === selectedRouteId,
          recommended: recommendedId !== null && route.id === recommendedId,
        },
        geometry: route.geometry,
      }));

      source.setData({
        type: 'FeatureCollection',
        features,
      });

      if (fitRouteBounds) {
        const bbox = activeRoute?.bbox ?? plan.bbox;
        if (bbox && bbox.length === 4) {
          map.fitBounds(
            [
              [bbox[0], bbox[1]],
              [bbox[2], bbox[3]],
            ],
            { padding: 64, maxZoom: 12, duration: 700 },
          );
        }
      }
    },
    [plan, selectedRouteId, activeRoute, heatmapData, originLocation, destinationLocation, waypoints],
  );

  const syncTrafficLayers = useCallback((map: maplibregl.Map) => {
    const enabled = trafficEnabledRef.current;
    const data = trafficDataRef.current;
    const vis = enabled ? 'visible' : 'none';
    if (map.getLayer(TRAFFIC_FLOW_LAYER_ID)) {
      map.setLayoutProperty(TRAFFIC_FLOW_LAYER_ID, 'visibility', vis);
    }
    if (map.getLayer(TRAFFIC_INCIDENTS_LAYER_ID)) {
      map.setLayoutProperty(TRAFFIC_INCIDENTS_LAYER_ID, 'visibility', vis);
    }

    const flowSource = map.getSource(TRAFFIC_FLOW_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    const incSource = map.getSource(TRAFFIC_INCIDENTS_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!enabled || !data) {
      flowSource?.setData({ type: 'FeatureCollection', features: [] });
      incSource?.setData({ type: 'FeatureCollection', features: [] });
      return;
    }

    flowSource?.setData({
      type: 'FeatureCollection',
      features: data.flow_segments.map((seg) => ({
        type: 'Feature',
        properties: { color: seg.color, jamFactor: seg.jam_factor },
        geometry: { type: 'LineString', coordinates: seg.coordinates },
      })),
    });
    incSource?.setData({
      type: 'FeatureCollection',
      features: data.incidents.map((inc) => ({
        type: 'Feature',
        properties: {
          type: inc.type,
          criticality: inc.criticality,
          roadClosed: inc.road_closed,
          description: inc.description,
        },
        geometry: { type: 'Point', coordinates: [inc.lng, inc.lat] },
      })),
    });
  }, []);

  const syncPoiLayers = useCallback((map: maplibregl.Map) => {
    const poiSource = map.getSource(POI_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (!poiSource) return;
    poiSource.setData({
      type: 'FeatureCollection',
      features: poisRef.current.map((poi) => ({
        type: 'Feature',
        properties: {
          id: poi.id,
          name: poi.name,
          categoryLabel: poi.category_label,
          distMiles: poi.distance_from_route_miles,
          dieselPrice: poi.diesel_price,
          parkingAvailability: poi.parking_availability,
          color: POI_COLOR_MAP[poi.category] ?? '#0ea5e9',
        },
        geometry: { type: 'Point', coordinates: [poi.lng, poi.lat] },
      })),
    });
  }, []);

  const syncMapDataRef = useRef(syncMapData);
  syncMapDataRef.current = syncMapData;
  const syncTrafficRef = useRef(syncTrafficLayers);
  syncTrafficRef.current = syncTrafficLayers;
  const syncPoisRef = useRef(syncPoiLayers);
  syncPoisRef.current = syncPoiLayers;

  useEffect(() => {
    if (!containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: getMapLibreStyle('standard'),
      center: [-94.5, 39.8],
      zoom: 4.1,
    });

    map.addControl(new maplibregl.NavigationControl(), 'top-right');

    map.on('error', () => {
      setStyleError(true);
    });

    map.on('style.load', () => {
      setStyleError(false);
      ensureLayers(map);
      syncMapDataRef.current(map, pendingFitRef.current);
      pendingFitRef.current = false;
      syncTrafficRef.current(map);
      syncPoisRef.current(map);
    });

    mapRef.current = map;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.resize();
          })
        : null;
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      resizeObserver?.disconnect();
      activePopupRef.current?.remove();
      activePopupRef.current = null;
      pinMarkerRef.current?.remove();
      pinMarkerRef.current = null;
      driverMarkerRef.current?.remove();
      driverMarkerRef.current = null;
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
      listenersBoundRef.current = false;
    };
  }, [ensureLayers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (map.isStyleLoaded() && map.getSource(SOURCE_ID)) {
      syncMapData(map, true);
    } else {
      pendingFitRef.current = true;
    }
  }, [plan, selectedRouteId, activeRoute, heatmapData, waypoints, syncMapData]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const vis = heatmapEnabled ? 'visible' : 'none';
    if (map.getLayer(RISK_ZONES_LAYER_ID)) {
      map.setLayoutProperty(RISK_ZONES_LAYER_ID, 'visibility', vis);
    }
    if (map.getLayer(RISK_SEGMENTS_LAYER_ID)) {
      map.setLayoutProperty(RISK_SEGMENTS_LAYER_ID, 'visibility', vis);
    }
  }, [heatmapEnabled]);

  // Sync traffic overlay visibility and data independently from weather heatmap
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    syncTrafficLayers(map);
  }, [trafficEnabled, trafficData, syncTrafficLayers]);

  // Sync clustered POI markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    syncPoiLayers(map);
  }, [pois, syncPoiLayers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = mapSelectionMode !== 'none' ? 'crosshair' : '';
  }, [mapSelectionMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.resize();
    const timer = window.setTimeout(() => {
      mapRef.current?.resize();
    }, 260);
    return () => window.clearTimeout(timer);
  }, [sidebarCollapsed]);

  // Update live moving truck marker without recreating the map or touching route layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!driverPosition || tripStatus === 'idle' || tripStatus === 'ended') {
      driverMarkerRef.current?.remove();
      driverMarkerRef.current = null;
      return;
    }

    const popupText =
      `Live Truck (${tripStatus === 'paused' ? 'Paused' : 'Active'}): ` +
      `${driverPosition.lat.toFixed(5)}, ${driverPosition.lng.toFixed(5)} (±${Math.round(driverPosition.accuracyMeters)} m)`;

    if (!driverMarkerRef.current) {
      const el = document.createElement('div');
      el.className = 'driver-truck-marker';
      el.setAttribute('aria-label', 'Live truck position');
      el.textContent = 'TRK';
      driverMarkerRef.current = new maplibregl.Marker({ element: el, draggable: false })
        .setLngLat([driverPosition.lng, driverPosition.lat])
        .setPopup(new maplibregl.Popup({ offset: 18 }).setText(popupText))
        .addTo(map);
    } else {
      driverMarkerRef.current.setLngLat([driverPosition.lng, driverPosition.lat]);
      driverMarkerRef.current.getPopup()?.setText(popupText);
    }
  }, [driverPosition, tripStatus]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !driverPosition || centerOnDriverSeq <= 0) return;
    map.flyTo({
      center: [driverPosition.lng, driverPosition.lat],
      zoom: Math.max(map.getZoom(), 11),
      duration: 500,
    });
  }, [centerOnDriverSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync draggable dropped pin marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    pinMarkerRef.current?.remove();
    pinMarkerRef.current = null;

    if (!droppedPin) return;

    const marker = new maplibregl.Marker({ color: '#38bdf8', draggable: true })
      .setLngLat([droppedPin.lng, droppedPin.lat])
      .addTo(map);

    marker.on('dragend', () => {
      const pos = marker.getLngLat();
      onDropPinRef.current(pos.lat, pos.lng);
    });

    pinMarkerRef.current = marker;
  }, [droppedPin]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusedCheckpoint) return;

    activePopupRef.current?.remove();
    map.flyTo({
      center: [focusedCheckpoint.lng, focusedCheckpoint.lat],
      zoom: Math.max(map.getZoom(), 8),
      duration: 500,
    });

    const riskLevel = focusedCheckpoint.risk?.level ?? 0;
    activePopupRef.current = new maplibregl.Popup({ offset: 12 })
      .setLngLat([focusedCheckpoint.lng, focusedCheckpoint.lat])
      .setDOMContent(
        buildCheckpointPopupNode({
          kind: focusedCheckpoint.kind,
          distanceMiles: focusedCheckpoint.distance_miles,
          etaDisplay: focusedCheckpoint.eta_display,
          windMph: focusedCheckpoint.weather?.wind_speed_mph ?? 0,
          rainfallIn: focusedCheckpoint.weather?.rainfall_in ?? 0,
          snowfallIn: focusedCheckpoint.weather?.snowfall_in ?? 0,
          riskLevel,
          riskLabel: focusedCheckpoint.risk?.label ?? '',
        }),
      )
      .addTo(map);
  }, [focusedCheckpoint]);

  function handleChangeMapStyle(nextId: MapStyleId) {
    if (nextId === mapStyleId) return;
    setMapStyleId(nextId);
    const map = mapRef.current;
    if (!map) return;
    setStyleError(false);
    pendingFitRef.current = false;
    map.setStyle(getMapLibreStyle(nextId));
  }

  function handleFitAllRoutes() {
    const map = mapRef.current;
    if (!map || !plan?.bbox || plan.bbox.length !== 4) return;
    map.fitBounds(
      [
        [plan.bbox[0], plan.bbox[1]],
        [plan.bbox[2], plan.bbox[3]],
      ],
      { padding: 64, maxZoom: 12, duration: 600 },
    );
  }

  return (
    <div className="map-wrapper">
      <div ref={containerRef} className="map-canvas" aria-label="Truck route map" />

      {loading && (
        <div className="map-loading-overlay" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>Calculating truck routes &amp; weather risk...</span>
        </div>
      )}

      {styleError && (
        <div className="map-style-notice" role="status">
          Map basemap tiles could not be loaded; route geometry remains active.
        </div>
      )}

      <div className="map-hud">
        <div className="map-style-bar" role="group" aria-label="Map view selector">
          <Layers size={13} className="legend-icon" />
          {MAP_STYLE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`style-chip ${mapStyleId === opt.id ? 'active' : ''}`}
              onClick={() => handleChangeMapStyle(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="map-style-bar" role="group" aria-label="Map selection mode">
          {(
            [
              { id: 'none', label: 'Browse' },
              { id: 'origin', label: 'Set Origin' },
              { id: 'destination', label: 'Set Destination' },
              { id: 'waypoint', label: 'Add Waypoint' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              className={`style-chip ${mapSelectionMode === mode.id ? 'active' : ''}`}
              onClick={() => onChangeSelectionMode(mode.id)}
              aria-pressed={mapSelectionMode === mode.id}
            >
              {mode.label}
            </button>
          ))}
        </div>

        {mapSelectionMode !== 'none' && (
          <div className="selection-mode-banner" role="status">
            Click anywhere on the map to{' '}
            {mapSelectionMode === 'origin'
              ? 'set Origin (green pin)'
              : mapSelectionMode === 'destination'
                ? 'set Destination (red pin)'
                : 'add Waypoint (blue pin)'}
            .
          </div>
        )}

        {plan && plan.routes.length > 0 && (
          <>
            <div className="map-hud-actions">
              {plan.routes.length > 1 && (
                <button
                  type="button"
                  className="btn-secondary map-fit-btn"
                  onClick={handleFitAllRoutes}
                  title="Zoom to fit all candidate routes"
                >
                  <Maximize2 size={14} /> Fit all routes
                </button>
              )}
              <button
                type="button"
                className={`btn-secondary map-fit-btn ${heatmapEnabled ? 'active-toggle' : ''}`}
                onClick={() => setHeatmapEnabled((prev) => !prev)}
                aria-pressed={heatmapEnabled}
                title="Toggle route weather risk overlay"
              >
                <Flame size={14} /> Risk Heatmap
              </button>
              <button
                type="button"
                className={`btn-secondary map-fit-btn ${trafficEnabled ? 'active-toggle' : ''}`}
                onClick={onToggleTraffic}
                aria-pressed={trafficEnabled}
                disabled={trafficLoading}
                title="Toggle live HERE traffic flow & incidents"
              >
                <Activity size={14} /> {trafficLoading ? 'Traffic...' : 'Live Traffic'}
              </button>
            </div>

            {trafficError && (
              <div className="map-heatmap-warning" role="status">
                {trafficError}
              </div>
            )}

            {trafficEnabled && trafficData && (
              <div className="map-style-notice" role="status">
                Traffic updated: {new Date(trafficData.meta.source_updated_utc).toLocaleTimeString()} ·{' '}
                {trafficData.meta.incident_count} incident(s)
              </div>
            )}

            {heatmapEnabled && heatmapData.status === 'incomplete' && heatmapData.missingReason && (
              <div className="map-heatmap-warning" role="status">
                {heatmapData.missingReason}
              </div>
            )}

            <div className="map-legend" aria-label="Map legend">
              <div className="legend-row">
                <span className="legend-swatch legend-rec" />
                <span>Recommended</span>
              </div>
              <div className="legend-row">
                <span className="legend-swatch legend-alt" />
                <span>Alternative</span>
              </div>
              {heatmapEnabled && (
                <div className="legend-risk-grid">
                  {Object.entries(RISK_LEVEL_META).map(([lvl, meta]) => (
                    <div key={lvl} className="legend-risk-item">
                      <span
                        className="legend-dot"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span>
                        {meta.label} ({lvl})
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="legend-row">
                <Navigation size={11} className="legend-icon" />
                <span>Click map to drop pin</span>
              </div>
            </div>
          </>
        )}

        {droppedPin && (
          <div className="dropped-pin-card" role="region" aria-label="Dropped map pin">
            <div className="dropped-pin-header">
              <strong>Selected Pin</strong>
              <button
                type="button"
                className="alert-close-btn"
                aria-label="Delete dropped pin"
                onClick={onDeletePin}
              >
                <Trash2 size={14} />
              </button>
            </div>
            <div className="dropped-pin-coords">
              {droppedPin.lat.toFixed(5)}, {droppedPin.lng.toFixed(5)}
            </div>
            {droppedPin.loading ? (
              <div className="dropped-pin-status">Reverse-geocoding...</div>
            ) : droppedPin.error ? (
              <div className="dropped-pin-error">{droppedPin.error}</div>
            ) : (
              <input
                type="text"
                aria-label="Edit pin label"
                value={droppedPin.label}
                onChange={(e) => onUpdatePinLabel(e.target.value)}
              />
            )}
            <button
              type="button"
              className="btn-primary pin-add-btn"
              onClick={() => onAddPinAsWaypoint(droppedPin)}
            >
              <MapPinPlus size={14} /> Add as Waypoint
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
