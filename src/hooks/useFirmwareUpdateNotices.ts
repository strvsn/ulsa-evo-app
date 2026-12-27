import { useEffect, useRef, useState } from 'react';
import type { BLECapabilitiesStatus, DeviceInfo, Stm32FirmwareVersionStatus } from '../types/ble';
import { checkFirmwareUpdates, type FirmwareUpdateNotices } from '../services/updateNotices';
import type { BLEConnectionState, BLEDataState, BLEDeviceInfo } from './ble/types';

interface FirmwareUpdateNoticeInput {
  /** Unique BLE connection generation; increment even when reconnecting the same device. */
  connectionKey: string | null;
  hasMeasurements: boolean;
  deviceInfo: DeviceInfo | null;
  stm32FirmwareVersion: Stm32FirmwareVersionStatus | null;
  capabilities: BLECapabilitiesStatus | null;
}

interface ConnectedFirmwareState {
  connectionState: BLEConnectionState;
  connectedDevice: BLEDeviceInfo | null;
  connectionSession: number;
  dataState: BLEDataState;
  deviceInfo: DeviceInfo | null;
  stm32FirmwareVersion: Stm32FirmwareVersionStatus | null;
  capabilitiesStatus: BLECapabilitiesStatus | null;
}

export const useConnectedFirmwareNotices = (ble: ConnectedFirmwareState) => {
  const deviceId = ble.connectionState === 'connected' ? ble.connectedDevice?.deviceId : null;
  return useFirmwareUpdateNotices({
    connectionKey: deviceId ? `${ble.connectionSession}:${deviceId}` : null,
    hasMeasurements: ble.dataState === 'live' || ble.dataState === 'stale',
    deviceInfo: ble.deviceInfo,
    capabilities: ble.capabilitiesStatus,
    stm32FirmwareVersion: ble.stm32FirmwareVersion,
  });
};

export const useFirmwareUpdateNotices = ({
  connectionKey, hasMeasurements, deviceInfo, stm32FirmwareVersion, capabilities,
}: FirmwareUpdateNoticeInput): FirmwareUpdateNotices | null => {
  const [measurementSession, setMeasurementSession] = useState<string | null>(null);
  const [result, setResult] = useState<{ key: string; notices: FirmwareUpdateNotices } | null>(null);
  const latestInputs = useRef({ device: deviceInfo, stm32Status: stm32FirmwareVersion, capabilities });
  latestInputs.current = { device: deviceInfo, stm32Status: stm32FirmwareVersion, capabilities };
  const key = connectionKey && (hasMeasurements || measurementSession === connectionKey)
    ? JSON.stringify([
      connectionKey, deviceInfo?.modelNumber, deviceInfo?.firmwareRevision, deviceInfo?.softwareRevision,
      capabilities?.protocolVersion, capabilities?.interfaceRevision, capabilities?.otaControl, capabilities?.stm32UpdateControl,
      stm32FirmwareVersion?.protocolVersion, stm32FirmwareVersion?.readOk, stm32FirmwareVersion?.detected,
      stm32FirmwareVersion?.i2cClientPresent, stm32FirmwareVersion?.localError,
      stm32FirmwareVersion?.firmwareVersionScheme, stm32FirmwareVersion?.firmwareVersion, stm32FirmwareVersion?.firmwareRevision,
    ]) : null;

  useEffect(() => {
    if (!connectionKey || hasMeasurements) setMeasurementSession(connectionKey);
  }, [connectionKey, hasMeasurements]);

  useEffect(() => {
    if (!key) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    let disposed = false;
    void checkFirmwareUpdates(latestInputs.current, controller.signal)
      .then((notices) => { if (!disposed) setResult({ key, notices }); })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      disposed = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [key]);

  return key && result?.key === key ? result.notices : null;
};
