import { Moon, PanelLeftClose, PanelLeftOpen, Printer, ShieldCheck, Sun, Truck, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiClientError,
  fetchHealthStatus,
  fetchTrafficForBbox,
  planTruckRoutes,
  reverseGeocodeLocation,
  searchCorridorPois,
} from './api/routingApi';
import { AlertsPanel } from './components/AlertsPanel';
import { CheckpointTable } from './components/CheckpointTable';
import { DriverTripPanel } from './components/DriverTripPanel';
import { DriveWaitPanel } from './components/DriveWaitPanel';
import { EtaScenariosPanel } from './components/EtaScenariosPanel';
import { ForecastSlider } from './components/ForecastSlider';
import { NavigationAssistant } from './components/NavigationAssistant';
import { PoiPanel } from './components/PoiPanel';
import { RiskTimelineChart } from './components/RiskTimelineChart';
import { RouteComparisonTable } from './components/RouteComparisonTable';
import { RouteForm } from './components/RouteForm';
import { RouteList } from './components/RouteList';
import { TruckMap } from './components/TruckMap';
import type {
  DriverGpsPosition,
  DroppedPin,
  HealthStatus,
  LocationInput,
  MapSelectionMode,
  PoiCategory,
  RouteCheckpoint,
  RoutePlanRequest,
  RoutePlanResponse,
  TrafficResponse,
  TripTrackingStatus,
  TruckPoi,
} from './types/routing';
import { applyForecastOffsetToPlan } from './utils/forecastTimeline';

type DashboardTab = 'comparison' | 'checkpoints' | 'eta' | 'timeline' | 'alerts' | 'facilities';
type ThemeMode = 'dark' | 'light';

const THEME_STORAGE_KEY = 'haulsafe:theme';
const SIDEBAR_STORAGE_KEY = 'haulsafe:sidebarCollapsed';

function readInitialTheme(): ThemeMode {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function readInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readInitialSidebarCollapsed);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<RoutePlanResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [focusedCheckpoint, setFocusedCheckpoint] = useState<RouteCheckpoint | null>(null);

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
  const [waypoints, setWaypoints] = useState<LocationInput[]>([]);
  const [mapSelectionMode, setMapSelectionMode] = useState<MapSelectionMode>('none');
  const [droppedPin, setDroppedPin] = useState<DroppedPin | null>(null);

  const [forecastOffsetHours, setForecastOffsetHours] = useState(0);
  const [activeTab, setActiveTab] = useState<DashboardTab>('comparison');
  const [poiCategories, setPoiCategories] = useState<PoiCategory[]>([
    'truck_stops',
    'fuel_stations',
    'rest_areas',
  ]);
  const [pois, setPois] = useState<TruckPoi[]>([]);
  const [poiLoading, setPoiLoading] = useState(false);
  const [poiError, setPoiError] = useState<string | null>(null);
  const [trafficEnabled, setTrafficEnabled] = useState(false);
  const [trafficData, setTrafficData] = useState<TrafficResponse | null>(null);
  const [trafficLoading, setTrafficLoading] = useState(false);
  const [trafficError, setTrafficError] = useState<string | null>(null);

  const [tripStatus, setTripStatus] = useState<TripTrackingStatus>('idle');
  const [driverPosition, setDriverPosition] = useState<DriverGpsPosition | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [centerOnDriverSeq, setCenterOnDriverSeq] = useState(0);
  const [navEnabled, setNavEnabled] = useState(false);
  const [navVoiceEnabled, setNavVoiceEnabled] = useState(true);
  const watchIdRef = useRef<number | null>(null);
  const tripStartedAtRef = useRef<number | null>(null);

  const stopGpsWatch = useCallback(() => {
    if (
      watchIdRef.current !== null &&
      typeof navigator !== 'undefined' &&
      'geolocation' in navigator
    ) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const beginGpsWatch = useCallback(() => {
    stopGpsWatch();
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsError('Geolocation is not supported by this browser.');
      return;
    }
    setGpsError(null);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        setGpsError(null);
        setDriverPosition({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyMeters: pos.coords.accuracy ?? 0,
          heading: pos.coords.heading ?? null,
          speedMps: pos.coords.speed ?? null,
          timestampMs: pos.timestamp || Date.now(),
        });
      },
      (err) => {
        if (err.code === 1) {
          setGpsError(
            'Location permission denied. Allow browser location access to track your live truck position.',
          );
          stopGpsWatch();
          setTripStatus('paused');
        } else if (err.code === 2) {
          setGpsError('GPS position unavailable. Check device location services.');
        } else if (err.code === 3) {
          setGpsError('GPS location request timed out. Waiting for next signal...');
        } else {
          setGpsError(err.message || 'Unable to read device GPS.');
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
  }, [stopGpsWatch]);

  useEffect(() => {
    return () => {
      stopGpsWatch();
    };
  }, [stopGpsWatch]);

  function handleStartTrip() {
    tripStartedAtRef.current = Date.now();
    setTripStatus('active');
    beginGpsWatch();
  }

  function handlePauseTracking() {
    stopGpsWatch();
    setTripStatus('paused');
  }

  function handleResumeTracking() {
    setTripStatus('active');
    beginGpsWatch();
  }

  function handleEndTrip() {
    stopGpsWatch();
    setTripStatus('ended');
    setDriverPosition(null);
    setGpsError(null);
    tripStartedAtRef.current = null;
  }

  function handleRefreshRemainingWeather() {
    if (!tripStartedAtRef.current) return;
    const elapsedHours = Math.max(
      0,
      Math.min(48, Math.round((Date.now() - tripStartedAtRef.current) / 3_600_000)),
    );
    setForecastOffsetHours(elapsedHours);
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    fetchHealthStatus()
      .then(setHealth)
      .catch(() => {
        setHealth(null);
      });
  }, []);

  const effectivePlan = useMemo(() => {
    if (!plan) return null;
    return applyForecastOffsetToPlan(plan, forecastOffsetHours);
  }, [plan, forecastOffsetHours]);

  const selectedRoute = useMemo(() => {
    if (!effectivePlan || effectivePlan.routes.length === 0) return null;
    return (
      effectivePlan.routes.find((r) => r.id === selectedRouteId) ??
      effectivePlan.routes[0] ??
      null
    );
  }, [effectivePlan, selectedRouteId]);

  function handleSelectRoute(routeId: string) {
    setSelectedRouteId(routeId);
    setFocusedCheckpoint(null);
  }

  function handleSwapLocations() {
    setOriginText(destinationText);
    setDestinationText(originText);
    setOriginSelected(destinationSelected);
    setDestinationSelected(originSelected);
  }

  async function resolveAndApplyCoordinate(
    role: 'origin' | 'destination' | 'waypoint',
    lat: number,
    lng: number,
    waypointIndex?: number,
  ) {
    const fallbackLabel = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    const provisional: LocationInput = { lat, lng, label: fallbackLabel };

    if (role === 'origin') {
      setOriginText(fallbackLabel);
      setOriginSelected(provisional);
    } else if (role === 'destination') {
      setDestinationText(fallbackLabel);
      setDestinationSelected(provisional);
    } else if (waypointIndex !== undefined) {
      setWaypoints((prev) =>
        prev.map((wp, idx) => (idx === waypointIndex ? provisional : wp)),
      );
    } else {
      setWaypoints((prev) => [...prev, provisional]);
    }

    try {
      const result = await reverseGeocodeLocation(lat, lng);
      const resolved: LocationInput = {
        lat: result.lat,
        lng: result.lng,
        label: result.label,
      };
      if (role === 'origin') {
        setOriginText(result.label);
        setOriginSelected(resolved);
      } else if (role === 'destination') {
        setDestinationText(result.label);
        setDestinationSelected(resolved);
      } else if (waypointIndex !== undefined) {
        setWaypoints((prev) =>
          prev.map((wp, idx) => (idx === waypointIndex ? resolved : wp)),
        );
      } else {
        setWaypoints((prev) => {
          const copy = [...prev];
          if (copy.length > 0) {
            copy[copy.length - 1] = resolved;
          }
          return copy;
        });
      }
    } catch {
      // Keep provisional coordinate label if reverse geocoding fails
    }
  }

  function handleMapSelectCoordinate(
    mode: Exclude<MapSelectionMode, 'none'>,
    lat: number,
    lng: number,
  ) {
    setMapSelectionMode('none');
    void resolveAndApplyCoordinate(mode, lat, lng);
  }

  async function handleDropPin(lat: number, lng: number) {
    setDroppedPin({
      lat,
      lng,
      label: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
      loading: true,
      error: null,
    });
    try {
      const result = await reverseGeocodeLocation(lat, lng);
      setDroppedPin({
        lat: result.lat,
        lng: result.lng,
        label: result.label,
        addressLabel: result.address?.label ?? result.label,
        loading: false,
        error: null,
      });
    } catch (err) {
      setDroppedPin({
        lat,
        lng,
        label: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
        loading: false,
        error: err instanceof Error ? err.message : 'Reverse geocoding failed.',
      });
    }
  }

  function handleAddPinAsWaypoint(pin: DroppedPin) {
    setWaypoints((prev) => [
      ...prev,
      { lat: pin.lat, lng: pin.lng, label: pin.label },
    ]);
    setDroppedPin(null);
  }

  function handleRemoveWaypoint(index: number) {
    setWaypoints((prev) => prev.filter((_, idx) => idx !== index));
  }

  function handleTogglePoiCategory(category: PoiCategory) {
    setPoiCategories((prev) =>
      prev.includes(category) ? prev.filter((c) => c !== category) : [...prev, category],
    );
  }

  async function handleSearchPois() {
    if (!selectedRoute) return;
    setPoiLoading(true);
    setPoiError(null);
    try {
      const res = await searchCorridorPois(
        selectedRoute.geometry.coordinates,
        poiCategories,
      );
      setPois(res.pois);
    } catch (err) {
      setPoiError(err instanceof Error ? err.message : 'Failed to search corridor POIs.');
    } finally {
      setPoiLoading(false);
    }
  }

  async function handleToggleTraffic() {
    const next = !trafficEnabled;
    setTrafficEnabled(next);
    setTrafficError(null);
    if (!next || !effectivePlan) return;
    const bbox = selectedRoute?.bbox ?? effectivePlan.bbox;
    setTrafficLoading(true);
    try {
      const data = await fetchTrafficForBbox(bbox);
      setTrafficData(data);
    } catch (err) {
      setTrafficError(err instanceof Error ? err.message : 'Failed to fetch live traffic.');
    } finally {
      setTrafficLoading(false);
    }
  }

  async function handlePlanRoutes(request: RoutePlanRequest) {
    setLoading(true);
    setError(null);
    setFocusedCheckpoint(null);
    setForecastOffsetHours(0);
    try {
      const response = await planTruckRoutes(request);
      setPlan(response);
      setOriginText(response.origin.label);
      setOriginSelected({
        lat: response.origin.lat,
        lng: response.origin.lng,
        label: response.origin.label,
      });
      setDestinationText(response.destination.label);
      setDestinationSelected({
        lat: response.destination.lat,
        lng: response.destination.lng,
        label: response.destination.label,
      });
      const preferredId =
        response.meta.recommendation?.recommended_route_id ?? response.routes[0]?.id ?? null;
      setSelectedRouteId(preferredId);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unexpected error planning truck routes.');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className="sidebar" aria-hidden={sidebarCollapsed}>
        <header className="brand-header">
          <div className="brand-title">
            <Truck size={22} className="brand-icon" />
            <div>
              <h1>HaulSafe</h1>
              <span className="brand-subtitle">Weather-Aware Truck Routing</span>
            </div>
          </div>
          <div className="header-actions">
            {health && (
              <span
                className={`status-pill ${health.here_api_configured ? 'ok' : 'warn'}`}
                title={
                  health.here_api_configured
                    ? 'HERE API key configured on backend'
                    : 'Add HERE_API_KEY to backend/.env'
                }
              >
                <ShieldCheck size={13} />
                {health.here_api_configured ? 'API Ready' : 'Key Needed'}
              </span>
            )}
            <button
              type="button"
              className="icon-header-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-pressed={theme === 'light'}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button
              type="button"
              className="icon-header-btn"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              aria-expanded={!sidebarCollapsed}
            >
              <PanelLeftClose size={16} />
            </button>
          </div>
        </header>

        <RouteForm
          loading={loading}
          originText={originText}
          originSelected={originSelected}
          destinationText={destinationText}
          destinationSelected={destinationSelected}
          waypoints={waypoints}
          onOriginTextChange={(text) => {
            setOriginText(text);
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
          onDestinationTextChange={(text) => {
            setDestinationText(text);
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
          onSwapLocations={handleSwapLocations}
          onRemoveWaypoint={handleRemoveWaypoint}
          onSubmit={handlePlanRoutes}
        />

        {error && (
          <div className="alert-banner alert-error alert-dismissible" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="alert-close-btn"
              aria-label="Dismiss error"
              onClick={() => setError(null)}
            >
              <X size={14} />
            </button>
          </div>
        )}

        <ForecastSlider
          plan={effectivePlan}
          offsetHours={forecastOffsetHours}
          onChangeOffset={setForecastOffsetHours}
        />

        <DriveWaitPanel
          plan={effectivePlan}
          selectedRouteId={selectedRouteId}
          onPreviewOffset={setForecastOffsetHours}
        />

        <DriverTripPanel
          route={selectedRoute}
          tripStatus={tripStatus}
          driverPosition={driverPosition}
          gpsError={gpsError}
          onStartTrip={handleStartTrip}
          onPauseTracking={handlePauseTracking}
          onResumeTracking={handleResumeTracking}
          onEndTrip={handleEndTrip}
          onCenterOnDriver={() => setCenterOnDriverSeq((n) => n + 1)}
          onRefreshRemainingWeather={handleRefreshRemainingWeather}
          navEnabled={navEnabled}
          onToggleNavigation={() => setNavEnabled((prev) => !prev)}
        />

        <RouteList
          plan={effectivePlan}
          loading={loading}
          selectedRouteId={selectedRouteId}
          focusedCheckpointIndex={focusedCheckpoint?.index ?? null}
          onSelectRoute={handleSelectRoute}
          onSelectCheckpoint={setFocusedCheckpoint}
        />

        {effectivePlan && effectivePlan.routes.length > 0 && (
          <section className="sidebar-analytics" aria-label="Trip results and analytics">
            <div className="analytics-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'comparison'}
                className={`tab-btn ${activeTab === 'comparison' ? 'active' : ''}`}
                onClick={() => setActiveTab('comparison')}
              >
                Route Comparison
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'checkpoints'}
                className={`tab-btn ${activeTab === 'checkpoints' ? 'active' : ''}`}
                onClick={() => setActiveTab('checkpoints')}
              >
                Checkpoints ({selectedRoute?.checkpoints?.length ?? 0})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'eta'}
                className={`tab-btn ${activeTab === 'eta' ? 'active' : ''}`}
                onClick={() => setActiveTab('eta')}
              >
                ETA Scenarios
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'timeline'}
                className={`tab-btn ${activeTab === 'timeline' ? 'active' : ''}`}
                onClick={() => setActiveTab('timeline')}
              >
                Risk Timeline
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'alerts'}
                className={`tab-btn ${activeTab === 'alerts' ? 'active' : ''}`}
                onClick={() => setActiveTab('alerts')}
              >
                Alerts
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'facilities'}
                className={`tab-btn ${activeTab === 'facilities' ? 'active' : ''}`}
                onClick={() => setActiveTab('facilities')}
              >
                Facilities ({pois.length})
              </button>
              <button
                type="button"
                className="tab-btn print-sheet-btn"
                onClick={() => window.print()}
                title="Print or save driver route sheet as PDF"
                aria-label="Print driver route sheet"
              >
                <Printer size={13} /> Print Sheet
              </button>
            </div>

            <div className="analytics-body">
              {activeTab === 'comparison' && (
                <RouteComparisonTable
                  plan={effectivePlan}
                  selectedRouteId={selectedRoute?.id ?? null}
                  onSelectRoute={handleSelectRoute}
                />
              )}
              {activeTab === 'checkpoints' && (
                <CheckpointTable
                  route={selectedRoute}
                  focusedCheckpointIndex={focusedCheckpoint?.index ?? null}
                  onSelectCheckpoint={setFocusedCheckpoint}
                />
              )}
              {activeTab === 'eta' && (
                <EtaScenariosPanel
                  plan={effectivePlan}
                  selectedRoute={selectedRoute}
                  onSelectRoute={handleSelectRoute}
                />
              )}
              {activeTab === 'timeline' && <RiskTimelineChart route={selectedRoute} />}
              {activeTab === 'alerts' && (
                <AlertsPanel route={selectedRoute} nwsAlerts={effectivePlan.meta.nws_alerts} />
              )}
              {activeTab === 'facilities' && (
                <PoiPanel
                  hasRoute={Boolean(selectedRoute)}
                  loading={poiLoading}
                  error={poiError}
                  selectedCategories={poiCategories}
                  pois={pois}
                  onToggleCategory={handleTogglePoiCategory}
                  onSearch={handleSearchPois}
                  onAddWaypoint={(poi) =>
                    setWaypoints((prev) => [
                      ...prev,
                      { lat: poi.lat, lng: poi.lng, label: poi.name },
                    ])
                  }
                />
              )}
            </div>
          </section>
        )}
      </aside>

      <main className="workspace-main">
        {sidebarCollapsed && (
          <button
            type="button"
            className="sidebar-reopen-btn"
            onClick={() => setSidebarCollapsed(false)}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            aria-expanded={false}
          >
            <PanelLeftOpen size={17} />
            <span>Panel</span>
          </button>
        )}
        <div className="map-stage">
          <TruckMap
            sidebarCollapsed={sidebarCollapsed}
            driverPosition={driverPosition}
            tripStatus={tripStatus}
            centerOnDriverSeq={centerOnDriverSeq}
            plan={effectivePlan}
            selectedRouteId={selectedRouteId}
            focusedCheckpoint={focusedCheckpoint}
            originLocation={originSelected}
            destinationLocation={destinationSelected}
            waypoints={waypoints}
            mapSelectionMode={mapSelectionMode}
            droppedPin={droppedPin}
            pois={pois.filter((p) => poiCategories.includes(p.category))}
            trafficData={trafficData}
            trafficEnabled={trafficEnabled}
            trafficLoading={trafficLoading}
            trafficError={trafficError}
            loading={loading}
            onSelectRoute={handleSelectRoute}
            onChangeSelectionMode={setMapSelectionMode}
            onMapSelectCoordinate={handleMapSelectCoordinate}
            onDragOrigin={(lat, lng) => void resolveAndApplyCoordinate('origin', lat, lng)}
            onDragDestination={(lat, lng) =>
              void resolveAndApplyCoordinate('destination', lat, lng)
            }
            onDragWaypoint={(idx, lat, lng) =>
              void resolveAndApplyCoordinate('waypoint', lat, lng, idx)
            }
            onDropPin={handleDropPin}
            onUpdatePinLabel={(label) =>
              setDroppedPin((prev) => (prev ? { ...prev, label } : null))
            }
            onDeletePin={() => setDroppedPin(null)}
            onAddPinAsWaypoint={handleAddPinAsWaypoint}
            onToggleTraffic={handleToggleTraffic}
          />
          <NavigationAssistant
            route={selectedRoute}
            enabled={navEnabled}
            voiceEnabled={navVoiceEnabled}
            tripStatus={tripStatus}
            driverPosition={driverPosition}
            gpsError={gpsError}
            onToggleVoice={() => setNavVoiceEnabled((v) => !v)}
            onDisableNavigation={() => setNavEnabled(false)}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
