import type {
  CargoWeightUnit,
  CheckpointSpacingMiles,
  LocationInput,
  TruckProfileInput,
  TruckProfilePreset,
} from '../types/routing';

export const CARGO_UNIT_TO_LB: Record<CargoWeightUnit, number> = {
  lb: 1,
  kg: 2.20462262185,
  short_tons: 2000,
  metric_tonnes: 2204.62262185,
};

export const CARGO_UNIT_LABELS: Record<CargoWeightUnit, string> = {
  lb: 'lb',
  kg: 'kg',
  short_tons: 'US short tons',
  metric_tonnes: 'Metric tonnes',
};

export function convertCargoToLb(value: number, unit: CargoWeightUnit): number {
  if (!Number.isFinite(value) || value < 0) return NaN;
  return Number((value * CARGO_UNIT_TO_LB[unit]).toFixed(2));
}

export function convertLbToCargoUnit(lb: number, unit: CargoWeightUnit): number {
  if (!Number.isFinite(lb) || lb < 0) return 0;
  return Number((lb / CARGO_UNIT_TO_LB[unit]).toFixed(2));
}

export const EMPTY_TRUCK_WEIGHT_LB = 35000;
export const MIN_EMPTY_TRUCK_WEIGHT_LB = 5000;
export const MAX_EMPTY_TRUCK_WEIGHT_LB = 50000;
export const MAX_CARGO_WEIGHT_LB = 65000;
export const CHECKPOINT_SPACING_OPTIONS: CheckpointSpacingMiles[] = [10, 25, 50];
export const ROUTE_COLORS = ['#0ea5e9', '#8b5cf6', '#f59e0b'] as const;

export const TRUCK_PRESETS: Record<
  Exclude<TruckProfilePreset, 'custom'>,
  Omit<TruckProfileInput, 'preset'> & { label: string }
> = {
  tractor_trailer: {
    label: 'Standard Tractor-Trailer (53 ft)',
    empty_weight_lb: 35000,
    height_m: 4.11,
    width_m: 2.59,
    length_m: 16.5,
    axle_count: 5,
  },
  box_truck: {
    label: 'Box Truck (26 ft)',
    empty_weight_lb: 14000,
    height_m: 3.66,
    width_m: 2.44,
    length_m: 7.9,
    axle_count: 2,
  },
};

export function getRouteColor(index: number): string {
  return ROUTE_COLORS[index % ROUTE_COLORS.length];
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function formatDistance(meters: number): { miles: string; km: string } {
  if (!Number.isFinite(meters) || meters < 0) {
    return { miles: '0.0 mi', km: '0.0 km' };
  }
  const miles = meters / 1609.344;
  const km = meters / 1000;
  return {
    miles: `${miles.toFixed(1)} mi`,
    km: `${km.toFixed(1)} km`,
  };
}

export function formatRouteSource(source: string): string {
  switch (source) {
    case 'here_primary':
      return 'HERE Primary';
    case 'here_alternative':
      return 'HERE Alternative';
    case 'fallback_via_point':
      return 'Via-Point Fallback';
    case 'fallback_avoid_tolls':
      return 'Toll-Free Fallback';
    case 'fallback_short':
      return 'Shortest Fallback';
    default:
      return source;
  }
}

export function getDefaultDepartureLocal(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function formatLocalDateTimeWithOffset(localDateTime: string): string | null {
  const parsed = new Date(localDateTime);
  if (!localDateTime || Number.isNaN(parsed.getTime())) {
    return null;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMinutes = -parsed.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const offsetHours = pad(Math.floor(absMinutes / 60));
  const offsetMins = pad(absMinutes % 60);

  return (
    `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}` +
    `T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:00${sign}${offsetHours}:${offsetMins}`
  );
}

export function computeGrossWeightSummary(
  cargoWeightLb: number,
  emptyWeightLb = EMPTY_TRUCK_WEIGHT_LB,
): {
  emptyLb: number;
  cargoLb: number;
  totalLb: number;
  grossKg: number;
} {
  const safeEmpty =
    Number.isFinite(emptyWeightLb) && emptyWeightLb >= MIN_EMPTY_TRUCK_WEIGHT_LB
      ? emptyWeightLb
      : EMPTY_TRUCK_WEIGHT_LB;
  const safeCargo = Number.isFinite(cargoWeightLb) && cargoWeightLb >= 0 ? cargoWeightLb : 0;
  const totalLb = safeEmpty + safeCargo;
  return {
    emptyLb: safeEmpty,
    cargoLb: safeCargo,
    totalLb,
    grossKg: Math.round(totalLb * 0.45359237),
  };
}

const COORD_PAIR_REGEX = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;

export function parseLocationInput(raw: string): LocationInput | null {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return null;

  const coordMatch = trimmed.match(COORD_PAIR_REGEX);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lng = Number(coordMatch[2]);
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng, label: `${lat.toFixed(4)}, ${lng.toFixed(4)}` };
    }
    return null;
  }

  return { query: trimmed };
}

export function validateCargoWeightLb(cargoWeightLb: number): string | null {
  if (!Number.isFinite(cargoWeightLb) || cargoWeightLb < 0 || cargoWeightLb > MAX_CARGO_WEIGHT_LB) {
    return `Cargo load weight must be between 0 and ${MAX_CARGO_WEIGHT_LB.toLocaleString()} lb.`;
  }
  return null;
}

export function validateTruckProfile(truck: TruckProfileInput): string | null {
  if (
    !Number.isFinite(truck.empty_weight_lb) ||
    truck.empty_weight_lb < MIN_EMPTY_TRUCK_WEIGHT_LB ||
    truck.empty_weight_lb > MAX_EMPTY_TRUCK_WEIGHT_LB
  ) {
    return `Empty truck weight must be between ${MIN_EMPTY_TRUCK_WEIGHT_LB.toLocaleString()} and ${MAX_EMPTY_TRUCK_WEIGHT_LB.toLocaleString()} lb.`;
  }
  if (!Number.isFinite(truck.height_m) || truck.height_m < 1.5 || truck.height_m > 5.0) {
    return 'Truck height must be between 1.5 and 5.0 meters.';
  }
  if (!Number.isFinite(truck.width_m) || truck.width_m < 1.5 || truck.width_m > 5.0) {
    return 'Truck width must be between 1.5 and 5.0 meters.';
  }
  if (!Number.isFinite(truck.length_m) || truck.length_m < 3.0 || truck.length_m > 30.0) {
    return 'Truck length must be between 3.0 and 30.0 meters.';
  }
  if (!Number.isInteger(truck.axle_count) || truck.axle_count < 2 || truck.axle_count > 10) {
    return 'Axle count must be an integer between 2 and 10.';
  }
  return null;
}
