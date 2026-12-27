import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { IBLEAdapter } from '../../services/ble';
import fixture from '../../../contracts/shipping-report-v1.fixture.json';
import { parseShippingReport } from '../../services/ble/shippingReportProtocol';
import { useBLEShippingReport, useShippingReportActions } from './useBLEShippingReport';
import type { DeviceModeStatus } from '../../types/ble';
import type { BLEConnectionState } from './types';

const report = () => parseShippingReport(new DataView(Uint8Array.from(fixture.bytes).buffer));
const setup = () => {
  const getShippingReport = vi.fn().mockResolvedValue(report());
  const adapterRef = { current: { getShippingReport, getConnectionState: () => 'connected' } as unknown as IBLEAdapter };
  const connectionSessionRef = { current: 1 };
  const hook = renderHook(({ state }: { state: BLEConnectionState }) => useBLEShippingReport({ adapterRef, connectionSessionRef, connectionState: state }), { initialProps: { state: 'connected' as BLEConnectionState } });
  return { ...hook, getShippingReport, connectionSessionRef };
};

describe('report session ownership', () => {
  it.each(['command', 'uartBridge', 'wifiPortal', 'bootloader', 'stm32Update'] as const)(
    'blocks a first request during %s and allows an explicit read after returning to measurement', async mode => {
      const getShippingReport = vi.fn().mockResolvedValue(report());
      const adapterRef = { current: { getShippingReport, getConnectionState: () => 'connected' } as unknown as IBLEAdapter };
      const connectionSessionRef = { current: 1 };
      const hook = renderHook(({ current }: { current: DeviceModeStatus['mode'] }) => useBLEShippingReport({
        adapterRef, connectionSessionRef, connectionState: 'connected', deviceModeStatus: { mode: current } as DeviceModeStatus,
      }), { initialProps: { current: mode as DeviceModeStatus['mode'] } });
      await act(() => hook.result.current.loadShippingReport());
      expect(getShippingReport).not.toHaveBeenCalled();
      expect(hook.result.current.shippingReportState.status).toBe('maintenance');
      hook.rerender({ current: 'i2cMeasure' });
      expect(getShippingReport).not.toHaveBeenCalled();
      await act(() => hook.result.current.loadShippingReport());
      expect(hook.result.current.shippingReportState.status).toBe('ready');
    });
  it('invalidates an existing snapshot without polling and ignores a cancelled job result', async () => {
    const hook = setup(); await act(() => hook.result.current.loadShippingReport());
    act(() => hook.result.current.invalidateShippingReport());
    expect(hook.result.current.shippingReportState).toEqual({ status: 'stale', report: null, message: null });
    await act(() => hook.result.current.loadShippingReport());
    expect(hook.getShippingReport).toHaveBeenCalledOnce();
    hook.connectionSessionRef.current = 2; hook.rerender({ state: 'connected' });
    let resolve!: (value: ReturnType<typeof report>) => void;
    hook.getShippingReport.mockImplementation(() => new Promise((done) => { resolve = done; }));
    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.loadShippingReport(); });
    act(() => hook.result.current.invalidateShippingReport());
    await act(async () => { resolve(report()); await pending; });
    expect(hook.result.current.shippingReportState.status).toBe('stale');
  });
  it('invalidates on an observed maintenance-mode transition, not on initial connection', async () => {
    const getShippingReport = vi.fn().mockResolvedValue(report());
    const adapterRef = { current: { getShippingReport, getConnectionState: () => 'connected' } as unknown as IBLEAdapter };
    const connectionSessionRef = { current: 1 };
    const hook = renderHook(({ mode }: { mode: DeviceModeStatus['mode'] }) => useBLEShippingReport({
      adapterRef, connectionSessionRef, connectionState: 'connected', deviceModeStatus: { mode } as DeviceModeStatus,
    }), { initialProps: { mode: 'i2cMeasure' as DeviceModeStatus['mode'] } });
    expect(getShippingReport).not.toHaveBeenCalled();
    await act(() => hook.result.current.loadShippingReport());
    hook.rerender({ mode: 'uartBridge' });
    expect(hook.result.current.shippingReportState.status).toBe('stale');
    expect(getShippingReport).toHaveBeenCalledOnce();
  });
  it('invalidates before STM32 reset or maintenance commands, preserving payloads and read-only operations', async () => {
    const invalidateShippingReport = vi.fn();
    const resetDevice = vi.fn().mockResolvedValue(null), writeOtaControl = vi.fn().mockResolvedValue(null), writeStm32UpdateControl = vi.fn().mockResolvedValue(null);
    const hook = renderHook(() => useShippingReportActions({ invalidateShippingReport, resetDevice, writeOtaControl, writeStm32UpdateControl }));
    await hook.result.current.resetDevice('esp32'); await hook.result.current.writeOtaControl('read');
    expect(invalidateShippingReport).not.toHaveBeenCalled();
    await hook.result.current.resetDevice('stm32');
    expect(invalidateShippingReport.mock.invocationCallOrder[0]).toBeLessThan(resetDevice.mock.invocationCallOrder[1]);
    await hook.result.current.writeOtaControl('preparePortal');
    await hook.result.current.writeStm32UpdateControl('activatePortal');
    expect(invalidateShippingReport).toHaveBeenCalledTimes(3);
    expect(writeStm32UpdateControl).toHaveBeenCalledExactlyOnceWith('activatePortal', undefined);
  });
  it('does not read during connection; first request loads once and subsequent tabs use memory', async () => {
    const hook = setup(); expect(hook.getShippingReport).not.toHaveBeenCalled();
    await act(() => hook.result.current.loadShippingReport());
    await act(() => hook.result.current.loadShippingReport());
    expect(hook.getShippingReport).toHaveBeenCalledOnce(); expect(hook.result.current.shippingReportState.status).toBe('ready');
  });
  it('deduplicates simultaneous tabs and drops delayed prior-session results', async () => {
    const hook = setup(); let resolve!: (value: ReturnType<typeof report>) => void;
    hook.getShippingReport.mockImplementation(() => new Promise((done) => { resolve = done; }));
    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.loadShippingReport(); void hook.result.current.loadShippingReport(); });
    expect(hook.getShippingReport).toHaveBeenCalledOnce();
    hook.connectionSessionRef.current = 2; hook.rerender({ state: 'connected' });
    await act(async () => { resolve(report()); await pending; });
    expect(hook.result.current.shippingReportState.status).toBe('idle'); expect(hook.result.current.shippingReportState.report).toBeNull();
  });
  it('shows a failure and retries only after a deliberate request', async () => {
    const hook = setup(); hook.getShippingReport.mockRejectedValueOnce(new Error('失敗'));
    await act(() => hook.result.current.loadShippingReport());
    expect(hook.result.current.shippingReportState.status).toBe('communication');
    expect(hook.getShippingReport).toHaveBeenCalledOnce();
    await act(() => hook.result.current.loadShippingReport());
    await waitFor(() => expect(hook.result.current.shippingReportState.status).toBe('ready'));
    hook.rerender({ state: 'disconnected' });
    expect(hook.result.current.shippingReportState.report).toBeNull();
  });
});

it('normalizes external diagnostics in report details', async () => {
  const hook = setup();
  hook.getShippingReport.mockRejectedValueOnce(new Error('BluetoothLE error'));
  await act(async () => { await hook.result.current.loadShippingReport(); });
  expect(hook.result.current.shippingReportState).toMatchObject({ status: 'communication', message: 'BLE error' });
});
