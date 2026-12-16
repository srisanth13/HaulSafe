from datetime import datetime, timezone
import logging
from typing import Any

import requests
from django.core.cache import cache

logger = logging.getLogger(__name__)

NWS_ACTIVE_ALERTS_URL = 'https://api.weather.gov/alerts/active'
NWS_USER_AGENT = 'HaulSafe/1.0 (weather-aware-truck-routing)'
NWS_CACHE_TTL_SECONDS = 600
NWS_TIMEOUT_SECONDS = (4.0, 8.0)

# Relevant truck-safety NWS events (all active severe/weather alerts are kept,
# with severity preserved directly from NWS).
SEVERITY_ORDER = {
    'Extreme': 4,
    'Severe': 3,
    'Moderate': 2,
    'Minor': 1,
    'Unknown': 0,
}


def _is_in_us_bounds(lat: float, lng: float) -> bool:
    return 18.0 <= lat <= 72.0 and -180.0 <= lng <= -65.0


def _sample_route_points(routes: list[dict[str, Any]], max_points: int = 5) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    seen: set[tuple[float, float]] = set()
    for route in routes:
        cps = route.get('checkpoints') or []
        if not cps:
            continue
        step = max(1, len(cps) // max_points)
        for cp in cps[::step][:max_points]:
            lat = float(cp['lat'])
            lng = float(cp['lng'])
            if not _is_in_us_bounds(lat, lng):
                continue
            key = (round(lat, 1), round(lng, 1))
            if key not in seen:
                seen.add(key)
                pts.append((lat, lng))
                if len(pts) >= max_points:
                    return pts
    return pts


def _extract_centroid(geometry: dict[str, Any] | None, fallback_lat: float, fallback_lng: float) -> tuple[float, float]:
    if not isinstance(geometry, dict):
        return fallback_lat, fallback_lng
    gtype = geometry.get('type')
    coords = geometry.get('coordinates')
    if gtype == 'Point' and isinstance(coords, list) and len(coords) >= 2:
        return float(coords[1]), float(coords[0])
    if gtype == 'Polygon' and isinstance(coords, list) and coords and isinstance(coords[0], list) and coords[0]:
        ring = coords[0]
        lngs = [float(p[0]) for p in ring if isinstance(p, list) and len(p) >= 2]
        lats = [float(p[1]) for p in ring if isinstance(p, list) and len(p) >= 2]
        if lats and lngs:
            return round(sum(lats) / len(lats), 5), round(sum(lngs) / len(lngs), 5)
    return fallback_lat, fallback_lng


class NwsAlertsService:
    """
    Free US National Weather Service (api.weather.gov) active alerts integration.
    Public-domain US government data; requires no API key or credit card.
    Coverage is limited to US territories.
    """

    def __init__(self, session: requests.Session | None = None):
        self.session = session or requests.Session()

    def _fetch_point_alerts(self, lat: float, lng: float) -> tuple[list[dict[str, Any]], bool]:
        ck = f'haulsafe:nws:v1:{round(lat, 1):.1f}:{round(lng, 1):.1f}'
        cached = cache.get(ck)
        if cached is not None:
            return cached, True

        resp = requests.get(
            NWS_ACTIVE_ALERTS_URL,
            params={'point': f'{lat:.4f},{lng:.4f}'},
            headers={
                'User-Agent': NWS_USER_AGENT,
                'Accept': 'application/geo+json',
            },
            timeout=NWS_TIMEOUT_SECONDS,
        )
        if resp.status_code >= 400:
            raise requests.HTTPError(f'NWS returned HTTP {resp.status_code}', response=resp)

        payload = resp.json()
        features = payload.get('features') or []
        parsed: list[dict[str, Any]] = []
        for feat in features:
            props = feat.get('properties') or {}
            alert_id = str(props.get('id') or feat.get('id') or '')
            if not alert_id:
                continue
            a_lat, a_lng = _extract_centroid(feat.get('geometry'), lat, lng)
            parsed.append(
                {
                    'id': alert_id,
                    'event': str(props.get('event') or 'Weather Alert'),
                    'severity': str(props.get('severity') or 'Unknown'),
                    'urgency': str(props.get('urgency') or 'Unknown'),
                    'certainty': str(props.get('certainty') or 'Unknown'),
                    'headline': str(props.get('headline') or props.get('event') or ''),
                    'area_desc': str(props.get('areaDesc') or ''),
                    'effective': props.get('effective'),
                    'expires': props.get('expires'),
                    'lat': a_lat,
                    'lng': a_lng,
                }
            )
        cache.set(ck, parsed, timeout=NWS_CACHE_TTL_SECONDS)
        return parsed, False

    def get_alerts_for_routes(self, routes: list[dict[str, Any]]) -> dict[str, Any]:
        fetched_at = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        sample_pts = _sample_route_points(routes, max_points=5)
        if not sample_pts:
            return {
                'provider': 'US National Weather Service (api.weather.gov)',
                'status': 'outside_us',
                'coverage_note': 'NWS alerts apply to US corridors only.',
                'alerts': [],
                'fetched_at_utc': fetched_at,
                'cache_hits': 0,
                'api_requests_made': 0,
                'error': None,
            }

        alerts_by_id: dict[str, dict[str, Any]] = {}
        cache_hits = 0
        api_requests = 0
        errors: list[str] = []

        for lat, lng in sample_pts:
            try:
                pts_alerts, hit = self._fetch_point_alerts(lat, lng)
                if hit:
                    cache_hits += 1
                else:
                    api_requests += 1
                for item in pts_alerts:
                    alerts_by_id[item['id']] = item
            except (requests.RequestException, ValueError) as exc:
                logger.warning('NWS alert fetch failed for (%.2f, %.2f): %s', lat, lng, exc)
                errors.append(str(exc))

        sorted_alerts = sorted(
            alerts_by_id.values(),
            key=lambda a: SEVERITY_ORDER.get(a.get('severity', 'Unknown'), 0),
            reverse=True,
        )

        status = 'ok' if (api_requests > 0 or cache_hits > 0) else 'unavailable'
        return {
            'provider': 'US National Weather Service (api.weather.gov)',
            'status': status,
            'coverage_note': 'Official US National Weather Service active alerts (US coverage only).',
            'alerts': sorted_alerts,
            'fetched_at_utc': fetched_at,
            'cache_hits': cache_hits,
            'api_requests_made': api_requests,
            'error': errors[0] if (errors and status == 'unavailable') else None,
        }
