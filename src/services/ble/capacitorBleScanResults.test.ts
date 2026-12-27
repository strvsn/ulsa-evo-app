import { describe, expect, it } from 'vitest';
import { normalizeCapacitorBleScanResult } from './capacitorBleScanResults';

const dataViewFromBytes = (...bytes: number[]): DataView =>
  new DataView(Uint8Array.from(bytes).buffer);

describe('normalizeCapacitorBleScanResult', () => {
  it('ignores scan callbacks without a device', () => {
    expect(normalizeCapacitorBleScanResult({ rssi: -60 })).toBeNull();
  });

  it('prefers Environmental Sensing service data over an iOS-cached name', () => {
    expect(normalizeCapacitorBleScanResult({
      device: { deviceId: 'device-a', name: 'ULSA EVO #0' },
      localName: 'ULSA EVO #0',
      rssi: -64,
      serviceData: {
        '0000181A-0000-1000-8000-00805F9B34FB': dataViewFromBytes(123, 0),
      },
    })).toEqual({
      deviceId: 'device-a',
      name: 'ULSA EVO #123',
      nodeId: 123,
      rssi: -64,
      routingId: undefined,
    });
  });

  it('falls back to the received device name when service data is unavailable', () => {
    expect(normalizeCapacitorBleScanResult({
      device: { deviceId: 'device-b', name: 'ULSA EVO #17' },
      rssi: -72,
    })).toEqual({
      deviceId: 'device-b',
      name: 'ULSA EVO #17',
      nodeId: 17,
      rssi: -72,
      routingId: undefined,
    });
  });

  it('reads only the v2 raw product serial suffix from a 20-byte Environmental Sensing payload', () => {
    const legacy = [7, 0, ...Array(12).fill(0)];
    const route = [0x12, 0x34, 0x56, 0x78, 0x90, 0xab];
    const result = (bytes: number[]) => normalizeCapacitorBleScanResult({
      device: { deviceId: 'opaque-ios-id', name: 'ULSA EVO #0' },
      serviceData: { '181A': dataViewFromBytes(...bytes) },
    });
    expect(result(legacy)?.routingId).toBeUndefined();
    expect(result(legacy)).toHaveProperty('routingId', undefined);
    expect(result([...legacy, ...route])).toMatchObject({
      deviceId: 'opaque-ios-id', nodeId: 7, routingId: '1234567890ab',
    });
    expect(result([...legacy, ...route, 0])?.routingId).toBeUndefined();
  });
});
