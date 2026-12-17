import type { RoutePlanResponse, TruckRoute } from '../types/routing';
import { formatDuration, TRUCK_PRESETS } from './formatters';

export interface RouteEtaBreakdown {
  departureDisplay: string;
  freeFlowDurationSec: number;
  freeFlowEtaDisplay: string;
  trafficDurationSec: number;
  trafficDelayMin: number;
  trafficEtaDisplay: string;
  weatherAdjustedDurationSec: number;
  weatherDelayMin: number;
  weatherEtaDisplay: string;
  hasNoTravel: boolean;
}

export interface VehicleLoadEtaScenario {
  id: string;
  vehicleLabel: string;
  emptyWeightLb: number;
  cargoLabel: string;
  cargoWeightLb: number;
  grossWeightLb: number;
  isCurrentConfig: boolean;
  estimatedDurationSec: number;
  estimatedDurationText: string;
  estimatedArrivalDisplay: string;
  weatherLoadStatus: 'Low' | 'Moderate' | 'High' | 'Severe' | 'No Travel';
  statusNote: string;
}

function formatArrivalFromDeparture(departureIso: string, addSeconds: number): string {
  const depMs = Date.parse(departureIso);
  if (!Number.isFinite(depMs)) return '—';
  const arr = new Date(depMs + Math.max(0, addSeconds) * 1000);
  return arr.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function evaluateScenarioWeatherLoadStatus(
  route: TruckRoute,
  cargoWeightLb: number,
): { status: VehicleLoadEtaScenario['weatherLoadStatus']; note: string; delayMultiplier: number } {
  const cps = route.checkpoints ?? [];
  let maxWind = 0;
  let worstLevel = route.risk_summary?.max_risk_level ?? 0;

  for (const cp of cps) {
    const w = cp.weather?.wind_speed_mph ?? 0;
    if (w > maxWind) maxWind = w;
  }

  // Apply exact Spotter cargo-load wind rules for the scenario's cargo weight
  let loadTriggeredLevel = 0;
  let loadNote = '';
  if (maxWind >= 55) {
    loadTriggeredLevel = 4;
    loadNote = `Peak wind ${maxWind.toFixed(0)} mph (No Travel for any load)`;
  } else if (maxWind >= 45 && cargoWeightLb > 30000) {
    loadTriggeredLevel = 4;
    loadNote = `Wind ${maxWind.toFixed(0)} mph + cargo >30,000 lb -> No Travel`;
  } else if (maxWind >= 35 && cargoWeightLb > 40000) {
    loadTriggeredLevel = 3;
    loadNote = `Wind ${maxWind.toFixed(0)} mph + cargo >40,000 lb -> Severe`;
  }

  const effectiveLevel = Math.max(worstLevel, loadTriggeredLevel);
  const rs = route.risk_summary;
  const totalMi = Math.max(1, rs?.total_miles ?? 1);
  const modShare = (rs?.moderate_miles ?? 0) / totalMi;
  const highShare = (rs?.high_miles ?? 0) / totalMi;
  const sevShare = (rs?.severe_miles ?? 0) / totalMi;
  const weatherDelayFactor = modShare * 0.05 + highShare * 0.12 + sevShare * 0.22;

  if (effectiveLevel >= 4 || (rs?.no_travel_miles ?? 0) > 0) {
    return {
      status: 'No Travel',
      note: loadNote || 'Route has No Travel weather exposure — hold dispatch',
      delayMultiplier: 1 + weatherDelayFactor,
    };
  }
  if (effectiveLevel === 3) {
    return {
      status: 'Severe',
      note: loadNote || 'Severe weather segments along corridor',
      delayMultiplier: 1 + Math.max(0.1, weatherDelayFactor),
    };
  }
  if (effectiveLevel === 2) {
    return {
      status: 'High',
      note: 'High-risk weather segments along corridor',
      delayMultiplier: 1 + Math.max(0.05, weatherDelayFactor),
    };
  }
  if (effectiveLevel === 1) {
    return {
      status: 'Moderate',
      note: 'Moderate weather conditions',
      delayMultiplier: 1 + weatherDelayFactor,
    };
  }
  return {
    status: 'Low',
    note: 'Clear / Low weather risk',
    delayMultiplier: 1.0,
  };
}

export function computeRouteEtaBreakdown(
  plan: RoutePlanResponse,
  route: TruckRoute,
): RouteEtaBreakdown {
  const departureIso = plan.meta.departure_time;
  const trafficSec = Math.max(0, Number(route.summary?.duration_seconds ?? 0));
  const freeFlowSec = Math.max(0, Number(route.summary?.base_duration_seconds ?? trafficSec));
  const trafficDelayMin = Math.max(0, Math.round((trafficSec - freeFlowSec) / 60));

  const weatherInfo = evaluateScenarioWeatherLoadStatus(route, plan.meta.cargo_weight_lb);
  const weatherSec = Math.round(trafficSec * weatherInfo.delayMultiplier);
  const weatherDelayMin = Math.max(0, Math.round((weatherSec - trafficSec) / 60));

  return {
    departureDisplay: formatArrivalFromDeparture(departureIso, 0),
    freeFlowDurationSec: freeFlowSec,
    freeFlowEtaDisplay: formatArrivalFromDeparture(departureIso, freeFlowSec),
    trafficDurationSec: trafficSec,
    trafficDelayMin,
    trafficEtaDisplay: formatArrivalFromDeparture(departureIso, trafficSec),
    weatherAdjustedDurationSec: weatherSec,
    weatherDelayMin,
    weatherEtaDisplay: weatherInfo.status === 'No Travel' ? 'WAIT (No Travel)' : formatArrivalFromDeparture(departureIso, weatherSec),
    hasNoTravel: weatherInfo.status === 'No Travel',
  };
}

export function computeVehicleLoadEtaScenarios(
  plan: RoutePlanResponse,
  route: TruckRoute,
): VehicleLoadEtaScenario[] {
  const baseTrafficSec = Math.max(0, Number(route.summary?.duration_seconds ?? 0));
  const departureIso = plan.meta.departure_time;
  const currentEmptyLb = plan.meta.empty_truck_weight_lb;
  const currentCargoLb = plan.meta.cargo_weight_lb;

  const vehicleConfigs: Array<{ id: string; label: string; emptyLb: number; speedFactor: number }> = [
    {
      id: 'box_truck',
      label: 'Box Truck (26 ft)',
      emptyLb: TRUCK_PRESETS.box_truck.empty_weight_lb,
      speedFactor: 0.97,
    },
    {
      id: 'tractor_trailer',
      label: 'Tractor-Trailer (53 ft)',
      emptyLb: TRUCK_PRESETS.tractor_trailer.empty_weight_lb,
      speedFactor: 1.0,
    },
  ];

  // Include current custom vehicle if its empty weight differs from presets
  if (
    Math.abs(currentEmptyLb - TRUCK_PRESETS.box_truck.empty_weight_lb) > 500 &&
    Math.abs(currentEmptyLb - TRUCK_PRESETS.tractor_trailer.empty_weight_lb) > 500
  ) {
    vehicleConfigs.push({
      id: 'custom_rig',
      label: `Custom Truck (${currentEmptyLb.toLocaleString()} lb)`,
      emptyLb: currentEmptyLb,
      speedFactor: currentEmptyLb > 38000 ? 1.03 : 1.0,
    });
  }

  const loadConfigs: Array<{ id: string; label: string; cargoLb: number }> = [
    { id: 'light', label: 'Light (10,000 lb)', cargoLb: 10000 },
    { id: 'standard', label: 'Medium (25,000 lb)', cargoLb: 25000 },
    { id: 'heavy', label: 'Heavy (45,000 lb)', cargoLb: 45000 },
  ];

  if (!loadConfigs.some((l) => Math.abs(l.cargoLb - currentCargoLb) < 500)) {
    loadConfigs.unshift({
      id: 'current_load',
      label: `Current (${currentCargoLb.toLocaleString()} lb)`,
      cargoLb: currentCargoLb,
    });
  }

  const scenarios: VehicleLoadEtaScenario[] = [];
  for (const veh of vehicleConfigs) {
    for (const load of loadConfigs) {
      const grossLb = veh.emptyLb + load.cargoLb;
      // Realistic weight/grade factor: ~1% per 15,000 lb above 35,000 lb gross
      const weightFactor = 1.0 + Math.max(0, grossLb - 35000) / 1_500_000;
      const weatherEval = evaluateScenarioWeatherLoadStatus(route, load.cargoLb);
      const estSec = Math.round(
        baseTrafficSec * veh.speedFactor * weightFactor * weatherEval.delayMultiplier,
      );
      const isCurrent =
        Math.abs(veh.emptyLb - currentEmptyLb) <= 500 &&
        Math.abs(load.cargoLb - currentCargoLb) <= 500;

      scenarios.push({
        id: `${veh.id}:${load.id}`,
        vehicleLabel: veh.label,
        emptyWeightLb: veh.emptyLb,
        cargoLabel: load.label,
        cargoWeightLb: load.cargoLb,
        grossWeightLb: grossLb,
        isCurrentConfig: isCurrent,
        estimatedDurationSec: estSec,
        estimatedDurationText: formatDuration(estSec),
        estimatedArrivalDisplay:
          weatherEval.status === 'No Travel'
            ? 'HOLD (No Travel)'
            : formatArrivalFromDeparture(departureIso, estSec),
        weatherLoadStatus: weatherEval.status,
        statusNote: weatherEval.note,
      });
    }
  }

  return scenarios;
}
