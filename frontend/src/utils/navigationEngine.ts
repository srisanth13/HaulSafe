import type { DriverGpsPosition, RouteManoeuvre, TruckRoute } from '../types/routing';
import { evaluateDriverProgress, haversineMiles } from './driverGps';

const METERS_PER_MILE = 1609.344;
export const MANOEUVRE_ADVANCE_METERS = 70;
export const DESTINATION_ARRIVAL_METERS = 90;

export interface NavigationProgress {
  hasManoeuvres: boolean;
  activeIndex: number;
  currentManoeuvre: RouteManoeuvre | null;
  nextManoeuvre: RouteManoeuvre | null;
  distanceToNextMeters: number | null;
  roadName: string | null;
  remainingMiles: number | null;
  progressPercent: number;
  etaText: string | null;
  arrived: boolean;
  speechKey: string | null;
  spokenText: string | null;
}

export function extractRoadNameFromManoeuvre(m: RouteManoeuvre | null): string | null {
  if (!m) return null;
  if (m.road_name) return m.road_name;
  const match = m.instruction.match(/\b(?:onto|on|toward)\s+([^.(]+?)(?:\s+Go for|\.|,|$)/i);
  return match?.[1]?.trim() || null;
}

export function formatNavDistance(meters: number | null): string {
  if (meters === null || !Number.isFinite(meters)) return '—';
  if (meters < 1000) {
    return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  }
  const miles = meters / METERS_PER_MILE;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
}

export function buildSpeechCue(
  manoeuvre: RouteManoeuvre,
  distanceMeters: number | null,
  arrived: boolean,
): { key: string; text: string } | null {
  if (arrived || (manoeuvre.action === 'arrive' && (distanceMeters ?? 999) <= DESTINATION_ARRIVAL_METERS)) {
    return {
      key: `arrive:${manoeuvre.index}`,
      text: 'You have arrived at your destination.',
    };
  }
  if (!manoeuvre.instruction) return null;

  if (distanceMeters === null) {
    return {
      key: `step:${manoeuvre.index}:init`,
      text: manoeuvre.instruction,
    };
  }
  if (distanceMeters <= 150) {
    return {
      key: `step:${manoeuvre.index}:now`,
      text: manoeuvre.instruction,
    };
  }
  if (distanceMeters <= 600) {
    return {
      key: `step:${manoeuvre.index}:500m`,
      text: `In ${formatNavDistance(distanceMeters)}, ${manoeuvre.instruction}`,
    };
  }
  if (distanceMeters <= 3220 && manoeuvre.index > 0) {
    return {
      key: `step:${manoeuvre.index}:2mi`,
      text: `In ${formatNavDistance(distanceMeters)}, ${manoeuvre.instruction}`,
    };
  }
  return {
    key: `step:${manoeuvre.index}:start`,
    text: manoeuvre.instruction,
  };
}

export function evaluateNavigationState(
  route: TruckRoute | null,
  position: DriverGpsPosition | null,
  currentStepIndex: number,
): NavigationProgress {
  const manoeuvres = route?.manoeuvres ?? [];
  if (!route || manoeuvres.length === 0) {
    return {
      hasManoeuvres: false,
      activeIndex: 0,
      currentManoeuvre: null,
      nextManoeuvre: null,
      distanceToNextMeters: null,
      roadName: null,
      remainingMiles: null,
      progressPercent: 0,
      etaText: null,
      arrived: false,
      speechKey: null,
      spokenText: null,
    };
  }

  let idx = Math.max(0, Math.min(currentStepIndex, manoeuvres.length - 1));
  const gpsProgress = position ? evaluateDriverProgress(position, route) : null;

  let distanceToNextMeters: number | null = null;
  if (position) {
    // Advance automatically if driver passed current manoeuvre coordinate
    while (idx < manoeuvres.length - 1) {
      const curr = manoeuvres[idx];
      const next = manoeuvres[idx + 1];
      if (curr.lat == null || curr.lng == null) break;
      const distCurrM =
        haversineMiles(position.lat, position.lng, curr.lat, curr.lng) * METERS_PER_MILE;
      if (distCurrM <= MANOEUVRE_ADVANCE_METERS && idx > 0) {
        idx += 1;
        continue;
      }
      if (next.lat != null && next.lng != null) {
        const distNextM =
          haversineMiles(position.lat, position.lng, next.lat, next.lng) * METERS_PER_MILE;
        if (distNextM < distCurrM && distNextM <= MANOEUVRE_ADVANCE_METERS * 2) {
          idx += 1;
          continue;
        }
      }
      break;
    }

    const active = manoeuvres[idx];
    if (active.lat != null && active.lng != null) {
      distanceToNextMeters =
        haversineMiles(position.lat, position.lng, active.lat, active.lng) * METERS_PER_MILE;
    }
  } else {
    distanceToNextMeters = manoeuvres[idx].length_meters;
  }

  const active = manoeuvres[idx];
  const next = idx + 1 < manoeuvres.length ? manoeuvres[idx + 1] : null;
  const arrived =
    (active.action === 'arrive' &&
      distanceToNextMeters !== null &&
      distanceToNextMeters <= DESTINATION_ARRIVAL_METERS) ||
    (gpsProgress !== null && gpsProgress.distanceRemainingMiles <= 0.08);

  const totalMiles =
    route.risk_summary?.total_miles ??
    (route.summary?.length_meters ? route.summary.length_meters / METERS_PER_MILE : 0);
  const remainingMiles =
    gpsProgress?.distanceRemainingMiles ?? Number(totalMiles.toFixed(1));
  const progressPercent =
    totalMiles > 0
      ? Math.max(0, Math.min(100, Math.round(((totalMiles - remainingMiles) / totalMiles) * 100)))
      : 0;

  let etaText: string | null = null;
  if (totalMiles > 0 && route.summary?.duration_seconds) {
    const remSec = Math.round(route.summary.duration_seconds * (remainingMiles / totalMiles));
    const arrivalMs = Date.now() + remSec * 1000;
    etaText = new Date(arrivalMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  const cue = buildSpeechCue(active, distanceToNextMeters, arrived);
  return {
    hasManoeuvres: true,
    activeIndex: idx,
    currentManoeuvre: active,
    nextManoeuvre: next,
    distanceToNextMeters,
    roadName: extractRoadNameFromManoeuvre(active),
    remainingMiles,
    progressPercent,
    etaText,
    arrived,
    speechKey: cue?.key ?? null,
    spokenText: cue?.text ?? null,
  };
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function speakNavigationCue(text: string): boolean {
  if (!isSpeechSynthesisSupported()) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
