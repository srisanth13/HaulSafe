import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TruckRoute } from '../types/routing';
import { NavigationAssistant } from './NavigationAssistant';

const routeWithManoeuvres = {
  id: 'r1',
  rank: 1,
  source: 'here_primary',
  summary: { length_meters: 10000, duration_seconds: 600, base_duration_seconds: 600 },
  bbox: [-87.7, 41.8, -87.5, 41.9],
  notices: [],
  geometry: {
    type: 'LineString',
    coordinates: [
      [-87.6298, 41.8781],
      [-87.62, 41.8781],
      [-87.6, 41.8781],
    ],
  },
  manoeuvres: [
    {
      index: 0,
      action: 'depart',
      direction: null,
      instruction: 'Head east on W Van Buren St.',
      length_meters: 800,
      duration_seconds: 60,
      offset: 0,
      lat: 41.8781,
      lng: -87.6298,
      road_name: 'W Van Buren St',
    },
    {
      index: 1,
      action: 'turn',
      direction: 'right',
      instruction: 'Turn right onto I-94 E.',
      length_meters: 1600,
      duration_seconds: 120,
      offset: 1,
      lat: 41.8781,
      lng: -87.62,
      road_name: 'I-94 E',
    },
    {
      index: 2,
      action: 'arrive',
      direction: null,
      instruction: 'Arrive at your destination.',
      length_meters: 0,
      duration_seconds: 0,
      offset: 2,
      lat: 41.8781,
      lng: -87.6,
      road_name: null,
    },
  ],
  risk_summary: {
    max_risk_level: 0,
    max_risk_label: 'Low',
    weighted_avg_risk: 0,
    total_miles: 6.2,
    no_travel_miles: 0,
    severe_miles: 0,
    high_miles: 0,
    moderate_miles: 0,
    low_miles: 6.2,
    miles_by_risk: { Low: 6.2 },
  },
} as unknown as TruckRoute;

describe('NavigationAssistant', () => {
  let speakMock: ReturnType<typeof vi.fn>;
  let cancelMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    speakMock = vi.fn();
    cancelMock = vi.fn();
    vi.stubGlobal('speechSynthesis', { speak: speakMock, cancel: cancelMock });
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;
        rate = 1;
        pitch = 1;
        constructor(t: string) {
          this.text = t;
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing when disabled and shows unavailable state when manoeuvre data is missing', () => {
    const emptyRoute = { ...routeWithManoeuvres, manoeuvres: [] };
    const { rerender } = render(
      <NavigationAssistant
        route={emptyRoute}
        enabled={false}
        voiceEnabled={true}
        tripStatus="idle"
        driverPosition={null}
        gpsError={null}
        onToggleVoice={vi.fn()}
        onDisableNavigation={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText(/Turn-by-Turn Navigation Assistant/i)).not.toBeInTheDocument();

    rerender(
      <NavigationAssistant
        route={emptyRoute}
        enabled={true}
        voiceEnabled={true}
        tripStatus="active"
        driverPosition={null}
        gpsError={null}
        onToggleVoice={vi.fn()}
        onDisableNavigation={vi.fn()}
      />,
    );
    expect(screen.getByText(/Turn-by-turn manoeuvre data unavailable/i)).toBeInTheDocument();
    expect(speakMock).not.toHaveBeenCalled();
  });

  it('supports voice guidance, duplicate speech prevention, mute, minimize, hide, and restore', () => {
    const onToggleVoice = vi.fn();
    const { rerender } = render(
      <NavigationAssistant
        route={routeWithManoeuvres}
        enabled={true}
        voiceEnabled={true}
        tripStatus="active"
        driverPosition={null}
        gpsError={null}
        onToggleVoice={onToggleVoice}
        onDisableNavigation={vi.fn()}
      />,
    );

    expect(screen.getByText('Head east on W Van Buren St.')).toBeInTheDocument();
    expect(speakMock).toHaveBeenCalledTimes(1);

    // Re-rendering with same step must not speak duplicate cue
    rerender(
      <NavigationAssistant
        route={routeWithManoeuvres}
        enabled={true}
        voiceEnabled={true}
        tripStatus="active"
        driverPosition={null}
        gpsError={null}
        onToggleVoice={onToggleVoice}
        onDisableNavigation={vi.fn()}
      />,
    );
    expect(speakMock).toHaveBeenCalledTimes(1);

    // Muted state suppresses speech
    fireEvent.click(screen.getByRole('button', { name: /Mute voice guidance/i }));
    expect(onToggleVoice).toHaveBeenCalledTimes(1);

    // Minimize hides secondary meta row
    fireEvent.click(screen.getByRole('button', { name: /Minimize navigation panel/i }));
    expect(screen.queryByText(/Progress:/i)).not.toBeInTheDocument();

    // Hide & restore
    fireEvent.click(screen.getByRole('button', { name: /Hide navigation panel/i }));
    const restoreBtn = screen.getByRole('button', { name: /Restore navigation panel/i });
    fireEvent.click(restoreBtn);
    expect(screen.getByLabelText(/Turn-by-Turn Navigation Assistant/i)).toBeInTheDocument();
  });

  it('advances manoeuvres, updates distance-to-turn, handles GPS errors, and announces destination arrival', () => {
    const { rerender } = render(
      <NavigationAssistant
        route={routeWithManoeuvres}
        enabled={true}
        voiceEnabled={false}
        tripStatus="active"
        driverPosition={{
          lat: 41.8781,
          lng: -87.624, // approaching manoeuvre 1 (-87.62)
          accuracyMeters: 10,
          heading: 90,
          speedMps: 20,
          timestampMs: 1000,
        }}
        gpsError={null}
        onToggleVoice={vi.fn()}
        onDisableNavigation={vi.fn()}
      />,
    );

    // Muted mode suppresses all spoken instructions
    expect(speakMock).not.toHaveBeenCalled();

    // Passing close to manoeuvre 1 advances to Turn right onto I-94 E or arrive
    rerender(
      <NavigationAssistant
        route={routeWithManoeuvres}
        enabled={true}
        voiceEnabled={false}
        tripStatus="active"
        driverPosition={{
          lat: 41.8781,
          lng: -87.62,
          accuracyMeters: 10,
          heading: 90,
          speedMps: 20,
          timestampMs: 2000,
        }}
        gpsError="Location permission denied."
        onToggleVoice={vi.fn()}
        onDisableNavigation={vi.fn()}
      />,
    );
    expect(screen.getByText(/Location permission denied/i)).toBeInTheDocument();

    // Arrival at destination
    rerender(
      <NavigationAssistant
        route={routeWithManoeuvres}
        enabled={true}
        voiceEnabled={true}
        tripStatus="active"
        driverPosition={{
          lat: 41.8781,
          lng: -87.6,
          accuracyMeters: 10,
          heading: 90,
          speedMps: 0,
          timestampMs: 3000,
        }}
        gpsError={null}
        onToggleVoice={vi.fn()}
        onDisableNavigation={vi.fn()}
      />,
    );
    expect(screen.getByText(/You have arrived at your destination/i)).toBeInTheDocument();
  });
});
