import type {
  GeocodeCandidate,
  HealthStatus,
  PoiCategory,
  PoiSearchResponse,
  ReverseGeocodeResult,
  RoutePlanRequest,
  RoutePlanResponse,
  TrafficResponse,
} from '../types/routing';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

export class ApiClientError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(message: string, code: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  if (import.meta.env.PROD && !API_BASE_URL) {
    throw new ApiClientError(
      'VITE_API_BASE_URL is not configured for production. Set it to your deployed Render backend URL in Vercel.',
      'missing_api_base_url',
      0,
    );
  }

  const url = `${API_BASE_URL}${path}`;
  let response: Response;

  try {
    response = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new ApiClientError(
      'Unable to reach the HaulSafe backend API. Verify the Django server is running.',
      'network_error',
      0,
      err,
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const errObj =
      body && typeof body === 'object' && 'error' in body
        ? (body as { error?: { message?: string; code?: string; details?: unknown } }).error
        : undefined;
    throw new ApiClientError(
      errObj?.message || `Request failed with HTTP ${response.status}`,
      errObj?.code || 'api_error',
      response.status,
      errObj?.details,
    );
  }

  return body as T;
}

export function fetchHealthStatus(): Promise<HealthStatus> {
  return requestJson<HealthStatus>('/api/health/');
}

export async function geocodeLocation(
  query: string,
  limit = 5,
): Promise<GeocodeCandidate[]> {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: String(limit),
  });
  const data = await requestJson<{ results: GeocodeCandidate[] }>(
    `/api/geocode/?${params.toString()}`,
  );
  return data.results;
}

export async function autosuggestLocation(
  query: string,
  signal?: AbortSignal,
  limit = 6,
): Promise<GeocodeCandidate[]> {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: String(limit),
  });
  const data = await requestJson<{ results: GeocodeCandidate[] }>(
    `/api/autosuggest/?${params.toString()}`,
    { signal },
  );
  return data.results;
}

export function reverseGeocodeLocation(
  lat: number,
  lng: number,
): Promise<ReverseGeocodeResult> {
  const params = new URLSearchParams({
    lat: lat.toFixed(6),
    lng: lng.toFixed(6),
  });
  return requestJson<ReverseGeocodeResult>(
    `/api/reverse-geocode/?${params.toString()}`,
  );
}

export function planTruckRoutes(payload: RoutePlanRequest): Promise<RoutePlanResponse> {
  return requestJson<RoutePlanResponse>('/api/plan/', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function searchCorridorPois(
  coordinates: [number, number][],
  categories: PoiCategory[],
): Promise<PoiSearchResponse> {
  return requestJson<PoiSearchResponse>('/api/pois/', {
    method: 'POST',
    body: JSON.stringify({ coordinates, categories }),
  });
}

export function fetchTrafficForBbox(
  bbox: [number, number, number, number],
): Promise<TrafficResponse> {
  const params = new URLSearchParams({
    bbox: bbox.map((v) => v.toFixed(4)).join(','),
  });
  return requestJson<TrafficResponse>(`/api/traffic/?${params.toString()}`);
}
