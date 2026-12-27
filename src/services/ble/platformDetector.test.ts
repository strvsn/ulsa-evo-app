import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectBLEPlatform, isAndroidWebBrowser, isInitialDemoWebFallbackAvailable, isIosWebBrowser,
  unavailableBrowserHelp, getStm32WebUpdateUnavailableReason, readLocalNetworkAccessPermissionState,
} from './platformDetector';

const chrome = 'Mozilla/5.0 Chrome/142.0.0.0 Safari/537.36';
const browser = (userAgent = chrome, overrides: Record<string, unknown> = {}) => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { userAgent, bluetooth: {}, platform: 'MacIntel', maxTouchPoints: 0, ...overrides });
};

afterEach(() => vi.unstubAllGlobals());

describe('STM32 Web update support', () => {
  it.each([
    chrome,
    'Mozilla/5.0 Windows NT 10.0 Chrome/142.0.0.0 Edg/143.0.0.0',
    'Mozilla/5.0 Android 15 Chrome/142.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36',
  ])('allows supported Chrome/Edge with secure Web Bluetooth: %s', (ua) => {
    browser(ua);
    expect(getStm32WebUpdateUnavailableReason()).toBeNull();
  });

  it.each([
    'Mozilla/5.0 Chrome/141.0.0.0 Safari/537.36',
    'Mozilla/5.0 Chrome/150.0.0.0 Edg/142.0.0.0',
    'Mozilla/5.0 Android 15 Chrome/150.0.0.0 EdgA/150.0.0.0',
    'Mozilla/5.0 Chrome/150.0.0.0 SamsungBrowser/30.0',
    'Mozilla/5.0 Chrome/150.0.0.0 OPR/125.0',
    'Mozilla/5.0 Firefox/150.0',
    'Mozilla/5.0 Safari/605.1.15',
  ])('does not mistake BLE or a Chrome token for LNA support: %s', (ua) => {
    browser(ua);
    expect(getStm32WebUpdateUnavailableReason()).toContain('Chrome 142以降／Edge 143以降');
  });

  it.each(['iPhone CriOS/150.0', 'iPad Safari/605.1', 'Bluefy Chrome/150.0'])('directs iOS Web users to the native app: %s', (ua) => {
    browser(ua);
    expect(getStm32WebUpdateUnavailableReason()).toContain('iOSアプリ');
  });

  it('detects an iPad requesting a desktop user agent', () => {
    browser(chrome, { maxTouchPoints: 5 });
    expect(getStm32WebUpdateUnavailableReason()).toContain('iOSアプリ');
    expect(getStm32WebUpdateUnavailableReason()).not.toMatch(/iPhone|iPad/);
  });

  it('requires a secure context', () => {
    browser();
    vi.stubGlobal('isSecureContext', false);
    expect(getStm32WebUpdateUnavailableReason()).toContain('HTTPS');
  });

  it('requires a usable Web Bluetooth API', () => {
    browser(chrome, { bluetooth: undefined });
    const reason = getStm32WebUpdateUnavailableReason();
    expect(reason).toContain('このブラウザはBLE接続に対応していません');
    expect(reason).not.toMatch(/bluetooth/i);
  });

  it('fails closed without browser globals', () => {
    vi.stubGlobal('navigator', undefined);
    expect(getStm32WebUpdateUnavailableReason()).not.toBeNull();
  });
});

describe('Local Network Access permission', () => {
  it.each(['granted', 'prompt', 'denied'] as const)('reads %s without requesting network access', async (state) => {
    const query = vi.fn().mockResolvedValue({ state });
    browser(chrome, { permissions: { query } });
    expect(await readLocalNetworkAccessPermissionState()).toBe(state);
    expect(query).toHaveBeenCalledWith({ name: 'local-network' });
    expect(query).toHaveBeenCalledOnce();
  });

  it('never queries the retired combined permission when the granular query fails', async () => {
    const query = vi.fn().mockRejectedValueOnce(new TypeError('unsupported')).mockResolvedValue({ state: 'denied' });
    browser(chrome, { permissions: { query } });
    expect(await readLocalNetworkAccessPermissionState()).toBeNull();
    expect(query).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledWith({ name: 'local-network' });
  });

  it('tolerates an unsupported permission name', async () => {
    browser(chrome, { permissions: { query: vi.fn().mockRejectedValue(new TypeError('Unknown permission')) } });
    expect(await readLocalNetworkAccessPermissionState()).toBeNull();
  });

  it('tolerates missing Permissions API support', async () => {
    browser();
    expect(await readLocalNetworkAccessPermissionState()).toBeNull();
  });
});

describe('Web update platform guidance', () => {
  it.each([
    [chrome, { maxTouchPoints: 5 }],
    [chrome, { userAgentData: { platform: 'iPadOS' } }],
    [chrome, { userAgentData: { platform: 'iOS' } }],
    [`FxiOS/156.0 ${chrome}`, {}],
  ] as const)('keeps Apple mobile devices on the iOS path even with a Bluetooth shim', (ua, overrides) => {
    browser(ua, overrides);
    expect(isIosWebBrowser()).toBe(true);
    expect(isInitialDemoWebFallbackAvailable()).toBe(false);
    expect(unavailableBrowserHelp(true)).toContain('iOSアプリ');
  });

  it('recognizes Android by platform hint and keeps touch-free Macs separate', () => {
    browser(chrome, { userAgentData: { platform: 'Android' } });
    expect(isAndroidWebBrowser()).toBe(true);
    browser();
    expect(isAndroidWebBrowser()).toBe(false);
    expect(isIosWebBrowser()).toBe(false);
    expect(isInitialDemoWebFallbackAvailable()).toBe(true);
  });
});

describe('Android browser selection', () => {
  it('checks actual Bluetooth availability even when Android reports Chrome', () => {
    browser('Mozilla/5.0 (Linux; Android 17) Chrome/156.0', { bluetooth: undefined });
    expect(isInitialDemoWebFallbackAvailable()).toBe(false);
    expect(unavailableBrowserHelp()).not.toMatch(/iOS|iPhone/);
  });
  it.each(['Android 17 Chrome/156.0', 'Android 15 Chrome/141.0', 'Android 17; wv) Version/4.0 Chrome/156.0'])(
    'preserves supported connections regardless of browser tokens: %s', ua => {
      browser(ua);
      expect(detectBLEPlatform()).toBe('web');
      expect(isInitialDemoWebFallbackAvailable()).toBe(true);
      vi.stubGlobal('isSecureContext', false);
      expect(isInitialDemoWebFallbackAvailable()).toBe(false);
    });
});
