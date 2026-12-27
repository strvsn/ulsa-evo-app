import { CARD_LOG_DETAIL_REFRESH_MS, DEVICE_HEALTH_REFRESH_MS } from './constants';
import { logBLEDebug } from '../../services/ble/bleLogger';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { SensorData } from '../../types/ble';
import type { BLEConnectionState, BLEDataState, DisplaySampleListener, SensorDisplayUpdate, TimelineSampleListener } from './types';

// Display subscribers receive the latest frame. Recording subscribers only receive new samples.
export function useBLESampleStreams() {
  const latestDisplaySampleRef = useRef<SensorDisplayUpdate | null>(null);
  const displaySampleListenersRef = useRef(new Set<DisplaySampleListener>());
  const subscribeDisplaySamples = useCallback((listener: DisplaySampleListener) => {
    displaySampleListenersRef.current.add(listener);
    if (latestDisplaySampleRef.current) listener(latestDisplaySampleRef.current);
    return () => displaySampleListenersRef.current.delete(listener);
  }, []);
  const clearDisplaySample = useCallback(() => {
    latestDisplaySampleRef.current = null;
  }, []);
  const publishDisplaySample = useCallback((update: SensorDisplayUpdate) => {
    latestDisplaySampleRef.current = update;
    displaySampleListenersRef.current.forEach((listener) => listener(update));
  }, []);
  const timelineSampleListenersRef = useRef(new Set<TimelineSampleListener>());
  const subscribeTimelineSamples = useCallback((listener: TimelineSampleListener) => {
    timelineSampleListenersRef.current.add(listener);
    return () => timelineSampleListenersRef.current.delete(listener);
  }, []);
  const publishTimelineSample = useCallback((sample: SensorData, deviceId: string) => {
    timelineSampleListenersRef.current.forEach((listener) => {
      try {
        listener(sample, deviceId);
      } catch (listenerError) {
        console.error('timeline sample listener failed:', listenerError);
      }
    });
  }, []);
  return { subscribeDisplaySamples, publishDisplaySample, clearDisplaySample, subscribeTimelineSamples, publishTimelineSample };
}

export function useMeasurementDiagnostics(
  connectionSessionRef: RefObject<number>, connectionState: BLEConnectionState,
  dataState: BLEDataState, lastSensorDataAtRef: RefObject<number | null>,
) {
  useEffect(() => {
    if (connectionState !== 'connected') return;
    logBLEDebug('BLE measurement state', {
      session: connectionSessionRef.current, at: Date.now(), lastSampleAt: lastSensorDataAtRef.current,
      state: dataState, visibility: document.visibilityState,
    });
  }, [connectionSessionRef, connectionState, dataState, lastSensorDataAtRef]);
}

export function useDiagnosticPolling(
  connectionState: BLEConnectionState, diagnosticsActive: boolean,
  refreshSampleMetadataStatus: () => void, refreshDeviceHealthStatus: () => void,
  refreshCardLogDetailStatus: () => void, refreshCardLogSettingsStatus: () => void,
  page?: string,
) {
  useEffect(() => {
    if (connectionState !== 'connected' || !diagnosticsActive) {
      return;
    }

    // The storage summary is visible in the navigation on every page.
    const interval = setInterval(refreshCardLogDetailStatus, CARD_LOG_DETAIL_REFRESH_MS);
    void refreshCardLogDetailStatus();
    return () => clearInterval(interval);
  }, [connectionState, diagnosticsActive, refreshCardLogDetailStatus]);

  useEffect(() => {
    if (connectionState !== 'connected' || !diagnosticsActive) return;
    const sample = !page || page === 'sample';
    const health = !page || page === 'i2c' || page === 'firmware' || page === 'time';
    const storage = !page || page === 'storage';
    if (!sample && !health && !storage) return;
    const refresh = () => {
      if (sample) void refreshSampleMetadataStatus();
      if (health) void refreshDeviceHealthStatus();
      if (storage) void refreshCardLogSettingsStatus();
    };
    refresh();
    const interval = setInterval(refresh, DEVICE_HEALTH_REFRESH_MS);

    return () => clearInterval(interval);
  }, [connectionState, diagnosticsActive, page, refreshDeviceHealthStatus, refreshSampleMetadataStatus, refreshCardLogSettingsStatus]);
}
