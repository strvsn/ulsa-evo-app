import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeviceInfo } from '../types/ble';
import { checkFirmwareUpdates } from '../services/updateNotices';
import { useFirmwareUpdateNotices } from './useFirmwareUpdateNotices';

vi.mock('../services/updateNotices', () => ({ checkFirmwareUpdates: vi.fn() }));

const device: DeviceInfo = {
  productSerial: null, firmwareRevision: '1.0.0',
  softwareRevision: 'r9.gabcdef12.demo', manufacturerName: 'STRVSN', modelNumber: 'ULSA EVO',
};
const current = {
  esp32: { state: 'current' as const, installedVersion: '1.0.0', availableVersion: null },
  stm32: { state: 'unknown' as const, installedVersion: null, availableVersion: null },
};
const available = {
  esp32: { state: 'available' as const, installedVersion: '1.0.0', availableVersion: '1.0.1' },
  stm32: current.stm32,
};

afterEach(() => vi.clearAllMocks());

describe('useFirmwareUpdateNotices', () => {
  it('discards an older device response after connection generation changes', async () => {
    let finishFirst!: (value: typeof current) => void;
    let finishSecond!: (value: typeof available) => void;
    vi.mocked(checkFirmwareUpdates)
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve; }));
    const { result, rerender } = renderHook(({ connectionKey }) => useFirmwareUpdateNotices({
      hasMeasurements: true, connectionKey, deviceInfo: device, stm32FirmwareVersion: null, capabilities: null,
    }), { initialProps: { connectionKey: 'session-1' } });
    rerender({ connectionKey: 'session-2' });
    await act(async () => finishSecond(available));
    await waitFor(() => expect(result.current?.esp32.state).toBe('available'));
    await act(async () => finishFirst(current));
    expect(result.current?.esp32.state).toBe('available');
  });

  it('clears a finished notice on disconnect before reconnecting the same device', async () => {
    let finishReconnect!: (value: typeof current) => void;
    vi.mocked(checkFirmwareUpdates)
      .mockResolvedValueOnce(available)
      .mockImplementationOnce(() => new Promise((resolve) => { finishReconnect = resolve; }));
    const { result, rerender } = renderHook(({ connectionKey }: { connectionKey: string | null }) => useFirmwareUpdateNotices({
      hasMeasurements: true, connectionKey, deviceInfo: device, stm32FirmwareVersion: null, capabilities: null,
    }), { initialProps: { connectionKey: 'same-device:1' as string | null } });
    await waitFor(() => expect(result.current?.esp32.state).toBe('available'));
    rerender({ connectionKey: null });
    expect(result.current).toBeNull();
    rerender({ connectionKey: 'same-device:2' });
    expect(result.current).toBeNull();
    await act(async () => finishReconnect(current));
    await waitFor(() => expect(result.current?.esp32.state).toBe('current'));
  });

  it('waits for measurements and does not recheck when notifications temporarily stop', async () => {
    vi.mocked(checkFirmwareUpdates).mockResolvedValueOnce(current);
    const { result, rerender } = renderHook(({ hasMeasurements }) => useFirmwareUpdateNotices({
      hasMeasurements, connectionKey: 'session-1', deviceInfo: device, stm32FirmwareVersion: null, capabilities: null,
    }), { initialProps: { hasMeasurements: false } });
    expect(checkFirmwareUpdates).not.toHaveBeenCalled();
    rerender({ hasMeasurements: true });
    await waitFor(() => expect(result.current?.esp32.state).toBe('current'));
    rerender({ hasMeasurements: false });
    expect(result.current?.esp32.state).toBe('current');
    expect(checkFirmwareUpdates).toHaveBeenCalledOnce();
  });
});
