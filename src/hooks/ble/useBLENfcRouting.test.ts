import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MutableRefObject } from 'react';
import type { IBLEAdapter } from '../../services/ble';
import { useBLENfcRouting } from './useBLENfcRouting';

const route = '1234567890ab';
const selected = { deviceId: 'opaque-device', name: 'ULSA EVO #7', nodeId: 7 };

const setup = (adapterType: 'WebBluetooth' | 'Capacitor', state: 'disconnected' | 'connected') => {
  const adapter = {
    getConnectionState: vi.fn(() => state),
    getProductSerialNumber: vi.fn(async () => null as string | null),
    scanAndSelect: vi.fn(async () => selected),
    scanDevices: vi.fn(async () => [] as Array<typeof selected & { routingId?: string }>),
    disconnect: vi.fn(async () => undefined),
  };
  const connectToDevice = vi.fn(async () => undefined);
  const setError = vi.fn();
  const setConnectionState = vi.fn();
  const handleDisconnect = vi.fn();
  const options: Parameters<typeof useBLENfcRouting>[0] = {
    connectionSessionRef: { current: 1 },
    adapterRef: { current: adapter as unknown as IBLEAdapter } as MutableRefObject<IBLEAdapter | null>,
    connectionInFlightRef: { current: false },
    disconnectUncertainRef: { current: false },
    platformInfo: { platform: adapterType === 'Capacitor' ? 'ios' : 'web', adapterType, isSupported: true },
    cancelScan: vi.fn(async () => undefined),
    connectToDevice,
    handleDisconnect,
    setConnectionState,
    setError,
  };
  const hook = renderHook(() => useBLENfcRouting(options));
  return { adapter, connectToDevice, setError, setConnectionState, handleDisconnect, options, hook };
};

describe('NFC-directed BLE selection', () => {
  it.each(['WebBluetooth', 'Capacitor'] as const)('preserves the live %s session if the serial read fails', async platform => {
    const { adapter, hook, setConnectionState, setError } = setup(platform, 'connected');
    adapter.getProductSerialNumber.mockRejectedValueOnce(new Error('GATT read failed'));
    await act(() => hook.result.current.connectToRoutingId(route, true));
    expect(setConnectionState).not.toHaveBeenCalled();
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith(expect.stringContaining('再試行'));
  });

  it.each(['WebBluetooth', 'Capacitor'] as const)('ignores a late serial after %s reconnects', async platform => {
    const { adapter, hook, setError, options } = setup(platform, 'connected');
    adapter.getProductSerialNumber.mockImplementationOnce(async () => {
      options.connectionSessionRef.current++;
      return '1234567890AC';
    });
    await act(() => hook.result.current.connectToRoutingId(route, true));
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalled();
  });

  it('keeps the current native link when DIS returns no serial', async () => {
    const { adapter, hook, setError } = setup('Capacitor', 'connected');
    await act(() => hook.result.current.connectToRoutingId(route, true));
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith(expect.stringContaining('手動'));
  });

  it('uses the browser chooser only after an explicit call, then requests a DIS-checked connection', async () => {
    const { adapter, connectToDevice, hook } = setup('WebBluetooth', 'disconnected');
    expect(adapter.scanAndSelect).not.toHaveBeenCalled();
    await act(async () => hook.result.current.connectToRoutingId(route));
    expect(adapter.scanAndSelect).toHaveBeenCalledOnce();
    expect(connectToDevice).toHaveBeenCalledWith(selected, route, expect.any(Function), expect.any(Function));
  });

  it('does not select a native advertisement without the v2 product serial suffix', async () => {
    const { adapter, connectToDevice, setError, hook } = setup('Capacitor', 'disconnected');
    adapter.scanDevices.mockResolvedValueOnce([selected]); // old firmware advertises no routing hint
    await act(async () => hook.result.current.connectToRoutingId(route));
    expect(adapter.scanDevices).toHaveBeenCalledWith(undefined, route);
    expect(connectToDevice).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith(expect.stringContaining('見つかりません'));
  });

  it('refuses an ambiguous native route instead of choosing a BLE address', async () => {
    const { adapter, connectToDevice, setError, hook } = setup('Capacitor', 'disconnected');
    adapter.scanDevices.mockResolvedValueOnce([
      { ...selected, routingId: route }, { ...selected, deviceId: 'other-device', routingId: route },
    ]);
    await act(async () => hook.result.current.connectToRoutingId(route));
    expect(connectToDevice).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith(expect.stringContaining('複数'));
  });

  it('keeps a Web BLE connection intact when a different tag needs a fresh chooser gesture', async () => {
    const { adapter, connectToDevice, setError, hook } = setup('WebBluetooth', 'connected');
    adapter.getProductSerialNumber.mockResolvedValueOnce('1234567890AC');
    await act(async () => hook.result.current.connectToRoutingId(route, true));
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(adapter.scanAndSelect).not.toHaveBeenCalled();
    expect(connectToDevice).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith(expect.stringContaining('切断してから'));
  });

  it('stops an active native NFC scan and ignores a matching result delivered after dismissal', async () => {
    const { adapter, connectToDevice, setError, setConnectionState, options, hook } = setup('Capacitor', 'disconnected');
    let finishScan!: (devices: Array<typeof selected & { routingId?: string }>) => void;
    adapter.scanDevices.mockReturnValueOnce(new Promise((resolve) => { finishScan = resolve; }));

    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.connectToRoutingId(route); });
    await vi.waitFor(() => expect(adapter.scanDevices).toHaveBeenCalledOnce());

    let cancelling!: Promise<void>;
    act(() => { cancelling = hook.result.current.cancelNfcRouting(); });
    expect(options.cancelScan).toHaveBeenCalledTimes(2); // preempt normal scan, then stop NFC scan
    expect(setConnectionState.mock.calls.some(([value]) => typeof value === 'function' &&
      value('scanning') === 'disconnected')).toBe(true);
    finishScan([{ ...selected, routingId: route }]);
    await act(async () => Promise.all([pending, cancelling]));

    expect(connectToDevice).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalledWith(expect.stringContaining('見つかりません'));
  });

  it('does not start a native NFC scan if dismissed during initial scan shutdown', async () => {
    const { adapter, connectToDevice, options, hook } = setup('Capacitor', 'disconnected');
    let finishStop!: () => void;
    vi.mocked(options.cancelScan).mockReturnValueOnce(new Promise((resolve) => { finishStop = resolve; }));

    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.connectToRoutingId(route); });
    expect(options.cancelScan).toHaveBeenCalledOnce();
    let cancelling!: Promise<void>;
    act(() => { cancelling = hook.result.current.cancelNfcRouting(); });
    finishStop();
    await act(async () => Promise.all([pending, cancelling]));

    expect(adapter.scanDevices).not.toHaveBeenCalled();
    expect(connectToDevice).not.toHaveBeenCalled();
  });

  it('ignores a late browser chooser result after the NFC route is dismissed', async () => {
    const { adapter, connectToDevice, setConnectionState, hook } = setup('WebBluetooth', 'disconnected');
    let finishChooser!: (device: typeof selected) => void;
    adapter.scanAndSelect.mockReturnValueOnce(new Promise((resolve) => { finishChooser = resolve; }));

    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.connectToRoutingId(route); });
    await vi.waitFor(() => expect(adapter.scanAndSelect).toHaveBeenCalledOnce());
    let cancelling!: Promise<void>;
    act(() => { cancelling = hook.result.current.cancelNfcRouting(); });
    finishChooser(selected);
    await act(async () => Promise.all([pending, cancelling]));

    expect(connectToDevice).not.toHaveBeenCalled();
    expect(setConnectionState.mock.calls.some(([value]) => typeof value === 'function' &&
      value('scanning') === 'disconnected')).toBe(true);
  });
});
