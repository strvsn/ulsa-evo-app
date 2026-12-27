import { memo, useEffect, useRef, useState } from 'react';
import { IonCard, IonCardContent } from '@ionic/react';
import { RadioTower, ScanLine, SmartphoneNfc, Unplug } from 'lucide-react';
import type { BLEConnectionState, BLEDataState } from '../hooks/useBLE';
import type { DisplaySampleListener } from '../hooks/ble/types';
import { recordPerfEvent } from '../utils/renderPerfDiagnostics';
import BLESignalStrength from './BLESignalStrength';
import {
  describeDeviceStatus,
  isSupportedDeviceStatusProtocol,
} from '../services/ble/deviceStatus';
import { formatProductSerialForDisplay } from '../services/nfc/routing';

interface StatusCardProps {
  connectionState: BLEConnectionState;
  dataState: BLEDataState;
  deviceName: string | null;
  /** DIS serial; null/undefined may be transient while independent metadata tasks run. */
  productSerial?: string | null;
  signalRssi?: number;
  signalRssiSupported?: boolean;
  missingFields?: string[];
  linkBadge?: '再接続中' | '接続確認' | '要確認';
  subscribeDisplaySamples?: (listener: DisplaySampleListener) => () => void;
  sensorStatus?: {
    sensorStatus: number;
    statusProtocolVersion?: number;
    statusFlags?: number;
    serviceStatus?: number;
    activeCause?: number;
  } | null;
  nfcRoute?: { routingId: string; message: string; tone: 'progress' | 'attention' | 'error' } | null;
  onClick: () => void;
}

const areStatusCardPropsEqual = (
  previous: StatusCardProps,
  next: StatusCardProps,
): boolean => (
  previous.connectionState === next.connectionState &&
  previous.dataState === next.dataState &&
  previous.deviceName === next.deviceName &&
  previous.productSerial === next.productSerial &&
  Object.is(previous.signalRssi, next.signalRssi) &&
  previous.signalRssiSupported === next.signalRssiSupported &&
  previous.missingFields === next.missingFields &&
  previous.linkBadge === next.linkBadge &&
  previous.subscribeDisplaySamples === next.subscribeDisplaySamples &&
  previous.sensorStatus?.sensorStatus === next.sensorStatus?.sensorStatus &&
  previous.sensorStatus?.statusProtocolVersion === next.sensorStatus?.statusProtocolVersion &&
  previous.sensorStatus?.statusFlags === next.sensorStatus?.statusFlags &&
  previous.sensorStatus?.serviceStatus === next.sensorStatus?.serviceStatus &&
  previous.sensorStatus?.activeCause === next.sensorStatus?.activeCause &&
  previous.nfcRoute?.message === next.nfcRoute?.message &&
  previous.nfcRoute?.routingId === next.nfcRoute?.routingId &&
  previous.nfcRoute?.tone === next.nfcRoute?.tone &&
  previous.onClick === next.onClick
);

/**
 * BLE接続状態を表示するカード
 * クリックでモーダルを開く / BLE接続を開始
 */
const StatusCard = memo<StatusCardProps>(({
  connectionState,
  dataState,
  deviceName,
  productSerial,
  signalRssi,
  signalRssiSupported = true,
  subscribeDisplaySamples, missingFields,
  sensorStatus,
  nfcRoute,
  linkBadge,
  onClick,
}) => {
  recordPerfEvent('StatusCard.render');
  const [observedStandardFields, setObservedStandardFields] = useState(0);
  const observedStandardFieldsRef = useRef(0);
  const [partialDataGraceElapsed, setPartialDataGraceElapsed] = useState(false);
  const [serialReadTimedOut, setSerialReadTimedOut] = useState(false);
  useEffect(() => {
    setSerialReadTimedOut(false);
    if (connectionState !== 'connected') return;
    const timer = window.setTimeout(() => setSerialReadTimedOut(true), 3500);
    return () => window.clearTimeout(timer);
  }, [connectionState, deviceName]);
  useEffect(() => {
    observedStandardFieldsRef.current = 0;
    setObservedStandardFields(0);
    setPartialDataGraceElapsed(false);
    if (connectionState !== 'connected' || dataState !== 'live' || !subscribeDisplaySamples) return;

    const unsubscribe = subscribeDisplaySamples((update) => {
      const received = update.standardFieldReceivedAt;
      const mask = (received.windDirection === undefined ? 0 : 1)
        | (received.windSpeed === undefined ? 0 : 2)
        | (received.temperature === undefined ? 0 : 4);
      const next = observedStandardFieldsRef.current | mask;
      if (next === observedStandardFieldsRef.current) return;
      observedStandardFieldsRef.current = next;
      setObservedStandardFields(next);
    });
    const timer = window.setTimeout(() => setPartialDataGraceElapsed(true), 3000);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [connectionState, dataState, subscribeDisplaySamples]);

  const missingStandardFields = missingFields?.length ? missingFields : partialDataGraceElapsed && observedStandardFields !== 0
    ? [
      ...(observedStandardFields & 1 ? [] : ['風向']),
      ...(observedStandardFields & 2 ? [] : ['風速']),
      ...(observedStandardFields & 4 ? [] : ['温度']),
    ]
    : [];
  const partiallyReceiving = connectionState === 'connected' && dataState === 'live'
    && missingStandardFields.length > 0;
  const deviceStatusMessage = describeDeviceStatus(sensorStatus);
  const lowTemperatureAdvisory =
    sensorStatus?.statusProtocolVersion === 3 &&
    sensorStatus.sensorStatus === 1 &&
    sensorStatus.activeCause === 2;
  const deviceStatusNotReady =
    isSupportedDeviceStatusProtocol(sensorStatus?.statusProtocolVersion) &&
    sensorStatus?.sensorStatus === 0 &&
    ((sensorStatus?.statusFlags ?? 0) & 0x80) === 0 &&
    (sensorStatus?.activeCause ?? 0) === 0;

  const getStatusText = () => {
    if (connectionState === 'connected') {
      if (dataState === 'stale') return 'データ停止';
      if (lowTemperatureAdvisory) return '低温警告';
      if (deviceStatusMessage) return '計測無効';
      if (deviceStatusNotReady) return 'データ待ち';
      if (partiallyReceiving) return '一部データ受信';
      if (linkBadge) return linkBadge;
      if (dataState === 'live') return 'LIVE';
      return 'データ待ち';
    }

    if (linkBadge) return linkBadge;
    switch (connectionState) {
      case 'scanning':
        return 'スキャン中';
      case 'connecting':
        return '接続中...';
      case 'uncertain':
        return '接続状態不明';
      default:
        return '未接続';
    }
  };

  const getStatusClass = () => {
    if (linkBadge) return linkBadge === '再接続中' ? 'connecting' : 'stale';
    if (nfcRoute?.tone === 'error' && connectionState !== 'connected') return 'stale';
    if (connectionState === 'connected') {
      if (lowTemperatureAdvisory || deviceStatusMessage) return 'stale';
      if (deviceStatusNotReady) return 'connecting';
      if (partiallyReceiving) return 'stale';
      if (dataState === 'live') return 'connected';
      if (dataState === 'stale') return 'stale';
      return 'connecting';
    }

    switch (connectionState) {
      case 'scanning':
      case 'connecting':
        return 'connecting';
      case 'uncertain':
        return 'stale';
      default:
        return 'disconnected';
    }
  };

  const getSubtitle = () => {
    if (connectionState === 'connected' && deviceName) {
      if (dataState === 'stale') {
        const lastStatus = deviceStatusMessage ? `（最終状態: ${deviceStatusMessage}）` : '';
        return `${deviceName} からのデータが停止しています${lastStatus}`;
      }
      if (deviceStatusMessage) return `${deviceName}: ${deviceStatusMessage}`;
      if (deviceStatusNotReady) return `${deviceName} のデータを待機中`;
      if (partiallyReceiving) return `${deviceName} ${missingStandardFields.join('・')}を受信できません`;
      if (dataState === 'waiting' || dataState === 'idle') {
        return `${deviceName} のデータを待機中`;
      }
      return `${deviceName} データ受信中`;
    }
    if (connectionState === 'scanning') {
      return 'デバイスを検索中...';
    }
    if (connectionState === 'connecting') {
      return 'デバイスへ接続中...';
    }
    if (connectionState === 'uncertain') {
      return '切断を再試行してください';
    }
    return 'タップして接続';
  };

  const StatusIcon = connectionState === 'connected'
    ? RadioTower
    : nfcRoute
      ? SmartphoneNfc
    : connectionState === 'scanning' || connectionState === 'connecting'
      ? ScanLine
      : Unplug;

  const statusText = nfcRoute?.tone === 'error' && connectionState !== 'connected'
    ? '要確認' : getStatusText();
  const subtitle = nfcRoute && connectionState !== 'connected'
    ? nfcRoute.tone === 'error' ? 'NFC接続を確認してください'
      : connectionState === 'connecting' || connectionState === 'scanning'
        ? 'NFC指定の本体に接続中' : 'NFC指定の本体に未接続'
    : getSubtitle();
  const serialLabel = formatProductSerialForDisplay(productSerial)
    ?? (serialReadTimedOut ? '取得できません' : '読取り中…');
  const visibleSubtitle = connectionState === 'connected'
    ? `SN: ${serialLabel}`
    : nfcRoute ? `指定SN: ${formatProductSerialForDisplay(nfcRoute.routingId) ?? '未確認'}` : subtitle;
  const cardTitle = connectionState === 'connected' && deviceName ? deviceName
    : connectionState === 'disconnected' ? '本体に接続' : 'BLEデバイス';

  return (
    <>
      <span
        className="ulsa-visually-hidden"
        role={nfcRoute?.tone === 'error' ? 'alert' : 'status'}
        aria-live={nfcRoute?.tone === 'error' ? 'assertive' : 'polite'}
        aria-atomic="true"
      >
        {`BLE接続状態: ${statusText}。${nfcRoute ? `NFC指定。${nfcRoute.message}。` : ''}${subtitle}${visibleSubtitle !== subtitle ? `。${visibleSubtitle}` : ''}`}
      </span>
      <IonCard className="status-card" button onClick={onClick}>
        <IonCardContent className="status-content">
          {connectionState === 'connected' ? (
            <BLESignalStrength
              rssi={signalRssi}
              unavailable={!signalRssiSupported}
              className="connection-signal-strength"
            />
          ) : (
            <StatusIcon
              className={`connection-icon ulsa-icon ${getStatusClass()}`}
              size={21}
              strokeWidth={1.8}
              aria-hidden="true"
            />
          )}
          <span className="status-text">
            {nfcRoute && <span className="status-route-label">NFC</span>}
            <span className="status-device-name" title={cardTitle}>{cardTitle}</span>
          </span>
          <div className={`status-badge ${getStatusClass()}`}>{statusText}</div>
          <div className="status-subtitle">
            <span title={visibleSubtitle}>{visibleSubtitle}</span>
          </div>
        </IonCardContent>
      </IonCard>
    </>
  );
}, areStatusCardPropsEqual);

export default StatusCard;
