import { useCallback, useEffect, useRef, useState } from 'react';
import type { UseBLEReturn } from '../../hooks/useBLE';
import { isNativeIosDevice } from '../../services/nativeRuntime';
import { clearNfcRoutingIntent, publishNfcRoutingIntent, subscribeNfcRoutingIntent } from '../../services/nfc/intent';
import { inspectNfcTag, isNfcReaderAvailable, readNfcUrl, writeNfcUrl, type NfcTagInspection } from '../../services/nfc/nfcReader';
import { formatProductSerialForDisplay, nfcOpenUrlForRoutingId, parseProductSerial, routingIdFromOpenUrl, routingIdFromSerial } from '../../services/nfc/routing';

type BleNfc = Pick<UseBLEReturn,
  'connectionState' | 'connectionSession' | 'connectedDevice' | 'deviceInfo' | 'error' | 'isSupported' | 'platformInfo' |
  'disconnect' | 'clearError' | 'connectToRoutingId' | 'cancelNfcRouting'>;

function tagError(error: unknown, fallback: string) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'NFC_USER_CANCELLED') return null;
  return error instanceof Error ? error.message : fallback;
}

type PreparedWrite = { serial: string; routingId: string; inspection: NfcTagInspection };

export type NfcRouteNoticeState = {
  routingId: string;
  message: string;
  tone: 'progress' | 'attention' | 'error';
};

const describeExistingTag = ({ currentUrl, recordCount }: NfcTagInspection): string => {
  if (recordCount === 0) return '空のタグ（NDEFレコード0件）';
  if (currentUrl) return `現在のURL: ${currentUrl}\nNDEFレコード: ${recordCount}件`;
  return `現在の内容: URL以外または複数のNDEFレコード（${recordCount}件）`;
};

/** Native NFC intent may start one directed scan; tag replacement always needs review. */
export const useDashboardNfc = (ble: BleNfc, stopBleModalScan: () => void, recording = false, usbActive = false) => {
  const [nfcRoutingId, setNfcRoutingId] = useState<string | null>(null);
  const [deviceRouteResult, setDeviceRouteResult] = useState<{ serial: string; id: string | null } | null>(null);
  const [autoIntent, setAutoIntent] = useState<{ id: string; sequence: number } | null>(null);
  const activeRoutingIdRef = useRef<string | null>(null);
  const pendingCancellationRef = useRef<Promise<void> | null>(null);
  const nextIntentSequence = useRef(0);
  const attemptedIntentSequence = useRef(0);
  const [nfcBusy, setNfcBusy] = useState(false);
  const [feedback, setNfcMessage] = useState<string | { session: number; routingId: string } | null>(null);
  const [preview, setPreview] = useState<NfcTagInspection | null>(null);
  const [preparedWrite, setPreparedWrite] = useState<PreparedWrite | null>(null);
  const inspectionGeneration = useRef(0);
  const busyGeneration = useRef(0);
  const serial = parseProductSerial(ble.deviceInfo?.productSerial);
  const deviceRoutingId = serial && deviceRouteResult?.serial === serial ? deviceRouteResult.id : null;
  const { connectToRoutingId, cancelNfcRouting, disconnect, connectionSession } = ble;
  // A tag verifies only the current link. A manual selection or reconnect starts a new session.
  const nfcMessage = feedback === null || typeof feedback === 'string' ? feedback
    : ble.connectionState === 'connected' && feedback.session === connectionSession && feedback.routingId === deviceRoutingId
      ? 'このNFCタグの本体には接続済みです' : null;
  // Never dismiss a failed disconnect or a BLE availability warning when changing tags.
  const clearRouteError = ble.connectionState === 'disconnected' && ble.isSupported && ble.error ? ble.clearError : undefined;
  const cancelCurrentRouting = useCallback((): Promise<void> => {
    if (pendingCancellationRef.current) return pendingCancellationRef.current;
    const cancellation = cancelNfcRouting();
    pendingCancellationRef.current = cancellation;
    void cancellation.finally(() => {
      if (pendingCancellationRef.current === cancellation) pendingCancellationRef.current = null;
    }).catch(() => undefined);
    return cancellation;
  }, [cancelNfcRouting]);
  const advertisedRoutingId = ble.connectedDevice?.routingId;
  const nfcWriteReady = ble.connectionState === 'connected' && serial !== null &&
    deviceRoutingId !== null &&
    (advertisedRoutingId === undefined || advertisedRoutingId === deviceRoutingId);

  useEffect(() => {
    let active = true;
    if (serial) {
      void routingIdFromSerial(serial).then((id) => {
        if (active) setDeviceRouteResult({ serial, id });
      });
    }
    return () => { active = false; };
  }, [serial]);

  useEffect(() => subscribeNfcRoutingIntent((id) => {
    if (usbActive) { clearNfcRoutingIntent(id); return; }
    // Stop the dialog's continuous scan synchronously before a directed NFC
    // route can begin. The BLE owner then awaits native scan shutdown.
    stopBleModalScan();
    inspectionGeneration.current += 1;
    setPreview(null);
    setPreparedWrite(null);
    const replacingTarget = activeRoutingIdRef.current !== null && activeRoutingIdRef.current !== id;
    if (replacingTarget) clearRouteError?.();
    const sequence = ++nextIntentSequence.current;
    activeRoutingIdRef.current = id;
    setNfcRoutingId(id);
    setNfcMessage(replacingTarget || pendingCancellationRef.current
      ? '前の本体への接続を中断しています' : null);
    if (replacingTarget || pendingCancellationRef.current) {
      setAutoIntent(null);
      void cancelCurrentRouting().then(() => {
        if (activeRoutingIdRef.current === id && nextIntentSequence.current === sequence) {
          setNfcMessage(null);
          setAutoIntent({ id, sequence });
        }
      }).catch(() => {
        if (activeRoutingIdRef.current === id && nextIntentSequence.current === sequence) {
          setNfcMessage('前のNFC接続を中断できませんでした。BLEの状態を確認してから再試行してください');
        }
      });
    } else {
      setAutoIntent({ id, sequence });
    }
    clearNfcRoutingIntent(id);
  }), [cancelCurrentRouting, clearRouteError, stopBleModalScan, usbActive]);

  useEffect(() => {
    if (!autoIntent || attemptedIntentSequence.current === autoIntent.sequence) return;
    if (!ble.platformInfo) return; // A cold Universal Link can arrive before BLE init.
    if (!isNativeIosDevice() || ble.platformInfo.adapterType !== 'Capacitor') {
      setAutoIntent(null); // Web chooser still requires a fresh, explicit click.
      return;
    }
    if (ble.connectionState !== 'disconnected') {
      if (ble.connectionState === 'connected') {
        if (serial && deviceRoutingId === null) return; // Wait for the current DIS serial's route.
        setAutoIntent(null);
        // A different unit still requires explicit switch confirmation.
      }
      return;
    }
    if (recording) {
      setAutoIntent(null);
      setNfcMessage('記録中です。接続先を確認し、手動で選択してください。');
      return;
    }
    if (!ble.isSupported) return; // Wait until the native adapter has initialized.
    attemptedIntentSequence.current = autoIntent.sequence;
    setAutoIntent(null);
    setNfcMessage('NFCで指定された本体を探しています');
    void connectToRoutingId(autoIntent.id).then(() => {
      // A chooser cancellation can finish without an adapter error. Do not
      // leave the Dashboard saying that a completed search is still running.
      if (activeRoutingIdRef.current === autoIntent.id &&
          nextIntentSequence.current === autoIntent.sequence) setNfcMessage(null);
    }).catch((error) => {
      if (activeRoutingIdRef.current === autoIntent.id &&
          nextIntentSequence.current === autoIntent.sequence) {
        setNfcMessage(error instanceof Error ? error.message : 'NFC接続に失敗しました');
      }
    });
  }, [autoIntent, ble.connectionState, ble.isSupported, ble.platformInfo, connectToRoutingId,
    deviceRoutingId, serial, recording]);

  useEffect(() => {
    if (ble.connectionState !== 'connected' || !nfcRoutingId || deviceRoutingId !== nfcRoutingId) return;
    setAutoIntent(null);
    activeRoutingIdRef.current = null;
    setNfcRoutingId(null); // A successful connection must not leave a stale manual-connect card.
    setNfcMessage({ session: connectionSession, routingId: nfcRoutingId });
  }, [ble.connectionState, connectionSession, deviceRoutingId, nfcRoutingId]);

  useEffect(() => {
    inspectionGeneration.current += 1;
    setPreparedWrite(null);
  }, [deviceRoutingId, nfcWriteReady, serial]);

  const onDismissNfc = useCallback(() => {
    clearRouteError?.();
    setAutoIntent(null);
    activeRoutingIdRef.current = null;
    setNfcRoutingId(null);
    setNfcMessage(null);
    void cancelCurrentRouting().catch(() => undefined); // BLE hook retains the stop/disconnect error.
  }, [cancelCurrentRouting, clearRouteError]);

  const onReadNfc = useCallback(() => {
    if (nfcBusy) return;
    const generation = ++inspectionGeneration.current;
    const busyToken = ++busyGeneration.current;
    setPreview(null);
    setPreparedWrite(null);
    setNfcBusy(true);
    setNfcMessage('NFCタグを近づけてください');
    void readNfcUrl().then((url) => {
      if (generation !== inspectionGeneration.current) return;
      const id = routingIdFromOpenUrl(url);
      if (!id) {
        // An explicit read of a launch-only tag must not leave a previous target actionable.
        if (activeRoutingIdRef.current) onDismissNfc();
        throw new Error('このタグには個体指定の接続URLがありません。通常のBLE接続をご利用ください');
      }
      setNfcBusy(false);
      publishNfcRoutingIntent(id);
    }).catch((error) => {
      if (generation === inspectionGeneration.current) {
        setNfcMessage(tagError(error, 'NFCタグを読み取れませんでした'));
      }
    }).finally(() => {
      if (busyToken === busyGeneration.current) setNfcBusy(false);
    });
  }, [nfcBusy, onDismissNfc]);

  const onInspectNfc = useCallback(() => {
    if (nfcBusy) return;
    const generation = ++inspectionGeneration.current;
    const busyToken = ++busyGeneration.current;
    setPreview(null);
    setPreparedWrite(null);
    setNfcBusy(true);
    setNfcMessage('確認するNFCタグを近づけてください');
    void inspectNfcTag().then((inspection) => {
      if (generation !== inspectionGeneration.current) return;
      setPreview(inspection);
      setNfcMessage('タグの内容を確認しました。接続先は変更していません');
    }).catch((error) => {
      if (generation === inspectionGeneration.current) {
        setNfcMessage(tagError(error, 'NFCタグを確認できませんでした'));
      }
    }).finally(() => {
      if (busyToken === busyGeneration.current) setNfcBusy(false);
    });
  }, [nfcBusy]);

  const onConnectNfc = useCallback(() => {
    if (!nfcRoutingId) return;
    if (ble.connectionState === 'connected' && deviceRoutingId === nfcRoutingId) {
      setNfcMessage({ session: connectionSession, routingId: nfcRoutingId });
      return;
    }
    if (ble.connectionState === 'connected' && ble.platformInfo?.adapterType !== 'Capacitor') {
      // Keep the target until a second, explicit gesture opens the browser chooser.
      if (ble.platformInfo?.adapterType === 'WebBluetooth' && window.confirm(
        (recording ? '切断中はアプリに記録できません。別の本体に接続すると今の記録が終了します。' : '') +
        '現在の本体を切断しますか？切断後に「指定された本体に接続する」で本体を選んでください。'
      )) void disconnect();
      return;
    }
    const switchConfirmed = ble.connectionState === 'connected';
    if ((switchConfirmed || recording) && !window.confirm((recording ? '別の本体に切り替えると今のアプリ記録が終了します。' : '') +
      'NFCで指定された本体へ切り替えます。続けますか？')) return;
    setNfcMessage(null);
    void connectToRoutingId(nfcRoutingId, switchConfirmed);
  }, [ble.connectionState, ble.platformInfo?.adapterType, connectToRoutingId, connectionSession, disconnect, deviceRoutingId, nfcRoutingId, recording]);

  const onWriteNfc = useCallback(() => {
    if (!nfcWriteReady || !deviceRoutingId || !serial || nfcBusy) return;
    const generation = ++inspectionGeneration.current;
    const busyToken = ++busyGeneration.current;
    setPreview(null);
    setPreparedWrite(null);
    setNfcBusy(true);
    setNfcMessage('確認するNFCタグを近づけてください');
    void inspectNfcTag().then((inspection) => {
      if (generation !== inspectionGeneration.current) return;
      setPreparedWrite({ serial, routingId: deviceRoutingId, inspection });
      if (inspection.writeSupported === false) {
        setNfcMessage('この種類のタグは個体確認付き書込みに対応していません');
        return;
      }
      if (inspection.writable === false) {
        setNfcMessage('このタグは書込み不可です。別のタグを使用してください');
        return;
      }
      setNfcMessage('既存内容を確認しました。表示内容を確認してから上書きしてください');
    }).catch((error) => {
      if (generation === inspectionGeneration.current) {
        setNfcMessage(tagError(error, 'NFCタグを確認できませんでした'));
      }
    }).finally(() => {
      if (busyToken === busyGeneration.current) setNfcBusy(false);
    });
  }, [deviceRoutingId, nfcBusy, nfcWriteReady, serial]);

  const onConfirmWriteNfc = useCallback(() => {
    if (!preparedWrite || !nfcWriteReady || nfcBusy ||
        preparedWrite.serial !== serial || preparedWrite.routingId !== deviceRoutingId ||
        preparedWrite.inspection.writable === false || preparedWrite.inspection.writeSupported === false) return;
    const { inspection } = preparedWrite;
    const existing = describeExistingTag(inspection);
    const capacity = inspection.capacityBytes === null ? '取得できません' : `${inspection.capacityBytes}バイト`;
    const writeStatus = inspection.writable === null ? '取得できません' : inspection.writable ? '書込み可能' : '書込み不可';
    const platformNote = inspection.snapshotToken
      ? '確認時と同じタグを近づけてください。タグの個体または内容が変わっていた場合は書込みを中止します。'
      : 'Web NFCではタグの同一性・書込み可否・容量を事前保証できません。同じタグを近づけてください。';
    const url = nfcOpenUrlForRoutingId(preparedWrite.routingId);
    if (!window.confirm(`このタグの既存内容を上書きします。\n${existing}\n新しいURL: ${url}\n書込み可否: ${writeStatus}\n容量: ${capacity}\nSN: ${formatProductSerialForDisplay(serial) ?? serial}\n本体または外箱に記載されたSNと一致することを確認してください。\n${platformNote}\n続けますか？`)) return;
    setPreparedWrite(null);
    const generation = ++inspectionGeneration.current;
    const busyToken = ++busyGeneration.current;
    setNfcBusy(true);
    setNfcMessage('同じタグを近づけてください。書込み中は離さないでください');
    // Web NFC write must start in this click's activation chain, before any await.
    void writeNfcUrl(url, inspection).then(({ verified }) => {
      if (generation === inspectionGeneration.current) {
        setNfcMessage(verified
          ? 'この本体の接続先をタグに書き込み、読戻しを確認しました。タグにiPhoneを近づけ、通知をタップして接続を確認してください'
          : 'タグへの書込みが完了しました。もう一度タグを読み、URLを確認してください');
      }
    }).catch((error) => {
      if (generation === inspectionGeneration.current) {
        setNfcMessage(tagError(error, 'NFCタグを書き込めませんでした'));
      }
    }).finally(() => {
      if (busyToken === busyGeneration.current) setNfcBusy(false);
    });
  }, [deviceRoutingId, nfcBusy, nfcWriteReady, preparedWrite, serial]);

  const eligibilityMessage = ble.connectionState === 'connected'
    ? !serial ? 'SNを取得できません。旧ファームウェアまたは通信エラーの可能性があります'
      : advertisedRoutingId && deviceRoutingId && advertisedRoutingId !== deviceRoutingId
        ? 'BLE広告のSNと本体のSNが一致しません。タグ作成はできません'
        : null
    : null;

  // Display the verified DIS identity immediately. Preparing a tag write still
  // requires the independently resolved route for the current serial.
  const connectedToTarget = serial !== null && serial.toLowerCase() === nfcRoutingId;
  const routeError = nfcRoutingId && ble.error ? ble.error : null;
  const routeMessage = routeError ?? nfcMessage ?? (ble.connectionState === 'connected'
    ? !serial ? '接続中の本体のSNは未確認です。切替には確認が必要です'
      : connectedToTarget ? 'NFCで指定した本体に接続しています'
        : '別の本体に接続中です。切替には確認が必要です'
    : ble.connectionState === 'uncertain'
      ? 'BLE接続状態を確認できません。切断状態を確認してください'
      : ble.connectionState === 'scanning' || ble.connectionState === 'connecting'
        ? 'NFCで指定された本体を探しています'
        : 'NFCで指定された本体への接続を再試行できます');

  return {
    routeNotice: nfcRoutingId ? {
      routingId: nfcRoutingId,
      message: routeMessage,
      tone: routeError || ble.connectionState === 'uncertain' ? 'error' as const
        : ble.connectionState === 'connected' && !connectedToTarget ? 'attention' as const : 'progress' as const,
    } : null,
    panelProps: {
      routingId: nfcRoutingId,
      available: isNfcReaderAvailable(),
      busy: nfcBusy,
      message: nfcMessage,
      writeEligibilityWarning: eligibilityMessage,
      routeError,
      writeReady: nfcWriteReady,
      productSerial: serial,
      advertisementStatus: ble.connectionState !== 'connected' ? 'disconnected' as const
        : !advertisedRoutingId || !deviceRoutingId ? 'unavailable' as const
          : advertisedRoutingId === deviceRoutingId ? 'matched' as const : 'mismatch' as const,
      writeUrl: nfcWriteReady && deviceRoutingId ? nfcOpenUrlForRoutingId(deviceRoutingId) : null,
      preview,
      inspection: preparedWrite?.serial === serial && preparedWrite.routingId === deviceRoutingId && nfcWriteReady
        ? preparedWrite.inspection : null,
      connectionState: ble.connectionState,
      isBleSupported: ble.isSupported,
      platformInfo: ble.platformInfo,
      onRead: onReadNfc,
      onInspect: onInspectNfc,
      onConnect: onConnectNfc,
      onDismissRoute: onDismissNfc,
      onPrepareWrite: onWriteNfc,
      onConfirmWrite: onConfirmWriteNfc,
    },
  };
};
