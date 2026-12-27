import { detectBLEPlatform } from '../ble/platformDetector';

// Capacitor serves bundled assets locally, so it cannot resolve the Web API there.
export function releaseEndpoint(target: 'esp32' | 'stm32'): string {
  const esp = target === 'esp32';
  const override = esp ? import.meta.env.VITE_ESP32_FIRMWARE_RELEASES_URL
    : import.meta.env.VITE_STM32_FIRMWARE_RELEASES_URL;
  if (override) return override;
  const path = esp ? '/api/firmware/releases' : '/api/stm32-firmware/releases';
  return detectBLEPlatform() === 'capacitor' ? 'https://app.ulsa-evo.strvsn.net' + path : path;
}
