import { afterEach, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { releaseEndpoint } from './releaseEndpoint';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it.each([true, false])('resolves both catalogs with native=%s', native => {
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(native);
  for (const target of ['esp32', 'stm32'] as const) {
    const key = 'VITE_' + target.toUpperCase() + '_FIRMWARE_RELEASES_URL';
    vi.stubEnv(key, '');
    const path = target === 'esp32' ? '/api/firmware/releases' : '/api/stm32-firmware/releases';
    expect(releaseEndpoint(target)).toBe((native ? 'https://app.ulsa-evo.strvsn.net' : '') + path);
    vi.stubEnv(key, 'https://example.test' + path);
    expect(releaseEndpoint(target)).toBe('https://example.test' + path);
  }
});
