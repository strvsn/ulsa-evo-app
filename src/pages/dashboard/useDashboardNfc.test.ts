import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishNfcRoutingIntent } from '../../services/nfc/intent';
import type { BLEConnectionState } from '../../hooks/useBLE';
import { useBleConnectionModal } from './useBleConnectionModal';
import { NATIVE_BLE_SCAN_TOTAL_TIMEOUT_MS } from './useContinuousNativeBleScan';
import { useDashboardNfc as useDashboardNfcImpl } from './useDashboardNfc';

const device = vi.hoisted(() => ({ nativeIos: false }));
vi.mock('../../services/nativeRuntime', () => ({ isNativeIosDevice: () => device.nativeIos }));
const nfc = vi.hoisted(() => ({
  isNfcReaderAvailable: vi.fn(() => true),
  readNfcUrl: vi.fn(),
  inspectNfcTag: vi.fn(),
  writeNfcUrl: vi.fn(async () => ({ verified: true })),
}));
vi.mock('../../services/nfc/nfcReader', () => nfc);

type BleNfc = Parameters<typeof useDashboardNfcImpl>[0];
const useDashboardNfc = (ble: BleNfc, stopBleModalScan: () => void = vi.fn()) =>
  useDashboardNfcImpl(ble, stopBleModalScan);
const route = '1234567890ab';
const targetUrl = `https://ulsa-evo.strvsn.net/app/open#nfc=v2-${route}`;
const inspection = {
  currentUrl: 'https://example.test/old', recordCount: 1, writable: true,
  capacityBytes: 144, snapshotToken: 'a'.repeat(64),
};
const makeBle = (serial: string | null, advertisedRoutingId?: string): BleNfc => ({
  connectionState: 'connected',
  connectedDevice: { deviceId: 'device-a', name: 'ULSA EVO', routingId: advertisedRoutingId },
  deviceInfo: { productSerial: serial },
  error: null,
  isSupported: true,
  platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
  connectToRoutingId: vi.fn(async () => undefined),
  cancelNfcRouting: vi.fn(async () => undefined),
} as unknown as BleNfc);

beforeEach(() => {
  device.nativeIos = false;
  nfc.inspectNfcTag.mockResolvedValue(inspection);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  nfc.readNfcUrl.mockReset();
  nfc.inspectNfcTag.mockReset();
  nfc.writeNfcUrl.mockClear();
});

describe('NFC-directed connection intent', () => {
  it('invalidates an open dialog scan before routing and never retries it behind NFC', async () => {
    vi.useFakeTimers();
    device.nativeIos = true;
    let finishManualScan!: () => void;
    const scanAndConnect = vi.fn(() => new Promise<void>((resolve) => { finishManualScan = resolve; }));
    const cancelScan = vi.fn(async () => undefined);
    const ble = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(({ connectionState }: { connectionState: BLEConnectionState }) => {
      const modal = useBleConnectionModal({
        connectionState, availableDevices: [], error: null, platformInfo: ble.platformInfo,
        scanAndConnect, cancelScan, connectToDevice: vi.fn(async () => undefined),
      });
      const nfcState = useDashboardNfc({ ...ble, connectionState }, modal.handleBLEModalDismiss);
      return { modal, nfcState };
    }, { initialProps: { connectionState: 'disconnected' as BLEConnectionState } });

    act(() => hook.result.current.modal.handleStatusCardClick());
    expect(scanAndConnect).toHaveBeenCalledOnce();
    hook.rerender({ connectionState: 'scanning' });
    expect(hook.result.current.modal.showBLEModal).toBe(true);

    act(() => publishNfcRoutingIntent(route));
    expect(cancelScan).toHaveBeenCalledOnce();
    expect(hook.result.current.modal.showBLEModal).toBe(false);
    expect(hook.result.current.modal.isContinuousNativeScanActive).toBe(false);
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();

    hook.rerender({ connectionState: 'disconnected' });
    await act(async () => { finishManualScan(); await Promise.resolve(); });
    expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route);
    await act(async () => vi.advanceTimersByTimeAsync(NATIVE_BLE_SCAN_TOTAL_TIMEOUT_MS + 1000));
    expect(scanAndConnect).toHaveBeenCalledOnce();
    expect(hook.result.current.modal.showBLEModal).toBe(false);
    hook.unmount();
  });
  it('starts one native directed scan only after BLE initialization is ready', async () => {
    device.nativeIos = true;
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      isSupported: false, platformInfo: null } as BleNfc;
    const hook = renderHook(({ value }) => useDashboardNfc(value), { initialProps: { value: ble } });
    act(() => publishNfcRoutingIntent(route));
    expect(hook.result.current.routeNotice?.routingId).toBe(route);
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();
    hook.rerender({ value: { ...ble, platformInfo: {
      platform: 'ios', adapterType: 'Capacitor', isSupported: true,
    }, isSupported: true } as BleNfc });
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));
    hook.rerender({ value: { ...ble, platformInfo: {
      platform: 'ios', adapterType: 'Capacitor', isSupported: true,
    }, isSupported: true } as BleNfc });
    expect(ble.connectToRoutingId).toHaveBeenCalledOnce();
    hook.unmount();
  });

  it('offers retry after a native route finishes without an error or connection', async () => {
    device.nativeIos = true;
    const ble = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledOnce());
    await waitFor(() => expect(hook.result.current.routeNotice?.message)
      .toBe('NFCで指定された本体への接続を再試行できます'));
    hook.unmount();
  });

  it('clears the NFC route only after the connected DIS serial matches the intended unit', async () => {
    device.nativeIos = true;
    const disconnected = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(({ value }) => useDashboardNfc(value), {
      initialProps: { value: disconnected },
    });
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(disconnected.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));
    expect(hook.result.current.panelProps.routingId).toBe(route);

    hook.rerender({ value: makeBle('1234567890AC', '1234567890ac') });
    await waitFor(() => expect(hook.result.current.panelProps.routingId).toBe(route));
    expect(hook.result.current.routeNotice?.routingId).toBe(route);

    hook.rerender({ value: makeBle('1234567890AB', route) });
    await waitFor(() => expect(hook.result.current.panelProps.routingId).toBeNull());
    expect(hook.result.current.panelProps.message).toBe('このNFCタグの本体には接続済みです');
    expect(hook.result.current.routeNotice).toBeNull();
    hook.unmount();
  });

  it('cancels a not-yet-started auto scan when the NFC intent is dismissed', () => {
    device.nativeIos = true;
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      isSupported: false, platformInfo: null } as BleNfc;
    const hook = renderHook(({ value }) => useDashboardNfc(value), { initialProps: { value: ble } });
    act(() => publishNfcRoutingIntent(route));
    act(() => hook.result.current.panelProps.onDismissRoute());
    expect(ble.cancelNfcRouting).toHaveBeenCalledOnce();
    hook.rerender({ value: { ...ble, platformInfo: {
      platform: 'ios', adapterType: 'Capacitor', isSupported: true,
    }, isSupported: true } as BleNfc });
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('cancels the already-started native route when the NFC card is dismissed', async () => {
    device.nativeIos = true;
    const ble = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));

    act(() => hook.result.current.panelProps.onDismissRoute());
    expect(ble.cancelNfcRouting).toHaveBeenCalledOnce();
    expect(hook.result.current.panelProps.routingId).toBeNull();
    hook.unmount();
  });

  it.each([route, '1234567890ac'])('waits for dismissal cleanup before routing the next tag %s', async (nextRoute) => {
    device.nativeIos = true;
    let finishCancellation!: () => void;
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      cancelNfcRouting: vi.fn(() => new Promise<void>((resolve) => { finishCancellation = resolve; })),
    } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));

    act(() => hook.result.current.panelProps.onDismissRoute());
    act(() => publishNfcRoutingIntent(nextRoute));
    expect(ble.cancelNfcRouting).toHaveBeenCalledOnce();
    expect(ble.connectToRoutingId).toHaveBeenCalledOnce();
    expect(hook.result.current.panelProps.message).toContain('中断しています');

    await act(async () => { finishCancellation(); await Promise.resolve(); });
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledTimes(2));
    expect(ble.connectToRoutingId).toHaveBeenLastCalledWith(nextRoute);
    hook.unmount();
  });

  it('does not auto-route a tag after dismissal cleanup fails', async () => {
    device.nativeIos = true;
    let failCancellation!: (error: Error) => void;
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      cancelNfcRouting: vi.fn(() => new Promise<void>((_, reject) => { failCancellation = reject; })),
    } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));

    act(() => hook.result.current.panelProps.onDismissRoute());
    act(() => publishNfcRoutingIntent('1234567890ac'));
    await act(async () => { failCancellation(new Error('stop failed')); await Promise.resolve(); });
    expect(ble.connectToRoutingId).toHaveBeenCalledOnce();
    expect(hook.result.current.panelProps.message).toContain('中断できませんでした');
    hook.unmount();
  });

  it('waits for the old route to end before auto-routing a second tag', async () => {
    device.nativeIos = true;
    let finishCancellation!: () => void;
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      cancelNfcRouting: vi.fn(() => new Promise<void>((resolve) => { finishCancellation = resolve; })),
    } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));

    const secondRoute = '1234567890ac';
    act(() => publishNfcRoutingIntent(secondRoute));
    expect(ble.cancelNfcRouting).toHaveBeenCalledOnce();
    expect(hook.result.current.panelProps.routingId).toBe(secondRoute);
    expect(hook.result.current.panelProps.message).toContain('中断しています');
    expect(ble.connectToRoutingId).toHaveBeenCalledOnce();

    await act(async () => finishCancellation());
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenLastCalledWith(secondRoute));
    expect(ble.connectToRoutingId).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it('does not route the replacement tag if the old connection could not be stopped', async () => {
    device.nativeIos = true;
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      cancelNfcRouting: vi.fn(async () => { throw new Error('stop failed'); }),
    } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));

    const secondRoute = '1234567890ac';
    act(() => publishNfcRoutingIntent(secondRoute));
    await waitFor(() => expect(hook.result.current.panelProps.message).toContain('中断できませんでした'));
    expect(hook.result.current.panelProps.routingId).toBe(secondRoute);
    expect(ble.connectToRoutingId).toHaveBeenCalledOnce();
    hook.unmount();
  });

  it('shows a directed BLE failure on the dashboard while retaining the NFC retry action', async () => {
    device.nativeIos = true;
    const ble = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(({ value }) => useDashboardNfc(value), { initialProps: { value: ble } });
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));
    hook.rerender({ value: { ...ble, error: 'NFCで指定した本体が見つかりません' } });
    expect(hook.result.current.routeNotice).toMatchObject({
      routingId: route, tone: 'error', message: 'NFCで指定した本体が見つかりません',
    });
    act(() => hook.result.current.panelProps.onConnect());
    expect(ble.connectToRoutingId).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it('does not auto-switch a connected native device without confirmation', () => {
    device.nativeIos = true;
    const ble = makeBle('1234567890AC');
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();
    expect(hook.result.current.routeNotice?.tone).toBe('attention');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    act(() => hook.result.current.panelProps.onConnect());
    expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route, true);
    hook.unmount();
  });

  it('does not call an unverified connected unit a different device while its SN is pending', () => {
    const hook = renderHook(() => useDashboardNfc(makeBle(null)));
    act(() => publishNfcRoutingIntent(route));
    expect(hook.result.current.routeNotice?.message).toContain('SNは未確認');
    expect(hook.result.current.routeNotice?.message).not.toContain('別の本体');
    hook.unmount();
  });

  it('shows a verified match immediately while write eligibility is still pending', async () => {
    const hook = renderHook(({ value }) => useDashboardNfc(value), {
      initialProps: { value: makeBle(null, route) },
    });
    act(() => publishNfcRoutingIntent(route));
    expect(hook.result.current.routeNotice?.message).toContain('SNは未確認');
    hook.rerender({ value: makeBle('1234567890AB', route) });
    expect(hook.result.current.routeNotice?.message).toBe('NFCで指定した本体に接続しています');
    expect(hook.result.current.routeNotice?.tone).toBe('progress');
    expect(hook.result.current.panelProps.writeReady).toBe(false);
    await waitFor(() => expect(hook.result.current.routeNotice).toBeNull());
    expect(hook.result.current.panelProps.writeUrl).toBe(targetUrl);
    hook.unmount();
  });

  it('clears the manual NFC connect action when the routed unit is already connected', async () => {
    device.nativeIos = true;
    const ble = makeBle('1234567890AB', route);
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    await waitFor(() => expect(hook.result.current.panelProps.routingId).toBeNull());
    expect(hook.result.current.panelProps.message).toBe('このNFCタグの本体には接続済みです');
    expect(hook.result.current.routeNotice).toBeNull();
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('keeps the browser chooser behind the explicit connect button', () => {
    const ble = { ...makeBle(null), connectionState: 'disconnected',
      platformInfo: { platform: 'web', adapterType: 'WebBluetooth', isSupported: true } } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => publishNfcRoutingIntent(route));
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();
    act(() => hook.result.current.panelProps.onConnect());
    expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route, false);
    hook.unmount();
  });

  it('auto-routes a native in-app tag read once', async () => {
    device.nativeIos = true;
    nfc.readNfcUrl.mockResolvedValue(targetUrl);
    const ble = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => hook.result.current.panelProps.onRead());
    await waitFor(() => expect(ble.connectToRoutingId).toHaveBeenCalledExactlyOnceWith(route));
    hook.unmount();
  });

  it('inspects a tag while disconnected without starting a BLE route or enabling write', async () => {
    const ble = { ...makeBle(null), connectionState: 'disconnected' } as BleNfc;
    const hook = renderHook(() => useDashboardNfc(ble));
    act(() => hook.result.current.panelProps.onInspect());
    await waitFor(() => expect(hook.result.current.panelProps.preview).toEqual(inspection));
    expect(hook.result.current.panelProps.writeReady).toBe(false);
    expect(hook.result.current.panelProps.inspection).toBeNull();
    expect(ble.connectToRoutingId).not.toHaveBeenCalled();
    expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
    hook.unmount();
  });
});

describe('NFC tag creation gate', () => {
  it('requires a live connection and valid DIS product serial; rejects a mismatched advertised route', async () => {
    for (const ble of [
      makeBle(null),
      makeBle('000000000000'),
      { ...makeBle('1234567890AB'), connectionState: 'disconnected' } as BleNfc,
      makeBle('1234567890AB', 'aaaaaaaaaaaa'),
    ]) {
      const hook = renderHook(() => useDashboardNfc(ble));
      await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(false));
      act(() => hook.result.current.panelProps.onPrepareWrite());
      expect(nfc.inspectNfcTag).not.toHaveBeenCalled();
      expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
      if (ble.connectedDevice?.routingId === 'aaaaaaaaaaaa') {
        expect(hook.result.current.panelProps.writeEligibilityWarning).toContain('広告のSN');
      }
      hook.unmount();
    }
  });

  it('allows a valid connected unit without report or optional advertisement metadata, then requires overwrite confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const ble = makeBle('1234567890AB');
    const hook = renderHook(() => useDashboardNfc(ble));
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    expect(hook.result.current.panelProps.advertisementStatus).toBe('unavailable');
    expect(hook.result.current.panelProps.writeUrl).toBe(targetUrl);
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.inspection).toEqual(inspection));
    expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
    act(() => hook.result.current.panelProps.onConfirmWrite());
    await waitFor(() => expect(nfc.writeNfcUrl).toHaveBeenCalledWith(targetUrl, inspection));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(inspection.currentUrl));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('NDEFレコード: 1件'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(`新しいURL: ${targetUrl}`));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('容量: 144バイト'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('SN: 123456-7890AB'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('本体または外箱に記載されたSNと一致することを確認'));
    hook.unmount();
  });

  it('keeps a tag read failure visible when a connected older unit cannot provide its serial', async () => {
    nfc.readNfcUrl.mockRejectedValueOnce(new Error('タグ読取りに失敗しました'));
    const hook = renderHook(() => useDashboardNfc(makeBle(null)));
    act(() => hook.result.current.panelProps.onRead());
    await waitFor(() => expect(hook.result.current.panelProps.message).toBe('タグ読取りに失敗しました'));
    expect(hook.result.current.panelProps.writeEligibilityWarning).toContain('SNを取得できません');
    hook.unmount();
  });

  it.each(['success', 'failure'] as const)('ignores stale write %s after a new NFC route', async (outcome) => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let resolveWrite!: (value: { verified: boolean }) => void;
    let rejectWrite!: (error: Error) => void;
    nfc.writeNfcUrl.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveWrite = resolve;
      rejectWrite = reject;
    }));
    const hook = renderHook(() => useDashboardNfc(makeBle('1234567890AB')));
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.inspection).toEqual(inspection));
    act(() => hook.result.current.panelProps.onConfirmWrite());
    expect(nfc.writeNfcUrl).toHaveBeenCalledOnce();

    act(() => publishNfcRoutingIntent('aaaaaaaaaaaa'));
    expect(hook.result.current.panelProps.routingId).toBe('aaaaaaaaaaaa');
    await act(async () => {
      if (outcome === 'success') resolveWrite({ verified: true });
      else rejectWrite(new Error('古い書込みのエラー'));
      await Promise.resolve();
    });
    expect(hook.result.current.panelProps.message).toBeNull();
    expect(hook.result.current.panelProps.busy).toBe(false);
    hook.unmount();
  });

  it('does not offer overwrite for a read-only tag', async () => {
    nfc.inspectNfcTag.mockResolvedValueOnce({ ...inspection, writable: false });
    const ble = makeBle('1234567890AB', route);
    const hook = renderHook(() => useDashboardNfc(ble));
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    expect(hook.result.current.panelProps.advertisementStatus).toBe('matched');
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.message).toContain('書込み不可'));
    expect(hook.result.current.panelProps.inspection).toMatchObject({
      currentUrl: inspection.currentUrl, writable: false, capacityBytes: 144,
    });
    act(() => hook.result.current.panelProps.onConfirmWrite());
    expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('keeps UID-unavailable tags inspectable without offering overwrite', async () => {
    nfc.inspectNfcTag.mockResolvedValueOnce({ ...inspection, snapshotToken: undefined, writeSupported: false });
    const hook = renderHook(() => useDashboardNfc(makeBle('1234567890AB', route)));
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.message).toContain('個体確認付き書込みに対応していません'));
    expect(hook.result.current.panelProps.inspection?.writeSupported).toBe(false);
    act(() => hook.result.current.panelProps.onConfirmWrite());
    expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('explains Web preflight limits before an explicit Web write', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    nfc.inspectNfcTag.mockResolvedValueOnce({
      currentUrl: targetUrl, recordCount: 1, writable: null, capacityBytes: null,
    });
    const ble = makeBle('1234567890AB');
    const hook = renderHook(() => useDashboardNfc(ble));
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.inspection?.capacityBytes).toBeNull());
    act(() => hook.result.current.panelProps.onConfirmWrite());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Web NFCではタグの同一性・書込み可否・容量を事前保証できません'));
    expect(nfc.writeNfcUrl).toHaveBeenCalledOnce();
    hook.unmount();
  });

  it('invalidates an inspected tag if the advertised route later conflicts with the product serial', async () => {
    const ble = makeBle('1234567890AB', route);
    const hook = renderHook(({ value }) => useDashboardNfc(value), { initialProps: { value: ble } });
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.inspection).toEqual(inspection));
    hook.rerender({ value: makeBle('1234567890AB', 'aaaaaaaaaaaa') });
    await waitFor(() => expect(hook.result.current.panelProps.inspection).toBeNull());
    act(() => hook.result.current.panelProps.onConfirmWrite());
    expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('never uses a route derived from the previously connected product serial for a new unit', async () => {
    const ble = makeBle('1234567890AB');
    const hook = renderHook(({ value }) => useDashboardNfc(value), {
      initialProps: { value: ble },
    });
    await waitFor(() => expect(hook.result.current.panelProps.writeReady).toBe(true));
    act(() => hook.result.current.panelProps.onPrepareWrite());
    await waitFor(() => expect(hook.result.current.panelProps.inspection).toEqual(inspection));

    hook.rerender({ value: makeBle('1234567890AC') });
    expect(hook.result.current.panelProps.writeReady).toBe(false);
    expect(hook.result.current.panelProps.inspection).toBeNull();
    act(() => hook.result.current.panelProps.onConfirmWrite());
    expect(nfc.writeNfcUrl).not.toHaveBeenCalled();
    hook.unmount();
  });
});

it.each(['NFC_USER_CANCELLED', 'NFC_TIMEOUT', 'NFC_INTERRUPTED'])('only silences user cancellation (%s)', async code => {
  const ble = makeBle(null);
  const hook = renderHook(() => useDashboardNfc(ble));
  nfc.readNfcUrl.mockRejectedValueOnce(Object.assign(new Error('中断'), { code }));
  await act(async () => hook.result.current.panelProps.onRead());
  expect(hook.result.current.panelProps.message).toBe(code === 'NFC_USER_CANCELLED' ? null : '中断');
  expect(hook.result.current.panelProps.busy).toBe(false);
  expect(ble.connectToRoutingId).not.toHaveBeenCalled();
  hook.unmount();
});
