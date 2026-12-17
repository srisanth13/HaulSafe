from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import flexpolyline
import requests
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APITestCase

from routing.exceptions import UpstreamTimeoutError, WeatherCoverageError, WeatherServiceError
from routing.services.checkpoint_service import generate_checkpoints
from routing.services.eta_service import calculate_checkpoint_etas
from routing.services.weather_service import OpenMeteoWeatherService


def _mock_open_meteo_payload(
    start_utc: datetime,
    hours: int = 24,
    *,
    wind_unit: str = 'mp/h',
    precip_unit: str = 'inch',
    wind_val: float = 18.5,
    rain_val: float = 0.25,
    showers_val: float = 0.10,
    snowfall_val: float = 0.0,
) -> dict:
    times = [
        (start_utc + timedelta(hours=h)).strftime('%Y-%m-%dT%H:%M')
        for h in range(hours)
    ]
    return {
        'hourly_units': {
            'time': 'iso8601',
            'wind_speed_10m': wind_unit,
            'rain': precip_unit,
            'showers': precip_unit,
            'snowfall': precip_unit,
        },
        'hourly': {
            'time': times,
            'wind_speed_10m': [wind_val] * hours,
            'rain': [rain_val] * hours,
            'showers': [showers_val] * hours,
            'snowfall': [snowfall_val] * hours,
        },
    }


def _mock_resp(status_code: int, data, headers: dict | None = None, text: str = '') -> Mock:
    resp = Mock()
    resp.status_code = status_code
    resp.headers = headers or {}
    resp.text = text
    resp.json.return_value = data
    return resp


class CheckpointServiceTests(TestCase):
    def test_includes_start_destination_and_spacing_intervals(self):
        # ~138 miles east-west segment along ~41.88 N (2 degrees of longitude ~ 103 miles)
        coords = [[-87.6298, 41.8781], [-85.6298, 41.8781]]

        cp_25 = generate_checkpoints(coords, spacing_miles=25)
        self.assertEqual(cp_25[0]['kind'], 'origin')
        self.assertEqual(cp_25[0]['distance_miles'], 0.0)
        self.assertEqual(cp_25[-1]['kind'], 'destination')
        self.assertGreater(cp_25[-1]['distance_miles'], 100.0)
        # 103 mi at 25 mi spacing -> origin, 25, 50, 75, 100, destination = 6 checkpoints
        self.assertEqual([c['distance_miles'] for c in cp_25[:-1]], [0.0, 25.0, 50.0, 75.0, 100.0])

        cp_50 = generate_checkpoints(coords, spacing_miles=50)
        self.assertEqual([c['distance_miles'] for c in cp_50[:-1]], [0.0, 50.0, 100.0])

        cp_10 = generate_checkpoints(coords, spacing_miles=10)
        self.assertEqual(cp_10[1]['distance_miles'], 10.0)
        self.assertEqual(cp_10[2]['distance_miles'], 20.0)

    def test_distance_interpolation_lies_on_road_geometry(self):
        # L-shaped road: South->North then West->East
        coords = [[-87.0, 40.0], [-87.0, 41.0], [-85.5, 41.0]]
        checkpoints = generate_checkpoints(coords, spacing_miles=25)
        # First 25-mile checkpoint must lie on the first vertical segment (lng == -87.0)
        self.assertAlmostEqual(checkpoints[1]['lng'], -87.0, places=5)
        self.assertGreater(checkpoints[1]['lat'], 40.0)
        self.assertLess(checkpoints[1]['lat'], 41.0)


class EtaServiceTests(TestCase):
    def test_proportional_eta_and_utc_conversion_preserves_timezone(self):
        tz_minus_6 = timezone(timedelta(hours=-6))
        departure = datetime(2026, 12, 20, 8, 0, 0, tzinfo=tz_minus_6)
        checkpoints = [
            {'index': 0, 'kind': 'origin', 'lng': -87.6, 'lat': 41.8, 'distance_miles': 0.0, 'progress_ratio': 0.0},
            {'index': 1, 'kind': 'waypoint', 'lng': -86.6, 'lat': 41.8, 'distance_miles': 50.0, 'progress_ratio': 0.5},
            {'index': 2, 'kind': 'destination', 'lng': -85.6, 'lat': 41.8, 'distance_miles': 100.0, 'progress_ratio': 1.0},
        ]
        # 4-hour route (14400 seconds)
        result = calculate_checkpoint_etas(checkpoints, departure, duration_seconds=14400)

        self.assertEqual(result[0]['eta_utc'], '2026-12-20T14:00:00Z')
        self.assertEqual(result[0]['eta_local'], '2026-12-20T08:00:00-06:00')
        self.assertEqual(result[1]['eta_utc'], '2026-12-20T16:00:00Z')
        self.assertEqual(result[1]['eta_local'], '2026-12-20T10:00:00-06:00')
        self.assertEqual(result[2]['eta_utc'], '2026-12-20T18:00:00Z')
        self.assertEqual(result[2]['eta_local'], '2026-12-20T12:00:00-06:00')


class WeatherServiceTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.services.weather_service.requests.Session.get')
    def test_batches_coordinates_aggregates_rain_and_showers_and_caches(self, mock_get):
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        mock_get.return_value = _mock_resp(
            200,
            [
                _mock_open_meteo_payload(start_utc, wind_val=22.4, rain_val=0.30, showers_val=0.15, snowfall_val=0.0),
                _mock_open_meteo_payload(start_utc, wind_val=12.0, rain_val=0.05, showers_val=0.05, snowfall_val=0.20),
            ],
        )

        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.8781, 'lng': -87.6298, 'eta_utc': '2026-12-20T14:20:00Z'},
                    {'index': 1, 'lat': 42.3314, 'lng': -83.0458, 'eta_utc': '2026-12-20T18:10:00Z'},
                ]
            }
        ]

        service = OpenMeteoWeatherService()
        meta_first = service.attach_weather_to_routes(routes)

        self.assertEqual(meta_first['api_requests_made'], 1)
        self.assertEqual(meta_first['cache_misses'], 2)
        self.assertEqual(meta_first['cache_hits'], 0)
        self.assertEqual(routes[0]['checkpoints'][0]['weather']['wind_speed_mph'], 22.4)
        self.assertEqual(routes[0]['checkpoints'][0]['weather']['rainfall_in'], 0.45)
        self.assertEqual(routes[0]['checkpoints'][1]['weather']['rainfall_in'], 0.10)
        self.assertEqual(routes[0]['checkpoints'][1]['weather']['snowfall_in'], 0.20)

        # Verify request parameters requested mph and inch units in UTC
        call_params = mock_get.call_args.kwargs['params']
        self.assertEqual(call_params['wind_speed_unit'], 'mph')
        self.assertEqual(call_params['precipitation_unit'], 'inch')
        self.assertEqual(call_params['timezone'], 'UTC')

        # Second call with same coordinates must hit cache without calling Open-Meteo again
        meta_second = service.attach_weather_to_routes(routes)
        self.assertEqual(meta_second['api_requests_made'], 0)
        self.assertEqual(meta_second['cache_hits'], 2)
        self.assertEqual(mock_get.call_count, 1)

    @patch('routing.services.weather_service.requests.Session.get')
    def test_rejects_unexpected_units(self, mock_get):
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        mock_get.return_value = _mock_resp(
            200,
            _mock_open_meteo_payload(start_utc, wind_unit='km/h', precip_unit='mm'),
        )
        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.8781, 'lng': -87.6298, 'eta_utc': '2026-12-20T14:00:00Z'},
                ]
            }
        ]
        with self.assertRaises(WeatherServiceError):
            OpenMeteoWeatherService().attach_weather_to_routes(routes)

    @patch('routing.services.weather_service.requests.Session.get')
    def test_outside_forecast_coverage_raises_clear_error(self, mock_get):
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        mock_get.return_value = _mock_resp(200, _mock_open_meteo_payload(start_utc, hours=6))
        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.8781, 'lng': -87.6298, 'eta_utc': '2026-12-30T14:00:00Z'},
                ]
            }
        ]
        with self.assertRaises(WeatherCoverageError):
            OpenMeteoWeatherService().attach_weather_to_routes(routes)


@override_settings(HERE_API_KEY='test-here-key')
class PlanEndpointPhase2IntegrationTests(APITestCase):
    def setUp(self):
        cache.clear()

    @patch('requests.Session.get')
    def test_post_api_plan_returns_checkpoints_etas_and_weather_or_422_on_coverage_gap(
        self, mock_session_get
    ):
        poly = flexpolyline.encode([(41.8781, -87.6298), (41.8781, -86.6298)])
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)

        def _route_mock(url, params=None, timeout=None):
            if 'geocode.search.hereapi.com' in url:
                q = (params or {}).get('q', '')
                if 'Chicago' in q:
                    return _mock_resp(200, {'items': [{'title': 'Origin', 'position': {'lat': 41.8781, 'lng': -87.6298}}]})
                return _mock_resp(200, {'items': [{'title': 'Dest', 'position': {'lat': 41.8781, 'lng': -86.6298}}]})
            if 'router.hereapi.com' in url:
                if 'via' in (params or {}) or 'avoid[features]' in (params or {}) or (params or {}).get('routingMode') == 'short':
                    return _mock_resp(200, {'routes': []})
                return _mock_resp(
                    200,
                    {
                        'routes': [
                            {
                                'id': 'r1',
                                'sections': [{'polyline': poly, 'summary': {'duration': 3600, 'length': 83000}}],
                            }
                        ]
                    },
                )
            if 'open-meteo.com' in url:
                coords_count = len((params or {}).get('latitude', '').split(','))
                if coords_count == 1:
                    return _mock_resp(
                        200,
                        _mock_open_meteo_payload(start_utc, wind_val=15.0, rain_val=0.1, showers_val=0.05),
                    )
                return _mock_resp(
                    200,
                    [
                        _mock_open_meteo_payload(start_utc, wind_val=15.0 + i, rain_val=0.1, showers_val=0.05)
                        for i in range(coords_count)
                    ],
                )
            raise AssertionError(f'Unexpected URL: {url}')

        mock_session_get.side_effect = _route_mock

        res = self.client.post(
            '/api/plan',
            {
                'origin': 'Chicago, IL',
                'destination': 'South Bend, IN',
                'departure': '2026-12-20T08:00:00-06:00',
                'load_weight': 20000,
                'spacing': 25,
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        checkpoints = res.data['routes'][0]['checkpoints']
        self.assertGreaterEqual(len(checkpoints), 3)
        self.assertEqual(checkpoints[0]['eta_utc'], '2026-12-20T14:00:00Z')
        self.assertEqual(checkpoints[0]['weather']['rainfall_in'], 0.15)
        self.assertEqual(res.data['meta']['weather']['provider'], 'Open-Meteo Forecast API')


class WeatherReliabilityAndScaleTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.services.weather_service.requests.Session.get')
    def test_115_checkpoints_batched_grouped_cached_and_builds_48h_forecast(self, mock_get):
        start_utc = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)

        def _batch_mock(url, params=None, timeout=None):
            coords_count = len((params or {}).get('latitude', '').split(','))
            # Verify tuple (connect, read) timeout and bounded forecast_days
            self.assertIsInstance(timeout, tuple)
            self.assertIn('forecast_days', params or {})
            if coords_count == 1:
                return _mock_resp(200, _mock_open_meteo_payload(start_utc, hours=72, wind_val=18.0))
            return _mock_resp(
                200,
                [_mock_open_meteo_payload(start_utc, hours=72, wind_val=18.0) for _ in range(coords_count)],
            )

        mock_get.side_effect = _batch_mock

        # 3 routes totaling 115 checkpoints (39 + 38 + 38) with some nearby overlapping points
        routes = []
        for r_idx, count in enumerate((39, 38, 38)):
            cps = []
            for i in range(count):
                cps.append(
                    {
                        'index': i,
                        'lat': 41.80 + (i * 0.05) + (r_idx * 0.01),
                        'lng': -87.60 + (i * 0.11) + (r_idx * 0.01),
                        'eta_utc': (start_utc + timedelta(hours=i % 12)).strftime('%Y-%m-%dT%H:%M:%SZ'),
                    }
                )
            routes.append({'checkpoints': cps})

        service = OpenMeteoWeatherService()
        meta_first = service.attach_weather_to_routes(routes)

        self.assertEqual(meta_first['total_checkpoints'], 115)
        self.assertEqual(meta_first['observations_returned'], 115)
        self.assertLess(meta_first['unique_locations'], 115)
        self.assertLessEqual(meta_first['api_requests_made'], 5)
        self.assertEqual(len(routes[0]['checkpoints'][0]['forecast_48h']), 49)

        # Second call reuses cache completely with 0 external HTTP calls
        calls_before = mock_get.call_count
        meta_second = service.attach_weather_to_routes(routes)
        self.assertEqual(meta_second['api_requests_made'], 0)
        self.assertEqual(meta_second['cache_hits'], meta_first['unique_locations'])
        self.assertEqual(mock_get.call_count, calls_before)

    @patch('routing.services.weather_service.time.sleep')
    @patch('routing.services.weather_service.requests.Session.get')
    def test_retries_transient_timeout_and_raises_after_max_retries(self, mock_get, mock_sleep):
        mock_get.side_effect = requests.Timeout('Read timed out')
        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': '2026-12-20T14:00:00Z'},
                ]
            }
        ]
        with self.assertRaises(UpstreamTimeoutError):
            OpenMeteoWeatherService().attach_weather_to_routes(routes)

        # 1 initial attempt + 2 retries = 3 calls total (never infinite)
        self.assertEqual(mock_get.call_count, 3)
        self.assertEqual(mock_sleep.call_count, 2)

    @patch('routing.services.weather_service.time.sleep')
    @patch('routing.services.weather_service.requests.Session.get')
    def test_recovers_after_transient_503_and_rejects_missing_observation(self, mock_get, mock_sleep):
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        payload = _mock_open_meteo_payload(start_utc, hours=12)
        # Inject None (missing weather observation) at index 0
        payload['hourly']['wind_speed_10m'][0] = None

        mock_get.side_effect = [
            _mock_resp(503, {'reason': 'Service temporarily unavailable'}),
            _mock_resp(200, payload),
        ]
        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': '2026-12-20T14:00:00Z'},
                ]
            }
        ]
        with self.assertRaises(WeatherCoverageError):
            OpenMeteoWeatherService().attach_weather_to_routes(routes)

        self.assertEqual(mock_get.call_count, 2)
        self.assertEqual(mock_sleep.call_count, 1)

    @patch('routing.services.weather_service.time.sleep')
    @patch('routing.services.weather_service.requests.Session.get')
    def test_429_respects_retry_after_sets_cooldown_and_does_not_loop(self, mock_get, mock_sleep):
        from routing.exceptions import UpstreamRateLimitError

        mock_get.return_value = _mock_resp(
            429,
            {'error': True, 'reason': 'Daily API request limit exceeded.'},
            headers={'Retry-After': '300'},
            text='Daily API request limit exceeded.',
        )
        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': '2026-12-20T14:00:00Z'},
                ]
            }
        ]
        svc = OpenMeteoWeatherService()
        with self.assertRaises(UpstreamRateLimitError):
            svc.attach_weather_to_routes(routes, allow_degraded=False)

        # Must stop immediately on long Retry-After without sleeping/retrying
        self.assertEqual(mock_get.call_count, 1)
        self.assertEqual(mock_sleep.call_count, 0)

        # Subsequent call during cooldown must not hit external API at all
        with self.assertRaises(UpstreamRateLimitError):
            svc.attach_weather_to_routes(routes, allow_degraded=False)
        self.assertEqual(mock_get.call_count, 1)

    @patch('routing.services.weather_service.requests.Session.get')
    def test_degraded_mode_uses_stale_cache_and_prevents_false_low_risk_on_missing(self, mock_get):
        from routing.services.risk_service import score_and_rank_routes
        from routing.services.weather_service import _cache_key, _coord_key

        start_utc = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        mock_get.return_value = _mock_resp(
            200,
            _mock_open_meteo_payload(start_utc, hours=48, wind_val=28.0),
        )

        # 1. Populate both fresh and stale cache
        route_cached = {
            'id': 'r1',
            'summary': {'duration_seconds': 3600, 'length_meters': 100000},
            'checkpoints': [
                {'index': 0, 'distance_miles': 0.0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': start_utc.strftime('%Y-%m-%dT%H:%M:%SZ')},
                {'index': 1, 'distance_miles': 25.0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': start_utc.strftime('%Y-%m-%dT%H:%M:%SZ')},
            ],
        }
        svc = OpenMeteoWeatherService()
        svc.attach_weather_to_routes([route_cached], allow_degraded=True)

        # Expire fresh key only; simulate 429 on refresh
        ck = _coord_key(41.88, -87.63)
        fd = svc._compute_forecast_days([route_cached])
        cache.delete(_cache_key(ck[0], ck[1], fd))
        mock_get.return_value = _mock_resp(
            429,
            {'error': True},
            headers={'Retry-After': '600'},
            text='Daily API request limit exceeded.',
        )

        meta_stale = svc.attach_weather_to_routes([route_cached], allow_degraded=True)
        self.assertEqual(meta_stale['status'], 'stale')
        self.assertEqual(meta_stale['stale_hits'], 1)
        self.assertTrue(route_cached['checkpoints'][0]['weather_stale'])
        self.assertIn('cached weather', meta_stale['warning'].lower())

        # 2. Uncached coordinate during 429 must stay None and withhold safe recommendation
        route_uncached = {
            'id': 'r2',
            'summary': {'duration_seconds': 3600, 'length_meters': 100000},
            'checkpoints': [
                {'index': 0, 'distance_miles': 0.0, 'lat': 35.0, 'lng': -100.0, 'eta_utc': start_utc.strftime('%Y-%m-%dT%H:%M:%SZ')},
                {'index': 1, 'distance_miles': 25.0, 'lat': 35.0, 'lng': -100.0, 'eta_utc': start_utc.strftime('%Y-%m-%dT%H:%M:%SZ')},
            ],
        }
        meta_unavail = svc.attach_weather_to_routes([route_uncached], allow_degraded=True)
        self.assertEqual(meta_unavail['status'], 'unavailable')
        self.assertIsNone(route_uncached['checkpoints'][0]['weather'])

        ranked, rec = score_and_rank_routes(
            [route_uncached],
            cargo_weight_lb=20000.0,
            allow_unavailable_weather=True,
            weather_meta=meta_unavail,
        )
        self.assertTrue(ranked[0]['weather_unavailable'])
        self.assertIsNone(ranked[0]['risk_summary'])
        self.assertIsNone(ranked[0]['checkpoints'][0]['risk'])
        self.assertIsNone(rec['recommended_route_id'])
        self.assertTrue(rec['weather_unavailable'])

    @patch('routing.services.weather_service.requests.Session.get')
    def test_deduplicates_concurrent_in_flight_batch_requests(self, mock_get):
        from concurrent.futures import ThreadPoolExecutor
        import time as _time

        start_utc = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)

        def _slow_resp(*args, **kwargs):
            _time.sleep(0.05)
            return _mock_resp(200, _mock_open_meteo_payload(start_utc, hours=12))

        mock_get.side_effect = _slow_resp
        svc = OpenMeteoWeatherService()
        coords = [(41.75, -87.75)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: svc._fetch_batch_once_deduped(coords, forecast_days=3), range(4)))

        self.assertEqual(len(results), 4)
        self.assertEqual(mock_get.call_count, 1)
