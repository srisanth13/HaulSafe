import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Flag,
  Merge,
  Navigation,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DriverGpsPosition, TripTrackingStatus, TruckRoute } from '../types/routing';
import {
  evaluateNavigationState,
  formatNavDistance,
  isSpeechSynthesisSupported,
  speakNavigationCue,
} from '../utils/navigationEngine';

interface NavigationAssistantProps {
  route: TruckRoute | null;
  enabled: boolean;
  voiceEnabled: boolean;
  tripStatus: TripTrackingStatus;
  driverPosition: DriverGpsPosition | null;
  gpsError: string | null;
  onToggleVoice: () => void;
  onDisableNavigation: () => void;
}

function ManoeuvreIcon({ action, direction }: { action: string; direction?: string | null }) {
  const dir = (direction ?? '').toLowerCase();
  const act = action.toLowerCase();
  if (act === 'arrive') return <Flag size={20} />;
  if (act === 'roundaboutenter' || act === 'roundaboutexit' || act === 'uturn') {
    return <RotateCcw size={20} />;
  }
  if (act === 'merge' || act === 'exit' || act === 'ramp') {
    return <Merge size={20} />;
  }
  if (dir.includes('left')) return <ArrowLeft size={20} />;
  if (dir.includes('right')) return <ArrowRight size={20} />;
  return <ArrowUp size={20} />;
}

export function NavigationAssistant({
  route,
  enabled,
  voiceEnabled,
  tripStatus,
  driverPosition,
  gpsError,
  onToggleVoice,
  onDisableNavigation,
}: NavigationAssistantProps) {
  const [minimized, setMinimized] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const lastSpokenKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setStepIndex(0);
    lastSpokenKeyRef.current = null;
  }, [route?.id, enabled]);

  const nav = evaluateNavigationState(route, driverPosition, stepIndex);

  useEffect(() => {
    if (nav.activeIndex !== stepIndex) {
      setStepIndex(nav.activeIndex);
    }
  }, [nav.activeIndex, stepIndex]);

  useEffect(() => {
    if (!enabled || !voiceEnabled || !nav.hasManoeuvres || !nav.speechKey || !nav.spokenText) {
      return;
    }
    if (lastSpokenKeyRef.current === nav.speechKey) {
      return;
    }
    if (speakNavigationCue(nav.spokenText)) {
      lastSpokenKeyRef.current = nav.speechKey;
    }
  }, [enabled, voiceEnabled, nav.hasManoeuvres, nav.speechKey, nav.spokenText]);

  if (!enabled || !route) return null;

  if (hidden) {
    return (
      <button
        type="button"
        className="nav-restore-pill"
        onClick={() => setHidden(false)}
        aria-label="Restore navigation panel"
        title="Restore navigation panel"
      >
        <Navigation size={14} /> Restore Navigation
      </button>
    );
  }

  const speechSupported = isSpeechSynthesisSupported();

  return (
    <section
      className={`nav-assistant-card ${minimized ? 'minimized' : ''}`}
      aria-label="Turn-by-Turn Navigation Assistant"
    >
      <div className="nav-assistant-topbar">
        <div className="nav-assistant-title">
          <Navigation size={14} className="brand-icon" />
          <strong>Truck Navigation</strong>
          <span className="nav-voice-badge">
            {!speechSupported
              ? 'Text Only'
              : voiceEnabled
                ? 'Voice ON'
                : 'Muted'}
          </span>
        </div>
        <div className="nav-assistant-actions">
          <button
            type="button"
            className="icon-header-btn"
            onClick={onToggleVoice}
            aria-label={voiceEnabled ? 'Mute voice guidance' : 'Enable voice guidance'}
            title={voiceEnabled ? 'Mute voice guidance' : 'Enable voice guidance'}
          >
            {voiceEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          <button
            type="button"
            className="icon-header-btn"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? 'Expand navigation panel' : 'Minimize navigation panel'}
            title={minimized ? 'Expand navigation panel' : 'Minimize navigation panel'}
          >
            {minimized ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          <button
            type="button"
            className="icon-header-btn"
            onClick={() => setHidden(true)}
            aria-label="Hide navigation panel"
            title="Hide navigation panel"
          >
            <EyeOff size={14} />
          </button>
          <button
            type="button"
            className="icon-header-btn"
            onClick={onDisableNavigation}
            aria-label="Disable navigation"
            title="Disable navigation"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!nav.hasManoeuvres ? (
        <div className="nav-unavailable" role="status">
          Turn-by-turn manoeuvre data unavailable for this route. Weather monitoring and GPS
          tracking remain active.
        </div>
      ) : nav.arrived ? (
        <div className="nav-arrived-banner" role="status">
          <Flag size={18} />
          <span>You have arrived at your destination.</span>
        </div>
      ) : (
        <>
          <div className="nav-primary-cue">
            <div className="nav-dir-icon">
              <ManoeuvreIcon
                action={nav.currentManoeuvre?.action ?? ''}
                direction={nav.currentManoeuvre?.direction}
              />
            </div>
            <div className="nav-cue-text">
              <div className="nav-dist-road">
                <span className="nav-distance">
                  {formatNavDistance(nav.distanceToNextMeters)}
                </span>
                {nav.roadName && <span className="nav-road">{nav.roadName}</span>}
              </div>
              <div className="nav-instruction">{nav.currentManoeuvre?.instruction}</div>
            </div>
          </div>

          {!minimized && (
            <>
              <div className="nav-meta-row">
                <span>Progress: {nav.progressPercent}%</span>
                <span>
                  Remaining:{' '}
                  {nav.remainingMiles !== null ? `${nav.remainingMiles.toFixed(1)} mi` : '—'}
                </span>
                {nav.etaText && <span>ETA: {nav.etaText}</span>}
              </div>

              {nav.nextManoeuvre && (
                <div className="nav-next-step">
                  Then: {nav.nextManoeuvre.instruction}
                </div>
              )}

              {(tripStatus !== 'active' || gpsError) && (
                <div className="nav-gps-note" role="status">
                  {gpsError
                    ? gpsError
                    : 'Start or resume Live GPS to auto-advance manoeuvres as you drive.'}
                </div>
              )}

              <div className="nav-disclaimer">
                Navigation assistance only; does not replace a certified truck GPS or official road
                signs.
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
