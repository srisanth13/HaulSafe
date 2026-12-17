from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import logging
import math
import threading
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
MAX_CONCURRENT_BATCHES = 2
MAX_RETRIES = 2
RETRY_BACKOFF_BASE_SECONDS = 0.5
COVERAGE_TOLERANCE = timedelta(minutes=30)
METERS_PER_MILE = 1609.344
FEET_PER_MILE = 5280.0
FORECAST_SLIDER_MAX_HOURS = 48
STALE_CACHE_TTL_SECONDS = 86400
COOLDOWN_CACHE_KEY = 'haulsafe:openmeteo:cooldown_v5'

_IN_FLIGHT_LOCK = threading.Lock()
_IN_FLIGHT_EVENTS: dict[str, threading.Event] = {}
_IN_FLIGHT_RESULTS: dict[str, list[dict[str, Any]] | Exception] = {}


def _coord_key(lat: float, lng: float) -> tuple[float, float]:
    # Group checkpoints onto a 0.25 deg (~15-17 mi) weather grid matching
    # Open-Meteo's NWP grid to minimize location quota usage across routes.
    return (round(float(lat) * 4.0) / 4.0, round(float(lng) * 4.0) / 4.0)


def _cache_key(lat_r: float, lng_r: float, forecast_days: int) -> str:
    return f'haulsafe:openmeteo:v5:{lat_r:.2f}:{lng_r:.2f}:d{forecast_days}'


def _stale_cache_key(lat_r: float, lng_r: float, forecast_days: int) -> str:
    return f'haulsafe:openmeteo:v5_stale:{lat_r:.2f}:{lng_r:.2f}:d{forecast_days}'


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

    @staticmethod
    def _parse_retry_after_seconds(response: requests.Response) -> float | None:
        raw = response.headers.get('Retry-After') if hasattr(response, 'headers') and response.headers else None
        if not raw:
            return None
        try:
            return max(0.0, float(str(raw).strip()))
        except ValueError:
            return None

    def _fetch_batch_once_deduped(
        self,
        coords: list[tuple[float, float]],
        forecast_days: int = 7,
    ) -> list[dict[str, Any]]:
        dedup_key = f"{forecast_days}:" + ','.join(f'{lat:.2f}:{lng:.2f}' for lat, lng in coords)
        with _IN_FLIGHT_LOCK:
            existing_event = _IN_FLIGHT_EVENTS.get(dedup_key)
            if existing_event is None:
                event = threading.Event()
                _IN_FLIGHT_EVENTS[dedup_key] = event
                is_owner = True
            else:
                event = existing_event
                is_owner = False

        if not is_owner:
            event.wait(timeout=30.0)
            result = _IN_FLIGHT_RESULTS.get(dedup_key)
            if isinstance(result, Exception):
                raise result
            if isinstance(result, list):
                return result

        try:
            result = self._fetch_batch(coords, forecast_days=forecast_days)
            with _IN_FLIGHT_LOCK:
                _IN_FLIGHT_RESULTS[dedup_key] = result
            return result
        except Exception as exc:
            with _IN_FLIGHT_LOCK:
                _IN_FLIGHT_RESULTS[dedup_key] = exc
            raise
        finally:
            if is_owner:
                event.set()
                with _IN_FLIGHT_LOCK:
                    _IN_FLIGHT_EVENTS.pop(dedup_key, None)

    def _fetch_batch(
        self,
        coords: list[tuple[float, float]],
        forecast_days: int = 7,
    ) -> list[dict[str, Any]]:
        cooldown = cache.get(COOLDOWN_CACHE_KEY)
        if cooldown is not None:
            raise UpstreamRateLimitError(
                'Open-Meteo rate limit active; skipping external call during cooldown.'
            )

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
                if response.status_code == 429:
                    retry_after = self._parse_retry_after_seconds(response)
                    body_text = ''
                    try:
                        body_text = str(response.text or '')
                    except Exception:
                        body_text = ''
                    is_daily_or_long = (
                        (retry_after is not None and retry_after > 5.0)
                        or 'daily' in body_text.lower()
                        or 'limit exceeded' in body_text.lower()
                    )
                    logger.warning(
                        'Open-Meteo HTTP 429 (locations=%d, retry_after=%s, attempt=%d/%d, elapsed_ms=%.1f)',
                        len(coords),
                        retry_after,
                        attempt + 1,
                        MAX_RETRIES + 1,
                        elapsed_ms,
                    )
                    if is_daily_or_long or attempt >= 1:
                        cooldown_ttl = int(min(max(retry_after or 300.0, 60.0), 3600.0))
                        cache.set(COOLDOWN_CACHE_KEY, {'retry_after': retry_after}, timeout=cooldown_ttl)
                        raise UpstreamRateLimitError(
                            'Open-Meteo rate limit exceeded. Please wait briefly and retry.'
                        )
                    wait_s = min(5.0, retry_after if retry_after is not None else RETRY_BACKOFF_BASE_SECONDS * (2**attempt))
                    time.sleep(wait_s)
                    continue

                if 500 <= response.status_code < 600:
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

    def attach_weather_to_routes(
        self,
        routes: list[dict[str, Any]],
        *,
        allow_degraded: bool = False,
    ) -> dict[str, Any]:
        """
        Batch-fetch and cache Open-Meteo forecasts for all checkpoints across candidate routes,
        then attach nearest-hour weather observations and 0-48h slices to every checkpoint.
        When allow_degraded=True, rate limits or transient outages fall back to stale cache or
        explicitly mark weather unavailable instead of failing route planning.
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
        stale_coords: set[tuple[float, float]] = set()
        unavailable_coords: set[tuple[float, float]] = set()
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
        api_requests_made = 0
        ttl = self._get_cache_ttl()
        rate_limited = False
        degraded_errors: list[str] = []

        def _handle_batch_failure(batch: list[tuple[float, float]], exc: Exception) -> None:
            nonlocal rate_limited
            if not allow_degraded:
                raise exc
            if isinstance(exc, UpstreamRateLimitError):
                rate_limited = True
            degraded_errors.append(str(exc))
            for ck in batch:
                stale = cache.get(_stale_cache_key(ck[0], ck[1], forecast_days))
                if stale is not None:
                    series_by_coord[ck] = stale
                    stale_coords.add(ck)
                else:
                    unavailable_coords.add(ck)

        def _store_batch_success(batch: list[tuple[float, float]], batch_series: list[dict[str, Any]]) -> None:
            for ck, parsed_series in zip(batch, batch_series):
                series_by_coord[ck] = parsed_series
                cache.set(_cache_key(ck[0], ck[1], forecast_days), parsed_series, timeout=ttl)
                cache.set(
                    _stale_cache_key(ck[0], ck[1], forecast_days),
                    parsed_series,
                    timeout=STALE_CACHE_TTL_SECONDS,
                )

        if len(batches) == 1:
            batch = batches[0]
            try:
                api_requests_made += 1
                batch_series = self._fetch_batch_once_deduped(batch, forecast_days=forecast_days)
                _store_batch_success(batch, batch_series)
            except (UpstreamRateLimitError, UpstreamTimeoutError, WeatherServiceError) as exc:
                _handle_batch_failure(batch, exc)
        elif len(batches) > 1:
            def _run_one(b: list[tuple[float, float]]) -> tuple[list[tuple[float, float]], list[dict[str, Any]] | Exception]:
                try:
                    return b, self._fetch_batch_once_deduped(b, forecast_days=forecast_days)
                except Exception as exc:
                    return b, exc

            with ThreadPoolExecutor(max_workers=min(MAX_CONCURRENT_BATCHES, len(batches))) as pool:
                results = list(pool.map(_run_one, batches))
            api_requests_made = len(batches)
            for batch, outcome in results:
                if isinstance(outcome, Exception):
                    _handle_batch_failure(batch, outcome)
                else:
                    _store_batch_success(batch, outcome)

        fetched_timestamps: list[str] = []
        observations_returned = 0
        for route in routes:
            for cp in route.get('checkpoints') or []:
                ck = _coord_key(cp['lat'], cp['lng'])
                if ck in unavailable_coords or ck not in series_by_coord:
                    cp['weather'] = None
                    cp['forecast_48h'] = []
                    cp['weather_unavailable'] = True
                    continue

                series = series_by_coord[ck]
                if series.get('fetched_at_utc'):
                    fetched_timestamps.append(series['fetched_at_utc'])
                try:
                    primary_obs, forecast_48h = self._match_nearest_hour(series, cp['eta_utc'])
                except WeatherCoverageError:
                    if not allow_degraded:
                        raise
                    cp['weather'] = None
                    cp['forecast_48h'] = []
                    cp['weather_unavailable'] = True
                    unavailable_coords.add(ck)
                    continue

                cp['weather'] = primary_obs
                cp['forecast_48h'] = forecast_48h
                cp['weather_stale'] = ck in stale_coords
                observations_returned += 1

        total_ms = (time.monotonic() - t_start) * 1000.0
        logger.info(
            'Weather attachment complete: checkpoints=%d unique_grid=%d cache_hits=%d '
            'stale_hits=%d unavailable=%d api_requests=%d observations=%d elapsed_ms=%.1f',
            total_checkpoints,
            len(unique_coords),
            cache_hits,
            len(stale_coords),
            len(unavailable_coords),
            api_requests_made,
            observations_returned,
            total_ms,
        )

        fetched_at = (
            max(fetched_timestamps)
            if fetched_timestamps
            else datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        )
        if unavailable_coords and (observations_returned == 0):
            weather_status = 'unavailable'
        elif unavailable_coords:
            weather_status = 'partial'
        elif stale_coords:
            weather_status = 'stale'
        else:
            weather_status = 'ok'

        warning_msg: str | None = None
        if weather_status == 'stale':
            warning_msg = (
                f'Live Open-Meteo weather could not be refreshed ({degraded_errors[0] if degraded_errors else "rate limited"}). '
                f'Showing cached weather from {fetched_at}.'
            )
        elif weather_status in ('partial', 'unavailable'):
            reason = degraded_errors[0] if degraded_errors else 'Open-Meteo weather unavailable.'
            warning_msg = (
                f'{reason} Route geometry and ETAs remain available, but weather risk '
                f'cannot be verified for checkpoints without live or cached weather.'
            )

        return {
            'provider': 'Open-Meteo Forecast API',
            'status': weather_status,
            'rate_limited': rate_limited,
            'warning': warning_msg,
            'total_checkpoints': total_checkpoints,
            'unique_locations': len(unique_coords),
            'cache_hits': cache_hits,
            'stale_hits': len(stale_coords),
            'unavailable_locations': len(unavailable_coords),
            'cache_misses': len(missing_coords),
            'api_requests_made': api_requests_made,
            'observations_returned': observations_returned,
            'elapsed_ms': round(total_ms, 1),
            'fetched_at_utc': fetched_at,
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
