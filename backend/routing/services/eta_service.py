from datetime import datetime, timedelta, timezone
from typing import Any


def calculate_checkpoint_etas(
    checkpoints: list[dict[str, Any]],
    departure_time: datetime,
    duration_seconds: int,
) -> list[dict[str, Any]]:
    """
    Calculate each checkpoint's ETA from departure_time + duration proportional to distance.
    Stores canonical UTC timestamps while preserving timezone-aware local display info.
    """
    if departure_time.tzinfo is None:
        aware_departure = departure_time.replace(tzinfo=timezone.utc)
    else:
        aware_departure = departure_time

    local_tz = aware_departure.tzinfo or timezone.utc
    departure_utc = aware_departure.astimezone(timezone.utc)
    safe_duration = max(0, int(duration_seconds))

    enriched: list[dict[str, Any]] = []
    for cp in checkpoints:
        ratio = max(0.0, min(1.0, float(cp['progress_ratio'])))
        elapsed_seconds = int(round(safe_duration * ratio))
        eta_utc = departure_utc + timedelta(seconds=elapsed_seconds)
        eta_local = eta_utc.astimezone(local_tz)

        offset = eta_local.utcoffset()
        if offset is None or offset == timedelta(0):
            tz_label = 'UTC'
        else:
            total_mins = int(offset.total_seconds() // 60)
            sign = '+' if total_mins >= 0 else '-'
            abs_mins = abs(total_mins)
            tz_label = f'UTC{sign}{abs_mins // 60:02d}:{abs_mins % 60:02d}'

        enriched.append(
            {
                **cp,
                'elapsed_seconds': elapsed_seconds,
                'eta_utc': eta_utc.strftime('%Y-%m-%dT%H:%M:%SZ'),
                'eta_local': eta_local.isoformat(),
                'eta_display': f"{eta_local.strftime('%b %d, %I:%M %p')} ({tz_label})",
                'timezone': tz_label,
            }
        )

    return enriched
