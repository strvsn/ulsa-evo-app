import type { ShippingReport } from '../../types/shippingReport';
import {
  parseShippingReport, parseShippingReportControl, ShippingReportError,
  SHIPPING_REPORT_GATT_TIMEOUT_MS, SHIPPING_REPORT_TIMEOUT_MS,
  type ShippingReportControl,
} from './shippingReportProtocol';

export interface ShippingReportTransport {
  readControl: () => Promise<DataView>;
  load: () => Promise<void>;
  readData: () => Promise<DataView>;
  isCurrent: () => boolean;
}

/** Timeouts do not disconnect BLE or stop normal measurement notifications. */
export const shippingReportOperation = async <T>(operation: () => Promise<T>, timeoutMs = SHIPPING_REPORT_GATT_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ShippingReportError('communication', '出荷成績書の通信が時間切れになりました。')), Math.max(1, timeoutMs));
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
};

const throwControlError = (status: ShippingReportControl) => {
  if (status.state === 4) throw new ShippingReportError('stale', '本体の状態が変わりました。すべての接続端末を切断してから再接続してください。');
  if (status.error === 1) throw new ShippingReportError('unsupported', 'STM32ファームウェアが出荷成績書APIに対応していません。');
  if (status.error === 2) throw new ShippingReportError('incomplete', '本体の出荷記録が利用できません。');
  if (status.error === 5) throw new ShippingReportError('inconsistent', '本体の出荷記録の整合性を確認できません。');
  throw new ShippingReportError('communication', `出荷成績書の取得に失敗しました（状態 ${status.state} / エラー ${status.error}）。`);
};

export const readShippingReport = async (transport: ShippingReportTransport, deadline = Date.now() + SHIPPING_REPORT_TIMEOUT_MS): Promise<ShippingReport> => {
  const check = () => {
    if (!transport.isCurrent()) throw new ShippingReportError('communication', '接続が変わったため出荷成績書の取得を中止しました。');
    if (Date.now() >= deadline) throw new ShippingReportError('communication', '出荷成績書の取得が時間切れになりました。');
  };
  const operation = async <T>(task: () => Promise<T>): Promise<T> => {
    check();
    const result = await shippingReportOperation(task, Math.min(SHIPPING_REPORT_GATT_TIMEOUT_MS, deadline - Date.now()));
    check();
    return result;
  };
  await operation(transport.load);
  let ready: ShippingReportControl;
  while (true) {
    const status = parseShippingReportControl(await operation(transport.readControl));
    if (status.state === 2) { ready = status; break; }
    if (status.state === 3 || status.state === 4) throwControlError(status);
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, Math.min(150, deadline - Date.now()))));
    check();
  }
  const report = parseShippingReport(await operation(transport.readData));
  if (report.crc32 !== ready.crc32) throw new ShippingReportError('inconsistent', '成績書と状態データのCRCが一致しません。');
  const final = parseShippingReportControl(await operation(transport.readControl));
  if (final.state === 4) throwControlError(final);
  if (final.state !== 2 || final.epoch !== ready.epoch || final.length !== ready.length || final.crc32 !== ready.crc32) {
    throw new ShippingReportError('inconsistent', '読取り中に成績書が変更されました。再接続してください。');
  }
  return report;
};
