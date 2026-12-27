import { useCallback, useEffect, useRef, useState } from 'react';
import { UsbReader, type TimedMeasurement, type UsbIdentity, type UsbStats } from '../services/usb/measurement';
import { readUsb, supportsUsb, usbErrorMessage } from '../services/usb/transport';
import type { DisplaySampleListener, SensorDisplayUpdate, TimelineSampleListener } from './ble/types';
import type { SensorData } from '../types/ble';

interface State {
  phase: 'idle' | 'opening' | 'waiting' | 'live' | 'stale';
  message?: string;
  noMeasurement?: boolean;
  updateRequired?: boolean;
  deviceId?: string;
  sample?: TimedMeasurement;
  identity?: UsbIdentity;
  stats?: UsbStats;
}

function safeValues(frame: TimedMeasurement): SensorData {
  const sample = { ...frame.data, usb: { receivedAt: frame.receivedAt,
    interrupted: frame.missing > 0 || frame.restart } };
  if (sample.sensorStatus) return sample;
  // Keep the timestamp and status for CSV. Never present an invalid value as zero.
  return { ...sample, windSpeed: NaN, windDirection: NaN, headingSpeed: NaN, soundSpeed: NaN, temperature: NaN };
}

export function useUsb(available: boolean) {
  const [state, setState] = useState<State>({ phase: 'idle' });
  const owner = useRef<AbortController | null>(null);
  const serial = useRef(0);
  const display = useRef(new Set<DisplaySampleListener>());
  const timeline = useRef(new Set<TimelineSampleListener>());
  const latest = useRef<SensorDisplayUpdate | null>(null);
  const subscribeDisplaySamples = useCallback((listener: DisplaySampleListener) => {
    display.current.add(listener);
    if (latest.current) listener(latest.current);
    return () => { display.current.delete(listener); };
  }, []);
  const subscribeTimelineSamples = useCallback((listener: TimelineSampleListener) => {
    timeline.current.add(listener);
    return () => { timeline.current.delete(listener); };
  }, []);
  const disconnect = useCallback(() => owner.current?.abort(), []);
  useEffect(() => {
    if (!available) {
      disconnect();
      setState(current => current.noMeasurement || current.updateRequired ? { phase: 'idle' } : current);
    }
  }, [available, disconnect]);
  useEffect(() => {
    window.addEventListener('pagehide', disconnect);
    return () => {
      window.removeEventListener('pagehide', disconnect);
      disconnect();
      owner.current = null;
    };
  }, [disconnect]);

  const supported = supportsUsb();
  const connect = useCallback(() => {
    if (!available || !supported || owner.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    owner.current = controller;
    latest.current = null;
    const deviceId = 'usb:' + ++serial.current;
    let identity: UsbIdentity | undefined;
    let frame: TimedMeasurement | undefined;
    let last = 0, published = 0;
    let stalled = false;
    let error = '';
    let noMeasurement = false;
    let updateRequired = false;
    let timer: number | undefined;
    setState({ phase: 'opening' });
    const publish = () => {
      if (signal.aborted || !frame) return;
      setState({ phase: stalled ? 'stale' : 'live', deviceId,
        sample: frame, identity, stats: { ...reader.stats } });
      published = performance.now();
    };
    const reader = new UsbReader(value => {
      const changed = stalled || value.restart || value.data.sensorStatus !== frame?.data.sensorStatus ||
        value.data.activeCause !== frame?.data.activeCause;
      if (value.restart) identity = undefined;
      stalled = false;
      last = performance.now();
      frame = value;
      const sample = safeValues(value);
      const at = value.receivedAt;
      latest.current = { latestSample: sample,
        standardFieldReceivedAt: { windDirection: at, windSpeed: at, temperature: at },
        lastStandardReceivedAt: at };
      timeline.current.forEach(listener => listener(sample, deviceId));
      display.current.forEach(listener => listener(latest.current!));
      if (changed || last - published >= 1000) publish();
    }, value => { identity = value; publish(); }, () => {
      updateRequired = true;
      controller.abort();
    }, 'live');

    void readUsb({
      signal,
      ready: () => {
        if (signal.aborted) return;
        if (!frame) setState({ phase: 'waiting' });
        last = performance.now();
        timer = window.setInterval(() => {
          if (signal.aborted) return;
          const age = performance.now() - last;
          if (!frame && age >= 7000) {
            noMeasurement = true;
            error = usbErrorMessage(new Error('timeout'));
            controller.abort();
          } else if (frame && !stalled && age > Math.max(1800, 3000 / (frame.hz || 1))) {
            stalled = true;
            latest.current = null;
            publish();
          }
        }, 250);
      },
      receive: text => { if (!signal.aborted) reader.push(text); },
    }).then(() => {
      if (!signal.aborted) error = usbErrorMessage(new Error('detached'));
    }).catch(reason => {
      if (!signal.aborted) error = usbErrorMessage(reason);
    }).finally(() => {
      window.clearInterval(timer);
      if (owner.current !== controller) return;
      owner.current = null;
      latest.current = null;
      // Wait for Web Serial or the Android plugin to release the port first.
      setState(updateRequired
        ? { phase: 'idle', updateRequired: true, deviceId }
        : { phase: 'idle', message: error, noMeasurement });
    });
  }, [available, supported]);

  const active = state.phase !== 'idle';
  const connected = state.phase === 'live' || state.phase === 'stale';
  return { ...state, supported, active, connected, connect, disconnect,
    subscribeTimelineSamples, subscribeDisplaySamples };
}

export type UsbConnection = ReturnType<typeof useUsb>;
