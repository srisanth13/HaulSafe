from datetime import datetime

from django.utils import timezone
from rest_framework import serializers

EMPTY_TRUCK_WEIGHT_LB = 35000
MAX_CARGO_WEIGHT_LB = 65000
MAX_EMPTY_TRUCK_WEIGHT_LB = 50000
MIN_EMPTY_TRUCK_WEIGHT_LB = 5000
LB_TO_KG = 0.45359237
KG_TO_LB = 2.20462262185
SHORT_TON_TO_LB = 2000.0
METRIC_TONNE_TO_LB = 2204.62262185
CARGO_WEIGHT_UNIT_TO_LB = {
    'lb': 1.0,
    'kg': KG_TO_LB,
    'short_tons': SHORT_TON_TO_LB,
    'metric_tonnes': METRIC_TONNE_TO_LB,
}
CHECKPOINT_SPACING_CHOICES = (10, 25, 50)


class GeocodeQuerySerializer(serializers.Serializer):
    q = serializers.CharField(min_length=2, max_length=200, trim_whitespace=True)
    limit = serializers.IntegerField(min_value=1, max_value=10, required=False, default=5)


class AutosuggestQuerySerializer(serializers.Serializer):
    q = serializers.CharField(min_length=1, max_length=200, trim_whitespace=True)
    lat = serializers.FloatField(min_value=-90.0, max_value=90.0, required=False, default=39.8283)
    lng = serializers.FloatField(min_value=-180.0, max_value=180.0, required=False, default=-98.5795)
    limit = serializers.IntegerField(min_value=1, max_value=10, required=False, default=6)


class ReverseGeocodeQuerySerializer(serializers.Serializer):
    lat = serializers.FloatField(min_value=-90.0, max_value=90.0)
    lng = serializers.FloatField(min_value=-180.0, max_value=180.0)


class PoiSearchRequestSerializer(serializers.Serializer):
    coordinates = serializers.ListField(
        child=serializers.ListField(
            child=serializers.FloatField(),
            min_length=2,
            max_length=2,
        ),
        min_length=2,
    )
    categories = serializers.ListField(
        child=serializers.ChoiceField(
            choices=(
                'truck_stops',
                'rest_areas',
                'restaurants',
                'fuel_stations',
                'weigh_stations',
                'truck_parking',
            )
        ),
        min_length=1,
    )


class TrafficQuerySerializer(serializers.Serializer):
    bbox = serializers.CharField(min_length=7, max_length=120)

    def validate_bbox(self, value: str):
        parts = [p.strip() for p in value.split(',')]
        if len(parts) != 4:
            raise serializers.ValidationError('bbox must be "west,south,east,north".')
        try:
            west, south, east, north = (float(p) for p in parts)
        except ValueError as exc:
            raise serializers.ValidationError('bbox values must be valid numbers.') from exc
        if not (-180 <= west < east <= 180) or not (-90 <= south < north <= 90):
            raise serializers.ValidationError('Invalid bbox coordinate bounds.')
        # Clamp large spans to 4 degrees around center so HERE Traffic v7 bbox limits are respected.
        if (east - west) > 4.0:
            mid_x = (west + east) / 2.0
            west, east = max(-180.0, mid_x - 2.0), min(180.0, mid_x + 2.0)
        if (north - south) > 4.0:
            mid_y = (south + north) / 2.0
            south, north = max(-85.0, mid_y - 2.0), min(85.0, mid_y + 2.0)
        return (west, south, east, north)


class LocationInputSerializer(serializers.Serializer):
    query = serializers.CharField(
        min_length=2, max_length=200, trim_whitespace=True, required=False
    )
    lat = serializers.FloatField(min_value=-90.0, max_value=90.0, required=False)
    lng = serializers.FloatField(min_value=-180.0, max_value=180.0, required=False)
    label = serializers.CharField(max_length=200, trim_whitespace=True, required=False)

    def to_internal_value(self, data):
        if isinstance(data, str):
            data = {'query': data}
        return super().to_internal_value(data)

    def validate(self, attrs):
        has_query = bool(attrs.get('query'))
        has_lat = attrs.get('lat') is not None
        has_lng = attrs.get('lng') is not None

        if has_lat != has_lng:
            raise serializers.ValidationError(
                'Both lat and lng must be provided together when specifying coordinates.'
            )

        if not has_query and not (has_lat and has_lng):
            raise serializers.ValidationError(
                'Provide either a location query string or lat/lng coordinates.'
            )

        return attrs


class TruckProfileSerializer(serializers.Serializer):
    preset = serializers.ChoiceField(
        choices=('tractor_trailer', 'box_truck', 'custom'),
        required=False,
        default='tractor_trailer',
    )
    empty_weight_lb = serializers.FloatField(
        min_value=float(MIN_EMPTY_TRUCK_WEIGHT_LB),
        max_value=float(MAX_EMPTY_TRUCK_WEIGHT_LB),
        required=False,
        default=float(EMPTY_TRUCK_WEIGHT_LB),
    )
    height_m = serializers.FloatField(min_value=1.5, max_value=5.0, required=False)
    width_m = serializers.FloatField(min_value=1.5, max_value=5.0, required=False)
    length_m = serializers.FloatField(min_value=3.0, max_value=30.0, required=False)
    axle_count = serializers.IntegerField(min_value=2, max_value=10, required=False)


class RoutePlanRequestSerializer(serializers.Serializer):
    origin = LocationInputSerializer()
    destination = LocationInputSerializer()
    waypoints = LocationInputSerializer(many=True, required=False, default=list)
    cargo_weight_lb = serializers.FloatField(
        min_value=0.0,
        max_value=float(MAX_CARGO_WEIGHT_LB),
        required=False,
        default=0.0,
    )
    cargo_weight = serializers.FloatField(min_value=0.0, required=False)
    cargo_weight_unit = serializers.ChoiceField(
        choices=('lb', 'kg', 'short_tons', 'metric_tonnes'),
        required=False,
        default='lb',
    )
    truck = TruckProfileSerializer(required=False, default=dict)
    departure_time = serializers.DateTimeField(
        required=False,
        allow_null=True,
        default=None,
    )
    checkpoint_spacing_miles = serializers.ChoiceField(
        choices=CHECKPOINT_SPACING_CHOICES,
        required=False,
        default=25,
    )
    avoid_tolls = serializers.BooleanField(required=False, default=False)
    avoid_highways = serializers.BooleanField(required=False, default=False)
    avoid_ferries = serializers.BooleanField(required=False, default=False)
    routing_preference = serializers.ChoiceField(
        choices=('fastest', 'safest', 'prefer_highways', 'avoid_city_congestion', 'balanced'),
        required=False,
        default='safest',
    )
    routing_preferences = serializers.ListField(
        child=serializers.ChoiceField(
            choices=('fastest', 'safest', 'prefer_highways', 'avoid_city_congestion', 'balanced')
        ),
        required=False,
        default=list,
    )
    max_routes = serializers.IntegerField(
        min_value=1, max_value=3, required=False, default=3
    )

    def to_internal_value(self, data):
        raw_departure_str = None
        if isinstance(data, dict):
            normalized = dict(data)
            if 'load_weight' in normalized and 'cargo_weight_lb' not in normalized:
                normalized['cargo_weight_lb'] = normalized.pop('load_weight')
            if 'departure' in normalized and 'departure_time' not in normalized:
                normalized['departure_time'] = normalized.pop('departure')
            if 'spacing' in normalized and 'checkpoint_spacing_miles' not in normalized:
                normalized['checkpoint_spacing_miles'] = normalized.pop('spacing')
            raw_val = normalized.get('departure_time')
            if isinstance(raw_val, str) and raw_val.strip():
                raw_departure_str = raw_val.strip()
            data = normalized

        validated = super().to_internal_value(data)
        prefs = list(validated.get('routing_preferences') or [])
        if not prefs:
            prefs = [validated.get('routing_preference') or 'safest']
        # Deduplicate preserving order
        deduped_prefs = list(dict.fromkeys(prefs))
        validated['routing_preferences'] = deduped_prefs
        validated['routing_preference'] = deduped_prefs[0]
        if raw_departure_str:
            try:
                parsed = datetime.fromisoformat(raw_departure_str.replace('Z', '+00:00'))
                if parsed.tzinfo is not None:
                    validated['departure_time'] = parsed
            except ValueError:
                pass
        return validated

    def validate_departure_time(self, value):
        if value is None:
            return timezone.now()
        if timezone.is_naive(value):
            return timezone.make_aware(value, timezone.get_current_timezone())
        return value

    def validate(self, attrs):
        origin = attrs['origin']
        destination = attrs['destination']

        if (
            origin.get('query')
            and destination.get('query')
            and origin['query'].strip().lower() == destination['query'].strip().lower()
        ):
            raise serializers.ValidationError(
                'Origin and destination queries must be different locations.'
            )

        if attrs.get('departure_time') is None:
            attrs['departure_time'] = timezone.now()

        truck = attrs.get('truck') or {}
        empty_lb = float(truck.get('empty_weight_lb', EMPTY_TRUCK_WEIGHT_LB))

        if attrs.get('cargo_weight') is not None:
            unit = attrs.get('cargo_weight_unit', 'lb')
            raw_cargo = float(attrs['cargo_weight'])
            cargo_lb = raw_cargo * CARGO_WEIGHT_UNIT_TO_LB[unit]
            if cargo_lb > MAX_CARGO_WEIGHT_LB:
                raise serializers.ValidationError(
                    {
                        'cargo_weight': (
                            f'Converted cargo weight ({cargo_lb:.1f} lb) exceeds maximum '
                            f'{MAX_CARGO_WEIGHT_LB:,} lb.'
                        )
                    }
                )
        else:
            cargo_lb = float(attrs.get('cargo_weight_lb', 0.0))

        total_lb = empty_lb + cargo_lb

        attrs['cargo_weight_lb'] = round(cargo_lb, 2)
        attrs['empty_truck_weight_lb'] = empty_lb
        attrs['total_weight_lb'] = total_lb
        attrs['gross_weight_kg'] = int(round(total_lb * LB_TO_KG))

        return attrs
