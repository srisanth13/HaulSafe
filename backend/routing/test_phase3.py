from django.test import TestCase

from routing.exceptions import WeatherCoverageError
from routing.services.risk_service import (
    RiskLevel,
    score_and_rank_routes,
    score_checkpoint,
    score_load_restriction_risk,
    score_rain_risk,
    score_snow_risk,
    score_wind_risk,
)


def _cp(
    idx: int,
    dist_mi: float,
    *,
    wind: float = 10.0,
    rain: float = 0.0,
    snow: float = 0.0,
) -> dict:
    return {
        'index': idx,
        'distance_miles': dist_mi,
        'weather': {
            'wind_speed_mph': wind,
            'rain_in': rain,
            'showers_in': 0.0,
            'rainfall_in': rain,
            'snowfall_in': snow,
        },
    }


class RiskThresholdBoundaryTests(TestCase):
    def test_wind_thresholds_exact_and_adjacent_boundaries(self):
        cases = [
            (0.0, RiskLevel.LOW),
            (24.99, RiskLevel.LOW),
            (25.0, RiskLevel.MODERATE),
            (34.99, RiskLevel.MODERATE),
            (35.0, RiskLevel.HIGH),
            (44.99, RiskLevel.HIGH),
            (45.0, RiskLevel.SEVERE),
            (54.99, RiskLevel.SEVERE),
            (55.0, RiskLevel.NO_TRAVEL),
            (55.01, RiskLevel.NO_TRAVEL),
        ]
        for wind, expected in cases:
            with self.subTest(wind=wind):
                self.assertEqual(score_wind_risk(wind), expected)

    def test_rain_thresholds_exact_and_adjacent_boundaries(self):
        cases = [
            (0.0, RiskLevel.LOW),
            (0.099, RiskLevel.LOW),
            (0.10, RiskLevel.MODERATE),
            (0.249, RiskLevel.MODERATE),
            (0.25, RiskLevel.HIGH),
            (0.499, RiskLevel.HIGH),
            (0.50, RiskLevel.SEVERE),
            (1.00, RiskLevel.SEVERE),
            (1.001, RiskLevel.NO_TRAVEL),
        ]
        for rain, expected in cases:
            with self.subTest(rain=rain):
                self.assertEqual(score_rain_risk(rain), expected)

    def test_snow_thresholds_exact_and_adjacent_boundaries(self):
        cases = [
            (0.0, RiskLevel.LOW),
            (0.499, RiskLevel.LOW),
            (0.5, RiskLevel.MODERATE),
            (0.999, RiskLevel.MODERATE),
            (1.0, RiskLevel.HIGH),
            (1.999, RiskLevel.HIGH),
            (2.0, RiskLevel.SEVERE),
            (3.0, RiskLevel.SEVERE),
            (3.001, RiskLevel.NO_TRAVEL),
        ]
        for snow, expected in cases:
            with self.subTest(snow=snow):
                self.assertEqual(score_snow_risk(snow), expected)

    def test_load_restriction_boundaries_use_cargo_weight_not_gross(self):
        # Wind >= 55 mph: No Travel for any load (even 0 lb)
        self.assertEqual(score_load_restriction_risk(55.0, 0.0), RiskLevel.NO_TRAVEL)

        # Wind 45..54.99 + cargo > 30,000 lb -> No Travel
        self.assertEqual(score_load_restriction_risk(45.0, 30000.0), RiskLevel.LOW)
        self.assertEqual(score_load_restriction_risk(45.0, 30001.0), RiskLevel.NO_TRAVEL)
        self.assertEqual(score_load_restriction_risk(54.99, 30000.0), RiskLevel.LOW)
        self.assertEqual(score_load_restriction_risk(54.99, 30001.0), RiskLevel.NO_TRAVEL)

        # Wind 35..44.99 + cargo > 40,000 lb -> Severe
        self.assertEqual(score_load_restriction_risk(35.0, 40000.0), RiskLevel.LOW)
        self.assertEqual(score_load_restriction_risk(35.0, 40001.0), RiskLevel.SEVERE)
        self.assertEqual(score_load_restriction_risk(44.99, 40000.0), RiskLevel.LOW)
        self.assertEqual(score_load_restriction_risk(44.99, 40001.0), RiskLevel.SEVERE)

        # Cargo = 25,000 lb (gross = 60,000 lb) at 40 mph wind must remain High, not Severe
        cp = _cp(0, 0.0, wind=40.0, rain=0.0, snow=0.0)
        risk = score_checkpoint(cp, cargo_weight_lb=25000.0)
        self.assertEqual(risk['level'], RiskLevel.HIGH)

    def test_checkpoint_worst_of_all_factors_and_missing_weather_raises(self):
        # Rain High (0.30) + Snow Severe (2.5) + Wind Low (10) -> Severe
        cp = _cp(0, 0.0, wind=10.0, rain=0.30, snow=2.5)
        risk = score_checkpoint(cp, cargo_weight_lb=10000.0)
        self.assertEqual(risk['level'], RiskLevel.SEVERE)
        self.assertIn('snow', risk['driving_factors'])

        # Missing weather must raise WeatherCoverageError, never silently return Low
        with self.assertRaises(WeatherCoverageError):
            score_checkpoint({'index': 0, 'distance_miles': 0.0}, cargo_weight_lb=0.0)
        with self.assertRaises(WeatherCoverageError):
            score_checkpoint(
                {'index': 0, 'distance_miles': 0.0, 'weather': {'wind_speed_mph': None}},
                cargo_weight_lb=0.0,
            )


class SegmentScoringAndRankingTests(TestCase):
    def test_segment_uses_worse_endpoint_and_computes_weighted_average(self):
        # 2 segments of 25 miles each:
        # cp0: Low (0), cp1: High (2), cp2: Moderate (1)
        # seg0 (0->25): max(0, 2) = 2 (High, 25 mi)
        # seg1 (25->50): max(2, 1) = 2 (High, 25 mi)
        route = {
            'id': 'r1',
            'summary': {'duration_seconds': 3600},
            'checkpoints': [
                _cp(0, 0.0, wind=10.0),
                _cp(1, 25.0, wind=36.0),
                _cp(2, 50.0, wind=28.0),
            ],
        }
        ranked, rec = score_and_rank_routes([route], cargo_weight_lb=10000.0)
        summary = ranked[0]['risk_summary']
        self.assertEqual(summary['high_miles'], 50.0)
        self.assertEqual(summary['weighted_avg_risk'], 2.0)
        self.assertFalse(rec['should_wait'])
        self.assertEqual(rec['recommended_route_id'], 'r1')

    def test_route_ranking_order_and_tiebreakers(self):
        # r_no_travel: 20 mi No Travel -> worst
        r_no_travel = {
            'id': 'r_no_travel',
            'summary': {'duration_seconds': 1000},
            'checkpoints': [_cp(0, 0.0, wind=60.0), _cp(1, 20.0, wind=10.0)],
        }
        # r_severe: 0 NT, 20 mi Severe
        r_severe = {
            'id': 'r_severe',
            'summary': {'duration_seconds': 1200},
            'checkpoints': [_cp(0, 0.0, wind=46.0), _cp(1, 20.0, wind=10.0)],
        }
        # r_high_slow: 0 NT, 0 Sev, 20 mi High, duration 2000
        r_high_slow = {
            'id': 'r_high_slow',
            'summary': {'duration_seconds': 2000},
            'checkpoints': [_cp(0, 0.0, wind=36.0), _cp(1, 20.0, wind=10.0)],
        }
        # r_high_fast: 0 NT, 0 Sev, 20 mi High, duration 1500 -> beats r_high_slow on travel time
        r_high_fast = {
            'id': 'r_high_fast',
            'summary': {'duration_seconds': 1500},
            'checkpoints': [_cp(0, 0.0, wind=36.0), _cp(1, 20.0, wind=10.0)],
        }

        ranked, rec = score_and_rank_routes(
            [r_no_travel, r_severe, r_high_slow, r_high_fast],
            cargo_weight_lb=10000.0,
        )
        self.assertEqual(
            [r['id'] for r in ranked],
            ['r_high_fast', 'r_high_slow', 'r_severe', 'r_no_travel'],
        )
        self.assertEqual([r['rank'] for r in ranked], [1, 2, 3, 4])
        self.assertEqual(rec['recommended_route_id'], 'r_high_fast')
        self.assertFalse(rec['should_wait'])

    def test_all_routes_no_travel_recommends_none_and_warns_to_wait(self):
        r1 = {
            'id': 'r1',
            'summary': {'duration_seconds': 3600},
            'checkpoints': [_cp(0, 0.0, wind=56.0), _cp(1, 25.0, wind=10.0)],
        }
        r2 = {
            'id': 'r2',
            'summary': {'duration_seconds': 4000},
            'checkpoints': [_cp(0, 0.0, rain=1.1), _cp(1, 25.0, wind=10.0)],
        }
        ranked, rec = score_and_rank_routes([r1, r2], cargo_weight_lb=10000.0)
        self.assertEqual(len(ranked), 2)
        self.assertIsNone(rec['recommended_route_id'])
        self.assertTrue(rec['should_wait'])
        self.assertIn('wait', rec['warning'].lower())
