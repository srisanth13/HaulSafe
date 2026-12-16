import {
  ArrowUpDown,
  CalendarClock,
  LocateFixed,
  Navigation,
  Scale,
  SlidersHorizontal,
  Truck,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  CargoWeightUnit,
  CheckpointSpacingMiles,
  LocationInput,
  RoutePlanRequest,
  RoutingPreference,
  TruckProfileInput,
  TruckProfilePreset,
} from '../types/routing';
import {
  CARGO_UNIT_LABELS,
  CHECKPOINT_SPACING_OPTIONS,
  computeGrossWeightSummary,
  convertCargoToLb,
  convertLbToCargoUnit,
  formatLocalDateTimeWithOffset,
  getDefaultDepartureLocal,
  MAX_CARGO_WEIGHT_LB,
  MAX_EMPTY_TRUCK_WEIGHT_LB,
  MIN_EMPTY_TRUCK_WEIGHT_LB,
  parseLocationInput,
  TRUCK_PRESETS,
  validateCargoWeightLb,
  validateTruckProfile,
} from '../utils/formatters';
import { LocationAutocomplete } from './LocationAutocomplete';

interface RouteFormProps {
  loading: boolean;
  originText: string;
  originSelected: LocationInput | null;
  destinationText: string;
  destinationSelected: LocationInput | null;
  waypoints: LocationInput[];
  onOriginTextChange: (text: string) => void;
  onOriginSelect: (loc: LocationInput) => void;
  onOriginClear: () => void;
  onDestinationTextChange: (text: string) => void;
  onDestinationSelect: (loc: LocationInput) => void;
  onDestinationClear: () => void;
  onSwapLocations: () => void;
  onRemoveWaypoint: (index: number) => void;
  onSubmit: (request: RoutePlanRequest) => void;
}

export function RouteForm({
  loading,
  originText,
  originSelected,
  destinationText,
  destinationSelected,
  waypoints,
  onOriginTextChange,
  onOriginSelect,
  onOriginClear,
  onDestinationTextChange,
  onDestinationSelect,
  onDestinationClear,
  onSwapLocations,
  onRemoveWaypoint,
  onSubmit,
}: RouteFormProps) {
  const [preset, setPreset] = useState<TruckProfilePreset>('tractor_trailer');
  const [emptyWeightInput, setEmptyWeightInput] = useState(
    String(TRUCK_PRESETS.tractor_trailer.empty_weight_lb),
  );
  const [heightInput, setHeightInput] = useState(
    String(TRUCK_PRESETS.tractor_trailer.height_m),
  );
  const [widthInput, setWidthInput] = useState(
    String(TRUCK_PRESETS.tractor_trailer.width_m),
  );
  const [lengthInput, setLengthInput] = useState(
    String(TRUCK_PRESETS.tractor_trailer.length_m),
  );
  const [axleInput, setAxleInput] = useState(
    String(TRUCK_PRESETS.tractor_trailer.axle_count),
  );
  const [showDimensions, setShowDimensions] = useState(false);

  const [cargoWeightInput, setCargoWeightInput] = useState('25000');
  const [cargoUnit, setCargoUnit] = useState<CargoWeightUnit>('lb');
  const [departureLocal, setDepartureLocal] = useState(getDefaultDepartureLocal);
  const [checkpointSpacing, setCheckpointSpacing] = useState<CheckpointSpacingMiles>(25);
  const [avoidTolls, setAvoidTolls] = useState(false);
  const [avoidHighways, setAvoidHighways] = useState(false);
  const [avoidFerries, setAvoidFerries] = useState(false);
  const [routingPreferences, setRoutingPreferences] = useState<RoutingPreference[]>(['safest']);
  const [maxRoutes, setMaxRoutes] = useState(3);

  function handleTogglePreference(pref: RoutingPreference) {
    setRoutingPreferences((prev) => {
      if (prev.includes(pref)) {
        const next = prev.filter((item) => item !== pref);
        return next.length > 0 ? next : ['safest'];
      }
      return [...prev, pref];
    });
  }
  const [validationError, setValidationError] = useState<string | null>(null);

  const rawCargoVal = cargoWeightInput.trim() === '' ? NaN : Number(cargoWeightInput);
  const parsedCargoLb = convertCargoToLb(rawCargoVal, cargoUnit);
  const parsedEmptyLb = emptyWeightInput.trim() === '' ? NaN : Number(emptyWeightInput);
  const weightSummary = computeGrossWeightSummary(
    Number.isFinite(parsedCargoLb) ? parsedCargoLb : 0,
    Number.isFinite(parsedEmptyLb) ? parsedEmptyLb : TRUCK_PRESETS.tractor_trailer.empty_weight_lb,
  );

  function handleCargoUnitChange(nextUnit: CargoWeightUnit) {
    if (Number.isFinite(parsedCargoLb)) {
      setCargoWeightInput(String(convertLbToCargoUnit(parsedCargoLb, nextUnit)));
    }
    setCargoUnit(nextUnit);
  }

  function handlePresetChange(nextPreset: TruckProfilePreset) {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      const cfg = TRUCK_PRESETS[nextPreset];
      setEmptyWeightInput(String(cfg.empty_weight_lb));
      setHeightInput(String(cfg.height_m));
      setWidthInput(String(cfg.width_m));
      setLengthInput(String(cfg.length_m));
      setAxleInput(String(cfg.axle_count));
    } else {
      setShowDimensions(true);
    }
  }

  function resolveExplicitLocation(selected: LocationInput | null, rawText: string): LocationInput | null {
    if (selected && selected.lat != null && selected.lng != null) {
      return selected;
    }
    const parsed = parseLocationInput(rawText);
    if (parsed && parsed.lat != null && parsed.lng != null) {
      return parsed;
    }
    return null;
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setValidationError(null);

    const origin = resolveExplicitLocation(originSelected, originText);
    const destination = resolveExplicitLocation(destinationSelected, destinationText);

    if (!origin) {
      setValidationError(
        'Select a location from the Origin suggestions or use "Set Origin" on the map.',
      );
      return;
    }
    if (!destination) {
      setValidationError(
        'Select a location from the Destination suggestions or use "Set Destination" on the map.',
      );
      return;
    }
    if (
      origin.lat != null &&
      origin.lng != null &&
      destination.lat != null &&
      destination.lng != null &&
      Math.abs(origin.lat - destination.lat) < 0.0005 &&
      Math.abs(origin.lng - destination.lng) < 0.0005
    ) {
      setValidationError('Origin and destination must be different locations.');
      return;
    }

    const cargoError = validateCargoWeightLb(parsedCargoLb);
    if (cargoError) {
      setValidationError(cargoError);
      return;
    }

    const truck: TruckProfileInput = {
      preset,
      empty_weight_lb: parsedEmptyLb,
      height_m: Number(heightInput),
      width_m: Number(widthInput),
      length_m: Number(lengthInput),
      axle_count: Number(axleInput),
    };
    const truckError = validateTruckProfile(truck);
    if (truckError) {
      setValidationError(truckError);
      return;
    }

    const departureWithOffset = formatLocalDateTimeWithOffset(departureLocal);
    if (!departureWithOffset) {
      setValidationError('Enter a valid departure date and time.');
      return;
    }

    onSubmit({
      origin,
      destination,
      waypoints: waypoints.length > 0 ? waypoints : undefined,
      load_weight: parsedCargoLb,
      cargo_weight: rawCargoVal,
      cargo_weight_unit: cargoUnit,
      truck,
      departure: departureWithOffset,
      spacing: checkpointSpacing,
      avoid_tolls: avoidTolls,
      avoid_highways: avoidHighways,
      avoid_ferries: avoidFerries,
      routing_preference: routingPreferences[0] ?? 'safest',
      routing_preferences: routingPreferences,
      max_routes: maxRoutes,
    });
  }

  return (
    <form className="route-form" onSubmit={handleSubmit} noValidate>
      <LocationAutocomplete
        id="origin-input"
        label="Origin"
        icon={<LocateFixed size={14} />}
        value={originText}
        selectedLocation={originSelected}
        onTextChange={onOriginTextChange}
        onSelectLocation={onOriginSelect}
        onClear={onOriginClear}
      />

      <div className="swap-row">
        <button
          type="button"
          className="btn-ghost"
          onClick={onSwapLocations}
          aria-label="Swap origin and destination"
        >
          <ArrowUpDown size={14} /> Swap
        </button>
      </div>

      <LocationAutocomplete
        id="destination-input"
        label="Destination"
        icon={<Navigation size={14} />}
        value={destinationText}
        selectedLocation={destinationSelected}
        onTextChange={onDestinationTextChange}
        onSelectLocation={onDestinationSelect}
        onClear={onDestinationClear}
      />

      {waypoints.length > 0 && (
        <div className="waypoints-box" aria-label="Route waypoints">
          <span className="field-label">Waypoints ({waypoints.length})</span>
          <ul className="waypoints-list">
            {waypoints.map((wp, idx) => (
              <li key={idx} className="waypoint-item">
                <span>
                  {idx + 1}. {wp.label ?? wp.query ?? `${wp.lat?.toFixed(4)}, ${wp.lng?.toFixed(4)}`}
                </span>
                <button
                  type="button"
                  className="btn-ghost"
                  aria-label={`Remove waypoint ${idx + 1}`}
                  onClick={() => onRemoveWaypoint(idx)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="haul-params-panel">
        <div className="field-group">
          <div className="specs-toggle-row">
            <label htmlFor="truck-preset-select" className="field-label">
              <Truck size={14} /> Truck Profile
            </label>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setShowDimensions((prev) => !prev)}
            >
              <SlidersHorizontal size={13} />
              {showDimensions ? 'Hide Specs' : 'Edit Specs'}
            </button>
          </div>
          <select
            id="truck-preset-select"
            value={preset}
            onChange={(e) => handlePresetChange(e.target.value as TruckProfilePreset)}
          >
            <option value="tractor_trailer">{TRUCK_PRESETS.tractor_trailer.label}</option>
            <option value="box_truck">{TRUCK_PRESETS.box_truck.label}</option>
            <option value="custom">Custom Vehicle</option>
          </select>
        </div>

        {showDimensions && (
          <div className="specs-grid">
            <label className="spec-field">
              <span>Empty Weight (lb)</span>
              <input
                type="number"
                min={MIN_EMPTY_TRUCK_WEIGHT_LB}
                max={MAX_EMPTY_TRUCK_WEIGHT_LB}
                step={500}
                value={emptyWeightInput}
                onChange={(e) => {
                  setEmptyWeightInput(e.target.value);
                  setPreset('custom');
                }}
              />
            </label>
            <label className="spec-field">
              <span>Height (m)</span>
              <input
                type="number"
                min={1.5}
                max={5.0}
                step={0.05}
                value={heightInput}
                onChange={(e) => {
                  setHeightInput(e.target.value);
                  setPreset('custom');
                }}
              />
            </label>
            <label className="spec-field">
              <span>Width (m)</span>
              <input
                type="number"
                min={1.5}
                max={5.0}
                step={0.05}
                value={widthInput}
                onChange={(e) => {
                  setWidthInput(e.target.value);
                  setPreset('custom');
                }}
              />
            </label>
            <label className="spec-field">
              <span>Length (m)</span>
              <input
                type="number"
                min={3.0}
                max={30.0}
                step={0.5}
                value={lengthInput}
                onChange={(e) => {
                  setLengthInput(e.target.value);
                  setPreset('custom');
                }}
              />
            </label>
            <label className="spec-field">
              <span>Axles</span>
              <input
                type="number"
                min={2}
                max={10}
                step={1}
                value={axleInput}
                onChange={(e) => {
                  setAxleInput(e.target.value);
                  setPreset('custom');
                }}
              />
            </label>
          </div>
        )}

        <div className="field-group">
          <label htmlFor="cargo-weight-input" className="field-label">
            <Scale size={14} /> Cargo Load Weight ({CARGO_UNIT_LABELS[cargoUnit]})
          </label>
          <div className="two-col-row">
            <input
              id="cargo-weight-input"
              type="number"
              min={0}
              max={convertLbToCargoUnit(MAX_CARGO_WEIGHT_LB, cargoUnit)}
              step="any"
              value={cargoWeightInput}
              onChange={(e) => setCargoWeightInput(e.target.value)}
            />
            <select
              aria-label="Cargo weight unit"
              value={cargoUnit}
              onChange={(e) => handleCargoUnitChange(e.target.value as CargoWeightUnit)}
            >
              <option value="lb">lb</option>
              <option value="kg">kg</option>
              <option value="short_tons">short tons</option>
              <option value="metric_tonnes">tonnes</option>
            </select>
          </div>
          <span className="field-hint">
            Cargo: {weightSummary.cargoLb.toLocaleString()} lb · Empty:{' '}
            {weightSummary.emptyLb.toLocaleString()} lb · Gross:{' '}
            {weightSummary.totalLb.toLocaleString()} lb ({weightSummary.grossKg.toLocaleString()} kg)
          </span>
        </div>

        <div className="field-group">
          <label htmlFor="departure-time-input" className="field-label">
            <CalendarClock size={14} /> Departure Date &amp; Time
          </label>
          <input
            id="departure-time-input"
            type="datetime-local"
            value={departureLocal}
            onChange={(e) => setDepartureLocal(e.target.value)}
          />
        </div>

        <div className="two-col-row">
          <div className="field-group">
            <label htmlFor="checkpoint-spacing-select" className="field-label">
              Checkpoint Spacing
            </label>
            <select
              id="checkpoint-spacing-select"
              value={checkpointSpacing}
              onChange={(e) =>
                setCheckpointSpacing(Number(e.target.value) as CheckpointSpacingMiles)
              }
            >
              {CHECKPOINT_SPACING_OPTIONS.map((miles) => (
                <option key={miles} value={miles}>
                  Every {miles} miles
                </option>
              ))}
            </select>
          </div>
          <div className="field-group">
            <label htmlFor="max-routes-select" className="field-label">
              Max Routes
            </label>
            <select
              id="max-routes-select"
              aria-label="Max routes"
              value={maxRoutes}
              onChange={(e) => setMaxRoutes(Number(e.target.value))}
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </div>
        </div>

        <div className="field-group">
          <span id="routing-preference-label" className="field-label">
            Routing Preferences (select one or more)
          </span>
          <div
            className="preference-chips"
            role="group"
            aria-labelledby="routing-preference-label"
          >
            {(
              [
                { id: 'safest', label: 'Safest (Weather)' },
                { id: 'fastest', label: 'Fastest' },
                { id: 'prefer_highways', label: 'Prefer Highways' },
                { id: 'avoid_city_congestion', label: 'Avoid City Congestion' },
                { id: 'balanced', label: 'Balanced' },
              ] as const
            ).map((opt) => {
              const checked = routingPreferences.includes(opt.id);
              return (
                <label
                  key={opt.id}
                  className={`pref-chip ${checked ? 'active' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleTogglePreference(opt.id)}
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="avoidances-row">
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={avoidTolls}
              onChange={(e) => setAvoidTolls(e.target.checked)}
            />
            <span>Avoid tolls</span>
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={avoidHighways}
              onChange={(e) => setAvoidHighways(e.target.checked)}
            />
            <span>Avoid highways</span>
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={avoidFerries}
              onChange={(e) => setAvoidFerries(e.target.checked)}
            />
            <span>Avoid ferries</span>
          </label>
        </div>
      </div>

      {validationError && (
        <div className="alert-banner alert-error" role="alert">
          {validationError}
        </div>
      )}

      <button type="submit" className="btn-primary" disabled={loading}>
        <Truck size={16} />
        {loading ? 'Calculating Truck Routes...' : 'Plan Truck Routes'}
      </button>
    </form>
  );
}
