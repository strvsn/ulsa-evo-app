import pkg from '../../../package.json';
import { fields, labels, type LinkStatus } from '../../hooks/ble/linkHealth';

export function diagnosis(status: LinkStatus, connected: boolean) {
  const events = status.history.slice(0, 20);
  const ref = events[0]?.at ?? 0;
  const missing = fields.filter(field => status.missing.includes(field)).map(field => labels[field]);
  return ['ULSA EVO ' + pkg.version, connected ? '接続中' : '未接続',
    ...(missing.length ? ['未受信 ' + missing.join('・')] : []),
    ...events.map(event => {
      const gap = /^GAP (0x[\da-f]{1,4}) \/ 間隔 [\d.]+ms \/ 監視 \d+ms$/i.exec(event.detail);
      const os = event.kind === 'disconnect' && / \/ OS (-?\d{1,9})$/.exec(event.detail);
      const recovered = fields.find(field => event.message === labels[field] + 'の受信が戻りました');
      const type = event.kind === 'disconnect' ? '切断' : event.kind === 'stale' ? '受信停止'
        : recovered ? labels[recovered] + '受信再開'
        : event.message === '再接続しました' ? '再接続成功'
        : event.message === '接続しました' ? '接続成功'
        : event.message === '接続を終了しました' ? '接続終了'
        : gap ? '切断情報' : '通信情報（詳細不明）';
      const age = Math.max(0, Math.round((ref - event.at) / 1000));
      return [age + '秒前', type, gap && 'GAP ' + gap[1], os && 'OS ' + os[1]].filter(Boolean).join(' ');
    })].join('\n');
}
