import { act, renderHook, waitFor } from '@testing-library/react';
import { Router } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PropsWithChildren } from 'react';

const native = vi.hoisted(() => ({
  isNativePlatform: vi.fn(),
  getPlatform: vi.fn(),
  addListener: vi.fn(),
  getLaunchUrl: vi.fn(),
  remove: vi.fn(),
  open: undefined as undefined | ((event: { url: string }) => void),
}));

vi.mock('@capacitor/core', () => ({ Capacitor: native }));
vi.mock('@capacitor/app', () => ({ App: native }));

import { getUniversalAppLinkRoute, useUniversalAppLinks } from './useUniversalAppLinks';
import { clearNfcRoutingIntent, subscribeNfcRoutingIntent } from '../services/nfc/intent';

const url = 'https://ulsa-evo.strvsn.net/app/open';
const mount = (path = '/') => {
  const history = createMemoryHistory({ initialEntries: [path] });
  const replace = vi.spyOn(history, 'replace');
  const wrapper = ({ children }: PropsWithChildren) => <Router history={history}>{children}</Router>;
  return { ...renderHook(() => useUniversalAppLinks(), { wrapper }), history, replace };
};

describe('Universal Links', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    native.open = undefined;
    native.isNativePlatform.mockReturnValue(true);
    native.getPlatform.mockReturnValue('ios');
    native.remove.mockResolvedValue(undefined);
    native.getLaunchUrl.mockResolvedValue(undefined);
    native.addListener.mockImplementation(async (_event, listener) => {
      native.open = listener;
      return { remove: native.remove };
    });
  });

  it.each([url, `${url}/`, `${url}?source=nfc#open`])('accepts the dedicated app path: %s', (value) => {
    expect(getUniversalAppLinkRoute(value)).toBe('/dashboard');
  });

  it.each([
    'invalid', 'ulsaevo://app/open', 'http://ulsa-evo.strvsn.net/app/open',
    'https://ulsa-evo.strvsn.net/', 'https://ulsa-evo.strvsn.net/firmware/',
    'https://ulsa-evo.strvsn.net/app/open/other', 'https://ulsa-evo.strvsn.net:8443/app/open',
    'https://ulsa-evo.strvsn.net.evil.example/app/open',
    'https://user@ulsa-evo.strvsn.net/app/open',
  ])('does not route unrelated or malformed links: %s', (value) => {
    expect(getUniversalAppLinkRoute(value)).toBeNull();
  });

  it('handles a cold launch after registering the warm-link listener', async () => {
    native.getLaunchUrl.mockImplementation(async () => {
      expect(native.open).toBeDefined();
      return { url };
    });
    const { history } = mount();
    await waitFor(() => expect(history.location.pathname).toBe('/dashboard'));
    expect(history.length).toBe(1);
  });

  it('preserves the individual NFC route on a cold Universal Link launch', async () => {
    const route = '1234567890ab';
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    native.getLaunchUrl.mockResolvedValue({ url: `${url}#nfc=v2-${route}` });
    const { history, unmount } = mount();
    await waitFor(() => expect(received).toEqual([route]));
    expect(history.location.pathname).toBe('/dashboard');
    clearNfcRoutingIntent(route);
    unsubscribe();
    unmount();
  });

  it('opens the iOS dashboard from a general link but only targets the canonical NFC tag', async () => {
    const route = '1234567890ab';
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    native.getLaunchUrl.mockResolvedValue({ url: `${url}?source=nfc#nfc=v2-${route}` });
    const { history, unmount } = mount('/other');
    try {
      await waitFor(() => expect(history.location.pathname).toBe('/dashboard'));
      expect(received).toEqual([]);
      act(() => native.open?.({ url: `${url}/#nfc=v2-${route}` }));
      expect(received).toEqual([route]);
    } finally {
      clearNfcRoutingIntent(route);
      unsubscribe();
      unmount();
    }
  });

  it('does not let a delayed launch URL replace a newer warm NFC link', async () => {
    const oldRoute = '1234567890ab';
    const newRoute = '1234567890ac';
    let resolveLaunch!: (value: { url: string }) => void;
    native.getLaunchUrl.mockReturnValue(new Promise((resolve) => { resolveLaunch = resolve; }));
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    const { history, unmount } = mount('/other');
    await waitFor(() => expect(native.getLaunchUrl).toHaveBeenCalledOnce());

    act(() => native.open?.({ url: `${url}#nfc=v2-${newRoute}` }));
    await act(async () => resolveLaunch({ url: `${url}#nfc=v2-${oldRoute}` }));

    expect(received).toEqual([newRoute]);
    expect(history.location.pathname).toBe('/dashboard');
    clearNfcRoutingIntent(newRoute);
    unsubscribe();
    unmount();
  });

  it('handles a launch only once when appUrlOpen arrives before getLaunchUrl resolves', async () => {
    const route = '1234567890ab';
    let resolveLaunch!: (value: { url: string }) => void;
    native.getLaunchUrl.mockReturnValue(new Promise((resolve) => { resolveLaunch = resolve; }));
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    const { unmount } = mount();
    await waitFor(() => expect(native.getLaunchUrl).toHaveBeenCalledOnce());

    act(() => native.open?.({ url: `${url}#nfc=v2-${route}` }));
    await act(async () => resolveLaunch({ url: `${url}#nfc=v2-${route}` }));

    expect(received).toEqual([route]);
    clearNfcRoutingIntent(route);
    unsubscribe();
    unmount();
  });

  it('deduplicates the immediate launch event but accepts a later tap of the same tag', async () => {
    const route = '1234567890ab';
    const target = `${url}#nfc=v2-${route}`;
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    native.getLaunchUrl.mockResolvedValue({ url: target });
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    const { unmount } = mount();
    await waitFor(() => expect(received).toEqual([route]));

    now.mockReturnValue(1001);
    act(() => native.open?.({ url: target }));
    expect(received).toEqual([route]);

    now.mockReturnValue(3000);
    act(() => native.open?.({ url: target }));
    expect(received).toEqual([route, route]);
    clearNfcRoutingIntent(route);
    unsubscribe();
    unmount();
    now.mockRestore();
  });

  it('accepts the first later same-tag tap when no duplicate event followed launch', async () => {
    const route = '1234567890ab';
    const target = `${url}#nfc=v2-${route}`;
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    native.getLaunchUrl.mockResolvedValue({ url: target });
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    const { unmount } = mount();
    await waitFor(() => expect(received).toEqual([route]));

    now.mockReturnValue(3000);
    act(() => native.open?.({ url: target }));
    expect(received).toEqual([route, route]);
    clearNfcRoutingIntent(route);
    unsubscribe();
    unmount();
    now.mockRestore();
  });

  it('keeps a newer tag when a delayed duplicate of the launch arrives after it', async () => {
    const oldRoute = '1234567890ab';
    const newRoute = '1234567890ac';
    const oldUrl = `${url}#nfc=v2-${oldRoute}`;
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    native.getLaunchUrl.mockResolvedValue({ url: oldUrl });
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    const { unmount } = mount();
    await waitFor(() => expect(received).toEqual([oldRoute]));

    now.mockReturnValue(1001);
    act(() => native.open?.({ url: `${url}#nfc=v2-${newRoute}` }));
    now.mockReturnValue(1002);
    act(() => native.open?.({ url: oldUrl }));
    expect(received).toEqual([oldRoute, newRoute]);
    clearNfcRoutingIntent(newRoute);
    unsubscribe();
    unmount();
    now.mockRestore();
  });

  it('handles a link received while the app is running', async () => {
    const { history } = mount('/other');
    await waitFor(() => expect(native.open).toBeDefined());
    act(() => native.open?.({ url }));
    expect(history.location.pathname).toBe('/dashboard');
  });

  it('delivers an exact NFC route to the UI without starting BLE', async () => {
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent((id) => received.push(id));
    const { history } = mount('/other');
    await waitFor(() => expect(native.open).toBeDefined());
    act(() => native.open?.({ url: `${url}#nfc=v2-1234567890ab` }));
    expect(history.location.pathname).toBe('/dashboard');
    expect(received).toEqual(['1234567890ab']);
    clearNfcRoutingIntent('1234567890ab');
    unsubscribe();
  });

  it('does not replace or remount an existing dashboard', async () => {
    const { replace } = mount('/dashboard');
    await waitFor(() => expect(native.open).toBeDefined());
    act(() => native.open?.({ url }));
    expect(replace).not.toHaveBeenCalled();
  });

  it('ignores unrelated warm links and releases its listener on unmount', async () => {
    const { history, unmount } = mount('/other');
    await waitFor(() => expect(native.open).toBeDefined());
    act(() => native.open?.({ url: 'https://ulsa-evo.strvsn.net/firmware/' }));
    expect(history.location.pathname).toBe('/other');
    unmount();
    expect(native.remove).toHaveBeenCalledOnce();
    act(() => native.open?.({ url }));
    expect(history.location.pathname).toBe('/other');
  });

  it('cleans up a listener that resolves after unmount', async () => {
    let resolveListener!: (value: { remove: typeof native.remove }) => void;
    native.addListener.mockReturnValue(new Promise((resolve) => { resolveListener = resolve; }));
    const { unmount } = mount();
    unmount();
    await act(async () => resolveListener({ remove: native.remove }));
    expect(native.remove).toHaveBeenCalledOnce();
    expect(native.getLaunchUrl).not.toHaveBeenCalled();
  });

  it.each(['web', 'android'])('does not register iOS links on %s', (platform) => {
    native.getPlatform.mockReturnValue(platform);
    native.isNativePlatform.mockReturnValue(platform !== 'web');
    mount();
    expect(native.addListener).not.toHaveBeenCalled();
    expect(native.getLaunchUrl).not.toHaveBeenCalled();
  });
});
