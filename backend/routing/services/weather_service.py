from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import logging
import math
import time
from typing import Any

import requests
from django.conf import settings
from django.core.cache import cache

from routing.exceptions import (
    UpstreamRateLimitError,
    UpstreamTimeoutError,
    WeatherCoverageError,
    WeatherServiceError,
)

logger = logging.getLogger(__name__)

OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
EXPECTED_WIND_UNITS = {'mp/h', 'mph'}
EXPECTED_PRECIP_UNITS = {'inch', 'in'}
EXPECTED_VISIBILITY_UNITS = {'m', 'meter', 'meters', 'ft', 'feet'}
MAX_BATCH_LOCATIONS = 25
MAX_CONCURRENT_BATCHES = 3
MAX_RETRIES = 2
RETRY_BACKOFF_BASE_SECONDS = 0.5
COVERAGE_TOLERANCE = timedelta(minutes=30)
METERS_PER_MILE = 1609.344
FEET_PER_MILE = 5280.0
FORECAST_SLIDER_MAX_HOURS = 48


def _coord_key(lat: float, lng: float) -> tuple[float, float]:
    # Group checkpoints onto a ~0.1 deg (~5-7 mi) weather grid to deduplicate
    # overlapping corridor points across alternative routes.
    return (round(float(lat), 1), round(float(lng), 1))


def _cache_key(lat_r: float, lng_r: float, forecast_days: int) -> str:
    return f'haulsafe:openmeteo:v4:{lat_r:.2f}:{lng_r:.2f}:d{forecast_days}'


def _parse_utc_iso(value: str) -> datetime:
    cleaned = value.strip()
    if cleaned.endswith('Z'):
        cleaned = cleaned[:-1] + '+00:00'
    dt = datetime.fromisoformat(cleaned)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class OpenMeteoWeatherService:
    """Batched, cached Open-Meteo hourly forecast client with strict unit and coverage checks."""

    def __init__(self, session: requests.Session | None = None):
        self.session = session or requests.Session()

    def _get_timeout(self) -> tuple[float, float]:
        read_timeout = float(getattr(settings, 'OPEN_METEO_TIMEOUT_SECONDS', 20.0))
        connect_timeout = min(5.0, read_timeout)
        return (connect_timeout, read_timeout)

    def _get_cache_ttl(self) -> int:
        return int(getattr(settings, 'WEATHER_CACHE_TTL_SECONDS', 900))

    @staticmethod
    def _compute_forecast_days(routes: list[dict[str, Any]]) -> int:
        now_utc = datetime.now(timezone.utc)
        max_eta = now_utc
        for route in routes:
            for cp in route.get('checkpoints') or []:
                eta_str = cp.get('eta_utc')
                if not eta_str:
                    continue
                try:
                    eta_dt = _parse_utc_iso(eta_str)
                    if eta_dt > max_eta:
                        max_eta = eta_dt
                except ValueError:
                    continue
        horizon_dt = max_eta + timedelta(hours=FORECAST_SLIDER_MAX_HOURS + 6)
        delta_days = math.ceil(max(0.0, (horizon_dt - now_utc).total_seconds()) / 86400.0)
        return max(3, min(16, delta_days))

    @staticmethod
    def _validate_units(location_payload: dict[str, Any]) -> None:
        units = location_payload.get('hourly_units') or {}
        wind_unit = str(units.get('wind_speed_10m', '')).strip().lower()
        rain_unit = str(units.get('rain', '')).strip().lower()
        showers_unit = str(units.get('showers', '')).strip().lower()
        snowfall_unit = str(units.get('snowfall', '')).strip().lower()

        if wind_unit not in EXPECTED_WIND_UNITS:
            raise WeatherServiceError(
                f'Unexpected Open-Meteo wind speed unit "{wind_unit}" (expected mph / mp/h).'
            )
        if 'wind_gusts_10m' in units:
            gust_unit = str(units.get('wind_gusts_10m', '')).strip().lower()
            if gust_unit not in EXPECTED_WIND_UNITS:
                raise WeatherServiceError(
                    f'Unexpected Open-Meteo wind gusts unit "{gust_unit}" (expected mph / mp/h).'
                )
        for field_name, unit_val in (
            ('rain', rain_unit),
            ('showers', showers_unit),
            ('snowfall', snowfall_unit),
        ):
            if unit_val not in EXPECTED_PRECIP_UNITS:
                raise WeatherServiceError(
                    f'Unexpected Open-Meteo {field_name} unit "{unit_val}" (expected inch).'
                )
        if 'visibility' in units:
            vis_unit = str(units.get('visibility', '')).strip().lower()
            if vis_unit not in EXPECTED_VISIBILITY_UNITS:
                raise WeatherServiceError(
                    f'Unexpected Open-Meteo visibility unit "{vis_unit}" (expected m or ft).'
                )

    @staticmethod
    def _parse_hourly_series(location_payload: dict[str, Any]) -> dict[str, Any]:
        OpenMeteoWeatherService._validate_units(location_payload)
        units = location_payload.get('hourly_units') or {}
        vis_unit = str(units.get('visibility', 'm')).strip().lower()
        hourly = location_payload.get('hourly') or {}
        times = hourly.get('time') or []
        wind = hourly.get('wind_speed_10m') or []
        rain = hourly.get('rain') or []
        showers = hourly.get('showers') or []
        snowfall = hourly.get('snowfall') or []
        gusts = hourly.get('wind_gusts_10m')
        visibility = hourly.get('visibility')

        if not times or not (len(times) == len(wind) == len(rain) == len(showers) == len(snowfall)):
            raise WeatherServiceError(
                'Open-Meteo returned incomplete or mismatched hourly forecast arrays.'
            )

        if gusts is not None and len(gusts) != len(times):
            gusts = None
        if visibility is not None and len(visibility) != len(times):
            visibility = None

        return {
            'times': times,
            'wind_speed_10m': wind,
            'wind_gusts_10m': gusts,
            'rain': rain,
            'showers': showers,
            'snowfall': snowfall,
            'visibility': visibility,
            'visibility_unit': vis_unit,
            'fetched_at_utc': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        }

    def _fetch_batch(
        self,
        coords: list[tuple[float, float]],
        forecast_days: int = 7,
    ) -> list[dict[str, Any]]:
        lat_param = ','.join(f'{lat:.4f}' for lat, _ in coords)
        lng_param = ','.join(f'{lng:.4f}' for _, lng in coords)
        params = {
            'latitude': lat_param,
            'longitude': lng_param,
            'hourly': 'wind_speed_10m,wind_gusts_10m,rain,showers,snowfall,visibility',
            'wind_speed_unit': 'mph',
            'precipitation_unit': 'inch',
            'timezone': 'UTC',
            'forecast_days': forecast_days,
        }
        timeout = self._get_timeout()

        last_exc: Exception | None = None
        response: requests.Response | None = None

        for attempt in range(MAX_RETRIES + 1):
            t0 = time.monotonic()
            try:
                response = self.session.get(
                    OPEN_METEO_FORECAST_URL,
                    params=params,
                    timeout=timeout,
                )
                elapsed_ms = (time.monotonic() - t0) * 1000.0
                if response.status_code == 429 or 500 <= response.status_code < 600:
                    logger.warning(
                        'Open-Meteo batch transient HTTP %s (locations=%d, attempt=%d/%d, elapsed_ms=%.1f)',
                        response.status_code,
                        len(coords),
                        attempt + 1,
                        MAX_RETRIES + 1,
                        elapsed_ms,
                    )
                    if attempt < MAX_RETRIES:
                        time.sleep(RETRY_BACKOFF_BASE_SECONDS * (2**attempt))
                        continue
                    if response.status_code == 429:
                        raise UpstreamRateLimitError(
                            'Open-Meteo rate limit exceeded. Please wait briefly and retry.'
                        )
                    raise WeatherServiceError(
                        f'Open-Meteo returned HTTP {response.status_code}.'
                    )

                logger.info(
                    'Open-Meteo batch succeeded (locations=%d, forecast_days=%d, status=%d, elapsed_ms=%.1f)',
                    len(coords),
                    forecast_days,
                    response.status_code,
                    elapsed_ms,
                )
                break
            except requests.Timeout as exc:
                elapsed_ms = (time.monotonic() - t0) * 1000.0
                last_exc = exc
                logger.warning(
                    'Open-Meteo batch timeout (locations=%d, attempt=%d/%d, elapsed_ms=%.1f)',
                    len(coords),
                    attempt + 1,
                    MAX_RETRIES + 1,
                    elapsed_ms,
                )
                if attempt < MAX_RETRIES:
                    time.sleep(RETRY_BACKOFF_BASE_SECONDS * (2**attempt))
                    continue
                raise UpstreamTimeoutError(
                    'Open-Meteo weather request timed out. Please try again.'
                ) from exc
            except requests.ConnectionError as exc:
                elapsed_ms = (time.monotonic() - t0) * 1000.0
                last_exc = exc
                logger.warning(
                    'Open-Meteo batch connection error (locations=%d, attempt=%d/%d, elapsed_ms=%.1f): %s',
                    len(coords),
                    attempt + 1,
                    MAX_RETRIES + 1,
                    elapsed_ms,
                    exc,
                )
                if attempt < MAX_RETRIES:
                    time.sleep(RETRY_BACKOFF_BASE_SECONDS * (2**attempt))
                    continue
                raise WeatherServiceError(
                    f'Network error communicating with Open-Meteo: {exc}'
                ) from exc
            except requests.RequestException as exc:
                raise WeatherServiceError(
                    f'Network error communicating with Open-Meteo: {exc}'
                ) from exc

        if response is None:
            raise UpstreamTimeoutError(
                'Open-Meteo weather request timed out. Please try again.'
            ) from last_exc

        try:
            payload = response.json()
        except ValueError as exc:
            raise WeatherServiceError('Open-Meteo returned a non-JSON response.') from exc

        if response.status_code >= 400:
            reason = payload.get('reason') if isinstance(payload, dict) else None
            raise WeatherServiceError(
                reason or f'Open-Meteo returned HTTP {response.status_code}.'
            )

        if len(coords) == 1:
            if not isinstance(payload, dict):
                raise WeatherServiceError('Expected JSON object from Open-Meteo for single location.')
            return [self._parse_hourly_series(payload)]

        if not isinstance(payload, list) or len(payload) != len(coords):
            raise WeatherServiceError(
                'Open-Meteo batch response count did not match requested coordinates.'
            )
        return [self._parse_hourly_series(item) for item in payload]

    @staticmethod
    def _extract_observation(
        series: dict[str, Any],
        parsed_times: list[datetime],
        idx: int,
    ) -> dict[str, Any] | None:
        wind_val = series['wind_speed_10m'][idx]
        rain_val = series['rain'][idx]
        showers_val = series['showers'][idx]
        snowfall_val = series['snowfall'][idx]

        if any(v is None for v in (wind_val, rain_val, showers_val, snowfall_val)):
            return None

        gusts_arr = series.get('wind_gusts_10m')
        gust_val = gusts_arr[idx] if gusts_arr is not None else None
        vis_arr = series.get('visibility')
        vis_raw = vis_arr[idx] if vis_arr is not None else None
        vis_unit = str(series.get('visibility_unit', 'm')).strip().lower()

        if vis_raw is None:
            visibility_miles = None
        elif vis_unit in {'ft', 'feet'}:
            visibility_miles = round(float(vis_raw) / FEET_PER_MILE, 2)
        else:
            visibility_miles = round(float(vis_raw) / METERS_PER_MILE, 2)

        rain_in = round(float(rain_val), 4)
        showers_in = round(float(showers_val), 4)
        rainfall_in = round(rain_in + showers_in, 4)

        return {
            'forecast_time_utc': parsed_times[idx].strftime('%Y-%m-%dT%H:%M:%SZ'),
            'wind_speed_mph': round(float(wind_val), 2),
            'wind_gusts_mph': round(float(gust_val), 2) if gust_val is not None else None,
            'rain_in': rain_in,
            'showers_in': showers_in,
            'rainfall_in': rainfall_in,
            'snowfall_in': round(float(snowfall_val), 4),
            'visibility_miles': visibility_miles,
            'units': {
                'wind_speed': 'mph',
                'wind_gusts': 'mph',
                'rain': 'inch',
                'showers': 'inch',
                'rainfall': 'inch',
                'snowfall': 'inch',
                'visibility': 'miles',
            },
        }

    @staticmethod
    def _match_nearest_hour(series: dict[str, Any], eta_utc_str: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        eta_dt = _parse_utc_iso(eta_utc_str)
        parsed_times = [_parse_utc_iso(t) for t in series['times']]

        if eta_dt < (parsed_times[0] - COVERAGE_TOLERANCE) or eta_dt > (
            parsed_times[-1] + COVERAGE_TOLERANCE
        ):
            raise WeatherCoverageError(
                f'Checkpoint ETA {eta_utc_str} is outside Open-Meteo forecast coverage '
                f'({parsed_times[0].strftime("%Y-%m-%dT%H:%MZ")} to '
                f'{parsed_times[-1].strftime("%Y-%m-%dT%H:%MZ")}).'
            )

        best_idx = min(
            range(len(parsed_times)),
            key=lambda idx: abs((parsed_times[idx] - eta_dt).total_seconds()),
        )

        primary_obs = OpenMeteoWeatherService._extract_observation(series, parsed_times, best_idx)
        if primary_obs is None:
            raise WeatherCoverageError(
                f'Open-Meteo returned missing weather data at {parsed_times[best_idx].strftime("%Y-%m-%dT%H:%MZ")} '
                f'for checkpoint ETA {eta_utc_str}.'
            )

        # Build 0..48 hour forecast slice relative to checkpoint ETA using already-fetched data.
        forecast_48h: list[dict[str, Any]] = []
        for offset_h in range(FORECAST_SLIDER_MAX_HOURS + 1):
            target_dt = eta_dt + timedelta(hours=offset_h)
            if target_dt < (parsed_times[0] - COVERAGE_TOLERANCE) or target_dt > (
                parsed_times[-1] + COVERAGE_TOLERANCE
            ):
                forecast_48h.append({'offset_hours': offset_h, 'available': False})
                continue

            idx_h = min(
                range(len(parsed_times)),
                key=lambda idx: abs((parsed_times[idx] - target_dt).total_seconds()),
            )
            obs_h = OpenMeteoWeatherService._extract_observation(series, parsed_times, idx_h)
            if obs_h is None:
                forecast_48h.append({'offset_hours': offset_h, 'available': False})
            else:
                forecast_48h.append(
                    {
                        'offset_hours': offset_h,
                        'available': True,
                        **obs_h,
                    }
                )

        return primary_obs, forecast_48h

    def attach_weather_to_routes(self, routes: list[dict[str, Any]]) -> dict[str, Any]:
        """
        Batch-fetch and cache Open-Meteo forecasts for all checkpoints across candidate routes,
        then attach nearest-hour weather observations and 0-48h slices to every checkpoint.
        """
        t_start = time.monotonic()
        total_checkpoints = sum(len(route.get('checkpoints') or []) for route in routes)
        forecast_days = self._compute_forecast_days(routes)

        unique_coords: list[tuple[float, float]] = []
        seen_keys: set[tuple[float, float]] = set()

        for route in routes:
            for cp in route.get('checkpoints') or []:
                ck = _coord_key(cp['lat'], cp['lng'])
                if ck not in seen_keys:
                    seen_keys.add(ck)
                    unique_coords.append(ck)

        series_by_coord: dict[tuple[float, float], dict[str, Any]] = {}
        missing_coords: list[tuple[float, float]] = []
        cache_hits = 0

        for ck in unique_coords:
            cached = cache.get(_cache_key(ck[0], ck[1], forecast_days))
            if cached is not None:
                series_by_coord[ck] = cached
                cache_hits += 1
            else:
                missing_coords.append(ck)

        batches = [
            missing_coords[start : start + MAX_BATCH_LOCATIONS]
            for start in range(0, len(missing_coords), MAX_BATCH_LOCATIONS)
        ]
        api_requests_made = len(batches)
        ttl = self._get_cache_ttl()

        if len(batches) == 1:
            batch = batches[0]
            batch_series = self._fetch_batch(batch, forecast_days=forecast_days)
            for ck, parsed_series in zip(batch, batch_series):
                series_by_coord[ck] = parsed_series
                cache.set(_cache_key(ck[0], ck[1], forecast_days), parsed_series, timeout=ttl)
        elif len(batches) > 1:
            with ThreadPoolExecutor(max_workers=min(MAX_CONCURRENT_BATCHES, len(batches))) as pool:
                batch_results = list(
                    pool.map(lambda b: self._fetch_batch(b, forecast_days=forecast_days), batches)
                )
            for batch, batch_series in zip(batches, batch_results):
                for ck, parsed_series in zip(batch, batch_series):
                    series_by_coord[ck] = parsed_series
                    cache.set(_cache_key(ck[0], ck[1], forecast_days), parsed_series, timeout=ttl)

        fetched_timestamps: list[str] = []
        observations_returned = 0
        for route in routes:
            for cp in route.get('checkpoints') or []:
                ck = _coord_key(cp['lat'], cp['lng'])
                series = series_by_coord[ck]
                if series.get('fetched_at_utc'):
                    fetched_timestamps.append(series['fetched_at_utc'])
                primary_obs, forecast_48h = self._match_nearest_hour(series, cp['eta_utc'])
                cp['weather'] = primary_obs
                cp['forecast_48h'] = forecast_48h
                observations_returned += 1

        total_ms = (time.monotonic() - t_start) * 1000.0
        logger.info(
            'Weather attachment complete: checkpoints=%d unique_grid=%d cache_hits=%d '
            'cache_misses=%d api_requests=%d observations=%d elapsed_ms=%.1f',
            total_checkpoints,
            len(unique_coords),
            cache_hits,
            len(missing_coords),
            api_requests_made,
            observations_returned,
            total_ms,
        )

        return {
            'provider': 'Open-Meteo Forecast API',
            'total_checkpoints': total_checkpoints,
            'unique_locations': len(unique_coords),
            'cache_hits': cache_hits,
            'cache_misses': len(missing_coords),
            'api_requests_made': api_requests_made,
            'observations_returned': observations_returned,
            'elapsed_ms': round(total_ms, 1),
            'fetched_at_utc': (
                max(fetched_timestamps)
                if fetched_timestamps
                else datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
            ),
            'cache_ttl_seconds': ttl,
            'forecast_horizon_hours': FORECAST_SLIDER_MAX_HOURS,
            'units': {
                'wind_speed': 'mph',
                'wind_gusts': 'mph',
                'rain': 'inch',
                'showers': 'inch',
                'rainfall': 'inch',
                'snowfall': 'inch',
                'visibility': 'miles',
            },
        }
