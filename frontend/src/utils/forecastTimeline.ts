import type {
  CheckpointWeather,
  RouteCheckpoint,
  RoutePlanResponse,
  RouteSegment,
  TruckRoute,
} from '../types/routing';
import { RISK_LEVEL_META } from './heatmap';

export interface RouteAlert {
  severity: 'no_travel' | 'severe' | 'high' | 'warning';
  message: string;
  checkpointIndex?: number;
}

const FACTOR_LABELS: Record<string, string> = {
  wind: 'sustained wind',
  wind_gusts: 'wind gusts',
  rain: 'rainfall',
  snow: 'snowfall',
  visibility: 'low visibility',
  load_restriction: 'cargo-load wind restriction',
};

export function formatRiskReasons(cp: RouteCheckpoint): string {
  const factors = cp.risk?.driving_factors ?? [];
  if (factors.length === 0) {
    return cp.risk?.level === 0 ? 'Clear / within normal thresholds' : 'Elevated weather conditions';
  }
  return factors.map((f) => FACTOR_LABELS[f] ?? f).join(', ');
}

export function estimateFuelCostUsd(
  lengthMeters: number,
  mpg = 6.5,
  dieselPriceUsd = 3.85,
): number | null {
  if (!Number.isFinite(lengthMeters) || lengthMeters <= 0 || mpg <= 0 || dieselPriceUsd <= 0) {
    return null;
  }
  const miles = lengthMeters / 1609.344;
  return Number(((miles / mpg) * dieselPriceUsd).toFixed(2));
}

function shiftIsoUtc(isoUtc: string, offsetHours: number): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return isoUtc;
  dt.setUTCHours(dt.getUTCHours() + offsetHours);
  return dt.toISOString().replace('.000Z', 'Z');
}

export function applyForecastOffsetToPlan(
  plan: RoutePlanResponse,
  offsetHours: number,
): RoutePlanResponse {
  if (offsetHours <= 0) return plan;

  const updatedRoutes: TruckRoute[] = plan.routes.map((route) => {
    const checkpoints = route.checkpoints ?? [];
    if (checkpoints.length === 0) return route;

    let anyMissing = false;
    const shiftedCheckpoints: RouteCheckpoint[] = checkpoints.map((cp) => {
      const slot = cp.forecast_48h?.find((s) => s.offset_hours === offsetHours);
      if (!slot || !slot.available || !slot.risk) {
        anyMissing = true;
        return {
          ...cp,
          eta_utc: shiftIsoUtc(cp.eta_utc, offsetHours),
          eta_display: `${cp.eta_display} (+${offsetHours}h)`,
          weather: undefined,
          risk: undefined,
        };
      }

      const weather: CheckpointWeather = {
        forecast_time_utc: slot.forecast_time_utc ?? shiftIsoUtc(cp.eta_utc, offsetHours),
        wind_speed_mph: slot.wind_speed_mph ?? 0,
        wind_gusts_mph: slot.wind_gusts_mph ?? null,
        rain_in: slot.rain_in ?? 0,
        showers_in: slot.showers_in ?? 0,
        rainfall_in: slot.rainfall_in ?? 0,
        snowfall_in: slot.snowfall_in ?? 0,
        visibility_miles: slot.visibility_miles ?? null,
        units: slot.units ?? cp.weather?.units ?? {
          wind_speed: 'mph',
          rain: 'inch',
          showers: 'inch',
          rainfall: 'inch',
          snowfall: 'inch',
        },
      };

      return {
        ...cp,
        eta_utc: shiftIsoUtc(cp.eta_utc, offsetHours),
        eta_display: `${cp.eta_display} (+${offsetHours}h)`,
        weather,
        risk: slot.risk,
      };
    });

    if (anyMissing || shiftedCheckpoints.length < 2) {
      return {
        ...route,
        checkpoints: shiftedCheckpoints,
        segments: undefined,
        risk_summary: undefined,
      };
    }

    const segments: RouteSegment[] = [];
    const milesByLevel: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
    let totalMiles = 0;
    let weightedSum = 0;

    for (let i = 0; i < shiftedCheckpoints.length - 1; i++) {
      const startCp = shiftedCheckpoints[i];
      const endCp = shiftedCheckpoints[i + 1];
      const segMiles = Math.max(0, endCp.distance_miles - startCp.distance_miles);
      const segLevel = Math.max(startCp.risk!.level, endCp.risk!.level);
      milesByLevel[segLevel] = (milesByLevel[segLevel] ?? 0) + segMiles;
      totalMiles += segMiles;
      weightedSum += segMiles * segLevel;

      segments.push({
        index: i,
        start_checkpoint_index: startCp.index,
        end_checkpoint_index: endCp.index,
        start_mile: startCp.distance_miles,
        end_mile: endCp.distance_miles,
        distance_miles: Number(segMiles.toFixed(2)),
        risk_level: segLevel,
        risk_label: RISK_LEVEL_META[segLevel]?.label ?? 'Low',
      });
    }

    const maxRiskLevel = segments.reduce((m, s) => Math.max(m, s.risk_level), 0);
    const weightedAvg = totalMiles > 0 ? weightedSum / totalMiles : 0;

    return {
      ...route,
      checkpoints: shiftedCheckpoints,
      segments,
      risk_summary: {
        max_risk_level: maxRiskLevel,
        max_risk_label: RISK_LEVEL_META[maxRiskLevel]?.label ?? 'Low',
        weighted_avg_risk: Number(weightedAvg.toFixed(4)),
        total_miles: Number(totalMiles.toFixed(2)),
        no_travel_miles: Number(milesByLevel[4].toFixed(2)),
        severe_miles: Number(milesByLevel[3].toFixed(2)),
        high_miles: Number(milesByLevel[2].toFixed(2)),
        moderate_miles: Number(milesByLevel[1].toFixed(2)),
        low_miles: Number(milesByLevel[0].toFixed(2)),
        miles_by_risk: {
          Low: Number(milesByLevel[0].toFixed(2)),
          Moderate: Number(milesByLevel[1].toFixed(2)),
          High: Number(milesByLevel[2].toFixed(2)),
          Severe: Number(milesByLevel[3].toFixed(2)),
          'No Travel': Number(milesByLevel[4].toFixed(2)),
        },
      },
    };
  });

  const completeRoutes = updatedRoutes.filter((r) => r.risk_summary !== undefined);
  const allHaveNoTravel =
    completeRoutes.length > 0 &&
    completeRoutes.every((r) => (r.risk_summary?.no_travel_miles ?? 0) > 0);

  return {
    ...plan,
    routes: updatedRoutes,
    meta: {
      ...plan.meta,
      recommendation: allHaveNoTravel
        ? {
            recommended_route_id: null,
            should_wait: true,
            warning:
              'All candidate routes contain No Travel weather conditions at this forecast offset. Wait for safer conditions.',
          }
        : plan.meta.recommendation,
    },
  };
}

export function generateRouteAlerts(route: TruckRoute | null): RouteAlert[] {
  if (!route) return [];
  const alerts: RouteAlert[] = [];

  for (const warn of route.avoidance_warnings ?? []) {
    alerts.push({
      severity: 'warning',
      message: `Routing notice: ${warn}`,
    });
  }

  for (const cp of route.checkpoints ?? []) {
    const level = cp.risk?.level ?? 0;
    if (level < 2) continue;
    const reason = formatRiskReasons(cp);
    const mileStr = cp.distance_miles.toFixed(1);

    if (level === 4) {
      alerts.push({
        severity: 'no_travel',
        checkpointIndex: cp.index,
        message: `Wait — No Travel ${reason} forecast at checkpoint ${cp.index + 1}, mile ${mileStr}.`,
      });
    } else if (level === 3) {
      alerts.push({
        severity: 'severe',
        checkpointIndex: cp.index,
        message: `Caution — Severe ${reason} forecast at checkpoint ${cp.index + 1}, mile ${mileStr}.`,
      });
    } else if (level === 2) {
      alerts.push({
        severity: 'high',
        checkpointIndex: cp.index,
        message: `Advisory — High ${reason} forecast at checkpoint ${cp.index + 1}, mile ${mileStr}.`,
      });
    }
  }

  return alerts;
}

export interface BestDepartureWindow {
  offsetHours: number;
  maxRiskLevel: number;
  avgRiskScore: number;
  noTravelCheckpoints: number;
  label: string;
}

export function findBestDepartureWindow(route: TruckRoute | null): BestDepartureWindow | null {
  const cps = route?.checkpoints ?? [];
  if (cps.length === 0 || !cps.some((cp) => (cp.forecast_48h?.length ?? 0) > 0)) {
    return null;
  }

  const candidateOffsets = [0, 3, 6, 12, 18, 24, 36, 48];
  let best: BestDepartureWindow | null = null;

  for (const offset of candidateOffsets) {
    let availableCount = 0;
    let maxLevel = 0;
    let sumLevel = 0;
    let noTravelCount = 0;

    for (const cp of cps) {
      const slot = cp.forecast_48h?.find((s) => s.offset_hours === offset);
      if (slot && slot.available && slot.risk) {
        availableCount += 1;
        const lvl = slot.risk.level;
        if (lvl > maxLevel) maxLevel = lvl;
        sumLevel += lvl;
        if (lvl === 4) noTravelCount += 1;
      }
    }

    if (availableCount === 0) continue;
    const avgScore = Number((sumLevel / availableCount).toFixed(2));
    const candidate: BestDepartureWindow = {
      offsetHours: offset,
      maxRiskLevel: maxLevel,
      avgRiskScore: avgScore,
      noTravelCheckpoints: noTravelCount,
      label: offset === 0 ? 'Depart Now (+0h)' : `Delay +${offset}h`,
    };

    if (
      !best ||
      candidate.noTravelCheckpoints < best.noTravelCheckpoints ||
      (candidate.noTravelCheckpoints === best.noTravelCheckpoints &&
        candidate.maxRiskLevel < best.maxRiskLevel) ||
      (candidate.noTravelCheckpoints === best.noTravelCheckpoints &&
        candidate.maxRiskLevel === best.maxRiskLevel &&
        candidate.avgRiskScore < best.avgRiskScore)
    ) {
      best = candidate;
    }
  }

  return best;
}
