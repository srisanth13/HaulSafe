from django.conf import settings
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from routing.exceptions import HaulSafeApiError
from routing.here_client import HereClient, haversine_meters
from routing.serializers import (
    AutosuggestQuerySerializer,
    GeocodeQuerySerializer,
    PoiSearchRequestSerializer,
    ReverseGeocodeQuerySerializer,
    RoutePlanRequestSerializer,
    TrafficQuerySerializer,
)
from routing.services import (
    CorridorPoiService,
    HereTrafficService,
    NwsAlertsService,
    OpenMeteoWeatherService,
    calculate_checkpoint_etas,
    generate_checkpoints,
    score_and_rank_routes,
)


def _error_response(exc: HaulSafeApiError) -> Response:
    payload = {
        'error': {
            'code': exc.code,
            'message': exc.message,
        }
    }
    if exc.details is not None:
        payload['error']['details'] = exc.details
    return Response(payload, status=exc.status_code)


def _format_validation_errors(errors) -> str:
    messages: list[str] = []

    def _walk(prefix: str, node):
        if isinstance(node, dict):
            for key, val in node.items():
                next_prefix = f'{prefix}.{key}' if prefix and key != 'non_field_errors' else (
                    prefix if key == 'non_field_errors' else key
                )
                _walk(next_prefix, val)
        elif isinstance(node, list):
            for item in node:
                _walk(prefix, item)
        else:
            text = str(node).strip()
            messages.append(f'{prefix}: {text}' if prefix else text)

    _walk('', errors)
    return ' | '.join(messages) if messages else 'Invalid request payload.'


class HealthCheckView(APIView):
    """Lightweight readiness probe reporting configuration state without leaking secrets."""

    def get(self, request):
        api_key = getattr(settings, 'HERE_API_KEY', '').strip()
        here_configured = bool(api_key) and api_key.lower() not in {
            'your-here-api-key-here',
            'replace-with-here-api-key',
        }
        return Response(
            {
                'status': 'ok',
                'service': 'haulsafe-api',
                'phase': 3,
                'here_api_configured': here_configured,
            }
        )


class GeocodeView(APIView):
    """Proxy validated address/place lookups to HERE Geocoding API v1."""

    def get(self, request):
        serializer = GeocodeQuerySerializer(data=request.query_params)
        if not serializer.is_valid():
            return Response(
                {
                    'error': {
                        'code': 'validation_error',
                        'message': _format_validation_errors(serializer.errors),
                        'details': serializer.errors,
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        client = HereClient()
        try:
            results = client.geocode(
                query=serializer.validated_data['q'],
                limit=serializer.validated_data['limit'],
            )
        except HaulSafeApiError as exc:
            return _error_response(exc)

        return Response(
            {
                'query': serializer.validated_data['q'],
                'count': len(results),
                'results': results,
            }
        )


class AutosuggestView(APIView):
    """Proxy debounced partial-text location autocomplete to HERE Autosuggest v1."""

    def get(self, request):
        serializer = AutosuggestQuerySerializer(data=request.query_params)
        if not serializer.is_valid():
            return Response(
                {
                    'error': {
                        'code': 'validation_error',
                        'message': _format_validation_errors(serializer.errors),
                        'details': serializer.errors,
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = serializer.validated_data
        client = HereClient()
        try:
            results = client.autosuggest(
                query=data['q'],
                at_lat=data['lat'],
                at_lng=data['lng'],
                limit=data['limit'],
            )
        except HaulSafeApiError as exc:
            return _error_response(exc)

        return Response(
            {
                'query': data['q'],
                'count': len(results),
                'results': results,
            }
        )


class ReverseGeocodeView(APIView):
    """Proxy coordinate reverse-geocoding lookups to HERE Reverse Geocoding API v1."""

    def get(self, request):
        serializer = ReverseGeocodeQuerySerializer(data=request.query_params)
        if not serializer.is_valid():
            return Response(
                {
                    'error': {
                        'code': 'validation_error',
                        'message': _format_validation_errors(serializer.errors),
                        'details': serializer.errors,
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        client = HereClient()
        try:
            result = client.reverse_geocode(
                lat=serializer.validated_data['lat'],
                lng=serializer.validated_data['lng'],
            )
        except HaulSafeApiError as exc:
            return _error_response(exc)

        return Response(result, status=status.HTTP_200_OK)


class CorridorPoiSearchView(APIView):
    """Search truck-relevant POIs along a planned route corridor via HERE Discover."""

    def post(self, request):
        serializer = PoiSearchRequestSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(
                {
                    'error': {
                        'code': 'validation_error',
                        'message': _format_validation_errors(serializer.errors),
                        'details': serializer.errors,
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            data = CorridorPoiService().search_along_route(
                coordinates=serializer.validated_data['coordinates'],
                categories=serializer.validated_data['categories'],
            )
        except HaulSafeApiError as exc:
            return _error_response(exc)

        return Response(data, status=status.HTTP_200_OK)


class TrafficView(APIView):
    """Fetch live HERE Traffic v7 flow and incident data for a bounding box."""

    def get(self, request):
        serializer = TrafficQuerySerializer(data=request.query_params)
        if not serializer.is_valid():
            return Response(
                {
                    'error': {
                        'code': 'validation_error',
                        'message': _format_validation_errors(serializer.errors),
                        'details': serializer.errors,
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        west, south, east, north = serializer.validated_data['bbox']
        try:
            data = HereTrafficService().get_traffic_for_bbox(west, south, east, north)
        except HaulSafeApiError as exc:
            return _error_response(exc)

        return Response(data, status=status.HTTP_200_OK)


class TruckRoutePlanView(APIView):
    """Resolve endpoints via HERE Geocoding and compute up to 3 truck routes via HERE Routing v8."""

    def post(self, request):
        serializer = RoutePlanRequestSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(
                {
                    'error': {
                        'code': 'validation_error',
                        'message': _format_validation_errors(serializer.errors),
                        'details': serializer.errors,
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = serializer.validated_data
        client = HereClient()

        try:
            origin = client.resolve_location(data['origin'], role='origin')
            destination = client.resolve_location(data['destination'], role='destination')
            resolved_waypoints = [
                client.resolve_location(wp, role=f'waypoint {idx + 1}')
                for idx, wp in enumerate(data.get('waypoints') or [])
            ]

            if (
                haversine_meters(
                    origin['lat'], origin['lng'], destination['lat'], destination['lng']
                )
                < 50.0
            ):
                return Response(
                    {
                        'error': {
                            'code': 'validation_error',
                            'message': 'Origin and destination resolve to the same location (< 50 m apart).',
                        }
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            route_plan = client.calculate_truck_routes(
                origin=origin,
                destination=destination,
                waypoints=resolved_waypoints,
                empty_truck_weight_lb=data['empty_truck_weight_lb'],
                cargo_weight_lb=data['cargo_weight_lb'],
                total_weight_lb=data['total_weight_lb'],
                gross_weight_kg=data['gross_weight_kg'],
                truck=data.get('truck'),
                departure_time=data['departure_time'],
                checkpoint_spacing_miles=data['checkpoint_spacing_miles'],
                avoid_tolls=data['avoid_tolls'],
                avoid_highways=data['avoid_highways'],
                avoid_ferries=data['avoid_ferries'],
                max_routes=data['max_routes'],
            )

            for route in route_plan['routes']:
                checkpoints = generate_checkpoints(
                    route['geometry']['coordinates'],
                    spacing_miles=data['checkpoint_spacing_miles'],
                )
                route['checkpoints'] = calculate_checkpoint_etas(
                    checkpoints,
                    departure_time=data['departure_time'],
                    duration_seconds=route['summary']['duration_seconds'],
                )

            weather_meta = OpenMeteoWeatherService().attach_weather_to_routes(
                route_plan['routes'],
                allow_degraded=True,
            )
            if isinstance(weather_meta, dict) and weather_meta.get('status') in (
                'stale',
                'partial',
                'unavailable',
            ):
                ranked_routes, recommendation = score_and_rank_routes(
                    route_plan['routes'],
                    cargo_weight_lb=data['cargo_weight_lb'],
                    routing_preference=data['routing_preferences'],
                    allow_unavailable_weather=True,
                    weather_meta=weather_meta,
                )
            else:
                ranked_routes, recommendation = score_and_rank_routes(
                    route_plan['routes'],
                    cargo_weight_lb=data['cargo_weight_lb'],
                    routing_preference=data['routing_preferences'],
                )
            route_plan['routes'] = ranked_routes
            route_plan['meta']['weather'] = weather_meta
            route_plan['meta']['recommendation'] = recommendation
            if isinstance(weather_meta, dict) and weather_meta.get('warning'):
                route_plan['meta'].setdefault('warnings', []).append(weather_meta['warning'])
            route_plan['meta']['nws_alerts'] = NwsAlertsService().get_alerts_for_routes(
                ranked_routes
            )
        except HaulSafeApiError as exc:
            return _error_response(exc)

        return Response(route_plan, status=status.HTTP_200_OK)
