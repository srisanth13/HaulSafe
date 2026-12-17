from django.conf import settings
from django.contrib import admin
from django.http import HttpResponse
from django.urls import include, path, re_path
from django.views import View


class FrontendAppView(View):
    """Serve the built React/Vite SPA index.html for single-service Render hosting."""

    def get(self, request, *args, **kwargs):
        index_file = settings.FRONTEND_DIST_DIR / 'index.html'
        if not index_file.exists():
            return HttpResponse(
                'HaulSafe frontend build not found. Run "npm run build" in frontend/.',
                status=404,
                content_type='text/plain',
            )
        return HttpResponse(
            index_file.read_text(encoding='utf-8'),
            content_type='text/html; charset=utf-8',
        )


urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/', include('routing.urls')),
    re_path(r'^(?!api/|admin/|static/).*$', FrontendAppView.as_view(), name='frontend-app'),
]
