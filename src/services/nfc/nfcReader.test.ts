import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  native: false,
  nativeDevice: false,
  plugin: { read: vi.fn(), inspect: vi.fn(), write: vi.fn() },
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => host.native, getPlatform: () => host.native ? 'ios' : 'web' },
  registerPlugin: () => host.plugin,
}));
vi.mock('../nativeRuntime', () => ({ isNativeIosDevice: () => host.nativeDevice }));

import { inspectNfcTag, isNfcReaderAvailable, readNfcUrl, writeNfcUrl } from './nfcReader';

const view = (value: string) => new DataView(new TextEncoder().encode(value).buffer);

class Reader {
  static current: Reader;
  onreading: ((event: { message: { records: { recordType: string; data: DataView }[] } }) => void) | null = null;
  onreadingerror: (() => void) | null = null;
  constructor() { Reader.current = this; }
  async scan(): Promise<void> {}
  write = vi.fn(async () => undefined);
}

beforeEach(() => {
  host.native = false;
  host.nativeDevice = false;
  Object.assign(globalThis, { NDEFReader: Reader });
  vi.clearAllMocks();
});
afterEach(() => {
  delete window.__ULSA_NATIVE_RUNTIME;
  Reflect.deleteProperty(globalThis, 'NDEFReader');
});

describe('NFC reader host and record boundaries', () => {
  it('does not offer iOS-on-Mac as an NFC reader', () => {
    host.native = true;
    expect(isNfcReaderAvailable()).toBe(false);
    host.nativeDevice = true;
    window.__ULSA_NATIVE_RUNTIME = { isIOSAppOnMac: false, nfcAvailable: false };
    expect(isNfcReaderAvailable()).toBe(false);
    window.__ULSA_NATIVE_RUNTIME.nfcAvailable = true;
    expect(isNfcReaderAvailable()).toBe(true);
  });

  it('accepts one URL record but rejects URL plus another NDEF record', async () => {
    const url = 'https://ulsa-evo.strvsn.net/app/open#nfc=v2-1234567890ab';
    const one = readNfcUrl();
    Reader.current.onreading?.({ message: { records: [{ recordType: 'url', data: view(url) }] } });
    await expect(one).resolves.toBe(url);

    const extra = readNfcUrl();
    Reader.current.onreading?.({ message: { records: [
      { recordType: 'url', data: view(url) }, { recordType: 'text', data: view('extra') },
    ] } });
    await expect(extra).rejects.toThrow('URLが1件だけ');
  });

  it('inspects Web records without claiming write status or capacity', async () => {
    const url = 'https://ulsa-evo.strvsn.net/app/open#nfc=v2-1234567890ab';
    const single = inspectNfcTag();
    Reader.current.onreading?.({ message: { records: [{ recordType: 'url', data: view(url) }] } });
    await expect(single).resolves.toEqual({
      currentUrl: url, recordCount: 1, writable: null, capacityBytes: null,
    });

    const multiple = inspectNfcTag();
    Reader.current.onreading?.({ message: { records: [
      { recordType: 'url', data: view(url) }, { recordType: 'text', data: view('other') },
    ] } });
    await expect(multiple).resolves.toEqual({
      currentUrl: null, recordCount: 2, writable: null, capacityBytes: null,
    });
  });

  it('passes the native inspection token to the guarded write', async () => {
    host.native = true;
    host.nativeDevice = true;
    const inspection = {
      currentUrl: null, recordCount: 0, writable: true, capacityBytes: 144,
      snapshotToken: 'a'.repeat(64),
    };
    host.plugin.inspect.mockResolvedValue(inspection);
    host.plugin.write.mockResolvedValue({ url: 'https://example.test/', verified: true });
    await expect(inspectNfcTag()).resolves.toBe(inspection);
    await expect(writeNfcUrl('https://example.test/', inspection)).resolves.toEqual({ verified: true });
    expect(host.plugin.write).toHaveBeenCalledWith({
      url: 'https://example.test/', expectedSnapshotToken: inspection.snapshotToken,
    });
    await expect(writeNfcUrl('https://example.test/', { ...inspection, snapshotToken: undefined }))
      .rejects.toThrow('事前確認');
    expect(host.plugin.write).toHaveBeenCalledOnce();
    host.plugin.inspect.mockResolvedValueOnce({ ...inspection, snapshotToken: 'invalid' });
    await expect(inspectNfcTag()).rejects.toThrow('事前確認を保持できませんでした');
  });

  it('keeps a native tag without a readable UID inspectable but refuses to write it', async () => {
    host.native = true;
    host.nativeDevice = true;
    const inspection = {
      currentUrl: 'https://example.test/old', recordCount: 1, writable: true,
      capacityBytes: 144, writeSupported: false,
    };
    host.plugin.inspect.mockResolvedValueOnce(inspection);
    await expect(inspectNfcTag()).resolves.toBe(inspection);
    await expect(writeNfcUrl('https://example.test/new', inspection))
      .rejects.toThrow('個体確認付き書込みに対応していません');
    expect(host.plugin.write).not.toHaveBeenCalled();
  });

  it('writes Web NFC only on an explicit call after inspection', async () => {
    const inspection = { currentUrl: null, recordCount: 0, writable: null, capacityBytes: null };
    await expect(writeNfcUrl('https://example.test/', inspection)).resolves.toEqual({ verified: false });
    expect(Reader.current.write).toHaveBeenCalledWith({
      records: [{ recordType: 'url', data: 'https://example.test/' }],
    });
  });
});
