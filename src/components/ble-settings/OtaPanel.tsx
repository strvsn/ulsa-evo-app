import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BLECapabilitiesStatus, OtaControlOp, OtaControlStatus } from '../../types/ble';
import type { BLEPlatformInfo } from '../../services/ble';
import {
  readEsp32OtaHttpStatus,
  uploadEsp32Firmware,
  Esp32UploadRejected,
  type Esp32OtaHttpStatus,
  type Esp32OtaSession,
  type Esp32OtaUploadProgress,
} from '../../services/ota/esp32OtaTransfer';
import { downloadEsp32FirmwareRelease } from '../../services/ota/firmwareReleaseCatalog';
import { useEsp32ReleaseCatalog } from './useEsp32ReleaseCatalog';
import {
  connectToEsp32SoftAp,
  connectToInitialSoftApWithTimeout,
  describeNativeSoftApJoinFailure,
  isNativeSoftApJoinAvailable,
  removeEsp32SoftApConfiguration,
  shouldRetryNativeSoftApJoin,
  type NativeSoftApJoinResult,
} from '../../services/ota/nativeSoftAp';
import { verifyDemoFirmwareArtifact, verifyLegacyFirmwareArtifact } from '../../services/ota/esp32FirmwareIdentity';
import {
  createInitialDemoClientNonce,
  INITIAL_DEMO_SOFT_AP,
} from '../../services/ota/initialDemoOta';
import { isInitialDemoWebFallbackAvailable, unavailableBrowserHelp } from '../../services/ble/platformDetector';
import { useWebEsp32Check } from './useWebEsp32Check';
import { OtaPanelView } from './OtaPanelView';
import { InitialFirmwareSetupWizardView } from './InitialFirmwareSetupWizardView';
import {
  canContinueAfterActivatePortal,
  describeCachedFirmware,
  matchesCachedFirmware,
  requiresDemoIdentity,
  describeOtaResult,
  getFirmwareCatalogErrorMessage,
  isPhysicalAuthorizationPending,
  isPortalStatusReadyForSession,
  nativePortalBlockReason,
  portalStatusSsidMatchesSession,
  toSession,
  wait,
  type CachedFirmware,
  type OtaConnectionPhase,
} from './otaPanelHelpers';
import { confirmLegacyOtaMigration, resolveOtaAuthorization } from './otaAuthorizationFlow';
import { claimNativeInitialSession } from './initialDemoSessionClaim';
import type { DemoFirmwareIdentityExpectation } from '../../hooks/ble/types';
import { installedDemoVerificationError } from './firmwareUpdateError';
import { beginEsp32Transfer, finishEsp32Transfer } from './esp32TransferGuard';
import { Esp32TransferRecovery } from './Esp32TransferRecovery';
import { useEsp32TransferRecovery } from './useEsp32TransferRecovery';

type OtaPanelProps = {
  productSerial?: string;
  deviceId?: string;
  presentation?: 'settings' | 'initialSetup';
  initialGuideOpen?: boolean;
  initialGuideDefaultHidden?: boolean;
  onInitialGuideHideNextTimeChange?: (hideNextTime: boolean) => void;
  onInitialGuideDismiss?: () => void;
  isConnected: boolean;
  capabilitiesStatus: BLECapabilitiesStatus | null;
  otaControlStatus: OtaControlStatus | null;
  otaControlBusy: boolean;
  platformInfo: BLEPlatformInfo | null;
  onRefreshOtaControlStatus: () => Promise<void>;
  onWriteOtaControl: (op: OtaControlOp) => Promise<OtaControlStatus | null>;
  onVerifyInstalledDemo?: (expected: DemoFirmwareIdentityExpectation) => Promise<void>;
};

type OtaPanelMessage = {
  text: string;
  role: 'status' | 'alert';
};

const statusMessage = (text: string): OtaPanelMessage => ({ text, role: 'status' });
const alertMessage = (text: string): OtaPanelMessage => ({ text, role: 'alert' });

const IOS_CONNECTION_ESTIMATE_SECONDS = 18;
const WEB_CONNECTION_ESTIMATE_SECONDS = 8;
const SOFT_AP_BOOT_WAIT_MS = 3500;
const OTA_STATUS_TIMEOUT_MS = 2500;

export const OtaPanel = ({
  presentation = 'settings',
  initialGuideOpen = true,
  initialGuideDefaultHidden = false,
  onInitialGuideHideNextTimeChange = () => undefined,
  onInitialGuideDismiss = () => undefined,
  isConnected,
  capabilitiesStatus,
  otaControlStatus,
  otaControlBusy,
  platformInfo,
  onRefreshOtaControlStatus,
  onWriteOtaControl,
  onVerifyInstalledDemo, productSerial, deviceId,
}: OtaPanelProps) => {
  const [firmwareDownloadBusy, setFirmwareDownloadBusy] = useState(false);
  const [cachedFirmware, setCachedFirmware] = useState<CachedFirmware | null>(null);
  const [uploadProgress, setUploadProgress] = useState<Esp32OtaUploadProgress | null>(null);
  const [httpStatus, setHttpStatus] = useState<Esp32OtaHttpStatus | null>(null);
  const [wifiJoinResult, setWifiJoinResult] = useState<NativeSoftApJoinResult | null>(null);
  const [wifiJoinBusy, setWifiJoinBusy] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [connectionFlowBusy, setConnectionFlowBusy] = useState(false);
  const [connectionPhase, setConnectionPhase] = useState<OtaConnectionPhase>('idle');
  const [connectionDeadlineMs, setConnectionDeadlineMs] = useState<number | null>(null);
  const [connectionRemainingSeconds, setConnectionRemainingSeconds] = useState<number | null>(null);
  const [updateNetworkReady, setUpdateNetworkReady] = useState(false);
  const [message, setMessage] = useState<OtaPanelMessage | null>(null);
  const [initialSetupMode, setInitialSetupMode] = useState(presentation === 'initialSetup');
  const [initialSetupComplete, setInitialSetupComplete] = useState(false);
  const [initialTransferComplete, setInitialTransferComplete] = useState(false);
  const [initialSession, setInitialSession] = useState<Esp32OtaSession | null>(null);
  const [updateComplete, setUpdateComplete] = useState(false);
  const target = useRef<{ productSerial?: string; deviceId?: string }>({});
  const [recovered, setRecovered] = useState(false);
  const [initialClientNonce] = useState(createInitialDemoClientNonce);
  const bleSession = useMemo(() => toSession(otaControlStatus), [otaControlStatus]);
  const web = platformInfo?.adapterType === 'WebBluetooth';
  const pending = useEsp32TransferRecovery({
    web, verify: onVerifyInstalledDemo,
    complete: () => {
      setRecovered(true);
      if (presentation === 'initialSetup') setInitialSetupComplete(true);
      else setUpdateComplete(true);
    },
    reset: () => {
      setMessage(null);
      setInitialSession(null);
      setConnectionPhase('idle');
      setUpdateNetworkReady(false);
      setCachedFirmware(null);
      setUploadProgress(null);
    },
  });
  const recovery = transferBusy ? null : pending;
  const initialSetupSupported = platformInfo?.adapterType === 'Capacitor' ||
    (web && isInitialDemoWebFallbackAvailable());
  const { firmwareReleases, selectedReleaseId, setSelectedReleaseId, firmwareCatalogBusy, loadFirmwareReleases } =
    useEsp32ReleaseCatalog(!recovery && !recovered && (presentation !== 'initialSetup' || (initialGuideOpen && initialSetupSupported)), setMessage);
  const check = useWebEsp32Check({
    active: web && !recovery && (presentation !== 'initialSetup' || initialGuideOpen),
    initial: initialSetupMode, nonce: initialClientNonce, session: initialSetupMode ? null : bleSession,
    firmware: cachedFirmware, release: selectedReleaseId,
  });
  const session = web ? check.session ?? (initialSetupMode ? null : bleSession) : initialSession ?? bleSession;
  const displayMessage = web && !transferBusy && check.error && !updateComplete && !initialTransferComplete
    ? alertMessage(check.error) : message;
  const otaSupported = capabilitiesStatus?.otaControl !== false;
  const selectedRelease = useMemo(
    () => firmwareReleases.find((release) => release.id === selectedReleaseId) ?? null,
    [firmwareReleases, selectedReleaseId]
  );
  const selectedFirmwareReady = matchesCachedFirmware(cachedFirmware, selectedRelease, initialSetupMode);
  const autoJoinAvailable = platformInfo?.adapterType === 'Capacitor' && isNativeSoftApJoinAvailable();
  const networkReady = web ? check.ready : updateNetworkReady;
  const canDownloadFirmware = Boolean(
    !pending && !recovered && selectedRelease &&
    (!initialSetupMode || initialSetupSupported) &&
    !firmwareCatalogBusy &&
    !firmwareDownloadBusy &&
    !connectionFlowBusy &&
    !transferBusy
  );
  const canStartUpdateNetwork = Boolean(
    !pending && !recovered && (initialSetupMode || (isConnected && otaSupported)) &&
    selectedFirmwareReady &&
    !otaControlBusy &&
    !firmwareCatalogBusy &&
    !firmwareDownloadBusy &&
    !connectionFlowBusy &&
    !transferBusy
  );
  const canUpload = Boolean(
    !pending && !recovered && session &&
    selectedFirmwareReady &&
    networkReady &&
    !connectionFlowBusy &&
    !transferBusy &&
    !wifiJoinBusy
  );

  useEffect(() => {
    if (!cachedFirmware || selectedFirmwareReady) return;
    setCachedFirmware(null);
    setUploadProgress(null);
    setUpdateNetworkReady(false);
    if (!recovered) setUpdateComplete(false);
  }, [cachedFirmware, selectedFirmwareReady, recovered]);

  useEffect(() => {
    if (isConnected && presentation === 'settings') {
      setInitialSetupMode(false);
      setInitialSession(null);
    }
  }, [isConnected, presentation]);

  useEffect(() => {
    if (!connectionDeadlineMs) return;

    const updateRemainingSeconds = () => {
      setConnectionRemainingSeconds(Math.max(0, Math.ceil((connectionDeadlineMs - Date.now()) / 1000)));
    };

    updateRemainingSeconds();
    const intervalId = window.setInterval(updateRemainingSeconds, 250);
    return () => window.clearInterval(intervalId);
  }, [connectionDeadlineMs]);

  const startConnectionCountdown = (seconds: number) => {
    setConnectionDeadlineMs(Date.now() + seconds * 1000);
    setConnectionRemainingSeconds(seconds);
  };

  const stopConnectionCountdown = () => {
    setConnectionDeadlineMs(null);
    setConnectionRemainingSeconds(null);
  };

  const copySessionValue = async (label: string, value?: string) => {
    if (!value) return;
    if (!navigator.clipboard?.writeText) {
      setMessage(alertMessage('クリップボードを使用できません'));
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setMessage(statusMessage(`${label}をコピーしました`));
    } catch {
      setMessage(alertMessage(`${label}をコピーできませんでした`));
    }
  };

  const readPortalStatus = async (
    targetSession: Esp32OtaSession | null = session
  ) => {
    if (!targetSession) return null;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), OTA_STATUS_TIMEOUT_MS);
    const nextStatus = await readEsp32OtaHttpStatus(targetSession, controller.signal)
      .finally(() => window.clearTimeout(timeoutId));
    setHttpStatus(nextStatus);
    return nextStatus;
  };

  const waitForPortalStatus = async (
    targetSession: Esp32OtaSession,
    timeoutSeconds: number
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutSeconds * 1000;
    let responded = false;
    startConnectionCountdown(timeoutSeconds);

    while (Date.now() <= deadline) {
      try {
        const status = await readPortalStatus(targetSession);
        responded = true;
        const blocked = nativePortalBlockReason(status);
        if (blocked) {
          setMessage(alertMessage(blocked));
          return false;
        }
        if (!portalStatusSsidMatchesSession(status, targetSession)) {
          setMessage(alertMessage(targetSession.sessionOrigin === 'initial_setup'
            ? 'Initialの更新用Wi-Fiを確認できません。本体を緑点滅へ戻し、初回セットアップからやり直してください'
            : 'ESP32の更新用Wi-Fi名が接続情報と一致しません。BLE接続からやり直してください'));
          return false;
        }
        if (isPortalStatusReadyForSession(status, targetSession)) {
          return true;
        }
      } catch {
        // Retry until the SoftAP HTTP server is reachable from the current Wi-Fi.
      }
      await wait(1000);
    }

    setMessage(alertMessage(responded ? '本体が更新を受け付けていません。更新モードを確認してください。'
      : '更新用Wi-Fi接続後もESP32に到達できません。iOSのWi-Fi接続先を確認してください'));
    return false;
  };

  const refreshHttpStatus = async () => {
    if (web) { setMessage(null); return check.check(); }
    if (!session) return;
    setTransferBusy(true);
    try {
      setMessage(null);
      const status = await readPortalStatus(session);
      if (!portalStatusSsidMatchesSession(status, session)) {
        setUpdateNetworkReady(false);
        setMessage(alertMessage('ESP32の更新用Wi-Fi名が接続情報と一致しません。BLE接続からやり直してください'));
      } else if (isPortalStatusReadyForSession(status, session) && !nativePortalBlockReason(status)) {
        setUpdateNetworkReady(true);
        setConnectionPhase('done');
        setMessage(statusMessage('更新用Wi-Fi接続を確認しました'));
      } else {
        setUpdateNetworkReady(false);
        setMessage(alertMessage(nativePortalBlockReason(status) ?? '本体が更新を受け付けていません。更新モードを確認してください。'));
      }
    } catch (error) {
      setMessage(alertMessage(error instanceof Error ? error.message : 'OTA status取得に失敗しました'));
    } finally {
      setTransferBusy(false);
    }
  };

  const joinSoftAp = async (targetSession: Esp32OtaSession | null = session): Promise<boolean> => {
    if (!targetSession || !autoJoinAvailable) return false;
    setWifiJoinBusy(true);
    try {
      setConnectionPhase('iosPrompt');
      stopConnectionCountdown();
      setMessage(statusMessage('iOSの確認ダイアログで接続を承認してください'));
      const result = await connectToEsp32SoftAp(targetSession);
      setWifiJoinResult(result);
      if (result.connected) {
        setConnectionPhase('wifi');
        const portalReachable = await waitForPortalStatus(targetSession, IOS_CONNECTION_ESTIMATE_SECONDS);
        if (portalReachable) {
          setMessage(statusMessage('更新用Wi-Fi接続を確認しました'));
          return true;
        }
        return false;
      } else {
        setMessage(alertMessage(describeNativeSoftApJoinFailure(result)));
        return false;
      }
    } catch (error) {
      setWifiJoinResult({
        ssid: targetSession.ssid,
        connected: false,
        reason: 'pluginError',
        message: error instanceof Error ? error.message : 'Wi-Fi自動接続に失敗しました',
      });
      setMessage(alertMessage(error instanceof Error ? error.message : 'Wi-Fi自動接続に失敗しました'));
      return false;
    } finally {
      setWifiJoinBusy(false);
    }
  };

  const cacheSelectedFirmware = useCallback(async (): Promise<File | null> => {
    if (initialSetupMode && !initialSetupSupported) {
      setMessage(alertMessage(unavailableBrowserHelp(true)));
      return null;
    }
    if (!selectedRelease) {
      setMessage(alertMessage('先にESP32 firmware releaseを選択してください'));
      return null;
    }
    if (cachedFirmware && matchesCachedFirmware(cachedFirmware, selectedRelease, initialSetupMode)) {
      return cachedFirmware.file;
    }

    setFirmwareDownloadBusy(true);
    try {
      setMessage(statusMessage('firmware.binを取得しています'));
      let file: File;
      try {
        file = await downloadEsp32FirmwareRelease(selectedRelease);
      } catch (error) {
        throw new Error(getFirmwareCatalogErrorMessage(error, '更新データ'));
      }
      const digest = selectedRelease.firmwareSha256 || '';
      const cached: CachedFirmware = { releaseId: selectedRelease.id, digest, file };
      if (initialSetupMode || requiresDemoIdentity(selectedRelease)) {
        cached.identity = await verifyDemoFirmwareArtifact(file, digest);
      } else {
        await verifyLegacyFirmwareArtifact(file, digest);
        cached.checkedLegacyTag = selectedRelease.tagName;
      }
      if (!matchesCachedFirmware(cached, selectedRelease, initialSetupMode)) {
        throw new Error('更新データの種類または版が配布情報と一致しません。');
      }
      setCachedFirmware(cached);
      setMessage(statusMessage('firmware.binを取得しました'));
      return file;
    } catch (error) {
      setCachedFirmware(null);
      setMessage(alertMessage(error instanceof Error ? error.message : 'firmware.bin取得に失敗しました'));
      return null;
    } finally {
      setFirmwareDownloadBusy(false);
    }
  }, [cachedFirmware, initialSetupMode, initialSetupSupported, selectedRelease]);

  const startUpdateNetwork = async (retryInitialConnection = false) => {
    if (initialSetupMode && !initialSetupSupported) return;
    if (!selectedFirmwareReady) {
      setMessage(alertMessage('先にfirmware.binを取得してください'));
      return;
    }
    setMessage(null);
    if (web) check.reset();
    setConnectionFlowBusy(true);
    setUpdateNetworkReady(false);
    setWifiJoinResult(null);
    setHttpStatus(null);
    setConnectionPhase(initialSetupMode ? 'softAp' : 'credentials');
    if (!autoJoinAvailable) {
      startConnectionCountdown(WEB_CONNECTION_ESTIMATE_SECONDS);
    } else {
      stopConnectionCountdown();
    }

    try {
      if (initialSetupMode) {
        if (!cachedFirmware || !selectedRelease ||
            selectedRelease.assetName !== 'ulsa-evo-esp32-demo-firmware.bin') {
          setMessage(alertMessage('正式なDemo firmwareを取得し直してください'));
          return;
        }
        const verifiedIdentity = await verifyDemoFirmwareArtifact(
          cachedFirmware.file, selectedRelease.firmwareSha256 || ''
        );
        setCachedFirmware({ ...cachedFirmware, identity: verifiedIdentity });
        if (web) {
          setConnectionPhase('wifi');
          return;
        }
        if (!retryInitialConnection) {
          // Initial starts its SoftAP only after the physical button is released.
          // Do not ask iOS to join before the AP has had time to begin advertising.
          setMessage(statusMessage('本体の更新用Wi-Fiが起動するまでお待ちください'));
          await wait(SOFT_AP_BOOT_WAIT_MS);
        }
        if (autoJoinAvailable && !retryInitialConnection) {
          setConnectionPhase('iosPrompt');
          setMessage(statusMessage('iOSの確認ダイアログで更新用Wi-Fiに接続してください'));
          let result = await connectToInitialSoftApWithTimeout(INITIAL_DEMO_SOFT_AP);
          setWifiJoinResult(result);
          if (shouldRetryNativeSoftApJoin(result)) {
            await wait(750);
            result = await connectToInitialSoftApWithTimeout(INITIAL_DEMO_SOFT_AP);
            setWifiJoinResult(result);
          }
          if (!result.connected) {
            throw new Error(describeNativeSoftApJoinFailure(result, true));
          }
        } else {
          setMessage(statusMessage('Wi-Fi設定で ULSA-EVO-INITIAL に接続してください。'));
        }
        setConnectionPhase('wifi');
        const claimedSession = await claimNativeInitialSession(verifiedIdentity, initialClientNonce, autoJoinAvailable);
        setInitialSession(claimedSession);
        const portalReachable = await waitForPortalStatus(claimedSession, 15);
        if (!portalReachable) return;
        setUpdateNetworkReady(true);
        setConnectionPhase('done');
        setMessage(statusMessage('Initial更新用Wi-Fi接続を確認しました'));
        return;
      }

      // BLE information can disappear when switching to the device AP.
      target.current = { productSerial, deviceId };
      let preparedStatus = otaControlStatus;
      let activeSession = session;
      if (!activeSession || isPhysicalAuthorizationPending(preparedStatus)) {
        preparedStatus = await onWriteOtaControl('preparePortal');
      }

      const authorization = await resolveOtaAuthorization({
        initialStatus: preparedStatus,
        readStatus: () => onWriteOtaControl('read'),
        waitingMessage: '更新準備ができました。LEDが黄色で点滅している間に本体ボタンを押し続け、白の確認表示に変わったら離してください',
        describeResult: describeOtaResult,
        onWaiting: (text, seconds) => {
          setConnectionPhase('physicalAuth');
          startConnectionCountdown(seconds);
          setMessage(statusMessage(text));
        },
        onFinishedWaiting: stopConnectionCountdown,
      });
      if (authorization.error !== null) {
        setMessage(alertMessage(authorization.error));
        return;
      }
      preparedStatus = authorization.status;
      if (!confirmLegacyOtaMigration(preparedStatus, '接続中のESP32 firmwareは本体ボタン認可に未対応です。物理認可対応firmwareへ移行するため、この旧方式で更新を続けますか？')) {
        await onWriteOtaControl('stopOrCancel');
        setMessage(alertMessage('旧方式でのOTAを中止しました'));
        return;
      }
      activeSession = toSession(preparedStatus) ?? activeSession;

      if (!activeSession) {
        setMessage(alertMessage('更新用Wi-Fi情報を取得できませんでした'));
        return;
      }
      setConnectionPhase('softAp');
      const activatedStatus = await onWriteOtaControl('activatePortal');
      if (!canContinueAfterActivatePortal(activatedStatus)) {
        setMessage(alertMessage(activatedStatus ? describeOtaResult(activatedStatus.result) : 'ESP32の更新用Wi-Fi起動状態を取得できませんでした'));
        return;
      }
      activeSession = toSession(activatedStatus) ?? activeSession;

      if (autoJoinAvailable) {
        setConnectionPhase('softAp');
        setMessage(statusMessage('更新用Wi-Fiの起動を待っています'));
        await wait(SOFT_AP_BOOT_WAIT_MS);
        const joined = await joinSoftAp(activeSession);
        if (!joined) return;
      } else {
        setConnectionPhase('wifi');
        setMessage(statusMessage('更新用Wi-Fiを開始しました。接続後に状態確認を実行してください'));
      }

      if (autoJoinAvailable) {
        setUpdateNetworkReady(true);
        setConnectionPhase('done');
      }
    } catch (error) {
      if (initialSetupMode) setConnectionPhase('wifi');
      setMessage(alertMessage(error instanceof Error ? error.message : '更新用Wi-Fiへの接続を確認できませんでした'));
    } finally {
      setConnectionFlowBusy(false);
      stopConnectionCountdown();
    }
  };

  const upload = async () => {
    if (updateComplete || initialTransferComplete || !canUpload) return;
    if (web && !check.valid()) return;
    if (!session || !selectedRelease || !selectedFirmwareReady || !cachedFirmware) {
      setMessage(alertMessage('SoftAP接続前にfirmware.binを取得してください'));
      return;
    }
    const identity = cachedFirmware.identity;
    const expected = identity?.profile === 'demo' ? {
      version: identity.version, revision: identity.revision, commit: identity.commit,
      ...(initialSetupMode ? { nodeId: session.nodeId ?? httpStatus?.nodeId } : target.current),
    } : null;
    const attempt = beginEsp32Transfer({ initial: initialSetupMode, expected }, session);
    if (!attempt) {
      setMessage(alertMessage('更新を開始できません。他の更新が進行中でないか、アプリの保存領域が使えるか確認してください。'));
      return;
    }
    setTransferBusy(true);
    try {
      setMessage(null);
      setUploadProgress(null);
      try {
        await uploadEsp32Firmware(session, cachedFirmware.file, setUploadProgress);
      } catch (error) {
        setUpdateNetworkReady(false);
        check.reset();
        finishEsp32Transfer(attempt, error instanceof Esp32UploadRejected ? 'rejected' : 'unknown');
        return;
      }
      if (initialSetupMode && identity) {
        setInitialTransferComplete(true);
        await removeEsp32SoftApConfiguration(INITIAL_DEMO_SOFT_AP).catch(() => undefined);
        if (onVerifyInstalledDemo && platformInfo?.adapterType === 'Capacitor') {
          await verifyDemo(identity);
        }
      } else {
        setUpdateComplete(true);
        setUpdateNetworkReady(false);
        if (autoJoinAvailable) await removeEsp32SoftApConfiguration(session).catch(() => undefined);
        setMessage(statusMessage('転送完了。ESP32を再起動しています'));
      }
      finishEsp32Transfer(attempt, 'resolved');
    } finally {
      setTransferBusy(false);
    }
  };

  const verifyDemo = async (identity: DemoFirmwareIdentityExpectation) => {
    if (!onVerifyInstalledDemo) return;
    setMessage(null);
    try {
      await onVerifyInstalledDemo(identity);
      setInitialSetupComplete(true);
    } catch (error) {
      setMessage(alertMessage(installedDemoVerificationError(error, web)));
    }
  };

  const retryInstalledDemoVerification = async () => {
    if (!cachedFirmware?.identity || transferBusy) return;
    setTransferBusy(true);
    try {
      await verifyDemo(cachedFirmware.identity);
    } finally {
      setTransferBusy(false);
    }
  };

  if (recovery) {
    return <Esp32TransferRecovery view={recovery} initial={presentation === 'initialSetup'}
      isOpen={initialGuideOpen} onDismiss={onInitialGuideDismiss} />;
  }

  const firmwareStepDetail = firmwareCatalogBusy ? 'Release読込中' : describeCachedFirmware(cachedFirmware, selectedRelease, firmwareDownloadBusy);

  if (presentation === 'initialSetup') {
    return <InitialFirmwareSetupWizardView isOpen={initialGuideOpen} defaultHideNextTime={initialGuideDefaultHidden}
      initialSetupSupported={initialSetupSupported} recovered={recovered}
      {...{ selectedRelease, firmwareCatalogBusy, firmwareDownloadBusy,
        selectedFirmwareReady, canDownloadFirmware, connectionFlowBusy: connectionFlowBusy || check.busy, connectionPhase,
        networkReady, canStartUpdateNetwork, transferBusy, uploadProgress, canUpload,
        message: displayMessage, autoJoinAvailable }}
      canSelectAfterTransfer={Boolean(web && cachedFirmware?.identity && onVerifyInstalledDemo)}
      requiresManualBleConnection={platformInfo?.adapterType === 'WebBluetooth'}
      setupComplete={initialSetupComplete} transferComplete={initialTransferComplete}
      onReloadCatalog={loadFirmwareReleases}
      onCacheFirmware={() => { void cacheSelectedFirmware(); }} onStartUpdateNetwork={() => { void startUpdateNetwork(); }}
      onRetryInitialConnection={() => { void (web ? refreshHttpStatus() : startUpdateNetwork(true)); }}
      onUpload={() => { void upload(); }} onRetryVerification={() => { void retryInstalledDemoVerification(); }}
      onHideNextTimeChange={onInitialGuideHideNextTimeChange}
      onDismiss={() => { if (web) check.reset(); onInitialGuideDismiss(); }}
    />;
  }

  return (
    <>
      <OtaPanelView {...{ isConnected, initialSetupMode, initialSetupSupported, otaSupported,
        selectedFirmwareReady, networkReady, canDownloadFirmware, canStartUpdateNetwork,
        canUpload, firmwareReleases, selectedReleaseId, firmwareCatalogBusy,
        firmwareDownloadBusy, connectionFlowBusy: connectionFlowBusy || check.busy, transferBusy, connectionPhase,
        connectionRemainingSeconds, wifiJoinResult, otaControlStatus, uploadProgress,
        firmwareStepDetail, session, httpStatus, message: displayMessage, autoJoinAvailable, updateComplete }}
      recovered={recovered} webCheck={web} onDismissCheck={web && !transferBusy ? check.reset : undefined}
      onReload={() => { void loadFirmwareReleases(); void onRefreshOtaControlStatus(); }}
      onToggleInitialSetup={() => {
        setInitialSetupMode((current) => !current);
        setInitialSession(null); setUpdateNetworkReady(false); setMessage(null);
      }}
      onSelectedReleaseIdChange={setSelectedReleaseId}
      onCacheFirmware={cacheSelectedFirmware}
      onStartUpdateNetwork={startUpdateNetwork}
      onUpload={upload}
      onClearMessage={() => setMessage(null)}
      onError={(error) => setMessage(alertMessage(error instanceof Error ? error.message : '更新準備に失敗しました'))}
      onRefreshHttpStatus={refreshHttpStatus} onCopySessionValue={(label, value) => { void copySessionValue(label, value); }}
      />
    </>
  );
};
