import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_DEMO_SOFT_AP } from '../../services/ota/initialDemoOta';
import { firmwareUpdateError, installedDemoVerificationError } from './firmwareUpdateError';
import { useWebEsp32Check } from './useWebEsp32Check';

const initial = {
  ...INITIAL_DEMO_SOFT_AP, ip: '192.168.4.1', token: 'd'.repeat(32), contractVersion: 1,
  sessionOrigin: 'initial_setup', firmwareProfile: 'initial', targetProfile: 'demo',
  purpose: 'esp32_ota', remainingSeconds: 120,
};
const status = {
  sessionOrigin: 'initial_setup', purpose: 'esp32_ota', targetProfile: 'demo',
  ssid: initial.ssid, nodeId: 123, initialSetup: true, firmwareProfile: 'initial', portalActive: true,
  updating: false, remainingSeconds: 119,
};
const response = (body: unknown, code = 200) => ({ ok: code === 200, status: code, json: async () => body });
const setup = (userAgent = 'Windows Chrome/156.0') => {
  const query = vi.fn().mockResolvedValue({ state: 'granted' });
  const request = vi.fn();
  vi.stubGlobal('navigator', { userAgent, permissions: { query } });
  vi.stubGlobal('fetch', request);
  const { result } = renderHook(() => useWebEsp32Check({
    active: true, initial: true, nonce: '0'.repeat(64), session: null, release: 'demo', firmware: {
      releaseId: 'demo', file: new File(['demo'], 'demo.bin'),
      identity: { profile: 'demo', version: '1.0.3', revision: 12, dirty: false,
        sha256: 'a'.repeat(64), commit: '1'.repeat(40) },
    },
  }));
  return { query, request, result, message: () => firmwareUpdateError(result.current.error) };
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('initial Web Wi-Fi checks', () => {
  it('invalidates a verified initial session if the same release now has different bytes', async () => {
    const request = vi.fn().mockResolvedValueOnce(response(initial)).mockResolvedValueOnce(response(status));
    vi.stubGlobal('fetch', request);
    const { result, rerender } = renderHook((sha256: string) => useWebEsp32Check({
      active: true, initial: true, nonce: '0'.repeat(64), session: null, release: 'demo', firmware: {
        releaseId: 'demo', file: new File(['demo'], 'demo.bin'),
        identity: { profile: 'demo', version: '1.0.3', revision: 12, dirty: false,
          sha256, commit: '1'.repeat(40) },
      },
    }), { initialProps: 'a'.repeat(64) });
    await act(() => result.current.check());
    expect(result.current.ready).toBe(true);
    rerender('b'.repeat(64));
    expect(result.current.session).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    [404, 'ファームウェアが非対応'],
    [409, '別の初回セットアップ'],
    [400, '更新データ'],
  ] as const)('distinguishes claim HTTP %i without retrying', async (code, copy) => {
    const { request, result, message } = setup();
    request.mockResolvedValue(response({}, code));
    await act(() => result.current.check());
    expect(message()).toContain(copy);
    expect(message()).not.toMatch(/HTTP|session|iOS|Android/);
    expect(request).toHaveBeenCalledOnce();
    expect(result.current.ready).toBe(false);
  });

  it.each([
    [null, '接続先'], [{ ...initial, remainingSeconds: 0 }, '有効期限'],
    [{ ...initial, remainingSeconds: '300' }, '接続先'],
  ] as const)('rejects invalid or expired claims before requesting status', async (claim, copy) => {
    const { request, result, message } = setup();
    request.mockResolvedValue(response(claim));
    await act(() => result.current.check());
    expect(message()).toContain(copy);
    expect(request).toHaveBeenCalledOnce();
    expect(result.current.session).toBeNull();
  });

  it.each(['Android 17 Chrome/156.0', 'Windows Chrome/156.0'])('limits Chrome OS settings instructions to Android on %s', async ua => {
    const { request, result, message } = setup(ua);
    request.mockRejectedValue(new TypeError('Failed to fetch'));
    await act(() => result.current.check());
    expect(message()).toContain('更新用Wi-Fi');
    expect(message()).not.toMatch(/iOS|iPhone/);
    if (ua.includes('Android')) {
      expect(message()).toContain('付近のデバイス');
    } else {
      expect(message()).toContain('サイト設定');
      expect(message()).not.toMatch(/付近のデバイス|Android/);
    }
    expect(request).toHaveBeenCalledOnce();
  });

  it('relies on explicit HTTP checks when the permission query is unsupported', async () => {
    const { query, request, result } = setup();
    query.mockRejectedValue(new TypeError('Unsupported'));
    request.mockResolvedValueOnce(response(initial)).mockResolvedValueOnce(response(status));
    expect(query).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    await act(() => result.current.check());
    expect(query.mock.calls).toEqual([[{ name: 'local-network' }]]);
    expect(result.current.ready).toBe(true);
    expect(result.current.session?.nodeId).toBe(status.nodeId);
  });

  it('does not misclassify a status 409 as another initial claim', async () => {
    const { request, result, message } = setup();
    request.mockResolvedValueOnce(response(initial)).mockResolvedValueOnce(response({}, 409));
    await act(() => result.current.check());
    expect(message()).toContain('接続先');
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.current.session).toBeNull();
  });

  it.each(['success', 'network', 'denied', 'closed'])('bounds the status retry after a successful claim (%s)', async outcome => {
    vi.useFakeTimers();
    const { request, query, result, message } = setup();
    request.mockResolvedValueOnce(response(initial)).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    if (outcome === 'denied') query.mockResolvedValueOnce({ state: 'granted' }).mockResolvedValue({ state: 'denied' });
    if (outcome === 'success') request.mockResolvedValue(response(status));
    if (outcome === 'network') request.mockRejectedValue(new TypeError('Failed to fetch'));
    await act(async () => {
      const checking = result.current.check();
      await vi.advanceTimersByTimeAsync(100);
      if (outcome === 'closed') result.current.reset();
      await vi.advanceTimersByTimeAsync(1000);
      await checking;
    });
    const urls = request.mock.calls.map(([url]) => new URL(url).pathname);
    expect(urls.filter(url => url === '/initial/ota-session')).toHaveLength(1);
    expect(urls.filter(url => url === '/status')).toHaveLength(['closed', 'denied'].includes(outcome) ? 1 : 2);
    expect(result.current.ready).toBe(outcome === 'success');
    if (outcome === 'network') expect(message()).toContain('応答');
    if (outcome === 'denied') expect(message()).toContain('管理者');
    if (outcome === 'closed') expect(message()).toBeNull();
  });
});

describe('post-update Bluetooth permission errors', () => {
  it('sanitizes native verification and mixed-language error text', () => {
    expect(installedDemoVerificationError(new Error('BluetoothLE permission denied'), false))
      .toBe('BLE permission denied');
    expect(firmwareUpdateError('Bluetoothで再接続してください。')).toBe('BLEで再接続してください。');
    expect(firmwareUpdateError('Bluetoothへのアクセスが拒否されました')).toBe('BLEへのアクセスが拒否されました');
  });

  it.each(['SecurityError', 'NotAllowedError'])('handles %s separately from Wi-Fi failures', name => {
    const reason = new DOMException('Blocked by policy', name);
    const message = firmwareUpdateError(installedDemoVerificationError(reason));
    expect(message).toContain('BLE');
    expect(message).not.toMatch(/bluetooth/i);
    expect(message).toContain('サイト設定');
    expect(message).not.toMatch(/Wi-Fi|更新の準備/);
    expect(installedDemoVerificationError(reason, false)).not.toContain('サイト設定');
  });

  it('keeps a dismissed chooser separate from blocked permissions', () => {
    const reason = new Error('Demo候補が選択されませんでした。BLE接続を再確認してください');
    expect(firmwareUpdateError(installedDemoVerificationError(reason))).toContain('選択されていません');
  });
});
