import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { IBLEAdapter, BLEPlatformInfo } from '../../services/ble';
import { parseRoutingId, routingIdFromSerial } from '../../services/nfc/routing';
import { normalizeBleUserMessage } from '../../utils/normalizeBleUserMessage';
import { toDeviceInfo } from './deviceList';
import type { BLEConnectionState, BLEDeviceInfo } from './types';

type Options = {
  connectionSessionRef: MutableRefObject<number>;
  beforeSwitch?: () => void;
  adapterRef: MutableRefObject<IBLEAdapter | null>;
  connectionInFlightRef: MutableRefObject<boolean>;
  disconnectUncertainRef: MutableRefObject<boolean>;
  platformInfo: BLEPlatformInfo | null;
  cancelScan: () => Promise<void>;
  connectToDevice: (device: BLEDeviceInfo, expectedRoutingId?: string,
    isRouteCurrent?: () => boolean, onCancelFailure?: () => void) => Promise<void>;
  handleDisconnect: (nextState?: BLEConnectionState) => void;
  setConnectionState: Dispatch<SetStateAction<BLEConnectionState>>;
  setError: Dispatch<SetStateAction<string | null>>;
};

/** NFC route discovery is separate from normal manual BLE selection. */
export const useBLENfcRouting = ({
  adapterRef, connectionInFlightRef, disconnectUncertainRef, platformInfo, cancelScan, connectToDevice,
  connectionSessionRef, beforeSwitch, handleDisconnect, setConnectionState, setError,
}: Options) => {
  const attemptGenerationRef = useRef(0);
  const inFlightAttemptRef = useRef<number | null>(null);
  const scanningAttemptRef = useRef<number | null>(null);
  const activeAttemptCompletionRef = useRef<Promise<boolean> | null>(null);
  const cancelNfcRouting = useCallback(async () => {
    // Invalidate the route before awaiting native scan shutdown: a late scan
    // result must never start a connection after the NFC card is dismissed.
    attemptGenerationRef.current += 1;
    const hadPendingRoute = inFlightAttemptRef.current !== null;
    inFlightAttemptRef.current = null;
    const wasScanning = scanningAttemptRef.current !== null;
    scanningAttemptRef.current = null;
    if (hadPendingRoute) {
      setConnectionState((current) => current === 'scanning' ? 'disconnected' : current);
    }
    const activeAttemptCompletion = activeAttemptCompletionRef.current;
    if (wasScanning) await cancelScan();
    if (await activeAttemptCompletion === false) {
      throw new Error('前のNFC接続を中断できませんでした。BLEの状態を確認してください');
    }
  }, [cancelScan, setConnectionState]);

  const connectToRoutingId = useCallback(async (value: string, switchConfirmed = false) => {
    const routingId = parseRoutingId(value);
    const adapter = adapterRef.current;
    if (!routingId || !adapter) {
      setError('NFCの接続情報を利用できません。通常のBLE接続をご利用ください');
      return;
    }
    if (disconnectUncertainRef.current || inFlightAttemptRef.current !== null ||
        connectionInFlightRef.current || adapter.getConnectionState() === 'connecting' ||
        adapter.getConnectionState() === 'disconnecting') return;
    const attempt = ++attemptGenerationRef.current;
    const isCurrent = () => attemptGenerationRef.current === attempt;
    inFlightAttemptRef.current = attempt;
    let cancellationFailed = false;
    let completeAttempt!: (safeToRestart: boolean) => void;
    const completion = new Promise<boolean>((resolve) => { completeAttempt = resolve; });
    activeAttemptCompletionRef.current = completion;
    try {
      if (adapter.getConnectionState() === 'connected') {
        const session = connectionSessionRef.current;
        const sameLink = () => isCurrent() && adapterRef.current === adapter &&
          connectionSessionRef.current === session && adapter.getConnectionState() === 'connected';
        const currentSerial = await adapter.getProductSerialNumber?.().catch(() => null);
        if (!sameLink()) return;
        const currentRoutingId = await routingIdFromSerial(currentSerial);
        if (!sameLink()) return;
        if (!currentRoutingId) {
          setError('接続中の本体の製品番号を確認できません。再試行するか、手動で切断してからNFC指定接続を押してください');
          return;
        }
        if (currentRoutingId === routingId) {
          setError(null);
          return; // the same physical unit is already connected
        }
        if (!switchConfirmed) {
          setError('別の本体へ切り替えるには確認が必要です');
          return;
        }
        if (platformInfo?.adapterType !== 'Capacitor') {
          // Web Bluetooth requires requestDevice in a fresh user gesture. A GATT
          // read and disconnect above consume that gesture, so require a new tap.
          setError('ブラウザでは現在の本体を切断してから、もう一度NFC指定接続を押してください');
          return;
        }
        try {
          beforeSwitch?.();
          await adapter.disconnect();
        } catch {
          if (isCurrent()) {
            handleDisconnect('uncertain');
            setError('現在の本体を切断できず、BLE接続状態は不明です。切断を再試行してください');
          }
          return;
        }
        handleDisconnect();
        if (!isCurrent()) return;
      }

      if (platformInfo?.adapterType === 'Capacitor' && adapter.scanDevices) {
        await cancelScan();
        if (!isCurrent()) return;
        setError(null);
        setConnectionState('scanning');
        scanningAttemptRef.current = attempt;
        const devices = await adapter.scanDevices(undefined, routingId);
        if (!isCurrent()) return;
        scanningAttemptRef.current = null;
        const matches = devices.filter((device) => device.routingId === routingId);
        if (matches.length !== 1) {
          setConnectionState('disconnected');
          setError(matches.length > 1
            ? '同じSNを示す本体が複数あります。通常のBLE接続から個体を確認してください'
            : 'NFCで指定した本体が見つかりません。電源と距離を確認し、再試行してください');
          return;
        }
        await connectToDevice(toDeviceInfo(matches[0]), routingId, isCurrent,
          () => { cancellationFailed = true; });
      } else {
        // Web Bluetooth exposes no stable advertisement list: the user chooses
        // one device, then its DIS serial is checked before any sensor notify.
        setError(null);
        setConnectionState('scanning');
        const selected = await adapter.scanAndSelect();
        if (!isCurrent()) return;
        if (!selected) {
          setConnectionState('disconnected');
          return;
        }
        await connectToDevice(toDeviceInfo(selected), routingId, isCurrent,
          () => { cancellationFailed = true; });
      }
    } catch (error) {
      if (isCurrent()) {
        setConnectionState('disconnected');
        setError(normalizeBleUserMessage(error instanceof Error ? error.message : '') || 'NFC接続に失敗しました');
      }
    } finally {
      if (scanningAttemptRef.current === attempt) scanningAttemptRef.current = null;
      if (inFlightAttemptRef.current === attempt) inFlightAttemptRef.current = null;
      if (activeAttemptCompletionRef.current === completion) activeAttemptCompletionRef.current = null;
      completeAttempt(!cancellationFailed);
    }
  }, [adapterRef, connectionSessionRef, beforeSwitch, cancelScan, connectToDevice, connectionInFlightRef, disconnectUncertainRef, handleDisconnect,
    platformInfo?.adapterType, setConnectionState, setError]);
  return { connectToRoutingId, cancelNfcRouting };
};
