import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { IBLEAdapter } from '../../services/ble';
import { useBLEInstalledDemoVerification } from './useBLEInstalledDemoVerification';

const expected = {
  version: '1.0.0',
  revision: 123,
  commit: '0123456789abcdef0123456789abcdef01234567',
};

const adapter = (deviceCount = 1, softwareRevision = 'r123.g0123456789ab.demo') => ({
  scanDevices: vi.fn().mockResolvedValue(Array.from({ length: deviceCount }, (_, index) => ({
    deviceId: `device-${index}`,
    name: `ULSA EVO #${index}`,
  }))),
  getConnectionState: vi.fn().mockReturnValue('connected'),
  getDeviceInfo: vi.fn().mockResolvedValue({
    firmwareRevision: '1.0.0',
    softwareRevision,
    manufacturerName: 'STRVSN',
    modelNumber: 'ULSA EVO',
  }),
  disconnect: vi.fn().mockResolvedValue(undefined),
}) as unknown as IBLEAdapter;

describe('installed Demo BLE verification', () => {
  it('connects the only candidate and verifies its identity', async () => {
    const mockAdapter = adapter();
    const connectToDevice = vi.fn().mockResolvedValue(undefined);
    const setDeviceInfo = vi.fn();
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mockAdapter },
      disconnect: mockAdapter.disconnect,
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice,
      setDeviceInfo,
    }));
    await expect(result.current(expected)).resolves.toBeUndefined();
    expect(connectToDevice).toHaveBeenCalledOnce();
    expect(setDeviceInfo).toHaveBeenCalledOnce();
  });

  it('rejects multiple candidates and an identity mismatch', async () => {
    const multiple = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: adapter(2) },
      disconnect: vi.fn(),
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: vi.fn(),
      setDeviceInfo: vi.fn(),
    }));
    await expect(multiple.result.current(expected)).rejects.toThrow('複数');

    const mismatchAdapter = adapter(1, 'r124.g0123456789ab.demo');
    const mismatch = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mismatchAdapter },
      disconnect: mismatchAdapter.disconnect,
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: vi.fn().mockResolvedValue(undefined),
      setDeviceInfo: vi.fn(),
    }));
    await expect(mismatch.result.current(expected)).rejects.toThrow(
      '期待: FW=1.0.0, Build=r123.g0123456789ab.demo / ' +
      '実機: FW=1.0.0, Build=r124.g0123456789ab.demo'
    );
    expect(mismatchAdapter.disconnect).toHaveBeenCalledOnce();
  });

  it('uses the lifecycle disconnect when the initial DIS read rejects', async () => {
    const mock = adapter();
    vi.mocked(mock.getDeviceInfo).mockRejectedValue(new Error('read failed'));
    const disconnect = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mock },
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: vi.fn(), disconnect, setDeviceInfo: vi.fn(),
    }));
    await expect(result.current(expected)).rejects.toThrow('バージョン情報を取得できません');
    expect(disconnect).toHaveBeenCalledOnce();
    expect(mock.disconnect).not.toHaveBeenCalled();
  });

  it('reports missing identity fields as unverified rather than a firmware mismatch', async () => {
    const missingInfoAdapter = adapter(1);
    vi.mocked(missingInfoAdapter.getDeviceInfo).mockResolvedValue({
      firmwareRevision: '',
      softwareRevision: '',
      manufacturerName: '',
      modelNumber: '',
    });
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: missingInfoAdapter },
      disconnect: missingInfoAdapter.disconnect,
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: vi.fn().mockResolvedValue(undefined),
      setDeviceInfo: vi.fn(),
    }));
    await expect(result.current(expected)).rejects.toThrow('バージョン情報を読み取れず');
    expect(missingInfoAdapter.disconnect).toHaveBeenCalledOnce();
  });

  it('shows safe expected and actual identity details for trailing garbage', async () => {
    const trailingGarbage = '\u0000\ufffd\n<script>device-secret</script>';
    const actualSoftwareRevision = `r123.g0123456789ab.demo${trailingGarbage}`;
    const mismatchAdapter = adapter(1, actualSoftwareRevision);
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mismatchAdapter },
      disconnect: mismatchAdapter.disconnect,
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: vi.fn().mockResolvedValue(undefined),
      setDeviceInfo: vi.fn(),
    }));

    const error = await result.current(expected).then(
      () => null,
      (caught: unknown) => caught instanceof Error ? caught : null
    );
    expect(error?.message).toContain(
      '期待: FW=1.0.0, Build=r123.g0123456789ab.demo / ' +
      `実機: FW=1.0.0, Build=r123.g0123456789ab.demo + ` +
      `末尾に不要データ（${Array.from(trailingGarbage).length}文字）`
    );
    expect(error?.message).not.toContain('device-secret');
    expect(error?.message).not.toContain('\u0000');
    expect(error?.message).not.toContain('<script>');
    expect(mismatchAdapter.disconnect).toHaveBeenCalledOnce();
  });

  it('does not expose an unrecognized identity value', async () => {
    const privateSentinel = `private-value-${'x'.repeat(200)}`;
    const mismatchAdapter = adapter(1, privateSentinel);
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mismatchAdapter },
      disconnect: mismatchAdapter.disconnect,
      platformInfo: { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: vi.fn().mockResolvedValue(undefined),
      setDeviceInfo: vi.fn(),
    }));

    const error = await result.current(expected).then(
      () => null,
      (caught: unknown) => caught instanceof Error ? caught : null
    );
    expect(error?.message).toContain(
      `実機: FW=1.0.0, Build=判別不能（${Array.from(privateSentinel).length}文字）`
    );
    expect(error?.message).not.toContain(privateSentinel);
    expect(error?.message.length).toBeLessThan(240);
    expect(mismatchAdapter.disconnect).toHaveBeenCalledOnce();
  });

  it('uses the browser chooser, then verifies the same Demo identity on Web Bluetooth', async () => {
    const mockAdapter = {
      scanAndSelect: vi.fn().mockResolvedValue({
        deviceId: 'web-device',
        name: 'ULSA EVO #0',
        nodeId: 0,
      }),
      getConnectionState: vi.fn().mockReturnValue('connected'),
      getDeviceInfo: vi.fn().mockResolvedValue({
        firmwareRevision: '1.0.0',
        softwareRevision: 'r123.g0123456789ab.demo',
        manufacturerName: 'STRVSN',
        modelNumber: 'ULSA EVO',
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
    } as unknown as IBLEAdapter;
    const connectToDevice = vi.fn().mockResolvedValue(undefined);
    const setDeviceInfo = vi.fn();
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mockAdapter },
      disconnect: mockAdapter.disconnect,
      platformInfo: { platform: 'web', adapterType: 'WebBluetooth', isSupported: true },
      connectToDevice,
      setDeviceInfo,
    }));

    await expect(result.current(expected)).resolves.toBeUndefined();
    expect(mockAdapter.scanAndSelect).toHaveBeenCalledOnce();
    expect(connectToDevice).toHaveBeenCalledWith({
      deviceId: 'web-device',
      name: 'ULSA EVO #0',
      nodeId: 0,
      rssi: undefined,
    });
    expect(setDeviceInfo).toHaveBeenCalledOnce();
  });
});

describe('verification after losing the firmware transfer response', () => {
  const productSerial = '1234567890AB';
  const deviceId = 'device-0';
  const setup = (web = false, count = 1) => {
    const mock = adapter(count);
    mock.getConnectionState = vi.fn().mockReturnValue('connected');
    mock.getProductSerialNumber = vi.fn().mockResolvedValue(productSerial);
    mock.scanAndSelect = vi.fn().mockResolvedValue({ deviceId, name: 'ULSA EVO #0' });
    const connect = vi.fn().mockResolvedValue(undefined);
    const setInfo = vi.fn();
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mock },
      disconnect: mock.disconnect,
      platformInfo: web
        ? { platform: 'web', adapterType: 'WebBluetooth', isSupported: true }
        : { platform: 'ios', adapterType: 'Capacitor', isSupported: true },
      connectToDevice: connect,
      setDeviceInfo: setInfo,
    }));
    return { mock, connect, setInfo, verify: result.current };
  };

  it.each([true, false])('checks the DIS serial even when the BLE ID changed (Web=%s)', async web => {
    const { mock, verify, connect, setInfo } = setup(web);
    await verify({ ...expected, productSerial, deviceId: 'previous', nodeId: 5 });
    expect(connect).toHaveBeenCalledOnce();
    expect(mock.getProductSerialNumber).toHaveBeenCalledOnce();
    expect(setInfo).toHaveBeenCalledWith(expect.objectContaining({ productSerial }));
    expect(mock.disconnect).not.toHaveBeenCalled();
  });

  it.each([true, false])('rejects a different serial even on the same BLE ID and build (Web=%s)', async web => {
    const { mock, verify, setInfo } = setup(web);
    mock.getProductSerialNumber = vi.fn().mockResolvedValue('1234567890AC');
    await expect(verify({ ...expected, deviceId, nodeId: 0, productSerial })).rejects.toThrow('製造番号が異なります');
    expect(mock.getProductSerialNumber).toHaveBeenCalledOnce();
    expect(mock.disconnect).toHaveBeenCalledOnce();
    expect(setInfo).not.toHaveBeenCalled();
  });

  it('never falls back to a matching BLE ID when a required serial cannot be read', async () => {
    const { mock, verify, setInfo } = setup();
    mock.getProductSerialNumber = vi.fn().mockRejectedValue(new Error('unavailable'));
    await expect(verify({ ...expected, deviceId, productSerial })).rejects.toThrow('製造番号を読み取れません');
    expect(mock.disconnect).toHaveBeenCalledOnce();
    expect(setInfo).not.toHaveBeenCalled();
  });

  it.each([true, false])('rejects an unexpected BLE ID before connecting (Web=%s)', async web => {
    const { verify, connect } = setup(web);
    await expect(verify({ ...expected, deviceId: 'device-1', nodeId: 0 })).rejects.toThrow('同じ本体か確認できません');
    expect(connect).not.toHaveBeenCalled();
  });

  it('checks firmware identity even with an exact BLE ID', async () => {
    const { verify, setInfo, mock } = setup();
    await expect(verify({ ...expected, deviceId, commit: 'a'.repeat(40) })).rejects.toThrow('バージョンが更新データと一致しません');
    expect(mock.disconnect).toHaveBeenCalledOnce();
    expect(setInfo).not.toHaveBeenCalled();
  });

  it.each([
    [null, undefined],
    ['ULSA EVO #5', undefined],
    ['ULSA EVO #0 extra', 0],
    ['other #0', 0],
    ['ULSA EVO #0', 1],
    ['ULSA EVO #1', 0],
  ] as const)('refuses an unreadable or conflicting node label (%s, %s)', async (name, nodeId) => {
    const { mock, connect, verify } = setup(true);
    vi.mocked(mock.scanAndSelect).mockResolvedValue({ deviceId, nodeId, name });
    await expect(verify({ ...expected, nodeId: 0 })).rejects.toThrow('本体番号');
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([[null, 0], ['ULSA EVO #0', undefined]] as const)('allows a single candidate with a consistent zero label (%s, %s)', async (name, nodeId) => {
    const { mock, verify, setInfo } = setup(true);
    vi.mocked(mock.scanAndSelect).mockResolvedValue({ deviceId, nodeId, name });
    await expect(verify({ ...expected, nodeId: 0 })).resolves.toBeUndefined();
    expect(mock.getDeviceInfo).toHaveBeenCalledOnce();
    expect(setInfo).toHaveBeenCalledOnce();
  });

  it('never uses a matching node label to select among multiple units or suggests powering off', async () => {
    const { verify, connect } = setup(false, 2);
    const message = await verify({ ...expected, nodeId: 0 }).catch((error: Error) => error.message);
    expect(message).toContain('複数');
    expect(message).not.toMatch(/電源を切|転送済み/);
    expect(connect).not.toHaveBeenCalled();
  });

  it('does not indicate transfer success when scanning times out', async () => {
    vi.useFakeTimers();
    try {
      const { verify, connect } = setup(false, 0);
      const result = verify({ ...expected, nodeId: 0 }).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(60000);
      expect(await result).toContain('本体が見つかりません');
      expect(await result).not.toMatch(/完了|転送済み/);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not use stale device info after disconnection', async () => {
    const { mock, verify, setInfo } = setup();
    mock.getConnectionState = vi.fn().mockReturnValueOnce('connected').mockReturnValue('disconnected');
    await expect(verify({ ...expected, deviceId })).rejects.toThrow('接続が途切れました');
    expect(setInfo).not.toHaveBeenCalled();
  });
});

describe('firmware verification ownership', () => {
  it.each(['web', 'ios', 'android'] as const)('rejects a late identity after reconnect on %s', async platform => {
    const mock = adapter();
    const candidate = { deviceId: 'device-0', name: 'ULSA EVO #0' };
    mock.scanAndSelect = vi.fn().mockResolvedValue(candidate);
    let generation = 1;
    Object.assign(mock, { captureConnection: (id: string) => {
      const saved = generation;
      return () => id === candidate.deviceId && generation === saved;
    } });
    const original = mock.getDeviceInfo;
    mock.getDeviceInfo = vi.fn(async () => {
      const info = await original();
      generation++;
      return info;
    });
    const setDeviceInfo = vi.fn();
    const { result } = renderHook(() => useBLEInstalledDemoVerification({
      adapterRef: { current: mock },
      disconnect: mock.disconnect,
      platformInfo: { platform, adapterType: platform === 'web' ? 'WebBluetooth' : 'Capacitor', isSupported: true },
      connectToDevice: vi.fn().mockResolvedValue(undefined), setDeviceInfo,
    }));
    await expect(result.current(expected)).rejects.toThrow('接続');
    expect(setDeviceInfo).not.toHaveBeenCalled();
    expect(mock.disconnect).not.toHaveBeenCalled();
  });
});
