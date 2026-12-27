import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeAppInfo } from '../services/nativeAppInfo';
import { checkAppUpdate } from '../services/updateNotices';
import { AppUpdateNotice } from './AppUpdateNotice';

vi.mock('../services/updateNotices', () => ({ checkAppUpdate: vi.fn() }));

const runtimeInfo: RuntimeAppInfo = {
  name: 'EVO APP', version: '1.2.1', build: 'a'.repeat(40),
  source: 'web-package', error: null, isIOSAppOnMac: null,
};

afterEach(() => vi.restoreAllMocks());

describe('AppUpdateNotice', () => {
  it('stays quiet when the release is unknown', async () => {
    vi.mocked(checkAppUpdate).mockResolvedValueOnce({
      state: 'unknown', installedVersion: '1.2.1', availableVersion: null,
    });
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<AppUpdateNotice runtimeInfo={runtimeInfo} />));
    });
    expect(container).toBeEmptyDOMElement();
  });

  it('asks for explicit saved-recording and BLE confirmation before a Web reload', async () => {
    vi.mocked(checkAppUpdate).mockResolvedValueOnce({
      state: 'available', installedVersion: '1.2.1', availableVersion: '1.2.2',
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<AppUpdateNotice runtimeInfo={runtimeInfo} />);
    fireEvent.click(await screen.findByRole('button', { name: '再読み込みして確認' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('記録を保存'));
    expect(screen.getByText('Web版 v1.2.2 が公開されています。')).toBeInTheDocument();
  });

  it('labels the Japanese App Store listing without claiming global availability', async () => {
    vi.mocked(checkAppUpdate).mockResolvedValueOnce({
      state: 'published-in-jp', installedVersion: '1.2.1', availableVersion: '1.2.2',
      actionUrl: 'https://apps.apple.com/jp/app/id6787422799',
    });
    render(<AppUpdateNotice runtimeInfo={{ ...runtimeInfo, source: 'ios-bundle' }} />);
    expect(await screen.findByText(/日本のApp Storeに新版/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '日本のApp Storeで確認' }))
      .toHaveAttribute('href', 'https://apps.apple.com/jp/app/id6787422799');
  });

  it('rechecks after network recovery without asking for an automatic reload', async () => {
    vi.mocked(checkAppUpdate)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ state: 'available', installedVersion: '1.2.1', availableVersion: '1.3.0' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { rerender } = render(<AppUpdateNotice runtimeInfo={runtimeInfo} showStatus />);
    expect(await screen.findByText('アプリの配信状況を確認できません。')).toBeInTheDocument();
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(await screen.findByText(/Web版 v1.3.0/)).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
    rerender(<AppUpdateNotice runtimeInfo={runtimeInfo} defer />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<AppUpdateNotice runtimeInfo={runtimeInfo} />);
    expect(screen.getByText(/Web版 v1.3.0/)).toBeInTheDocument();
  });

  it('aborts a delayed check if logging starts and ignores its late completion', async () => {
    let finish!: (value: Awaited<ReturnType<typeof checkAppUpdate>>) => void;
    vi.mocked(checkAppUpdate).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ state: 'current', installedVersion: '1.2.1', availableVersion: null });
    const { rerender } = render(<AppUpdateNotice runtimeInfo={runtimeInfo} showStatus />);
    await act(async () => {});
    const signal = vi.mocked(checkAppUpdate).mock.lastCall?.[1];
    expect(signal?.aborted).toBe(false);
    rerender(<AppUpdateNotice runtimeInfo={runtimeInfo} showStatus defer />);
    expect(signal?.aborted).toBe(true);
    rerender(<AppUpdateNotice runtimeInfo={runtimeInfo} showStatus />);
    expect(await screen.findByText('アプリの更新は不要です。')).toBeInTheDocument();
    await act(async () => { finish({ state: 'available', installedVersion: '1.2.1', availableVersion: '9.9.9' }); });
    expect(screen.queryByText(/9.9.9/)).toBeNull();
  });

  it('allows a later foreground check and never labels a timeout as current', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(checkAppUpdate).mockImplementationOnce(() => new Promise(() => undefined))
        .mockResolvedValueOnce({ state: 'current', installedVersion: '1.2.1', availableVersion: null })
        .mockResolvedValueOnce({ state: 'available', installedVersion: '1.2.1', availableVersion: '1.3.0' });
      render(<AppUpdateNotice runtimeInfo={runtimeInfo} showStatus />);
      await act(async () => { await vi.advanceTimersByTimeAsync(6001); });
      expect(screen.getByText('アプリの配信状況を確認できません。')).toBeInTheDocument();
      const resume = () => { document.dispatchEvent(new Event('visibilitychange')); };
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); resume(); });
      expect(screen.getByText('アプリの更新は不要です。')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); resume(); });
      expect(screen.queryByRole('button')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(30 * 60_000); resume(); });
      expect(screen.getByText(/Web版 v1.3.0/)).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
});
