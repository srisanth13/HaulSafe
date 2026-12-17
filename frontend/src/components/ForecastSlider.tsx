import { Clock3, Database } from 'lucide-react';
import type { RoutePlanResponse } from '../types/routing';

interface ForecastSliderProps {
  plan: RoutePlanResponse | null;
  offsetHours: number;
  onChangeOffset: (hours: number) => void;
}

const PRESET_HOURS = [0, 6, 12, 24, 36, 48] as const;

export function ForecastSlider({
  plan,
  offsetHours,
  onChangeOffset,
}: ForecastSliderProps) {
  if (!plan || plan.routes.length === 0) return null;

  const weatherMeta = plan.meta.weather;
  const maxHours = weatherMeta?.forecast_horizon_hours ?? 48;
  const fetchedLabel = weatherMeta?.fetched_at_utc
    ? new Date(weatherMeta.fetched_at_utc).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <section className="forecast-slider-panel" aria-label="0 to 48 hour forecast slider">
      <div className="forecast-slider-header">
        <span className="forecast-title">
          <Clock3 size={14} /> Forecast Window: <strong>+{offsetHours}h</strong>
          {offsetHours === 0 ? ' (Departure)' : ' from Departure'}
        </span>
        {fetchedLabel && (
          <span
            className="freshness-pill"
            title={
              weatherMeta?.warning ||
              `Open-Meteo fetched at ${weatherMeta?.fetched_at_utc} (${weatherMeta?.cache_hits ?? 0} cache hits)`
            }
          >
            <Database size={11} />{' '}
            {weatherMeta?.status === 'unavailable'
              ? 'Weather unavailable'
              : weatherMeta?.status === 'stale'
                ? `Cached ${fetchedLabel}`
                : weatherMeta?.status === 'partial'
                  ? `Partial · ${fetchedLabel}`
                  : fetchedLabel}
            {weatherMeta?.status === 'ok' &&
            typeof weatherMeta?.cache_hits === 'number' &&
            weatherMeta.cache_hits > 0
              ? ` · ${weatherMeta.cache_hits} cached`
              : ''}
          </span>
        )}
      </div>

      <input
        type="range"
        min={0}
        max={maxHours}
        step={1}
        value={offsetHours}
        aria-label="Forecast offset hours"
        className="forecast-range-input"
        onChange={(e) => onChangeOffset(Number(e.target.value))}
      />

      <div className="forecast-presets">
        {PRESET_HOURS.map((hr) => (
          <button
            key={hr}
            type="button"
            className={`preset-chip ${offsetHours === hr ? 'active' : ''}`}
            onClick={() => onChangeOffset(hr)}
          >
            +{hr}h
          </button>
        ))}
      </div>
    </section>
  );
}
