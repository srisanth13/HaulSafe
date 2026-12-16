from unittest.mock import Mock, patch

import flexpolyline
import requests
from django.test import override_settings
from django.urls import resolve, reverse
from rest_framework import status
from rest_framework.test import APITestCase

from routing.exceptions import PolylineDecodeError
from routing.polyline import decode_here_polyline, merge_section_polylines
from routing.views import TruckRoutePlanView


def _encode(coords_lat_lng: list[tuple[float, float]]) -> str:
    return flexpolyline.encode(coords_lat_lng)


def _mock_response(status_code: int, json_data: dict) -> Mock:
    resp = Mock()
    resp.status_code = status_code
    resp.json.return_value = json_data
    return resp


class PolylineDecodingTests(APITestCase):
    def test_decodes_official_here_vector_to_geojson_lng_lat(self):
        decoded = decode_here_polyline('BFoz5xJ67i1B1B7PzIhaxL7Y')
        self.assertEqual(len(decoded), 4)
        self.assertAlmostEqual(decoded[0][0], 8.69821, places=5)
        self.assertAlmostEqual(decoded[0][1], 50.10228, places=5)

    def test_merge_section_polylines_deduplicates_junction(self):
        p1 = _encode([(41.8781, -87.6298), (41.8810, -87.6500)])
        p2 = _encode([(41.8810, -87.6500), (41.9000, -87.7000)])
        merged = merge_section_polylines([p1, p2])
        self.assertEqual(merged['point_count'], 3)
        self.assertEqual(len(merged['bbox']), 4)

    def test_invalid_or_empty_polyline_raises(self):
        with self.assertRaises(PolylineDecodeError):
            decode_here_polyline('')
        with self.assertRaises(PolylineDecodeError):
            decode_here_polyline('not-a-valid-polyline!!!')


class HealthAndValidationTests(APITestCase):
    @override_settings(HERE_API_KEY='')
    def test_health_reports_unconfigured_without_leaking_key(self):
        res = self.client.get(reverse('health-check'))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['status'], 'ok')
        self.assertFalse(res.data['here_api_configured'])
        self.assertNotIn('HERE_API_KEY', str(res.data))

    @override_settings(HERE_API_KEY='test-key-value')
    def test_health_reports_configured(self):
        res = self.client.get(reverse('health-check'))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['here_api_configured'])

    @override_settings(HERE_API_KEY='')
    def test_missing_api_key_returns_503(self):
        res = self.client.get(reverse('geocode'), {'q': 'Chicago, IL'})
        self.assertEqual(res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertEqual(res.data['error']['code'], 'missing_api_key')

    @override_settings(HERE_API_KEY='test-key')
    def test_geocode_validation_errors(self):
        res = self.client.get(reverse('geocode'), {'q': 'a'})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.data['error']['code'], 'validation_error')

    @override_settings(HERE_API_KEY='test-key')
    def test_route_validation_rejects_bad_coords_cargo_spacing_and_max_routes(self):
        bad_payload = {
            'origin': {'lat': 41.88},  # missing lng
            'destination': {'lat': 95.0, 'lng': -87.6},  # lat > 90
            'cargo_weight_lb': 80000,  # exceeds max 65000 lb
            'checkpoint_spacing_miles': 15,  # only 10, 25, 50 allowed
            'max_routes': 5,  # exceeds max 3
        }
        res = self.client.post(reverse('truck-routes'), bad_payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.data['error']['code'], 'validation_error')
        self.assertIn('cargo_weight_lb', res.data['error']['details'])
        self.assertIn('checkpoint_spacing_miles', res.data['error']['details'])

    @override_settings(HERE_API_KEY='test-key')
    def test_route_validation_rejects_same_coordinates(self):
        payload = {
            'origin': {'lat': 41.8781, 'lng': -87.6298},
            'destination': {'lat': 41.8782, 'lng': -87.6298},
        }
        res = self.client.post(reverse('truck-routes'), payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)


@override_settings(HERE_API_KEY='test-here-key')
@patch(
    'routing.views.score_and_rank_routes',
    side_effect=lambda routes, cargo_weight_lb=0.0, routing_preference='safest': (
        routes,
        {'recommended_route_id': routes[0]['id'] if routes else None, 'should_wait': False, 'warning': None},
    ),
)
@patch(
    'routing.views.OpenMeteoWeatherService.attach_weather_to_routes',
    return_value={'provider': 'Open-Meteo Forecast API', 'cache_hits': 0, 'cache_misses': 0},
)
class HereRoutingAndFallbackTests(APITestCase):
    @patch('routing.here_client.requests.Session.get')
    def test_geocode_and_three_routes_with_weight_departure_and_spacing(
        self, mock_get, _mock_weather, _mock_risk
    ):
        poly1 = _encode([(41.8781, -87.6298), (41.6500, -83.5379), (42.3314, -83.0458)])
        poly2 = _encode([(41.8781, -87.6298), (42.2808, -83.7430), (42.3314, -83.0458)])
        poly3 = _encode([(41.8781, -87.6298), (41.5868, -85.8340), (42.3314, -83.0458)])

        mock_get.side_effect = [
            _mock_response(
                200,
                {
                    'items': [
                        {
                            'id': 'here:cm:namedplace:1',
                            'title': 'Chicago, IL, United States',
                            'position': {'lat': 41.8781, 'lng': -87.6298},
                            'resultType': 'locality',
                            'address': {'label': 'Chicago, IL, USA', 'city': 'Chicago'},
                        }
                    ]
                },
            ),
            _mock_response(
                200,
                {
                    'items': [
                        {
                            'id': 'here:cm:namedplace:2',
                            'title': 'Detroit, MI, United States',
                            'position': {'lat': 42.3314, 'lng': -83.0458},
                            'resultType': 'locality',
                            'address': {'label': 'Detroit, MI, USA', 'city': 'Detroit'},
                        }
                    ]
                },
            ),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r1',
                            'routeLabels': [{'type': 'fastest', 'value': 'I-94 E'}],
                            'sections': [
                                {'polyline': poly1, 'summary': {'duration': 15000, 'baseDuration': 14400, 'length': 455000}}
                            ],
                        },
                        {
                            'id': 'r2',
                            'sections': [
                                {'polyline': poly2, 'summary': {'duration': 16200, 'baseDuration': 15900, 'length': 470000}}
                            ],
                        },
                        {
                            'id': 'r3',
                            'sections': [
                                {'polyline': poly3, 'summary': {'duration': 17100, 'baseDuration': 16800, 'length': 488000}}
                            ],
                        },
                    ]
                },
            ),
        ]

        res = self.client.post(
            reverse('truck-routes'),
            {
                'origin': {'query': 'Chicago, IL'},
                'destination': 'Detroit, MI',
                'cargo_weight_lb': 25000,
                'departure_time': '2026-12-15T14:30:00Z',
                'checkpoint_spacing_miles': 50,
            },
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res.data['routes']), 3)
        self.assertFalse(res.data['meta']['fallback_used'])
        self.assertEqual(res.data['meta']['empty_truck_weight_lb'], 35000)
        self.assertEqual(res.data['meta']['cargo_weight_lb'], 25000.0)
        self.assertEqual(res.data['meta']['total_weight_lb'], 60000.0)
        # 60,000 lb * 0.45359237 = 27,216 kg
        self.assertEqual(res.data['meta']['gross_weight_kg'], 27216)
        self.assertEqual(res.data['meta']['checkpoint_spacing_miles'], 50)
        self.assertEqual(res.data['routes'][0]['geometry']['type'], 'LineString')
        self.assertEqual(res.data['routes'][0]['geometry']['coordinates'][0], [-87.6298, 41.8781])

        routing_call_params = mock_get.call_args_list[2].kwargs['params']
        self.assertEqual(routing_call_params['transportMode'], 'truck')
        self.assertEqual(routing_call_params['alternatives'], 2)
        self.assertEqual(routing_call_params['vehicle[grossWeight]'], 27216)
        self.assertIn('2026-12-15T14:30:00', routing_call_params['departureTime'])

    @patch('routing.here_client.requests.Session.get')
    def test_via_point_alternative_fallback_triggers_when_primary_returns_one_route(
        self, mock_get, _mock_weather, _mock_risk
    ):
        poly_primary = _encode([(41.8781, -87.6298), (41.6500, -83.5379), (42.3314, -83.0458)])
        poly_via_left = _encode([(41.8781, -87.6298), (42.2000, -85.0000), (42.3314, -83.0458)])
        poly_via_right = _encode([(41.8781, -87.6298), (41.4000, -85.0000), (42.3314, -83.0458)])

        mock_get.side_effect = [
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r1',
                            'sections': [
                                {'polyline': poly_primary, 'summary': {'duration': 15000, 'length': 455000}}
                            ],
                        }
                    ]
                },
            ),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r-via-left',
                            'sections': [
                                {'polyline': poly_via_left, 'summary': {'duration': 16200, 'length': 462000}}
                            ],
                        }
                    ]
                },
            ),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r-via-right',
                            'sections': [
                                {'polyline': poly_via_right, 'summary': {'duration': 17000, 'length': 468000}}
                            ],
                        }
                    ]
                },
            ),
        ]

        res = self.client.post(
            reverse('truck-routes'),
            {
                'origin': {'lat': 41.8781, 'lng': -87.6298},
                'destination': {'lat': 42.3314, 'lng': -83.0458},
                'cargo_weight_lb': 15000,
                'checkpoint_spacing_miles': 25,
            },
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res.data['routes']), 3)
        self.assertTrue(res.data['meta']['fallback_used'])
        self.assertEqual(
            res.data['meta']['fallback_strategies'],
            ['via_point_left', 'via_point_right'],
        )
        self.assertEqual(res.data['routes'][1]['source'], 'fallback_via_point')
        via_param_1 = mock_get.call_args_list[1].kwargs['params']['via']
        self.assertTrue(via_param_1.endswith('!passThrough=true'))

    @patch('routing.here_client.requests.Session.get')
    def test_alternatives_error_falls_back_to_single_route_and_via_point(
        self, mock_get, _mock_weather, _mock_risk
    ):
        poly_primary = _encode([(41.8781, -87.6298), (42.3314, -83.0458)])
        poly_via_left = _encode([(41.8781, -87.6298), (42.2000, -85.0000), (42.3314, -83.0458)])
        poly_via_right = _encode([(41.8781, -87.6298), (41.4000, -85.0000), (42.3314, -83.0458)])

        mock_get.side_effect = [
            _mock_response(400, {'title': 'Alternatives not supported for options'}),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r1',
                            'sections': [
                                {'polyline': poly_primary, 'summary': {'duration': 15000, 'length': 455000}}
                            ],
                        }
                    ]
                },
            ),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r-via-left',
                            'sections': [
                                {'polyline': poly_via_left, 'summary': {'duration': 16200, 'length': 462000}}
                            ],
                        }
                    ]
                },
            ),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r-via-right',
                            'sections': [
                                {'polyline': poly_via_right, 'summary': {'duration': 16800, 'length': 469000}}
                            ],
                        }
                    ]
                },
            ),
        ]

        res = self.client.post(
            reverse('truck-routes'),
            {
                'origin': {'lat': 41.8781, 'lng': -87.6298},
                'destination': {'lat': 42.3314, 'lng': -83.0458},
            },
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['meta']['fallback_used'])
        self.assertIn('retry_without_alternatives', res.data['meta']['fallback_strategies'])
        self.assertEqual(len(res.data['routes']), 3)

    @patch('routing.here_client.requests.Session.get')
    def test_exact_api_plan_contract_preserves_timezone_and_weight_breakdown(
        self, mock_get, _mock_weather, _mock_risk
    ):
        poly1 = _encode([(41.8781, -87.6298), (41.2565, -95.9345), (39.7392, -104.9903)])
        mock_get.side_effect = [
            _mock_response(
                200,
                {'items': [{'title': 'Chicago, IL', 'position': {'lat': 41.8781, 'lng': -87.6298}}]},
            ),
            _mock_response(
                200,
                {'items': [{'title': 'Denver, CO', 'position': {'lat': 39.7392, 'lng': -104.9903}}]},
            ),
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r1',
                            'sections': [
                                {'polyline': poly1, 'summary': {'duration': 52000, 'length': 1615000}}
                            ],
                        }
                    ]
                },
            ),
            # Fallback calls return near-duplicate of poly1 -> rejected cleanly, leaving 1 route
            _mock_response(
                200,
                {
                    'routes': [
                        {
                            'id': 'r-dup-near',
                            'sections': [
                                {
                                    'polyline': _encode(
                                        [(41.8781, -87.6298), (41.2570, -95.9350), (39.7392, -104.9903)]
                                    ),
                                    'summary': {'duration': 52050, 'length': 1615200},
                                }
                            ],
                        }
                    ]
                },
            ),
            _mock_response(200, {'routes': []}),
            _mock_response(200, {'routes': []}),
            _mock_response(200, {'routes': []}),
        ]

        res = self.client.post(
            '/api/plan',
            {
                'origin': 'Chicago, IL',
                'destination': 'Denver, CO',
                'departure': '2026-12-20T08:00:00-06:00',
                'load_weight': 20000,
                'spacing': 25,
            },
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        # Fewer than 3 routes returned cleanly when alternatives are unavailable/near-duplicates
        self.assertEqual(len(res.data['routes']), 1)
        self.assertEqual(res.data['meta']['route_count'], 1)
        self.assertEqual(res.data['meta']['empty_truck_weight_lb'], 35000)
        self.assertEqual(res.data['meta']['cargo_weight_lb'], 20000.0)
        self.assertEqual(res.data['meta']['total_weight_lb'], 55000.0)
        # 55,000 lb * 0.45359237 = 24,948 kg
        self.assertEqual(res.data['meta']['gross_weight_kg'], 24948)
        self.assertEqual(res.data['meta']['checkpoint_spacing_miles'], 25)
        self.assertEqual(res.data['meta']['departure_time'], '2026-12-20T08:00:00-06:00')

        routing_params = mock_get.call_args_list[2].kwargs['params']
        self.assertEqual(routing_params['departureTime'], '2026-12-20T08:00:00-06:00')
        self.assertEqual(routing_params['vehicle[grossWeight]'], 24948)
        self.assertEqual(routing_params['return'], 'polyline,summary,routeLabels,actions,instructions')
        self.assertNotIn('notices', routing_params['return'])

        # Verify via-point fallback preserved truck mode, vehicle weight, and departureTime
        via_params = mock_get.call_args_list[3].kwargs['params']
        self.assertEqual(via_params['transportMode'], 'truck')
        self.assertEqual(via_params['vehicle[grossWeight]'], 24948)
        self.assertEqual(via_params['departureTime'], '2026-12-20T08:00:00-06:00')
        self.assertNotIn('notices', via_params['return'])
        self.assertTrue(via_params['via'].endswith('!passThrough=true'))

    @patch('routing.here_client.requests.Session.get')
    def test_all_plan_and_routes_aliases_resolve_and_accept_post_and_options(
        self, mock_get, _mock_weather, _mock_risk
    ):
        for path in ('/api/plan/', '/api/plan', '/api/routes/', '/api/routes'):
            match = resolve(path)
            self.assertEqual(match.func.view_class, TruckRoutePlanView)

            opt_res = self.client.options(path)
            self.assertEqual(opt_res.status_code, status.HTTP_200_OK)

        poly = _encode([(41.8781, -87.6298), (42.3314, -83.0458)])
        payload = {
            'origin': 'Chicago, IL',
            'destination': 'Detroit, MI',
            'departure': '2026-12-20T08:00:00-06:00',
            'load_weight': 20000,
            'spacing': 25,
        }

        for path in ('/api/plan/', '/api/plan', '/api/routes/', '/api/routes'):
            mock_get.side_effect = [
                _mock_response(200, {'items': [{'title': 'Chicago, IL', 'position': {'lat': 41.8781, 'lng': -87.6298}}]}),
                _mock_response(200, {'items': [{'title': 'Detroit, MI', 'position': {'lat': 42.3314, 'lng': -83.0458}}]}),
                _mock_response(200, {'routes': [{'id': 'r1', 'sections': [{'polyline': poly, 'summary': {'duration': 15000, 'length': 455000}}]}]}),
                _mock_response(200, {'routes': []}),
                _mock_response(200, {'routes': []}),
                _mock_response(200, {'routes': []}),
                _mock_response(200, {'routes': []}),
            ]
            res = self.client.post(path, payload, format='json')
            self.assertEqual(res.status_code, status.HTTP_200_OK, msg=f'Failed on {path}')
            self.assertEqual(res.data['meta']['total_weight_lb'], 55000.0)

    @patch('routing.here_client.requests.Session.get')
    def test_every_here_routing_request_path_excludes_notices_from_return(
        self, mock_get, _mock_weather, _mock_risk
    ):
        poly_1 = _encode([(41.8781, -87.6298), (42.3314, -83.0458)])
        poly_2 = _encode([(41.8781, -87.6298), (42.2500, -85.0000), (42.3314, -83.0458)])
        poly_3 = _encode([(41.8781, -87.6298), (41.3500, -85.0000), (42.3314, -83.0458)])

        # Exercise: primary (400 error) -> retry_without_alternatives -> via_left (empty) -> via_right -> avoid_tolls -> short
        mock_get.side_effect = [
            _mock_response(400, {'title': 'Alternatives failed'}),
            _mock_response(200, {'routes': [{'id': 'r1', 'sections': [{'polyline': poly_1, 'summary': {'duration': 15000, 'length': 455000}}]}]}),
            _mock_response(200, {'routes': []}),
            _mock_response(200, {'routes': [{'id': 'r2', 'sections': [{'polyline': poly_2, 'summary': {'duration': 16000, 'length': 460000}}]}]}),
            _mock_response(200, {'routes': []}),
            _mock_response(200, {'routes': [{'id': 'r3', 'sections': [{'polyline': poly_3, 'summary': {'duration': 17000, 'length': 449000}}]}]}),
        ]

        res = self.client.post(
            '/api/plan/',
            {
                'origin': {'lat': 41.8781, 'lng': -87.6298},
                'destination': {'lat': 42.3314, 'lng': -83.0458},
                'departure': '2026-12-20T08:00:00-06:00',
                'load_weight': 20000,
                'spacing': 25,
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res.data['routes']), 3)
        self.assertEqual(mock_get.call_count, 6)

        for call in mock_get.call_args_list:
            params = call.kwargs['params']
            self.assertEqual(params['return'], 'polyline,summary,routeLabels,actions,instructions')
            self.assertNotIn('notices', params['return'])

    @patch('routing.here_client.requests.Session.get')
    def test_upstream_timeout_returns_504(self, mock_get, _mock_weather, _mock_risk):
        mock_get.side_effect = requests.Timeout('Read timed out')
        res = self.client.get(reverse('geocode'), {'q': 'Chicago, IL'})
        self.assertEqual(res.status_code, status.HTTP_504_GATEWAY_TIMEOUT)
        self.assertEqual(res.data['error']['code'], 'here_timeout')
