import { afterEach, describe, expect, it, vi } from 'vitest';
import { Esp32UploadRejected, uploadEsp32Firmware } from './esp32OtaTransfer';

const session = { ssid: 'test', token: 'test', ip: '192.168.4.1', password: 'test' };
const success = '<html><head><title>ULSA EVO - Update Success</title></head><body><h1>Update Complete</h1></body></html>';

describe('ESP32 upload response', () => {
  afterEach(() => vi.unstubAllGlobals());

  function upload(status: number, responseText: string, event = 'load') {
    const xhr = { status, responseText, upload: {}, open: vi.fn(), send: vi.fn() };
    vi.stubGlobal('XMLHttpRequest', class { constructor() { return xhr; } });
    const result = uploadEsp32Firmware(session, new File(['bin'], 'firmware.bin'));
    expect(xhr.send).toHaveBeenCalledOnce();
    Reflect.get(xhr, 'on' + event)();
    return result;
  }

  it('recognizes the firmware success page', async () => {
    await expect(upload(200, success)).resolves.toBe(success);
  });
  it.each(['error', 'timeout', 'abort'])('does not infer failure from %s', async event => {
    await expect(upload(0, '', event)).rejects.not.toBeInstanceOf(Esp32UploadRejected);
  });
  it.each([[200, success.slice(0, -7)], [200, success.replace('Complete', 'Failed')],
    [200, 'Captive portal'], [502, 'proxy error'], [204, ''], [400, '<html>bad request</html>']] as const)(
    'leaves unexpected HTTP %s unresolved', async (status, body) => {
      await expect(upload(status, body)).rejects.not.toBeInstanceOf(Esp32UploadRejected);
    });
  it.each([[400, 'Upload rejected'], [400, 'Not enough OTA partition space'],
    [400, 'multiple_firmware_identities'], [400, 'Flash Write Failed'], [409, 'Initial setup session is not claimed'],
    [403, 'Forbidden'], [500, 'Update failed: flash failed']] as const)(
    'recognizes explicit HTTP %s rejection', async (status, body) => {
      await expect(upload(status, body)).rejects.toBeInstanceOf(Esp32UploadRejected);
    });
});
