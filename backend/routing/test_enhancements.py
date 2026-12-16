from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import flexpolyline
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APITestCase

from routing.services.risk_service import (
    RiskLevel,
    score_visibility_risk,
    score_weather_observation,
    score_wind_gust_risk,
)
from routing.services.weather_service import OpenMeteoWeatherService


def _mock_resp(status_code: int, data) -> Mock:
    resp = Mock()
    resp.status_code = status_code
    resp.json.return_value = data
    return resp


class GustAndVisibilityRiskTests(TestCase):
    def test_wind_gust_and_visibility_thresholds(self):
        self.assertEqual(score_wind_gust_risk(34.9), RiskLevel.LOW)
        self.assertEqual(score_wind_gust_risk(35.0), RiskLevel.MODERATE)
        self.assertEqual(score_wind_gust_risk(45.0), RiskLevel.HIGH)
        self.assertEqual(score_wind_gust_risk(55.0), RiskLevel.SEVERE)
        self.assertEqual(score_wind_gust_risk(65.0), RiskLevel.NO_TRAVEL)

        self.assertEqual(score_visibility_risk(3.0), RiskLevel.LOW)
        self.assertEqual(score_visibility_risk(2.5), RiskLevel.MODERATE)
        self.assertEqual(score_visibility_risk(0.75), RiskLevel.HIGH)
        self.assertEqual(score_visibility_risk(0.3), RiskLevel.SEVERE)
        self.assertEqual(score_visibility_risk(0.2), RiskLevel.NO_TRAVEL)

        obs_risk = score_weather_observation(
            {
                'wind_speed_mph': 15.0,
                'wind_gusts_mph': 56.0,
                'rainfall_in': 0.0,
                'snowfall_in': 0.0,
                'visibility_miles': 0.4,
            },
            cargo_weight_lb=10000.0,
        )
        self.assertEqual(obs_risk['level'], RiskLevel.SEVERE)
        self.assertIn('wind_gusts', obs_risk['driving_factors'])
        self.assertIn('visibility', obs_risk['driving_factors'])


class Forecast48HourSliceTests(TestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.services.weather_service.requests.Session.get')
    def test_builds_48h_forecast_slice_and_marks_beyond_horizon_unavailable(self, mock_get):
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        hours = 36
        times = [(start_utc + timedelta(hours=h)).strftime('%Y-%m-%dT%H:%M') for h in range(hours)]
        mock_get.return_value = _mock_resp(
            200,
            {
                'hourly_units': {
                    'time': 'iso8601',
                    'wind_speed_10m': 'mp/h',
                    'wind_gusts_10m': 'mp/h',
                    'rain': 'inch',
                    'showers': 'inch',
                    'snowfall': 'inch',
                    'visibility': 'm',
                },
                'hourly': {
                    'time': times,
                    'wind_speed_10m': [12.0] * hours,
                    'wind_gusts_10m': [22.0] * hours,
                    'rain': [0.0] * hours,
                    'showers': [0.0] * hours,
                    'snowfall': [0.0] * hours,
                    'visibility': [16093.44] * hours,
                },
            },
        )

        routes = [
            {
                'checkpoints': [
                    {'index': 0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': '2026-12-20T14:00:00Z'},
                ]
            }
        ]
        OpenMeteoWeatherService().attach_weather_to_routes(routes)
        cp = routes[0]['checkpoints'][0]
        self.assertEqual(len(cp['forecast_48h']), 49)
        self.assertTrue(cp['forecast_48h'][0]['available'])
        self.assertEqual(cp['forecast_48h'][0]['visibility_miles'], 10.0)
        self.assertEqual(cp['forecast_48h'][0]['wind_gusts_mph'], 22.0)
        # Hour 48 is beyond the 36-hour mocked horizon -> must be marked unavailable
        self.assertFalse(cp['forecast_48h'][48]['available'])

    @patch('routing.services.weather_service.requests.Session.get')
    def test_converts_open_meteo_feet_visibility_to_miles_and_rejects_unknown_unit(self, mock_get):
        start_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        times = [(start_utc + timedelta(hours=h)).strftime('%Y-%m-%dT%H:%M') for h in range(4)]
        mock_get.return_value = _mock_resp(
            200,
            {
                'hourly_units': {
                    'time': 'iso8601',
                    'wind_speed_10m': 'mp/h',
                    'wind_gusts_10m': 'mp/h',
                    'rain': 'inch',
                    'showers': 'inch',
                    'snowfall': 'inch',
                    'visibility': 'ft',
                },
                'hourly': {
                    'time': times,
                    'wind_speed_10m': [12.0] * 4,
                    'wind_gusts_10m': [20.0] * 4,
                    'rain': [0.0] * 4,
                    'showers': [0.0] * 4,
                    'snowfall': [0.0] * 4,
                    'visibility': [5280.0] * 4,
                },
            },
        )
        routes = [
            {'checkpoints': [{'index': 0, 'lat': 41.88, 'lng': -87.63, 'eta_utc': '2026-12-20T14:00:00Z'}]}
        ]
        OpenMeteoWeatherService().attach_weather_to_routes(routes)
        self.assertEqual(routes[0]['checkpoints'][0]['weather']['visibility_miles'], 1.0)

        cache.clear()
        mock_get.return_value = _mock_resp(
            200,
            {
                'hourly_units': {
                    'time': 'iso8601',
                    'wind_speed_10m': 'mp/h',
                    'rain': 'inch',
                    'showers': 'inch',
                    'snowfall': 'inch',
                    'visibility': 'km',
                },
                'hourly': {
                    'time': times,
                    'wind_speed_10m': [12.0] * 4,
                    'rain': [0.0] * 4,
                    'showers': [0.0] * 4,
                    'snowfall': [0.0] * 4,
                    'visibility': [10.0] * 4,
                },
            },
        )
        from routing.exceptions import WeatherServiceError
        with self.assertRaises(WeatherServiceError):
            OpenMeteoWeatherService().attach_weather_to_routes(routes)


@override_settings(HERE_API_KEY='test-here-key')
class TruckSpecsAndAvoidancesTests(APITestCase):
    def setUp(self):
        cache.clear()

    @patch('routing.views.OpenMeteoWeatherService.attach_weather_to_routes', return_value={'provider': 'Open-Meteo'})
    @patch('routing.views.score_and_rank_routes', side_effect=lambda routes, cargo_weight_lb=0.0, routing_preference='safest': (routes, {'recommended_route_id': routes[0]['id'], 'should_wait': False, 'warning': None}))
    @patch('routing.here_client.requests.Session.get')
    def test_sends_box_truck_dimensions_empty_weight_and_avoidances_to_here(
        self, mock_get, _mock_risk, _mock_weather
    ):
        poly = flexpolyline.encode([(41.8781, -87.6298), (42.3314, -83.0458)])
        mock_get.side_effect = [
            _mock_resp(
                200,
                {
                    'routes': [
                        {
                            'id': 'r1',
                            'notices': [{'code': 'unavoidableFerry', 'title': 'Ferry could not be avoided', 'severity': 'info'}],
                            'sections': [{'polyline': poly, 'summary': {'duration': 15000, 'length': 455000}}],
                        }
                    ]
                },
            ),
            _mock_resp(200, {'routes': []}),
            _mock_resp(200, {'routes': []}),
            _mock_resp(200, {'routes': []}),
        ]

        res = self.client.post(
            '/api/plan/',
            {
                'origin': {'lat': 41.8781, 'lng': -87.6298},
                'destination': {'lat': 42.3314, 'lng': -83.0458},
                'load_weight': 10000,
                'truck': {
                    'preset': 'box_truck',
                    'empty_weight_lb': 14000,
                    'height_m': 3.66,
                    'width_m': 2.44,
                    'length_m': 7.9,
                    'axle_count': 2,
                },
                'avoid_tolls': True,
                'avoid_highways': True,
                'avoid_ferries': True,
            },
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['meta']['empty_truck_weight_lb'], 14000.0)
        self.assertEqual(res.data['meta']['total_weight_lb'], 24000.0)
        # 24,000 lb * 0.45359237 = 10,886 kg
        self.assertEqual(res.data['meta']['gross_weight_kg'], 10886)
        self.assertEqual(
            res.data['routes'][0]['avoidance_warnings'],
            ['Ferry could not be avoided'],
        )

        primary_params = mock_get.call_args_list[0].kwargs['params']
        self.assertEqual(primary_params['vehicle[grossWeight]'], 10886)
        self.assertEqual(primary_params['vehicle[height]'], 366)
        self.assertEqual(primary_params['vehicle[width]'], 244)
        self.assertEqual(primary_params['vehicle[length]'], 790)
        self.assertEqual(primary_params['vehicle[axleCount]'], 2)
        self.assertEqual(primary_params['avoid[features]'], 'tollRoad,controlledAccessHighway,ferry')

        # Via-point fallback must preserve all avoidances and vehicle dimensions
        via_params = mock_get.call_args_list[1].kwargs['params']
        self.assertEqual(via_params['avoid[features]'], 'tollRoad,controlledAccessHighway,ferry')
        self.assertEqual(via_params['vehicle[height]'], 366)
