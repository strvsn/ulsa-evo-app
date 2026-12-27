import { afterEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import type { BLECapabilitiesStatus, DeviceInfo, Stm32FirmwareVersionStatus } from '../types/ble';
import type { RuntimeAppInfo } from './nativeAppInfo';
import type { Esp32FirmwareReleaseOption } from './ota/firmwareReleaseCatalog';
import type { Stm32FirmwareReleaseOption } from './ota/stm32FirmwareReleaseCatalog';
import {
  checkAppUpdate, checkFirmwareUpdates, compareAppVersions, decideEsp32Update, getShippingReportFirmwareRequirement,
} from './updateNotices';

const device: DeviceInfo = {
  productSerial: null,
  firmwareRevision: '1.0.0',
  softwareRevision: 'r9.gabcdef1234.demo',
  manufacturerName: 'STRVSN',
  modelNumber: 'ULSA EVO',
};

const esp32Release = (revision: number, version = '1.0.0'): Esp32FirmwareReleaseOption => ({
  id: String(revision), tagName: `esp32-fw-v${version}-r${revision}`,
  title: 'ESP32', publishedAt: '2026-10-01T00:00:00Z',
  assetName: 'ulsa-evo-esp32-demo-firmware.bin', size: 123, firmwareSha256: 'a'.repeat(64),
  downloadUrl: 'https://example.com/firmware', latest: false, prerelease: false,
});

const stm32Status: Stm32FirmwareVersionStatus = {
  protocolVersion: 2, flags: 0x07, i2cClientPresent: true, detected: true,
  readOk: true, localError: 0, regVersion: 0x0b, firmwareVersionRaw: 0x7e010001,
  firmwareVersion: '1.0.1', firmwareVersionScheme: 'semver', firmwareRevision: 9,
};

// Production's older response derives FWREV from the two release tags.
const stm32Release = (revision: number, version = '1.0.1'): Stm32FirmwareReleaseOption => ({
  id: String(revision), tagName: 'stm32-fw-v' + version + '-r' + revision,
  title: 'STM32', publishedAt: '2026-09-27T00:00:00Z',
  assetName: 'ULSA_EVO_STM32_F411-' + version + '-stm32-' + version + '-field.' + revision + '-field-preserve.ulsa-stm32pkg',
  target: 'ULSA_EVO_STM32_F411', version, releaseTag: 'stm32-' + version + '-field.' + revision,
  buildProfile: 'field', rdpPolicy: 'preserve', requiresAdmin: false, size: 323653,
  packageSha256: 'a'.repeat(64), downloadUrl: '/api/stm32-firmware/download',
  downloadTokenUrl: '/api/stm32-firmware/download-token', latest: true,
  versionScheme: 'semver', minClientContract: 3, prerelease: false,
});

const capabilities = {
  protocolVersion: 1, interfaceRevision: 0x0e, otaControl: true, stm32UpdateControl: true, shippingReport: false,
} as BLECapabilitiesStatus;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('update notice decisions', () => {
  it('compares canonical app versions numerically, rejecting unknown formats', () => {
    expect(compareAppVersions('1.9.0', '1.10.0')).toBe(-1);
    expect(compareAppVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareAppVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareAppVersions('v1.0.0', '1.0.1')).toBeNull();
    expect(compareAppVersions('1.0.0-beta', '1.0.1')).toBeNull();
  });

  it('uses ESP32 release revision, not the catalog order or SemVer alone', () => {
    const result = decideEsp32Update(device, [esp32Release(8, '2.0.0'), esp32Release(10), esp32Release(9)]);
    expect(result).toEqual({
      state: 'available', installedVersion: '1.0.0', availableVersion: '1.0.0',
      installedRevision: 9, availableRevision: 10,
    });
    expect(decideEsp32Update(device, [esp32Release(9), esp32Release(8, '2.0.0')]).state)
      .toBe('current');
  });

  it('finds an ESP32 upgrade when the published catalog retains only the latest release', () => {
    expect(decideEsp32Update(device, [esp32Release(10)])).toEqual({
      state: 'available', installedVersion: '1.0.0', availableVersion: '1.0.0',
      installedRevision: 9, availableRevision: 10,
    });
    expect(decideEsp32Update(device, [esp32Release(9)]).state).toBe('current');
  });

  it('keeps newer, contradictory or invalid ESP32 installed identity indeterminate', () => {
    expect(decideEsp32Update({ ...device, softwareRevision: 'r11.gabcdef1234.demo' },
      [esp32Release(10)]).state).toBe('unknown');
    expect(decideEsp32Update({ ...device, firmwareRevision: '1.0.1' },
      [esp32Release(9)]).state).toBe('unknown');
    expect(decideEsp32Update(device, [esp32Release(9), esp32Release(10), {
      ...esp32Release(10), firmwareSha256: 'b'.repeat(64),
    }]).state).toBe('unknown');
    expect(decideEsp32Update({ ...device, firmwareRevision: '2.0.0' },
      [esp32Release(10), esp32Release(9)]).state).toBe('unknown');
    expect(decideEsp32Update({ ...device, firmwareRevision: '2.0.0' },
      [esp32Release(10)]).state).toBe('unknown');
    expect(decideEsp32Update({ ...device, softwareRevision: 'r4294967296.gabcdef1234.demo' },
      [esp32Release(10)]).state).toBe('unknown');
    expect(decideEsp32Update(device, [esp32Release(4294967296)]).state).toBe('unknown');
  });

  it('does not claim an ESP32 update for dirty, non-Demo, missing or prerelease identities', () => {
    expect(decideEsp32Update({ ...device, softwareRevision: 'r9.gabcdef1234.demo.dirty' },
      [esp32Release(10)]).state).toBe('unknown');
    expect(decideEsp32Update({ ...device, softwareRevision: 'r9.gabcdef1234.production' },
      [esp32Release(10)]).state).toBe('unknown');
    expect(decideEsp32Update({ ...device, softwareRevision: '' },
      [esp32Release(10)]).state).toBe('unknown');
    expect(decideEsp32Update(device, [{ ...esp32Release(10), prerelease: true }]).state)
      .toBe('unknown');
  });

  it('does not check either catalog for a device outside the product scope', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const result = await checkFirmwareUpdates({
      device: { ...device, modelNumber: 'Another model' }, capabilities, stm32Status,
    });
    expect(result.esp32).toMatchObject({ state: 'unknown', unknownReason: 'target' });
    expect(result.stm32).toMatchObject({ state: 'unknown', unknownReason: 'target', installedVersion: '1.0.1' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('makes catalog failures and absent versions unknown and skips an unsupported OTA path', async () => {
    vi.stubEnv('VITE_ESP32_FIRMWARE_RELEASES_URL', '');
    vi.stubEnv('VITE_STM32_FIRMWARE_RELEASES_URL', '');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const offline = await checkFirmwareUpdates({ device, capabilities, stm32Status: null });
    expect(offline.esp32).toMatchObject({ state: 'unknown', unknownReason: 'catalog' });
    expect(offline.stm32).toMatchObject({ state: 'unknown', unknownReason: 'version' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const old = await checkFirmwareUpdates({
      device, capabilities: { ...capabilities, interfaceRevision: 0x06 }, stm32Status,
    });
    expect(old.esp32).toMatchObject({ state: 'unknown', unknownReason: 'update-path' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith('/api/stm32-firmware/releases', expect.anything());
  });

  it('rejects an apparent ESP32 upgrade with an incompatible artifact', () => {
    expect(decideEsp32Update(device, [
      esp32Release(9), { ...esp32Release(10), assetName: 'production.bin' },
    ]).state).toBe('unknown');
  });

  it('uses explicit feature bits and the STM32 register interface for a report requirement', () => {
    expect(getShippingReportFirmwareRequirement(capabilities, stm32Status)).toEqual({
      needsEsp32: true, needsStm32: true, needsEsp32ForStm32Update: false,
    });
    expect(getShippingReportFirmwareRequirement({ ...capabilities, stm32UpdateControl: false }, stm32Status))
      .toMatchObject({ needsEsp32ForStm32Update: true });
    expect(getShippingReportFirmwareRequirement(capabilities, { ...stm32Status, regVersion: 0x10 }))
      .toMatchObject({ needsEsp32: true, needsStm32: false, needsEsp32ForStm32Update: false });
    expect(getShippingReportFirmwareRequirement({ ...capabilities, shippingReport: true }, stm32Status))
      .toMatchObject({ needsEsp32: false, needsStm32: true, needsEsp32ForStm32Update: false });
    expect(getShippingReportFirmwareRequirement({ ...capabilities, protocolVersion: 9 }, { ...stm32Status, readOk: false })).toEqual({
      needsEsp32: false, needsStm32: false, needsEsp32ForStm32Update: false,
    });
    expect(getShippingReportFirmwareRequirement(null, null)).toEqual({
      needsEsp32: false, needsStm32: false, needsEsp32ForStm32Update: false,
    });
  });
});

describe('production STM32 update notices', () => {
  const mockCatalog = (releases: Stm32FirmwareReleaseOption[]) => {
    vi.stubEnv('VITE_STM32_FIRMWARE_RELEASES_URL', '');
    vi.stubEnv('VITE_STM32_UPDATER_ENABLED', 'true');
    vi.stubGlobal('fetch', vi.fn(async (input: string) => Response.json({
      releases: input === '/api/stm32-firmware/releases' ? releases : [esp32Release(9)],
    })));
  };

  it('recognizes the public F411 release without a separate firmwareRevision field', async () => {
    mockCatalog([stm32Release(9)]);
    const result = await checkFirmwareUpdates({ device, capabilities, stm32Status });
    expect(result.stm32).toEqual({
      state: 'current', installedVersion: '1.0.1', availableVersion: null, installedRevision: 9,
    });
    expect(fetch).toHaveBeenCalledWith('/api/stm32-firmware/releases', expect.objectContaining({
      headers: { Accept: 'application/json', 'X-ULSA-STM32-Client-Contract': '3' },
    }));
  });

  it('offers a same-version newer F411 revision with the published one-entry catalog', async () => {
    mockCatalog([{ ...stm32Release(9), firmwareRevision: 9 }]);
    const result = await checkFirmwareUpdates({ device, capabilities, stm32Status: { ...stm32Status, firmwareRevision: 8 } });
    expect(result.stm32).toEqual({
      state: 'available', installedVersion: '1.0.1', availableVersion: '1.0.1',
      installedRevision: 8, availableRevision: 9,
    });
  });

  it('shows current when the installed revision is ahead of the public release', async () => {
    mockCatalog([stm32Release(9)]);
    const onboard = { ...stm32Status, firmwareRevision: 11, firmwareVersion: '1.0.2', firmwareVersionRaw: 0x7e010002 };
    expect((await checkFirmwareUpdates({ device, capabilities, stm32Status: onboard })).stm32.state).toBe('current');
  });

  it.each([
    { target: 'ULSA_EVO_STM32_F446' },
    { prerelease: true },
    { firmwareRevision: 10 },
    { releaseTag: 'stm32-1.0.1-field.10' },
    { minClientContract: 4 },
    { requiresAdmin: true },
    { packageSha256: '' },
  ])('leaves STM32 indeterminate when published metadata is incompatible (%j)', async (fields) => {
    mockCatalog([{ ...stm32Release(9), ...fields }]);
    const result = await checkFirmwareUpdates({ device, capabilities, stm32Status: { ...stm32Status, firmwareRevision: 8 } });
    expect(result.stm32.state).toBe('unknown');
  });

  it('ignores contradictory version order and refuses to suggest a rollback', async () => {
    mockCatalog([stm32Release(10, '1.0.0')]);
    expect((await checkFirmwareUpdates({ device, capabilities, stm32Status })).stm32.state).toBe('unknown');
    mockCatalog([stm32Release(9, '1.0.2')]);
    expect((await checkFirmwareUpdates({ device, capabilities, stm32Status })).stm32.state).toBe('unknown');
  });

  it('distinguishes a failed catalog request from unavailable device version data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const result = await checkFirmwareUpdates({ device, capabilities, stm32Status });
    expect(result.stm32).toMatchObject({ state: 'unknown', unknownReason: 'catalog' });
    const readFailed = { ...stm32Status, readOk: false };
    expect((await checkFirmwareUpdates({ device, capabilities, stm32Status: readFailed })).stm32)
      .toMatchObject({ state: 'unknown', unknownReason: 'version' });
  });

  it('does not offer an update action without STM32 update support', async () => {
    mockCatalog([stm32Release(10)]);
    const noControl = { ...capabilities, stm32UpdateControl: false };
    const result = await checkFirmwareUpdates({ device, capabilities: noControl, stm32Status });
    expect(result.stm32).toMatchObject({ state: 'unknown', unknownReason: 'update-path' });
  });
});

describe('app update sources', () => {
  const webInfo: RuntimeAppInfo = {
    name: 'EVO APP', version: '1.2.1', build: 'a'.repeat(40),
    source: 'web-package', error: null, isIOSAppOnMac: null,
  };
  const iosInfo: RuntimeAppInfo = {
    ...webInfo, build: '202610190001', source: 'ios-bundle', isIOSAppOnMac: false,
  };

  it('uses only the production Web identity and detects same-version deployments', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      schemaVersion: 1, product: 'ulsa-evo-app', releaseChannel: 'production',
      appVersion: '1.2.1', sourceSha: 'b'.repeat(40),
    })));
    expect((await checkAppUpdate(webInfo)).state).toBe('available');
    expect(fetch).toHaveBeenCalledWith('/api/release-identity', expect.objectContaining({ cache: 'no-store' }));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      schemaVersion: 1, product: 'ulsa-evo-app', releaseChannel: 'staging',
      appVersion: '1.3.0', sourceSha: 'b'.repeat(40),
    })));
    expect((await checkAppUpdate(webInfo)).state).toBe('unknown');
  });

  it('uses the published Japanese App Store version, never Web or TestFlight version', async () => {
    vi.stubEnv('VITE_ESP32_FIRMWARE_RELEASES_URL',
      'https://app.ulsa-evo.strvsn.net/api/firmware/releases');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      version: '1.3.0', storefront: 'JP',
      storeUrl: 'https://apps.apple.com/jp/app/id6787422799',
    })));
    const result = await checkAppUpdate(iosInfo);
    expect(result.state).toBe('published-in-jp');
    expect(result.actionUrl).toBe('https://apps.apple.com/jp/app/id6787422799');
    expect(fetch).toHaveBeenCalledWith(
      'https://app.ulsa-evo.strvsn.net/api/app-store/release',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('uses the same production origin as the firmware list in a native build with no override', async () => {
    const native = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_ESP32_FIRMWARE_RELEASES_URL', '');
    const request = vi.fn(async () => Response.json({ version: '1.3.0', storefront: 'JP',
      storeUrl: 'https://apps.apple.com/jp/app/id6787422799' }));
    vi.stubGlobal('fetch', request);
    try {
      expect((await checkAppUpdate(iosInfo)).state).toBe('published-in-jp');
      expect(request).toHaveBeenCalledWith('https://app.ulsa-evo.strvsn.net/api/app-store/release',
        expect.objectContaining({ cache: 'no-store' }));
    } finally {
      native.mockRestore();
    }
  });

  it('keeps native checks indeterminate without trusted catalog origin or on network failure', async () => {
    expect((await checkAppUpdate(iosInfo)).state).toBe('unknown');
    vi.stubEnv('VITE_ESP32_FIRMWARE_RELEASES_URL',
      'https://example.com/api/firmware/releases');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect((await checkAppUpdate(iosInfo)).state).toBe('unknown');
  });
  it('looks up the fixed Apple ID if the production update endpoint has not been deployed', async () => {
    vi.stubEnv('VITE_ESP32_FIRMWARE_RELEASES_URL', 'https://app.ulsa-evo.strvsn.net/api/firmware/releases');
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({
        resultCount: 1, results: [{ trackId: 6787422799, bundleId: 'com.strvsn.ulsaEvoApp', version: '1.2.1' }],
      }));
    vi.stubGlobal('fetch', request);
    expect((await checkAppUpdate(iosInfo)).state).toBe('current');
    expect(request).toHaveBeenLastCalledWith(
      'https://itunes.apple.com/lookup?id=6787422799&country=jp&entity=software',
      expect.objectContaining({ cache: 'no-store' }),
    );
    request.mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({
        resultCount: 1, results: [{ trackId: 6787422799, bundleId: 'another.app', version: '9.0.0' }],
      }));
    expect((await checkAppUpdate(iosInfo)).state).toBe('unknown');
  });
});
