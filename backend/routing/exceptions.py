class HaulSafeApiError(Exception):
    """Base domain exception translated into structured JSON API errors."""

    status_code = 500
    code = 'internal_error'

    def __init__(self, message: str, *, code: str | None = None, status_code: int | None = None, details=None):
        super().__init__(message)
        self.message = message
        if code is not None:
            self.code = code
        if status_code is not None:
            self.status_code = status_code
        self.details = details


class MissingApiKeyError(HaulSafeApiError):
    status_code = 503
    code = 'missing_api_key'


class LocationNotFoundError(HaulSafeApiError):
    status_code = 404
    code = 'location_not_found'


class UpstreamAuthError(HaulSafeApiError):
    status_code = 502
    code = 'here_auth_error'


class UpstreamRateLimitError(HaulSafeApiError):
    status_code = 429
    code = 'here_rate_limited'


class UpstreamTimeoutError(HaulSafeApiError):
    status_code = 504
    code = 'here_timeout'


class UpstreamRoutingError(HaulSafeApiError):
    status_code = 502
    code = 'here_routing_error'


class PolylineDecodeError(HaulSafeApiError):
    status_code = 502
    code = 'polyline_decode_error'


class WeatherCoverageError(HaulSafeApiError):
    status_code = 422
    code = 'weather_coverage_unavailable'


class WeatherServiceError(HaulSafeApiError):
    status_code = 502
    code = 'weather_service_error'
