import type { TruckRoute } from '../types/routing';

export const RISK_LEVEL_META: Record<
  number,
  { label: string; color: string; weight: number }
> = {
  0: { label: 'Low', color: '#10b981', weight: 0.12 },
  1: { label: 'Moderate', color: '#eab308', weight: 0.35 },
  2: { label: 'High', color: '#f97316', weight: 0.6 },
  3: { label: 'Severe', color: '#ef4444', weight: 0.85 },
  4: { label: 'No Travel', color: '#991b1b', weight: 1.0 },
};

export interface HeatmapSegmentFeature {
  type: 'Feature';
  properties: {
    segmentIndex: number;
    riskLevel: number;
    riskLabel: string;
    color: string;
    startMile: number;
    endMile: number;
    distanceMiles: number;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface HeatmapPointFeature {
  type: 'Feature';
  properties: {
    riskLevel: number;
    weight: number;
  };
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
}

export interface RouteHeatmapResult {
  status: 'empty' | 'ready' | 'incomplete';
  segments: HeatmapSegmentFeature[];
  points: HeatmapPointFeature[];
  missingReason: string | null;
}

const METERS_PER_MILE = 1609.344;

function haversineMiles(a: [number, number], b: [number, number]): number {
  const earthRadiusM = 6371000.0;
  const phi1 = (a[1] * Math.PI) / 180;
  const phi2 = (b[1] * Math.PI) / 180;
  const dPhi = ((b[1] - a[1]) * Math.PI) / 180;
  const dLambda = ((b[0] - a[0]) * Math.PI) / 180;
  const sinDPhi = Math.sin(dPhi / 2);
  const sinDLam = Math.sin(dLambda / 2);
  const h =
    sinDPhi * sinDPhi + Math.cos(phi1) * Math.cos(phi2) * sinDLam * sinDLam;
  return (2 * earthRadiusM * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))) / METERS_PER_MILE;
}

function interpolateCoord(
  a: [number, number],
  b: [number, number],
  t: number,
): [number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * clamped, a[1] + (b[1] - a[1]) * clamped];
}

function sliceLineByMiles(
  coords: [number, number][],
  cumMiles: number[],
  startMile: number,
  endMile: number,
): [number, number][] {
  if (coords.length < 2) return [];
  const totalMiles = cumMiles[cumMiles.length - 1];
  const targetStart = Math.max(0, Math.min(totalMiles, startMile));
  const targetEnd = Math.max(targetStart, Math.min(totalMiles, endMile));

  const sliced: [number, number][] = [];

  for (let i = 0; i < coords.length - 1; i++) {
    const segStart = cumMiles[i];
    const segEnd = cumMiles[i + 1];
    if (segEnd < targetStart) continue;
    if (segStart > targetEnd) break;

    const segLen = segEnd - segStart;
    if (sliced.length === 0) {
      const tStart = segLen <= 0 ? 0 : (targetStart - segStart) / segLen;
      sliced.push(interpolateCoord(coords[i], coords[i + 1], tStart));
    }

    if (segEnd <= targetEnd) {
      sliced.push(coords[i + 1]);
    } else {
      const tEnd = segLen <= 0 ? 1 : (targetEnd - segStart) / segLen;
      sliced.push(interpolateCoord(coords[i], coords[i + 1], tEnd));
      break;
    }
  }

  if (sliced.length === 1) {
    sliced.push(sliced[0]);
  }
  return sliced;
}

export function buildRouteHeatmapData(route: TruckRoute | null): RouteHeatmapResult {
  if (!route) {
    return { status: 'empty', segments: [], points: [], missingReason: null };
  }

  const coords = route.geometry?.coordinates ?? [];
  const segments = route.segments;
  const checkpoints = route.checkpoints;

  if (coords.length < 2 || !segments || segments.length === 0 || !checkpoints || checkpoints.length < 2) {
    return {
      status: 'incomplete',
      segments: [],
      points: [],
      missingReason: 'Segment risk data is unavailable for this route; heatmap cannot be displayed.',
    };
  }

  for (const cp of checkpoints) {
    if (!cp.weather || !cp.risk || !(cp.risk.level in RISK_LEVEL_META)) {
      return {
        status: 'incomplete',
        segments: [],
        points: [],
        missingReason:
          'Incomplete checkpoint weather or risk data detected; missing data is not treated as Low risk.',
      };
    }
  }

  const cumMiles: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    cumMiles.push(cumMiles[i - 1] + haversineMiles(coords[i - 1], coords[i]));
  }
  const geomTotalMiles = cumMiles[cumMiles.length - 1];
  const routeMaxEndMile = segments[segments.length - 1].end_mile;
  const scale = routeMaxEndMile > 0 && geomTotalMiles > 0 ? geomTotalMiles / routeMaxEndMile : 1;

  const segmentFeatures: HeatmapSegmentFeature[] = [];
  const pointFeatures: HeatmapPointFeature[] = [];

  for (const seg of segments) {
    if (
      seg.risk_level === null ||
      seg.risk_level === undefined ||
      !(seg.risk_level in RISK_LEVEL_META)
    ) {
      return {
        status: 'incomplete',
        segments: [],
        points: [],
        missingReason:
          'One or more route segments lack a valid risk score; missing data is not treated as Low risk.',
      };
    }

    const meta = RISK_LEVEL_META[seg.risk_level];
    const segCoords = sliceLineByMiles(
      coords,
      cumMiles,
      seg.start_mile * scale,
      seg.end_mile * scale,
    );
    if (segCoords.length < 2) continue;

    segmentFeatures.push({
      type: 'Feature',
      properties: {
        segmentIndex: seg.index,
        riskLevel: seg.risk_level,
        riskLabel: meta.label,
        color: meta.color,
        startMile: seg.start_mile,
        endMile: seg.end_mile,
        distanceMiles: seg.distance_miles,
      },
      geometry: {
        type: 'LineString',
        coordinates: segCoords,
      },
    });

    // Emit points along the actual segment vertices so the heatmap follows road geometry.
    for (const pt of segCoords) {
      pointFeatures.push({
        type: 'Feature',
        properties: {
          riskLevel: seg.risk_level,
          weight: meta.weight,
        },
        geometry: {
          type: 'Point',
          coordinates: pt,
        },
      });
    }
  }

  if (segmentFeatures.length === 0) {
    return {
      status: 'incomplete',
      segments: [],
      points: [],
      missingReason: 'Unable to align route geometry with segment risk data.',
    };
  }

  return {
    status: 'ready',
    segments: segmentFeatures,
    points: pointFeatures,
    missingReason: null,
  };
}
