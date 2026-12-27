import { useEffect, useState } from 'react';
import type { UseBLEReturn } from '../../hooks/useBLE';

export function cardRecordingState(ble: UseBLEReturn) {
  const cardAvailable = ble.cardLogDetailStatus?.cardAvailable
    ?? ble.cardLogControlStatus?.cardAvailable
    ?? (ble.cardStatus ? ble.cardStatus.cardState === 3 || ble.cardStatus.cardState === 4 : false);
  const detail = ble.cardLogDetailStatus;
  // A suspended session still needs a STOP action. Its destination shows the reason.
  const suspended = detail?.recordingRequested === true && (detail.inputPaused || detail.recovering);
  const cardLoggingActive = suspended || (detail?.loggingEnabled
    ?? ble.cardLogControlStatus?.loggingEnabled
    ?? (ble.cardStatus ? ble.cardStatus.cardState === 4 : false));
  const cardStopReasonCode = detail?.stopReasonCode
    ?? ble.cardLogControlStatus?.stopReasonCode;
  const cardLogErrorActive = [2, 3, 4, 6, 7].includes(cardStopReasonCode ?? -1);
  const cardStartOutsideI2c = ble.deviceModeStatus?.mode === 'command' ||
    ble.deviceModeStatus?.mode === 'uartBridge';
  const cardProcessing = !cardLoggingActive && detail?.quiescent === false;
  const cardActivityNotice = detail?.recovering ? '復旧中'
    : detail?.inputPaused ? '計測待機'
    : cardProcessing && !cardLogErrorActive ? '処理中'
    : !cardLoggingActive && cardStartOutsideI2c ? 'I2C計測へ戻す' : undefined;
  const cardState = detail?.cardState ?? ble.cardLogControlStatus?.cardState ?? ble.cardStatus?.cardState;
  const cardHint = ble.connectionState !== 'connected' || cardLoggingActive || cardLogErrorActive || cardActivityNotice
    ? undefined
    : ble.cardLogControlBusy ? '処理中'
    : cardState === 2 ? 'カード異常'
    : !cardAvailable && (cardState === 1 || cardStopReasonCode === 1) ? 'カードなし'
    : ble.cardLogControlSupported === false ? '非対応'
    : !cardAvailable || !ble.cardLogControlSupported ? '確認中' : undefined;
  const cardLogButtonDisabled =
    ble.connectionState !== 'connected' ||
    ble.cardLogControlBusy || cardProcessing ||
    ble.cardLogControlSupported !== true ||
    (!cardLoggingActive && (cardStartOutsideI2c || (!cardAvailable && !cardLogErrorActive)));
  const cardLogButtonTitle = ble.connectionState !== 'connected'
    ? 'BLE接続後にカードログを操作できます'
    : ble.cardLogControlBusy || cardProcessing
      ? 'カードログ操作中'
      : ble.cardLogControlSupported === false
        ? 'このESP32 firmwareはカードログ制御に対応していません'
        : ble.cardLogControlSupported !== true
          ? 'カードログ制御状態を取得中'
          : cardLoggingActive
            ? 'カードログ記録を停止'
            : cardStartOutsideI2c
              ? 'カードログを開始するには本体をI2C計測モードに戻してください'
            : cardLogErrorActive
              ? 'カードログ記録を再試行'
            : !cardAvailable
              ? cardHint === 'カード異常' ? 'カード異常' : cardHint === 'カードなし' ? 'カードが検出されていません' : 'カード状態を確認中'
              : 'カードログ記録を開始';

  return {
    cardHint, cardLoggingActive, cardAvailable, cardLogErrorActive, cardActivityNotice,
    cardStopReasonCode, cardLogButtonDisabled, cardLogButtonTitle,
  };
}

export function useCardRecordingState(ble: UseBLEReturn) {
  const bleConnectionState = ble.connectionState;
  const [hasConnected, setHasConnected] = useState(false);
  useEffect(() => {
    if (bleConnectionState === 'connected') setHasConnected(true);
  }, [bleConnectionState]);
  const card = cardRecordingState(ble);
  const [cardKnownStopped, setCardKnownStopped] = useState(false);
  const detail = ble.cardLogDetailStatus;
  const stopped = !card.cardLoggingActive && !detail?.recordingRequested && !detail?.recovering &&
    detail?.quiescent !== false && (detail?.loggingEnabled === false ||
      ble.cardLogControlStatus?.loggingEnabled === false || ble.cardStatus?.cardState === 3);
  useEffect(() => {
    // Preserve the last connected observation when BLE clears its status on disconnect.
    if (bleConnectionState === 'connected') setCardKnownStopped(stopped);
  }, [bleConnectionState, stopped]);
  return { card, hasConnected, cardKnownStopped };
}
