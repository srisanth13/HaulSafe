# HaulSafe — Weather-Aware Truck Routing

HaulSafe is a full-stack weather-aware truck routing and dispatch decision-support web application built for commercial freight planning. Given an origin, destination, truck profile preset (Tractor-Trailer, Box Truck, or Custom dimensions/empty weight), cargo load weight, avoidance preferences (tolls, highways, ferries), departure date/time, and checkpoint spacing, HaulSafe computes up to three truck-legal routes via HERE Routing API v8, fetches 0–48-hour hourly Open-Meteo weather forecasts (wind, wind gusts, rain, showers, snowfall, visibility) at road-geometry checkpoints, scores segment-level weather and cargo-load risks, visualizes crisp route risk overlays on MapLibre GL, and provides a **Drive / Wait** decision dashboard with route comparison, checkpoint weather tables, risk timeline charts, and live alerts.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, MapLibre GL, Vitest + React Testing Library
- **Backend**: Django 6, Django REST Framework, `flexpolyline`, `whitenoise`, `gunicorn`
- **Routing & Geocoding**: HERE Geocoding API v1 & HERE Routing API v8 (`transportMode=truck`)
- **Weather**: Open-Meteo Forecast API (`wind_speed_10m`, `wind_gusts_10m`, `rain`, `showers`, `snowfall`, `visibility` in `mph` / `inch` / `m`, `timezone=UTC`)
- **Hosting Targets**: Render (Django API) & Vercel (React/Vite SPA)

---

## Key Features

- **Smart Location Autocomplete & Map Selection**: Debounced HERE Autosuggest (`/api/autosuggest/`), keyboard navigation, plus interactive map pin dropping, reverse-geocoding (`/api/reverse-geocode/`), and draggable green Origin, red Destination, and blue Waypoint markers.
- **Truck-Specific Routing**: Tractor-Trailer, Box Truck, and Custom vehicle presets (height, width, length, empty weight, axle count), cargo weight unit conversion (`lb`, `kg`, `short_tons`, `metric_tonnes`), avoidance options (tolls, highways, ferries), and multi-select routing preferences (`safest`, `fastest`, `prefer_highways`, `avoid_city_congestion`, `balanced`).
- **Up to 3 Alternative Truck Routes**: HERE Routing API v8 (`alternatives=2`) with automatic pass-through via-point fallback and near-duplicate filtering.
- **0–48h Weather Intelligence & Risk Scoring**: `0.1°` spatial grid batching + 15-minute caching + bounded retries (`OpenMeteoWeatherService`), exact Spotter wind/rain/snow/cargo-load risk thresholds, segment-level heatmap overlays, and interactive 0–48h forecast slider.
- **Professional Logistics Dashboard**: Collapsible left sidebar with 5 analytics tabs (**Route Comparison**, **Checkpoints**, **Risk Timeline**, **Alerts**, **Facilities**), **Drive / Wait** decision panel, **Standard / Satellite / Terrain / Hybrid** basemaps, live HERE Traffic overlay, and Dark / Light themes.

---

## System Architecture & Data Flow

```text
React + MapLibre GL (Vercel)
   │  POST /api/plan  { origin, destination, departure, load_weight, spacing }
   ▼
Django REST Framework (Render)
   ├─► 1. HereClient (backend/routing/here_client.py)
   │      ├─ Geocodes string addresses via HERE Geocoding v1
   │      ├─ Computes gross weight = (35,000 lb empty + cargo_weight_lb) -> kg
   │      ├─ Requests up to 3 truck routes (alternatives=2 + pass-through via-point fallback)
   │      └─ Decodes HERE Flexible Polylines -> GeoJSON [lng, lat] (polyline.py)
   ├─► 2. Checkpoint & ETA Services (checkpoint_service.py, eta_service.py)
   │      ├─ Generates Start, every 10/25/50 mi waypoints, and Destination along road geometry
   │      └─ Calculates proportional ETAs (stored in UTC; local timezone offset preserved)
   ├─► 3. OpenMeteoWeatherService (weather_service.py)
   │      ├─ Deduplicates & caches rounded coordinates (15 min TTL)
   │      ├─ Batches uncached coordinates to Open-Meteo (mph, inch, UTC)
   │      └─ Matches nearest UTC forecast hour; computes rainfall = rain + showers
   └─► 4. Risk Scoring & Ranking (risk_service.py)
          ├─ Scores wind, rain, snow, and cargo-weight-only load restrictions (0..4)
          ├─ Segment risk = max(start_cp, end_cp); computes miles by risk & weighted avg
          └─ Ranks routes by (No Travel mi, Severe mi, High mi, weighted avg, duration)
```

---

## Project Structure

```text
Spotter/
├── backend/
│   ├── haulsafe/                  # Django settings, WSGI/ASGI, root URLs
│   ├── routing/
│   │   ├── services/
│   │   │   ├── checkpoint_service.py
│   │   │   ├── eta_service.py
│   │   │   ├── weather_service.py
│   │   │   └── risk_service.py
│   │   ├── exceptions.py          # Typed domain & HTTP error mapping
│   │   ├── here_client.py         # HERE Geocoding v1, Routing v8 & via-point fallback
│   │   ├── polyline.py            # HERE Flexible Polyline decoder -> GeoJSON [lng, lat]
│   │   ├── serializers.py         # Request validation & 35,000 lb tare calculation
│   │   ├── views.py               # /api/health/, /api/geocode/, /api/plan
│   │   ├── tests.py               # Phase 1 tests
│   │   ├── test_phase2.py         # Phase 2 checkpoint, ETA & Open-Meteo tests
│   │   └── test_phase3.py         # Phase 3 threshold & load boundary tests
│   ├── .env.example
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── api/routingApi.ts
│   │   ├── components/            # RouteForm, DriveWaitPanel, RouteList, TruckMap
│   │   ├── types/routing.ts
│   │   └── utils/                 # formatters, heatmap, driveWaitDecision + Vitest suites
│   ├── .env.example
│   ├── vercel.json                # SPA rewrite & security headers
│   └── vite.config.ts
├── render.yaml                    # Render Blueprint for Django API
└── README.md
```

---

## Local Development Setup

### 1. Backend (Django)

1. Copy `backend/.env.example` to `backend/.env` and set `HERE_API_KEY`:
   ```powershell
   Copy-Item backend\.env.example backend\.env
   ```
2. Run migrations, tests, and the development server:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe manage.py migrate
   .\.venv\Scripts\python.exe manage.py test routing --verbosity=2
   .\.venv\Scripts\python.exe manage.py runserver
   ```

### 2. Frontend (React + Vite)

```powershell
cd frontend
npm.cmd install
npm.cmd test
npm.cmd run build
npm.cmd run dev
```

In local development, `VITE_API_BASE_URL` can remain unset so Vite proxies `/api/*` to `http://127.0.0.1:8000`.

---

## API Documentation

### `GET /api/health/`
Returns service readiness and whether `HERE_API_KEY` is configured (never exposes the key):
```json
{
  "status": "ok",
  "service": "haulsafe-api",
  "phase": 3,
  "here_api_configured": true
}
```

### `GET /api/geocode/?q=Chicago,%20IL&limit=5`
Proxies address lookup to HERE Geocoding API v1 and returns normalized `[lat, lng]` candidates.

### `POST /api/plan`
Computes up to 3 ranked truck routes with checkpoints, ETAs, Open-Meteo weather, risk scores, and Drive/Wait recommendation.

**Request:**
```json
{
  "origin": "Chicago, IL",
  "destination": "Denver, CO",
  "departure": "2026-12-20T08:00:00-06:00",
  "load_weight": 20000,
  "spacing": 25
}
```

**Response (abbreviated):**
```json
{
  "origin": { "label": "Chicago, IL", "lat": 41.8781, "lng": -87.6298, "source": "here_geocode" },
  "destination": { "label": "Denver, CO", "lat": 39.7392, "lng": -104.9903, "source": "here_geocode" },
  "routes": [
    {
      "id": "r1-1",
      "rank": 1,
      "label": "I-80 W",
      "source": "here_primary",
      "summary": { "duration_seconds": 52000, "length_meters": 1615000 },
      "geometry": { "type": "LineString", "coordinates": [[-87.6298, 41.8781], [-104.9903, 39.7392]] },
      "checkpoints": [
        {
          "index": 0,
          "kind": "origin",
          "distance_miles": 0.0,
          "eta_utc": "2026-12-20T14:00:00Z",
          "eta_local": "2026-12-20T08:00:00-06:00",
          "weather": { "wind_speed_mph": 12.4, "rain_in": 0.0, "showers_in": 0.0, "rainfall_in": 0.0, "snowfall_in": 0.0 },
          "risk": { "level": 0, "label": "Low" }
        }
      ],
      "segments": [
        { "index": 0, "start_mile": 0.0, "end_mile": 25.0, "risk_level": 0, "risk_label": "Low" }
      ],
      "risk_summary": {
        "max_risk_level": 0,
        "max_risk_label": "Low",
        "weighted_avg_risk": 0.0,
        "no_travel_miles": 0.0,
        "severe_miles": 0.0,
        "high_miles": 0.0
      }
    }
  ],
  "meta": {
    "empty_truck_weight_lb": 35000,
    "cargo_weight_lb": 20000.0,
    "total_weight_lb": 55000.0,
    "gross_weight_kg": 24948,
    "departure_time": "2026-12-20T08:00:00-06:00",
    "checkpoint_spacing_miles": 25,
    "recommendation": { "recommended_route_id": "r1-1", "should_wait": false, "warning": null }
  }
}
```

---

## Deployment Instructions

### Backend on Render
1. Push this repository to GitHub/GitLab.
2. Create a new **Blueprint** or **Web Service** on Render pointing to `render.yaml` (root directory: `backend`).
3. Set the required secret environment variables in Render:
   - `HERE_API_KEY`: Your HERE Platform API key
   - `CORS_ALLOWED_ORIGINS`: Your Vercel production URL (e.g. `https://haulsafe.vercel.app`)
   - `DJANGO_SECRET_KEY`: Auto-generated by `render.yaml` (or set manually)
4. Render runs:
   - Build: `pip install -r requirements.txt && python manage.py collectstatic --noinput && python manage.py migrate --noinput`
   - Start: `gunicorn haulsafe.wsgi:application --bind 0.0.0.0:$PORT --workers 2 --timeout 60`
   - Health check: `/api/health/`

### Frontend on Vercel
1. Import the repository in Vercel with **Root Directory** set to `frontend`.
2. Framework preset: **Vite** (`npm run build`, output directory `dist`).
3. Set environment variable in Vercel:
   - `VITE_API_BASE_URL`: Your deployed Render backend URL (e.g. `https://haulsafe-api.onrender.com`, no trailing slash).
4. `frontend/vercel.json` handles SPA rewrites and security headers.

---

## Testing Summary & Known Limitations

- **Backend Unit & Integration Tests**: 46 Django tests (`routing/tests.py`, `routing/test_phase2.py`, `routing/test_phase3.py`, `routing/test_enhancements.py`, `routing/test_advanced.py`) covering polyline decoding, validation, HERE truck routing + via-point fallback, checkpoint interpolation, ETA UTC/timezone math, Open-Meteo unit/coverage checks, 115-checkpoint batching/caching/retry handling, exact risk/load boundaries, multi-select routing preferences, POIs, and traffic parsing. *(External HTTP calls in unit tests are mocked.)*
- **Frontend Tests**: 31 Vitest + React Testing Library tests (`App.test.tsx`, `LocationAutocomplete.test.tsx`, `TruckMap.test.tsx`, `heatmap.test.ts`, `driveWaitDecision.test.ts`, `forecastTimeline.test.ts`).
- **Known Limitations**:
  - Live HERE API routing requires a valid `HERE_API_KEY` in `backend/.env` (or Render env vars).
  - Open-Meteo forecasts cover a finite horizon (~7–16 days); departure dates or +0..48h slider offsets outside that window are marked unavailable rather than assuming Low risk.
  - Fuel cost values in the Route Comparison table are **estimates** computed from route distance and user-configurable MPG / diesel price (`6.5 MPG` and `$3.85/gal` defaults); toll cost is displayed as `N/A` unless returned by the routing provider.
  - WebGL MapLibre rendering is verified via TypeScript/Vite build and mocked `maplibre-gl` unit tests in `jsdom`, plus live browser testing when local servers are running.

---

## 5–10 Minute Loom Walkthrough Script & Checklist

### Demonstration Checklist
- [ ] Application introduction & architecture overview
- [ ] Origin & destination selection (autocomplete + map pin selection)
- [ ] Truck profile, dimensions, & cargo load configuration
- [ ] Route generation (up to 3 truck-legal alternatives)
- [ ] Checkpoint weather sampling (10 / 25 / 50 mi spacing & ETAs)
- [ ] Exact Spotter risk calculations & cargo-load thresholds
- [ ] Route recommendation priority & transparent explanation
- [ ] Corridor weather risk heatmap & legend
- [ ] Interactive 0–48-hour forecast slider
- [ ] Map styles (Standard, Satellite, Terrain, Hybrid) & sidebar/theme controls
- [ ] Final **Drive / Wait** decision & disclaimer

### Walkthrough Script (~6–8 minutes)
1. **Application Introduction (45s)**: Introduce **HaulSafe**, a weather-aware truck routing and dispatch decision-support app built with React + TypeScript + MapLibre GL (`frontend/`) and Django REST Framework (`backend/`), proxying HERE Routing v8 / Geocoding and Open-Meteo with keys kept strictly in `backend/.env`.
2. **Origin & Destination Selection (45s)**: Type `"chi"` in Origin to show debounced HERE Autosuggest (no auto-select), select `Chicago, IL`, then demonstrate `Set Destination` / `Add Waypoint` map-click selection and draggable markers synchronized with the form.
3. **Truck & Cargo Configuration (45s)**: Show the **Standard Tractor-Trailer** preset (editable height, width, length, `35,000 lb` empty weight, 5 axles), set **Cargo Load Weight** to `25,000 lb` (displaying `60,000 lb` gross weight for HERE while keeping `25,000 lb` cargo separate for wind-load rules), set `25 miles` checkpoint spacing, and select routing preferences.
4. **Route Generation & Three Alternatives (45s)**: Click **Plan Truck Routes** and explain how HERE Routing v8 (`transportMode=truck`, `alternatives=2` + pass-through via-point fallback) returns up to 3 distinct truck-legal routes with emerald casing on the recommended route.
5. **Checkpoint Weather & ETAs (45s)**: Click a checkpoint marker on the map and open the **Checkpoints** tab in the left sidebar to show distance from origin, proportional timezone-aware ETA, wind speed/gusts, rainfall (`rain + showers`), snowfall, visibility, and driving risk factors.
6. **Risk Calculations & Route Recommendation (60s)**: Open **Route Comparison**, **Risk Timeline**, and **Alerts** to walk through the exact Spotter wind/rain/snow/cargo-load thresholds, segment worst-endpoint scoring, and the 4-step recommendation priority (Fewest Severe mi → Fewest High mi → Lowest avg risk → Shortest travel time, excluding any `No Travel` route).
7. **Weather Heatmap & 0–48h Forecast Slider (45s)**: Toggle **Risk Heatmap** and scrub the **0–48h Forecast Slider** (`+6h`, `+12h`, `+24h`) to demonstrate live client-side updates across checkpoint risk, alerts, heatmap segments, and the Drive/Wait decision without re-querying Open-Meteo.
8. **Map Styles, Traffic & UI Controls (45s)**: Switch between **Standard**, **Satellite**, **Terrain**, and **Hybrid** views (showing routes/checkpoints stay crisp above imagery), toggle **Live Traffic**, toggle **Dark / Light** theme, and collapse/reopen the left sidebar.
9. **Final Drive / Wait Decision & Wrap-Up (30s)**: Review the **Drive / Wait** summary card and decision-support disclaimer, summarize the automated test coverage (46 backend + 31 frontend tests), and note Render + Vercel deployment configuration.
