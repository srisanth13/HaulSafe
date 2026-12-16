import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationAutocomplete } from './LocationAutocomplete';

describe('LocationAutocomplete', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('debounces partial queries ("n", "chi"), never auto-selects, and selects on explicit click', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            id: '1',
            label: 'Chicago, IL, United States',
            title: 'Chicago',
            lat: 41.8781,
            lng: -87.6298,
            result_type: 'locality',
            address: {
              label: 'Chicago, IL, United States',
              city: 'Chicago',
              state: 'IL',
              country: 'United States',
              postal_code: '60601',
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const onTextChange = vi.fn();
    const onSelectLocation = vi.fn();

    function ControlledWrapper() {
      const [val, setVal] = useState('');
      return (
        <LocationAutocomplete
          id="origin-test"
          label="Origin"
          icon={null}
          value={val}
          selectedLocation={null}
          onTextChange={(next) => {
            setVal(next);
            onTextChange(next);
          }}
          onSelectLocation={onSelectLocation}
          onClear={vi.fn()}
        />
      );
    }

    render(<ControlledWrapper />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'c' } });
    fireEvent.change(input, { target: { value: 'ch' } });
    fireEvent.change(input, { target: { value: 'chi' } });

    // Before 300ms debounce, no fetch should fire
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(320);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/autosuggest/?q=chi');
    expect(onSelectLocation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('option'));
    expect(onSelectLocation).toHaveBeenCalledWith({
      lat: 41.8781,
      lng: -87.6298,
      label: 'Chicago, IL, United States',
    });
  });

  it('shows empty state on zero results and handles API errors gracefully', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [] }) })
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => ({ error: { message: 'HERE Autosuggest unavailable' } }),
      });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <LocationAutocomplete
        id="dest-test"
        label="Destination"
        icon={null}
        value="zzz"
        selectedLocation={null}
        onTextChange={vi.fn()}
        onSelectLocation={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'zzzz' } });

    await act(async () => {
      vi.advanceTimersByTime(320);
    });
    expect(screen.getByText(/No matching locations found/i)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '60601' } });
    await act(async () => {
      vi.advanceTimersByTime(320);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/HERE Autosuggest unavailable/i);
  });

  it('supports keyboard navigation (ArrowDown, Enter, Escape) and cancels stale requests', async () => {
    let resolveFirst!: (val: unknown) => void;
    const firstPromise = new Promise((r) => {
      resolveFirst = r;
    });

    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'den',
              label: 'Denver, CO, United States',
              title: 'Denver',
              lat: 39.7392,
              lng: -104.9903,
              result_type: 'locality',
              address: { label: 'Denver, CO', city: 'Denver', state: 'CO', country: 'USA', postal_code: null },
            },
          ],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const onSelectLocation = vi.fn();
    render(
      <LocationAutocomplete
        id="kb-test"
        label="Origin"
        icon={null}
        value=""
        selectedLocation={null}
        onTextChange={vi.fn()}
        onSelectLocation={onSelectLocation}
        onClear={vi.fn()}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'n' } });
    await act(async () => {
      vi.advanceTimersByTime(320);
    });

    fireEvent.change(input, { target: { value: 'den' } });
    await act(async () => {
      vi.advanceTimersByTime(320);
    });

    // Resolve stale first request AFTER second request fired -> must be ignored
    await act(async () => {
      resolveFirst({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'stale',
              label: 'Newark, NJ',
              title: 'Newark',
              lat: 40.73,
              lng: -74.17,
              result_type: 'locality',
              address: { label: 'Newark, NJ', city: 'Newark', state: 'NJ', country: 'USA', postal_code: null },
            },
          ],
        }),
      });
    });

    expect(screen.queryByText('Newark')).not.toBeInTheDocument();
    expect(screen.getByText('Denver')).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelectLocation).toHaveBeenCalledWith({
      lat: 39.7392,
      lng: -104.9903,
      label: 'Denver, CO, United States',
    });
  });
});
