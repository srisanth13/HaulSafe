import { CheckCircle2, Loader2, Search, X } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { autosuggestLocation } from '../api/routingApi';
import type { GeocodeCandidate, LocationInput } from '../types/routing';

interface LocationAutocompleteProps {
  id: string;
  label: string;
  icon: ReactNode;
  placeholder?: string;
  value: string;
  selectedLocation: LocationInput | null;
  onTextChange: (text: string) => void;
  onSelectLocation: (loc: LocationInput) => void;
  onClear: () => void;
}

const DEBOUNCE_MS = 300;

export function LocationAutocomplete({
  id,
  label,
  icon,
  placeholder = 'City, address, ZIP, or landmark',
  value,
  selectedLocation,
  onTextChange,
  onSelectLocation,
  onClear,
}: LocationAutocompleteProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<GeocodeCandidate[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      abortRef.current?.abort();
    };
  }, []);

  function triggerSearch(query: string) {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    abortRef.current?.abort();

    const trimmed = query.trim();
    if (!trimmed) {
      setSuggestions([]);
      setLoading(false);
      setError(null);
      setOpen(false);
      return;
    }

    setOpen(true);
    setLoading(true);
    setError(null);
    setActiveIndex(-1);

    const seq = ++requestSeqRef.current;
    debounceTimerRef.current = window.setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const results = await autosuggestLocation(trimmed, controller.signal, 6);
        if (seq !== requestSeqRef.current) return;
        setSuggestions(results);
        setLoading(false);
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setSuggestions([]);
        setLoading(false);
        setError(err instanceof Error ? err.message : 'Autocomplete lookup failed.');
      }
    }, DEBOUNCE_MS);
  }

  function handleSelect(item: GeocodeCandidate) {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    abortRef.current?.abort();
    requestSeqRef.current += 1;
    setOpen(false);
    setSuggestions([]);
    setLoading(false);
    setError(null);
    onSelectLocation({
      lat: item.lat,
      lng: item.lng,
      label: item.label,
    });
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!open) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      }
    } else if (e.key === 'Enter' && activeIndex >= 0 && activeIndex < suggestions.length) {
      e.preventDefault();
      handleSelect(suggestions[activeIndex]);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActiveIndex(-1);
    }
  }

  const isLocked = selectedLocation?.lat != null && selectedLocation?.lng != null;

  return (
    <div className="field-group" ref={containerRef}>
      <div className="autocomplete-label-row">
        <label htmlFor={id} className="field-label">
          {icon} {label}
        </label>
        {isLocked && (
          <span
            className="coord-lock-pill"
            title={`Coordinates locked: ${selectedLocation.lat!.toFixed(4)}, ${selectedLocation.lng!.toFixed(4)}`}
          >
            <CheckCircle2 size={11} />
            {selectedLocation.lat!.toFixed(3)}, {selectedLocation.lng!.toFixed(3)}
          </span>
        )}
      </div>

      <div className="autocomplete-input-wrap">
        <Search size={14} className="input-leading-icon" aria-hidden="true" />
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={`${id}-listbox`}
          value={value}
          placeholder={placeholder}
          className="autocomplete-input"
          onChange={(e) => {
            const nextText = e.target.value;
            onTextChange(nextText);
            triggerSearch(nextText);
          }}
          onKeyDown={handleKeyDown}
        />
        {loading && <Loader2 size={14} className="input-spin-icon" aria-label="Searching" />}
        {value.length > 0 && (
          <button
            type="button"
            className="input-clear-btn"
            aria-label={`Clear ${label}`}
            onClick={() => {
              if (debounceTimerRef.current !== null) {
                window.clearTimeout(debounceTimerRef.current);
              }
              abortRef.current?.abort();
              requestSeqRef.current += 1;
              setSuggestions([]);
              setOpen(false);
              setLoading(false);
              setError(null);
              onClear();
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>

      {open && (
        <div className="autocomplete-dropdown" id={`${id}-listbox`} role="listbox">
          {loading && <div className="autocomplete-status">Searching locations...</div>}
          {!loading && error && (
            <div className="autocomplete-status autocomplete-error" role="alert">
              {error}
            </div>
          )}
          {!loading && !error && suggestions.length === 0 && (
            <div className="autocomplete-status">
              No matching locations found for &ldquo;{value.trim()}&rdquo;.
            </div>
          )}
          {!loading &&
            !error &&
            suggestions.map((item, idx) => {
              const regionParts = [item.address.city, item.address.state, item.address.country]
                .filter(Boolean)
                .join(', ');
              return (
                <button
                  key={item.id ?? `${item.lat}-${item.lng}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIndex}
                  className={`autocomplete-option ${idx === activeIndex ? 'active' : ''}`}
                  onClick={() => handleSelect(item)}
                >
                  <span className="suggestion-title">{item.title || item.label}</span>
                  {regionParts && <span className="suggestion-region">{regionParts}</span>}
                  {item.address.label && item.address.label !== item.title && (
                    <span className="suggestion-coords">{item.address.label}</span>
                  )}
                </button>
              );
            })}
        </div>
      )}
    </div>
  );
}
