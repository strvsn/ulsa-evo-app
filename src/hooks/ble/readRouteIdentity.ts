import type { IBLEAdapter } from '../../services/ble';
import { routingIdFromSerial } from '../../services/nfc/routing';
import { withOptionalConnectionTimeout } from './optionalConnectionInitialization';

// DIS can be empty while the restarted ESP32 waits for STM32 identity.
// Retry only on the original link. Never overlap reads or retry a different SN.
export async function readRouteIdentity(
  adapter: IBLEAdapter, recovering: boolean, current: () => boolean,
): Promise<string | null> {
  if (!adapter.getProductSerialNumber) return null;
  const deadline = Date.now() + 3000;
  for (let attempt = 0; attempt < (recovering ? 5 : 1); attempt++) {
    if (attempt) await new Promise(resolve => window.setTimeout(resolve, 500));
    const remaining = deadline - Date.now();
    if (!current() || remaining <= 0) return null;
    let serial: string | null;
    try {
      serial = await withOptionalConnectionTimeout(adapter.getProductSerialNumber(), remaining, 'NFC serial');
    } catch {
      return null;
    }
    if (serial) return routingIdFromSerial(serial);
  }
  return null;
}
