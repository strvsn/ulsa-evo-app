export interface Esp32FirmwareArtifactIdentity {
  profile: 'demo' | 'initial';
  version: string;
  revision: number;
  commit: string;
  dirty: boolean;
  sha256: string;
}

const MAGIC = new TextEncoder().encode('ULSAE32V');
const DESCRIPTOR_SIZE = 138;
const DEMO_PROFILE_CODE = 1;
const INITIAL_PROFILE_CODE = 2;

const bytesEqual = (data: Uint8Array, offset: number, expected: Uint8Array): boolean =>
  expected.every((value, index) => data[offset + index] === value);

const decodeNullTerminated = (data: Uint8Array, offset: number, length: number): string => {
  const field = data.slice(offset, offset + length);
  const nullIndex = field.indexOf(0);
  if (nullIndex < 0) throw new Error('ESP32の版情報を確認できません。');
  return new TextDecoder().decode(field.slice(0, nullIndex));
};

const toHex = (data: ArrayBuffer): string =>
  Array.from(new Uint8Array(data), (value) => value.toString(16).padStart(2, '0')).join('');

const readFile = (file: File): Promise<ArrayBuffer> => {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('firmware.binを読み取れません'));
    reader.readAsArrayBuffer(file);
  });
};

// Both USB recovery images and OTA applications can contain a Demo descriptor.
// Only applications start with a C3 image followed by the app description.
const requireApplicationHeader = (buffer: ArrayBuffer): void => {
  const header = new DataView(buffer);
  if (header.byteLength < DESCRIPTOR_SIZE || header.byteLength > 0x1b0000 ||
      header.getUint8(0) !== 0xe9 || header.getUint8(1) < 1 || header.getUint8(1) > 16 ||
      header.getUint16(12, true) !== 5 || header.getUint32(32, true) !== 0xabcd5432) {
    throw new Error('ESP32用の更新アプリケーションを確認できません。');
  }
};

const checkDigest = (digest: string, expected: string): void => {
  if (!/^[0-9a-f]{64}$/i.test(expected) || digest !== expected.toLowerCase()) {
    throw new Error('更新データの内容が配布情報と一致しません。');
  }
};

export const verifyLegacyFirmwareArtifact = async (file: File, expected: string): Promise<void> => {
  const buffer = await readFile(file);
  requireApplicationHeader(buffer);
  const data = new Uint8Array(buffer);
  // An embedded identity (even a damaged one) must never use the unversioned route.
  for (let i = data.indexOf(MAGIC[0]); i >= 0; i = data.indexOf(MAGIC[0], i + 1)) {
    if (bytesEqual(data, i, MAGIC)) {
      throw new Error('更新データの種類または版が配布情報と一致しません。');
    }
  }
  checkDigest(toHex(await crypto.subtle.digest('SHA-256', buffer)), expected);
};

export const inspectEsp32FirmwareArtifact = async (
  file: File,
  requireApplication = false,
): Promise<Esp32FirmwareArtifactIdentity> => {
  const buffer = await readFile(file);
  if (requireApplication) requireApplicationHeader(buffer);
  const data = new Uint8Array(buffer);
  const offsets: number[] = [];
  for (let i = data.indexOf(MAGIC[0]); i >= 0; i = data.indexOf(MAGIC[0], i + 1)) {
    if (bytesEqual(data, i, MAGIC)) offsets.push(i);
  }
  if (offsets.length !== 1) {
    if (requireApplication) throw new Error('ESP32の版情報を確認できません。');
    throw new Error(`ESP32 firmware identity must occur once, found ${offsets.length}`);
  }
  const offset = offsets[0];
  if (offset + DESCRIPTOR_SIZE > data.length) throw new Error('ESP32の版情報が不足しています。');
  const view = new DataView(buffer, offset, DESCRIPTOR_SIZE);
  if (view.getUint8(8) !== 1) throw new Error('ESP32の版情報を確認できません。');
  const profileCode = view.getUint8(9);
  if (profileCode !== DEMO_PROFILE_CODE && profileCode !== INITIAL_PROFILE_CODE) {
    throw new Error('ESP32の版情報を確認できません。');
  }
  const flags = view.getUint16(10, true);
  if (requireApplication && flags !== 0) throw new Error('正式な更新データを取得してください。');
  const commit = decodeNullTerminated(data, offset + 20, 41);
  const version = decodeNullTerminated(data, offset + 61, 12);
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version) || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('ESP32の版情報を確認できません。');
  }

  const revision = view.getUint32(16, true);
  if (requireApplication) {
    // Same SemVer and build contract fields as the release packager.
    const code = view.getUint32(12, true);
    const encoded = [code >>> 16 & 255, code >>> 8 & 255, code & 255].join('.');
    const contract = decodeNullTerminated(data, offset + 73, 65);
    if (code >>> 24 !== 0x7e || encoded !== version || revision === 0 || !/^[0-9a-f]{64}$/.test(contract)) {
      throw new Error('ESP32の版情報を確認できません。');
    }
  }

  return {
    profile: profileCode === DEMO_PROFILE_CODE ? 'demo' : 'initial',
    version,
    revision,
    commit,
    dirty: (flags & 0x0001) !== 0,
    sha256: toHex(await crypto.subtle.digest('SHA-256', buffer)),
  };
};

export const verifyDemoFirmwareArtifact = async (
  file: File,
  expectedSha256: string
): Promise<Esp32FirmwareArtifactIdentity> => {
  const identity = await inspectEsp32FirmwareArtifact(file, true);
  if (identity.profile !== 'demo') throw new Error('ESP32のDemo版ではないため更新できません。');
  checkDigest(identity.sha256, expectedSha256);
  return identity;
};
