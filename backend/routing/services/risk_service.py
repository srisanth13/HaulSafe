from enum import IntEnum
from typing import Any

from routing.exceptions import WeatherCoverageError


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4


RISK_LABELS: dict[int, str] = {
    RiskLevel.LOW: 'Low',
    RiskLevel.MODERATE: 'Moderate',
    RiskLevel.HIGH: 'High',
    RiskLevel.SEVERE: 'Severe',
    RiskLevel.NO_TRAVEL: 'No Travel',
}


def score_wind_risk(wind_mph: float) -> RiskLevel:
    if wind_mph < 25.0:
        return RiskLevel.LOW
    if wind_mph < 35.0:
        return RiskLevel.MODERATE
    if wind_mph < 45.0:
        return RiskLevel.HIGH
    if wind_mph < 55.0:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def score_wind_gust_risk(gust_mph: float) -> RiskLevel:
    if gust_mph < 35.0:
        return RiskLevel.LOW
    if gust_mph < 45.0:
        return RiskLevel.MODERATE
    if gust_mph < 55.0:
        return RiskLevel.HIGH
    if gust_mph < 65.0:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def score_rain_risk(rainfall_in_hr: float) -> RiskLevel:
    if rainfall_in_hr < 0.10:
        return RiskLevel.LOW
    if rainfall_in_hr < 0.25:
        return RiskLevel.MODERATE
    if rainfall_in_hr < 0.50:
        return RiskLevel.HIGH
    if rainfall_in_hr <= 1.00:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def score_snow_risk(snowfall_in_hr: float) -> RiskLevel:
    if snowfall_in_hr < 0.5:
        return RiskLevel.LOW
    if snowfall_in_hr < 1.0:
        return RiskLevel.MODERATE
    if snowfall_in_hr < 2.0:
        return RiskLevel.HIGH
    if snowfall_in_hr <= 3.0:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def score_visibility_risk(visibility_miles: float) -> RiskLevel:
    if visibility_miles >= 3.0:
        return RiskLevel.LOW
    if visibility_miles >= 1.0:
        return RiskLevel.MODERATE
    if visibility_miles >= 0.5:
        return RiskLevel.HIGH
    if visibility_miles >= 0.25:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def score_load_restriction_risk(wind_mph: float, cargo_weight_lb: float) -> RiskLevel:
    """
    Evaluate cargo-load-dependent wind restrictions using cargo load weight (lb),
    never gross vehicle weight.
    """
    if wind_mph >= 55.0:
        return RiskLevel.NO_TRAVEL
    if 45.0 <= wind_mph < 55.0 and cargo_weight_lb > 30000.0:
        return RiskLevel.NO_TRAVEL
    if 35.0 <= wind_mph < 45.0 and cargo_weight_lb > 40000.0:
        return RiskLevel.SEVERE
    return RiskLevel.LOW


def score_weather_observation(weather: dict[str, Any], cargo_weight_lb: float) -> dict[str, Any]:
    """Score a weather observation dict using worst-case wind, gust, rain, snow, visibility, and load rules."""
    wind_mph = weather.get('wind_speed_mph')
    rainfall_in = weather.get('rainfall_in')
    snowfall_in = weather.get('snowfall_in')

    if wind_mph is None or rainfall_in is None or snowfall_in is None:
        raise WeatherCoverageError('Incomplete weather metrics; cannot score risk.')

    wind_val = float(wind_mph)
    rain_val = float(rainfall_in)
    snow_val = float(snowfall_in)
    cargo_val = float(cargo_weight_lb)

    wind_level = score_wind_risk(wind_val)
    rain_level = score_rain_risk(rain_val)
    snow_level = score_snow_risk(snow_val)
    load_level = score_load_restriction_risk(wind_val, cargo_val)

    gust_val = weather.get('wind_gusts_mph')
    gust_level = score_wind_gust_risk(float(gust_val)) if gust_val is not None else RiskLevel.LOW

    vis_val = weather.get('visibility_miles')
    vis_level = score_visibility_risk(float(vis_val)) if vis_val is not None else RiskLevel.LOW

    worst_level = max(wind_level, gust_level, rain_level, snow_level, vis_level, load_level)
    factors: list[str] = []
    if wind_level == worst_level and worst_level > RiskLevel.LOW:
        factors.append('wind')
    if gust_level == worst_level and worst_level > RiskLevel.LOW:
        factors.append('wind_gusts')
    if rain_level == worst_level and worst_level > RiskLevel.LOW:
        factors.append('rain')
    if snow_level == worst_level and worst_level > RiskLevel.LOW:
        factors.append('snow')
    if vis_level == worst_level and worst_level > RiskLevel.LOW:
        factors.append('visibility')
    if load_level == worst_level and worst_level > RiskLevel.LOW:
        factors.append('load_restriction')

    return {
        'level': int(worst_level),
        'label': RISK_LABELS[worst_level],
        'components': {
            'wind': int(wind_level),
            'wind_gusts': int(gust_level),
            'rain': int(rain_level),
            'snow': int(snow_level),
            'visibility': int(vis_level),
            'load_restriction': int(load_level),
        },
        'driving_factors': factors,
    }


def score_checkpoint(checkpoint: dict[str, Any], cargo_weight_lb: float) -> dict[str, Any]:
    """Score a single checkpoint using worst-case weather and load rules."""
    weather = checkpoint.get('weather')
    if not isinstance(weather, dict):
        raise WeatherCoverageError(
            f'Missing weather data for checkpoint {checkpoint.get("index")}; cannot score risk.'
        )

    try:
        return score_weather_observation(weather, cargo_weight_lb)
    except WeatherCoverageError as exc:
        raise WeatherCoverageError(
            f'Incomplete weather metrics for checkpoint {checkpoint.get("index")}; cannot score risk.'
        ) from exc


def _normalize_preferences(
    routing_preference: str | list[str] = 'safest',
    routing_preferences: list[str] | None = None,
) -> list[str]:
    raw: list[str] = []
    if routing_preferences:
        raw.extend(routing_preferences)
    elif isinstance(routing_preference, (list, tuple)):
        raw.extend(routing_preference)
    elif isinstance(routing_preference, str) and routing_preference:
        raw.append(routing_preference)

    seen: set[str] = set()
    cleaned: list[str] = []
    for item in raw:
        val = str(item).strip()
        if val and val not in seen:
            seen.add(val)
            cleaned.append(val)
    return cleaned or ['safest']


def score_and_rank_routes(
    routes: list[dict[str, Any]],
    cargo_weight_lb: float,
    routing_preference: str | list[str] = 'safest',
    routing_preferences: list[str] | None = None,
    allow_unavailable_weather: bool = False,
    weather_meta: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """
    Score all checkpoints and segments for each route, compute miles by risk category
    and distance-weighted average risk, and rank routes according to one or more
    selected preferences while never recommending a No Travel route as safe.
    """
    prefs = _normalize_preferences(routing_preference, routing_preferences)
    primary_pref = prefs[0]
    fastest_duration_s = min(
        (int(r['summary']['duration_seconds']) for r in routes),
        default=0,
    )
    fastest_length_m = min(
        (int(r['summary'].get('length_meters', 0)) for r in routes),
        default=0,
    )

    for route in routes:
        checkpoints = route.get('checkpoints') or []
        if len(checkpoints) < 2:
            raise WeatherCoverageError(
                f'Route {route.get("id")} has fewer than 2 checkpoints; cannot score segments.'
            )

        route_weather_missing = False
        for cp in checkpoints:
            if cp.get('weather') is None and allow_unavailable_weather:
                cp['risk'] = None
                route_weather_missing = True
                continue
            try:
                cp['risk'] = score_checkpoint(cp, cargo_weight_lb)
            except WeatherCoverageError:
                if not allow_unavailable_weather:
                    raise
                cp['risk'] = None
                route_weather_missing = True
                continue
            for slot in cp.get('forecast_48h') or []:
                if slot.get('available'):
                    try:
                        slot['risk'] = score_weather_observation(slot, cargo_weight_lb)
                    except WeatherCoverageError:
                        slot['available'] = False

        duration_s = int(route['summary']['duration_seconds'])
        length_m = int(route['summary'].get('length_meters', 0))
        route['detour_vs_fastest'] = {
            'extra_miles': round(max(0, length_m - fastest_length_m) / 1609.344, 1),
            'extra_minutes': round(max(0, duration_s - fastest_duration_s) / 60.0),
        }

        if route_weather_missing:
            route['weather_unavailable'] = True
            route['segments'] = []
            route['risk_summary'] = None
            route['_sort_metrics'] = (2, 0, duration_s)
            continue

        route['weather_unavailable'] = False
        segments: list[dict[str, Any]] = []
        miles_by_level: dict[int, float] = {int(lvl): 0.0 for lvl in RiskLevel}
        total_miles = 0.0
        weighted_sum = 0.0

        for idx in range(len(checkpoints) - 1):
            start_cp = checkpoints[idx]
            end_cp = checkpoints[idx + 1]
            seg_miles = max(
                0.0,
                float(end_cp['distance_miles']) - float(start_cp['distance_miles']),
            )
            seg_level = max(int(start_cp['risk']['level']), int(end_cp['risk']['level']))

            miles_by_level[seg_level] += seg_miles
            total_miles += seg_miles
            weighted_sum += seg_miles * seg_level

            segments.append(
                {
                    'index': idx,
                    'start_checkpoint_index': start_cp['index'],
                    'end_checkpoint_index': end_cp['index'],
                    'start_mile': start_cp['distance_miles'],
                    'end_mile': end_cp['distance_miles'],
                    'distance_miles': round(seg_miles, 2),
                    'risk_level': seg_level,
                    'risk_label': RISK_LABELS[seg_level],
                }
            )

        weighted_avg = (weighted_sum / total_miles) if total_miles > 0 else 0.0
        no_travel_miles = miles_by_level[RiskLevel.NO_TRAVEL]
        severe_miles = miles_by_level[RiskLevel.SEVERE]
        high_miles = miles_by_level[RiskLevel.HIGH]
        moderate_miles = miles_by_level[RiskLevel.MODERATE]
        low_miles = miles_by_level[RiskLevel.LOW]

        max_risk_level = max(
            (seg['risk_level'] for seg in segments),
            default=int(RiskLevel.LOW),
        )

        duration_s = int(route['summary']['duration_seconds'])
        length_m = int(route['summary'].get('length_meters', 0))
        delay_s = int(route['summary'].get('traffic_delay_seconds', 0))
        highway_pct = route['summary'].get('highway_percentage')
        has_no_travel = 1 if no_travel_miles > 0 else 0

        if len(prefs) == 1:
            if primary_pref == 'fastest':
                sort_key = (has_no_travel, duration_s, severe_miles, high_miles, weighted_avg)
            elif primary_pref == 'prefer_highways':
                sort_key = (
                    has_no_travel,
                    -(float(highway_pct) if highway_pct is not None else 0.0),
                    severe_miles,
                    high_miles,
                    duration_s,
                )
            elif primary_pref == 'avoid_city_congestion':
                sort_key = (has_no_travel, delay_s, severe_miles, high_miles, duration_s)
            elif primary_pref == 'balanced':
                sort_key = (has_no_travel, severe_miles, weighted_avg, delay_s, duration_s)
            else:
                # 'safest' (exact Spotter priority after excluding No Travel routes)
                sort_key = (has_no_travel, severe_miles, high_miles, weighted_avg, duration_s)
        else:
            # Multi-preference composite scoring: store raw metrics for normalization after loop
            sort_key = (has_no_travel, no_travel_miles, severe_miles, high_miles, weighted_avg, duration_s)

        route['detour_vs_fastest'] = {
            'extra_miles': round(max(0, length_m - fastest_length_m) / 1609.344, 1),
            'extra_minutes': round(max(0, duration_s - fastest_duration_s) / 60.0),
        }
        route['segments'] = segments
        route['risk_summary'] = {
            'max_risk_level': max_risk_level,
            'max_risk_label': RISK_LABELS[max_risk_level],
            'weighted_avg_risk': round(weighted_avg, 4),
            'total_miles': round(total_miles, 2),
            'no_travel_miles': round(no_travel_miles, 2),
            'severe_miles': round(severe_miles, 2),
            'high_miles': round(high_miles, 2),
            'moderate_miles': round(moderate_miles, 2),
            'low_miles': round(low_miles, 2),
            'miles_by_risk': {
                RISK_LABELS[lvl]: round(miles_by_level[int(lvl)], 2)
                for lvl in RiskLevel
            },
            '_sort_metrics': sort_key,
        }

    scored_routes = [r for r in routes if r.get('risk_summary') is not None]
    if len(prefs) > 1 and scored_routes:
        max_dur = max((int(r['summary']['duration_seconds']) for r in scored_routes), default=1) or 1
        max_delay = max((int(r['summary'].get('traffic_delay_seconds', 0)) for r in scored_routes), default=1) or 1
        max_risk_score = max(
            (
                (r['risk_summary']['severe_miles'] * 3.0)
                + (r['risk_summary']['high_miles'] * 2.0)
                + r['risk_summary']['weighted_avg_risk']
                for r in scored_routes
            ),
            default=1.0,
        ) or 1.0

        for r in scored_routes:
            rs = r['risk_summary']
            dur_s = int(r['summary']['duration_seconds'])
            del_s = int(r['summary'].get('traffic_delay_seconds', 0))
            hw_pct = r['summary'].get('highway_percentage')
            has_nt = 1 if rs['no_travel_miles'] > 0 else 0

            norm_risk = (
                (rs['severe_miles'] * 3.0) + (rs['high_miles'] * 2.0) + rs['weighted_avg_risk']
            ) / max_risk_score
            norm_dur = dur_s / max_dur
            norm_delay = del_s / max_delay
            norm_hw_penalty = 1.0 - (float(hw_pct) / 100.0) if hw_pct is not None else 0.5

            penalties: list[float] = []
            for pref in prefs:
                if pref == 'safest':
                    penalties.append(norm_risk)
                elif pref == 'fastest':
                    penalties.append(norm_dur)
                elif pref == 'prefer_highways':
                    penalties.append(norm_hw_penalty)
                elif pref == 'avoid_city_congestion':
                    penalties.append(norm_delay)
                elif pref == 'balanced':
                    penalties.append(0.5 * norm_risk + 0.3 * norm_dur + 0.2 * norm_delay)

            composite = round(sum(penalties) / len(penalties), 6) if penalties else 0.0
            rs['_sort_metrics'] = (
                has_nt,
                rs['no_travel_miles'],
                composite,
                rs['severe_miles'],
                rs['high_miles'],
                rs['weighted_avg_risk'],
                dur_s,
            )

    ranked = sorted(
        routes,
        key=lambda r: (
            r.pop('_sort_metrics', None)
            or (0, r['risk_summary'].pop('_sort_metrics', None))
        ),
    )
    for rank_idx, route in enumerate(ranked, start=1):
        route['rank'] = rank_idx

    complete_routes = [r for r in ranked if r.get('risk_summary') is not None]
    all_unavailable = bool(ranked) and not complete_routes
    all_have_no_travel = bool(complete_routes) and all(
        r['risk_summary']['no_travel_miles'] > 0.0 for r in complete_routes
    )

    pref_label = ' + '.join(p.replace('_', ' ') for p in prefs)

    if all_unavailable:
        recommendation = {
            'recommended_route_id': None,
            'should_wait': False,
            'weather_unavailable': True,
            'routing_preference': primary_pref,
            'routing_preferences': prefs,
            'warning': (
                (weather_meta or {}).get('warning')
                or 'Weather data is unavailable for this corridor; safety recommendation is withheld.'
            ),
            'explanation': (
                'Weather data is unavailable for one or more checkpoints; cannot verify safe '
                'driving conditions or recommend a route.'
            ),
        }
    elif all_have_no_travel:
        recommendation = {
            'recommended_route_id': None,
            'should_wait': True,
            'routing_preference': primary_pref,
            'routing_preferences': prefs,
            'warning': (
                'All candidate routes contain No Travel weather conditions. '
                'No route is recommended—wait until conditions improve.'
            ),
            'explanation': (
                'Every truck-legal alternative encounters No Travel weather segments. '
                'Do not dispatch until forecast conditions drop below No Travel thresholds.'
            ),
        }
    else:
        top = complete_routes[0] if complete_routes else None
        explanation = ''
        if top:
            rs = top['risk_summary']
            delay_min = round(top['summary'].get('traffic_delay_seconds', 0) / 60)
            detour = top.get('detour_vs_fastest') or {}
            extra_mi = detour.get('extra_miles', 0)
            extra_min = detour.get('extra_minutes', 0)
            hw_pct = top['summary'].get('highway_percentage')
            hw_note = f' ({hw_pct:.0f}% highway)' if hw_pct is not None else ''
            detour_note = (
                f' (+{extra_mi} mi / +{extra_min} min vs fastest)'
                if extra_mi > 0 or extra_min > 0
                else ''
            )
            route_name = top.get('label') or top.get('id') or 'Recommended Route'
            explanation = (
                f'Recommended ({pref_label}): '
                f'{route_name}{hw_note} has 0.0 No Travel miles, '
                f'{rs["severe_miles"]:.1f} Severe mi, avg weather risk {rs["weighted_avg_risk"]:.2f}, '
                f'and {delay_min} min traffic delay{detour_note}.'
            )
        recommendation = {
            'recommended_route_id': top['id'] if top else None,
            'should_wait': False,
            'routing_preference': primary_pref,
            'routing_preferences': prefs,
            'warning': None,
            'explanation': explanation,
        }

    return ranked, recommendation
