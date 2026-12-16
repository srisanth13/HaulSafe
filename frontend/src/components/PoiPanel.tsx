import { MapPinPlus, Search } from 'lucide-react';
import type { PoiCategory, TruckPoi } from '../types/routing';

export const POI_CATEGORIES: { id: PoiCategory; label: string; color: string }[] = [
  { id: 'truck_stops', label: 'Truck Stops', color: '#0ea5e9' },
  { id: 'rest_areas', label: 'Rest Areas', color: '#10b981' },
  { id: 'restaurants', label: 'Restaurants', color: '#f59e0b' },
  { id: 'fuel_stations', label: 'Fuel Stations', color: '#ec4899' },
  { id: 'weigh_stations', label: 'Weigh Stations', color: '#8b5cf6' },
  { id: 'truck_parking', label: 'Truck Parking', color: '#06b6d4' },
];

interface PoiPanelProps {
  hasRoute: boolean;
  loading: boolean;
  error: string | null;
  selectedCategories: PoiCategory[];
  pois: TruckPoi[];
  onToggleCategory: (category: PoiCategory) => void;
  onSearch: () => void;
  onAddWaypoint: (poi: TruckPoi) => void;
}

export function PoiPanel({
  hasRoute,
  loading,
  error,
  selectedCategories,
  pois,
  onToggleCategory,
  onSearch,
  onAddWaypoint,
}: PoiPanelProps) {
  const visiblePois = pois.filter((p) => selectedCategories.includes(p.category));

  return (
    <div className="poi-panel">
      <div className="table-toolbar">
        <h3>Truck Facilities &amp; POIs ({visiblePois.length})</h3>
        <button
          type="button"
          className="btn-secondary"
          disabled={!hasRoute || loading || selectedCategories.length === 0}
          onClick={onSearch}
        >
          <Search size={13} />
          {loading ? 'Searching Corridor...' : 'Find Along Route'}
        </button>
      </div>

      <div className="poi-filters">
        {POI_CATEGORIES.map((cat) => {
          const active = selectedCategories.includes(cat.id);
          return (
            <button
              key={cat.id}
              type="button"
              className={`preset-chip ${active ? 'active' : ''}`}
              onClick={() => onToggleCategory(cat.id)}
              aria-pressed={active}
            >
              <span
                className="legend-dot"
                style={{ backgroundColor: cat.color, display: 'inline-block', marginRight: 5 }}
              />
              {cat.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="alert-banner alert-error" role="alert">
          {error}
        </div>
      )}

      {visiblePois.length === 0 ? (
        <p className="table-empty">
          {hasRoute
            ? 'Select categories and click "Find Along Route" to search truck facilities near the corridor.'
            : 'Plan a truck route first to search corridor facilities.'}
        </p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Facility</th>
                <th>Category</th>
                <th>Off-Route</th>
                <th>Est. Detour</th>
                <th>Diesel</th>
                <th>Parking</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {visiblePois.map((poi) => (
                <tr key={poi.id}>
                  <td title={poi.address}>
                    <strong>{poi.name}</strong>
                  </td>
                  <td>{poi.category_label}</td>
                  <td>{poi.distance_from_route_miles.toFixed(1)} mi</td>
                  <td>
                    +{poi.estimated_detour_miles.toFixed(1)} mi (~{poi.estimated_detour_minutes}m)
                  </td>
                  <td>{poi.diesel_price}</td>
                  <td>{poi.parking_availability}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => onAddWaypoint(poi)}
                      title="Add this facility as a route waypoint"
                    >
                      <MapPinPlus size={13} /> Add Stop
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
