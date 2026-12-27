import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { beginEsp32Transfer, checkInterruptedTransfer, finishEsp32Transfer, usePendingEsp32Transfer } from './esp32TransferGuard';

const receipt = { initial: true, expected: { version: '1.0.0', revision: 2, commit: 'a'.repeat(40), nodeId: 0 } };
const session = { token: 'secret-token', password: 'secret-password', ip: '192.168.4.1', ssid: 'test',
  sessionOrigin: 'initial_setup' as const };

describe('ESP32 transfer interlock', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('can only resume verification if the tab is reloaded during an upload', async () => {
    const first = beginEsp32Transfer(receipt, session)!;
    expect(beginEsp32Transfer(receipt, session)).toBeNull();
    vi.resetModules();
    const restored = await import('./esp32TransferGuard');
    const { result } = renderHook(restored.usePendingEsp32Transfer);
    expect(result.current).toEqual({ ...receipt, phase: 'unknown' });
    expect(restored.beginEsp32Transfer(receipt, session)).toBeNull();
    expect(await restored.checkInterruptedTransfer(result.current!)).toBe('unknown');
    act(() => { restored.finishEsp32Transfer(result.current!, 'resolved'); });
    expect(result.current).toBeNull();
    finishEsp32Transfer(first, 'resolved');
  });

  it('refuses to start when the reload receipt cannot be saved', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    expect(beginEsp32Transfer(receipt, session)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('maintains the interlock if storage fails after sending and ignores stale completion', async () => {
    const first = beginEsp32Transfer(receipt, session)!;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    finishEsp32Transfer(first, 'unknown');
    expect(finishEsp32Transfer(first, 'resolved')).toBe(false);
    const { result } = renderHook(usePendingEsp32Transfer);
    expect(beginEsp32Transfer(receipt, session)).toBeNull();
    const status = {
      ssid: 'test', purpose: 'esp32_ota', sessionOrigin: 'initial_setup', initialSetup: true,
      portalActive: true, updating: true, progress: 100, error: 'Upload aborted',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => status }));
    await act(async () => { expect(await checkInterruptedTransfer(result.current!)).toBe('busy'); });
    expect(result.current?.deviceBusy).toBe(true);
    status.updating = false;
    status.error = '';
    await act(async () => { expect(await checkInterruptedTransfer(result.current!)).toBe('unknown'); });
    expect(result.current?.deviceBusy).toBe(false);
    expect(result.current?.phase).toBe('unknown');
    act(() => { finishEsp32Transfer(result.current!, 'resolved'); });
  });
});

describe('damaged or unavailable reload receipts', () => {
  const key = 'ulsa.esp32.pending.v1';
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });
  const reload = async () => {
    vi.resetModules();
    const guard = await import('./esp32TransferGuard');
    return { ...guard, ...renderHook(guard.usePendingEsp32Transfer) };
  };

  it.each(['', '{', 'null', '{}', '{"initial":true}', JSON.stringify({ ...receipt,
    expected: { ...receipt.expected, nodeId: -1 } })])('retains the lock for %s', async saved => {
    sessionStorage.setItem(key, saved);
    const guard = await reload();
    expect(guard.result.current).toMatchObject({ phase: 'unknown', expected: null });
    expect(guard.beginEsp32Transfer(receipt, session)).toBeNull();
    expect(sessionStorage.getItem(key)).toBe(saved);
    act(() => { expect(guard.finishEsp32Transfer(guard.result.current!, 'resolved')).toBe(true); });
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it('does not overwrite a hidden legacy receipt after a read failure', async () => {
    sessionStorage.setItem(key, JSON.stringify(receipt));
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw Error(); });
    const guard = await reload();
    expect(guard.beginEsp32Transfer(receipt, session)).toBeNull();
    expect(guard.finishEsp32Transfer(guard.result.current!, 'resolved')).toBe(false);
    read.mockRestore();
    act(() => { expect(guard.finishEsp32Transfer(guard.result.current!, 'resolved')).toBe(false); });
    expect(guard.result.current?.expected).toEqual(receipt.expected);
    expect(sessionStorage.getItem(key)).toBe(JSON.stringify(receipt));
  });

  it('preserves a legacy null identity if a different receipt replaces the current one', async () => {
    const guard = await reload();
    act(() => { guard.beginEsp32Transfer(receipt, session); });
    const changed = JSON.stringify({ initial: false, expected: null });
    sessionStorage.setItem(key, changed);
    act(() => { expect(guard.finishEsp32Transfer(guard.result.current!, 'resolved')).toBe(false); });
    expect(guard.result.current).toEqual({ initial: false, expected: null, phase: 'unknown' });
    expect(sessionStorage.getItem(key)).toBe(changed);
  });

  it('requires storage readback before transmission', async () => {
    const guard = await reload();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined);
    expect(guard.beginEsp32Transfer(receipt, session)).toBeNull();
  });

  it('retains uncertain results after failed removal and allows verified cleanup later', async () => {
    const guard = await reload();
    act(() => { guard.beginEsp32Transfer(receipt, session); });
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => undefined);
    act(() => { expect(guard.finishEsp32Transfer(guard.result.current!, 'resolved')).toBe(false); });
    expect(guard.result.current?.phase).toBe('unknown');
    expect(guard.beginEsp32Transfer(receipt, session)).toBeNull();
    remove.mockRestore();
    act(() => { expect(guard.finishEsp32Transfer(guard.result.current!, 'resolved')).toBe(true); });
    expect(guard.result.current).toBeNull();
  });
});
