import type { ShippingReport, ShippingReportPoint } from '../../types/shippingReport';

export type ShippingPointAssessment = 'inside' | 'outside' | 'out-of-range' | 'unavailable';

/** The public 0..25 m/s specification applies only to an identified EVO B. */
export const hasShippingReportPublicSpecification = (report: ShippingReport): boolean =>
  report.productCode === 4 && report.modelCode === 66 && report.policyId === 1;

export const specificationMax = 25;
const absoluteTolerance = 0.3;
const relativeTolerance = 0.05;
export const shippingReportTolerance = (reference: number): number =>
  Math.max(relativeTolerance * Math.abs(reference), absoluteTolerance);

const breakPoint = Number((absoluteTolerance / relativeTolerance).toPrecision(12));
const limits = [0, breakPoint, specificationMax];
const bandHeight = (x: number) => x === breakPoint ? absoluteTolerance : shippingReportTolerance(x);
export const specificationPolygon = [
  ...limits.map(x => [x, bandHeight(x)]),
  ...[...limits].reverse().map(x => [x, -bandHeight(x)]),
];

export const assessShippingReportPoint = (
  point: ShippingReportPoint,
  specificationKnown: boolean,
): ShippingPointAssessment => {
  if (!specificationKnown || point.reference === null || point.measured === null) return 'unavailable';
  if (point.reference < 0 || point.reference > specificationMax) return 'out-of-range';
  return Math.abs(point.measured - point.reference) <= shippingReportTolerance(point.reference)
    ? 'inside' : 'outside';
};

export const SHIPPING_REPORT_ASSESSMENT_LABELS: Record<ShippingPointAssessment, string> = {
  inside: '仕様範囲内', outside: '仕様範囲外',
  'out-of-range': '仕様範囲外・比較対象外', unavailable: '判定不可',
};

export const shippingReportPointLabel = (point: ShippingReportPoint): string =>
  point.testNumber === 0 ? 'ゼロフロー' : `第${point.testNumber}測定風速 / ${point.direction === null ? '--' : point.direction}°`;

export const formatShippingNumber = (value: number | null, digits = 2): string =>
  value === null ? '--' : value.toFixed(digits);

export const shippingFactoryResultLabel = (result: number): string =>
  result === 1 ? '合格' : result === 2 ? '不合格' : '記録なし／未判定';

const destinations = new Map([
  ['J', '日本向け'], ['G', 'グローバル向け'], ['E', 'EU向け'], ['U', '米国向け'], ['C', '中国向け'],
]);

export const shippingDestinationCode = (code: number): string => {
  const letter = String.fromCharCode(code);
  return destinations.has(letter) ? letter : '?';
};

/** Results already checked against the individual records by parseShippingReport. */
export const shippingInspectionDetails = (report: ShippingReport, identityConfirmed: boolean) => {
  const { destinationCode, recordFlags, recordStatus, passedMask, factoryResults, initialTests } = report;
  const destination = destinations.get(shippingDestinationCode(destinationCode));
  const accepted = (recordFlags & 4) !== 0;
  const blocked = recordStatus === 2 ? '判定不可（記録不整合）'
    : !identityConfirmed ? '判定不可（本体未照合）' : null;
  const initialKnown = initialTests.every(test => test.factoryResult === 1 || test.factoryResult === 2);
  const destinationName = destination ?? `不明（コード 0x${destinationCode.toString(16).toUpperCase().padStart(2, '0')}）`;
  return [
    { label: '仕向地', value: !destination || (!blocked && accepted && (passedMask & 4))
      ? destinationName : `${destinationName}（登録未確認）` },
    { label: '風向補正の総合判定', value: blocked ?? (factoryResults & 0x10 ? '合格' : '未確認') },
    { label: '較正の状態', value: blocked ?? (factoryResults & 0x20 ? '完了' : '完了を確認できません') },
    { label: '初期3検査の総合判定', value: blocked ?? (!initialKnown ? '記録不足／未判定'
      : factoryResults & 8 ? '合格' : '不合格') },
  ];
};
