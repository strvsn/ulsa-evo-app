import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBLERecovery } from './useBLERecovery';

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const enabled = async () => true;

describe('foreground reconnect deadline and measurement boundary', () => {
  let hidden = false;
  const visibility = (value: boolean) => act(() => {
    hidden = value;
    document.dispatchEvent(new Event('visibilitychange'));
  });

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('expires the wind wait on the original deadline and clears on a late measurement', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    const connect = vi.fn(async () => { result.current.waiting(); return true; });
    act(() => result.current.schedule(enabled, connect));
    await advance(29999);
    expect(result.current.notice.message).toContain('待っています');
    await advance(1);
    expect(result.current.notice.message).toContain('風速を受信できません');
    expect(result.current.notice.retrying).toBe(false);
    expect(connect).toHaveBeenCalledOnce();
    act(() => result.current.measured());
    expect(result.current.notice.message).toBe('');
  });

  it('keeps the same retry budget during link flapping without fresh measurements', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    const connect = vi.fn(async () => { result.current.waiting(); return true; });
    for (const delay of [1000, 3000, 6000]) {
      act(() => result.current.schedule(enabled, connect));
      await advance(delay);
      expect(result.current.notice.message).toContain('待っています');
    }
    act(() => result.current.schedule(enabled, connect));
    await advance(31000);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(result.current.notice.message).toContain('できませんでした');
  });

  it.each(['resume', 'expired', 'manual', 'blocked'] as const)('avoids background transport and respects %s', async mode => {
    const { result, rerender } = renderHook((blocked: boolean) => useBLERecovery(blocked), { initialProps: false });
    const connect = vi.fn(async () => { result.current.measured(); return true; });
    visibility(true);
    act(() => result.current.schedule(enabled, connect));
    if (mode === 'manual') act(() => result.current.cancel());
    if (mode === 'blocked') rerender(true);
    await advance(mode === 'expired' ? 32000 : 3000);
    expect(connect).not.toHaveBeenCalled();
    visibility(false);
    await advance(31000);
    expect(connect).toHaveBeenCalledTimes(mode === 'resume' ? 1 : 0);
    if (mode === 'expired') expect(result.current.notice.message).toContain('できませんでした');
  });

  it('invalidates an in-flight connect on hide and serializes the replacement after cleanup', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    let finish!: () => void;
    let current!: () => boolean;
    const first = new Promise<void>(resolve => { finish = resolve; });
    const connect = vi.fn(async (valid: () => boolean) => {
      if (!current) {
        current = valid;
        await first;
        return false;
      }
      result.current.measured();
      return true;
    });
    act(() => result.current.schedule(enabled, connect));
    await advance(1100);
    expect(current()).toBe(true);
    visibility(true);
    visibility(false);
    expect(current()).toBe(false);
    await advance(6000);
    expect(connect).toHaveBeenCalledOnce();
    await act(async () => { finish(); });
    await advance(3000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(result.current.notice.message).toBe('');
  });

  it('stops permission failures without reopening the OS prompt', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    const check = vi.fn(async () => { throw new DOMException('Permission denied', 'SecurityError'); });
    const connect = vi.fn(async () => true);
    act(() => result.current.schedule(check, connect));
    await advance(31000);
    expect(check).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    expect(result.current.notice.message).toContain('許可');
  });

  it('stops a native permission error inside the connect operation', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    const connect = vi.fn(async () => {
      result.current.stopIfDenied(new Error('Permission denied.'));
      return false;
    });
    act(() => result.current.schedule(enabled, connect));
    await advance(31000);
    expect(connect).toHaveBeenCalledOnce();
    expect(result.current.notice.message).toContain('許可');
  });

  it('starts a fresh retry budget if transport drops after the wind wait expired', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    const connect = vi.fn(async () => { result.current.waiting(); return true; });
    act(() => result.current.schedule(enabled, connect));
    await advance(31000);
    act(() => result.current.schedule(enabled, connect));
    await advance(1000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(result.current.notice.message).toContain('待っています');
  });

  it('ignores an old permission result after the user switched devices', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    let finish!: (allowed: boolean) => void;
    const check = new Promise<boolean>(resolve => { finish = resolve; });
    const connect = vi.fn(async () => true);
    act(() => result.current.schedule(() => check, connect));
    await advance(1100);
    act(() => result.current.cancel());
    await act(async () => finish(false));
    await advance(31000);
    expect(result.current.notice.message).toBe('');
    expect(connect).not.toHaveBeenCalled();
  });

  it('does not leave a timeout message after measurement or manual dismissal', async () => {
    const { result } = renderHook(() => useBLERecovery(false));
    act(() => result.current.schedule(enabled, async () => { result.current.waiting(); return true; }));
    await advance(1000);
    act(() => result.current.cancel());
    await advance(31000);
    expect(result.current.notice.message).toBe('');
  });
});
