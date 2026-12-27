import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BrowserLogWriter,
  createEmptyBrowserLogStatus,
  deliverBrowserLogArchive,
} from '../../services/browserLog';
import type {
  BrowserLogExportPlan,
  BrowserLogExportScope,
  BrowserLogPreparedArchive,
  BrowserLogStatus,
  LogRecordingMode,
} from '../../services/browserLog';
import type { BrowserLogNextExportBatch, UseLogRecordingOptions, UseLogRecordingReturn } from './logRecordingTypes';
export type { UseLogRecordingReturn } from './logRecordingTypes';
import {
  LOG_CONNECTION_HINT,
  getLogRecordingDestinations,
  isLogRecordingStartBlocked,
  type LogRecordingDestination,
} from './logRecordingVisuals';
import {
  readBrowserLogIntervalPreference,
  readLogRecordingModePreference,
  isValidBrowserLogIntervalMs,
  storeBrowserLogIntervalPreference,
  storeLogRecordingModePreference,
} from './logRecordingPreferences';
import { canKeepEveryWindSample, nextBrowserLogDeadline } from './browserLogCadence';
import { useRecordingElapsedTime } from './useRecordingElapsedTime';

const EMPTY_BROWSER_LOG_STATUS = createEmptyBrowserLogStatus();

const LOG_MODE_LABELS: Record<LogRecordingMode, string> = {
  none: '保存先未選択',
  browser: 'アプリ',
  card: 'カード',
  dual: 'カード＋アプリ',
};

const modeUsesBrowser = (mode: LogRecordingMode): boolean => mode === 'browser' || mode === 'dual';
const modeUsesCard = (mode: LogRecordingMode): boolean => mode === 'card' || mode === 'dual';

export const useLogRecording = ({
  usbRate, deviceId, capabilitiesStatus, windUnavailable, cardUnknown,
  connectionState,
  subscribeTimelineSamples,
  cardLoggingActive,
  cardAvailable,
  cardLogErrorActive,
  cardActivityNotice,
  cardStopReasonCode,
  cardLogOperationBusy,
  cardLogButtonDisabled,
  cardLogButtonTitle,
  setCardLoggingOnDevice,
}: UseLogRecordingOptions): UseLogRecordingReturn => {
  const withinRateLimit = canKeepEveryWindSample(capabilitiesStatus);
  const recordingDevice = useRef<string | undefined>(undefined);
  const [recordingNotice, setRecordingNotice] = useState('');
  const [cardNotice, setCardNotice] = useState('');
  const starting = useRef<Promise<BrowserLogStatus> | null>(null);
  const writerRef = useRef<BrowserLogWriter | null>(null);
  const [savedMode, setLogRecordingModeState] = useState<LogRecordingMode>(
    readLogRecordingModePreference
  );
  const wired = usbRate !== undefined;
  const logRecordingMode = wired ? 'browser' : savedMode;
  const [browserLogIntervalMs, setBrowserLogIntervalMsState] = useState(
    readBrowserLogIntervalPreference
  );
  const [browserLogStatus, setBrowserLogStatus] = useState<BrowserLogStatus>(EMPTY_BROWSER_LOG_STATUS);
  const [operationBusy, setOperationBusy] = useState(false);
  const [browserLogExportBusy, setBrowserLogExportBusy] = useState(false);
  const [browserLogPreparedArchive, setBrowserLogPreparedArchive] = useState<BrowserLogPreparedArchive | null>(null);
  const [browserLogNextExportBatch, setBrowserLogNextExportBatch] = useState<BrowserLogNextExportBatch | null>(null);
  const [browserLogExportNotice, setBrowserLogExportNotice] = useState<string | null>(null);
  const [browserLogExportError, setBrowserLogExportError] = useState<string | null>(null);
  const [browserLogMaintenanceOperation, setBrowserLogMaintenanceOperation] = useState<'refresh' | 'delete-all' | string | null>(null);
  const [browserLogMaintenanceError, setBrowserLogMaintenanceError] = useState<string | null>(null);
  const lastBrowserStatusPublishAtRef = useRef(0);
  const uncheckpointed = useRef(false);
  const lastBrowserLogObservedAtRef = useRef<number | null>(null);
  const nextBrowserLogDueAtRef = useRef<number | null>(null);
  const browserLogIntervalMsRef = useRef(browserLogIntervalMs);
  browserLogIntervalMsRef.current = browserLogIntervalMs;

  if (writerRef.current === null) {
    writerRef.current = new BrowserLogWriter();
  }

  useEffect(() => {
    let disposed = false;
    const writer = writerRef.current;
    if (!writer) return undefined;

    void writer.initialize().then((status) => {
      if (!disposed && (
        status.storedSessionCount > 0 ||
        status.error !== null ||
        status.maintenanceNotice !== null ||
        status.storageQuotaBytes !== null ||
        status.storageUsageBytes !== null ||
        status.storageLimitReached
      )) {
        setBrowserLogStatus(status);
      }
    });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    const writer = writerRef.current;
    if (!writer || !browserLogStatus.active || !writer.isActive()) return;
    if (connectionState !== 'connected') {
      nextBrowserLogDueAtRef.current = null;
      lastBrowserLogObservedAtRef.current = null;
      if (recordingDevice.current?.startsWith('usb:')) {
        recordingDevice.current = undefined;
        void writer.interrupt().then(() => writer.stop()).then(setBrowserLogStatus).catch(error => {
          setBrowserLogStatus({ ...writer.getStatus(), error: String(error) });
        });
      } else void writer.interrupt().then(setBrowserLogStatus);
    } else if (deviceId !== recordingDevice.current) {
      setRecordingNotice('別の本体に切り替えたため、前の本体のアプリ記録を終了しました。');
      void writer.stop(undefined, 'switch').then(setBrowserLogStatus).catch((error) => {
        setBrowserLogStatus({ ...writer.getStatus(), error: String(error) });
      });
    } else if (windUnavailable && lastBrowserLogObservedAtRef.current !== null) {
      nextBrowserLogDueAtRef.current = null;
      lastBrowserLogObservedAtRef.current = null;
      void writer.interrupt('stale').then(setBrowserLogStatus);
    }
  }, [browserLogStatus.active, connectionState, deviceId, windUnavailable]);

  useEffect(() => subscribeTimelineSamples(async (sample, source) => {
    // Notifications can precede the React commit of the new connected device.
    if (recordingDevice.current !== source) return;
    const writer = writerRef.current;
    // Keep arrival order while storage opens. A rejected start owns no samples.
    if (starting.current) {
      try { await starting.current; } catch { return; }
    }
    if (!writer || !writer.isActive() || recordingDevice.current !== source) return;

    const sampleAt = Number.isFinite(sample.timestamp) ? sample.timestamp : Date.now();
    if (lastBrowserLogObservedAtRef.current !== null && sampleAt < lastBrowserLogObservedAtRef.current) {
      // A wall-clock rollback starts a fresh cadence rather than suppressing logs indefinitely.
      nextBrowserLogDueAtRef.current = null;
    }
    lastBrowserLogObservedAtRef.current = sampleAt;
    if (sample.usb) {
      // One row per received frame, including a blank row with status for invalid data.
      if (sample.usb.interrupted) void writer.interrupt('stale');
    } else {
      const intervalMs = browserLogIntervalMsRef.current;
      const due = nextBrowserLogDueAtRef.current ?? sampleAt;
      const nextDue = nextBrowserLogDeadline(sampleAt, due, intervalMs, withinRateLimit);
      if (nextDue === null) return;
      nextBrowserLogDueAtRef.current = nextDue;
    }

    uncheckpointed.current = true;
    void writer.appendSample({ sample, receivedAt: sample.usb?.receivedAt ?? sampleAt }).then((status) => {
      const now = Date.now();
      const urgent = !status.active || status.error !== null || status.storageLimitReached;
      if (!urgent && status.rowCount !== 1 && now - lastBrowserStatusPublishAtRef.current < 1000) return;
      lastBrowserStatusPublishAtRef.current = now;
      setBrowserLogStatus(status);
    });
  }), [subscribeTimelineSamples, withinRateLimit]);

  useEffect(() => {
    const writer = writerRef.current;
    if (!browserLogStatus.active || !writer) return;
    let disposed = false;
    const save = () => {
      // The writer serializes checkpoints behind queued samples. A same-turn
      // pagehide can precede both the actual append and its status update.
      if (!uncheckpointed.current || !writer.isActive()) return;
      uncheckpointed.current = false;
      void writer.checkpoint().then(status => {
        if (!disposed) setBrowserLogStatus(status);
      });
    };
    const hide = () => { if (document.hidden) save(); };
    const timer = window.setInterval(save, 30000);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', save);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', save);
    };
  }, [browserLogStatus.active]);
  const logButtonActive = browserLogStatus.active || cardLoggingActive;
  const { elapsedLabel: recordingElapsedLabel } = useRecordingElapsedTime(browserLogStatus.active);
  const waitingForWind = browserLogStatus.active && !browserLogStatus.error &&
    (connectionState !== 'connected' || windUnavailable || deviceId !== recordingDevice.current ||
      lastBrowserLogObservedAtRef.current === null);
  const presentedStatus = useMemo(() => ({
    ...browserLogStatus, selectedMode: logRecordingMode, waitingForWind,
    remainingMinutes: waitingForWind ? undefined : browserLogStatus.remainingMinutes,
  }), [browserLogStatus, waitingForWind, logRecordingMode]);
  const recordingDestinations = useMemo(() => getLogRecordingDestinations({
    mode: logRecordingMode,
    connectionState,
    cardLoggingActive,
    cardAvailable,
    cardErrorActive: cardLogErrorActive,
    cardActivityNotice,
    cardStopReasonCode,
    browserLogStatus: presentedStatus, cardUnknown,
  }), [presentedStatus, cardUnknown, connectionState, logRecordingMode, cardAvailable, cardLogErrorActive, cardLoggingActive, cardStopReasonCode, cardActivityNotice]);
  const recordingHasError = !!cardNotice || recordingDestinations.some(({ state }) => state === 'error');
  const needsDeviceStop = cardLoggingActive;
  const browserLogManagementBusy = browserLogMaintenanceOperation !== null;
  const canChangeLogRecordingMode = !wired && !logButtonActive &&
    !operationBusy &&
    !browserLogExportBusy &&
    !browserLogManagementBusy &&
    browserLogPreparedArchive === null &&
    browserLogNextExportBatch === null;
  const setLogRecordingMode = useCallback((mode: LogRecordingMode) => {
    setLogRecordingModeState(mode);
    storeLogRecordingModePreference(mode);
  }, []);
  const setBrowserLogIntervalMs = useCallback((intervalMs: number): boolean => {
    if (browserLogStatus.active || !isValidBrowserLogIntervalMs(intervalMs)) return false;
    // Applying the interval for this session is independent of persistence.
    storeBrowserLogIntervalPreference(intervalMs);
    browserLogIntervalMsRef.current = intervalMs;
    setBrowserLogIntervalMsState(intervalMs);
    return true;
  }, [browserLogStatus.active]);
  const toggleLogRecordingDestination = useCallback((destination: LogRecordingDestination) => {
    if (!canChangeLogRecordingMode) return;

    const usesCard = modeUsesCard(logRecordingMode);
    const usesBrowser = modeUsesBrowser(logRecordingMode);
    const nextUsesCard = destination === 'card' ? !usesCard
      : usesCard && (usesBrowser || (cardAvailable && !cardLogButtonDisabled));
    const nextUsesBrowser = destination === 'browser' ? !usesBrowser : usesBrowser;
    const nextMode: LogRecordingMode = nextUsesCard
      ? nextUsesBrowser ? 'dual' : 'card'
      : nextUsesBrowser ? 'browser' : 'none';
    setLogRecordingMode(nextMode);
  }, [canChangeLogRecordingMode, logRecordingMode, cardAvailable, cardLogButtonDisabled, setLogRecordingMode]);
  const appLogOperationBlocksStart = !logButtonActive && (
    browserLogExportBusy ||
    browserLogManagementBusy ||
    browserLogPreparedArchive !== null ||
    browserLogNextExportBatch !== null
  );
  const logButtonDisabled = operationBusy || (wired && !logButtonActive && !!windUnavailable) ||
    appLogOperationBlocksStart ||
    (logButtonActive
    ? needsDeviceStop && (cardLogOperationBusy || connectionState !== 'connected')
    : isLogRecordingStartBlocked({
      mode: logRecordingMode,
      connectionState,
      cardLogButtonDisabled: cardLogButtonDisabled || !!cardUnknown,
    }));

  const logRecordingModeLabel = LOG_MODE_LABELS[logRecordingMode];

  const logButtonTitle = useMemo(() => {
    if (operationBusy) {
      return logRecordingMode === 'card' ? 'カードログ操作中' : `${logRecordingModeLabel}ログ操作中`;
    }
    if (logButtonActive) {
      if (needsDeviceStop && cardLogOperationBusy) {
        return 'カードログ操作中';
      }
      if (needsDeviceStop && connectionState !== 'connected') {
        return 'BLE接続後にカードログを停止できます';
      }
      return 'ログ記録を停止';
    }
    if (browserLogExportBusy) return 'アプリ内ログのダウンロードを準備中です';
    if (browserLogManagementBusy) return 'アプリ内ログの保存状態を更新中です';
    if (browserLogPreparedArchive) return '準備済みZIPを共有/保存または破棄してください';
    if (browserLogNextExportBatch) return '分割書き出しの次のZIPを保存または終了してください';
    if (connectionState !== 'connected') return LOG_CONNECTION_HINT;
    if (logRecordingMode === 'none') return '保存先を選択してください';
    if (modeUsesCard(logRecordingMode) && cardUnknown && !cardLogButtonDisabled) return 'カードの記録状態を確認中です';
    if (modeUsesCard(logRecordingMode) && cardLogButtonDisabled) {
      return modeUsesBrowser(logRecordingMode)
        ? `${cardLogButtonTitle}。カード内保存を解除するとアプリ内保存だけで記録できます`
        : cardLogButtonTitle;
    }
    return `${logRecordingModeLabel}ログ記録を開始`;
  }, [
    connectionState,
    logButtonActive,
    logRecordingMode,
    logRecordingModeLabel,
    operationBusy,
    browserLogExportBusy,
    browserLogManagementBusy,
    browserLogNextExportBatch,
    browserLogPreparedArchive,
    needsDeviceStop,
    cardLogOperationBusy,
    cardLogButtonDisabled,
    cardLogButtonTitle,
    cardUnknown,
  ]);

  const stopBrowserLogging = useCallback(async () => {
    const writer = writerRef.current;
    if (!writer || !writer.getStatus().active) return;
    const status = await writer.stop();
    setBrowserLogStatus(status);
    if (!status.error && !status.active && status.confirmedRows !== undefined) {
      setRecordingNotice(`アプリに${status.confirmedRows}行を保存 受信中断 ${status.interruptionCount}回`);
    }
    lastBrowserLogObservedAtRef.current = null;
    nextBrowserLogDueAtRef.current = null;
  }, []);

  const startBrowserLogging = useCallback(async () => {
    const writer = writerRef.current;
    if (!writer || writer.getStatus().active) return;
    lastBrowserLogObservedAtRef.current = null;
    nextBrowserLogDueAtRef.current = null;
    uncheckpointed.current = false;
    recordingDevice.current = deviceId;
    setRecordingNotice('');
    if (starting.current) return;
    starting.current = usbRate !== undefined
      ? writer.start(undefined, usbRate ? 1000 / usbRate : undefined, 'usb')
      : writer.start(undefined, browserLogIntervalMsRef.current);
    try { setBrowserLogStatus(await starting.current); }
    finally { starting.current = null; }
  }, [deviceId, usbRate]);

  const toggleLogRecording = useCallback(() => {
    if (logButtonDisabled || (!logButtonActive && connectionState !== 'connected')) return;

    setCardNotice('');
    const reportCardFailure = (error: unknown) => {
      setCardNotice(error instanceof Error ? error.message : 'カードの記録状況を「カードを更新」で確認してください。');
    };
    setOperationBusy(true);
    void (async () => {
      try {
        if (logButtonActive) {
          if (browserLogStatus.active) await stopBrowserLogging();
          if (cardLoggingActive) await setCardLoggingOnDevice(false).catch(reportCardFailure);
          return;
        }

        let browserStarted = false;
        if (modeUsesBrowser(logRecordingMode)) {
          await startBrowserLogging();
          browserStarted = true;
        }
        if (modeUsesCard(logRecordingMode)) {
          try {
            await setCardLoggingOnDevice(true);
          } catch (error) {
            reportCardFailure(error);
            if (browserStarted) await stopBrowserLogging();
          }
        }
      } catch (error) {
        const writer = writerRef.current;
        if (writer) {
          setBrowserLogStatus({
            ...writer.getStatus(),
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        setOperationBusy(false);
      }
    })();
  }, [
    logButtonActive,
    logButtonDisabled,
    connectionState,
    logRecordingMode,
    browserLogStatus.active,
    cardLoggingActive,
    setCardLoggingOnDevice,
    startBrowserLogging,
    stopBrowserLogging,
  ]);

  const prepareBrowserLogExportBatch = useCallback((
    sessionId: BrowserLogExportScope,
    batchIndex: number,
    createdAt?: number,
    plan?: BrowserLogExportPlan, includeInfo: BrowserLogExportPlan['includeInfo'] = false,
  ) => {
    if (!browserLogStatus.hasExportableData || browserLogStatus.active || browserLogExportBusy || browserLogManagementBusy) return;
    const writer = writerRef.current;
    if (!writer) return;
    const nextBatchToRestore = browserLogNextExportBatch &&
      browserLogNextExportBatch.sessionId === sessionId &&
      browserLogNextExportBatch.batchIndex === batchIndex
      ? browserLogNextExportBatch
      : null;

    setBrowserLogExportBusy(true);
    setBrowserLogExportError(null);
    setBrowserLogExportNotice(null);
    setBrowserLogNextExportBatch(null);
    void writer.prepareExport(sessionId, batchIndex, createdAt, plan ?? null, ...(includeInfo ? [includeInfo] : []))
      .then((archive) => {
        setBrowserLogPreparedArchive(archive);
        setBrowserLogExportNotice(
          `${archive.sessionCount}件・CSV ${archive.segmentCount}件のZIP${archive.batchCount > 1 ? ` (${archive.batchIndex + 1}/${archive.batchCount})` : ''}を準備しました。「共有/保存」を押してください。`,
        );
        setBrowserLogStatus(writer.getStatus());
      })
      .catch((error: unknown) => {
        if (nextBatchToRestore) setBrowserLogNextExportBatch(nextBatchToRestore);
        setBrowserLogExportError(error instanceof DOMException && error.name === 'QuotaExceededError'
          ? 'ログを書き出せませんでした。空き容量を確認して再試行してください。'
          : 'ZIPを作成できませんでした。保存済みのログを確認して再試行してください。');
      })
      .finally(() => setBrowserLogExportBusy(false));
  }, [
    browserLogExportBusy,
    browserLogManagementBusy,
    browserLogNextExportBatch,
    browserLogStatus.active,
    browserLogStatus.hasExportableData,
  ]);

  const prepareBrowserLogExport = useCallback((scope?: string | string[], includeInfo: BrowserLogExportPlan['includeInfo'] = false) => {
    prepareBrowserLogExportBatch(scope ?? null, 0, undefined, undefined, includeInfo);
  }, [prepareBrowserLogExportBatch]);

  const prepareNextBrowserLogExport = useCallback(() => {
    if (!browserLogNextExportBatch) return;
    prepareBrowserLogExportBatch(
      browserLogNextExportBatch.sessionId,
      browserLogNextExportBatch.batchIndex,
      browserLogNextExportBatch.createdAt,
      browserLogNextExportBatch.plan,
    );
  }, [browserLogNextExportBatch, prepareBrowserLogExportBatch]);

  const deliverPreparedBrowserLogExport = useCallback(() => {
    if (!browserLogPreparedArchive || browserLogExportBusy) return;
    const archive = browserLogPreparedArchive;
    setBrowserLogExportBusy(true);
    setBrowserLogExportError(null);
    void deliverBrowserLogArchive(archive.file)
      .then((delivery) => {
        setBrowserLogPreparedArchive(null);
        const deliveredMessage = delivery.method === 'saved'
          ? `保存完了: ${delivery.filename}。保存先: ${delivery.path}`
          : delivery.method === 'share'
            ? `共有先へZIPを渡しました: ${delivery.filename}。保存結果は共有先で確認してください。`
            : `ダウンロード要求を送信しました: ${delivery.filename}。保存結果はブラウザーのダウンロード一覧で確認してください。`;
        if (archive.batchIndex + 1 < archive.batchCount) {
          setBrowserLogNextExportBatch({
            sessionId: archive.scopeSessionId,
            batchIndex: archive.batchIndex + 1,
            batchCount: archive.batchCount,
            createdAt: archive.createdAt,
            plan: archive.plan,
          });
          setBrowserLogExportNotice(
            `${deliveredMessage} 次のZIP (${archive.batchIndex + 2}/${archive.batchCount}) を準備してください。`,
          );
        } else {
          setBrowserLogNextExportBatch(null);
          setBrowserLogExportNotice(`${deliveredMessage} アプリ内の保存済みログは自動削除されません。`);
        }
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') {
          setBrowserLogExportNotice('共有をキャンセルしました。ZIPは準備済みなので、もう一度「共有/保存」を押せます。');
          return;
        }
        setBrowserLogExportError(
          error instanceof DOMException && error.name === 'NotAllowedError'
            ? '共有を開始できませんでした。ZIPは準備済みです。「共有/保存」をもう一度押してください。'
            : '共有・保存を確認できませんでした。保存先を確認し、必要なら準備済みのZIPを再度共有してください。',
        );
      })
      .finally(() => setBrowserLogExportBusy(false));
  }, [browserLogExportBusy, browserLogPreparedArchive]);

  const discardPreparedBrowserLogExport = useCallback(() => {
    const wasBatchSequence = browserLogNextExportBatch !== null;
    setBrowserLogPreparedArchive(null);
    setBrowserLogNextExportBatch(null);
    setBrowserLogExportNotice(
      wasBatchSequence
        ? '分割ZIPの書き出しを終了しました。保存済みログは残っています。'
        : '準備済みZIPを破棄しました。保存済みログは残っています。',
    );
    setBrowserLogExportError(null);
  }, [browserLogNextExportBatch]);

  const runBrowserLogMaintenance = useCallback((
    operation: 'refresh' | 'delete-all' | string,
    action: (writer: BrowserLogWriter) => Promise<BrowserLogStatus>,
  ) => {
    if (
      browserLogStatus.active ||
      browserLogExportBusy ||
      browserLogManagementBusy ||
      browserLogPreparedArchive !== null ||
      browserLogNextExportBatch !== null
    ) return;
    const writer = writerRef.current;
    if (!writer) return;
    setBrowserLogMaintenanceOperation(operation);
    setBrowserLogMaintenanceError(null);
    void action(writer)
      .then(setBrowserLogStatus)
      .catch(() => {
        setBrowserLogMaintenanceError(operation === 'refresh'
          ? 'ログ一覧を取得できませんでした。もう一度更新してください。'
          : '削除の完了を確認できませんでした。ログ一覧を更新して確認してください。');
      })
      .finally(() => setBrowserLogMaintenanceOperation(null));
  }, [
    browserLogExportBusy,
    browserLogManagementBusy,
    browserLogNextExportBatch,
    browserLogPreparedArchive,
    browserLogStatus.active,
  ]);

  const refreshBrowserLogs = useCallback(() => {
    runBrowserLogMaintenance('refresh', (writer) => writer.refreshStorage());
  }, [runBrowserLogMaintenance]);

  const deleteBrowserLogSession = useCallback((sessionId: string) => {
    runBrowserLogMaintenance(sessionId, (writer) => writer.deleteSession(sessionId));
  }, [runBrowserLogMaintenance]);

  const deleteAllBrowserLogs = useCallback(() => {
    runBrowserLogMaintenance('delete-all', (writer) => writer.deleteAll());
  }, [runBrowserLogMaintenance]);

  const browserLogExportDisabled =
    browserLogExportBusy ||
    browserLogManagementBusy ||
    browserLogStatus.active ||
    !browserLogStatus.hasExportableData ||
    browserLogPreparedArchive !== null ||
    browserLogNextExportBatch !== null;

  const browserLogExportTitle = browserLogPreparedArchive
    ? '準備済みZIPを共有/保存するか破棄してください'
    : browserLogNextExportBatch
      ? '分割書き出しの次のZIPを準備してください'
    : browserLogStatus.active
    ? 'アプリ内ログ停止後に書き出せます'
    : browserLogStatus.hasExportableData
      ? `保存済みログ${browserLogStatus.storedSessionCount}件をダウンロード`
      : '書き出せるアプリ内ログがありません';

  return {
    recordingNotice: [recordingNotice, cardNotice].filter(Boolean).join(' '),
    confirmSelection: (id) => !browserLogStatus.active || (!!id && id === recordingDevice.current) ||
      window.confirm('別の本体に接続すると今のアプリ記録が終了します。続けますか？'),
    logRecordingMode,
    setLogRecordingMode,
    toggleLogRecordingDestination,
    logRecordingModeLabel,
    canChangeLogRecordingMode,
    usbRate,
    browserLogIntervalMs,
    setBrowserLogIntervalMs,
    browserLogStatus: presentedStatus,
    browserLogExportBusy,
    browserLogExportDisabled,
    browserLogExportTitle,
    browserLogPreparedArchive,
    browserLogNextExportBatch,
    browserLogExportNotice,
    browserLogExportError,
    browserLogMaintenanceOperation,
    browserLogMaintenanceError,
    logButtonActive,
    logOperationBusy: operationBusy,
    recordingElapsedLabel,
    recordingDestinations,
    recordingHasError,
    logButtonDisabled,
    logButtonTitle,
    toggleLogRecording,
    prepareBrowserLogExport,
    deliverPreparedBrowserLogExport,
    prepareNextBrowserLogExport,
    discardPreparedBrowserLogExport,
    refreshBrowserLogs,
    deleteBrowserLogSession,
    deleteAllBrowserLogs,
  };
};
