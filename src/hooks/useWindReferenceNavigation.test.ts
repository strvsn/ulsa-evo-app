import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrueHeadingUpdate, TrueNavigationUpdate } from '../services/nativeTrueHeading';

const nativeMock = vi.hoisted(() => ({
  available: vi.fn(() => true),
  start: vi.fn(),
  stop: vi.fn(),
  headingListener: null as null | ((update: TrueHeadingUpdate) => void),
  navigationListener: null as null | ((update: TrueNavigationUpdate) => void),
  headingRemove: vi.fn(),
  navigationRemove: vi.fn(),
}));

vi.mock('../services/nativeTrueHeading', () => ({
  isNativeTrueHeadingAvailable: nativeMock.available,
  startTrueHeading: nativeMock.start,
  stopTrueHeading: nativeMock.stop,
  subscribeToTrueHeading: vi.fn(async (listener) => {
    nativeMock.headingListener = listener;
    return { remove: nativeMock.headingRemove };
  }),
  subscribeToTrueNavigation: vi.fn(async (listener) => {
    nativeMock.navigationListener = listener;
    return { remove: nativeMock.navigationRemove };
  }),
}));

import {
  subscribeToTrueHeading,
  subscribeToTrueNavigation,
} from '../services/nativeTrueHeading';
import {
  useWindReferenceNavigation,
  type WindReferenceMode,
} from './useWindReferenceNavigation';

const initialHeading: TrueHeadingUpdate = {
  trueHeading: null,
  headingAccuracy: null,
  available: false,
  authorization: 'authorized',
};

const navigationUpdate = (
  overrides: Partial<TrueNavigationUpdate> = {},
): TrueNavigationUpdate => ({
  trueHeading: 120,
  headingAccuracy: 4,
  headingTimestamp: 1_000_000,
  speed: 5,
  speedAccuracy: 0.2,
  course: 85,
  courseAccuracy: 3,
  horizontalAccuracy: 4,
  locationTimestamp: 1_000_000,
  accuracyAuthorization: 'full',
  authorization: 'authorized',
  ...overrides,
});

describe('useWindReferenceNavigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nativeMock.available.mockReturnValue(true);
    nativeMock.start.mockResolvedValue(initialHeading);
    nativeMock.stop.mockResolvedValue(undefined);
    nativeMock.headingListener = null;
    nativeMock.navigationListener = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not call the native bridge on unsupported hosts', async () => {
    nativeMock.available.mockReturnValue(false);
    const { result } = renderHook(() => useWindReferenceNavigation('gnss', true));

    expect(result.current.isSupported).toBe(false);
    expect(result.current.status).toBe('unavailable');
    expect(result.current.gnssAssessment.status).toBe('unavailable');
    expect(nativeMock.start).not.toHaveBeenCalled();
    expect(subscribeToTrueHeading).not.toHaveBeenCalled();
    expect(subscribeToTrueNavigation).not.toHaveBeenCalled();
    expect(nativeMock.stop).not.toHaveBeenCalled();
  });

  it('uses one serialized native owner while cycling compass, GNSS, and off', async () => {
    const { result, rerender, unmount } = renderHook(
      ({ mode }: { mode: WindReferenceMode }) => useWindReferenceNavigation(mode, true),
      { initialProps: { mode: 'compass' as WindReferenceMode } },
    );

    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledWith({
      navigationMode: false,
    }));
    expect(subscribeToTrueHeading).toHaveBeenCalledOnce();
    expect(subscribeToTrueNavigation).not.toHaveBeenCalled();

    act(() => nativeMock.headingListener?.({
      trueHeading: 42,
      headingAccuracy: 3,
      available: true,
      authorization: 'authorized',
    }));
    expect(result.current.status).toBe('ready');
    expect(result.current.trueHeading).toBe(42);

    rerender({ mode: 'gnss' });
    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledTimes(2));
    expect(nativeMock.stop).toHaveBeenCalledOnce();
    expect(nativeMock.headingRemove).toHaveBeenCalledOnce();
    expect(subscribeToTrueNavigation).toHaveBeenCalledOnce();
    expect(nativeMock.stop.mock.invocationCallOrder[0])
      .toBeLessThan(nativeMock.start.mock.invocationCallOrder[1]);

    rerender({ mode: 'off' });
    await waitFor(() => expect(nativeMock.stop).toHaveBeenCalledTimes(2));
    expect(nativeMock.navigationRemove).toHaveBeenCalledOnce();
    expect(result.current.status).toBe('off');
    expect(result.current.gnssAssessment.status).toBe('off');

    unmount();
    expect(nativeMock.stop).toHaveBeenCalledTimes(2);
  });

  it('maps unified navigation updates to heading and GNSS state', async () => {
    vi.setSystemTime(1_000_200);
    const { result } = renderHook(() => useWindReferenceNavigation('gnss', true));
    await waitFor(() => expect(nativeMock.navigationListener).not.toBeNull());

    act(() => nativeMock.navigationListener?.(navigationUpdate()));

    expect(result.current.status).toBe('ready');
    expect(result.current.trueHeading).toBe(120);
    expect(result.current.headingTimestampMs).toBe(1_000_000);
    expect(result.current.gnssSample).toMatchObject({
      speedMps: 5,
      speedAccuracyMps: 0.2,
      courseDegrees: 85,
      courseAccuracyDegrees: 3,
      horizontalAccuracyMeters: 4,
      timestampMs: 1_000_000,
      available: true,
    });
    expect(result.current.gnssAssessment).toMatchObject({
      status: 'ready',
      usable: true,
      platformSpeedMps: 5,
      platformCourseDegrees: 85,
    });
    expect(result.current.gnssAgeMs).toBe(200);
  });

  it('retains ready heading through moderate in-vehicle magnetic interference', async () => {
    const { result } = renderHook(() => useWindReferenceNavigation('gnss', true));
    await waitFor(() => expect(nativeMock.navigationListener).not.toBeNull());

    act(() => nativeMock.navigationListener?.(navigationUpdate({ headingAccuracy: 20 })));
    expect(result.current.status).toBe('ready');

    act(() => nativeMock.navigationListener?.(navigationUpdate({ headingAccuracy: 40 })));
    expect(result.current.status).toBe('ready');

    act(() => nativeMock.navigationListener?.(navigationUpdate({ headingAccuracy: 46 })));
    expect(result.current.status).toBe('lowAccuracy');
  });

  it('requires a real authorized bearing and respects 30° entry and 45° retention', async () => {
    const { result } = renderHook(() => useWindReferenceNavigation('compass', true));
    await waitFor(() => expect(nativeMock.headingListener).not.toBeNull());
    const emit = (accuracy: number, heading = 0) => act(() => nativeMock.headingListener?.({
      trueHeading: heading, headingAccuracy: accuracy, available: true, authorization: 'authorized',
    }));
    emit(31);
    expect(result.current.status).toBe('lowAccuracy');
    emit(30);
    expect(result.current.status).toBe('ready');
    emit(45);
    expect(result.current.status).toBe('ready');
    emit(45.1);
    expect(result.current.status).toBe('lowAccuracy');
    emit(NaN);
    expect(result.current.trueHeading).toBeNull();
    emit(0, Infinity);
    expect(result.current.trueHeading).toBeNull();
    emit(0, -1);
    expect(result.current.trueHeading).toBeNull();
    act(() => nativeMock.headingListener?.({
      trueHeading: 3, headingAccuracy: 1, available: true, authorization: 'unsupported',
    }));
    expect(result.current.status).toBe('unavailable');
    expect(result.current.trueHeading).toBeNull();
  });

  it.each(['compass', 'gnss'] as const)('keeps the live %s event ahead of a delayed start result', async mode => {
    let finish!: (update: TrueHeadingUpdate) => void;
    nativeMock.start.mockReturnValueOnce(new Promise<TrueHeadingUpdate>(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useWindReferenceNavigation(mode, true));
    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledOnce());
    act(() => {
      if (mode === 'gnss') nativeMock.navigationListener?.(navigationUpdate());
      else nativeMock.headingListener?.({ ...initialHeading, available: true, trueHeading: 120, headingAccuracy: 4 });
    });
    expect(result.current.trueHeading).toBe(120);
    await act(async () => { finish(initialHeading); });
    expect(result.current.status).toBe('ready');
    expect(result.current.trueHeading).toBe(120);
  });

  it('releases a rejected sensor session and ignores subsequent events', async () => {
    nativeMock.start.mockRejectedValueOnce(new Error('bridge error'));
    const { result, unmount } = renderHook(() => useWindReferenceNavigation('gnss', true));
    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    act(() => nativeMock.navigationListener?.(navigationUpdate()));
    expect(result.current.trueHeading).toBeNull();
    expect(result.current.gnssSample.available).toBe(false);
    expect(nativeMock.navigationRemove).toHaveBeenCalledOnce();
    expect(nativeMock.stop).toHaveBeenCalledOnce();
    unmount();
    await act(async () => {});
    expect(nativeMock.stop).toHaveBeenCalledOnce();
  });

  it('stops native sensors even if listener removal rejects', async () => {
    nativeMock.headingRemove.mockRejectedValueOnce(new Error('no listener'));
    const { unmount } = renderHook(() => useWindReferenceNavigation('compass', true));
    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledOnce());
    unmount();
    await waitFor(() => expect(nativeMock.stop).toHaveBeenCalledOnce());
  });

  it('accepts a stopped vehicle without waiting for movement course', async () => {
    vi.setSystemTime(1_000_200);
    const { result } = renderHook(() => useWindReferenceNavigation('gnss', true));
    await waitFor(() => expect(nativeMock.navigationListener).not.toBeNull());

    act(() => nativeMock.navigationListener?.(navigationUpdate({
      speed: 0.2,
      speedAccuracy: 1.2,
      course: null,
      courseAccuracy: null,
    })));

    expect(result.current.gnssAssessment).toMatchObject({
      status: 'stationary',
      usable: true,
      platformSpeedMps: 0,
      platformCourseDegrees: null,
    });
  });

  it('changes a stopped GNSS stream to stale without another native event', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { result } = renderHook(() => useWindReferenceNavigation('gnss', true));
    await act(async () => Promise.resolve());
    act(() => nativeMock.navigationListener?.(navigationUpdate()));
    expect(result.current.gnssAssessment.status).toBe('ready');

    act(() => {
      vi.advanceTimersByTime(6_000);
    });

    expect(result.current.gnssAssessment.status).toBe('stale');
    expect(result.current.gnssAgeMs).toBe(6_000);
  });

  it('drops the old GNSS sample and ignores late events after leaving a slide or disabling correction', async () => {
    vi.setSystemTime(1_000_200);
    const { result, rerender } = renderHook(
      ({ active, mode }: { active: boolean; mode: WindReferenceMode }) => useWindReferenceNavigation(mode, active),
      { initialProps: { active: true, mode: 'gnss' as WindReferenceMode } },
    );
    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledTimes(1));
    const first = nativeMock.navigationListener!;
    act(() => first(navigationUpdate()));
    expect(result.current.gnssAssessment.status).toBe('ready');

    rerender({ active: false, mode: 'gnss' });
    await waitFor(() => expect(nativeMock.stop).toHaveBeenCalledTimes(1));
    expect(nativeMock.navigationRemove).toHaveBeenCalledTimes(1);
    act(() => first(navigationUpdate()));
    expect(result.current.gnssAssessment.status).toBe('off');
    expect(result.current.gnssSample.timestampMs).toBeNull();
    expect(result.current.trueHeading).toBeNull();

    rerender({ active: true, mode: 'gnss' });
    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledTimes(2));
    const second = nativeMock.navigationListener!;
    act(() => first(navigationUpdate()));
    expect(result.current.gnssAssessment.status).toBe('requesting');
    // Do not inherit the wider retention limits from the previous session.
    act(() => second(navigationUpdate({ speedAccuracy: 2.5 })));
    expect(result.current.gnssAssessment.status).toBe('lowAccuracy');
    act(() => second(navigationUpdate()));
    expect(result.current.gnssAssessment.status).toBe('ready');

    rerender({ active: true, mode: 'off' });
    await waitFor(() => expect(nativeMock.stop).toHaveBeenCalledTimes(2));
    expect(nativeMock.navigationRemove).toHaveBeenCalledTimes(2);
    act(() => second(navigationUpdate()));
    expect(result.current.gnssAssessment.status).toBe('off');
    expect(result.current.trueHeading).toBeNull();
  });

  it('stops native navigation while hidden and resumes the selected mode when visible', async () => {
    let visibilityState: DocumentVisibilityState = 'visible';
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get')
      .mockImplementation(() => visibilityState);
    const { result } = renderHook(() => useWindReferenceNavigation('gnss', true));

    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledTimes(1));
    expect(result.current.status).toBe('requesting');

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(nativeMock.stop).toHaveBeenCalledTimes(1));
    expect(result.current.status).toBe('off');

    act(() => {
      visibilityState = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(nativeMock.start).toHaveBeenCalledTimes(2));
    expect(nativeMock.stop.mock.invocationCallOrder[0])
      .toBeLessThan(nativeMock.start.mock.invocationCallOrder[1]);

    visibilitySpy.mockRestore();
  });
});
