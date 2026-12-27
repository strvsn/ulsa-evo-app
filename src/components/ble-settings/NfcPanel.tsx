import { SmartphoneNfc } from 'lucide-react';
import type { BLEConnectionState } from '../../hooks/useBLE';
import type { BLEPlatformInfo } from '../../services/ble';
import type { NfcTagInspection } from '../../services/nfc/nfcReader';
import { formatProductSerialForDisplay, routingIdFromOpenUrl } from '../../services/nfc/routing';
import { NativeControlButton } from '../controls';
import { AdvancedDetails, InfoGrid, SectionCard } from './primitives';
import './styles/nfc-panel.css';

export type NfcPanelProps = {
  routingId: string | null;
  available: boolean;
  busy: boolean;
  message: string | null;
  writeEligibilityWarning: string | null;
  routeError: string | null;
  writeReady: boolean;
  productSerial: string | null;
  advertisementStatus: 'matched' | 'unavailable' | 'mismatch' | 'disconnected';
  writeUrl: string | null;
  preview: NfcTagInspection | null;
  inspection: NfcTagInspection | null;
  connectionState: BLEConnectionState;
  isBleSupported: boolean;
  platformInfo: BLEPlatformInfo | null;
  onOpenBle: () => void;
  onRead: () => void;
  onInspect: () => void;
  onConnect: () => void;
  onDismissRoute: () => void;
  onPrepareWrite: () => void;
  onConfirmWrite: () => void;
};

const TagSummary = ({ inspection, testId }: { inspection: NfcTagInspection; testId: string }) => {
  const url = inspection.recordCount === 0 ? '空のタグ' : inspection.currentUrl ?? 'URL以外または複数レコード';
  const status = inspection.writeSupported === false ? 'このアプリでは書込み不可'
    : inspection.writable === null ? '書込み可否は未確認' : inspection.writable ? '書込み可能' : '書込み不可';
  return <div className="nfc-panel-result" data-testid={testId}>
    <InfoGrid rows={[{ label: '現在のURL', value: url }, { label: 'タグの状態', value: status }]} />
    <AdvancedDetails title="タグの詳細">
      <InfoGrid rows={[{ label: 'NDEF', value: `${inspection.recordCount}件` },
        { label: '容量', value: inspection.capacityBytes === null ? '未取得' : `${inspection.capacityBytes}バイト` }]} />
    </AdvancedDetails>
  </div>;
};

export const NfcPanel = ({
  routingId, available, busy, message, writeEligibilityWarning, routeError, writeReady, productSerial, advertisementStatus, writeUrl,
  preview, inspection, connectionState, isBleSupported, platformInfo,
  onOpenBle, onRead, onInspect, onConnect, onDismissRoute, onPrepareWrite, onConfirmWrite,
}: NfcPanelProps) => {
  const tagSerial = preview?.currentUrl && preview.recordCount === 1
    ? formatProductSerialForDisplay(routingIdFromOpenUrl(preview.currentUrl)) : null;
  const connected = connectionState === 'connected';
  const bleBusy = connectionState === 'scanning' || connectionState === 'connecting' || connectionState === 'uncertain';
  const nativeIos = platformInfo?.platform === 'ios' && platformInfo.adapterType === 'Capacitor';
  const routeMessage = routeError ?? (connected
    ? !productSerial ? '接続中のSNを確認中'
      : productSerial.toLowerCase() === routingId ? 'この本体に接続中' : '別の本体に接続中'
    : bleBusy ? '接続中' : '未接続');

  return <div className="nfc-settings-panel" data-testid="nfc-settings-panel">
    {routingId && <SectionCard title="タグで指定された本体" icon={<SmartphoneNfc size={19} aria-hidden="true" />}>
      <InfoGrid rows={[{ label: '指定SN', value: formatProductSerialForDisplay(routingId) ?? '未確認' }]} />
      <p className={routeError ? 'ble-settings-message danger'
        : connected && productSerial && productSerial.toLowerCase() !== routingId
          ? 'ble-settings-message warning' : 'nfc-panel-route-status'} role={routeError ? 'alert' : 'status'}>{routeMessage}</p>
      <div className="nfc-panel-actions">
        <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
          className="ble-settings-action-button primary"
          disabled={busy || bleBusy || !isBleSupported} onClick={onConnect}>
          {connected ? '接続先を切り替える' : '指定された本体に接続する'}
        </NativeControlButton>
        <NativeControlButton controlSize="M44" controlVariant="ghost" className="ble-settings-action-button ghost"
          onClick={onDismissRoute} disabled={busy}>NFC指定を解除する</NativeControlButton>
      </div>
      {connected && platformInfo?.adapterType === 'WebBluetooth' && isBleSupported && <p className="ble-settings-note">
        切替の確認画面で現在の本体を切断し、「指定された本体に接続する」で次の本体を選んでください。
      </p>}
      {connectionState === 'disconnected' && isBleSupported && <p className="ble-settings-note">
        手動で接続するには「NFC指定を解除する」を押し、「本体にBLE接続する」で目的の本体を選んでください。
      </p>}
    </SectionCard>}

    {!available && !routingId && message && <p role="status" className="ble-settings-message">{message}</p>}
    {!available ? <SectionCard title="NFCタグ" icon={<SmartphoneNfc size={19} aria-hidden="true" />}>
      <p className="ble-settings-message warning" role="note">この端末ではNFCタグの読み書きができません。</p>
      {!connected && !routingId && <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
        className="ble-settings-action-button primary" disabled={!isBleSupported || busy || bleBusy}
        onClick={onOpenBle}>本体にBLE接続する</NativeControlButton>}
    </SectionCard> : <>
    <SectionCard title="この本体のタッチ接続タグを作る" icon={<SmartphoneNfc size={19} aria-hidden="true" />}>
      <p className="ble-settings-note">{connected
        ? '接続中の本体を指定するURLを、NFCタグに書き込みます。'
        : 'まず本体にBLE接続してください。接続後、タッチ接続用タグを作れます。'}</p>
      {!connected && <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
        className="ble-settings-action-button primary" disabled={!isBleSupported || busy || bleBusy || Boolean(routingId)}
        onClick={onOpenBle}>本体にBLE接続する</NativeControlButton>}
      {connected && <InfoGrid rows={[{ label: 'この本体のSN', value: formatProductSerialForDisplay(productSerial) ?? (platformInfo?.adapterType === 'WebBluetooth' ? 'Web版では取得できません' : '未取得') },
        { label: '広告との照合', value: {
          matched: '一致', unavailable: '未確認', mismatch: '不一致', disconnected: '未確認',
        }[advertisementStatus] }]} />}
      {writeReady && writeUrl && <AdvancedDetails title="書込み先URL">
        <p className="nfc-panel-url">{writeUrl}</p>
      </AdvancedDetails>}
      {advertisementStatus === 'unavailable' && connected &&
        <p className="ble-settings-message warning">広告との照合は未確認です。書込み後に接続を確かめてください。</p>}
      {writeEligibilityWarning && <p className="ble-settings-message warning" role="note">{writeEligibilityWarning}</p>}
      {connected && <NativeControlButton controlSize="M44" controlVariant="secondary"
        className="ble-settings-action-button outline" disabled={!available || busy || !writeReady}
        onClick={onPrepareWrite}>書き込むタグの内容を確認する</NativeControlButton>}
      {inspection && <div className="nfc-panel-confirmation">
        <TagSummary inspection={inspection} testId="nfc-write-inspection" />
        {!inspection.snapshotToken && inspection.writeSupported !== false &&
          <p className="ble-settings-message warning">この環境では同じタグか事前照合できません。</p>}
        <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
          className="ble-settings-action-button primary"
          disabled={busy || !available || !writeReady || inspection.writable === false || inspection.writeSupported === false}
          onClick={onConfirmWrite}>この本体の接続先をタグに書き込む</NativeControlButton>
      </div>}
      {nativeIos && connected && <p className="ble-settings-note">書込み後はタグに端末を近づけ、通知をタップすると、この本体に接続します。</p>}
    </SectionCard>

    <AdvancedDetails title="登録済みのNFCタグを読み取る">
      <div className="nfc-panel-actions">
        <NativeControlButton controlSize="M44" className="ble-settings-action-button outline"
          disabled={!available || busy || bleBusy} onClick={onInspect}>登録されている本体を確認</NativeControlButton>
        <NativeControlButton controlSize="M44" controlVariant="primary" tone="accent"
          className="ble-settings-action-button primary" disabled={!available || busy || bleBusy}
          onClick={onRead}>NFCタグで接続</NativeControlButton>
      </div>
      {tagSerial && <InfoGrid rows={[{ label: '登録されている本体のSN', value: tagSerial }]} />}
      {preview && <TagSummary inspection={preview} testId="nfc-tag-preview" />}
    </AdvancedDetails>
    </>}
    {message && (available || routingId) && (!routingId || preview || inspection) && <p role="status" className="ble-settings-message">{message}</p>}
  </div>;
};
