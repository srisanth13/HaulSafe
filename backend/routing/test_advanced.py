from unittest.mock import Mock, patch

import flexpolyline
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APITestCase

from routing.services.risk_service import score_and_rank_routes


def _mock_resp(status_code: int, data) -> Mock:
    resp = Mock()
    resp.status_code = status_code
    resp.json.return_value = data
    return resp


@override_settings(HERE_API_KEY='test-here-key')
class ReverseGeocodeAndWaypointsTests(APITestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.here_client.requests.Session.get')
    def test_reverse_geocode_success_and_validation(self, mock_get):
        bad = self.client.get('/api/reverse-geocode/', {'lat': 99.0, 'lng': -87.6})
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)

        mock_get.return_value = _mock_resp(
            200,
            {
                'items': [
                    {
                        'title': '100 N State St, Chicago, IL',
                        'position': {'lat': 41.8832, 'lng': -87.6278},
                        'resultType': 'houseNumber',
                        'address': {'label': '100 N State St, Chicago, IL 60602', 'city': 'Chicago', 'stateCode': 'IL'},
                    }
                ]
            },
        )
        res = self.client.get('/api/reverse-geocode/', {'lat': 41.8832, 'lng': -87.6278})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['found'])
        self.assertEqual(res.data['label'], '100 N State St, Chicago, IL')

    @patch('routing.here_client.requests.Session.get')
    def test_autosuggest_supports_single_char_and_partial_queries(self, mock_get):
        empty_q = self.client.get('/api/autosuggest/', {'q': ''})
        self.assertEqual(empty_q.status_code, status.HTTP_400_BAD_REQUEST)

        mock_get.return_value = _mock_resp(
            200,
            {
                'items': [
                    {
                        'id': 'here:cm:namedplace:chi',
                        'title': 'Chicago, IL, United States',
                        'position': {'lat': 41.8781, 'lng': -87.6298},
                        'resultType': 'locality',
                        'address': {
                            'label': 'Chicago, IL, United States',
                            'city': 'Chicago',
                            'stateCode': 'IL',
                            'countryName': 'United States',
                            'postalCode': '60601',
                        },
                    },
                    {
                        'id': 'here:chain:no-coords',
                        'title': 'Category without position',
                    },
                ]
            },
        )
        res = self.client.get('/api/autosuggest/', {'q': 'n'})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['count'], 1)
        self.assertEqual(res.data['results'][0]['title'], 'Chicago, IL, United States')
        self.assertEqual(res.data['results'][0]['address']['postal_code'], '60601')

    @patch('routing.views.OpenMeteoWeatherService.attach_weather_to_routes', return_value={'provider': 'Open-Meteo'})
    @patch('routing.views.score_and_rank_routes', side_effect=lambda routes, cargo_weight_lb=0.0, routing_preference='safest': (routes, {'recommended_route_id': routes[0]['id'], 'should_wait': False, 'warning': None}))
    @patch('routing.here_client.requests.Session.get')
    def test_waypoints_sent_as_stopover_via_and_cargo_units_converted_once(
        self, mock_get, _mock_risk, _mock_weather
    ):
        poly = flexpolyline.encode([(41.8781, -87.6298), (41.6, -85.5), (42.3314, -83.0458)])
        mock_get.return_value = _mock_resp(
            200,
            {
                'routes': [
                    {'id': 'r1', 'sections': [{'polyline': poly, 'summary': {'duration': 15000, 'length': 455000}}]}
                ]
            },
        )

        # 10 US short tons = 20,000 lb cargo + 35,000 lb empty = 55,000 lb (24,948 kg)
        res = self.client.post(
            '/api/plan/',
            {
                'origin': {'lat': 41.8781, 'lng': -87.6298},
                'destination': {'lat': 42.3314, 'lng': -83.0458},
                'waypoints': [{'lat': 41.6, 'lng': -85.5, 'label': 'South Bend Stop'}],
                'cargo_weight': 10,
                'cargo_weight_unit': 'short_tons',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['meta']['cargo_weight_lb'], 20000.0)
        self.assertEqual(res.data['meta']['total_weight_lb'], 55000.0)
        self.assertEqual(res.data['meta']['gross_weight_kg'], 24948)

        params = mock_get.call_args_list[0].kwargs['params']
        self.assertEqual(params['via'], ['41.6,-85.5!passThrough=false'])
        self.assertEqual(params['vehicle[grossWeight]'], 24948)

    def test_metric_tonnes_and_kg_conversion_bounds(self):
        # 35 metric tonnes (~77,161 lb) exceeds 65,000 lb max cargo
        res = self.client.post(
            '/api/plan/',
            {
                'origin': {'lat': 41.8781, 'lng': -87.6298},
                'destination': {'lat': 42.3314, 'lng': -83.0458},
                'cargo_weight': 35,
                'cargo_weight_unit': 'metric_tonnes',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)


@override_settings(HERE_API_KEY='test-here-key')
class PoiAndTrafficTests(APITestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.services.poi_service.requests.Session.post')
    def test_corridor_poi_search_and_caching_without_fabricated_prices(self, mock_post):
        mock_post.return_value = _mock_resp(
            200,
            {
                'elements': [
                    {
                        'type': 'node',
                        'id': 12345,
                        'lat': 41.89,
                        'lon': -87.55,
                        'tags': {
                            'name': 'Pilot Travel Center',
                            'highway': 'services',
                            'addr:city': 'Gary',
                            'addr:state': 'IN',
                        },
                    }
                ]
            },
        )

        payload = {
            'coordinates': [[-87.6, 41.88], [-87.4, 41.88]],
            'categories': ['truck_stops'],
        }
        res1 = self.client.post('/api/pois/', payload, format='json')
        self.assertEqual(res1.status_code, status.HTTP_200_OK)
        self.assertEqual(res1.data['count'], 1)
        poi = res1.data['pois'][0]
        self.assertEqual(poi['diesel_price'], 'Not available')
        self.assertEqual(poi['parking_availability'], 'Not available')
        self.assertGreater(poi['estimated_detour_miles'], 0)

        res2 = self.client.post('/api/pois/', payload, format='json')
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertGreater(res2.data['meta']['cache_hits'], 0)

    @patch('routing.services.traffic_service.requests.Session.get')
    def test_traffic_flow_and_incidents_parsing_and_caching(self, mock_get):
        mock_get.side_effect = [
            _mock_resp(
                200,
                {
                    'sourceUpdated': '2026-12-15T14:00:00Z',
                    'results': [
                        {
                            'location': {'shape': {'links': [{'points': [{'lat': 41.88, 'lng': -87.63}, {'lat': 41.89, 'lng': -87.62}]}]}},
                            'currentFlow': {'speed': 10.0, 'freeFlow': 25.0, 'jamFactor': 8.2},
                        }
                    ],
                },
            ),
            _mock_resp(
                200,
                {
                    'sourceUpdated': '2026-12-15T14:00:00Z',
                    'results': [
                        {
                            'location': {'shape': {'links': [{'points': [{'lat': 41.885, 'lng': -87.625}, {'lat': 41.886, 'lng': -87.624}]}]}},
                            'incidentDetails': {
                                'id': 'inc-99',
                                'type': 'construction',
                                'criticality': 'major',
                                'roadClosed': True,
                                'description': {'value': 'I-90 lane closure'},
                            },
                        }
                    ],
                },
            ),
        ]

        res1 = self.client.get('/api/traffic/', {'bbox': '-87.65,41.86,-87.60,41.90'})
        self.assertEqual(res1.status_code, status.HTTP_200_OK)
        self.assertEqual(res1.data['flow_segments'][0]['congestion_level'], 'heavy')
        self.assertEqual(res1.data['flow_segments'][0]['color'], '#ef4444')
        self.assertTrue(res1.data['incidents'][0]['road_closed'])
        self.assertFalse(res1.data['meta']['cache_hit'])

        res2 = self.client.get('/api/traffic/', {'bbox': '-87.65,41.86,-87.60,41.90'})
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertTrue(res2.data['meta']['cache_hit'])


class RoutingPreferenceRankingTests(TestCase):
    def _make_route(self, rid, duration_s, delay_s, wind_mph, highway_pct=80.0):
        return {
            'id': rid,
            'label': rid,
            'summary': {
                'duration_seconds': duration_s,
                'traffic_delay_seconds': delay_s,
                'highway_percentage': highway_pct,
                'length_meters': 160934,
            },
            'checkpoints': [
                {
                    'index': 0,
                    'distance_miles': 0.0,
                    'weather': {'wind_speed_mph': wind_mph, 'rainfall_in': 0.0, 'snowfall_in': 0.0},
                },
                {
                    'index': 1,
                    'distance_miles': 50.0,
                    'weather': {'wind_speed_mph': wind_mph, 'rainfall_in': 0.0, 'snowfall_in': 0.0},
                },
            ],
        }

    def test_avoid_city_congestion_and_safety_invariant(self):
        city_congested = self._make_route('city', duration_s=3600, delay_s=1500, wind_mph=10.0, highway_pct=40.0)
        highway_bypass = self._make_route('bypass', duration_s=3900, delay_s=120, wind_mph=10.0, highway_pct=95.0)
        no_travel_fast = self._make_route('storm', duration_s=3000, delay_s=0, wind_mph=60.0, highway_pct=99.0)

        ranked, rec = score_and_rank_routes(
            [city_congested, highway_bypass, no_travel_fast],
            cargo_weight_lb=20000.0,
            routing_preference='avoid_city_congestion',
        )
        # Bypass beats congested city route, and No Travel route is ranked last even though fastest
        self.assertEqual([r['id'] for r in ranked], ['bypass', 'city', 'storm'])
        self.assertEqual(rec['recommended_route_id'], 'bypass')
        self.assertIn('traffic delay', rec['explanation'])

    def test_multi_select_routing_preferences_and_serializer(self):
        from routing.serializers import RoutePlanRequestSerializer

        ser = RoutePlanRequestSerializer(
            data={
                'origin': 'Chicago, IL',
                'destination': 'Detroit, MI',
                'load_weight': 20000,
                'spacing': 25,
                'routing_preferences': ['safest', 'prefer_highways', 'avoid_city_congestion'],
            }
        )
        self.assertTrue(ser.is_valid(), ser.errors)
        self.assertEqual(
            ser.validated_data['routing_preferences'],
            ['safest', 'prefer_highways', 'avoid_city_congestion'],
        )
        self.assertEqual(ser.validated_data['routing_preference'], 'safest')

        city_congested = self._make_route('city', duration_s=3600, delay_s=1500, wind_mph=10.0, highway_pct=40.0)
        highway_bypass = self._make_route('bypass', duration_s=3900, delay_s=120, wind_mph=10.0, highway_pct=95.0)
        no_travel_fast = self._make_route('storm', duration_s=3000, delay_s=0, wind_mph=60.0, highway_pct=99.0)

        ranked, rec = score_and_rank_routes(
            [city_congested, highway_bypass, no_travel_fast],
            cargo_weight_lb=20000.0,
            routing_preference=['safest', 'prefer_highways', 'avoid_city_congestion'],
        )
        self.assertEqual([r['id'] for r in ranked], ['bypass', 'city', 'storm'])
        self.assertEqual(
            rec['routing_preferences'],
            ['safest', 'prefer_highways', 'avoid_city_congestion'],
        )
        self.assertIn('safest + prefer highways + avoid city congestion', rec['explanation'])


class NwsAlertsServiceTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.services.nws_service.requests.get')
    def test_fetches_caches_and_sorts_us_nws_alerts(self, mock_get):
        from routing.services.nws_service import NwsAlertsService

        mock_get.return_value = _mock_resp(
            200,
            {
                'features': [
                    {
                        'id': 'https://api.weather.gov/alerts/1',
                        'geometry': {'type': 'Point', 'coordinates': [-87.6, 41.88]},
                        'properties': {
                            'id': 'nws-1',
                            'event': 'High Wind Warning',
                            'severity': 'Severe',
                            'urgency': 'Immediate',
                            'certainty': 'Observed',
                            'headline': 'High Wind Warning until 6 PM CST',
                            'areaDesc': 'Cook, IL',
                            'effective': '2026-12-16T12:00:00-06:00',
                            'expires': '2026-12-16T18:00:00-06:00',
                        },
                    }
                ]
            },
        )

        routes = [{'checkpoints': [{'lat': 41.8781, 'lng': -87.6298}]}]
        svc = NwsAlertsService()
        res1 = svc.get_alerts_for_routes(routes)
        self.assertEqual(res1['status'], 'ok')
        self.assertEqual(len(res1['alerts']), 1)
        self.assertEqual(res1['alerts'][0]['event'], 'High Wind Warning')
        self.assertEqual(res1['api_requests_made'], 1)

        res2 = svc.get_alerts_for_routes(routes)
        self.assertEqual(res2['cache_hits'], 1)
        self.assertEqual(res2['api_requests_made'], 0)

    def test_outside_us_corridor_reports_outside_us(self):
        from routing.services.nws_service import NwsAlertsService

        routes = [{'checkpoints': [{'lat': 48.8566, 'lng': 2.3522}]}]
        res = NwsAlertsService().get_alerts_for_routes(routes)
        self.assertEqual(res['status'], 'outside_us')
        self.assertEqual(res['alerts'], [])
