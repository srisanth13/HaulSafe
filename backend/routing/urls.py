from django.urls import path

from routing.views import (
    AutosuggestView,
    CorridorPoiSearchView,
    GeocodeView,
    HealthCheckView,
    ReverseGeocodeView,
    TrafficView,
    TruckRoutePlanView,
)

urlpatterns = [
    path('health/', HealthCheckView.as_view(), name='health-check'),
    path('geocode/', GeocodeView.as_view(), name='geocode'),
    path('autosuggest/', AutosuggestView.as_view(), name='autosuggest'),
    path('reverse-geocode/', ReverseGeocodeView.as_view(), name='reverse-geocode'),
    path('pois/', CorridorPoiSearchView.as_view(), name='corridor-pois'),
    path('traffic/', TrafficView.as_view(), name='traffic'),
    path('plan', TruckRoutePlanView.as_view(), name='plan-routes-noslash'),
    path('plan/', TruckRoutePlanView.as_view(), name='plan-routes'),
    path('routes', TruckRoutePlanView.as_view(), name='truck-routes-noslash'),
    path('routes/', TruckRoutePlanView.as_view(), name='truck-routes'),
]
