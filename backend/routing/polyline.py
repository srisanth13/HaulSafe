import flexpolyline

from routing.exceptions import PolylineDecodeError


def decode_here_polyline(encoded: str) -> list[list[float]]:
    """Decode a HERE Flexible Polyline string into GeoJSON [lng, lat] coordinates."""
    if not isinstance(encoded, str) or not encoded.strip():
        raise PolylineDecodeError('HERE route section returned an empty polyline.')

    try:
        points = flexpolyline.decode(encoded)
    except Exception as exc:
        raise PolylineDecodeError(f'Failed to decode HERE flexible polyline: {exc}') from exc

    if not points:
        raise PolylineDecodeError('Decoded HERE flexible polyline contained no coordinates.')

    # HERE Flexible Polyline outputs (lat, lng[, z]); GeoJSON & MapLibre GL require [lng, lat].
    return [[float(point[1]), float(point[0])] for point in points]


def compute_bbox(coordinates: list[list[float]]) -> list[float]:
    """Compute [min_lng, min_lat, max_lng, max_lat] bounding box for GeoJSON coordinates."""
    if not coordinates:
        raise PolylineDecodeError('Cannot compute bounding box for empty coordinate list.')

    lngs = [coord[0] for coord in coordinates]
    lats = [coord[1] for coord in coordinates]
    return [min(lngs), min(lats), max(lngs), max(lats)]


def merge_section_polylines(encoded_polylines: list[str]) -> dict:
    """Decode and merge one or more route section polylines into one GeoJSON LineString payload."""
    if not encoded_polylines:
        raise PolylineDecodeError('Route has no section polylines to decode.')

    merged: list[list[float]] = []
    for encoded in encoded_polylines:
        section_coords = decode_here_polyline(encoded)
        if merged and section_coords and merged[-1] == section_coords[0]:
            merged.extend(section_coords[1:])
        else:
            merged.extend(section_coords)

    return {
        'coordinates': merged,
        'bbox': compute_bbox(merged),
        'point_count': len(merged),
    }
