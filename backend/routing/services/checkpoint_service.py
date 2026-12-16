import math
from typing import Any

METERS_PER_MILE = 1609.344


def _haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    earth_radius_m = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    return 2.0 * earth_radius_m * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def generate_checkpoints(
    coordinates: list[list[float]],
    spacing_miles: int,
) -> list[dict[str, Any]]:
    """
    Generate road-geometry checkpoints along GeoJSON [lng, lat] coordinates:
    - Start point (0.0 mi)
    - Interpolated waypoints every `spacing_miles` (10, 25, or 50 mi)
    - Destination point
    """
    if not coordinates or len(coordinates) < 2:
        raise ValueError('At least two route coordinates are required to generate checkpoints.')
    if spacing_miles <= 0:
        raise ValueError('Checkpoint spacing_miles must be positive.')

    cumulative_m: list[float] = [0.0]
    for i in range(1, len(coordinates)):
        prev_lng, prev_lat = coordinates[i - 1]
        curr_lng, curr_lat = coordinates[i]
        seg_m = _haversine_meters(prev_lat, prev_lng, curr_lat, curr_lng)
        cumulative_m.append(cumulative_m[-1] + seg_m)

    total_m = cumulative_m[-1]
    total_miles = total_m / METERS_PER_MILE
    spacing_m = spacing_miles * METERS_PER_MILE

    checkpoints: list[dict[str, Any]] = [
        {
            'index': 0,
            'kind': 'origin',
            'lng': round(float(coordinates[0][0]), 6),
            'lat': round(float(coordinates[0][1]), 6),
            'distance_miles': 0.0,
            'progress_ratio': 0.0,
        }
    ]

    if total_m > 0:
        next_target_m = spacing_m
        seg_idx = 1
        # Avoid placing a spaced waypoint practically on top of the destination (< 0.25 mi).
        min_gap_before_dest_m = 0.25 * METERS_PER_MILE

        while next_target_m < (total_m - min_gap_before_dest_m) and seg_idx < len(coordinates):
            while seg_idx < len(cumulative_m) and cumulative_m[seg_idx] < next_target_m:
                seg_idx += 1
            if seg_idx >= len(cumulative_m):
                break

            seg_start_m = cumulative_m[seg_idx - 1]
            seg_end_m = cumulative_m[seg_idx]
            seg_len_m = seg_end_m - seg_start_m
            frac = 0.0 if seg_len_m <= 0 else (next_target_m - seg_start_m) / seg_len_m
            frac = max(0.0, min(1.0, frac))

            start_lng, start_lat = coordinates[seg_idx - 1]
            end_lng, end_lat = coordinates[seg_idx]
            interp_lng = start_lng + (end_lng - start_lng) * frac
            interp_lat = start_lat + (end_lat - start_lat) * frac

            checkpoints.append(
                {
                    'index': len(checkpoints),
                    'kind': 'waypoint',
                    'lng': round(float(interp_lng), 6),
                    'lat': round(float(interp_lat), 6),
                    'distance_miles': round(next_target_m / METERS_PER_MILE, 2),
                    'progress_ratio': round(next_target_m / total_m, 6),
                }
            )
            next_target_m += spacing_m

    dest_lng, dest_lat = coordinates[-1]
    checkpoints.append(
        {
            'index': len(checkpoints),
            'kind': 'destination',
            'lng': round(float(dest_lng), 6),
            'lat': round(float(dest_lat), 6),
            'distance_miles': round(total_miles, 2),
            'progress_ratio': 1.0,
        }
    )

    return checkpoints
