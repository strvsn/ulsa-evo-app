import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dispatch, SetStateAction } from 'react';
import type { IBLEAdapter } from '../../services/ble';
import type { DeviceInfo } from '../../types/ble';
import {
  OPTIONAL_CONNECTION_TASK_TIMEOUT_MS,
  startOptionalConnectionInitialization,
  startOptionalConnectionTasks,
  type OptionalConnectionTask,
} from './optionalConnectionInitialization';

const fullInfo: DeviceInfo = {
  productSerial: null,
  firmwareRevision: '1.2.3',
  softwareRevision: 'r4',
  manufacturerName: 'STRVSN',
  modelNumber: 'ULSA EVO',
};

const createInitializationHarness = (
  getDeviceInfo: () => Promise<DeviceInfo>,
  getProductSerialNumber: () => Promise<string | null>,
  isCurrentSession = () => true,
) => {
  let deviceInfo: DeviceInfo | null = null;
  const setDeviceInfo: Dispatch<SetStateAction<DeviceInfo | null>> = (update) => {
    deviceInfo = typeof update === 'function' ? update(deviceInfo) : update;
  };
  const noData = vi.fn(async () => null);
  const adapter = {
    getDeviceModeStatus: noData,
    startDeviceModeNotifications: vi.fn(async () => false),
    getDeviceInfo,
    getProductSerialNumber,
    getStm32FirmwareVersion: noData,
    getSampleMetadataStatus: noData,
    getDeviceHealthStatus: noData,
    getCapabilitiesStatus: noData,
    getLedBrightness: noData,
    getCardStatus: noData,
    getCardLogControlStatus: noData,
    getCardLogDetailStatus: noData,
    getCardLogSettingsStatus: noData,
    writeI2cConfig: noData,
  } as unknown as IBLEAdapter;
  const noop = vi.fn();
  startOptionalConnectionInitialization({
    adapter,
    isCurrentSession,
    handleDeviceModeStatus: noop,
    readRtcTimezoneStatus: noData,
    setDeviceInfo,
    setStm32FirmwareVersionLastReadAt: noop,
    setSampleMetadataLastReadAt: noop,
    setDeviceHealthLastReadAt: noop,
    setCapabilitiesLastReadAt: noop,
    setCardStatusLastReadAt: noop,
    setCardLogControlSupported: noop,
    setCardLogDetailLastReadAt: noop,
    setCardLogSettingsLastReadAt: noop,
    setDeviceModeNotifyActive: noop,
    setDeviceModeSupported: noop,
    setI2cConfigSupported: noop,
    updateStm32FirmwareVersion: noop,
    updateSampleMetadataStatus: noop,
    updateDeviceHealthStatus: noop,
    updateCapabilitiesStatus: noop,
    updateLedBrightnessStatus: noop,
    updateCardStatus: noop,
    updateCardLogControlStatus: noop,
    updateCardLogDetailStatus: noop,
    updateCardLogSettingsStatus: noop,
    updateI2cConfigStatus: noop,
  });
  return { get deviceInfo() { return deviceInfo; } };
};

describe('optional connection task runner', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the timeout for each queued read separately even if the first never settles', async () => {
    vi.useFakeTimers();
    const waiting = vi.fn(() => new Promise<never>(() => {}));
    const reject = vi.fn();
    const applied = vi.fn();
    const next = vi.fn(async () => 'ready');
    startOptionalConnectionTasks([
      { name: 'pending', read: waiting, apply: vi.fn(), reject },
      { name: 'next', read: next, apply: applied },
    ], () => true, 2500, 'serial');
    await vi.advanceTimersByTimeAsync(2499);
    expect(next).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reject).toHaveBeenCalledOnce();
    expect(applied).toHaveBeenCalledWith('ready');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not send queued operations after the connection generation changes', async () => {
    vi.useFakeTimers();
    let current = true;
    const stale = vi.fn(async () => 'stale');
    startOptionalConnectionTasks([
      { name: 'first', read: async () => { current = false; }, apply: vi.fn() },
      { name: 'stale', read: stale, apply: vi.fn() },
    ], () => current, 2500, 'serial');
    await vi.advanceTimersByTimeAsync(0);
    expect(stale).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('allows slow native queue drainage without accepting a late value', async () => {
    vi.useFakeTimers();
    const late = vi.fn();
    const ready = vi.fn();
    const drain = new Promise<void>(resolve => setTimeout(resolve, 2700));
    startOptionalConnectionTasks([
      { name: 'slow', read: () => drain, apply: late },
      { name: 'next', read: async () => { await drain; return 'ready'; }, apply: ready },
    ], () => true, 2500, 'serial');
    await vi.advanceTimersByTimeAsync(2700);
    expect(ready).toHaveBeenCalledWith('ready');
    expect(late).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts independent tasks without waiting for a pending task', async () => {
    let resolvePending!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      resolvePending = resolve;
    });
    const applied = vi.fn();
    const tasks: OptionalConnectionTask<unknown>[] = [
      { name: 'pending', read: () => pending, apply: vi.fn() },
      { name: 'ready', read: async () => 'ready', apply: applied },
    ];

    startOptionalConnectionTasks(tasks, () => true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(applied).toHaveBeenCalledWith('ready');
    resolvePending('done');
  });

  it('times out one task without affecting the others', async () => {
    vi.useFakeTimers();
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rejected = vi.fn();
    const applied = vi.fn();
    const tasks: OptionalConnectionTask<unknown>[] = [
      { name: 'pending', read: () => new Promise(() => undefined), apply: vi.fn(), reject: rejected },
      { name: 'ready', read: async () => 'ready', apply: applied },
    ];

    startOptionalConnectionTasks(tasks, () => true);
    await vi.advanceTimersByTimeAsync(OPTIONAL_CONNECTION_TASK_TIMEOUT_MS);

    expect(rejected).toHaveBeenCalledOnce();
    expect(applied).toHaveBeenCalledWith('ready');
    consoleWarn.mockRestore();
  });

  it('drops delayed results from an old connection session', async () => {
    let currentSession = true;
    let resolveRead!: (value: unknown) => void;
    const apply = vi.fn();
    const read = new Promise<unknown>((resolve) => {
      resolveRead = resolve;
    });

    startOptionalConnectionTasks(
      [{ name: 'delayed', read: () => read, apply }],
      () => currentSession
    );
    currentSession = false;
    resolveRead('stale');
    await Promise.resolve();
    await Promise.resolve();

    expect(apply).not.toHaveBeenCalled();
  });
});

describe('independent DIS product serial initialization', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps a valid DIS serial with unknown firmware/model after Device Info fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = createInitializationHarness(
      async () => { throw new Error('Device Info unavailable'); },
      async () => '1234567890AB',
    );
    await vi.waitFor(() => expect(harness.deviceInfo).toEqual({
      productSerial: '1234567890AB', firmwareRevision: '', softwareRevision: '',
      manufacturerName: '', modelNumber: '',
    }));
  });

  it('keeps DIS serial when Device Info times out and ignores its late result', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let finishInfo!: (value: DeviceInfo) => void;
    const harness = createInitializationHarness(
      () => new Promise<DeviceInfo>((resolve) => { finishInfo = resolve; }),
      async () => '1234567890AB',
    );
    await vi.advanceTimersByTimeAsync(OPTIONAL_CONNECTION_TASK_TIMEOUT_MS);
    expect(harness.deviceInfo).toMatchObject({
      productSerial: '1234567890AB', firmwareRevision: '', modelNumber: '',
    });
    finishInfo(fullInfo);
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.deviceInfo).toMatchObject({
      productSerial: '1234567890AB', firmwareRevision: '', modelNumber: '',
    });
  });

  it('retains both fields when Device Info and DIS serial complete in either order', async () => {
    for (const serialFirst of [true, false]) {
      let finishInfo!: (value: DeviceInfo) => void;
      let finishSerial!: (value: string | null) => void;
      const harness = createInitializationHarness(
        () => new Promise<DeviceInfo>((resolve) => { finishInfo = resolve; }),
        () => new Promise<string | null>((resolve) => { finishSerial = resolve; }),
      );
      await Promise.resolve(); // Start both independent reads.
      if (serialFirst) {
        finishSerial('1234567890AB');
        await vi.waitFor(() => expect(harness.deviceInfo?.productSerial).toBe('1234567890AB'));
        finishInfo(fullInfo);
      } else {
        finishInfo(fullInfo);
        await vi.waitFor(() => expect(harness.deviceInfo?.firmwareRevision).toBe('1.2.3'));
        finishSerial('1234567890AB');
      }
      await vi.waitFor(() => expect(harness.deviceInfo).toEqual({
        ...fullInfo, productSerial: '1234567890AB',
      }));
    }
  });

  it('does not create placeholder Device Info for null DIS serial or a stale session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const nullSerial = createInitializationHarness(
      async () => { throw new Error('Device Info unavailable'); },
      async () => null,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nullSerial.deviceInfo).toBeNull();

    let currentSession = true;
    let finishSerial!: (value: string | null) => void;
    const stale = createInitializationHarness(
      async () => { throw new Error('Device Info unavailable'); },
      () => new Promise<string | null>((resolve) => { finishSerial = resolve; }),
      () => currentSession,
    );
    await Promise.resolve();
    currentSession = false;
    finishSerial('1234567890AB');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stale.deviceInfo).toBeNull();
  });
});
