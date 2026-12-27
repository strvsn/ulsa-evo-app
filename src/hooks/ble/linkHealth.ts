import type { SensorNotificationEvent, StandardSensorField } from '../../services/ble';
import type { SensorFieldReceivedAt } from './types';
import { SENSOR_DATA_STALE_MS } from './constants';

export const fields: StandardSensorField[] = ['windSpeed', 'windDirection', 'temperature'];
const optionalMeasurements = ['soundSpeed', 'headingSpeed'] as const;
export const labels = { windSpeed: '風速', windDirection: '風向', temperature: '温度' };
export function readLink(data: DataView | null) {
  if (!data || data.byteLength !== 20 || data.getUint8(0) !== 1) return null;
  const boot = data.getUint32(2, true);
  const token = data.getUint32(6, true);
  if (!boot || !token) return null;
  return {
    boot, token, reset: data.getUint8(1), previous: data.getUint32(10, true),
    reason: data.getUint16(14, true), interval: data.getUint16(16, true) * 1.25,
    timeout: data.getUint16(18, true) * 10,
  };
}
type Link = ReturnType<typeof readLink>;

export function explainLoss(before: Link, after: Link) {
  if (!before || !after) return '本体の切断情報を取得できませんでした。';
  if (before.boot !== after.boot) {
    if (after.reset === 9) return '電圧低下による本体の再起動を検出しました。給電を確認してください。';
    if ([5, 6, 7].includes(after.reset)) return '本体の処理停止を監視する機能が再起動を行いました。';
    if (after.reset === 4) return '本体内部のエラーによる再起動を検出しました。';
    return '本体の再起動を検出しました。';
  }
  if (before.token !== after.previous) return '今回の接続に対応する切断情報がありません。';
  if (after.reason === 0x208) return '通信がタイムアウトしました。本体との距離や遮蔽物を確認してください。';
  if (after.reason === 0x213) return '本体が接続先からの切断を検出しました。';
  if (after.reason === 0x216) return '本体側で接続が終了しました。';
  return '切断の原因を特定できませんでした。';
}

export type LinkEvent = { kind: 'info' | 'disconnect' | 'stale'; at: number; message: string; detail: string };
export interface LinkStatus {
  missing: StandardSensorField[];
  action: string;
  result: string;
  history: LinkEvent[];
}

// Only anonymous events are retained, scoped to this app instance.
export class LinkHealth {
  fields: SensorFieldReceivedAt = {};
  private optionalAt: Partial<Record<typeof optionalMeasurements[number], number>> = {};
  since = 0;
  baseline: Link = null;
  device: string | null = null;
  lost = false;
  resumeFailed = false;
  status: LinkStatus = { missing: [], action: '', result: '', history: [] };
  listener?: (status: LinkStatus) => void;

  update(next: Partial<LinkStatus>) {
    this.status = { ...this.status, ...next };
    this.listener?.(this.status);
  }

  record(message: string, detail = '', kind: LinkEvent['kind'] = 'info') {
    this.update({ history: [{ kind, at: Date.now(), message, detail }, ...this.status.history].slice(0, 20) });
  }

  begin() {
    this.resumeFailed = false;
    this.fields = {};
    this.optionalAt = {};
    this.since = Date.now();
    this.update({ missing: [], action: '', result: '' });
  }

  disconnected(unexpected: boolean, nativeCode?: string) {
    if (!unexpected && !this.device) return;
    this.lost = unexpected;
    const detail = fields.map(f => labels[f] + ' ' + (this.fields[f] ?
      Math.max(0, Date.now() - this.fields[f]!) + 'ms前' : '未受信')).join(' / ');
    const code = nativeCode && /^-?\d{1,9}$/.test(nativeCode) ? ' / OS ' + nativeCode : '';
    this.record(unexpected ? '接続が切れました' : '接続を終了しました', detail + code, unexpected ? 'disconnect' : 'info');
    this.update({ missing: [], action: '', result: unexpected ? '接続が切れました。' : '' });
  }

  connected(id: string, read: () => Promise<DataView | null>, current: () => boolean) {
    const compare = this.device === id && this.lost;
    const previous = compare ? this.baseline : null;
    this.lost = false;
    this.baseline = null;
    if (this.device !== id) this.update({ history: [], result: '' });
    this.device = id;
    this.record(compare ? '再接続しました' : '接続しました');
    if (compare) this.update({ result: '再接続しました。前回の切断情報を確認しています。' });
    void read().catch(() => null).then(raw => {
      if (!current()) return;
      const next = readLink(raw);
      this.baseline = next;
      if (!compare) return;
      const result = explainLoss(previous, next);
      const match = next && previous && previous.boot === next.boot && previous.token === next.previous;
      const detail = match ? `GAP 0x${next.reason.toString(16)} / 間隔 ${next.interval}ms / 監視 ${next.timeout}ms`
        : next && previous && previous.boot !== next.boot ? 'Reset ' + next.reset : '';
      this.update({ result });
      this.record(result, detail);
    });
  }

  // Only a notification for the field itself refreshes it. Optional measurements
  // expire locally and must never trigger the standard-field repair watchdog.
  currentSample({ changedField, latestSnapshot, receivedAt }: SensorNotificationEvent) {
    const sample = { ...latestSnapshot, timestamp: receivedAt };
    for (const field of this.stale(receivedAt)) sample[field] = Number.NaN;
    for (const field of optionalMeasurements) {
      if (changedField === field) this.optionalAt[field] = receivedAt;
      const at = this.optionalAt[field];
      if (at === undefined || receivedAt < at || receivedAt - at > SENSOR_DATA_STALE_MS) {
        sample[field] = Number.NaN;
        this.optionalAt[field] = undefined;
      }
    }
    return sample;
  }

  get telemetryReceivedAt() {
    return { temperature: this.fields.temperature, ...this.optionalAt };
  }

  stale(now: number) {
    return fields.filter(f => now - (this.fields[f] ?? this.since) > SENSOR_DATA_STALE_MS);
  }

  receive(field: StandardSensorField, at: number) {
    this.fields[field] = at;
    if (!this.status.missing.includes(field)) return;
    const missing = this.status.missing.filter(f => f !== field);
    this.update({ missing, action: '' });
    this.record(labels[field] + 'の受信が戻りました');
  }
}
