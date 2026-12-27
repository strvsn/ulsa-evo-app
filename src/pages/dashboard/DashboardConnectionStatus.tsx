import { useMemo, useState } from 'react';
import { DiagnosticCopy } from './DiagnosticCopy';
import { labels } from '../../hooks/ble/linkHealth';
import { NativeControlButton } from '../../components/controls';
import '../../components/AppUpdateNotice.css';
import StatusCard from '../../components/StatusCard';
import type { UseBLEReturn } from '../../hooks/useBLE';
import type { NfcRouteNoticeState } from './useDashboardNfc';

export const DashboardConnectionStatus = ({ ble, routeNotice, onStatusClick, onOpenNfcSettings }: {
  ble: UseBLEReturn;
  routeNotice: NfcRouteNoticeState | null;
  onStatusClick: () => void;
  onOpenNfcSettings: () => void;
}) => {
  const status = ble.linkStatus;
  const missing = useMemo(() => status?.missing.map(field => labels[field]), [status?.missing]);
  return (
    <StatusCard
      connectionState={ble.connectionState}
      dataState={ble.dataState}
      missingFields={missing}
      linkBadge={ble.recoveryPending ? '再接続中' : ble.connectionState === 'disconnected' && ble.recoveryNotice
        ? '接続確認' : ble.connectionState === 'connected' && status?.action ? '要確認' : undefined}
      deviceName={ble.connectedDevice?.name || null}
      productSerial={ble.deviceInfo ? ble.deviceInfo.productSerial ?? null : undefined}
      signalRssi={ble.connectedDevice?.rssi}
      signalRssiSupported={ble.platformInfo?.platform === 'ios'}
      subscribeDisplaySamples={ble.platformInfo?.platform === 'web' ? ble.subscribeDisplaySamples : undefined}
      sensorStatus={ble.sensorData}
      nfcRoute={routeNotice}
      onClick={routeNotice ? onOpenNfcSettings : onStatusClick}
    />
  );
};

export const DashboardConnectionDetails = ({ ble, routeNotice }: {
  ble: UseBLEReturn;
  routeNotice: NfcRouteNoticeState | null;
}) => {
  const status = ble.linkStatus;
  const missing = status?.missing.map(field => labels[field]);
  const [dismissed, setDismissed] = useState<import('../../hooks/ble/linkHealth').LinkEvent>();
  const active = ble.connectionState === 'connected';
  const warning = active && missing?.length ? missing.join('・') + 'のデータが届いていません。' : '';
  const event = status?.history[0];
  const result = active && dismissed !== event ? status?.result : '';
  const problem = active ? warning + (status?.action ?? '') : '';
  const message = problem || ble.recoveryNotice || (active ? result : status?.result);
  const needsReconnect = !problem && ble.connectionState === 'disconnected' && ble.recoveryNotice && !ble.recoveryPending;
  const showHistory = status?.history.some(item => item.kind === 'disconnect' || item.kind === 'stale');
  return (
    <>
      {(message || showHistory) && (
        <section className="link-notice" aria-label="通信状況">
          {message && <div className="link-message" role="status">
            <span>{message}{needsReconnect && (routeNotice
              ? '設定の「NFC」で接続先を確認してください。'
              : '上部の「本体に接続」から選び直してください。')}</span>
            {!problem && ble.recoveryNotice && <NativeControlButton className="app-update-notice-action" controlSize="M44" onClick={ble.cancelRecovery}>
              {ble.recoveryPending ? '中止' : '閉じる'}
            </NativeControlButton>}
            {!ble.recoveryNotice && !warning && result && !status?.action &&
              <NativeControlButton className="app-update-notice-action" controlSize="M44" onClick={() => setDismissed(event)}>閉じる</NativeControlButton>}
          </div>}
          {showHistory && <details>
            <summary>通信の詳細</summary>
            <ol>{status?.history.map((item, index) => <li key={index}>
              <time>{new Date(item.at).toLocaleTimeString('ja-JP')}</time> {item.message}
              {item.detail && <small>{item.detail}</small>}
            </li>)}</ol>
            {status && <DiagnosticCopy status={status} connected={ble.connectionState === 'connected'} />}
          </details>}
        </section>
      )}
    </>
  );
};
