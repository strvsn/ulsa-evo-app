import { describe, expect, it } from 'vitest';
import { inspectEsp32FirmwareArtifact, verifyDemoFirmwareArtifact, verifyLegacyFirmwareArtifact } from './esp32FirmwareIdentity';

const encode = (value: string, target: Uint8Array, offset: number, length: number) => {
  target.set(new TextEncoder().encode(value).slice(0, length - 1), offset);
};

const firmware = (profileCode = 1, flags = 0): File => {
  const bytes = new Uint8Array(220);
  const offset = 31;
  bytes.set(new TextEncoder().encode('ULSAE32V'), offset);
  const view = new DataView(bytes.buffer);
  view.setUint8(offset + 8, 1);
  view.setUint8(offset + 9, profileCode);
  view.setUint16(offset + 10, flags, true);
  view.setUint32(offset + 12, 0x7e010000, true);
  view.setUint32(offset + 16, 123, true);
  encode('0123456789abcdef0123456789abcdef01234567', bytes, offset + 20, 41);
  encode('1.0.0', bytes, offset + 61, 12);
  encode('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', bytes, offset + 73, 65);
  return new File([bytes], 'firmware.bin');
};

const readFile = (file: File): Promise<ArrayBuffer> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as ArrayBuffer);
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(file);
});

describe('ESP32 firmware artifact identity', () => {
  it('reads the embedded Demo identity and SHA-256', async () => {
    const identity = await inspectEsp32FirmwareArtifact(firmware());
    expect(identity).toMatchObject({
      profile: 'demo',
      version: '1.0.0',
      revision: 123,
      commit: '0123456789abcdef0123456789abcdef01234567',
      dirty: false,
    });
    expect(identity.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('distinguishes Initial and dirty artifacts', async () => {
    await expect(inspectEsp32FirmwareArtifact(firmware(2, 1))).resolves.toMatchObject({
      profile: 'initial',
      dirty: true,
    });
  });

  it('rejects missing or duplicate descriptors', async () => {
    await expect(inspectEsp32FirmwareArtifact(new File([new Uint8Array(20)], 'bad.bin')))
      .rejects.toThrow('must occur once');
    const one = new Uint8Array(await readFile(firmware()));
    await expect(inspectEsp32FirmwareArtifact(new File([one, one], 'duplicate.bin')))
      .rejects.toThrow('found 2');
  });
});

describe('Demo OTA application image', () => {
  const image = async (profile = 1, flags = 0, chip = 5) => {
    const header = new Uint8Array(36);
    header.set([0xe9, 5]);
    const view = new DataView(header.buffer);
    view.setUint16(12, chip, true);
    view.setUint32(32, 0xabcd5432, true);
    return new File([header, await readFile(firmware(profile, flags))], 'firmware.bin');
  };
  const verify = async (file: File) =>
    verifyDemoFirmwareArtifact(file, (await inspectEsp32FirmwareArtifact(file)).sha256);

  it('never treats a versioned image as a pre-identity release', async () => {
    for (const profile of [1, 2]) {
      const file = await image(profile);
      const { sha256 } = await inspectEsp32FirmwareArtifact(file);
      await expect(verifyLegacyFirmwareArtifact(file, sha256)).rejects.toThrow('種類または版');
    }
  });
  it('requires the release digest on pre-identity applications', async () => {
    const bytes = new Uint8Array(await readFile(await image()));
    bytes.fill(0, 36);
    const legacy = new File([bytes], 'firmware.bin');
    await expect(verifyLegacyFirmwareArtifact(legacy, 'a'.repeat(64))).rejects.toThrow('配布情報');
  });
  it.each(['version code', 'build contract', 'revision', 'trailing descriptor'])(
    'rejects a mismatched %s even when the file digest agrees', async field => {
      const bytes = new Uint8Array(await readFile(await image()));
      const marker = 36 + 31;
      if (field === 'version code') bytes[marker + 12] ^= 1;
      if (field === 'build contract') bytes[marker + 73] = 0;
      if (field === 'revision') bytes.fill(0, marker + 16, marker + 20);
      if (field === 'trailing descriptor') bytes.set(new TextEncoder().encode('ULSAE32V'), bytes.length - 8);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      await expect(verifyDemoFirmwareArtifact(new File([bytes], 'firmware.bin'), hex)).rejects.toThrow();
    });
  it('accepts a clean C3 application and rejects USB full flash with the same Demo descriptor', async () => {
    const app = await image();
    await expect(verify(app)).resolves.toMatchObject({ profile: 'demo', revision: 123 });
    const boot = new Uint8Array(0x10000);
    boot.set([0xe9, 3]);
    boot[12] = 5;
    const usb = new File([boot, await readFile(app)], 'firmware.bin');
    await expect(inspectEsp32FirmwareArtifact(usb)).resolves.toMatchObject({ profile: 'demo' });
    await expect(verify(usb)).rejects.toThrow('更新アプリケーション');
  });
  it.each([[2, 0, 5], [1, 1, 5], [1, 0, 0]])(
    'rejects profile %i, flags %i, chip %i even with a matching digest', async (profile, flags, chip) => {
      await expect(verify(await image(profile, flags, chip))).rejects.toThrow();
    });
});
