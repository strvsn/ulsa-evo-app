import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeIosDevice } from '../nativeRuntime';

type NativeNfc = {
  read(): Promise<{ url: string }>;
  inspect(): Promise<NfcTagInspection>;
  write(options: { url: string; expectedSnapshotToken: string }): Promise<{ url: string; verified: boolean }>;
};

export type NfcTagInspection = {
  currentUrl: string | null;
  recordCount: number;
  writable: boolean | null;
  capacityBytes: number | null;
  /** Native UID-backed overwrite is unavailable for tag families without a readable UID. */
  writeSupported?: boolean;
  /** Native MiFare UID and raw-NDEF snapshot, checked again immediately before a native write. */
  snapshotToken?: string;
};
type WebNfcRecord = { recordType: string; data: DataView };
type WebNfcReader = {
  onreading: ((event: { message: { records: WebNfcRecord[] } }) => void) | null;
  onreadingerror: (() => void) | null;
  scan(options?: { signal?: AbortSignal }): Promise<void>;
  write(message: { records: { recordType: 'url'; data: string }[] }): Promise<void>;
};
type WebNfcConstructor = new () => WebNfcReader;

const nativePlugin = (): NativeNfc => registerPlugin<NativeNfc>('UlsaNfc');
const browserReader = (): WebNfcConstructor | null =>
  (globalThis as typeof globalThis & { NDEFReader?: WebNfcConstructor }).NDEFReader ?? null;

export const isNfcReaderAvailable = (): boolean =>
  (isNativeIosDevice() && window.__ULSA_NATIVE_RUNTIME?.nfcAvailable === true) ||
  (!Capacitor.isNativePlatform() && browserReader() !== null);

/** Called synchronously from an explicit click to preserve Web NFC user activation. */
const scanWebTag = (): Promise<WebNfcRecord[]> => {
  const Reader = !Capacitor.isNativePlatform() ? browserReader() : null;
  if (!Reader) return Promise.reject(new Error('この環境ではNFCタグの読取りに対応していません'));
  const reader = new Reader();
  const controller = new AbortController();
  return new Promise<WebNfcRecord[]>((resolve, reject) => {
    const timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('NFCタグを読み取れませんでした。もう一度お試しください'));
    }, 60_000);
    reader.onreading = ({ message }) => {
      clearTimeout(timeout);
      controller.abort();
      resolve(message.records);
    };
    reader.onreadingerror = () => {
      clearTimeout(timeout);
      controller.abort();
      reject(new Error('NFCタグの読取りに失敗しました'));
    };
    // scan must be invoked in the click's user-activation chain.
    void reader.scan({ signal: controller.signal }).catch((error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
};

/** Explicit user action only. Browser support is Chrome for Android; iOS uses CoreNFC. */
export const readNfcUrl = (): Promise<string> => {
  if (isNativeIosDevice()) return nativePlugin().read().then(({ url }) => url);
  return scanWebTag().then((records) => {
    const record = records.length === 1 ? records[0] : null;
    const url = record && (record.recordType === 'url' || record.recordType === 'absolute-url')
      ? new TextDecoder().decode(record.data) : null;
    if (!url) throw new Error('URLが1件だけ記録されたNFCタグを使用してください');
    return url;
  });
};

export const inspectNfcTag = (): Promise<NfcTagInspection> => {
  if (isNativeIosDevice()) {
    return nativePlugin().inspect().then((inspection) => {
      if (inspection.writeSupported === false) return inspection;
      if (!/^[0-9a-f]{64}$/.test(inspection.snapshotToken ?? '')) {
        throw new Error('タグの事前確認を保持できませんでした。もう一度読み取ってください');
      }
      return inspection;
    });
  }
  return scanWebTag().then((records) => {
    const record = records.length === 1 ? records[0] : null;
    return {
      currentUrl: record && (record.recordType === 'url' || record.recordType === 'absolute-url')
        ? new TextDecoder().decode(record.data) : null,
      recordCount: records.length,
      // Web NFC exposes neither the tag's write status nor its capacity.
      writable: null,
      capacityBytes: null,
    };
  });
};

export const writeNfcUrl = async (url: string, inspection: NfcTagInspection): Promise<{ verified: boolean }> => {
  if (isNativeIosDevice()) {
    if (inspection.writeSupported === false) {
      throw new Error('この種類のタグは個体確認付き書込みに対応していません');
    }
    const expectedSnapshotToken = inspection.snapshotToken;
    if (!expectedSnapshotToken || !/^[0-9a-f]{64}$/.test(expectedSnapshotToken)) {
      throw new Error('タグの事前確認がありません。もう一度読み取ってください');
    }
    return nativePlugin().write({ url, expectedSnapshotToken })
      .then(({ verified }) => ({ verified }));
  }
  const Reader = !Capacitor.isNativePlatform() ? browserReader() : null;
  if (!Reader) throw new Error('この環境ではNFCタグの書込みに対応していません');
  const reader = new Reader();
  // write must be invoked before any await, while the click gesture is active.
  await reader.write({ records: [{ recordType: 'url', data: url }] });
  return { verified: false }; // Web NFC reports a completed write, not an independent readback.
};
