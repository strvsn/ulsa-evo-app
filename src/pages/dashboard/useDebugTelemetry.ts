import { useEffect, useRef } from 'react';
import type { UseBLEReturn } from '../../hooks/useBLE';
import type { BrowserLogStatus } from '../../services/browserLog';

type Handler = { postMessage: (data: number[]) => void };
const links = ['disconnected', 'scanning', 'connecting', 'connected', 'uncertain'];
const streams = ['idle', 'waiting', 'live', 'stale'];

export function useDebugTelemetry(ble: UseBLEReturn, log: BrowserLogStatus) {
  const { connectionState, dataState, recoveryAttempt, lastSensorDataAt } = ble;
  const { active, bufferedBytes, error, rowCount } = log;
  const missing = ble.linkStatus?.missing.length ?? 0;
  const previous = useRef({ key: '', time: -Infinity });
  useEffect(() => {
    const bridge = window as Window & { webkit?: { messageHandlers?: { evoDebug?: Handler } } };
    const handler = bridge.webkit?.messageHandlers?.evoDebug;
    if (!handler) return;
    const key = [connectionState, dataState, recoveryAttempt, missing, active, Boolean(error)].join('/');
    const time = performance.now();
    if (key === previous.current.key && time - previous.current.time < 5000) return;
    previous.current = { key, time };
    try {
      handler.postMessage([links.indexOf(connectionState), streams.indexOf(dataState), recoveryAttempt ?? 0,
        missing, Number(active), Number(Boolean(error)), rowCount, bufferedBytes,
        lastSensorDataAt == null ? -1 : Math.max(0, Date.now() - lastSensorDataAt)]);
    } catch { /* Diagnostics must never interrupt measurement. */ }
  }, [connectionState, dataState, recoveryAttempt, missing, active, error, rowCount, bufferedBytes, lastSensorDataAt]);
}
