import { formatStm32VersionCode, STM32_VERSION_CODE_MARKER } from '../ota/stm32FirmwareVersion';
import type { ShippingReport, ShippingReportPoint, ShippingReportTest, ShippingReportViewStatus } from '../../types/shippingReport';

export const SHIPPING_REPORT_LENGTH = 288;
export const SHIPPING_REPORT_CONTROL_LENGTH = 20;
export const SHIPPING_REPORT_LOAD = new Uint8Array([1, 1, 0, 0]);
export const SHIPPING_REPORT_GATT_TIMEOUT_MS = 2500;
export const SHIPPING_REPORT_TIMEOUT_MS = 10000;

export class ShippingReportError extends Error {
  constructor(public readonly kind: Extract<ShippingReportViewStatus, 'unsupported' | 'incomplete' | 'inconsistent' | 'communication' | 'stale'>, message: string) {
    super(message);
    this.name = 'ShippingReportError';
  }
}

const invalid = (message: string): never => { throw new ShippingReportError('inconsistent', message); };

export const shippingReportCrc32 = (value: DataView): number => {
  let crc = 0xffffffff;
  for (let index = 0; index < value.byteLength; index++) {
    crc ^= index >= 12 && index < 16 ? 0 : value.getUint8(index);
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (~crc) >>> 0;
};

const allZero = (view: DataView, first: number, last: number): boolean => {
  for (let index = first; index < last; index++) if (view.getUint8(index) !== 0) return false;
  return true;
};

const hex = (view: DataView, first: number, length: number): string =>
  Array.from({ length }, (_, index) => view.getUint8(first + index).toString(16).padStart(2, '0')).join('').toUpperCase();

export interface ShippingReportControl {
  state: number; error: number; epoch: number; length: number; crc32: number; schema: number; stm32RegVersion: number;
}

export const parseShippingReportControl = (view: DataView): ShippingReportControl => {
  if (view.byteLength !== SHIPPING_REPORT_CONTROL_LENGTH || view.getUint8(0) !== 1
    || view.getUint8(1) > 4 || view.getUint8(2) > 8 || view.getUint8(3) !== 0 || !allZero(view, 16, 20)) {
    return invalid('出荷成績書の状態データが不正です。');
  }
  const status = { state: view.getUint8(1), error: view.getUint8(2), epoch: view.getUint32(4, true),
    length: view.getUint16(8, true), crc32: view.getUint32(10, true), schema: view.getUint8(14), stm32RegVersion: view.getUint8(15) };
  if (status.state === 2 && (status.error !== 0 || status.length !== SHIPPING_REPORT_LENGTH
    || status.schema !== 1 || status.stm32RegVersion < 0x10)) return invalid('出荷成績書の対応版または長さが一致しません。');
  return status;
};

const judge = (value: number): number => value <= 3 ? value : invalid('成績書の判定コードが不正です。');

export const parseShippingReport = (view: DataView): ShippingReport => {
  if (view.byteLength !== SHIPPING_REPORT_LENGTH) return invalid('出荷成績書の長さが一致しません。');
  if (hex(view, 0, 4) !== '55535231' || view.getUint8(4) !== 1 || view.getUint8(5) > 1
    || view.getUint16(6, true) !== SHIPPING_REPORT_LENGTH || view.getUint32(12, true) !== shippingReportCrc32(view)
    || !allZero(view, 54, 56) || !allZero(view, 70, 72) || !allZero(view, 276, 288)) {
    return invalid('出荷成績書の識別子・版・CRC・予約領域が不正です。');
  }
  const valid = view.getUint32(64, true);
  const flags = view.getUint16(56, true);
  const factoryResults = view.getUint16(68, true);
  if ((valid & ~0x7fff) !== 0 || (flags & ~0x3f) !== 0 || (factoryResults & ~0x3f) !== 0) return invalid('未知の出荷成績書フラグです。');
  const policy = view.getUint8(5);
  if (policy === 1 && (view.getUint8(40) !== 4 || view.getUint8(41) !== 66)) return invalid('型式と製品仕様の組合せが不正です。');
  const numeric = (offset: number, present: boolean): number | null => {
    const value = view.getFloat32(offset, true);
    if (!Number.isFinite(value) || (!present && value !== 0)) return invalid('成績書の数値または欠損表現が不正です。');
    return present ? value : null;
  };
  const readTest = (offset: number, present: boolean, wind = true): ShippingReportTest => {
    const reference = numeric(offset, present), measured = numeric(offset + 4, present), tolerance = numeric(offset + 8, present);
    if (tolerance !== null && tolerance < 0) return invalid('検査許容値が不正です。');
    const factoryResult = judge(view.getUint8(offset + 14));
    const specification = judge(view.getUint8(offset + 15));
    if (!present && (factoryResult !== 0 || specification !== 0)) return invalid('欠損値に判定が設定されています。');
    if (present && wind) {
      const comparable = policy === 1 && reference! >= 0 && reference! <= 25;
      const tolerance = comparable ? Math.max(Math.abs(reference!) * .05, .3) : 0;
      const expected = comparable ? (Math.abs(measured! - reference!) <= tolerance ? 1 : 2) : 3;
      if (specification !== expected || tolerance !== 0 && Math.fround(tolerance) !== view.getFloat32(offset + 8, true)
        || !comparable && view.getFloat32(offset + 8, true) !== 0) return invalid('保存された製品仕様判定・許容値が基準風速の式と一致しません。');
    } else if (present && specification !== 3) return invalid('温度・風向検査の仕様判定は対象外である必要があります。');
    return { reference, measured, tolerance, factoryResult };
  };
  const initialTests = Array.from({ length: 3 }, (_, index) => {
    const offset = 72 + index * 16;
    if (view.getUint8(offset + 12) !== index || view.getUint8(offset + 13) !== 0) return invalid('初期検査項目が一致しません。');
    return readTest(offset, (valid & (1 << index)) !== 0, index === 0);
  });
  const points: ShippingReportPoint[] = Array.from({ length: 9 }, (_, index) => {
    const offset = 132 + index * 16;
    const angle = view.getUint16(offset + 12, true);
    if (index === 0 ? angle !== 0xffff : angle !== 0 && angle !== 45) return invalid('風速検査の方向が不正です。');
    return { ...readTest(offset, (valid & (1 << (6 + index))) !== 0), testNumber: index === 0 ? 0 : Math.ceil(index / 2), direction: angle === 0xffff ? null : angle as 0 | 45 };
  });
  for (let index = 1; index < 9; index += 2) if (points[index].direction === points[index + 1].direction) return invalid('同じ検査点の方向が重複しています。');
  let registeredAt: string | null = null;
  if (flags & 2) {
    const year = view.getUint16(34, true), month = view.getUint8(36), day = view.getUint8(37);
    const hour = view.getUint8(38), minute = view.getUint8(39);
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (year < 2000 || year > 9999 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1
      || date.getUTCDate() !== day || hour > 23 || minute > 59) return invalid('出荷登録日時が不正です。');
    registeredAt = `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}（本体保存時刻）`;
  }
  const serial = hex(view, 16, 6), mismatch = view.getUint16(62, true);
  const required = view.getUint16(58, true), passed = view.getUint16(60, true);
  if (((required | passed | mismatch) & ~0x7ff) !== 0) return invalid('製造工程マスクが不正です。');
  // V1 carries redundant factory results. Check the stored decisions, never
  // recompute them from public tolerances or rounded inspection values.
  const acceptance = (flags & 4) !== 0;
  const complete = (flags & 8) !== 0;
  const direction = (flags & 0x10) !== 0;
  const lut = (flags & 0x20) !== 0;
  const orientationPassed = (passed & 0x100) !== 0;
  const initialPass = initialTests.reduce((mask, test, index) =>
    test.factoryResult === 1 ? mask | (1 << index) : mask, 0);
  const directionPassed = initialTests[2].factoryResult === 1;
  const expectedResults = initialPass | (initialPass === 7 ? 8 : 0)
    | (lut && orientationPassed ? 0x10 : 0)
    | (acceptance && complete && directionPassed ? 0x20 : 0);
  // A passed V1 process requires its metric. The reverse is not true:
  // the initial wind judgement uses rounded ppm, the reference step does not.
  const conflictsWithStep = (mask: number, test: ShippingReportTest) =>
    (passed & mask) !== 0 && (test.measured === null || test.factoryResult === 2);
  const allStepsPassed = acceptance && required === 0x7ff && passed === required;
  const recordContradiction = factoryResults !== expectedResults
    || direction !== !!(valid & 4) || (direction && !lut)
    || (orientationPassed && (!directionPassed || !lut))
    || (!acceptance && passed !== 0)
    || complete !== allStepsPassed
    || (required === 0x7ff && (conflictsWithStep(0x200, initialTests[0]) || conflictsWithStep(0x40, initialTests[1])));
  const missing = flags !== 0x3f || valid !== 0x7fff
    || initialTests.some(test => test.factoryResult !== 1 && test.factoryResult !== 2);
  const versionCode = view.getUint32(44, true);
  const version = (versionCode & 0xff000000) === STM32_VERSION_CODE_MARKER
    ? formatStm32VersionCode(versionCode) : String(versionCode);
  return { schemaVersion: 1, policyId: view.getUint8(5), generation: view.getUint32(8, true), crc32: view.getUint32(12, true),
    serialNumber: flags & 1 ? `${serial.slice(0, 6)}-${serial.slice(6)}` : null, cpuId: hex(view, 22, 12), registeredAt,
    productCode: view.getUint8(40), modelCode: view.getUint8(41), destinationCode: view.getUint8(42), hardwareRevision: view.getUint8(43),
    firmware: `${version} / r${view.getUint32(48, true)}`,
    validityFlags: valid, recordFlags: flags, recordStatus: mismatch || recordContradiction ? 2 : missing ? 1 : 0,
    requiredMask: required, passedMask: passed, mismatchMask: mismatch, factoryResults,
    equipmentId: view.getUint8(52) || null, inspectorId: view.getUint8(53) || null, initialTests,
    environment: { temperature: numeric(120, (valid & 8) !== 0), humidity: numeric(124, (valid & 16) !== 0), pressure: numeric(128, (valid & 32) !== 0) }, points };
};
