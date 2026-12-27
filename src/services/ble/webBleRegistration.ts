import type { DeviceModeStatus } from '../../types/ble';
import { parseDeviceModeStatus } from './deviceModeStatus';

// A browser may reject a second GATT operation while a CCCD write is pending.
// Waiting callers can time out, but only actual completion releases the queue.
export const createRegistrationQueue = (connected: () => boolean) => {
  let tail = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const job = tail.then(() => {
      if (!connected()) throw new Error('接続が変わりました');
      return run();
    });
    tail = job.then(() => undefined, () => undefined);
    return job;
  };
};

export const deviceModeHandler = (callback: (status: DeviceModeStatus) => void) => (event: Event) => {
  const target = event.target as BluetoothRemoteGATTCharacteristic;
  const value = target.value;
  if (!value) return;
  try {
    callback(parseDeviceModeStatus(value));
  } catch (error) {
    console.warn('[BLE] ESP32モードNotify解析失敗:', error);
  }
};
