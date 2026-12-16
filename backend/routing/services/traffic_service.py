from datetime import datetime, timezone
from typing import Any

import requests
from django.conf import settings
from django.core.cache import cache

from routing.exceptions import (
    MissingApiKeyError,
    UpstreamAuthError,
    UpstreamRateLimitError,
    UpstreamRoutingError,
    UpstreamTimeoutError,
)

HERE_TRAFFIC_FLOW_URL = 'https://data.traffic.hereapi.com/v7/flow'
HERE_TRAFFIC_INCIDENTS_URL = 'https://data.traffic.hereapi.com/v7/incidents'
TRAFFIC_CACHE_TTL_SECONDS = 180
MPS_TO_MPH = 2.23693629


def _jam_color(jam_factor: float) -> tuple[str, str]:
    if jam_factor >= 7.0:
        return ('#ef4444', 'heavy')
    if jam_factor >= 4.0:
        return ('#f97316', 'moderate')
    return ('#22c55e', 'free')


def _extract_shape_lines(location: dict[str, Any]) -> list[list[list[float]]]:
    shape = location.get('shape') or {}
    links = shape.get('links') or []
    lines: list[list[list[float]]] = []
    for link in links:
        pts = link.get('points') or []
        coords = [[float(p['lng']), float(p['lat'])] for p in pts if 'lat' in p and 'lng' in p]
        if len(coords) >= 2:
            lines.append(coords)
    return lines


class HereTrafficService:
    """Live HERE Traffic API v7 flow and incident service with short-TTL bbox caching."""

    def __init__(self, session: requests.Session | None = None):
        self.session = session or requests.Session()

    def _get_api_key(self) -> str:
        key = getattr(settings, 'HERE_API_KEY', '').strip()
        if not key or key.lower() in {'your-here-api-key-here', 'replace-with-here-api-key'}:
            raise MissingApiKeyError('HERE_API_KEY is not configured in backend/.env.')
        return key

    def _get_timeout(self) -> float:
        return float(getattr(settings, 'HERE_REQUEST_TIMEOUT_SECONDS', 15.0))

    def _fetch_endpoint(self, url: str, bbox_str: str) -> dict[str, Any]:
        api_key = self._get_api_key()
        try:
            resp = self.session.get(
                url,
                params={
                    'locationReferencing': 'shape',
                    'in': f'bbox:{bbox_str}',
                    'apiKey': api_key,
                },
                timeout=self._get_timeout(),
            )
        except requests.Timeout as exc:
            raise UpstreamTimeoutError('HERE Traffic API timed out.') from exc
        except requests.RequestException as exc:
            raise UpstreamRoutingError(f'Network error querying HERE Traffic API: {exc}') from exc

        if resp.status_code in (401, 403):
            raise UpstreamAuthError('HERE Traffic API rejected credentials or lacks permission.')
        if resp.status_code == 429:
            raise UpstreamRateLimitError('HERE Traffic API rate limit exceeded.')
        if resp.status_code >= 400:
            raise UpstreamRoutingError(f'HERE Traffic API returned HTTP {resp.status_code}.')

        return resp.json()

    def get_traffic_for_bbox(
        self, west: float, south: float, east: float, north: float
    ) -> dict[str, Any]:
        # Clamp bbox span slightly to stay well within HERE Traffic v7 max area limits
        w_r, s_r, e_r, n_r = round(west, 2), round(south, 2), round(east, 2), round(north, 2)
        ck = f'haulsafe:traffic:v1:{w_r:.2f}:{s_r:.2f}:{e_r:.2f}:{n_r:.2f}'
        cached = cache.get(ck)
        if cached is not None:
            return {**cached, 'meta': {**cached['meta'], 'cache_hit': True}}

        bbox_str = f'{west:.4f},{south:.4f},{east:.4f},{north:.4f}'
        flow_raw = self._fetch_endpoint(HERE_TRAFFIC_FLOW_URL, bbox_str)
        incidents_raw = self._fetch_endpoint(HERE_TRAFFIC_INCIDENTS_URL, bbox_str)

        flow_segments: list[dict[str, Any]] = []
        for item in (flow_raw.get('results') or [])[:300]:
            curr = item.get('currentFlow') or {}
            jam = float(curr.get('jamFactor', 0.0))
            color, level = _jam_color(jam)
            speed_mps = curr.get('speed')
            free_mps = curr.get('freeFlow')
            for coords in _extract_shape_lines(item.get('location') or {}):
                flow_segments.append(
                    {
                        'coordinates': coords,
                        'jam_factor': round(jam, 2),
                        'congestion_level': level,
                        'color': color,
                        'speed_mph': round(float(speed_mps) * MPS_TO_MPH, 1) if speed_mps is not None else None,
                        'free_flow_mph': round(float(free_mps) * MPS_TO_MPH, 1) if free_mps is not None else None,
                    }
                )

        incidents: list[dict[str, Any]] = []
        for idx, item in enumerate((incidents_raw.get('results') or [])[:150]):
            details = item.get('incidentDetails') or {}
            lines = _extract_shape_lines(item.get('location') or {})
            if not lines:
                continue
            mid_pt = lines[0][len(lines[0]) // 2]
            desc = details.get('description')
            desc_text = desc.get('value') if isinstance(desc, dict) else str(desc or '')
            incidents.append(
                {
                    'id': str(details.get('id') or f'inc-{idx}'),
                    'type': str(details.get('type') or 'incident'),
                    'criticality': str(details.get('criticality') or 'minor'),
                    'road_closed': bool(details.get('roadClosed', False)),
                    'description': desc_text or str(details.get('type') or 'Traffic incident'),
                    'start_time': details.get('startTime'),
                    'end_time': details.get('endTime'),
                    'lng': mid_pt[0],
                    'lat': mid_pt[1],
                }
            )

        updated_ts = (
            flow_raw.get('sourceUpdated')
            or incidents_raw.get('sourceUpdated')
            or datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        )

        result = {
            'flow_segments': flow_segments,
            'incidents': incidents,
            'meta': {
                'provider': 'HERE Traffic API v7',
                'source_updated_utc': updated_ts,
                'flow_count': len(flow_segments),
                'incident_count': len(incidents),
                'cache_hit': False,
            },
        }
        cache.set(ck, result, timeout=TRAFFIC_CACHE_TTL_SECONDS)
        return result
