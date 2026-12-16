import type { DriverGpsPosition, RouteCheckpoint, TruckRoute } from '../types/routing';

const EARTH_RADIUS_MILES = 3958.7613;
const METERS_PER_MILE = 1609.344;
export const OFF_ROUTE_BASE_THRESHOLD_MILES = 0.5;
export const POOR_ACCURACY_THRESHOLD_METERS = 100;
export const STALE_LOCATION_THRESHOLD_MS = 30_000;

export function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_MILES * c;
}

/**
 * Shortest distance in miles from point (lat, lng) to line segment (aLng, aLat) -> (bLng, bLat).
 */
export function distancePointToSegmentMiles(
  lat: number,
  lng: number,
  aLng: number,
  aLat: number,
  bLng: number,
  bLat: number,
): number {
  const cosLat = Math.cos(toRadians((aLat + bLat) / 2));
  const px = lng * cosLat;
  const py = lat;
  const ax = aLng * cosLat;
  const ay = aLat;
  const bx = bLng * cosLat;
  const by = bLat;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return haversineMiles(lat, lng, aLat, aLng);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projLng = (ax + t * dx) / (cosLat || 1);
  const projLat = ay + t * dy;
  return haversineMiles(lat, lng, projLat, projLng);
}

export interface DriverProgressSummary {
  distanceFromRouteMiles: number;
  offRoute: boolean;
  distanceRemainingMiles: number;
  poorAccuracy: boolean;
  remainingCheckpoints: RouteCheckpoint[];
  nextCheckpoint: RouteCheckpoint | null;
  remainingWorstRiskLevel: number | null;
  remainingWorstRiskLabel: string | null;
}

export function evaluateDriverProgress(
  position: DriverGpsPosition,
  route: TruckRoute | null,
): DriverProgressSummary | null {
  if (!route) return null;
  const coords = route.geometry?.coordinates ?? [];
  if (coords.length === 0) return null;

  let minRouteDist = Infinity;
  if (coords.length === 1) {
    minRouteDist = haversineMiles(position.lat, position.lng, coords[0][1], coords[0][0]);
  } else {
    for (let i = 0; i < coords.length - 1; i++) {
      const d = distancePointToSegmentMiles(
        position.lat,
        position.lng,
        coords[i][0],
        coords[i][1],
        coords[i + 1][0],
        coords[i + 1][1],
      );
      if (d < minRouteDist) minRouteDist = d;
    }
  }

  // Find nearest vertex to estimate remaining along-route distance to destination
  let nearestIdx = 0;
  let nearestVertexDist = Infinity;
  for (let i = 0; i < coords.length; i++) {
    const d = haversineMiles(position.lat, position.lng, coords[i][1], coords[i][0]);
    if (d < nearestVertexDist) {
      nearestVertexDist = d;
      nearestIdx = i;
    }
  }

  let remainingRouteMiles = 0;
  for (let i = nearestIdx; i < coords.length - 1; i++) {
    remainingRouteMiles += haversineMiles(
      coords[i][1],
      coords[i][0],
      coords[i + 1][1],
      coords[i + 1][0],
    );
  }

  const accuracyMiles = Math.max(0, position.accuracyMeters / METERS_PER_MILE);
  const offRouteThreshold = Math.max(OFF_ROUTE_BASE_THRESHOLD_MILES, accuracyMiles);
  const offRoute = minRouteDist > offRouteThreshold;

  const totalRouteMiles =
    route.risk_summary?.total_miles ??
    (route.summary?.length_meters ? route.summary.length_meters / METERS_PER_MILE : remainingRouteMiles);
  const coveredMiles = Math.max(0, totalRouteMiles - remainingRouteMiles);

  const cps = route.checkpoints ?? [];
  const remainingCheckpoints = cps.filter((cp) => cp.distance_miles >= coveredMiles - 2);
  const nextCheckpoint = remainingCheckpoints[0] ?? cps[cps.length - 1] ?? null;

  let remainingWorstRiskLevel: number | null = null;
  let remainingWorstRiskLabel: string | null = null;
  for (const cp of remainingCheckpoints) {
    if (cp.risk) {
      if (remainingWorstRiskLevel === null || cp.risk.level > remainingWorstRiskLevel) {
        remainingWorstRiskLevel = cp.risk.level;
        remainingWorstRiskLabel = cp.risk.label;
      }
    }
  }

  return {
    distanceFromRouteMiles: Number(minRouteDist.toFixed(2)),
    offRoute,
    distanceRemainingMiles: Number(remainingRouteMiles.toFixed(1)),
    poorAccuracy: position.accuracyMeters > POOR_ACCURACY_THRESHOLD_METERS,
    remainingCheckpoints,
    nextCheckpoint,
    remainingWorstRiskLevel,
    remainingWorstRiskLabel,
  };
}

export function isSecureGeolocationContext(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location?.hostname ?? '';
  return Boolean(window.isSecureContext || host === 'localhost' || host === '127.0.0.1');
}
