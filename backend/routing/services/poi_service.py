from typing import Any

import requests
from django.core.cache import cache

from routing.exceptions import (
    UpstreamRateLimitError,
    UpstreamRoutingError,
    UpstreamTimeoutError,
)
from routing.here_client import haversine_meters

OVERPASS_ENDPOINTS = (
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
)
OVERPASS_USER_AGENT = 'HaulSafe/1.0 (weather-aware-truck-routing)'
METERS_PER_MILE = 1609.344
POI_CACHE_TTL_SECONDS = 900

POI_CATEGORY_CONFIG: dict[str, dict[str, Any]] = {
    'truck_stops': {
        'label': 'Truck Stop',
        'radius_m': 12000,
        'osm_filters': ('["highway"="services"]', '["amenity"="fuel"]["hgv"="yes"]'),
    },
    'rest_areas': {
        'label': 'Rest Area',
        'radius_m': 12000,
        'osm_filters': ('["highway"="rest_area"]',),
    },
    'restaurants': {
        'label': 'Restaurant',
        'radius_m': 8000,
        'osm_filters': ('["amenity"~"^(restaurant|fast_food)$"]',),
    },
    'fuel_stations': {
        'label': 'Fuel Station',
        'radius_m': 10000,
        'osm_filters': ('["amenity"="fuel"]',),
    },
    'weigh_stations': {
        'label': 'Weigh Station',
        'radius_m': 15000,
        'osm_filters': ('["amenity"="weighbridge"]', '["highway"="weighbridge"]'),
    },
    'truck_parking': {
        'label': 'Truck Parking',
        'radius_m': 12000,
        'osm_filters': ('["amenity"="parking"]["hgv"~"^(yes|designated)$"]',),
    },
}


def _sample_corridor_anchors(coordinates: list[list[float]], max_anchors: int = 3) -> list[list[float]]:
    if len(coordinates) <= max_anchors:
        return coordinates
    last = len(coordinates) - 1
    return [coordinates[round(i * last / (max_anchors - 1))] for i in range(max_anchors)]


def _min_distance_to_route_miles(
    lat: float,
    lng: float,
    sampled_route: list[list[float]],
) -> float:
    if not sampled_route:
        return 0.0
    min_m = min(haversine_meters(lat, lng, pt[1], pt[0]) for pt in sampled_route)
    return round(min_m / METERS_PER_MILE, 2)


def _classify_osm_element(tags: dict[str, Any], requested_categories: list[str]) -> str | None:
    amenity = str(tags.get('amenity', '')).lower()
    highway = str(tags.get('highway', '')).lower()
    hgv = str(tags.get('hgv', '')).lower()

    if 'truck_stops' in requested_categories and (
        highway == 'services' or (amenity == 'fuel' and hgv in {'yes', 'designated'})
    ):
        return 'truck_stops'
    if 'weigh_stations' in requested_categories and (amenity == 'weighbridge' or highway == 'weighbridge'):
        return 'weigh_stations'
    if 'rest_areas' in requested_categories and highway == 'rest_area':
        return 'rest_areas'
    if 'truck_parking' in requested_categories and amenity == 'parking' and hgv in {'yes', 'designated'}:
        return 'truck_parking'
    if 'fuel_stations' in requested_categories and amenity == 'fuel':
        return 'fuel_stations'
    if 'restaurants' in requested_categories and amenity in {'restaurant', 'fast_food'}:
        return 'restaurants'
    return None


def _build_osm_address(tags: dict[str, Any]) -> str:
    parts = [
        tags.get('addr:street'),
        tags.get('addr:city'),
        tags.get('addr:state'),
    ]
    cleaned = [str(p).strip() for p in parts if p]
    if cleaned:
        return ', '.join(cleaned)
    brand = tags.get('brand') or tags.get('operator')
    return str(brand).strip() if brand else ''


class CorridorPoiService:
    """Search truck facilities along a planned route corridor using free OpenStreetMap Overpass API."""

    def __init__(self, session: requests.Session | None = None):
        self.session = session or requests.Session()

    def _query_overpass(self, lat: float, lng: float, categories: list[str]) -> tuple[list[dict[str, Any]], bool]:
        valid_cats = sorted(c for c in categories if c in POI_CATEGORY_CONFIG)
        if not valid_cats:
            return [], True

        lat_r = round(lat, 1)
        lng_r = round(lng, 1)
        cat_key = ','.join(valid_cats)
        ck = f'haulsafe:overpass:v1:{cat_key}:{lat_r:.1f}:{lng_r:.1f}'
        cached = cache.get(ck)
        if cached is not None:
            return cached, True

        clauses: list[str] = []
        for cat in valid_cats:
            cfg = POI_CATEGORY_CONFIG[cat]
            r = int(cfg['radius_m'])
            for flt in cfg['osm_filters']:
                clauses.append(f'nwr(around:{r},{lat:.5f},{lng:.5f}){flt};')

        overpass_ql = f'[out:json][timeout:10];({"".join(clauses)});out center 25;'

        last_exc: Exception | None = None
        for endpoint in OVERPASS_ENDPOINTS:
            try:
                resp = self.session.post(
                    endpoint,
                    data={'data': overpass_ql},
                    headers={'User-Agent': OVERPASS_USER_AGENT},
                    timeout=(4.0, 10.0),
                )
            except requests.Timeout as exc:
                last_exc = exc
                continue
            except requests.RequestException as exc:
                last_exc = exc
                continue

            if resp.status_code == 429:
                raise UpstreamRateLimitError(
                    'OpenStreetMap Overpass rate limit exceeded. Please wait briefly and retry.'
                )
            if resp.status_code >= 500:
                last_exc = UpstreamRoutingError(f'Overpass returned HTTP {resp.status_code}.')
                continue
            if resp.status_code >= 400:
                raise UpstreamRoutingError(f'Overpass returned HTTP {resp.status_code}.')

            try:
                payload = resp.json()
            except ValueError as exc:
                last_exc = UpstreamRoutingError('Overpass returned a non-JSON response.')
                continue
            elements = payload.get('elements') or []
            cache.set(ck, elements, timeout=POI_CACHE_TTL_SECONDS)
            return elements, False

        if isinstance(last_exc, requests.Timeout):
            raise UpstreamTimeoutError('OpenStreetMap Overpass facility lookup timed out.') from last_exc
        raise UpstreamRoutingError(
            f'OpenStreetMap Overpass facility lookup failed: {last_exc}'
        )

    def search_along_route(
        self,
        coordinates: list[list[float]],
        categories: list[str],
    ) -> dict[str, Any]:
        anchors = _sample_corridor_anchors(coordinates, max_anchors=3)
        route_sample = _sample_corridor_anchors(coordinates, max_anchors=40)

        results: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        cache_hits = 0
        api_calls = 0

        for anchor_lng, anchor_lat in anchors:
            elements, hit = self._query_overpass(anchor_lat, anchor_lng, categories)
            if hit:
                cache_hits += 1
            else:
                api_calls += 1

            for el in elements:
                tags = el.get('tags') or {}
                cat = _classify_osm_element(tags, categories)
                if not cat:
                    continue

                center = el.get('center') or {}
                p_lat = el.get('lat') if el.get('lat') is not None else center.get('lat')
                p_lng = el.get('lon') if el.get('lon') is not None else center.get('lon')
                if p_lat is None or p_lng is None:
                    continue

                poi_id = f"osm:{el.get('type', 'node')}:{el.get('id', f'{p_lat:.5f}:{p_lng:.5f}')}"
                if poi_id in seen_ids:
                    continue
                seen_ids.add(poi_id)

                dist_mi = _min_distance_to_route_miles(float(p_lat), float(p_lng), route_sample)
                detour_miles = round(dist_mi * 2.0, 2)
                detour_minutes = max(1, int(round((detour_miles / 45.0) * 60))) if detour_miles > 0 else 0

                results.append(
                    {
                        'id': poi_id,
                        'category': cat,
                        'category_label': POI_CATEGORY_CONFIG[cat]['label'],
                        'name': str(tags.get('name') or POI_CATEGORY_CONFIG[cat]['label']),
                        'address': _build_osm_address(tags),
                        'lat': float(p_lat),
                        'lng': float(p_lng),
                        'distance_from_route_miles': dist_mi,
                        'estimated_detour_miles': detour_miles,
                        'estimated_detour_minutes': detour_minutes,
                        'diesel_price': 'Not available',
                        'parking_availability': 'Not available',
                    }
                )

        results.sort(key=lambda r: r['distance_from_route_miles'])
        return {
            'count': len(results),
            'pois': results,
            'meta': {
                'provider': 'OpenStreetMap Overpass API (ODbL)',
                'anchors_queried': len(anchors),
                'cache_hits': cache_hits,
                'api_calls': api_calls,
            },
        }
