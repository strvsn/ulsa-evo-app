import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getNativeWindPipSupport,
  isNativeWindPipAvailable,
  startNativeWindPip,
  stopNativeWindPip,
  subscribeToNativeWindPipRestore,
  subscribeToNativeWindPipState,
  updateNativeWindPip,
  type WindPipDataState,
  type WindPipLogState,
  type WindPipSnapshot,
  type WindPipState,
} from '../services/nativeWindPip';
import type { SensorDisplayUpdate } from './ble/types';
import type { SubscribeUnchangedDisplay } from '../types/sensor';
import type { WindSpeedUnit } from '../utils/windSpeedConverter';
import type { WindRoseThemeVariant } from '../components/charts/windRoseTheme';

type UseWindPipOptions = {
  isConnected: boolean;
  dataState: WindPipDataState;
  windSpeed: number | null;
  windDirection: number;
  directionAvailable?: boolean;
  temperature: number | null;
  soundSpeed: number | null;
  headingSpeed: number | null;
  windSpeedAverage10m: number | null;
  windSpeedUnit: WindSpeedUnit;
  cardLogState: WindPipLogState;
  cardLogDetail?: string;
  appLogState: WindPipLogState;
  appLogDetail?: string;
  themeVariant: WindRoseThemeVariant;
  sampleTimestampMs?: number | null;
  telemetryReceivedAt?: SensorDisplayUpdate['telemetryReceivedAt'];
  subscribeUnchangedDisplay?: SubscribeUnchangedDisplay;
  measurementNotice?: string;
  onRestoreRequested?: () => void;
};

const unavailableState: WindPipState = {
  supported: false,
  possible: false,
  active: false,
  phase: 'unavailable',
};

export const useWindPip = ({
  isConnected,
  dataState,
  windSpeed,
  windDirection,
  directionAvailable = true,
  temperature,
  soundSpeed,
  headingSpeed,
  windSpeedAverage10m,
  windSpeedUnit,
  cardLogState,
  cardLogDetail,
  appLogState,
  appLogDetail,
  themeVariant,
  sampleTimestampMs = null,
  telemetryReceivedAt,
  subscribeUnchangedDisplay,
  measurementNotice,
  onRestoreRequested,
}: UseWindPipOptions) => {
  const nativeAvailable = isNativeWindPipAvailable();
  const [state, setState] = useState<WindPipState>(unavailableState);
  const [error, setError] = useState<string | null>(null);
  const hasLiveData = isConnected
    && dataState === 'live'
    && windSpeed !== null
    && Number.isFinite(windSpeed)
    && directionAvailable && Number.isFinite(windDirection);

  const temperatureReceivedAtMs = telemetryReceivedAt?.temperature;
  const soundSpeedReceivedAtMs = telemetryReceivedAt?.soundSpeed;
  const headingSpeedReceivedAtMs = telemetryReceivedAt?.headingSpeed;
  const snapshot = useMemo<WindPipSnapshot>(() => ({
    windSpeedMps: hasLiveData ? Math.max(0, windSpeed) : null,
    windDirectionDegrees: hasLiveData ? windDirection : null,
    temperatureCelsius: hasLiveData && temperature !== null && Number.isFinite(temperature)
      ? temperature
      : null,
    soundSpeedMps: hasLiveData && soundSpeed !== null && Number.isFinite(soundSpeed)
      ? soundSpeed
      : null,
    headingSpeedMps: hasLiveData && headingSpeed !== null && Number.isFinite(headingSpeed)
      ? headingSpeed
      : null,
    ...(hasLiveData && { temperatureReceivedAtMs, soundSpeedReceivedAtMs, headingSpeedReceivedAtMs }),
    ...(hasLiveData && measurementNotice && { measurementNotice }),
    windSpeedAverage10mMps: hasLiveData
      && windSpeedAverage10m !== null
      && Number.isFinite(windSpeedAverage10m)
      ? Math.max(0, windSpeedAverage10m)
      : null,
    windSpeedUnit,
    dataState: !isConnected ? 'disconnected' : dataState,
    cardLogState,
    ...(cardLogDetail ? { cardLogDetail } : {}),
    appLogState,
    ...(appLogDetail ? { appLogDetail } : {}),
    themeVariant,
    isLightTheme: themeVariant === 'light',
    capturedAtMs: sampleTimestampMs ?? Date.now(),
  }), [
    appLogDetail,
    appLogState,
    dataState,
    hasLiveData,
    measurementNotice,
    temperatureReceivedAtMs,
    soundSpeedReceivedAtMs,
    headingSpeedReceivedAtMs,
    headingSpeed,
    isConnected,
    sampleTimestampMs,
    cardLogDetail,
    cardLogState,
    soundSpeed,
    temperature,
    themeVariant,
    windDirection,
    windSpeed,
    windSpeedAverage10m,
    windSpeedUnit,
  ]);

  useEffect(() => {
    if (!nativeAvailable) return undefined;

    let disposed = false;
    let stateHandle: Awaited<ReturnType<typeof subscribeToNativeWindPipState>> = null;
    let restoreHandle: Awaited<ReturnType<typeof subscribeToNativeWindPipRestore>> = null;

    const reconcileSupport = () => {
      if (document.visibilityState !== 'visible') return;
      void getNativeWindPipSupport()
      .then((support) => {
        if (disposed) return;
        setState((current) => {
          if (current.phase === 'starting' && !support.active) {
            return { ...current, supported: support.supported, possible: support.possible };
          }
          return {
            ...support,
            phase: support.supported ? (support.active ? 'active' : 'ready') : 'unavailable',
          };
        });
      })
      .catch((supportError: unknown) => {
        if (!disposed) setError(supportError instanceof Error ? supportError.message : 'PiPを初期化できません');
      });
    };

    reconcileSupport();
    document.addEventListener('visibilitychange', reconcileSupport);
    window.addEventListener('pageshow', reconcileSupport);

    void subscribeToNativeWindPipState((nextState) => {
      if (disposed) return;
      setState(nextState);
      setError(nextState.error ?? null);
    }).then((handle) => {
      if (disposed) {
        void handle?.remove();
      } else {
        stateHandle = handle;
      }
    });

    void subscribeToNativeWindPipRestore(() => {
      if (!disposed) onRestoreRequested?.();
    }).then((handle) => {
      if (disposed) {
        void handle?.remove();
      } else {
        restoreHandle = handle;
      }
    });

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', reconcileSupport);
      window.removeEventListener('pageshow', reconcileSupport);
      void stateHandle?.remove();
      void restoreHandle?.remove();
    };
  }, [nativeAvailable, onRestoreRequested]);

  useEffect(() => {
    if (!nativeAvailable || !state.supported || (!state.active && state.phase !== 'starting')) return;
    const send = (frame: WindPipSnapshot) => {
      void updateNativeWindPip(frame).catch((updateError: unknown) => {
        if (state.active) setError(updateError instanceof Error ? updateError.message : 'PiP表示を更新できません');
      });
    };
    send(snapshot);
    if (!hasLiveData || sampleTimestampMs === null || !subscribeUnchangedDisplay) return;
    // A constant reading skips React renders. Only renew the existing native
    // frame when both measurements advanced. No timer or new BLE subscription.
    let lastSentAt = sampleTimestampMs;
    return subscribeUnchangedDisplay(({ standardFieldReceivedAt, telemetryReceivedAt: times }, values) => {
      const { windSpeed: speedAt, windDirection: directionAt } = standardFieldReceivedAt;
      if (speedAt === undefined || directionAt === undefined) return;
      const capturedAtMs = Math.min(speedAt, directionAt);
      if (!Number.isFinite(capturedAtMs) || capturedAtMs - lastSentAt < 1_000) return;
      // Never attach a new timestamp to an old frame during a pending React commit.
      if (values.windSpeed !== snapshot.windSpeedMps || values.windDirection === null
        || values.windDirectionContinuous !== snapshot.windDirectionDegrees
        || values.temperature !== snapshot.temperatureCelsius || values.soundSpeed !== snapshot.soundSpeedMps
        || values.headingSpeed !== snapshot.headingSpeedMps
        || values.windSpeedAverage10m !== snapshot.windSpeedAverage10mMps) return;
      lastSentAt = capturedAtMs;
      send({ ...snapshot, capturedAtMs,
        temperatureReceivedAtMs: times?.temperature,
        soundSpeedReceivedAtMs: times?.soundSpeed,
        headingSpeedReceivedAtMs: times?.headingSpeed,
      });
    });
  }, [nativeAvailable, snapshot, state.active, state.phase, state.supported, hasLiveData,
    sampleTimestampMs, subscribeUnchangedDisplay]);

  const toggle = useCallback(async () => {
    setError(null);
    try {
      if (!state.active) {
        setState((current) => ({ ...current, phase: 'starting' }));
      }
      const nextState = state.active
        ? await stopNativeWindPip()
        : await startNativeWindPip(snapshot);
      if (nextState) setState(nextState);
    } catch (toggleError) {
      setState((current) => ({ ...current, active: false, phase: 'failed' }));
      setError(toggleError instanceof Error ? toggleError.message : 'PiPを開始できません');
    }
  }, [snapshot, state.active]);

  return {
    available: nativeAvailable && state.supported,
    active: state.active,
    possible: state.possible,
    busy: state.phase === 'starting' || state.phase === 'stopping',
    // isPictureInPicturePossible は表示レイヤー準備中に一時的に false になる。
    // 対応端末かつLIVEなら明示タップを許可し、native側で開始可能になるまで待つ。
    canStart: hasLiveData && state.supported,
    error,
    toggle,
  };
};
