import { supportsUsb } from '../../services/usb/transport';
import {
  detectBLEPlatform, isAndroidWebBrowser, isIosWebBrowser, unavailableBrowserHelp,
} from '../../services/ble/platformDetector';
import {
  IonHeader,
  IonModal,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/react';
import {
  ArrowUpRight,
  Cable,
  CloudDownload,
  Copy,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Esp32OtaUploadProgress } from '../../services/ota/esp32OtaTransfer';
import type { Esp32FirmwareReleaseOption } from '../../services/ota/firmwareReleaseCatalog';
import { INITIAL_DEMO_SOFT_AP } from '../../services/ota/initialDemoOta';
import { ControlIconButton, IonicControlButton, NativeControlButton } from '../controls';
import { WIFI_JOIN_INSTRUCTION, type OtaConnectionPhase } from './otaPanelHelpers';
import { FirmwareUpdateProduct as ProductVisual, type FirmwareProductStage as SetupStage } from './FirmwareUpdateProduct';
import { firmwareUpdateError } from './firmwareUpdateError';
import './styles/initial-firmware-setup-wizard.css';
import './styles/initial-setup-routes.css';

type Message = { text: string; role: 'status' | 'alert' } | null;

type Props = {
  isOpen: boolean;
  defaultHideNextTime: boolean;
  initialSetupSupported: boolean;
  selectedRelease: Esp32FirmwareReleaseOption | null;
  firmwareCatalogBusy: boolean;
  firmwareDownloadBusy: boolean;
  selectedFirmwareReady: boolean;
  canDownloadFirmware: boolean;
  connectionFlowBusy: boolean;
  connectionPhase: OtaConnectionPhase;
  networkReady: boolean;
  canStartUpdateNetwork: boolean;
  transferBusy: boolean;
  uploadProgress: Esp32OtaUploadProgress | null;
  canUpload: boolean;
  recovered?: boolean;
  setupComplete: boolean;
  transferComplete: boolean;
  message: Message;
  autoJoinAvailable: boolean;
  requiresManualBleConnection: boolean;
  canSelectAfterTransfer?: boolean;
  onReloadCatalog: () => void;
  onCacheFirmware: () => void;
  onStartUpdateNetwork: () => void;
  onRetryInitialConnection: () => void;
  onUpload: () => void;
  onRetryVerification: () => void;
  onHideNextTimeChange?: (hideNextTime: boolean) => void;
  onDismiss: () => void;
};

const INTRO_CONSENTS = [
  {
    id: 'evaluation',
    title: '評価・開発用デモファームウェア',
    detail: 'これからインストールするのは、評価・開発用の「デモファームウェア」です。',
  },
  {
    id: 'operation',
    title: '動作保証はありません',
    detail: 'ファームウェアおよび計測アプリの完全な動作を保証するものではありません。',
  },
  {
    id: 'warranty',
    title: '保証・補償について',
    detail: 'インストールや利用による不具合・損害は補償できません。ただし、適用法令上免責できない責任は除きます。',
  },
  {
    id: 'openSource',
    title: 'オープンソースとして公開',
    detail: 'ファームウェアおよび計測アプリのソースコードは公開されています。各ライセンスの条件に従って、自由に確認・改善・改変できます。',
  },
] as const;

type IntroConsentId = typeof INTRO_CONSENTS[number]['id'];
const emptyIntroConsents = (): Record<IntroConsentId, boolean> => ({
  evaluation: false,
  operation: false,
  warranty: false,
  openSource: false,
});

const SetupProgress = ({ stage }: { stage: SetupStage }) => {
  if (stage === 'intro') return null;
  const current = stage === 'download' ? 1 : stage === 'button' || stage === 'connection' ? 2 : 3;
  return (
    <ol className="initial-setup-progress" aria-label="デモファームウェア設定の進捗">
      {['取得', '本体操作', 'インストール'].map((label, index) => {
        const step = index + 1;
        const completed = step < current || stage === 'complete';
        return (
          <li key={label} className={completed ? 'complete' : step === current ? 'current' : ''}
            aria-current={step === current && stage !== 'complete' ? 'step' : undefined}>
            <span>{completed ? '✓' : step}</span><small>{label}</small>
          </li>
        );
      })}
    </ol>
  );
};

// Only the technical site requests USB permission and verifies the selected device.
const SetupRoutes = ({ onWifi }: { onWifi?: () => void }) => {
  const nav = globalThis.navigator as Navigator & {
    usb?: { requestDevice?: unknown };
    serial?: { requestPort?: unknown };
  };
  const android = isAndroidWebBrowser();
  const localUsb = globalThis.isSecureContext && globalThis.crypto?.subtle &&
    typeof (android ? nav?.usb?.requestDevice : nav?.serial?.requestPort) === 'function';
  const href = localUsb ? 'https://ulsa-evo.strvsn.net/firmware/'
    : 'https://ulsa-evo.strvsn.net/manual/app-installation/#usb-write';
  return (
    <div className="initial-setup-routes" role="group" aria-label="デモファームウェアの導入方法">
      {onWifi && <NativeControlButton controlSize="S80" onClick={onWifi}>
        <Wifi size={24} strokeWidth={1.7} aria-hidden="true" />
        <strong>Wi-Fiで導入</strong>
        <small>下の4項目を確認</small>
      </NativeControlButton>}
      <a href={href} target="_blank" rel="noopener noreferrer" title="新しいタブで開く">
        <Cable size={24} strokeWidth={1.7} aria-hidden="true" />
        <strong>{localUsb ? 'USBで書き込む' : 'PCでUSB書き込み'}</strong>
        <small>{localUsb ? <>{android && <>一部端末非対応<br /></>}ESP32の設定を初期化</> : '対応PCでの手順を見る'}</small>
        <ArrowUpRight className="initial-setup-external" size={15} aria-hidden="true" />
      </a>
    </div>
  );
};

const InitialProgressRing = ({ durationMs, measuredPercent }: {
  durationMs?: number;
  measuredPercent?: number;
}) => {
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (durationMs === undefined) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => setElapsedMs(Date.now() - startedAt), 1000);
    return () => window.clearInterval(timer);
  }, [durationMs]);
  const percent = measuredPercent === undefined
    ? Math.min(95, Math.max(0, Math.floor(elapsedMs / (durationMs ?? 1) * 100)))
    : Math.min(100, Math.max(0, measuredPercent));
  return <span className="initial-setup-progress-ring" data-testid="initial-setup-progress-ring"
    data-progress-kind={measuredPercent === undefined ? 'estimated' : 'measured'} aria-hidden="true"
    style={{ '--initial-progress': `${percent}%` } as CSSProperties} />;
};

export const InitialFirmwareSetupWizardView = ({
  isOpen, defaultHideNextTime, initialSetupSupported, selectedRelease,
  firmwareCatalogBusy, firmwareDownloadBusy, selectedFirmwareReady,
  canDownloadFirmware, connectionFlowBusy, connectionPhase, networkReady,
  canStartUpdateNetwork, transferBusy, uploadProgress, canUpload,
  recovered, setupComplete, transferComplete, message, autoJoinAvailable, requiresManualBleConnection, canSelectAfterTransfer,
  onReloadCatalog, onCacheFirmware, onStartUpdateNetwork, onRetryInitialConnection, onUpload, onRetryVerification,
  onHideNextTimeChange = () => undefined, onDismiss,
}: Props) => {
  const [introComplete, setIntroComplete] = useState(false);
  const [introConsents, setIntroConsents] = useState(emptyIntroConsents);
  const [hideNextTime, setHideNextTime] = useState(defaultHideNextTime);
  const [passwordCopyMessage, setPasswordCopyMessage] = useState('');
  const dismissedRef = useRef(false);
  const consentsRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const downloadAttemptedRef = useRef(false);
  const copyWifiPassword = async () => {
    try {
      await navigator.clipboard.writeText(INITIAL_DEMO_SOFT_AP.password);
      setPasswordCopyMessage('コピーしました');
    } catch {
      setPasswordCopyMessage('コピーできませんでした。パスワードを手入力してください。');
    }
  };
  const busy = firmwareCatalogBusy || firmwareDownloadBusy || connectionFlowBusy || transferBusy;
  const connectionStage = connectionPhase === 'softAp' || connectionPhase === 'iosPrompt' || connectionPhase === 'wifi';
  const introConsentAccepted = INTRO_CONSENTS.every(({ id }) => introConsents[id]);
  const userError = message?.role === 'alert' ? firmwareUpdateError(message.text) : null;
  const stage: SetupStage = !introComplete && !setupComplete && !transferComplete && !transferBusy ? 'intro'
    : setupComplete ? 'complete'
      : transferComplete && !transferBusy ? 'verification'
        : transferBusy || networkReady ? 'transfer'
          : connectionStage ? 'connection'
            : selectedFirmwareReady ? 'button' : 'download';
  const measuredPercent = stage === 'transfer' && transferBusy && !transferComplete
    && typeof uploadProgress?.percent === 'number' ? uploadProgress.percent : undefined;
  const estimatedDurationMs = !busy ? undefined
    : stage === 'download' ? 20_000
      : stage === 'connection' && connectionPhase === 'softAp' ? 3_500
        : stage === 'connection' && connectionPhase === 'wifi' && autoJoinAvailable ? 45_000
          : stage === 'transfer' && transferComplete ? 60_000
            : stage === 'transfer' && measuredPercent === undefined ? 30_000 : undefined;
  const busyText = stage === 'download' ? '更新データを準備しています'
    : stage === 'connection' && connectionPhase === 'iosPrompt'
      ? WIFI_JOIN_INSTRUCTION
      : stage === 'connection' && connectionPhase === 'softAp' ? '更新用Wi-Fiの起動を待っています'
        : stage === 'connection' ? '本体との接続を確認しています'
          : transferComplete ? requiresManualBleConnection
            ? '転送を完了しています' : '本体の起動を確認しています'
            : 'インストールしています';

  useEffect(() => {
    const opening = isOpen && !wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!opening) return;
    dismissedRef.current = false;
    setIntroComplete(false);
    setIntroConsents(emptyIntroConsents());
    setHideNextTime(defaultHideNextTime);
    setPasswordCopyMessage('');
    downloadAttemptedRef.current = false;
  }, [defaultHideNextTime, isOpen]);

  useEffect(() => {
    if (!isOpen || !introComplete || selectedFirmwareReady || !canDownloadFirmware ||
        firmwareDownloadBusy || downloadAttemptedRef.current) return;
    downloadAttemptedRef.current = true;
    onCacheFirmware();
  }, [canDownloadFirmware, firmwareDownloadBusy, introComplete, isOpen, onCacheFirmware, selectedFirmwareReady]);

  const usbHelp = supportsUsb()
    ? 'USB計測対応の初期ファームウェアなら、右上の×で閉じて「USB」を選ぶだけで計測できます。'
    : null;
  const showRoutes = stage === 'intro' && !transferBusy && !transferComplete && !setupComplete &&
    (requiresManualBleConnection || !initialSetupSupported) &&
    !isIosWebBrowser() && detectBLEPlatform() !== 'capacitor';

  const focusConsent = () => {
    const list = consentsRef.current;
    const next = list?.querySelector<HTMLInputElement>('input:not(:checked)') ?? list?.querySelector('input');
    next?.focus();
    list?.scrollIntoView?.({ block: 'nearest' });
  };

  const close = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onHideNextTimeChange(hideNextTime);
    onDismiss();
  };

  return (
    <IonModal isOpen={isOpen} canDismiss backdropDismiss={!busy} aria-label="アプリ連携の準備"
      onDidDismiss={close} className={showRoutes ? 'initial-firmware-setup-modal has-routes' : 'initial-firmware-setup-modal'}>
      <div className="initial-firmware-setup-surface">
        <IonHeader>
          <IonToolbar>
            <IonTitle>初回セットアップ</IonTitle>
            <ControlIconButton slot="end" aria-label="初回セットアップを閉じる" onClick={close}>
              <X className="ulsa-icon" size={20} strokeWidth={1.9} aria-hidden="true" />
            </ControlIconButton>
          </IonToolbar>
        </IonHeader>

        <div className="initial-firmware-setup-content">
          <div className="initial-setup-shell">
            <SetupProgress stage={stage} />
            <section className="initial-setup-stage" aria-live="polite">
              <ProductVisual key={stage} stage={stage} showPendingCue={stage === 'button'} pendingLedColor="green" />

              {stage === 'intro' && !initialSetupSupported && <>
                <h2>{unavailableBrowserHelp(true)}</h2>
                {usbHelp && <p className="initial-setup-intro-copy">{usbHelp}</p>}
                {showRoutes && <SetupRoutes />}
              </>}
              {stage === 'intro' && initialSetupSupported && <>
                {showRoutes ? <>
                  <h2>デモファームウェアを導入</h2>
                  <p className="initial-setup-intro-copy">
                    <span>工場出荷時の本体は基本機能のみです。<br />BLEで接続するには、本体にデモファームウェアをインストールしてください。</span>
                    <span>{usbHelp ?? '導入済みなら右上の×で閉じます。'}</span>
                  </p>
                  <SetupRoutes onWifi={focusConsent} />
                </> : <>
                  <h2>ULSA EVOをアプリと連携するには</h2>
                  <p className="initial-setup-intro-copy">
                    <span>工場出荷時のULSA EVOには、基本機能のみが搭載されています。</span>
                    <span>BLEで接続するには、本体にデモファームウェアをインストールしてください。</span>
                    <span>{usbHelp ?? 'インストール済みの方は右上の×で閉じてください。'}</span>
                  </p>
                </>}
                <div ref={consentsRef} className="initial-setup-consent-list" role="group" aria-label="デモファームウェア利用条件">
                  {INTRO_CONSENTS.map(({ id, title, detail }) => (
                    <label key={id} className="initial-setup-consent-item">
                      <input type="checkbox" checked={introConsents[id]}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setIntroConsents((current) => ({ ...current, [id]: checked }));
                        }} />
                      <span><strong>{title}</strong><small>{detail}</small></span>
                    </label>
                  ))}
                </div></>}

              {stage === 'download' && <><p className="initial-setup-eyebrow">ステップ1</p>
                <h2>{userError && !busy ? '更新データを準備できませんでした' : '更新データを準備しています'}</h2>
                {!userError && <p>{!initialSetupSupported ? unavailableBrowserHelp(true)
                  : selectedRelease ? '準備が終わるまでお待ちください。' : '更新情報を確認しています。'}</p>}</>}

              {stage === 'button' && <><p className="initial-setup-eyebrow">ステップ2</p>
                <h2>本体ボタンを押し続けてください</h2>
                <p>緑点滅から白く点灯するまで約3秒押し、白点灯を確認したらボタンを離して「白く点灯したので次へ」を押してください。</p></>}

              {stage === 'connection' && <><p className="initial-setup-eyebrow">{requiresManualBleConnection && !busy ? 'ステップ2' : '接続中'}</p>
                <h2>{userError ? requiresManualBleConnection ? '本体との通信を確認できません' : '更新用Wi-Fiを確認できません' : autoJoinAvailable ? '本体に接続しています' : '更新用Wi-Fiへ接続'}</h2>
                <p>{requiresManualBleConnection
                  ? `Wi-Fi設定で ${INITIAL_DEMO_SOFT_AP.ssid} に接続し、「インターネットなし」でも接続を維持してください。この画面に戻り「本体との通信を確認」を押します。`
                  : userError
                  ? `本体が白く点灯している場合は、Wi-Fi設定で ${INITIAL_DEMO_SOFT_AP.ssid} に接続し、この画面で接続を再確認してください。`
                  : autoJoinAvailable
                  ? 'アプリが本体へ接続しています。'
                  : `端末のWi-Fi設定で ${INITIAL_DEMO_SOFT_AP.ssid} を選び、下のパスワードで接続してから、この画面に戻ってください。`}</p>
                {(!autoJoinAvailable || userError) && <div className="initial-setup-wifi-credentials">
                  <span>Wi-Fiパスワード</span>
                  <IonicControlButton controlSize="M44" fill="outline" className="initial-setup-copy-password"
                    aria-label="Wi-Fiパスワードをコピー" onClick={() => { void copyWifiPassword(); }}>
                    <span className="initial-setup-copy-content">
                      <span>{INITIAL_DEMO_SOFT_AP.password}</span><Copy className="ulsa-icon" size={18} aria-hidden="true" />
                    </span>
                  </IonicControlButton>
                  {passwordCopyMessage && <small role="status">{passwordCopyMessage}</small>}
                  {requiresManualBleConnection && !userError && <small>
                    本体と通信するため、ローカルネットワークへのアクセスを求められたら許可してください。
                  </small>}
                </div>}</>}

              {stage === 'transfer' && <><p className="initial-setup-eyebrow">ステップ3</p>
                <h2>{transferComplete ? requiresManualBleConnection
                  ? '転送を完了しています' : '本体の起動を確認しています'
                  : transferBusy ? 'インストール中' : 'デモファームウェアをインストール'}</h2>
                <p>{transferBusy || transferComplete ? '本体の電源を切らずにお待ちください。'
                  : requiresManualBleConnection ? '本体との通信を確認しました。「インストール」を押すと転送が始まります。更新中は電源を切らないでください。'
                  : '「インストール」を押してください。更新中は本体の電源を切らないでください。'}</p>
                {transferBusy && !transferComplete && <div className="initial-setup-transfer-row">
                  <div className="initial-setup-transfer-progress" role="progressbar"
                    aria-label="デモファームウェア転送の進捗" aria-valuemin={0} aria-valuemax={100}
                    aria-valuenow={uploadProgress?.percent ?? 0} aria-valuetext={`${uploadProgress?.percent ?? 0}%`}>
                    <span style={{ width: `${uploadProgress?.percent ?? 0}%` }} />
                  </div>
                  <strong>{uploadProgress?.percent ?? 0}%</strong>
                </div>}</>}

              {stage === 'verification' && <>
                <p className="initial-setup-eyebrow">{requiresManualBleConnection ? '次の操作' : '起動確認'}</p>
                <h2>{requiresManualBleConnection ? '転送完了' : 'アプリ連携を確認'}</h2>
                <p>{requiresManualBleConnection
                  ? canSelectAfterTransfer ? userError ? 'もう一度選ぶか、画面を閉じて「本体に接続」を押してください。再転送は不要です。' : '本体が再起動したら、一覧から更新した本体を選んでください。' : 'Web版は自動接続されません。本体が再起動したら、この画面を閉じて上部の「本体に接続」を押してください。'
                  : 'インストールは完了しました。本体への接続を確認します。'}</p>
              </>}

              {stage === 'complete' && <><p className="initial-setup-eyebrow">完了</p>
                {recovered ? <><h2>接続した本体の起動を確認しました</h2>
                  <p>デモファームウェアのバージョンとビルドが一致しました。計測する本体をご確認ください。</p></>
                  : <><h2>セットアップ完了</h2><p>アプリ連携による計測を開始できます。</p></>}</>}

              {userError && stage !== 'intro' && <p className="initial-setup-message" role="alert"
                aria-live="assertive">{userError}</p>}
            </section>

          </div>
        </div>

        <footer className="initial-setup-footer">
          <div className="initial-setup-actions">
              {busy && stage !== 'intro' && <p className="initial-setup-busy-status" role="status">
                {measuredPercent !== undefined || estimatedDurationMs !== undefined
                  ? <InitialProgressRing key={`${stage}:${connectionPhase}:${transferComplete}`}
                    durationMs={estimatedDurationMs} measuredPercent={measuredPercent} />
                  : <IonSpinner name="crescent" aria-hidden="true" />}
                <span>{busyText}</span>
              </p>}
              {stage === 'intro' && initialSetupSupported && <IonicControlButton controlSize="M44" controlVariant="primary" tone="accent"
                expand="block" onClick={() => {
                  onHideNextTimeChange(hideNextTime);
                  setIntroComplete(true);
                }} disabled={!introConsentAccepted}>
                インストールを始める
              </IonicControlButton>}
              {stage === 'download' && userError && !busy &&
                <IonicControlButton controlSize="M44" controlVariant="primary" tone="accent"
                  expand="block" onClick={() => {
                    if (!selectedRelease) {
                      downloadAttemptedRef.current = false;
                      onReloadCatalog();
                    } else {
                      downloadAttemptedRef.current = true;
                      onCacheFirmware();
                    }
                  }} disabled={!initialSetupSupported || (!!selectedRelease && !canDownloadFirmware)}>
                  <CloudDownload className="ulsa-icon" size={18} aria-hidden="true" />もう一度試す
                </IonicControlButton>}
              {stage === 'button' && !connectionFlowBusy && <IonicControlButton controlSize="M44"
                controlVariant="primary" tone="accent" expand="block" onClick={onStartUpdateNetwork} disabled={!canStartUpdateNetwork}>
                白く点灯したので次へ
              </IonicControlButton>}
              {stage === 'connection' && (userError || requiresManualBleConnection) && !busy &&
                <IonicControlButton controlSize="M44" controlVariant="primary" tone="accent"
                  expand="block" onClick={onRetryInitialConnection} disabled={!canStartUpdateNetwork}>
                  {requiresManualBleConnection ? '本体との通信を確認' : '接続を再確認'}
                </IonicControlButton>}
              {stage === 'transfer' && !transferBusy && <IonicControlButton controlSize="M44" controlVariant="primary"
                tone="accent" expand="block" onClick={onUpload} disabled={!canUpload}>インストール</IonicControlButton>}
              {stage === 'verification' && !transferBusy && <IonicControlButton controlSize="M44" controlVariant="primary"
                tone="accent" expand="block" onClick={requiresManualBleConnection && !canSelectAfterTransfer ? close : onRetryVerification}>
                {requiresManualBleConnection ? canSelectAfterTransfer ? '本体を選んで接続' : '閉じて計測画面へ' : '本体との接続を再確認'}
              </IonicControlButton>}
              {stage === 'complete' && <IonicControlButton controlSize="M44" controlVariant="primary" tone="accent"
                expand="block" onClick={close}>計測をはじめる</IonicControlButton>}
          </div>

          <label className="initial-setup-hide-checkbox">
            <input type="checkbox" checked={hideNextTime}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setHideNextTime(checked);
                onHideNextTimeChange(checked);
              }} />
            <span>次回から表示しない</span>
          </label>
        </footer>
      </div>
    </IonModal>
  );
};
