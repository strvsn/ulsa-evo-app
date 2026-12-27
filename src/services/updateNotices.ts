import type { BLECapabilitiesStatus, DeviceInfo, Stm32FirmwareVersionStatus } from '../types/ble';
import { isStm32UpdaterEnabled } from '../config/stm32UpdaterFeature';
import type { RuntimeAppInfo } from './nativeAppInfo';
import { releaseEndpoint } from './ota/releaseEndpoint';
import type { Esp32FirmwareReleaseOption } from './ota/firmwareReleaseCatalog';
import { fetchEsp32FirmwareReleases } from './ota/firmwareReleaseCatalog';
import { fetchStm32FirmwareReleases, type Stm32FirmwareReleaseOption } from './ota/stm32FirmwareReleaseCatalog';
import { STM32_UPDATE_CONTRACT_VERSION } from './ota/stm32FirmwareVersion';

export type UpdateNoticeState = 'available' | 'published-in-jp' | 'current' | 'unknown';
export interface UpdateNotice {
  state: UpdateNoticeState;
  installedVersion: string | null;
  availableVersion: string | null;
  actionUrl?: string;
  releaseId?: string;
  installedRevision?: number;
  availableRevision?: number;
  unknownReason?: 'version' | 'target' | 'catalog' | 'update-path';
}
export interface FirmwareUpdateNotices {
  esp32: UpdateNotice;
  stm32: UpdateNotice;
}
export type FirmwareUpdateTarget = keyof FirmwareUpdateNotices;

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ESP32_TAG_PATTERN = /^esp32-fw-v(\d+\.\d+\.\d+)-r([1-9]\d*)$/;
const ESP32_SOFTWARE_REVISION_PATTERN = /^r([1-9]\d*)\.g[0-9a-f]{7,40}\.(demo|production)(\.dirty)?$/;
const STM32_RELEASE_TAG_PATTERN = /^stm32-(\d+\.\d+\.\d+)-field\.([1-9]\d*)$/;
const STM32_PUBLIC_TARGET = 'ULSA_EVO_STM32_F411';
const APP_STORE_PATH = '/api/app-store/release';
const APP_STORE_URL = 'https://apps.apple.com/jp/app/id6787422799';
const APP_STORE_LOOKUP_URL = 'https://itunes.apple.com/lookup?id=6787422799&country=jp&entity=software';
const RELEASE_IDENTITY_PATH = '/api/release-identity';

const unknown = (installedVersion: string | null = null, unknownReason?: UpdateNotice['unknownReason']): UpdateNotice => ({
  state: 'unknown', installedVersion, availableVersion: null, ...(unknownReason && { unknownReason }),
});

const applicableCapabilities = (capabilities: BLECapabilitiesStatus | null) =>
  capabilities?.protocolVersion === 1 ? capabilities : null;

const parseVersion = (value: string | null | undefined): number[] | null => {
  const match = VERSION_PATTERN.exec(value || '');
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
};

const parseRevision = (value: string | number | null | undefined): number | null => {
  const revision = Number(value);
  return Number.isInteger(revision) && revision > 0 && revision <= 0xffffffff ? revision : null;
};

export const compareAppVersions = (installed: string, published: string): number | null => {
  const left = parseVersion(installed);
  const right = parseVersion(published);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
};

type PublishedFirmware = { version: string; revision: number; sha256: string };

const selectLatestFirmware = (
  candidates: (PublishedFirmware | null)[],
  installedVersion: string,
  installedRevision: number,
): PublishedFirmware | null => {
  const byRevision = new Map<number, PublishedFirmware>();
  let latest: PublishedFirmware | null = null;
  for (const candidate of candidates) {
    if (!candidate) return null;
    const previous = byRevision.get(candidate.revision);
    if (previous && (previous.version !== candidate.version || previous.sha256 !== candidate.sha256)) return null;
    // The public catalog can contain only the latest release.
    if (candidate.revision === installedRevision && candidate.version !== installedVersion) return null;
    byRevision.set(candidate.revision, candidate);
    if (!latest || candidate.revision > latest.revision) latest = candidate;
  }
  return latest;
};

export const decideEsp32Update = (
  device: DeviceInfo | null,
  releases: Esp32FirmwareReleaseOption[],
): UpdateNotice => {
  const installedVersion = device?.firmwareRevision || null;
  if (!device || !parseVersion(device.firmwareRevision)) return unknown(installedVersion);
  if (device.modelNumber !== 'ULSA EVO') return unknown(installedVersion, 'target');
  const installed = ESP32_SOFTWARE_REVISION_PATTERN.exec(device.softwareRevision);
  const installedRevision = parseRevision(installed?.[1]);
  if (!installed || !installedRevision || installed[3] || installed[2] !== 'demo') {
    return unknown(installedVersion);
  }
  const candidates = releases.filter((release) => !release.prerelease).map((release) => {
    const tag = ESP32_TAG_PATTERN.exec(release.tagName);
    const revision = parseRevision(tag?.[2]);
    const sha256 = release.firmwareSha256 || '';
    if (!tag || !revision || !parseVersion(tag[1]) ||
        !/^[0-9a-f]{64}$/.test(sha256) ||
        release.assetName !== 'ulsa-evo-esp32-demo-firmware.bin') return null;
    return { version: tag[1], revision, sha256 };
  });
  const latest = selectLatestFirmware(candidates, device.firmwareRevision, installedRevision);
  if (!latest) return unknown(installedVersion);
  const versionOrder = compareAppVersions(device.firmwareRevision, latest.version);
  if (latest.revision < installedRevision || versionOrder === null || versionOrder > 0) {
    return unknown(installedVersion);
  }
  return latest.revision > installedRevision
    ? { state: 'available', installedVersion, availableVersion: latest.version,
      installedRevision, availableRevision: latest.revision }
    : { state: 'current', installedVersion, availableVersion: null, installedRevision };
};

const hasStm32Version = (
  status: Stm32FirmwareVersionStatus | null,
): status is Stm32FirmwareVersionStatus =>
  Boolean(status?.readOk && status.detected && status.i2cClientPresent &&
    status.protocolVersion === 2 && status.localError === 0);

const parsePublicStm32Release = (release: Stm32FirmwareReleaseOption): PublishedFirmware | null => {
  const tag = STM32_RELEASE_TAG_PATTERN.exec(release.releaseTag);
  const revision = parseRevision(tag?.[2]);
  const version = parseVersion(release.version);
  const assetName = [STM32_PUBLIC_TARGET, release.version, release.releaseTag, 'field-preserve.ulsa-stm32pkg'].join('-');
  // Older catalog responses provide the revision in the two release tags only.
  if (!tag || !revision || !version || version.some((part) => part > 255) ||
      tag[1] !== release.version || release.tagName !== 'stm32-fw-v' + release.version + '-r' + revision ||
      (release.firmwareRevision ?? revision) !== revision || release.assetName !== assetName ||
      release.buildProfile !== 'field' || release.rdpPolicy !== 'preserve' || release.requiresAdmin !== false ||
      release.versionScheme !== 'semver' || release.minClientContract !== STM32_UPDATE_CONTRACT_VERSION ||
      !/^[0-9a-f]{64}$/.test(release.packageSha256)) return null;
  return { version: release.version, revision, sha256: release.packageSha256 };
};

const checkStm32Update = async (
  device: DeviceInfo | null,
  capabilities: BLECapabilitiesStatus | null,
  status: Stm32FirmwareVersionStatus | null,
  signal?: AbortSignal,
): Promise<UpdateNotice> => {
  const version = hasStm32Version(status) && status.firmwareVersionScheme === 'semver' ? status.firmwareVersion : null;
  const revision = parseRevision(status?.firmwareRevision);
  if (!version || !parseVersion(version) || !revision) return unknown(null, 'version');
  if (device?.modelNumber !== 'ULSA EVO') return unknown(version, 'target');

  // Production ULSA EVO uses F411. This comparison guides users to the
  // production release; the existing updater checks the actual chip before writing.
  const releases = await fetchStm32FirmwareReleases(signal).catch(() => null);
  if (!releases) return unknown(version, 'catalog');
  const candidates = releases
    .filter((release) => release.target === STM32_PUBLIC_TARGET && !release.prerelease)
    .map(parsePublicStm32Release);
  const latest = selectLatestFirmware(candidates, version, revision);
  if (!latest) return unknown(version);
  const versionOrder = compareAppVersions(version, latest.version);
  if (versionOrder === null) return unknown(version);
  if (revision >= latest.revision) {
    return { state: 'current', installedVersion: version, availableVersion: null, installedRevision: revision };
  }
  if (versionOrder > 0) return unknown(version);
  if (!capabilities?.stm32UpdateControl || !isStm32UpdaterEnabled() ||
      import.meta.env.VITE_STM32_FIRMWARE_SELECTION_MODE === 'debug') {
    return unknown(version, 'update-path');
  }
  return {
    state: 'available', installedVersion: version, availableVersion: latest.version,
    installedRevision: revision, availableRevision: latest.revision,
  };
};

/** Use positive evidence of an older interface, even when no public update is available. */
export const getShippingReportFirmwareRequirement = (
  capabilities: BLECapabilitiesStatus | null,
  stm32Status: Stm32FirmwareVersionStatus | null,
) => {
  const esp32 = applicableCapabilities(capabilities);
  const needsEsp32 = esp32?.shippingReport === false;
  const needsStm32 = hasStm32Version(stm32Status) &&
    stm32Status.regVersion > 0 && stm32Status.regVersion < 0x10;
  return {
    needsEsp32,
    needsStm32,
    needsEsp32ForStm32Update: needsStm32 && esp32?.stm32UpdateControl === false,
  };
};

const releasesOrigin = (): string | null => {
  const configured = releaseEndpoint('esp32');
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== '/api/firmware/releases') return null;
    return url.origin;
  } catch {
    return null;
  }
};

const fetchJson = async (url: string, signal?: AbortSignal): Promise<unknown> => {
  const response = await fetch(url, {
    cache: 'no-store', headers: { Accept: 'application/json' }, signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

const getPublishedIosVersion = async (origin: string, signal?: AbortSignal): Promise<string | null> => {
  const response = await fetch(`${origin}${APP_STORE_PATH}`, {
    cache: 'no-store', headers: { Accept: 'application/json' }, signal,
  });
  if (response.status !== 404) {
    if (!response.ok) return null;
    const payload = await response.json() as Record<string, unknown>;
    return payload.storefront === 'JP' && payload.storeUrl === APP_STORE_URL && typeof payload.version === 'string'
      ? payload.version : null;
  }

  // Older production Workers do not expose this endpoint yet. The fallback
  // sends only the fixed public App Store ID to Apple and verifies both IDs.
  const lookup = await fetchJson(APP_STORE_LOOKUP_URL, signal) as { resultCount?: number; results?: unknown[] };
  const entry = lookup.resultCount === 1 && Array.isArray(lookup.results) && lookup.results.length === 1
    ? lookup.results[0] as Record<string, unknown> | null : null;
  return entry?.trackId === 6787422799 && entry.bundleId === 'com.strvsn.ulsaEvoApp' &&
    typeof entry.version === 'string' ? entry.version : null;
};

export const checkAppUpdate = async (
  runtimeInfo: RuntimeAppInfo,
  signal?: AbortSignal,
): Promise<UpdateNotice> => {
  if (!parseVersion(runtimeInfo.version) || runtimeInfo.source === 'fallback') {
    return unknown(runtimeInfo.version);
  }
  try {
    if (runtimeInfo.source === 'ios-bundle') {
      const origin = releasesOrigin();
      if (!origin) return unknown(runtimeInfo.version);
      const publishedVersion = await getPublishedIosVersion(origin, signal);
      if (!publishedVersion) return unknown(runtimeInfo.version);
      const comparison = compareAppVersions(runtimeInfo.version, publishedVersion);
      if (comparison === null) return unknown(runtimeInfo.version);
      if (comparison > 0) return unknown(runtimeInfo.version);
      return comparison < 0
        ? { state: 'published-in-jp', installedVersion: runtimeInfo.version,
          availableVersion: publishedVersion, actionUrl: APP_STORE_URL }
        : { state: 'current', installedVersion: runtimeInfo.version, availableVersion: null };
    }
    const payload = await fetchJson(RELEASE_IDENTITY_PATH, signal) as Record<string, unknown>;
    if (payload.schemaVersion !== 1 || payload.product !== 'ulsa-evo-app' ||
        payload.releaseChannel !== 'production' || typeof payload.appVersion !== 'string' ||
        typeof payload.sourceSha !== 'string' || !/^[0-9a-f]{40}$/.test(payload.sourceSha)) {
      return unknown(runtimeInfo.version);
    }
    const comparison = compareAppVersions(runtimeInfo.version, payload.appVersion);
    if (comparison === null) return unknown(runtimeInfo.version);
    if (comparison > 0) return unknown(runtimeInfo.version);
    const sameVersionNewDeployment = comparison === 0 && /^[0-9a-f]{40}$/.test(runtimeInfo.build) &&
      runtimeInfo.build !== payload.sourceSha;
    return comparison < 0 || sameVersionNewDeployment
      ? { state: 'available', installedVersion: runtimeInfo.version, availableVersion: payload.appVersion, releaseId: payload.sourceSha }
      : { state: 'current', installedVersion: runtimeInfo.version, availableVersion: null };
  } catch {
    return unknown(runtimeInfo.version);
  }
};

const checkEsp32Update = async (
  device: DeviceInfo | null, capabilities: BLECapabilitiesStatus | null, signal?: AbortSignal,
): Promise<UpdateNotice> => {
  const version = device?.firmwareRevision;
  if (!version) return unknown(null, 'version');
  if (device.modelNumber !== 'ULSA EVO') return unknown(version, 'target');
  // Interface 0x07 introduced the v2 OTA status supported by the updater.
  if (!capabilities?.otaControl || capabilities.interfaceRevision < 0x07) return unknown(version, 'update-path');
  return fetchEsp32FirmwareReleases(signal)
    .then((releases) => decideEsp32Update(device, releases))
    .catch(() => unknown(version, 'catalog'));
};

export const checkFirmwareUpdates = async (
  { device, capabilities, stm32Status }: {
    device: DeviceInfo | null;
    capabilities: BLECapabilitiesStatus | null;
    stm32Status: Stm32FirmwareVersionStatus | null;
  },
  signal?: AbortSignal,
): Promise<FirmwareUpdateNotices> => {
  const supported = applicableCapabilities(capabilities);
  const [esp32, stm32] = await Promise.all([
    checkEsp32Update(device, supported, signal),
    checkStm32Update(device, supported, stm32Status, signal),
  ]);
  return { esp32, stm32 };
};
