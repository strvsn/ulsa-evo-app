import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { BLEPlatformInfo, IBLEAdapter } from '../../services/ble';
import { parseProductSerial } from '../../services/nfc/routing';
import type { DeviceInfo } from '../../types/ble';
import { mergeDeviceInfoList, toDeviceInfo } from './deviceList';
import { OPTIONAL_CONNECTION_TASK_TIMEOUT_MS, withOptionalConnectionTimeout } from './optionalConnectionInitialization';
import { readRouteIdentity } from './readRouteIdentity';
import type { BLEDeviceInfo, DemoFirmwareIdentityExpectation } from './types';

interface Options {
  adapterRef: RefObject<IBLEAdapter | null>;
  platformInfo: BLEPlatformInfo | null;
  connectToDevice: (device: BLEDeviceInfo) => Promise<void>;
  /** The lifecycle suppresses automatic recovery and clears state even without a native callback. */
  disconnect: () => Promise<void>;
  setDeviceInfo: Dispatch<SetStateAction<DeviceInfo | null>>;
}

const FIRMWARE_REVISION_PREFIX = /^\d{1,10}\.\d{1,10}\.\d{1,10}/;
const SOFTWARE_REVISION_PREFIX = /^r\d{1,10}\.g[0-9a-f]{12}\.demo/i;

const formatIdentityDiagnosticValue = (value: unknown, prefixPattern: RegExp): string => {
  if (typeof value !== 'string' || value.length === 0) return '判別不能（0文字）';

  const prefix = value.match(prefixPattern)?.[0];
  if (!prefix) return `判別不能（${Array.from(value).length}文字）`;
  const trailingLength = Array.from(value.slice(prefix.length)).length;
  return trailingLength === 0
    ? prefix
    : `${prefix} + 末尾に不要データ（${trailingLength}文字）`;
};

const describeIdentity = (firmwareRevision: unknown, softwareRevision: unknown): string =>
  `FW=${formatIdentityDiagnosticValue(firmwareRevision, FIRMWARE_REVISION_PREFIX)}, ` +
  `Build=${formatIdentityDiagnosticValue(softwareRevision, SOFTWARE_REVISION_PREFIX)}`;

// A Node ID can rule out a candidate but cannot establish a unique identity
// or decide between multiple devices. Prefer a serial, then an exact BLE ID.
const checkCandidate = (candidate: BLEDeviceInfo, expected: DemoFirmwareIdentityExpectation) => {
  if (expected.productSerial !== undefined) {
    if (!parseProductSerial(expected.productSerial)) {
      throw new Error('更新前の本体の製造番号を確認できません。更新結果は未確認です。');
    }
  } else if (expected.deviceId !== undefined) {
    if (!expected.deviceId || candidate.deviceId !== expected.deviceId) {
      throw new Error('更新前と同じ本体か確認できません。対象の本体に近づいて再確認してください。');
    }
  } else if (expected.nodeId !== undefined) {
    const id = expected.nodeId;
    const name = candidate.name;
    if (!Number.isInteger(id) || id < 0 || id > 255 ||
        (candidate.nodeId !== undefined && candidate.nodeId !== id) ||
        (name ? name !== `ULSA EVO #${id}` : candidate.nodeId === undefined)) {
      throw new Error('更新前と同じ本体番号を確認できません。対象の本体を確認して、もう一度お試しください。');
    }
  }
};

export const useBLEInstalledDemoVerification = ({
  adapterRef,
  platformInfo,
  connectToDevice,
  disconnect,
  setDeviceInfo,
}: Options) => useCallback(async (
  expected: DemoFirmwareIdentityExpectation
): Promise<void> => {
  const adapter = adapterRef.current;
  if (!adapter) {
    throw new Error('この環境ではDemo BLEの自動確認を利用できません');
  }

  let candidate: BLEDeviceInfo;
  if (platformInfo?.adapterType === 'WebBluetooth') {
    const selected = await adapter.scanAndSelect();
    if (!selected) {
      throw new Error('Demo候補が選択されませんでした。BLE接続を再確認してください');
    }
    candidate = toDeviceInfo(selected);
  } else if (platformInfo?.adapterType === 'Capacitor' &&
             typeof adapter.scanDevices === 'function') {
    const deadline = Date.now() + 60_000;
    let candidates: BLEDeviceInfo[] = [];
    while (Date.now() < deadline) {
      const devices = await adapter.scanDevices();
      candidates = mergeDeviceInfoList(devices)
        .filter((device) => device.name?.startsWith('ULSA EVO #'));
      if (candidates.length > 1) {
        throw new Error('ULSA EVOが複数見つかりました。更新中の本体の電源はそのままに、他の本体から離れて再確認してください。');
      }
      if (candidates.length === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (candidates.length !== 1) {
      throw new Error('本体が見つかりません。電源を切らずに、再起動を待ってから接続を再確認してください。');
    }
    candidate = candidates[0];
  } else {
    throw new Error('この環境ではDemo BLEの確認を利用できません');
  }

  if (adapterRef.current !== adapter) throw new Error('接続先が変わりました。再確認してください。');
  checkCandidate(candidate, expected);
  await connectToDevice(candidate);
  const recovering = expected.productSerial !== undefined || expected.deviceId !== undefined || expected.nodeId !== undefined;
  const ownsConnection = adapter.captureConnection?.(candidate.deviceId);
  const current = () => adapterRef.current === adapter && adapter.getConnectionState() === 'connected'
    && (ownsConnection?.() ?? true);
  if (!current()) throw new Error('本体との接続を確認できません。もう一度接続を確認してください。');
  const info = await (recovering
    ? withOptionalConnectionTimeout(adapter.getDeviceInfo(), OPTIONAL_CONNECTION_TASK_TIMEOUT_MS, 'Firmware')
    : adapter.getDeviceInfo()).catch(() => null);
  if (!current()) throw new Error('本体との接続が途切れました。接続を再確認してください。');
  if (!info) {
    await disconnect();
    throw new Error('本体のバージョン情報を取得できません。少し待ってから再確認してください。');
  }
  if (expected.productSerial !== undefined) {
    // Both live adapters expose the DIS serial as a separate characteristic.
    const serial = adapter.getProductSerialNumber
      ? (await readRouteIdentity(adapter, true, current))?.toUpperCase()
      : parseProductSerial(info.productSerial);
    if (!current()) throw new Error('本体との接続が途切れました。接続を再確認してください。');
    if (serial !== expected.productSerial) {
      await disconnect();
      throw new Error(serial
        ? '更新前と製造番号が異なります。対象の本体を確認してください。'
        : '本体の製造番号を読み取れません。少し待ってから再確認してください。');
    }
    info.productSerial = serial;
  }
  if (!info.firmwareRevision || !info.softwareRevision) {
    await disconnect();
    throw new Error('本体のバージョン情報を読み取れず、更新結果を確認できませんでした。少し待ってから再確認してください。');
  }
  const expectedSoftwareRevision =
    `r${expected.revision}.g${expected.commit.slice(0, 12)}.demo`;
  if (info.firmwareRevision !== expected.version ||
      info.softwareRevision !== expectedSoftwareRevision) {
    await disconnect();
    if (recovering) {
      throw new Error('本体のバージョンが更新データと一致しません。再起動を待ってから再確認してください。');
    }
    const expectedIdentity = describeIdentity(expected.version, expectedSoftwareRevision);
    const actualIdentity = describeIdentity(info.firmwareRevision, info.softwareRevision);
    throw new Error(
      `再起動後のDemo firmware identityが転送したReleaseと一致しません` +
      `（期待: ${expectedIdentity} / 実機: ${actualIdentity}）`
    );
  }
  setDeviceInfo(info);
}, [adapterRef, connectToDevice, disconnect, platformInfo?.adapterType, setDeviceInfo]);
