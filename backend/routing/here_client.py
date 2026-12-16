import hashlib
import math
from datetime import datetime
from typing import Any

import requests
from django.conf import settings

from routing.exceptions import (
    LocationNotFoundError,
    MissingApiKeyError,
    UpstreamAuthError,
    UpstreamRateLimitError,
    UpstreamRoutingError,
    UpstreamTimeoutError,
)
from routing.polyline import compute_bbox, decode_here_polyline, merge_section_polylines
from routing.serializers import EMPTY_TRUCK_WEIGHT_LB

HERE_GEOCODE_URL = 'https://geocode.search.hereapi.com/v1/geocode'
HERE_AUTOSUGGEST_URL = 'https://autosuggest.search.hereapi.com/v1/autosuggest'
HERE_REVGEOCODE_URL = 'https://revgeocode.search.hereapi.com/v1/revgeocode'
HERE_ROUTES_URL = 'https://router.hereapi.com/v8/routes'
_PLACEHOLDER_KEYS = {'', 'your-here-api-key-here', 'replace-with-here-api-key'}


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters between two WGS84 coordinates."""
    earth_radius_m = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    return 2.0 * earth_radius_m * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def compute_perpendicular_via_points(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    route_coords: list[list[float]] | None = None,
) -> list[tuple[str, float, float]]:
    """
    Generate left/right perpendicular pass-through via-points around the route midpoint
    so HERE Routing v8 can discover genuinely distinct alternative truck corridors.
    """
    if route_coords and len(route_coords) >= 3:
        mid_lng, mid_lat = route_coords[len(route_coords) // 2]
    else:
        mid_lat = (origin_lat + dest_lat) / 2.0
        mid_lng = (origin_lng + dest_lng) / 2.0

    chord_m = haversine_meters(origin_lat, origin_lng, dest_lat, dest_lng)
    # Offset by ~8% of corridor length, clamped between 15 km and 55 km.
    offset_m = max(15000.0, min(55000.0, chord_m * 0.08))

    cos_lat = max(0.2, math.cos(math.radians(mid_lat)))
    dx_m = (dest_lng - origin_lng) * 111320.0 * cos_lat
    dy_m = (dest_lat - origin_lat) * 110540.0
    norm = math.hypot(dx_m, dy_m)
    if norm < 1.0:
        return []

    # Unit perpendicular vectors in meters: (-dy, dx) and (dy, -dx)
    perp_x = -dy_m / norm
    perp_y = dx_m / norm

    candidates: list[tuple[str, float, float]] = []
    for side_name, sign in (('via_point_left', 1.0), ('via_point_right', -1.0)):
        d_lat = (sign * perp_y * offset_m) / 110540.0
        d_lng = (sign * perp_x * offset_m) / (111320.0 * cos_lat)
        via_lat = max(-85.0, min(85.0, mid_lat + d_lat))
        via_lng = ((mid_lng + d_lng + 180.0) % 360.0) - 180.0
        candidates.append((side_name, round(via_lat, 5), round(via_lng, 5)))

    return candidates


class HereClient:
    """Thin, validated HTTP client for HERE Geocoding v1 and Routing API v8."""

    def __init__(self, session: requests.Session | None = None):
        self.session = session or requests.Session()

    def _get_api_key(self) -> str:
        api_key = getattr(settings, 'HERE_API_KEY', '').strip()
        if api_key.lower() in _PLACEHOLDER_KEYS:
            raise MissingApiKeyError(
                'HERE_API_KEY is not configured. Add a valid key to backend/.env.'
            )
        return api_key

    def _get_timeout(self) -> float:
        return float(getattr(settings, 'HERE_REQUEST_TIMEOUT_SECONDS', 15.0))

    def _request_json(self, url: str, params: dict[str, Any]) -> dict[str, Any]:
        api_key = self._get_api_key()
        request_params = {**params, 'apiKey': api_key}
        try:
            response = self.session.get(
                url,
                params=request_params,
                timeout=self._get_timeout(),
            )
        except requests.Timeout as exc:
            raise UpstreamTimeoutError(
                'HERE API request timed out. Please try again.'
            ) from exc
        except requests.RequestException as exc:
            raise UpstreamRoutingError(
                f'Network error communicating with HERE API: {exc}'
            ) from exc

        payload = self._safe_json(response)

        if response.status_code in (401, 403):
            raise UpstreamAuthError(
                'HERE API rejected credentials. Verify HERE_API_KEY in backend/.env.',
                details=self._extract_here_error(payload),
            )
        if response.status_code == 429:
            raise UpstreamRateLimitError(
                'HERE API rate limit exceeded. Please wait briefly and retry.',
                details=self._extract_here_error(payload),
            )
        if response.status_code >= 400:
            raise UpstreamRoutingError(
                self._extract_here_error(payload)
                or f'HERE API returned HTTP {response.status_code}.',
                details=payload,
            )

        if not isinstance(payload, dict):
            raise UpstreamRoutingError('HERE API returned an unexpected non-JSON response.')

        return payload

    @staticmethod
    def _safe_json(response: requests.Response) -> Any:
        try:
            return response.json()
        except ValueError:
            return None

    @staticmethod
    def _extract_here_error(payload: Any) -> str | None:
        if not isinstance(payload, dict):
            return None
        for key in ('title', 'error_description', 'message', 'cause'):
            val = payload.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
        notices = payload.get('notices')
        if isinstance(notices, list) and notices:
            first = notices[0]
            if isinstance(first, dict) and first.get('title'):
                return str(first['title'])
        return None

    def geocode(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """Geocode a free-text address or place using HERE Geocoding API v1."""
        payload = self._request_json(
            HERE_GEOCODE_URL,
            {'q': query.strip(), 'limit': limit},
        )
        items = payload.get('items') or []
        results: list[dict[str, Any]] = []

        for item in items:
            position = item.get('position') or {}
            lat = position.get('lat')
            lng = position.get('lng')
            if lat is None or lng is None:
                continue
            address = item.get('address') or {}
            results.append(
                {
                    'id': item.get('id'),
                    'label': item.get('title') or address.get('label') or query,
                    'lat': float(lat),
                    'lng': float(lng),
                    'result_type': item.get('resultType'),
                    'address': {
                        'label': address.get('label'),
                        'city': address.get('city'),
                        'state': address.get('stateCode') or address.get('state'),
                        'country': address.get('countryCode') or address.get('countryName'),
                        'postal_code': address.get('postalCode'),
                    },
                }
            )
        return results

    def autosuggest(
        self,
        query: str,
        *,
        at_lat: float = 39.8283,
        at_lng: float = -98.5795,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        """Return partial-query location suggestions using HERE Autosuggest API v1."""
        payload = self._request_json(
            HERE_AUTOSUGGEST_URL,
            {
                'q': query.strip(),
                'at': f'{at_lat:.4f},{at_lng:.4f}',
                'limit': limit,
                'lang': 'en-US',
            },
        )
        items = payload.get('items') or []
        results: list[dict[str, Any]] = []

        for item in items:
            pos = item.get('position') or {}
            lat = pos.get('lat')
            lng = pos.get('lng')
            if lat is None or lng is None:
                continue
            addr = item.get('address') or {}
            title = item.get('title') or addr.get('label') or query
            results.append(
                {
                    'id': item.get('id'),
                    'label': addr.get('label') or title,
                    'title': title,
                    'lat': float(lat),
                    'lng': float(lng),
                    'result_type': item.get('resultType'),
                    'address': {
                        'label': addr.get('label'),
                        'city': addr.get('city'),
                        'state': addr.get('stateCode') or addr.get('state'),
                        'country': addr.get('countryName') or addr.get('countryCode'),
                        'postal_code': addr.get('postalCode'),
                    },
                }
            )
        return results

    def reverse_geocode(self, lat: float, lng: float) -> dict[str, Any]:
        """Reverse-geocode coordinates using HERE Reverse Geocoding API v1."""
        payload = self._request_json(
            HERE_REVGEOCODE_URL,
            {'at': f'{lat:.6f},{lng:.6f}', 'lang': 'en-US'},
        )
        items = payload.get('items') or []
        if not items:
            return {
                'label': f'{lat:.5f}, {lng:.5f}',
                'lat': float(lat),
                'lng': float(lng),
                'address': {},
                'found': False,
            }
        top = items[0]
        pos = top.get('position') or {}
        address = top.get('address') or {}
        return {
            'label': top.get('title') or address.get('label') or f'{lat:.5f}, {lng:.5f}',
            'lat': float(pos.get('lat', lat)),
            'lng': float(pos.get('lng', lng)),
            'result_type': top.get('resultType'),
            'address': {
                'label': address.get('label'),
                'street': address.get('street'),
                'city': address.get('city'),
                'state': address.get('stateCode') or address.get('state'),
                'country': address.get('countryCode') or address.get('countryName'),
                'postal_code': address.get('postalCode'),
            },
            'found': True,
        }

    def resolve_location(self, location_data: dict[str, Any], role: str) -> dict[str, Any]:
        """Normalize either {lat, lng} or {query} into a resolved coordinate dict."""
        if location_data.get('lat') is not None and location_data.get('lng') is not None:
            lat = float(location_data['lat'])
            lng = float(location_data['lng'])
            label = location_data.get('label') or f'{lat:.5f}, {lng:.5f}'
            return {'label': label, 'lat': lat, 'lng': lng, 'source': 'coordinates'}

        query = str(location_data['query']).strip()
        matches = self.geocode(query, limit=1)
        if not matches:
            raise LocationNotFoundError(
                f'Could not geocode {role} location "{query}". Try a more specific address.'
            )
        top = matches[0]
        return {
            'label': top['label'],
            'lat': top['lat'],
            'lng': top['lng'],
            'source': 'here_geocode',
        }

    @staticmethod
    def _route_fingerprint(coordinates: list[list[float]]) -> str:
        rounded = ';'.join(f'{lng:.4f},{lat:.4f}' for lng, lat in coordinates)
        return hashlib.sha256(rounded.encode('utf-8')).hexdigest()

    @staticmethod
    def _sample_coordinates(coordinates: list[list[float]], samples: int = 20) -> list[list[float]]:
        """Resample a polyline to `samples` evenly spaced vertices by arc-index interpolation."""
        if not coordinates:
            return []
        if len(coordinates) == 1:
            return [coordinates[0]] * samples

        last_idx = len(coordinates) - 1
        resampled: list[list[float]] = []
        for i in range(samples):
            pos = (i * last_idx) / (samples - 1)
            lo = int(math.floor(pos))
            hi = min(last_idx, lo + 1)
            frac = pos - lo
            lng = coordinates[lo][0] + (coordinates[hi][0] - coordinates[lo][0]) * frac
            lat = coordinates[lo][1] + (coordinates[hi][1] - coordinates[lo][1]) * frac
            resampled.append([lng, lat])
        return resampled

    @staticmethod
    def _is_near_duplicate(
        candidate: dict[str, Any],
        existing_routes: list[dict[str, Any]],
        threshold_meters: float = 1000.0,
    ) -> bool:
        """Reject routes whose resampled corridor geometry is within ~1 km of an existing route."""
        cand_samples = HereClient._sample_coordinates(candidate['geometry']['coordinates'])
        if not cand_samples:
            return False

        for existing in existing_routes:
            exist_samples = HereClient._sample_coordinates(existing['geometry']['coordinates'])
            distances = [
                haversine_meters(c[1], c[0], e[1], e[0])
                for c, e in zip(cand_samples, exist_samples)
            ]
            avg_dist = sum(distances) / len(distances)
            max_dist = max(distances)
            if avg_dist < threshold_meters and max_dist < threshold_meters * 2.5:
                return True
        return False

    @staticmethod
    def _normalize_here_route(
        raw_route: dict[str, Any],
        source: str,
        index: int,
    ) -> tuple[dict[str, Any], str]:
        sections = raw_route.get('sections') or []
        if not sections:
            raise UpstreamRoutingError('HERE returned a route with no sections.')

        encoded_polylines: list[str] = []
        total_duration_s = 0
        total_base_duration_s = 0
        total_length_m = 0
        notices: list[dict[str, str]] = []
        manoeuvres: list[dict[str, Any]] = []
        highway_length_m = 0
        span_total_m = 0

        for section in sections:
            sec_poly = section.get('polyline')
            encoded_polylines.append(sec_poly)
            raw_actions = section.get('actions') or []
            sec_coords: list[list[float]] = []
            if raw_actions and sec_poly:
                sec_coords = decode_here_polyline(sec_poly)

            for act in raw_actions:
                offset = int(act.get('offset', 0))
                if sec_coords:
                    clamped = max(0, min(offset, len(sec_coords) - 1))
                    pt = sec_coords[clamped]
                    m_lng, m_lat = float(pt[0]), float(pt[1])
                else:
                    m_lng, m_lat = None, None

                road_obj = act.get('nextRoad') or act.get('currentRoad') or {}
                road_names = road_obj.get('name') or road_obj.get('number') or []
                road_name = (
                    str(road_names[0].get('value'))
                    if road_names and isinstance(road_names[0], dict) and road_names[0].get('value')
                    else None
                )
                manoeuvres.append(
                    {
                        'index': len(manoeuvres),
                        'action': str(act.get('action') or ''),
                        'direction': act.get('direction'),
                        'instruction': str(act.get('instruction') or ''),
                        'length_meters': int(act.get('length', 0)),
                        'duration_seconds': int(act.get('duration', 0)),
                        'offset': offset,
                        'lat': m_lat,
                        'lng': m_lng,
                        'road_name': road_name,
                    }
                )
            summary = section.get('summary') or {}
            sec_len = int(summary.get('length', 0))
            total_duration_s += int(summary.get('duration', 0))
            total_base_duration_s += int(
                summary.get('baseDuration', summary.get('duration', 0))
            )
            total_length_m += sec_len

            spans = section.get('spans') or []
            for idx_s, span in enumerate(spans):
                offset = int(span.get('offset', 0))
                next_offset = (
                    int(spans[idx_s + 1].get('offset', 0))
                    if idx_s + 1 < len(spans)
                    else None
                )
                fc = span.get('functionalClass')
                if fc is not None:
                    span_len = (next_offset - offset) if next_offset is not None else max(0, sec_len // max(1, len(spans)))
                    span_total_m += span_len
                    if int(fc) <= 2:
                        highway_length_m += span_len

            for notice in section.get('notices') or []:
                notices.append(
                    {
                        'code': str(notice.get('code', 'notice')),
                        'title': str(notice.get('title', 'Route notice')),
                        'severity': str(notice.get('severity', 'info')),
                    }
                )

        for notice in raw_route.get('notices') or []:
            notices.append(
                {
                    'code': str(notice.get('code', 'notice')),
                    'title': str(notice.get('title', 'Route notice')),
                    'severity': str(notice.get('severity', 'info')),
                }
            )

        decoded = merge_section_polylines(encoded_polylines)
        fingerprint = HereClient._route_fingerprint(decoded['coordinates'])

        route_labels = raw_route.get('routeLabels') or []
        label_texts = [
            str(lbl.get('value') or lbl.get('type'))
            for lbl in route_labels
            if isinstance(lbl, dict) and (lbl.get('value') or lbl.get('type'))
        ]
        if source == 'fallback_via_point':
            route_label = f'Via-Point Alternative {index}'
        elif source == 'fallback_avoid_tolls':
            route_label = f'Toll-Free Fallback {index}'
        elif source == 'fallback_short':
            route_label = f'Shortest Fallback {index}'
        elif label_texts:
            route_label = label_texts[0]
        else:
            route_label = 'Primary Truck Route' if index == 1 else f'Alternative Route {index - 1}'

        delay_s = max(0, total_duration_s - total_base_duration_s)
        delay_ratio = (delay_s / total_base_duration_s) if total_base_duration_s > 0 else 0.0
        congestion_level = (
            'high' if (delay_s >= 900 or delay_ratio >= 0.20)
            else 'moderate' if (delay_s >= 300 or delay_ratio >= 0.08)
            else 'low'
        )
        highway_pct = (
            round((highway_length_m / span_total_m) * 100.0, 1)
            if span_total_m > 0
            else None
        )

        normalized = {
            'id': f"{raw_route.get('id') or 'route'}-{index}",
            'index': index,
            'label': route_label,
            'source': source,
            'summary': {
                'duration_seconds': total_duration_s,
                'base_duration_seconds': total_base_duration_s,
                'traffic_delay_seconds': delay_s,
                'congestion_exposure': congestion_level,
                'highway_percentage': highway_pct,
                'length_meters': total_length_m,
            },
            'bbox': decoded['bbox'],
            'point_count': decoded['point_count'],
            'geometry': {
                'type': 'LineString',
                'coordinates': decoded['coordinates'],
            },
            'manoeuvres': manoeuvres,
            'notices': notices,
            'avoidance_warnings': [
                n['title']
                for n in notices
                if any(
                    kw in (n['code'] + ' ' + n['title']).lower()
                    for kw in ('violat', 'avoid', 'toll', 'ferry', 'highway', 'restrict')
                )
            ],
        }
        return normalized, fingerprint

    @staticmethod
    def _build_vehicle_params(
        gross_weight_kg: int,
        truck: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {'vehicle[grossWeight]': gross_weight_kg}
        if not truck:
            return params
        if truck.get('height_m') is not None:
            params['vehicle[height]'] = int(round(float(truck['height_m']) * 100))
        if truck.get('width_m') is not None:
            params['vehicle[width]'] = int(round(float(truck['width_m']) * 100))
        if truck.get('length_m') is not None:
            params['vehicle[length]'] = int(round(float(truck['length_m']) * 100))
        if truck.get('axle_count') is not None:
            params['vehicle[axleCount]'] = int(truck['axle_count'])
        return params

    @staticmethod
    def _build_avoid_features(
        avoid_tolls: bool,
        avoid_highways: bool,
        avoid_ferries: bool,
    ) -> str | None:
        features: list[str] = []
        if avoid_tolls:
            features.append('tollRoad')
        if avoid_highways:
            features.append('controlledAccessHighway')
        if avoid_ferries:
            features.append('ferry')
        return ','.join(features) if features else None

    def calculate_truck_routes(
        self,
        origin: dict[str, Any],
        destination: dict[str, Any],
        *,
        waypoints: list[dict[str, Any]] | None = None,
        empty_truck_weight_lb: float = float(EMPTY_TRUCK_WEIGHT_LB),
        cargo_weight_lb: float,
        total_weight_lb: float,
        gross_weight_kg: int,
        truck: dict[str, Any] | None = None,
        departure_time: datetime,
        checkpoint_spacing_miles: int = 25,
        avoid_tolls: bool = False,
        avoid_highways: bool = False,
        avoid_ferries: bool = False,
        max_routes: int = 3,
    ) -> dict[str, Any]:
        """Fetch up to 3 truck routes from HERE Routing v8 with via-point alternative fallback."""
        departure_iso = departure_time.isoformat()
        base_params: dict[str, Any] = {
            'transportMode': 'truck',
            'origin': f"{origin['lat']},{origin['lng']}",
            'destination': f"{destination['lat']},{destination['lng']}",
            'departureTime': departure_iso,
            'return': 'polyline,summary,routeLabels,actions,instructions',
            'routingMode': 'fast',
            **self._build_vehicle_params(gross_weight_kg, truck),
        }
        avoid_str = self._build_avoid_features(avoid_tolls, avoid_highways, avoid_ferries)
        if avoid_str:
            base_params['avoid[features]'] = avoid_str
        if waypoints:
            base_params['via'] = [
                f"{wp['lat']},{wp['lng']}!passThrough=false" for wp in waypoints
            ]

        fallback_used = False
        fallback_strategies: list[str] = []
        warnings: list[str] = []
        collected: list[dict[str, Any]] = []
        seen_fingerprints: set[str] = set()

        def _append_routes(
            raw_routes: list[dict[str, Any]], primary_source: str, alt_source: str
        ) -> None:
            for idx, raw_route in enumerate(raw_routes):
                if len(collected) >= max_routes:
                    break
                source = primary_source if idx == 0 else alt_source
                normalized, fp = self._normalize_here_route(
                    raw_route, source=source, index=len(collected) + 1
                )
                if fp in seen_fingerprints or self._is_near_duplicate(normalized, collected):
                    continue
                seen_fingerprints.add(fp)
                collected.append(normalized)

        # Tier 1: Primary HERE Routing v8 request asking for up to (max_routes - 1) alternatives.
        primary_params = dict(base_params)
        if max_routes > 1:
            primary_params['alternatives'] = max_routes - 1

        try:
            primary_payload = self._request_json(HERE_ROUTES_URL, primary_params)
            raw_primary = primary_payload.get('routes') or []
            if not raw_primary:
                raise UpstreamRoutingError('HERE Routing API returned zero routes.')
            _append_routes(raw_primary, 'here_primary', 'here_alternative')
        except UpstreamRoutingError as primary_exc:
            if max_routes <= 1:
                raise
            fallback_used = True
            fallback_strategies.append('retry_without_alternatives')
            warnings.append(
                f'HERE alternatives request failed ({primary_exc.message}); retried single-route lookup.'
            )
            single_payload = self._request_json(HERE_ROUTES_URL, base_params)
            raw_single = single_payload.get('routes') or []
            if not raw_single:
                raise UpstreamRoutingError(
                    'No truck-legal route found between origin and destination.'
                ) from primary_exc
            _append_routes(raw_single, 'here_primary', 'here_alternative')

        # Tier 2: Via-point alternative-route fallback when fewer than max_routes came back.
        # Skip perpendicular via-point shaping if user already supplied explicit stopover waypoints.
        if len(collected) < max_routes and not waypoints:
            primary_coords = collected[0]['geometry']['coordinates'] if collected else None
            via_candidates = compute_perpendicular_via_points(
                origin['lat'],
                origin['lng'],
                destination['lat'],
                destination['lng'],
                route_coords=primary_coords,
            )

            for strategy_name, via_lat, via_lng in via_candidates:
                if len(collected) >= max_routes:
                    break
                via_params = {
                    **base_params,
                    'via': f'{via_lat},{via_lng}!passThrough=true',
                }
                try:
                    via_payload = self._request_json(HERE_ROUTES_URL, via_params)
                except (UpstreamRoutingError, UpstreamTimeoutError) as via_exc:
                    warnings.append(f'{strategy_name} skipped: {via_exc.message}')
                    continue

                via_routes = via_payload.get('routes') or []
                before_count = len(collected)
                _append_routes(via_routes, 'fallback_via_point', 'fallback_via_point')
                if len(collected) > before_count:
                    fallback_used = True
                    fallback_strategies.append(strategy_name)

        # Tier 3: Secondary routing-mode fallbacks if via-points still yielded < max_routes.
        if len(collected) < max_routes:
            secondary_queries: list[tuple[str, dict[str, Any]]] = []
            if not avoid_tolls:
                fb_avoid = self._build_avoid_features(True, avoid_highways, avoid_ferries)
                secondary_queries.append(
                    (
                        'fallback_avoid_tolls',
                        {**base_params, 'avoid[features]': fb_avoid, 'routingMode': 'fast'},
                    )
                )
            secondary_queries.append(
                (
                    'fallback_short',
                    {**base_params, 'routingMode': 'short'},
                )
            )

            for strategy_name, fb_params in secondary_queries:
                if len(collected) >= max_routes:
                    break
                try:
                    fb_payload = self._request_json(HERE_ROUTES_URL, fb_params)
                except (UpstreamRoutingError, UpstreamTimeoutError) as fb_exc:
                    warnings.append(f'{strategy_name} skipped: {fb_exc.message}')
                    continue

                fb_routes = fb_payload.get('routes') or []
                before_count = len(collected)
                _append_routes(fb_routes, strategy_name, strategy_name)
                if len(collected) > before_count:
                    fallback_used = True
                    fallback_strategies.append(strategy_name)

        all_coords = [
            coord
            for route in collected
            for coord in route['geometry']['coordinates']
        ]
        overall_bbox = compute_bbox(all_coords)

        return {
            'origin': origin,
            'destination': destination,
            'waypoints': waypoints or [],
            'routes': collected,
            'bbox': overall_bbox,
            'meta': {
                'route_count': len(collected),
                'max_routes_requested': max_routes,
                'fallback_used': fallback_used,
                'fallback_strategies': fallback_strategies,
                'warnings': warnings,
                'empty_truck_weight_lb': round(empty_truck_weight_lb, 1),
                'cargo_weight_lb': round(cargo_weight_lb, 1),
                'total_weight_lb': round(total_weight_lb, 1),
                'gross_weight_kg': gross_weight_kg,
                'truck_profile': truck or {},
                'avoidances': {
                    'tolls': avoid_tolls,
                    'highways': avoid_highways,
                    'ferries': avoid_ferries,
                },
                'departure_time': departure_iso,
                'checkpoint_spacing_miles': checkpoint_spacing_miles,
                'provider': 'HERE Routing API v8',
                'transport_mode': 'truck',
            },
        }
