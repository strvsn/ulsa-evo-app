import { BleClient } from '@capacitor-community/bluetooth-le';
import type { ShippingReport } from '../../types/shippingReport';
import type { GetWebBleCharacteristic } from './webBleFeatureAccessors';
import { CHARACTERISTIC_UUIDS, SERVICE_UUIDS } from './bleConstants';
import { SHIPPING_REPORT_LOAD, ShippingReportError } from './shippingReportProtocol';
import { readShippingReport, shippingReportOperation } from './shippingReportRead';

/** Existing optional accessors swallow discovery errors; report discovery must retain retryable errors. */
export const readWebShippingReportFromServer = (
  server: BluetoothRemoteGATTServer | null,
  isCurrent: () => boolean,
): Promise<ShippingReport | null> => {
  let jobActive = true;
  const current = () => jobActive && isCurrent();
  return readWebShippingReport(async (serviceUuid, characteristicUuid) => {
    if (!server || !current()) throw new ShippingReportError('communication', 'デバイスが接続されていません。');
    try {
      const service = await server.getPrimaryService(serviceUuid);
      if (!current()) throw new ShippingReportError('communication', '接続が変更されました。');
      return await service.getCharacteristic(characteristicUuid);
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'NotFoundError') return null;
      throw error;
    }
  }, current).finally(() => { jobActive = false; });
};

export const readWebShippingReport = async (
  getCharacteristic: GetWebBleCharacteristic,
  isCurrent: () => boolean,
): Promise<ShippingReport | null> => {
  const deadline = Date.now() + 10000;
  const control = await shippingReportOperation(() => getCharacteristic(SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL, false));
  if (!isCurrent()) throw new ShippingReportError('communication', '接続が変更されました。');
  if (!control) return null;
  const data = await shippingReportOperation(() => getCharacteristic(SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.SHIPPING_REPORT_DATA, false));
  if (!isCurrent()) throw new ShippingReportError('communication', '接続が変更されました。');
  if (!data) return null;
  return readShippingReport({
    isCurrent, readControl: () => control.readValue(), readData: () => data.readValue(),
    load: () => control.writeValueWithResponse(SHIPPING_REPORT_LOAD.slice().buffer),
  }, deadline);
};

const missingCharacteristic = (error: unknown): boolean =>
  /characteristic.*(not found|not available|does not exist)|service.*not found/i.test(error instanceof Error ? error.message : String(error));

export const readCapacitorShippingReport = async (
  deviceId: string,
  isCurrent: () => boolean,
): Promise<ShippingReport | null> => {
  const deadline = Date.now() + 10000;
  // A read before LOAD distinguishes an absent optional API from a rejected command.
  try {
    await shippingReportOperation(() => BleClient.read(deviceId, SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL, { timeout: 2500 }));
  } catch (error) {
    if (missingCharacteristic(error)) return null;
    throw error;
  }
  if (!isCurrent()) throw new ShippingReportError('communication', '接続が変更されました。');
  return readShippingReport({
    isCurrent,
    load: () => BleClient.write(deviceId, SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL,
      new DataView(SHIPPING_REPORT_LOAD.slice().buffer), { timeout: 2500 }),
    readControl: () => BleClient.read(deviceId, SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.SHIPPING_REPORT_CONTROL, { timeout: 2500 }),
    readData: () => BleClient.read(deviceId, SERVICE_UUIDS.ULSA_WIND, CHARACTERISTIC_UUIDS.SHIPPING_REPORT_DATA, { timeout: 2500 }),
  }, deadline).catch((error: unknown) => {
    if (missingCharacteristic(error)) return null;
    throw error;
  });
};
