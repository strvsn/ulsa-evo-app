import { RadioTower, Cable, ChevronDown, Unplug } from 'lucide-react';
import { NativeControlButton } from '../../components/controls';
import { describeDeviceStatus } from '../../services/ble/deviceStatus';
import { formatProductSerialForDisplay } from '../../services/nfc/routing';
import type { UsbConnection } from '../../hooks/useUsb';
import './usb-connection.css';

export function UsbConnectionCard({ usb, onBle, onDisconnect }: {
  usb: UsbConnection;
  onBle: () => void;
  onDisconnect: () => void;
}) {
  const { sample, identity, stats } = usb;
  const warning = sample && (describeDeviceStatus(sample.data) ||
    (!sample.data.sensorStatus ? '計測値無効' : ''));
  const trouble = usb.phase === 'stale' ? '受信停止' : warning;
  const rate = sample?.hz ? sample.hz + ' Hz' : 'USB';
  const status = !sample ? usb.phase === 'opening' ? '接続中' : '計測待ち'
    : trouble || rate;
  const serial = formatProductSerialForDisplay(identity?.serial) ?? undefined;
  return (
    <section className="status-card usb-connection" aria-label="本体との接続">
      {!usb.active ? <>
        <div className="usb-connection-row">
          <strong>本体に接続</strong>
          <NativeControlButton controlSize="M44" onClick={onBle} aria-label="BLEで本体に接続">
            <RadioTower className="ulsa-icon" size={18} aria-hidden="true" />BLE
          </NativeControlButton>
          <NativeControlButton controlSize="M44" onClick={usb.connect} aria-label="USBで本体に接続">
            <Cable className="ulsa-icon" size={18} aria-hidden="true" />USB
          </NativeControlButton>
        </div>
        {usb.message && <p className="usb-message" role="status">{usb.message}</p>}
      </> : <>
        <div className="usb-connection-row">
          <Cable className="ulsa-icon" size={21} aria-hidden="true" />
          <div className="usb-name">
            <strong>{sample ? 'ULSA EVO #' + sample.node : 'USB接続'}</strong>
            <span>{serial ? 'USB · ' + serial : 'USB · 計測のみ'}</span>
          </div>
          <span role="status" className={'status-badge ' + (trouble ? 'stale' : sample ? 'connected' : 'disconnected')}>{status}</span>
          <NativeControlButton controlSize="M44" tone="danger" onClick={onDisconnect}>
            <Unplug className="ulsa-icon" size={17} aria-hidden="true" />{usb.connected ? '切断' : '中止'}
          </NativeControlButton>
        </div>
        {sample && stats && (
          <details className="usb-details">
            <summary>
              通信の詳細
              <span>{stats.missing > 0 && '欠番 ' + stats.missing}
                {stats.damaged > 0 && ' 破損 ' + stats.damaged}</span>
              <ChevronDown className="ulsa-icon" size={15} aria-hidden="true" />
            </summary>
            <dl>
              <dt>計測時刻</dt><dd>{{ F: '本体の計測時刻', S: '連番から推定', I: '本体の読取時刻', U: '本体のUART受信時刻' }[sample.source]}</dd>
              <dt>出力レート</dt><dd>{sample.hz ? rate : '不明'}</dd>
              <dt>受信 / 無効</dt><dd>{stats.accepted} / {stats.invalid}</dd>
              <dt>欠番 / 本体の送信見送り（累計）</dt><dd>{stats.missing} / {sample.dropped}</dd>
              <dt>破損 / 重複・順序異常</dt><dd>{stats.damaged} / {stats.outOfOrder}</dd>
              {identity && <>
                <dt>ESP32</dt><dd>{identity.espVersion} r{identity.espRevision} ({identity.profile})</dd>
                <dt>STM32</dt><dd>{identity.stmRevision ? 'r' + identity.stmRevision : '未取得'}</dd>
                <dt>平均回数</dt><dd>{identity.average || '未取得'}</dd>
              </>}
            </dl>
            <p>USBでは計測値を表示し、アプリに記録できます。本体の設定やカードの操作にはデモファームウェアとBLE接続が必要です。</p>
          </details>
        )}
      </>}
    </section>
  );
}
