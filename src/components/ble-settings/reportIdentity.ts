import type { ShippingReport } from '../../types/shippingReport';
import { parseProductSerial } from '../../services/nfc/routing';
import { assessShippingReportPoint, formatShippingNumber, hasShippingReportPublicSpecification,
  SHIPPING_REPORT_ASSESSMENT_LABELS, shippingFactoryResultLabel, shippingReportPointLabel } from '../../services/ble/shippingReportDisplay';

export function compareIdentity(report: ShippingReport, connected?: string | null, route?: string | null) {
  const serial = report.serialNumber;
  const record = parseProductSerial(serial && /^[A-F0-9]{6}-[A-F0-9]{6}$/.test(serial) ? serial.replace('-', '') : null);
  const current = parseProductSerial(connected);
  if (!record || !current) return 'unknown';
  if (current !== record) return 'different';
  if (route && current !== parseProductSerial(route.toUpperCase())) return 'route';
  return 'same';
}

// Explicit allowlist. Never serialize the protocol object or the drawer DOM.
export function reportText(report: ShippingReport) {
  const known = hasShippingReportPublicSpecification(report);
  return [
    'ULSA EVO　本体から読み取った検査記録の控え',
    '正式な証明書ではありません。現在の精度を保証するものではありません。',
    'S/N　' + report.serialNumber, '出荷登録日時　' + (report.registeredAt ?? '未登録'),
    '', '風速検査　基準 / 実測（m/s）',
    ...report.points.map(point => [
      shippingReportPointLabel(point), formatShippingNumber(point.reference) + ' / ' + formatShippingNumber(point.measured),
      '工場判定 ' + shippingFactoryResultLabel(point.factoryResult),
      '公表製品仕様との比較 ' + SHIPPING_REPORT_ASSESSMENT_LABELS[assessShippingReportPoint(point, known)],
    ].join('　')),
    '', '初期検査　基準 / 実測 / 工場判定',
    ...report.initialTests.map((test, index) => [
      ['較正後の平均風速（m/s）', '音仮温度（°C）', '風向誤差RMS（°）'][index],
      formatShippingNumber(test.reference), formatShippingNumber(test.measured), shippingFactoryResultLabel(test.factoryResult),
    ].join(' / ')),
  ].join('\n');
}
